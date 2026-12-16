import type { AccessCase, CaseException } from "./ledger";
import { dayDiff, toDay, type Recommendation, type RiskLevel } from "./types";

export type SignalCode =
  | "EXPIRED_GRANT"
  | "EXPIRED_EXCEPTION"
  | "ROLE_TRANSFER"
  | "PROJECT_ENDED"
  | "DORMANT"
  | "EXPIRING_SOON"
  | "EXCEPTION_ENDING_SOON"
  | "PRIVILEGED"
  | "STANDING_PRIVILEGE"
  | "ACTIVE_EXCEPTION";

export type Signal = {
  code: SignalCode;
  weight: number;
  text: string;
  /** Ledger events that prove this signal. */
  eventIds: string[];
  hard?: true;
  mitigating?: true;
};

export type Assessment = {
  asOf: string;
  signals: Signal[];
  score: number;
  level: RiskLevel;
  /** A dated limit has passed. Nothing — memory or AI — may soften this. */
  hardExpiry: boolean;
  baseline: Recommendation;
  activeException?: CaseException;
  /** Whether the case belongs in the review queue right now. */
  needsReview: boolean;
  /**
   * The day a dated limit passed, when the standing decision was made on or before that day.
   * The decision was about a grant still in date, so the case is back in the queue.
   */
  expiredSinceDecision?: string;
  headline: string;
};

export const RULES = {
  DORMANT_DAYS: 90,
  SOON_DAYS: 14,
  WEIGHT: {
    HARD: 100,
    ROLE_TRANSFER: 45,
    PROJECT_ENDED: 50,
    DORMANT: 25,
    EXPIRING_SOON: 20,
    PRIVILEGED: 15,
    STANDING_PRIVILEGE: 10,
  },
  LEVEL: { high: 55, medium: 30, low: 10 },
} as const;

export const SIGNAL_LABELS: Record<SignalCode, string> = {
  EXPIRED_GRANT: "Grant expired",
  EXPIRED_EXCEPTION: "Exception lapsed",
  ROLE_TRANSFER: "Role transfer",
  PROJECT_ENDED: "Project ended",
  DORMANT: "Dormant",
  EXPIRING_SOON: "Expiring soon",
  EXCEPTION_ENDING_SOON: "Exception ending",
  PRIVILEGED: "Privileged",
  STANDING_PRIVILEGE: "No expiry",
  ACTIVE_EXCEPTION: "Active exception",
};

const privileged = (c: AccessCase) => c.privilege === "admin" || c.privilege === "owner";

/**
 * Deterministic risk engine. Same ledger + same date always gives the same
 * answer. It only reads the ledger; it never changes access anywhere.
 */
export function assess(c: AccessCase, now: Date): Assessment {
  const today = toDay(now);
  const signals: Signal[] = [];
  const grantEvent = c.timeline[0]?.id ?? "";

  const latestException = [...c.exceptions].sort((a, b) => a.until.localeCompare(b.until)).at(-1);
  const activeException =
    latestException && latestException.until >= today ? latestException : undefined;
  const grantExpired = c.expiresAt !== undefined && c.expiresAt < today;

  if (activeException) {
    const left = dayDiff(today, activeException.until);
    signals.push({
      code: "ACTIVE_EXCEPTION",
      weight: 0,
      mitigating: true,
      text: `Covered by an approved exception until ${activeException.until} (${left} day${left === 1 ? "" : "s"} left).`,
      eventIds: [activeException.eventId],
    });
    if (left <= RULES.SOON_DAYS) {
      signals.push({
        code: "EXCEPTION_ENDING_SOON",
        weight: RULES.WEIGHT.EXPIRING_SOON,
        text: `Exception ends in ${left} day${left === 1 ? "" : "s"}; it becomes a hard expiry after ${activeException.until}.`,
        eventIds: [activeException.eventId],
      });
    }
  } else if (latestException) {
    signals.push({
      code: "EXPIRED_EXCEPTION",
      weight: RULES.WEIGHT.HARD,
      hard: true,
      text: `Exception lapsed on ${latestException.until}, ${dayDiff(latestException.until, today)} days ago, and was not renewed.`,
      eventIds: [latestException.eventId],
    });
  } else if (grantExpired && c.expiresAt) {
    signals.push({
      code: "EXPIRED_GRANT",
      weight: RULES.WEIGHT.HARD,
      hard: true,
      text: `Grant expired on ${c.expiresAt}, ${dayDiff(c.expiresAt, today)} days ago, and is still listed as held.`,
      eventIds: [grantEvent],
    });
  }

  const transfer = c.transfers.at(-1);
  if (transfer && c.currentTeam !== c.originalTeam) {
    signals.push({
      code: "ROLE_TRANSFER",
      weight: RULES.WEIGHT.ROLE_TRANSFER,
      text: `${c.personName} moved from ${c.originalTeam} to ${c.currentTeam} on ${transfer.at.slice(0, 10)}; the grant was justified for ${c.originalTeam}.`,
      eventIds: [transfer.eventId],
    });
  }
  if (c.projectEndedAt && c.project) {
    signals.push({
      code: "PROJECT_ENDED",
      weight: RULES.WEIGHT.PROJECT_ENDED,
      text: `Project "${c.project}" ended on ${c.projectEndedAt.slice(0, 10)}; the grant existed only for that project.`,
      eventIds: c.projectEndedEventId ? [c.projectEndedEventId] : [],
    });
  }
  const lastActivity = (c.lastUsedAt ?? c.grantedAt).slice(0, 10);
  const idle = dayDiff(lastActivity, today);
  if (idle > RULES.DORMANT_DAYS) {
    signals.push({
      code: "DORMANT",
      weight: RULES.WEIGHT.DORMANT,
      text: c.lastUsedAt
        ? `Last used ${idle} days ago (${lastActivity}); the dormancy limit is ${RULES.DORMANT_DAYS} days.`
        : `Never used in the ${idle} days since it was granted.`,
      eventIds: [c.lastUsedEventId ?? grantEvent],
    });
  }
  if (!activeException && c.expiresAt && !grantExpired) {
    const left = dayDiff(today, c.expiresAt);
    if (left <= RULES.SOON_DAYS) {
      signals.push({
        code: "EXPIRING_SOON",
        weight: RULES.WEIGHT.EXPIRING_SOON,
        text: `Grant expires in ${left} day${left === 1 ? "" : "s"} (${c.expiresAt}).`,
        eventIds: [grantEvent],
      });
    }
  }

  const concrete = signals.some((s) => !s.mitigating);
  if (privileged(c)) {
    if (concrete) {
      signals.push({
        code: "PRIVILEGED",
        weight: RULES.WEIGHT.PRIVILEGED,
        text: `${c.privilege} rights on ${c.resource} raise the impact of any stale access.`,
        eventIds: [grantEvent],
      });
    } else if (!c.expiresAt && !activeException) {
      signals.push({
        code: "STANDING_PRIVILEGE",
        weight: RULES.WEIGHT.STANDING_PRIVILEGE,
        text: `${c.privilege} rights on ${c.resource} have no expiry date.`,
        eventIds: [grantEvent],
      });
    }
  }

  const hardExpiry = signals.some((s) => s.hard);
  const raw = signals.reduce((sum, s) => sum + s.weight, 0);
  let level: RiskLevel;
  let score: number;
  if (hardExpiry) {
    level = "critical";
    score = Math.min(100, raw);
  } else if (activeException) {
    // An approved, in-date exception caps the case: nothing to remove yet.
    const ending = signals.some((s) => s.code === "EXCEPTION_ENDING_SOON");
    level = ending ? "medium" : "low";
    score = ending ? RULES.LEVEL.medium : RULES.LEVEL.low;
  } else {
    score = Math.min(99, raw);
    level =
      score >= RULES.LEVEL.high
        ? "high"
        : score >= RULES.LEVEL.medium
          ? "medium"
          : score >= RULES.LEVEL.low
            ? "low"
            : "safe";
  }

  const baseline: Recommendation =
    level === "critical" || level === "high"
      ? "recommend_removal"
      : level === "medium"
        ? "escalate"
        : "keep";

  const flagged = level === "critical" || level === "high" || level === "medium";
  // A standing decision keeps a case out of the queue — except a hard expiry
  // that a temporary exception was covering and has since lapsed.
  const lapsedSinceDecision =
    hardExpiry &&
    c.lastDecision?.payload.decision === "temporary_exception" &&
    (c.lastDecision.payload.exceptionUntil ?? "") < today;
  // A hard expiry that happened after the last decision reopens the case: the reviewer chose
  // to escalate or wait while the grant was still in date. A decision made after the limit had already
  // passed was deliberate and stands.
  const hardDate = activeException ? undefined : (latestException?.until ?? c.expiresAt);
  const expiredSinceDecision =
    hardExpiry &&
    c.status === "decided" &&
    c.lastDecision !== undefined &&
    // "Recommend removal" already is the only answer a hard expiry allows: it stands.
    c.lastDecision.payload.decision !== "recommend_removal" &&
    hardDate !== undefined &&
    toDay(new Date(c.lastDecision.at)) <= hardDate
      ? hardDate
      : undefined;
  const needsReview =
    flagged && (c.status === "open" || lapsedSinceDecision || expiredSinceDecision !== undefined);

  const top = [...signals].filter((s) => !s.mitigating).sort((a, b) => b.weight - a.weight)[0];
  const headline =
    top?.text ?? signals[0]?.text ?? "In date, in use, and still matches the person's role.";

  const out: Assessment = {
    asOf: today,
    signals,
    score,
    level,
    hardExpiry,
    baseline,
    needsReview,
    headline,
  };
  if (activeException) out.activeException = activeException;
  if (expiredSinceDecision) out.expiredSinceDecision = expiredSinceDecision;
  return out;
}

export const LEVEL_ORDER: Record<RiskLevel, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  safe: 4,
};
