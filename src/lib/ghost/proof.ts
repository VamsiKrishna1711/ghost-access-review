import {
  CITATIONS_KEPT,
  RECALL_KEPT,
  type RemoteAdvice,
  type RemoteMemory,
} from "../memory-contract";
import { verifyAdvice, type AdviceEvidence, type SourceCheck } from "./advice-evidence";
import { freshAdvice, type SyncState } from "./freshness";
import {
  recommendWithMemory,
  type DecisionEvent,
  type MemoryRecommendation,
  type PrecedentMatch,
} from "./learning";
import { sortEvents } from "./ledger";
import { documentIdFor } from "./memory-docs";
import type { CaseRow, Workspace } from "./store";
import type { LedgerEvent } from "./types";

/**
 * "Prove the memory": one reviewer decision on the teacher case, and what it does to the
 * target case. Pure, and nothing here is scripted: every value is derived from the ledger
 * and from the cached cloud answer, read only through `freshAdvice`.
 */
export const PROOF = { TEACHER: "GA-1002", TARGET: "GA-1011", CONTRAST: "GA-1013" } as const;

export type RemoteProof =
  /** Cloud sync is off (or this is a pilot): nothing was asked, nothing is claimed. */
  | { state: "off" }
  /** No current Reflect answer for the target. `discarded`: an older one exists but is stale. */
  | { state: "no_answer"; discarded: boolean }
  | {
      /**
       * Source identity only, never causation.
       * cited: this bank's fresh Reflect answer lists a decision document of the teacher case.
       * recalled_only: Recall returned that document, but Reflect did not cite it.
       * not_cited: neither.
       */
      state: "cited" | "recalled_only" | "not_cited";
      advice: RemoteAdvice;
      /**
       * The cited teacher decision memory, the applied ledger event it maps to, and whether
       * that decision is relevant support for the final action (`check`).
       */
      citation: { memory: RemoteMemory; decision: DecisionEvent; check: SourceCheck } | null;
      /** Recall results that are a teacher decision document. Never support. */
      recallHits: RemoteMemory[];
      /** Everything the answer may be credited with, checked against the applied ledger. */
      evidence: AdviceEvidence;
    };

export type Proof = {
  teacher: CaseRow;
  target: CaseRow;
  /** Every decision on the teacher case in the applied ledger, oldest first. */
  teacherDecisions: DecisionEvent[];
  /** The target's local recommendation computed without any teacher decision. */
  before: MemoryRecommendation;
  /** The target's recommendation with the whole ledger. */
  after: MemoryRecommendation;
  /** The standing teacher decision the local recommendation counts, if any. */
  cited: PrecedentMatch | null;
  changed: boolean;
  /** A case past a hard expiry, to show what memory cannot do. Null if the ledger has none. */
  contrast: CaseRow | null;
  remote: RemoteProof;
};

export type ProofResult = { ok: true; proof: Proof } | { ok: false; missing: string[] };

/** Every reviewer decision on the teacher case in the ledger as applied on the review date. */
export const teacherDecisionsIn = (applied: readonly LedgerEvent[]): DecisionEvent[] =>
  sortEvents(applied).filter(
    (e): e is DecisionEvent =>
      e.type === "decision.recorded" && e.payload.grantId === PROOF.TEACHER,
  );

/**
 * What may be claimed about Hindsight for the target case. Nothing is claimed unless sync is
 * on and the answer is fresh for this ledger, review date and bank (`freshAdvice`). The
 * teacher decision ids come only from the applied ledger given here, and the rule-only answer
 * only from the target's own assessment: nothing is taken from the remote answer on trust.
 * `state` says what Reflect lists as a source; whether that source supports the final action
 * is `citation.check` and `evidence.support`. A citation is never treated as the cause.
 */
export function remoteProof(
  sync: SyncState,
  target: Pick<CaseRow, "c" | "a">,
  ledger: string,
  /** The ledger as applied on the review date. */
  applied: readonly LedgerEvent[],
): RemoteProof {
  if (!sync.enabled || sync.bankId === null) return { state: "off" };
  const advice = freshAdvice(sync, target, ledger);
  if (!advice) return { state: "no_answer", discarded: Boolean(sync.advice[target.c.grantId]) };
  const ids = new Map(teacherDecisionsIn(applied).map((d) => [documentIdFor(d), d]));
  const isTeacher = (m: RemoteMemory) => m.documentId !== null && ids.has(m.documentId);
  const evidence = verifyAdvice(advice, target, applied);
  const memory = advice.citations.slice(0, CITATIONS_KEPT).find(isTeacher) ?? null;
  const check = memory
    ? evidence.citedDecisions.find((c) => c.documentId === memory.documentId)
    : undefined;
  const recallHits = advice.recalled.slice(0, RECALL_KEPT).filter(isTeacher);
  return {
    state: memory && check ? "cited" : recallHits.length > 0 ? "recalled_only" : "not_cited",
    advice,
    citation: memory && check ? { memory, decision: check.decision, check } : null,
    recallHits,
    evidence,
  };
}

export function buildProof(ws: Workspace, sync: SyncState): ProofResult {
  const find = (id: string) => ws.rows.find((r) => r.c.grantId === id);
  const teacher = find(PROOF.TEACHER);
  const target = find(PROOF.TARGET);
  if (!teacher || !target) {
    const missing: string[] = [];
    if (!teacher) missing.push(PROOF.TEACHER);
    if (!target) missing.push(PROOF.TARGET);
    return { ok: false, missing };
  }
  const teacherDecisions = teacherDecisionsIn(ws.applied);
  const before = recommendWithMemory(
    target.c,
    target.a,
    ws.precedents.filter((p) => p.grantId !== PROOF.TEACHER),
  );
  const after = target.m;
  const cited =
    [...after.matches]
      .filter((m) => m.precedent.grantId === PROOF.TEACHER)
      .sort((x, y) => y.precedent.at.localeCompare(x.precedent.at))[0] ?? null;
  const preferred = find(PROOF.CONTRAST);
  const hard = ws.rows.filter((r) => r.a.hardExpiry);
  const contrast =
    (preferred?.a.hardExpiry ? preferred : undefined) ??
    hard.find((r) => r.m.matches.length > 0) ??
    hard[0] ??
    null;
  return {
    ok: true,
    proof: {
      teacher,
      target,
      teacherDecisions,
      before,
      after,
      cited,
      changed: before.recommendation !== after.recommendation,
      contrast,
      remote: remoteProof(sync, target, ws.fingerprint, ws.applied),
    },
  };
}
