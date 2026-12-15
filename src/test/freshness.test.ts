import { describe, expect, it } from "vitest";

import {
  docHash,
  docSyncFor,
  freshAdvice,
  freshSync,
  ledgerFingerprint,
  loadSyncState,
  pruneSync,
  reconcileBank,
  withEnabled,
  type DocSync,
  type SyncState,
} from "@/lib/ghost/freshness";
import { buildCases } from "@/lib/ghost/ledger";
import { buildMemoryDocs } from "@/lib/ghost/memory-docs";
import type { Rec, RemoteAdvice } from "@/lib/memory-contract";

import { NOW, decide, seed, view } from "./ghost-fixtures";

const BANK = "bank-a";
const advice = (grantId: string, recommendation: Rec, bankId = BANK): RemoteAdvice => ({
  grantId,
  bankId,
  generatedAt: NOW.toISOString(),
  text: "answer",
  modelRecommendation: recommendation,
  recommendation,
  overriddenByHardExpiry: false,
  citations: [],
  recalled: [],
});
const docsOf = (events: ReturnType<typeof seed>) => buildMemoryDocs(events, buildCases(events));

function cached(grantId: string, rec: Rec, events = seed()): SyncState {
  const row = view(events, grantId);
  return {
    ...freshSync(),
    enabled: true,
    bankId: BANK,
    advice: {
      [grantId]: {
        basis: { ledger: ledgerFingerprint(events), asOf: row.a.asOf },
        advice: advice(grantId, rec),
      },
    },
  };
}

describe("cached AI advice is shown only while its basis holds", () => {
  it("is shown for the exact ledger, date and bank it was made for", () => {
    const events = seed();
    const sync = cached("GA-1011", "escalate");
    expect(
      freshAdvice(sync, view(events, "GA-1011"), ledgerFingerprint(events))?.recommendation,
    ).toBe("escalate");
  });

  it("is hidden after any ledger change, even on another case", () => {
    const sync = cached("GA-1011", "escalate");
    const changed = decide(seed(), "GA-1002", "temporary_exception", { until: "2027-01-14" });
    expect(freshAdvice(sync, view(changed, "GA-1011"), ledgerFingerprint(changed))).toBeNull();
  });

  it("is hidden when the review date differs, including the next day", () => {
    const events = seed();
    const sync = cached("GA-1011", "escalate");
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    expect(
      freshAdvice(sync, view(events, "GA-1011", tomorrow), ledgerFingerprint(events)),
    ).toBeNull();
  });

  it("is hidden and dropped after a bank switch or opt-out", () => {
    const events = seed();
    const row = view(events, "GA-1011");
    const fp = ledgerFingerprint(events);
    const sync = cached("GA-1011", "escalate");
    const switched = reconcileBank(sync, "bank-b");
    expect(switched.advice).toEqual({});
    expect(freshAdvice(switched, row, fp)).toBeNull();
    // An answer naming another bank than the one in use is never shown.
    expect(freshAdvice({ ...sync, bankId: "bank-b" }, row, fp)).toBeNull();
    expect(freshAdvice({ ...sync, bankId: null }, row, fp)).toBeNull();
    const off = withEnabled(sync, false);
    expect(off.advice).toEqual({});
    expect(freshAdvice({ ...sync, enabled: false }, row, fp)).toBeNull();
    expect(reconcileBank(sync, BANK)).toBe(sync);
  });

  it("never shows a cached Keep (or anything but removal) against a hard expiry", () => {
    const events = seed();
    const row = view(events, "GA-1013");
    expect(row.a.hardExpiry).toBe(true);
    const fp = ledgerFingerprint(events);
    for (const rec of ["keep", "temporary_exception", "escalate"] as const)
      expect(freshAdvice(cached("GA-1013", rec), row, fp)).toBeNull();
    expect(freshAdvice(cached("GA-1013", "recommend_removal"), row, fp)?.recommendation).toBe(
      "recommend_removal",
    );
  });

  it("pruning drops stale advice and keeps current advice", () => {
    const events = seed();
    const sync = cached("GA-1011", "escalate");
    const asOf = view(events, "GA-1011").a.asOf;
    const same = { ledger: ledgerFingerprint(events), asOf, docs: docsOf(events) };
    expect(pruneSync(sync, same)).toBe(sync);
    expect(pruneSync(sync, { ...same, asOf: "2026-12-16" }).advice).toEqual({});
    expect(pruneSync(sync, { ...same, ledger: "other" }).advice).toEqual({});
  });
});

describe("sync confirmations are scoped to bank and document content", () => {
  const mark = (hash: string): DocSync => ({
    status: "confirmed",
    hash,
    checks: 1,
    updatedAt: NOW.toISOString(),
  });

  it("a confirmation only counts for the content that was sent", () => {
    const [doc] = docsOf(seed());
    if (!doc) throw new Error("no docs");
    const sync: SyncState = {
      ...freshSync(),
      bankId: BANK,
      docs: { [doc.documentId]: mark(docHash(doc)) },
    };
    expect(docSyncFor(sync, doc)?.status).toBe("confirmed");
    expect(docSyncFor(sync, { ...doc, content: `${doc.content} (edited)` })).toBeNull();
    expect(docSyncFor(sync, { ...doc, tags: [...doc.tags, "x"] })).toBeNull();
  });

  it("a bank switch clears confirmations; an unchanged ledger keeps them all", () => {
    const events = seed();
    const docs = docsOf(events);
    const sync: SyncState = {
      ...freshSync(),
      bankId: BANK,
      docs: Object.fromEntries(docs.map((d) => [d.documentId, mark(docHash(d))])),
    };
    expect(reconcileBank(sync, "bank-b").docs).toEqual({});
    // Appending an event leaves earlier documents unchanged: nothing to resend but the new one.
    const more = decide(events, "GA-1002", "escalate", { id: "dec-x" });
    const kept = pruneSync(sync, {
      ledger: ledgerFingerprint(more),
      asOf: "2026-12-15",
      docs: docsOf(more),
    });
    expect(kept).toBe(sync);
    const unsent = docsOf(more).filter((d) => !docSyncFor(kept, d));
    expect(unsent.map((d) => d.documentId)).toEqual(["ga-dec-dec-x"]);
    // A replaced ledger keeps only marks whose documents are byte-identical.
    const [first, ...rest] = docs;
    if (!first) throw new Error("no docs");
    const pruned = pruneSync(sync, {
      ledger: "x",
      asOf: "2026-12-15",
      docs: [{ ...first, content: "changed" }, ...rest.slice(0, 3)],
    });
    expect(Object.keys(pruned.docs).sort()).toEqual(
      rest
        .slice(0, 3)
        .map((d) => d.documentId)
        .sort(),
    );
  });

  it("saved state without a bank or content hash is not trusted", () => {
    const old = {
      version: 1,
      enabled: true,
      docs: { "ga-evt-evt-0001": { status: "confirmed", checks: 1, updatedAt: "x" } },
      advice: { "GA-1011": advice("GA-1011", "keep") },
      lastError: null,
    };
    const loaded = loadSyncState(old);
    expect(loaded.enabled).toBe(true);
    expect(loaded.docs).toEqual({});
    expect(loaded.advice).toEqual({});
    expect(loadSyncState("garbage")).toEqual(freshSync());
  });
});
