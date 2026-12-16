import {
  CITATIONS_KEPT,
  RECALL_KEPT,
  type Rec,
  type RemoteAdvice,
  type RemoteMemory,
} from "../memory-contract";
import { buildCases, type AccessCase } from "./ledger";
import {
  eligibility,
  extractPrecedents,
  type DecisionEvent,
  type PrecedentStanding,
} from "./learning";
import { documentIdFor } from "./memory-docs";
import { SIGNAL_LABELS, type Assessment, type SignalCode } from "./risk";
import { DECISION_LABELS, type LedgerEvent } from "./types";

/**
 * What a Hindsight answer may be credited with. Pure. The model's own wording is never
 * evidence. Three separate questions are asked of every listed source:
 *
 * 1. Source identity: is its document id exactly the document of a reviewer decision in the
 *    ledger as applied on the review date?
 * 2. Applicability: the same `eligibility` rule the local vote uses. The decision still stands
 *    on the review date, on a different grant, on the exact same resource and the exact same
 *    privilege, with enough shared flag reasons (`LEARNING.MIN_SIMILARITY`).
 * 3. Action agreement: did the reviewer choose the action the final answer gives?
 *
 * Only a cited source that passes all three is support. A citation is never proof that the
 * decision caused the answer; it only shows what the answer lists as a source.
 */
export type Standing = PrecedentStanding;

export type SourceCheck = {
  /** 1 · identity: this document is this decision event of the applied ledger. */
  documentId: string;
  decision: DecisionEvent;
  memoryText: string;
  /** 2 · applicability. */
  standing: Standing;
  sameGrant: boolean;
  similarity: number;
  sameResource: boolean;
  samePrivilege: boolean;
  sharedSignals: string[];
  applicable: boolean;
  /** Why it does not apply, in plain words. Null when it applies. */
  notApplicable: string | null;
  /** 3 · action agreement with the final action. Null when there is no final action. */
  agrees: boolean | null;
};
export type VerifiedEvent = { documentId: string; event: LedgerEvent };

export type Support =
  /** A cited, applicable decision chose the final action, and no applicable one disagrees. */
  | "supported"
  /** Cited, applicable decisions both agree and disagree with the final action. */
  | "conflicting"
  /** Every cited, applicable decision chose a different action. */
  | "contradicted"
  /** Reviewer decisions of this ledger are cited, but none applies to this case. */
  | "not_applicable"
  /** Recall returned a reviewer decision; the answer did not cite one. Never support. */
  | "recalled_only"
  | "none";

export type AdviceEvidence = {
  /** Cited sources that are reviewer decisions of this ledger, each checked three ways. */
  citedDecisions: SourceCheck[];
  /** Decisions Recall returned that the answer did not cite. Shown, never credited. */
  recalledDecisions: SourceCheck[];
  /** Sources that are ledger evidence (grant, transfer, project end…), not reviewer decisions. */
  citedEvents: VerifiedEvent[];
  /** Sources that match no event in this ledger. Nothing is claimed for them. */
  unverifiedCitations: number;
  /** Reviewer decisions that exist in this ledger on the review date. */
  ledgerDecisions: number;
  supporting: SourceCheck[];
  contradicting: SourceCheck[];
  support: Support;
  /** The rule-only answer for the target, from the local rule engine. */
  baseline: Rec;
  /** What the model itself returned, before any rule. */
  modelAction: Rec | null;
  /** What may be shown as the answer. Always "recommend_removal" past a hard expiry. */
  finalAction: Rec | null;
  /** The model's action was replaced because the target is past a hard expiry. */
  hardExpiryOverride: boolean;
  /** The final action differs from the rule-only answer without support. */
  unsupportedChange: boolean;
  /** The final action equals the rule-only answer, and no reviewer decision backs it. */
  unbackedBaseline: boolean;
  /** Safe summary, built only from matched ids and the ledger's own records. */
  summary: string[];
};

type Target = { c: AccessCase; a: Assessment };
type AdviceFacts = Pick<
  RemoteAdvice,
  "citations" | "recalled" | "recommendation" | "modelRecommendation" | "overriddenByHardExpiry"
>;

const describe = (d: DecisionEvent) =>
  `[${d.id}] ${d.payload.grantId}: ${DECISION_LABELS[d.payload.decision]}${d.payload.exceptionUntil ? ` until ${d.payload.exceptionUntil}` : ""}, reviewer ${d.actor}, “${d.payload.rationale}”`;
const label = (code: string) => SIGNAL_LABELS[code as SignalCode] ?? code;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function verdict(s: SourceCheck, finalAction: Rec | null): string {
  if (!s.applicable) return `Does not apply: ${s.notApplicable}.`;
  // Only what was compared is stated: resource, privilege and flag-reason codes. The
  // reviewer's written rationale is not compared.
  const applies = `Applies (same resource and privilege; shared flag reason ${s.sharedSignals.map(label).join(", ")}; ${Math.round(s.similarity * 100)}% match).`;
  if (s.agrees === null) return `${applies} There is no final action to compare.`;
  return s.agrees
    ? `${applies} Same action as the final answer.`
    : `${applies} Different action: the final answer is ${finalAction ? DECISION_LABELS[finalAction] : "none"}.`;
}

/**
 * @param target the full case and its assessment on the review date
 * @param applied the demo ledger as applied on the review date
 */
export function verifyAdvice(
  advice: AdviceFacts,
  target: Target,
  applied: readonly LedgerEvent[],
): AdviceEvidence {
  const baseline = target.a.baseline;
  const modelAction = advice.modelRecommendation;
  const hardExpiryOverride =
    target.a.hardExpiry && modelAction !== null && modelAction !== "recommend_removal";
  // The hard-expiry rule is applied again here, whatever the stored answer says.
  const finalAction: Rec | null = target.a.hardExpiry ? "recommend_removal" : advice.recommendation;

  const byDoc = new Map(applied.map((e) => [documentIdFor(e), e]));
  const ledgerDecisions = applied.filter((e) => e.type === "decision.recorded").length;
  const cases = buildCases(applied);
  const precedentOf = new Map(
    extractPrecedents(applied, cases, target.a.asOf).map((p) => [p.eventId, p]),
  );
  const targetFacts = {
    grantId: target.c.grantId,
    signals: target.a.signals.map((s) => s.code),
    resource: target.c.resource,
    privilege: target.c.privilege,
  };

  const check = (documentId: string, d: DecisionEvent, memoryText: string): SourceCheck => {
    const p = precedentOf.get(d.id);
    const e = p ? eligibility(targetFacts, p) : null;
    const standing: Standing = p ? p.standing : "reopened";
    const sameGrant = d.payload.grantId === target.c.grantId;
    const sim = e?.similarity ?? 0;
    const sharedSignals = e?.sharedSignals ?? [];
    const sameResource = e?.sameResource ?? false;
    const samePrivilege = e?.samePrivilege ?? false;
    const blocker = e ? e.blocker : "reopened";
    const facts = `${sameResource ? "same" : "different"} resource, ${samePrivilege ? "same" : "different"} privilege`;
    let notApplicable: string | null = null;
    if (blocker === "own_grant")
      notApplicable = "it is this case’s own decision, not a precedent from another";
    else if (blocker === "superseded")
      notApplicable = `a later decision on ${d.payload.grantId} replaced it`;
    else if (blocker === "reopened")
      notApplicable = `${d.payload.grantId} was reopened after it, so it no longer stands`;
    else if (blocker === "expired")
      notApplicable = `its date has passed, so it no longer covers ${d.payload.grantId}`;
    else if (baseline === "keep") notApplicable = "nothing is flagged on this case";
    else if (blocker === "no_shared_reason") notApplicable = "no shared flag reason with this case";
    else if (blocker === "resource" || blocker === "privilege")
      notApplicable = `not the same resource and privilege (${facts})`;
    else if (blocker === "similarity")
      notApplicable = `too few shared flag reasons (${Math.round(sim * 100)}% match)`;
    return {
      documentId,
      decision: d,
      memoryText,
      standing,
      sameGrant,
      similarity: sim,
      sameResource,
      samePrivilege,
      sharedSignals,
      applicable: notApplicable === null,
      notApplicable,
      agrees: finalAction === null ? null : d.payload.decision === finalAction,
    };
  };

  const citedDecisions = new Map<string, SourceCheck>();
  const citedEvents = new Map<string, VerifiedEvent>();
  let unverifiedCitations = 0;
  const match = (m: RemoteMemory) => (m.documentId ? byDoc.get(m.documentId) : undefined);
  for (const m of advice.citations.slice(0, CITATIONS_KEPT)) {
    const e = match(m);
    if (!e || !m.documentId) {
      unverifiedCitations++;
      continue;
    }
    if (e.type === "decision.recorded") {
      if (!citedDecisions.has(m.documentId))
        citedDecisions.set(m.documentId, check(m.documentId, e, m.text));
    } else if (!citedEvents.has(m.documentId))
      citedEvents.set(m.documentId, { documentId: m.documentId, event: e });
  }
  const recalledDecisions = new Map<string, SourceCheck>();
  for (const m of advice.recalled.slice(0, RECALL_KEPT)) {
    const e = match(m);
    if (!e || !m.documentId || e.type !== "decision.recorded") continue;
    if (citedDecisions.has(m.documentId) || recalledDecisions.has(m.documentId)) continue;
    recalledDecisions.set(m.documentId, check(m.documentId, e, m.text));
  }

  const cited = [...citedDecisions.values()];
  const recalled = [...recalledDecisions.values()];
  const applicable = cited.filter((s) => s.applicable);
  const supporting = applicable.filter((s) => s.agrees === true);
  const contradicting = applicable.filter((s) => s.agrees === false);
  const support: Support =
    supporting.length > 0 && contradicting.length > 0
      ? "conflicting"
      : supporting.length > 0
        ? "supported"
        : contradicting.length > 0
          ? "contradicted"
          : cited.length > 0
            ? "not_applicable"
            : recalled.length > 0
              ? "recalled_only"
              : "none";
  const backed = support === "supported";
  const unsupportedChange = !backed && finalAction !== null && finalAction !== baseline;
  const unbackedBaseline = !backed && finalAction !== null && finalAction === baseline;

  const summary: string[] = [];
  if (support === "supported")
    summary.push(
      `Relevant support: ${plural(supporting.length, "cited reviewer decision")} from this ledger still ${supporting.length === 1 ? "stands" : "stand"}, ${supporting.length === 1 ? "is" : "are"} on the same resource and privilege as this case with a shared flag reason, and chose the final action.`,
    );
  else if (support === "conflicting")
    summary.push(
      "The cited reviewer decisions that apply to this case disagree with each other. No support is credited.",
    );
  else if (support === "contradicted")
    summary.push(
      `No support: the answer cites ${plural(contradicting.length, "reviewer decision")} that ${contradicting.length === 1 ? "applies" : "apply"} to this case, and ${contradicting.length === 1 ? "it chose" : "each chose"} a different action than the final answer.`,
    );
  else if (support === "not_applicable")
    summary.push(
      `No support: the answer cites ${plural(cited.length, "reviewer decision")} from this ledger, but ${cited.length === 1 ? "it does" : "none of them does"} not apply to this case.`,
    );
  else if (ledgerDecisions === 0)
    summary.push(
      "This ledger holds no reviewer decision on the review date, so no reviewer precedent exists. Anything the model says about past reviewer decisions is unsupported.",
    );
  else
    summary.push(
      "Hindsight’s answer lists no reviewer decision from this ledger as a source, so no reviewer precedent is attributed to it.",
    );
  for (const s of cited) summary.push(`${describe(s.decision)} ${verdict(s, finalAction)}`);
  if (recalled.length > 0)
    summary.push(
      `Recall only, not cited by the answer and never counted as support: ${recalled.map((c) => `[${c.decision.id}] ${c.decision.payload.grantId}`).join(", ")}.`,
    );
  if (citedEvents.size > 0)
    summary.push(
      `It also lists ${plural(citedEvents.size, "ledger evidence record")} (${[...citedEvents.values()].map((c) => `[${c.event.id}]`).join(" ")}). These are facts such as a grant, a transfer or a project ending, not reviewer decisions.`,
    );
  if (unverifiedCitations > 0)
    summary.push(
      `${plural(unverifiedCitations, "listed source")} could not be matched to this ledger and ${unverifiedCitations === 1 ? "is" : "are"} not used.`,
    );
  if (hardExpiryOverride && modelAction)
    summary.push(
      `The model’s own action was ${DECISION_LABELS[modelAction]}. Overruled: this case is past a hard expiry, so the final action is ${DECISION_LABELS.recommend_removal}.`,
    );
  if (unsupportedChange && finalAction)
    summary.push(
      `The final action differs from the rule-only answer (${DECISION_LABELS[baseline]}) without a relevant reviewer decision behind it. Treat it as the model’s opinion.`,
    );
  if (unbackedBaseline)
    summary.push(
      `The final action equals the rule-only answer (${DECISION_LABELS[baseline]}). No reviewer decision backs it: the rules do, and anything the model’s wording says about memory is unsupported.`,
    );
  if (backed)
    summary.push(
      "A citation shows what the answer lists as a source. It does not prove that the decision caused the answer.",
    );

  return {
    citedDecisions: cited,
    recalledDecisions: recalled,
    citedEvents: [...citedEvents.values()],
    unverifiedCitations,
    ledgerDecisions,
    supporting,
    contradicting,
    support,
    baseline,
    modelAction,
    finalAction,
    hardExpiryOverride,
    unsupportedChange,
    unbackedBaseline,
    summary,
  };
}
