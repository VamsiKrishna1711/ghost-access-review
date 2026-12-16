import { describe, expect, it } from "vitest";

import { freshSync, pruneSync, type SyncState } from "@/lib/ghost/freshness";
import { buildCases } from "@/lib/ghost/ledger";
import { buildMemoryDocs } from "@/lib/ghost/memory-docs";
import { PROOF, buildProof, remoteProof } from "@/lib/ghost/proof";
import { deriveWorkspace } from "@/lib/ghost/store";
import type { LedgerEvent } from "@/lib/ghost/types";
import type { RemoteAdvice, RemoteMemory } from "@/lib/memory-contract";

import { NOW, decide, seed } from "./ghost-fixtures";

const BANK = "bank-a";
const DEC = "dec-teach";
const DOC = `ga-dec-${DEC}`;
const ws = (events: LedgerEvent[], asOf: string | null = null) =>
  deriveWorkspace({ version: 1, events, reviewer: "tester", asOf }, NOW);
const taught = () =>
  decide(seed(), PROOF.TEACHER, "temporary_exception", { id: DEC, until: "2027-01-14" });
const mem = (documentId: string | null, id = "m1"): RemoteMemory => ({
  id,
  text: "Reviewer chose a temporary exception.",
  type: "experience",
  documentId,
  occurredAt: null,
});
const advice = (over: Partial<RemoteAdvice> = {}): RemoteAdvice => ({
  grantId: PROOF.TARGET,
  bankId: BANK,
  generatedAt: NOW.toISOString(),
  text: "answer",
  modelRecommendation: "temporary_exception",
  recommendation: "temporary_exception",
  overriddenByHardExpiry: false,
  citations: [],
  recalled: [],
  ...over,
});
/** Sync state holding one answer for the target, produced for exactly this ledger. */
function cached(events: LedgerEvent[], a: RemoteAdvice, over: Partial<SyncState> = {}): SyncState {
  const w = ws(events);
  const row = w.rows.find((r) => r.c.grantId === PROOF.TARGET);
  if (!row) throw new Error("no target");
  return {
    ...freshSync(),
    enabled: true,
    bankId: BANK,
    advice: { [PROOF.TARGET]: { basis: { ledger: w.fingerprint, asOf: row.a.asOf }, advice: a } },
    ...over,
  };
}
const proofOf = (events: LedgerEvent[], sync: SyncState, asOf: string | null = null) => {
  const r = buildProof(ws(events, asOf), sync);
  if (!r.ok) throw new Error("proof unavailable");
  return r.proof;
};

describe("local proof: one decision on GA-1002 changes GA-1011", () => {
  it("shows no after-state and claims nothing before the reviewer decides", () => {
    const p = proofOf(seed(), freshSync());
    expect(p.teacherDecisions).toEqual([]);
    expect(p.cited).toBeNull();
    expect(p.changed).toBe(false);
    expect(p.after.recommendation).toBe(p.target.a.baseline);
    expect(p.before.recommendation).toBe(p.target.a.baseline);
    expect(p.remote).toEqual({ state: "off" });
  });

  it("cites the exact decision id and rationale after the reviewer decides", () => {
    const p = proofOf(taught(), freshSync());
    expect(p.before.recommendation).toBe(p.target.a.baseline);
    expect(p.after.recommendation).toBe("temporary_exception");
    expect(p.changed).toBe(true);
    expect(p.cited?.precedent.eventId).toBe(DEC);
    expect(p.cited?.precedent.rationale).toBe("Test rationale");
    expect(p.cited?.precedent.grantId).toBe(PROOF.TEACHER);
  });

  it("follows whatever was decided, not a fixed answer", () => {
    const p = proofOf(decide(seed(), PROOF.TEACHER, "escalate", { id: DEC }), freshSync());
    expect(p.after.recommendation).toBe("escalate");
    expect(p.cited?.precedent.eventId).toBe(DEC);
  });

  it("is identical after the ledger is saved and read back", () => {
    const events = JSON.parse(JSON.stringify(taught())) as LedgerEvent[];
    const p = proofOf(events, freshSync());
    expect(p.cited?.precedent.eventId).toBe(DEC);
    expect(ws(events).fingerprint).toBe(ws(taught()).fingerprint);
  });

  it("contrasts a hard-expired case that memory cannot soften", () => {
    const events = decide(taught(), "GA-1001", "temporary_exception", {
      id: "dec-soft",
      until: "2027-01-14",
    });
    const p = proofOf(events, freshSync());
    expect(p.contrast?.c.grantId).toBe(PROOF.CONTRAST);
    expect(p.contrast?.a.hardExpiry).toBe(true);
    expect(p.contrast?.m.recommendation).toBe("recommend_removal");
    expect(p.contrast?.m.blockedByHardExpiry).toBe("temporary_exception");
    expect(p.contrast?.m.matches.map((m) => m.precedent.eventId)).toContain("dec-soft");
  });

  it("reports the demo cases as missing instead of inventing a result", () => {
    const events = seed().filter(
      (e) => !("grantId" in e.payload && e.payload.grantId === PROOF.TARGET),
    );
    expect(buildProof(ws(events), freshSync())).toEqual({ ok: false, missing: [PROOF.TARGET] });
  });
});

describe("remote proof: a citation is claimed only when Reflect really cites the decision", () => {
  it("matching: fresh Reflect answer cites the GA-1002 decision document in this bank", () => {
    const events = taught();
    const a = advice({ citations: [mem("ga-evt-evt-0001", "m0"), mem(DOC)], recalled: [mem(DOC)] });
    const p = proofOf(events, cached(events, a));
    expect(p.remote.state).toBe("cited");
    if (p.remote.state !== "cited") return;
    expect(p.remote.citation?.memory.documentId).toBe(DOC);
    expect(p.remote.citation?.decision.id).toBe(DEC);
    expect(p.remote.citation?.decision.payload.rationale).toBe("Test rationale");
    expect(p.remote.recallHits).toHaveLength(1);
  });

  it("the document id is the one the app would send for that decision", () => {
    const events = taught();
    const ids = buildMemoryDocs(events, buildCases(events)).map((d) => d.documentId);
    expect(ids).toContain(DOC);
  });

  it("missing: recalled but not cited is not a citation", () => {
    const events = taught();
    const p = proofOf(events, cached(events, advice({ recalled: [mem(DOC)] })));
    expect(p.remote.state).toBe("recalled_only");
    expect("citation" in p.remote && p.remote.citation).toBeNull();
  });

  it.each([
    ["no citations at all", []],
    ["another case's decision", [mem("ga-dec-dec-other")]],
    ["an event document of GA-1002, not its decision", [mem("ga-evt-evt-0003")]],
    ["a memory with no document", [mem(null)]],
    ["a lookalike id", [mem(`${DOC}-x`)]],
  ])("missing: %s is not a citation", (_n, citations) => {
    const events = taught();
    const p = proofOf(events, cached(events, advice({ citations })));
    expect(p.remote.state).toBe("not_cited");
  });

  it("missing: a cited decision id that is not in this ledger is not a citation", () => {
    // The answer cites ga-dec-dec-teach, but GA-1002 was never decided in this ledger.
    const events = seed();
    const p = proofOf(events, cached(events, advice({ citations: [mem(DOC)] })));
    expect(p.remote.state).toBe("not_cited");
  });

  it("missing: no answer yet", () => {
    const events = taught();
    const sync = { ...freshSync(), enabled: true, bankId: BANK };
    expect(proofOf(events, sync).remote).toEqual({ state: "no_answer", discarded: false });
  });

  it("stale: an answer from before the decision is not used after the ledger changes", () => {
    const before = seed();
    const sync = cached(before, advice({ citations: [mem(DOC)] }));
    const p = proofOf(taught(), sync);
    expect(p.remote).toEqual({ state: "no_answer", discarded: true });
    // and the store's pruning removes it altogether
    const w = ws(taught());
    const pruned = pruneSync(sync, { ledger: w.fingerprint, asOf: "2026-12-15", docs: [] });
    expect(proofOf(taught(), pruned).remote).toEqual({ state: "no_answer", discarded: false });
  });

  it("stale: a changed review date drops the claim", () => {
    const events = taught();
    const sync = cached(events, advice({ citations: [mem(DOC)] }));
    expect(proofOf(events, sync, "2026-12-16").remote.state).toBe("no_answer");
  });

  it("stale: an answer from another bank drops the claim", () => {
    const events = taught();
    const a = advice({ citations: [mem(DOC)] });
    expect(proofOf(events, cached(events, a, { bankId: "bank-b" })).remote.state).toBe("no_answer");
    expect(proofOf(events, cached(events, a, { bankId: null })).remote.state).toBe("off");
  });

  it("stale: opting out drops the claim", () => {
    const events = taught();
    const sync = cached(events, advice({ citations: [mem(DOC)] }), { enabled: false });
    expect(proofOf(events, sync).remote).toEqual({ state: "off" });
  });

  it("remoteProof reads the teacher decisions from the applied ledger, and a citation is not support", () => {
    const events = decide(taught(), PROOF.TEACHER, "escalate", { id: "dec-second" });
    const w = ws(events);
    const row = w.rows.find((r) => r.c.grantId === PROOF.TARGET);
    if (!row) throw new Error("rows");
    // The answer says "temporary exception" and cites the standing decision, which says "escalate".
    const sync = cached(events, advice({ citations: [mem("ga-dec-dec-second")] }));
    const r = remoteProof(sync, row, w.fingerprint, w.applied);
    expect(r.state).toBe("cited");
    if (r.state !== "cited") return;
    expect(r.citation?.decision.id).toBe("dec-second");
    expect(r.citation?.check.applicable).toBe(true);
    expect(r.citation?.check.agrees).toBe(false);
    expect(r.evidence.support).toBe("contradicted");
    // Against a ledger without that decision the same answer cites nothing.
    const without = remoteProof(sync, row, w.fingerprint, taught());
    expect(without.state).toBe("not_cited");
  });
});
