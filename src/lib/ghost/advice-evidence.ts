import type { Rec, RemoteAdvice, RemoteMemory } from "../memory-contract";
import type { DecisionEvent } from "./learning";
import { documentIdFor } from "./memory-docs";
import { DECISION_LABELS, type LedgerEvent } from "./types";

/**
 * What a Hindsight answer may be credited with. Pure. The model's own wording is never
 * evidence: a past reviewer decision is attributed only when the answer's source list holds a
 * memory whose document id is exactly the document of a decision event in the ledger given
 * here (the demo ledger as applied on the review date).
 */
export type VerifiedDecision = { documentId: string; decision: DecisionEvent; memoryText: string };
export type VerifiedEvent = { documentId: string; event: LedgerEvent };

export type AdviceEvidence = {
  /** Reflect listed these as sources and each is a reviewer decision in this ledger. */
  citedDecisions: VerifiedDecision[];
  /** Recall returned these decisions, but Reflect did not list them as sources. */
  recalledDecisions: VerifiedDecision[];
  /** Sources that are ledger evidence (grant, transfer, project end…), not reviewer decisions. */
  citedEvents: VerifiedEvent[];
  /** Sources that match no event in this ledger. Nothing is claimed for them. */
  unverifiedCitations: number;
  /** Reviewer decisions that exist in this ledger on the review date. */
  ledgerDecisions: number;
  /**
   * verified: at least one cited reviewer decision. recalled_only: Recall found one, Reflect
   * did not cite it. none: no reviewer decision of this ledger is behind the answer.
   */
  precedent: "verified" | "recalled_only" | "none";
  /** The answer differs from the rule-only answer without a verified reviewer decision. */
  unsupportedChange: boolean;
  /** Safe summary, built only from matched ids and the ledger's own decision records. */
  summary: string[];
};

const describe = (d: DecisionEvent) =>
  `[${d.id}] ${d.payload.grantId}: ${DECISION_LABELS[d.payload.decision]}${d.payload.exceptionUntil ? ` until ${d.payload.exceptionUntil}` : ""}, reviewer ${d.actor}, “${d.payload.rationale}”`;

export function verifyAdvice(
  advice: Pick<RemoteAdvice, "citations" | "recalled" | "recommendation">,
  events: readonly LedgerEvent[],
  baseline: Rec,
): AdviceEvidence {
  const byDoc = new Map(events.map((e) => [documentIdFor(e), e]));
  const ledgerDecisions = events.filter((e) => e.type === "decision.recorded").length;

  const citedDecisions = new Map<string, VerifiedDecision>();
  const citedEvents = new Map<string, VerifiedEvent>();
  let unverifiedCitations = 0;
  const match = (m: RemoteMemory) => (m.documentId ? byDoc.get(m.documentId) : undefined);
  for (const m of advice.citations) {
    const e = match(m);
    if (!e || !m.documentId) {
      unverifiedCitations++;
      continue;
    }
    if (e.type === "decision.recorded") {
      if (!citedDecisions.has(m.documentId))
        citedDecisions.set(m.documentId, {
          documentId: m.documentId,
          decision: e,
          memoryText: m.text,
        });
    } else if (!citedEvents.has(m.documentId))
      citedEvents.set(m.documentId, { documentId: m.documentId, event: e });
  }
  const recalledDecisions = new Map<string, VerifiedDecision>();
  for (const m of advice.recalled) {
    const e = match(m);
    if (!e || !m.documentId || e.type !== "decision.recorded") continue;
    if (citedDecisions.has(m.documentId) || recalledDecisions.has(m.documentId)) continue;
    recalledDecisions.set(m.documentId, {
      documentId: m.documentId,
      decision: e,
      memoryText: m.text,
    });
  }

  const cited = [...citedDecisions.values()];
  const recalled = [...recalledDecisions.values()];
  const precedent = cited.length > 0 ? "verified" : recalled.length > 0 ? "recalled_only" : "none";
  const unsupportedChange =
    precedent !== "verified" &&
    advice.recommendation !== null &&
    advice.recommendation !== baseline;

  const summary: string[] = [];
  if (cited.length > 0) {
    summary.push(
      `Hindsight’s answer lists ${cited.length} reviewer decision${cited.length === 1 ? "" : "s"} from this ledger as a source:`,
      ...cited.map((c) => describe(c.decision)),
    );
  } else if (ledgerDecisions === 0) {
    summary.push(
      "This ledger holds no reviewer decision on the review date, so no reviewer precedent exists. Anything the model says about past reviewer decisions is unsupported.",
    );
  } else {
    summary.push(
      "Hindsight’s answer lists no reviewer decision from this ledger as a source, so no reviewer precedent is attributed to it.",
    );
  }
  if (recalled.length > 0)
    summary.push(
      `Recall only, not cited by the answer: ${recalled.map((c) => `[${c.decision.id}] ${c.decision.payload.grantId}`).join(", ")}.`,
    );
  if (citedEvents.size > 0)
    summary.push(
      `It also lists ${citedEvents.size} ledger evidence record${citedEvents.size === 1 ? "" : "s"} (${[...citedEvents.values()].map((c) => `[${c.event.id}]`).join(" ")}). These are facts such as a grant, a transfer or a project ending, not reviewer decisions.`,
    );
  if (unverifiedCitations > 0)
    summary.push(
      `${unverifiedCitations} listed source${unverifiedCitations === 1 ? "" : "s"} could not be matched to this ledger and ${unverifiedCitations === 1 ? "is" : "are"} not used.`,
    );
  if (unsupportedChange)
    summary.push(
      "The remote recommendation differs from the rule-only answer without a verified reviewer decision behind it. Treat it as the model’s opinion.",
    );

  return {
    citedDecisions: cited,
    recalledDecisions: recalled,
    citedEvents: [...citedEvents.values()],
    unverifiedCitations,
    ledgerDecisions,
    precedent,
    unsupportedChange,
    summary,
  };
}
