import { describe, expect, it } from "vitest";

import { verifyAdvice } from "@/lib/ghost/advice-evidence";
import { freshAdvice, freshSync, type SyncState } from "@/lib/ghost/freshness";
import { buildCases, eventsAsOf } from "@/lib/ghost/ledger";
import { extractPrecedents } from "@/lib/ghost/learning";
import { PROOF, remoteProof, teacherDecisionsIn } from "@/lib/ghost/proof";
import { deriveWorkspace } from "@/lib/ghost/store";
import { addDays, type LedgerEvent } from "@/lib/ghost/types";
import type { Rec, RemoteAdvice, RemoteMemory } from "@/lib/memory-contract";

import { NOW, decide, seed, view } from "./ghost-fixtures";

/**
 * Regression tests for the Band QA review of commit c084b48 (docs/band-qa.md).
 * Review date in every test: 2026-12-15 unless a test says otherwise.
 */
const at = (day: string) => new Date(`${day}T12:00:00.000Z`);
const mem = (documentId: string | null, id = `m-${documentId}`): RemoteMemory => ({
  id,
  text: "The reviewer has a history of approving this kind of access.",
  type: "experience",
  documentId,
  occurredAt: null,
});
const answer = (
  rec: Rec | null,
  citations: RemoteMemory[] = [],
  recalled: RemoteMemory[] = [],
  over: Partial<RemoteAdvice> = {},
) => ({
  recommendation: rec,
  modelRecommendation: rec,
  overriddenByHardExpiry: false,
  citations,
  recalled,
  ...over,
});
const doc = (id: string) => `ga-dec-${id}`;
const target = (events: LedgerEvent[], grantId = "GA-1011", now = NOW) =>
  view(events, grantId, now);
const reopen = (events: LedgerEvent[], grantId: string, id = "evt-reopen"): LedgerEvent[] => [
  ...events,
  {
    id,
    at: "2026-12-15T13:00:00.000Z",
    actor: "tester",
    type: "case.reopened",
    payload: { grantId, reason: "Second look requested." },
  },
];
/** A third case with GA-1011's pattern: same resource and privilege, flagged for a transfer. */
const withTwin = (events: LedgerEvent[]): LedgerEvent[] => [
  ...events,
  {
    id: "evt-twin-grant",
    at: "2026-06-01T09:00:00.000Z",
    actor: "it-admin",
    type: "grant.created",
    payload: {
      grantId: "GA-2001",
      personId: "P-900",
      personName: "Synthetic Twin",
      team: "Finance",
      resource: "aws-billing-console",
      privilege: "write",
      reason: "Month-end billing exports",
    },
  },
  {
    id: "evt-twin-used",
    at: "2026-12-10T14:00:00.000Z",
    actor: "access-log",
    type: "access.used",
    payload: { grantId: "GA-2001" },
  },
  {
    id: "evt-twin-move",
    at: "2026-12-01T10:00:00.000Z",
    actor: "hr-feed",
    type: "role.transferred",
    payload: { personId: "P-900", fromTeam: "Finance", toTeam: "Data" },
  },
];

describe("Band QA · a citation is support only if it is relevant and agrees", () => {
  it("reproduced bug: GA-1003 removal cited for GA-1011 temporary exception is no support", () => {
    // gcp-atlas-staging / owner / project ended, versus aws-billing-console / write / transfer.
    const events = decide(seed(), "GA-1003", "recommend_removal", { id: "dec-atlas" });
    const t = target(events);
    expect(t.a.baseline).toBe("escalate");
    const ev = verifyAdvice(answer("temporary_exception", [mem(doc("dec-atlas"))]), t, events);
    // Source identity holds: it is a real decision of this ledger…
    expect(ev.citedDecisions.map((s) => s.decision.id)).toEqual(["dec-atlas"]);
    // …but it does not apply, and it chose the opposite action.
    const s = ev.citedDecisions[0];
    expect(s?.applicable).toBe(false);
    expect(s?.sharedSignals).toEqual([]);
    expect(s?.sameResource).toBe(false);
    expect(s?.samePrivilege).toBe(false);
    expect(s?.agrees).toBe(false);
    expect(ev.support).toBe("not_applicable");
    expect(ev.supporting).toEqual([]);
    expect(ev.unsupportedChange).toBe(true);
    expect(ev.summary.join(" ")).toMatch(/Treat it as the model’s opinion/);
    // The factual source and the ledger's rationale stay listed.
    expect(ev.summary[1]).toContain("[dec-atlas] GA-1003: Recommend removal");
    expect(ev.summary[1]).toContain("Test rationale");
    expect(ev.summary[1]).toContain("Does not apply: no shared flag reason");
  });

  it("an unrelated decision that happens to agree with the answer is still no support", () => {
    const events = decide(seed(), "GA-1003", "temporary_exception", {
      id: "dec-atlas",
      until: "2027-01-14",
    });
    const ev = verifyAdvice(
      answer("temporary_exception", [mem(doc("dec-atlas"))]),
      target(events),
      events,
    );
    expect(ev.citedDecisions[0]?.agrees).toBe(true);
    expect(ev.citedDecisions[0]?.applicable).toBe(false);
    expect(ev.support).toBe("not_applicable");
    expect(ev.unsupportedChange).toBe(true);
  });

  it("a relevant decision with the opposite action contradicts the answer", () => {
    const events = decide(seed(), "GA-1002", "recommend_removal", { id: "dec-a" });
    const ev = verifyAdvice(
      answer("temporary_exception", [mem(doc("dec-a"))]),
      target(events),
      events,
    );
    expect(ev.citedDecisions[0]?.applicable).toBe(true);
    expect(ev.citedDecisions[0]?.agrees).toBe(false);
    expect(ev.support).toBe("contradicted");
    expect(ev.contradicting.map((s) => s.decision.id)).toEqual(["dec-a"]);
    expect(ev.unsupportedChange).toBe(true);
  });

  it("a relevant, standing decision on another grant with the same action is support", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-a",
      until: "2027-01-14",
    });
    const ev = verifyAdvice(
      answer("temporary_exception", [mem(doc("dec-a"))]),
      target(events),
      events,
    );
    expect(ev.support).toBe("supported");
    expect(ev.supporting.map((s) => s.decision.id)).toEqual(["dec-a"]);
    expect(ev.citedDecisions[0]).toMatchObject({
      standing: "current",
      sameGrant: false,
      sameResource: true,
      samePrivilege: true,
      sharedSignals: ["ROLE_TRANSFER"],
      applicable: true,
      agrees: true,
    });
    expect(ev.unsupportedChange).toBe(false);
    expect(ev.unbackedBaseline).toBe(false);
    // Support is never worded as cause.
    expect(ev.summary.join(" ")).toMatch(/does not prove that the decision caused the answer/);
  });

  it("contradictory relevant citations are detected and credit nothing", () => {
    let events = withTwin(seed());
    events = decide(events, "GA-1002", "temporary_exception", { id: "dec-a", until: "2027-01-14" });
    events = decide(events, "GA-2001", "escalate", { id: "dec-b" });
    const ev = verifyAdvice(
      answer("temporary_exception", [mem(doc("dec-a")), mem(doc("dec-b"))]),
      target(events),
      events,
    );
    expect(ev.supporting.map((s) => s.decision.id)).toEqual(["dec-a"]);
    expect(ev.contradicting.map((s) => s.decision.id)).toEqual(["dec-b"]);
    expect(ev.support).toBe("conflicting");
    expect(ev.unsupportedChange).toBe(true);
  });

  it("a superseded decision is not support, and has no local vote, but stays in history", () => {
    let events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-old",
      until: "2027-01-14",
    });
    events = decide(events, "GA-1002", "escalate", {
      id: "dec-new",
      at: "2026-12-15T12:45:00.000Z",
    });
    const t = target(events);
    const ev = verifyAdvice(answer("temporary_exception", [mem(doc("dec-old"))]), t, events);
    expect(ev.citedDecisions[0]?.standing).toBe("superseded");
    expect(ev.support).toBe("not_applicable");
    expect(ev.unsupportedChange).toBe(true);
    // Local votes: only the standing decision counts.
    expect(t.m.matches.map((m) => m.precedent.eventId)).toEqual(["dec-new"]);
    expect(t.m.recommendation).toBe("escalate");
    // History is intact.
    const standing = extractPrecedents(events, buildCases(events), "2026-12-15").map((p) => [
      p.eventId,
      p.standing,
    ]);
    expect(standing).toEqual([
      ["dec-old", "superseded"],
      ["dec-new", "current"],
    ]);
    expect(events.filter((e) => e.type === "decision.recorded")).toHaveLength(2);
  });

  it("a reopened decision is not support, and has no local vote, but stays in history", () => {
    const decided = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-a",
      until: "2027-01-14",
    });
    expect(target(decided).m.recommendation).toBe("temporary_exception");
    const events = reopen(decided, "GA-1002");
    const t = target(events);
    const ev = verifyAdvice(answer("temporary_exception", [mem(doc("dec-a"))]), t, events);
    expect(ev.citedDecisions[0]?.standing).toBe("reopened");
    expect(ev.support).toBe("not_applicable");
    expect(t.m.matches).toEqual([]);
    expect(t.m.recommendation).toBe("escalate");
    expect(t.m.altered).toBe(false);
    expect(extractPrecedents(events, buildCases(events), "2026-12-15")[0]?.standing).toBe(
      "reopened",
    );
    expect(view(events, "GA-1002").c.decisions.map((d) => d.id)).toEqual(["dec-a"]);
  });

  it("an exception decision whose date has passed is not support", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-a",
      until: "2026-12-20",
    });
    const before = verifyAdvice(
      answer("temporary_exception", [mem(doc("dec-a"))]),
      target(events, "GA-1011", at("2026-12-20")),
      events,
    );
    expect(before.support).toBe("supported");
    const after = verifyAdvice(
      answer("temporary_exception", [mem(doc("dec-a"))]),
      target(events, "GA-1011", at("2026-12-21")),
      events,
    );
    expect(after.citedDecisions[0]?.standing).toBe("expired");
    expect(after.support).toBe("not_applicable");
  });

  it("a case's own decision is not a precedent for itself", () => {
    const events = decide(seed(), "GA-1011", "temporary_exception", {
      id: "dec-own",
      until: "2027-01-14",
    });
    const t = target(events);
    const ev = verifyAdvice(answer("temporary_exception", [mem(doc("dec-own"))]), t, events);
    expect(ev.citedDecisions[0]?.sameGrant).toBe(true);
    expect(ev.support).toBe("not_applicable");
    expect(t.m.matches).toEqual([]);
  });

  it.each([
    ["a decision id that is not in the ledger", [mem(doc("dec-gone"))]],
    ["a memory with no document", [mem(null, "m-x")]],
    ["a decision dated after the review date", [mem(doc("dec-late"))]],
    ["an evidence id mislabelled as a decision", [mem("ga-dec-evt-0001")]],
  ])("missing event or document: %s earns nothing", (_n, citations) => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-late",
      until: "2027-01-14",
      at: "2026-12-16T09:00:00.000Z",
    });
    const { applied } = eventsAsOf(events, "2026-12-15");
    const ev = verifyAdvice(answer("temporary_exception", citations), target(applied), applied);
    expect(ev.citedDecisions).toEqual([]);
    expect(ev.unverifiedCitations).toBe(1);
    expect(ev.support).toBe("none");
    expect(ev.unsupportedChange).toBe(true);
  });

  it("recall alone is never credited, even for a relevant, agreeing decision", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-a",
      until: "2027-01-14",
    });
    const ev = verifyAdvice(
      answer("temporary_exception", [], [mem(doc("dec-a"))]),
      target(events),
      events,
    );
    expect(ev.recalledDecisions[0]).toMatchObject({ applicable: true, agrees: true });
    expect(ev.support).toBe("recalled_only");
    expect(ev.supporting).toEqual([]);
    expect(ev.unsupportedChange).toBe(true);
    expect(ev.summary.join(" ")).toMatch(/never counted as support/);
  });

  it("a Recall result outside the first eight is not even listed", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-a",
      until: "2027-01-14",
    });
    const filler = Array.from({ length: 8 }, (_, i) => mem(`ga-evt-evt-000${i + 1}`, `f${i}`));
    const ninth = verifyAdvice(
      answer("temporary_exception", [], [...filler, mem(doc("dec-a"))]),
      target(events),
      events,
    );
    expect(ninth.recalledDecisions).toEqual([]);
    expect(ninth.support).toBe("none");
    const eighth = verifyAdvice(
      answer("temporary_exception", [], [...filler.slice(0, 7), mem(doc("dec-a"))]),
      target(events),
      events,
    );
    expect(eighth.support).toBe("recalled_only");
  });

  it("prose that matches the rule-only answer is still marked as having no backing", () => {
    const events = seed();
    const ev = verifyAdvice(answer("escalate"), target(events), events);
    expect(ev.finalAction).toBe(ev.baseline);
    expect(ev.unsupportedChange).toBe(false);
    expect(ev.unbackedBaseline).toBe(true);
    expect(ev.support).toBe("none");
    expect(ev.summary.join(" ")).toMatch(/No reviewer decision backs it/);
    // …and it is not marked once a relevant, agreeing decision is cited.
    const taught = decide(events, "GA-1002", "escalate", { id: "dec-a" });
    const backed = verifyAdvice(answer("escalate", [mem(doc("dec-a"))]), target(taught), taught);
    expect(backed.support).toBe("supported");
    expect(backed.unbackedBaseline).toBe(false);
  });
});

describe("Band QA · hard expiry: removal is the only final action", () => {
  // GA-1001 and GA-1013 share prod-payments-db / admin / expired grant.
  const events = () =>
    decide(seed(), "GA-1001", "temporary_exception", { id: "dec-soft", until: "2027-01-14" });
  const conflicting = (over: Partial<RemoteAdvice> = {}): RemoteAdvice => ({
    grantId: "GA-1013",
    bankId: "bank-a",
    generatedAt: NOW.toISOString(),
    text: "Reviewers approved an exception on the same database, so keep this one for now.",
    modelRecommendation: "temporary_exception",
    recommendation: "recommend_removal",
    overriddenByHardExpiry: true,
    citations: [mem(doc("dec-soft"))],
    recalled: [mem(doc("dec-soft"))],
    ...over,
  });
  const cached = (a: RemoteAdvice): { sync: SyncState; ledger: string } => {
    const w = deriveWorkspace(
      { version: 1, events: events(), reviewer: "tester", asOf: null },
      NOW,
    );
    return {
      ledger: w.fingerprint,
      sync: {
        ...freshSync(),
        enabled: true,
        bankId: "bank-a",
        advice: { "GA-1013": { basis: { ledger: w.fingerprint, asOf: "2026-12-15" }, advice: a } },
      },
    };
  };

  it("GA-1013 with a fresh answer citing a softer, relevant decision shows removal as final", () => {
    const t = target(events(), "GA-1013");
    expect(t.a.hardExpiry).toBe(true);
    const { sync, ledger } = cached(conflicting());
    const fresh = freshAdvice(sync, t, ledger);
    expect(fresh?.recommendation).toBe("recommend_removal");
    if (!fresh) return;
    const ev = verifyAdvice(fresh, t, events());
    expect(ev.finalAction).toBe("recommend_removal");
    expect(ev.modelAction).toBe("temporary_exception");
    expect(ev.hardExpiryOverride).toBe(true);
    // The cited decision is real and relevant, and it disagrees with the final action.
    expect(ev.citedDecisions[0]).toMatchObject({ applicable: true, agrees: false });
    expect(ev.support).toBe("contradicted");
    expect(ev.supporting).toEqual([]);
    expect(ev.summary.join(" ")).toMatch(
      /model’s own action was Temporary exception\. Overruled: .*final action is Recommend removal/,
    );
    // The local answer is removal too.
    expect(t.m.recommendation).toBe("recommend_removal");
    expect(t.m.blockedByHardExpiry).toBe("temporary_exception");
  });

  it("a stored answer that is not removal is never shown, and would still be forced to removal", () => {
    const t = target(events(), "GA-1013");
    const soft = conflicting({
      recommendation: "temporary_exception",
      overriddenByHardExpiry: false,
    });
    const { sync, ledger } = cached(soft);
    expect(freshAdvice(sync, t, ledger)).toBeNull();
    const ev = verifyAdvice(soft, t, events());
    expect(ev.finalAction).toBe("recommend_removal");
    expect(ev.hardExpiryOverride).toBe(true);
  });
});

describe("Band QA · remoteProof: applied ledger, own baseline, fresh for ledger, day and bank", () => {
  const taught = () =>
    decide(seed(), PROOF.TEACHER, "temporary_exception", { id: "dec-teach", until: "2027-01-14" });
  const ws = (events: LedgerEvent[], asOf: string | null = null) =>
    deriveWorkspace({ version: 1, events, reviewer: "tester", asOf }, NOW);
  const row = (w: ReturnType<typeof ws>) => {
    const r = w.rows.find((x) => x.c.grantId === PROOF.TARGET);
    if (!r) throw new Error("no target");
    return r;
  };
  const stored = (over: Partial<RemoteAdvice> = {}): RemoteAdvice => ({
    grantId: PROOF.TARGET,
    bankId: "bank-a",
    generatedAt: NOW.toISOString(),
    text: "answer",
    modelRecommendation: "temporary_exception",
    recommendation: "temporary_exception",
    overriddenByHardExpiry: false,
    citations: [mem(doc("dec-teach"))],
    recalled: [],
    ...over,
  });
  const sync = (ledger: string, a: RemoteAdvice, over: Partial<SyncState> = {}): SyncState => ({
    ...freshSync(),
    enabled: true,
    bankId: "bank-a",
    advice: { [PROOF.TARGET]: { basis: { ledger, asOf: "2026-12-15" }, advice: a } },
    ...over,
  });

  it("teacher decision ids come from the applied events only", () => {
    const w = ws(taught());
    expect(teacherDecisionsIn(w.applied).map((d) => d.id)).toEqual(["dec-teach"]);
    const r = remoteProof(sync(w.fingerprint, stored()), row(w), w.fingerprint, w.applied);
    expect(r.state).toBe("cited");
    // With the review date before the decision, the decision is not applied: nothing is cited.
    const past = ws(
      decide(seed(), PROOF.TEACHER, "temporary_exception", {
        id: "dec-teach",
        until: "2027-01-14",
        at: "2026-12-16T09:00:00.000Z",
      }),
      "2026-12-15",
    );
    expect(past.later.map((e) => e.id)).toEqual(["dec-teach"]);
    const r2 = remoteProof(
      sync(past.fingerprint, stored()),
      row(past),
      past.fingerprint,
      past.applied,
    );
    expect(r2.state).toBe("not_cited");
    if (r2.state !== "not_cited") return;
    expect(r2.evidence.unverifiedCitations).toBe(1);
    expect(r2.evidence.unsupportedChange).toBe(true);
  });

  it("the rule-only answer is the target's own, never taken from the remote answer", () => {
    const w = ws(seed());
    const a = stored({ citations: [] });
    const r = remoteProof(sync(w.fingerprint, a), row(w), w.fingerprint, w.applied);
    if (!("evidence" in r)) throw new Error("no evidence");
    expect(r.evidence.baseline).toBe("escalate");
    expect(r.evidence.finalAction).toBe("temporary_exception");
    expect(r.evidence.unsupportedChange).toBe(true);
  });

  it("the teacher citation and relevant support are reported separately", () => {
    const events = reopen(taught(), PROOF.TEACHER);
    const w = ws(events);
    const r = remoteProof(sync(w.fingerprint, stored()), row(w), w.fingerprint, w.applied);
    // Reflect does list the teacher decision…
    expect(r.state).toBe("cited");
    if (r.state !== "cited") return;
    // …but that decision no longer stands, so it is not support.
    expect(r.citation?.check.standing).toBe("reopened");
    expect(r.citation?.check.applicable).toBe(false);
    expect(r.evidence.support).toBe("not_applicable");
  });

  it("stale: an answer made for another day, ledger or bank claims nothing", () => {
    const w = ws(taught());
    const s = sync(w.fingerprint, stored());
    expect(remoteProof(s, row(w), w.fingerprint, w.applied).state).toBe("cited");
    // Another review day.
    const next = ws(taught(), "2026-12-16");
    expect(remoteProof(s, row(next), next.fingerprint, next.applied)).toEqual({
      state: "no_answer",
      discarded: true,
    });
    // Another ledger.
    const other = ws(decide(taught(), "GA-1003", "escalate", { id: "dec-x" }));
    expect(remoteProof(s, row(other), other.fingerprint, other.applied)).toEqual({
      state: "no_answer",
      discarded: true,
    });
    // The answer belongs to another bank than the one in use.
    const wrongBank = sync(w.fingerprint, stored({ bankId: "bank-b" }));
    expect(remoteProof(wrongBank, row(w), w.fingerprint, w.applied).state).toBe("no_answer");
    expect(remoteProof({ ...s, bankId: "bank-b" }, row(w), w.fingerprint, w.applied).state).toBe(
      "no_answer",
    );
    expect(remoteProof({ ...s, bankId: null }, row(w), w.fingerprint, w.applied)).toEqual({
      state: "off",
    });
  });
});

/**
 * Existing date policy, written down as tests. Nothing here was changed by the Band QA pass;
 * these tests record what the rule engine already does (docs/band-qa.md, "Date policy").
 */
describe("Band QA · existing date policy, unchanged", () => {
  const day = (offset: number) => addDays("2026-12-15", offset);
  const exception = (
    events: LedgerEvent[],
    grantId: string,
    id: string,
    grantedOffset: number,
    until: string,
  ): LedgerEvent[] => [
    ...events,
    {
      id,
      at: `${day(grantedOffset)}T11:00:00.000Z`,
      actor: "s.abara",
      type: "exception.granted",
      payload: { grantId, until, rationale: "Synthetic exception." },
    },
  ];
  const codes = (events: LedgerEvent[], grantId: string, on: string) =>
    view(events, grantId, at(on)).a.signals.map((s) => s.code);

  it("overlapping exceptions: the one that ends last governs, whichever was approved last", () => {
    // GA-1009: read access, in date until 2027-07-03, nothing flagged.
    let events = exception(seed(), "GA-1009", "evt-long", -5, day(30));
    events = exception(events, "GA-1009", "evt-short", -2, day(10));
    const mid = view(events, "GA-1009", at(day(11)));
    expect(mid.a.activeException?.until).toBe(day(30));
    expect(mid.a.hardExpiry).toBe(false);
    expect(view(events, "GA-1009", at(day(30))).a.hardExpiry).toBe(false);
    expect(codes(events, "GA-1009", day(31))).toContain("EXPIRED_EXCEPTION");
  });

  it("two deadlines: once an exception exists, its end date is the limit, not the grant's", () => {
    // GA-1008 expires 2026-12-24. An exception to 2026-12-20 ends before the grant does.
    const shorter = exception(seed(), "GA-1008", "evt-ex", 0, day(5));
    expect(view(shorter, "GA-1008", at(day(5))).a.hardExpiry).toBe(false);
    const lapsed = view(shorter, "GA-1008", at(day(6)));
    expect(lapsed.c.expiresAt).toBe(day(9));
    expect(lapsed.a.hardExpiry).toBe(true);
    expect(lapsed.a.signals.map((s) => s.code)).toContain("EXPIRED_EXCEPTION");
    expect(lapsed.a.signals.map((s) => s.code)).not.toContain("EXPIRED_GRANT");
    // An exception to 2027-01-04 outlives the grant date: no hard expiry until it ends.
    const longer = exception(seed(), "GA-1008", "evt-ex", 0, day(20));
    expect(view(longer, "GA-1008", at(day(10))).a.hardExpiry).toBe(false);
    expect(view(longer, "GA-1008", at(day(20))).a.hardExpiry).toBe(false);
    expect(view(longer, "GA-1008", at(day(21))).a.hardExpiry).toBe(true);
  });

  it("active versus expired: an expired grant under an in-date exception is not a hard expiry", () => {
    // GA-1005 expired 2026-12-05 and is covered by an exception until 2027-01-29.
    const v = view(seed(), "GA-1005");
    expect(v.c.expiresAt && v.c.expiresAt < "2026-12-15").toBe(true);
    expect(v.a.hardExpiry).toBe(false);
    expect(v.a.needsReview).toBe(false);
    // GA-1013 expired with no exception: hard expiry.
    expect(view(seed(), "GA-1013").a.hardExpiry).toBe(true);
  });

  it("an escalation on the last valid day counts as made before the expiry: the case returns", () => {
    const events = decide(seed(), "GA-1008", "escalate", {
      id: "dec-last-day",
      at: "2026-12-24T23:30:00.000Z",
    });
    const lastDay = view(events, "GA-1008", at("2026-12-24"));
    expect(lastDay.a.hardExpiry).toBe(false);
    expect(lastDay.a.needsReview).toBe(false);
    const after = view(events, "GA-1008", at("2026-12-25"));
    expect(after.a.hardExpiry).toBe(true);
    expect(after.a.expiredSinceDecision).toBe("2026-12-24");
    expect(after.a.needsReview).toBe(true);
    expect(after.c.decisions.map((d) => d.id)).toEqual(["dec-last-day"]);
  });

  it("local votes: an exception votes on its last valid day and not the day after", () => {
    // Policy change after the second review: "until" is inclusive, as everywhere else.
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "dec-a",
      until: "2026-12-18",
    });
    const lastDay = view(events, "GA-1011", at("2026-12-18"));
    expect(lastDay.m.matches.map((m) => m.precedent.eventId)).toEqual(["dec-a"]);
    expect(lastDay.m.recommendation).toBe("temporary_exception");

    const dayAfter = view(events, "GA-1011", at("2026-12-19"));
    expect(dayAfter.m.matches).toEqual([]);
    expect(dayAfter.m.altered).toBe(false);
    expect(dayAfter.m.recommendation).toBe(dayAfter.a.baseline);
    // The human decision and its date are untouched; only its vote is gone.
    const p = extractPrecedents(events, buildCases(events), "2026-12-19")[0];
    expect(p?.standing).toBe("expired");
    expect(p?.exceptionUntil).toBe("2026-12-18");
    expect(view(events, "GA-1002", at("2026-12-19")).c.lastDecision?.id).toBe("dec-a");

    // verifyAdvice uses the same rule on the same days.
    const cite = answer("temporary_exception", [mem(doc("dec-a"))]);
    expect(verifyAdvice(cite, lastDay, events).support).toBe("supported");
    const after = verifyAdvice(cite, dayAfter, events);
    expect(after.support).toBe("not_applicable");
    expect(after.unsupportedChange).toBe(true);
  });

  it("deliberate actions after the expiry stand, and so does removal chosen before it", () => {
    const post = decide(seed(), "GA-1008", "escalate", {
      id: "dec-post",
      at: "2026-12-25T09:00:00.000Z",
    });
    const stood = view(post, "GA-1008", at("2026-12-28"));
    expect(stood.a.hardExpiry).toBe(true);
    expect(stood.a.expiredSinceDecision).toBeUndefined();
    expect(stood.a.needsReview).toBe(false);

    const removal = decide(seed(), "GA-1008", "recommend_removal", {
      id: "dec-early",
      at: "2026-12-20T09:00:00.000Z",
    });
    const kept = view(removal, "GA-1008", at("2026-12-28"));
    expect(kept.a.expiredSinceDecision).toBeUndefined();
    expect(kept.a.needsReview).toBe(false);

    // A temporary exception recorded after the expiry covers the case until its own date.
    const exceptionAfter = decide(seed(), "GA-1013", "temporary_exception", {
      id: "dec-ex",
      until: "2027-01-14",
    });
    expect(view(exceptionAfter, "GA-1013", at("2027-01-14")).a.needsReview).toBe(false);
    const back = view(exceptionAfter, "GA-1013", at("2027-01-15"));
    expect(back.a.hardExpiry).toBe(true);
    expect(back.a.needsReview).toBe(true);
  });
});

/** The teacher grant GA-1002 with one fact changed; transfer, signals and decision stay. */
const teacherWith = (
  change: { resource?: string; privilege?: "read" | "write" | "admin" | "owner" },
  decision: "temporary_exception" | "recommend_removal" = "temporary_exception",
): LedgerEvent[] => {
  const changed = seed().map((e): LedgerEvent =>
    e.type === "grant.created" && e.payload.grantId === "GA-1002"
      ? { ...e, payload: { ...e.payload, ...change } }
      : e,
  );
  return decide(
    changed,
    "GA-1002",
    decision,
    decision === "temporary_exception"
      ? { id: "dec-teacher", until: "2027-01-14" }
      : { id: "dec-teacher" },
  );
};

describe("Second review · support and votes need the exact same resource and privilege", () => {
  const cite = answer("temporary_exception", [mem(doc("dec-teacher"))]);

  it("positive: same resource and same privilege votes locally and is support", () => {
    const events = teacherWith({});
    const t = target(events);
    expect(t.a.baseline).toBe("escalate");
    expect(t.m.matches.map((m) => m.precedent.eventId)).toEqual(["dec-teacher"]);
    expect(t.m.recommendation).toBe("temporary_exception");
    const ev = verifyAdvice(cite, t, events);
    expect(ev.support).toBe("supported");
    expect(ev.unsupportedChange).toBe(false);
    expect(ev.citedDecisions[0]).toMatchObject({ sameResource: true, samePrivilege: true });
  });

  it("reproduced: a different resource with the same privilege and transfer earns nothing", () => {
    const events = teacherWith({ resource: "unrelated-staging" });
    const t = target(events);
    // Local: no vote, the answer stays the rule-only one.
    expect(t.m.matches).toEqual([]);
    expect(t.m.altered).toBe(false);
    expect(t.m.recommendation).toBe("escalate");
    // Remote: the citation is real, and it is not support.
    const ev = verifyAdvice(cite, t, events);
    const s = ev.citedDecisions[0];
    expect(s?.decision.id).toBe("dec-teacher");
    expect(s).toMatchObject({ sameResource: false, samePrivilege: true, applicable: false });
    expect(s?.sharedSignals.length).toBeGreaterThan(0);
    expect(s?.similarity).toBe(0.75); // the score alone would have passed before this fix
    expect(s?.notApplicable).toMatch(/different resource, same privilege/);
    expect(ev.support).toBe("not_applicable");
    expect(ev.supporting).toEqual([]);
    expect(ev.unsupportedChange).toBe(true);
  });

  it("a different privilege on the same resource earns nothing", () => {
    const events = teacherWith({ privilege: "read" });
    const t = target(events);
    expect(t.m.matches).toEqual([]);
    expect(t.m.recommendation).toBe("escalate");
    const ev = verifyAdvice(cite, t, events);
    const s = ev.citedDecisions[0];
    expect(s).toMatchObject({ sameResource: true, samePrivilege: false, applicable: false });
    expect(s?.notApplicable).toMatch(/same resource, different privilege/);
    expect(ev.support).toBe("not_applicable");
    expect(ev.unsupportedChange).toBe(true);
  });

  it("a loose match does not contradict either: it is simply not counted", () => {
    const events = teacherWith({ resource: "unrelated-staging" }, "recommend_removal");
    const ev = verifyAdvice(cite, target(events), events);
    expect(ev.contradicting).toEqual([]);
    expect(ev.support).toBe("not_applicable");
  });

  it("hard expiry still ends in removal with an exact-match exception behind it", () => {
    const events = decide(seed(), "GA-1001", "temporary_exception", {
      id: "dec-soft",
      until: "2027-01-14",
    });
    const t = target(events, "GA-1013");
    expect(t.a.hardExpiry).toBe(true);
    expect(t.m.recommendation).toBe("recommend_removal");
    const ev = verifyAdvice(answer("temporary_exception", [mem(doc("dec-soft"))]), t, events);
    expect(ev.finalAction).toBe("recommend_removal");
    expect(ev.hardExpiryOverride).toBe(true);
  });
});
