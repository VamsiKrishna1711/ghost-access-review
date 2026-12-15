import { toCsv } from "./csv";
import { SIGNAL_LABELS } from "./risk";
import type { CaseRow, LedgerState } from "./store";
import { DECISION_LABELS, RISK_LEVELS, addDays, type Decision, type RiskLevel } from "./types";

/**
 * The owner's review report. Pure: everything here is derived from the ledger projection
 * it is given. Nothing is estimated, and money is only ever what the uploaded file stated.
 */
export type ReportStatus = "pending" | "decided" | "no_finding";
export type SavingsNote =
  "counted" | "same_seat_counted_once" | "not_priced" | "other_access_remains" | null;

export type ReportRow = {
  grantId: string;
  personId: string;
  personName: string;
  resource: string;
  privilege: string;
  grantedOn: string;
  expiresOn: string | null;
  lastUsedOn: string | null;
  level: RiskLevel;
  score: number;
  status: ReportStatus;
  /** Plain-language reasons from the rule engine. */
  reasons: string[];
  /** Ledger event ids the reasons rest on. */
  evidenceIds: string[];
  ruleRecommendation: string;
  decision: Decision | null;
  decidedOn: string | null;
  reviewer: string | null;
  rationale: string | null;
  exceptionUntil: string | null;
  nextAction: string;
  monthlySeatCostInr: number | null;
  /** Rupees this grant adds to the potential subtotal; 0 unless `savingsNote` is "counted". */
  potentialSavingInr: number;
  savingsNote: SavingsNote;
};

export type Savings = {
  /** Sum of counted seats, in rupees. Potential only; never realized by this app. */
  subtotalInr: number;
  seatsCounted: number;
  /** Grants with a standing "recommend removal" decision. */
  removalGrants: number;
  removalGrantsPriced: number;
  /** Seats left out because the person keeps other access to the same resource. */
  seatsOtherAccessRemains: number;
  /** Seats left out because no grant on them has a cost in the file. */
  seatsNotPriced: number;
  /** Counted seats whose grants listed different costs (the highest was used). */
  seatsWithDifferingCosts: number;
  grantsPriced: number;
  grantsTotal: number;
  assumptions: string[];
};

export type Report = {
  scope: {
    kind: "pilot" | "demo";
    label: string;
    sourceFile: string | null;
    importedAt: string | null;
    reviewDate: string;
    generatedAt: string;
    reviewer: string;
    grants: number;
    people: number;
    resources: number;
    ledgerEvents: number;
    earliestGrant: string | null;
    latestGrant: string | null;
  };
  counts: {
    pending: number;
    decided: number;
    noFinding: number;
    byLevel: Record<RiskLevel, number>;
    byDecision: Record<Decision, number>;
    pastHardExpiry: number;
  };
  rows: ReportRow[];
  savings: Savings;
};

const paise = (inr: number) => Math.round(inr * 100);

export function formatInr(inr: number): string {
  return `₹${inr.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const STATUS_LABELS: Record<ReportStatus, string> = {
  pending: "Pending review",
  decided: "Decided",
  no_finding: "No finding",
};
export const SAVINGS_NOTE_LABELS: Record<Exclude<SavingsNote, null>, string> = {
  counted: "Counted in potential savings",
  same_seat_counted_once: "Same seat as another grant; counted once",
  not_priced: "No seat cost in file; adds ₹0",
  other_access_remains: "Not counted: person keeps other access to this resource",
};

function nextAction(status: ReportStatus, decision: Decision | null, until: string | null) {
  if (status === "pending") return "Reviewer to record a decision.";
  if (status === "no_finding") return "None.";
  if (decision === "recommend_removal")
    return "Owner to ask the system administrator to remove this access. Ghost Access has not removed it.";
  if (decision === "temporary_exception")
    return until
      ? `Keep until ${until}; review again on ${addDays(until, 1)}.`
      : "Review again when the exception ends.";
  return "Resource owner or security to make the call; then record it.";
}

export function buildReport(
  ws: { state: LedgerState; now: Date; rows: readonly CaseRow[] },
  generatedAt: Date,
): Report {
  const reviewDate = ws.now.toISOString().slice(0, 10);
  const rows: ReportRow[] = ws.rows.map(({ c, a }) => {
    const decided = c.status === "decided" && !a.needsReview && c.lastDecision !== undefined;
    const status: ReportStatus = a.needsReview ? "pending" : decided ? "decided" : "no_finding";
    const d = decided ? c.lastDecision : undefined;
    const decision = d?.payload.decision ?? null;
    const until = d?.payload.exceptionUntil ?? null;
    return {
      grantId: c.grantId,
      personId: c.personId,
      personName: c.personName,
      resource: c.resource,
      privilege: c.privilege,
      grantedOn: c.grantedAt.slice(0, 10),
      expiresOn: c.expiresAt ?? null,
      lastUsedOn: c.lastUsedAt ? c.lastUsedAt.slice(0, 10) : null,
      level: a.level,
      score: a.score,
      status,
      reasons: a.signals.map((s) => `${SIGNAL_LABELS[s.code]}: ${s.text}`),
      evidenceIds: [...new Set(a.signals.flatMap((s) => s.eventIds))].filter(Boolean),
      ruleRecommendation: DECISION_LABELS[a.baseline],
      decision,
      decidedOn: d ? d.at.slice(0, 10) : null,
      reviewer: d?.actor ?? null,
      rationale: d?.payload.rationale ?? null,
      exceptionUntil: until,
      nextAction: nextAction(status, decision, until),
      monthlySeatCostInr: c.monthlySeatCostInr ?? null,
      potentialSavingInr: 0,
      savingsNote: null,
    };
  });

  // ── Potential savings: one seat = one person on one resource ──
  const seats = new Map<string, ReportRow[]>();
  for (const r of rows) {
    const key = `${r.personId}\u0000${r.resource}`;
    seats.set(key, [...(seats.get(key) ?? []), r]);
  }
  const isRemoval = (r: ReportRow) => r.status === "decided" && r.decision === "recommend_removal";
  let subtotalPaise = 0;
  let seatsCounted = 0;
  let seatsOtherAccessRemains = 0;
  let seatsNotPriced = 0;
  let seatsWithDifferingCosts = 0;
  for (const seat of seats.values()) {
    const removal = seat.filter(isRemoval);
    if (removal.length === 0) continue;
    if (removal.length < seat.length) {
      seatsOtherAccessRemains++;
      for (const r of removal) r.savingsNote = "other_access_remains";
      continue;
    }
    const priced = seat.filter((r) => r.monthlySeatCostInr !== null);
    if (priced.length === 0) {
      seatsNotPriced++;
      for (const r of seat) r.savingsNote = "not_priced";
      continue;
    }
    const top = priced.reduce((best, r) =>
      (r.monthlySeatCostInr ?? 0) > (best.monthlySeatCostInr ?? 0) ? r : best,
    );
    if (new Set(priced.map((r) => paise(r.monthlySeatCostInr ?? 0))).size > 1)
      seatsWithDifferingCosts++;
    for (const r of seat) r.savingsNote = r === top ? "counted" : "same_seat_counted_once";
    top.potentialSavingInr = top.monthlySeatCostInr ?? 0;
    subtotalPaise += paise(top.potentialSavingInr);
    seatsCounted++;
  }
  const removalRows = rows.filter(isRemoval);
  const grantsPriced = rows.filter((r) => r.monthlySeatCostInr !== null).length;

  const byLevel = Object.fromEntries(RISK_LEVELS.map((l) => [l, 0])) as Record<RiskLevel, number>;
  const byDecision: Record<Decision, number> = {
    recommend_removal: 0,
    temporary_exception: 0,
    escalate: 0,
  };
  for (const r of rows) {
    byLevel[r.level]++;
    if (r.status === "decided" && r.decision) byDecision[r.decision]++;
  }
  const grantDays = rows.map((r) => r.grantedOn).sort();
  const src = ws.state.source ?? null;

  return {
    scope: {
      kind: src ? "pilot" : "demo",
      label: src ? "Pilot: uploaded access snapshot" : "Synthetic demo ledger (invented data)",
      sourceFile: src?.fileName ?? null,
      importedAt: src?.importedAt ?? null,
      reviewDate,
      generatedAt: generatedAt.toISOString(),
      reviewer: ws.state.reviewer,
      grants: rows.length,
      people: new Set(rows.map((r) => r.personId)).size,
      resources: new Set(rows.map((r) => r.resource)).size,
      ledgerEvents: ws.state.events.length,
      earliestGrant: grantDays[0] ?? null,
      latestGrant: grantDays.at(-1) ?? null,
    },
    counts: {
      pending: rows.filter((r) => r.status === "pending").length,
      decided: rows.filter((r) => r.status === "decided").length,
      noFinding: rows.filter((r) => r.status === "no_finding").length,
      byLevel,
      byDecision,
      pastHardExpiry: ws.rows.filter((r) => r.a.hardExpiry).length,
    },
    rows,
    savings: {
      subtotalInr: subtotalPaise / 100,
      seatsCounted,
      removalGrants: removalRows.length,
      removalGrantsPriced: removalRows.filter((r) => r.monthlySeatCostInr !== null).length,
      seatsOtherAccessRemains,
      seatsNotPriced,
      seatsWithDifferingCosts,
      grantsPriced,
      grantsTotal: rows.length,
      assumptions: [
        "Potential, not realized: Ghost Access removes no access and cancels no licence. Money is saved only if the owner removes the access and the vendor then bills less.",
        "Costs are the monthly_seat_cost_inr values in the uploaded file. They have not been checked against invoices.",
        "Only grants with a standing reviewer decision of “Recommend removal” count. Pending, excepted and escalated grants add nothing.",
        "A seat is one person on one resource. It is counted once, at the highest cost listed for it, and only when every grant that person holds on that resource is recommended for removal.",
        "Grants without a cost add ₹0. Nothing is estimated for them.",
        "Contract terms, minimum commitments, notice periods and taxes are not considered.",
      ],
    },
  };
}

export const RESULTS_HEADINGS = [
  "grant_id",
  "person_id",
  "display_name",
  "resource",
  "privilege",
  "granted_on",
  "expires_on",
  "last_used_on",
  "risk_level",
  "risk_score",
  "status",
  "reasons",
  "evidence_event_ids",
  "rule_recommendation",
  "decision",
  "decided_on",
  "reviewer",
  "rationale",
  "exception_until",
  "next_action",
  "monthly_seat_cost_inr",
  "potential_monthly_saving_inr",
  "savings_note",
] as const;

/** Results as a spreadsheet-safe CSV: one row per grant, same order as the report. */
export function reportCsv(report: Report): string {
  return toCsv([
    [...RESULTS_HEADINGS],
    ...report.rows.map((r) => [
      r.grantId,
      r.personId,
      r.personName,
      r.resource,
      r.privilege,
      r.grantedOn,
      r.expiresOn,
      r.lastUsedOn,
      r.level,
      r.score,
      STATUS_LABELS[r.status],
      r.reasons.join(" | "),
      r.evidenceIds.join(" "),
      r.ruleRecommendation,
      r.decision ? DECISION_LABELS[r.decision] : null,
      r.decidedOn,
      r.reviewer,
      r.rationale,
      r.exceptionUntil,
      r.nextAction,
      r.monthlySeatCostInr,
      r.savingsNote === "counted" ? r.potentialSavingInr : null,
      r.savingsNote ? SAVINGS_NOTE_LABELS[r.savingsNote] : null,
    ]),
  ]);
}
