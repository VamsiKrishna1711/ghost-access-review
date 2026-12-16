import { buildCases, type AccessCase } from "@/lib/ghost/ledger";
import { extractPrecedents, recommendWithMemory } from "@/lib/ghost/learning";
import { assess } from "@/lib/ghost/risk";
import { buildSeed } from "@/lib/ghost/seed";
import type { Decision, LedgerEvent } from "@/lib/ghost/types";

export const NOW = new Date("2026-12-15T12:00:00.000Z");
export const seed = () => buildSeed(NOW);

export function view(events: LedgerEvent[], grantId: string, now = NOW) {
  const cases = buildCases(events);
  const c = cases.find((x) => x.grantId === grantId) as AccessCase;
  const a = assess(c, now);
  const m = recommendWithMemory(c, a, extractPrecedents(events, cases, a.asOf));
  return { c, a, m };
}

/** Records a decision exactly as the app does: with the facts on screen at the time. */
export function decide(
  events: LedgerEvent[],
  grantId: string,
  decision: Decision,
  opts: { until?: string; at?: string; id?: string } = {},
): LedgerEvent[] {
  const { a, m } = view(events, grantId);
  const payload: Extract<LedgerEvent, { type: "decision.recorded" }>["payload"] = {
    grantId,
    decision,
    rationale: "Test rationale",
    basis: {
      riskLevel: a.level,
      signals: a.signals.map((s) => s.code),
      baseline: a.baseline,
      withMemory: m.recommendation,
      hardExpiry: a.hardExpiry,
      citedEventIds: [],
    },
  };
  if (opts.until) payload.exceptionUntil = opts.until;
  return [
    ...events,
    {
      id: opts.id ?? `dec-${grantId}-${events.length}`,
      at: opts.at ?? "2026-12-15T12:30:00.000Z",
      actor: "tester",
      type: "decision.recorded",
      payload,
    },
  ];
}
