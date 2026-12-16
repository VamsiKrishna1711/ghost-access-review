import type { RemoteAdvice, RemoteMemory } from "../memory-contract";
import { verifyAdvice, type AdviceEvidence } from "./advice-evidence";
import { freshAdvice, type SyncState } from "./freshness";
import {
  recommendWithMemory,
  type DecisionEvent,
  type MemoryRecommendation,
  type PrecedentMatch,
} from "./learning";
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
       * cited: this bank's fresh Reflect answer cites a decision document of the teacher case.
       * recalled_only: Recall returned that document, but Reflect did not cite it.
       * not_cited: neither.
       */
      state: "cited" | "recalled_only" | "not_cited";
      advice: RemoteAdvice;
      /** The cited teacher decision memory, with the local event it maps to. */
      citation: { memory: RemoteMemory; decision: DecisionEvent } | null;
      /** Recall results that are a teacher decision document. */
      recallHits: RemoteMemory[];
      /** Everything the answer may be credited with, checked against the applied ledger. */
      evidence: AdviceEvidence;
    };

export type Proof = {
  teacher: CaseRow;
  target: CaseRow;
  /** Every decision ever recorded on the teacher case, oldest first. */
  teacherDecisions: DecisionEvent[];
  /** The target's recommendation computed without any teacher decision. */
  before: MemoryRecommendation;
  /** The target's recommendation with the whole ledger. */
  after: MemoryRecommendation;
  /** The teacher decision the local recommendation cites, if any. */
  cited: PrecedentMatch | null;
  changed: boolean;
  /** A case past a hard expiry, to show what memory cannot do. Null if the ledger has none. */
  contrast: CaseRow | null;
  remote: RemoteProof;
};

export type ProofResult = { ok: true; proof: Proof } | { ok: false; missing: string[] };

const decisionDocIds = (decisions: readonly DecisionEvent[]) =>
  new Map(decisions.map((d) => [documentIdFor(d), d]));

/**
 * What may be claimed about Hindsight for the target case. A remote citation is claimed only
 * when sync is on and the answer is fresh for this ledger, review date and bank, and Reflect
 * itself lists a memory whose document is a decision on the teacher case in this ledger.
 */
export function remoteProof(
  sync: SyncState,
  target: Pick<CaseRow, "c" | "a">,
  ledger: string,
  teacherDecisions: readonly DecisionEvent[],
  /** The ledger as applied on the review date. Citations are verified against it. */
  applied: readonly LedgerEvent[] = teacherDecisions,
  baseline: RemoteAdvice["recommendation"] = null,
): RemoteProof {
  if (!sync.enabled || sync.bankId === null) return { state: "off" };
  const advice = freshAdvice(sync, target, ledger);
  if (!advice) return { state: "no_answer", discarded: Boolean(sync.advice[target.c.grantId]) };
  const ids = decisionDocIds(teacherDecisions);
  const isTeacher = (m: RemoteMemory) => m.documentId !== null && ids.has(m.documentId);
  const memory = advice.citations.find(isTeacher) ?? null;
  const decision = memory?.documentId ? ids.get(memory.documentId) : undefined;
  const recallHits = advice.recalled.filter(isTeacher);
  return {
    state: memory && decision ? "cited" : recallHits.length > 0 ? "recalled_only" : "not_cited",
    advice,
    citation: memory && decision ? { memory, decision } : null,
    recallHits,
    evidence: verifyAdvice(advice, applied, baseline ?? advice.recommendation ?? "keep"),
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
  const teacherDecisions = teacher.c.decisions;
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
      remote: remoteProof(
        sync,
        target,
        ws.fingerprint,
        teacherDecisions,
        ws.applied,
        target.a.baseline,
      ),
    },
  };
}
