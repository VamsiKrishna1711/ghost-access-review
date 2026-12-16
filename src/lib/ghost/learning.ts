import type { AccessCase } from "./ledger";
import type { Assessment } from "./risk";
import type { Decision, EventOf, LedgerEvent, Privilege, Recommendation } from "./types";
import { dayDiff } from "./types";

/** A past reviewer decision, with the facts the reviewer was looking at. */
export type Precedent = {
  eventId: string;
  grantId: string;
  at: string;
  reviewer: string;
  decision: Decision;
  rationale: string;
  signals: string[];
  resource: string;
  privilege: Privilege;
  exceptionDays?: number;
  /**
   * Whether the decision still stands on its own case. Only "current" decisions vote.
   * superseded: a later decision was recorded on the same case. reopened: the case was reopened
   * or new evidence arrived afterwards. The event itself is never removed from the ledger.
   */
  standing: PrecedentStanding;
};
export type PrecedentStanding = "current" | "superseded" | "reopened";

export type PrecedentMatch = { precedent: Precedent; similarity: number };

export type MemoryRecommendation = {
  recommendation: Recommendation;
  /** True when precedents changed the answer away from the baseline. */
  altered: boolean;
  matches: PrecedentMatch[];
  /** Set when reviewers preferred something softer but a hard expiry forbids it. */
  blockedByHardExpiry?: Decision;
  suggestedExceptionDays?: number;
  explanation: string;
};

/** 0.7 = same flag reasons plus the same resource or privilege. Reasons alone (0.6) are not enough. */
export const LEARNING = { MIN_SIMILARITY: 0.7, MAX_MATCHES: 5 } as const;

/** Signals that describe context, not the reason a case was flagged. */
const NON_PATTERN = new Set(["PRIVILEGED", "ACTIVE_EXCEPTION", "STANDING_PRIVILEGE"]);
const pattern = (codes: readonly string[]) => codes.filter((c) => !NON_PATTERN.has(c));
/** The flag reasons the rule engine compares between two cases. */
export const patternSignals = pattern;

export function extractPrecedents(
  events: readonly LedgerEvent[],
  cases: readonly AccessCase[],
): Precedent[] {
  const byGrant = new Map(cases.map((c) => [c.grantId, c]));
  const out: Precedent[] = [];
  for (const e of events) {
    if (e.type !== "decision.recorded") continue;
    const c = byGrant.get(e.payload.grantId);
    if (!c) continue;
    const p: Precedent = {
      eventId: e.id,
      grantId: e.payload.grantId,
      at: e.at,
      reviewer: e.actor,
      decision: e.payload.decision,
      rationale: e.payload.rationale,
      signals: pattern(e.payload.basis.signals),
      resource: c.resource,
      privilege: c.privilege,
      standing:
        c.lastDecision?.id !== e.id ? "superseded" : c.status === "open" ? "reopened" : "current",
    };
    if (e.payload.exceptionUntil) {
      p.exceptionDays = Math.max(1, dayDiff(e.at.slice(0, 10), e.payload.exceptionUntil));
    }
    out.push(p);
  }
  return out;
}

/** 0..1 — shared flag reasons weigh most, then same resource, then same privilege. */
export function similarity(
  target: { signals: readonly string[]; resource: string; privilege: Privilege },
  p: Precedent,
): number {
  const a = new Set(pattern(target.signals));
  const b = new Set(p.signals);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const s of a) if (b.has(s)) shared++;
  if (shared === 0) return 0;
  const jaccard = shared / (a.size + b.size - shared);
  const score =
    0.6 * jaccard +
    (target.resource === p.resource ? 0.25 : 0) +
    (target.privilege === p.privilege ? 0.15 : 0);
  return Math.round(score * 100) / 100;
}

/**
 * How past reviewer decisions change the recommendation for a similar case.
 * Deterministic and local. A hard expiry always stays "recommend removal".
 */
export function recommendWithMemory(
  c: AccessCase,
  a: Assessment,
  precedents: readonly Precedent[],
): MemoryRecommendation {
  if (a.baseline === "keep") {
    return {
      recommendation: "keep",
      altered: false,
      matches: [],
      explanation: "Nothing is flagged, so reviewer memory is not consulted.",
    };
  }
  const target = {
    signals: a.signals.map((s) => s.code),
    resource: c.resource,
    privilege: c.privilege,
  };
  const matches = precedents
    // Only a decision that still stands on another case votes. A case is never its own
    // precedent, and a superseded or reopened decision stays in history without a vote.
    .filter((p) => p.grantId !== c.grantId && p.standing === "current")
    .map((precedent) => ({ precedent, similarity: similarity(target, precedent) }))
    .filter((m) => m.similarity >= LEARNING.MIN_SIMILARITY)
    .sort((x, y) => y.similarity - x.similarity || y.precedent.at.localeCompare(x.precedent.at))
    .slice(0, LEARNING.MAX_MATCHES);

  if (matches.length === 0) {
    return {
      recommendation: a.baseline,
      altered: false,
      matches,
      explanation: "No similar past decision yet, so this is the same as the rule-only answer.",
    };
  }

  const tally = new Map<Decision, { weight: number; latest: string }>();
  for (const m of matches) {
    const t = tally.get(m.precedent.decision) ?? { weight: 0, latest: "" };
    t.weight += m.similarity;
    if (m.precedent.at > t.latest) t.latest = m.precedent.at;
    tally.set(m.precedent.decision, t);
  }
  const preferred = [...tally.entries()].sort(
    (x, y) => y[1].weight - x[1].weight || y[1].latest.localeCompare(x[1].latest),
  )[0]?.[0];
  if (!preferred) {
    return {
      recommendation: a.baseline,
      altered: false,
      matches,
      explanation: "No usable precedent.",
    };
  }

  const days = matches
    .filter((m) => m.precedent.decision === "temporary_exception" && m.precedent.exceptionDays)
    .map((m) => m.precedent.exceptionDays ?? 0)
    .sort((x, y) => x - y);
  const median = days[Math.floor((days.length - 1) / 2)];
  const n = matches.length;
  const cite = `${n} similar past decision${n === 1 ? "" : "s"}`;

  if (a.hardExpiry) {
    const out: MemoryRecommendation = {
      recommendation: "recommend_removal",
      altered: false,
      matches,
      explanation:
        preferred === "recommend_removal"
          ? `${cite} also chose removal, and the hard expiry requires it.`
          : `${cite} leaned towards "${preferred.replace("_", " ")}", but a hard expiry has passed. Memory never overrides a hard expiry.`,
    };
    if (preferred !== "recommend_removal") out.blockedByHardExpiry = preferred;
    return out;
  }

  const out: MemoryRecommendation = {
    recommendation: preferred,
    altered: preferred !== a.baseline,
    matches,
    explanation:
      preferred !== a.baseline
        ? `${cite} on the same pattern chose "${preferred.replace("_", " ")}", so the recommendation moves away from the rule-only answer.`
        : `${cite} agree with the rule-only answer.`,
  };
  if (preferred === "temporary_exception" && median) out.suggestedExceptionDays = median;
  return out;
}

export type DecisionEvent = EventOf<"decision.recorded">;
