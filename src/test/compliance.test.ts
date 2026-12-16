import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyAdvice } from "@/lib/ghost/advice-evidence";
import { buildDemoSave, buildExport, eventsAsOf, parseDemoSave } from "@/lib/ghost/ledger";
import { documentIdFor } from "@/lib/ghost/memory-docs";
import type { LedgerEvent } from "@/lib/ghost/types";
import type { AdviceResult, Rec, RemoteMemory, RetainResult } from "@/lib/memory-contract";
import { buildAdvicePrompt } from "@/lib/memory-service.server";

import { NOW, decide, seed, view } from "./ghost-fixtures";

const at = (day: string) => new Date(`${day}T12:00:00.000Z`);
const mem = (documentId: string | null, text = "memory text"): RemoteMemory => ({
  id: `m-${documentId}`,
  text,
  type: "world",
  documentId,
  occurredAt: null,
});

async function load() {
  vi.resetModules();
  const store = await import("@/lib/ghost/store");
  const actions = await import("@/lib/ghost/sync-actions");
  const fresh = await import("@/lib/ghost/freshness");
  const proof = await import("@/lib/ghost/proof");
  const report = await import("@/lib/ghost/report");
  const ws = () => store.deriveWorkspace(store.getLedger(), new Date());
  const row = (id: string) => {
    const r = ws().rows.find((x) => x.c.grantId === id);
    if (!r) throw new Error(`no case ${id}`);
    return r;
  };
  return { store, actions, fresh, proof, report, ws, row };
}
type App = Awaited<ReturnType<typeof load>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const teach = (app: App) => {
  const res = app.store.recordDecision(
    app.row("GA-1002"),
    {
      decision: "temporary_exception",
      rationale: "Handover runs to mid-January.",
      exceptionUntil: "2027-01-14",
    },
    new Date(),
  );
  if (!res.ok) throw new Error(res.errors.join(" "));
  return res.event.id;
};

describe("1 · a hard expiry after a decision reopens the case", () => {
  it("GA-1008 escalated before its expiry is back in the queue once it has expired", () => {
    const before = view(seed(), "GA-1008");
    expect(before.a.hardExpiry).toBe(false);
    expect(before.c.expiresAt).toBe("2026-12-24");
    const events = decide(seed(), "GA-1008", "escalate", { id: "dec-1008" });

    // Still in date: the escalation stands.
    for (const day of ["2026-12-15", "2026-12-24"]) {
      const r = view(events, "GA-1008", at(day));
      expect(r.a.needsReview).toBe(false);
      expect(r.a.expiredSinceDecision).toBeUndefined();
    }
    // The day after the limit: critical, removal only, back in the queue.
    const after = view(events, "GA-1008", at("2026-12-25"));
    expect(after.a.hardExpiry).toBe(true);
    expect(after.a.needsReview).toBe(true);
    expect(after.a.expiredSinceDecision).toBe("2026-12-24");
    expect(after.m.recommendation).toBe("recommend_removal");
    // The earlier decision and its evidence are still there.
    expect(after.c.decisions.map((d) => d.id)).toEqual(["dec-1008"]);
    expect(after.c.lastDecision?.payload.decision).toBe("escalate");
    expect(after.c.timeline.some((e) => e.id === "dec-1008")).toBe(true);
  });

  it("a decision made after the expiry is deliberate and stands", () => {
    const late = decide(seed(), "GA-1008", "escalate", { at: "2026-12-26T09:00:00.000Z" });
    const r = view(late, "GA-1008", at("2027-02-01"));
    expect(r.a.hardExpiry).toBe(true);
    expect(r.a.needsReview).toBe(false);
    expect(r.a.expiredSinceDecision).toBeUndefined();

    // A removal recommended before the expiry already is the only allowed answer: it stands.
    const removal = decide(seed(), "GA-1008", "recommend_removal");
    expect(view(removal, "GA-1008", at("2026-12-25")).a.needsReview).toBe(false);

    // An exception granted after the expiry holds until it lapses, then the case returns.
    const exc = decide(seed(), "GA-1008", "temporary_exception", {
      at: "2026-12-26T09:00:00.000Z",
      until: "2027-01-10",
    });
    expect(view(exc, "GA-1008", at("2027-01-10")).a.needsReview).toBe(false);
    const lapsed = view(exc, "GA-1008", at("2027-01-11"));
    expect(lapsed.a.needsReview).toBe(true);
    expect(lapsed.a.expiredSinceDecision).toBe("2027-01-10");
  });

  it("the report lists the reopened case as pending, with the decision kept in the ledger", async () => {
    const app = await load();
    const res = app.store.recordDecision(
      app.row("GA-1008"),
      { decision: "escalate", rationale: "Ask the change owner." },
      new Date(),
    );
    expect(res.ok).toBe(true);
    const status = () =>
      app.report.buildReport(app.ws(), new Date()).rows.find((r) => r.grantId === "GA-1008")
        ?.status;
    expect(status()).toBe("decided");
    app.store.setAsOf("2026-12-25");
    expect(status()).toBe("pending");
    expect(app.ws().queue.some((r) => r.c.grantId === "GA-1008")).toBe(true);
    expect(app.row("GA-1008").c.decisions).toHaveLength(1);
    // A fresh decision made after the expiry settles it again.
    const again = app.store.recordDecision(
      app.row("GA-1008"),
      { decision: "recommend_removal", rationale: "Expired; change is closed." },
      at("2026-12-25"),
    );
    expect(again.ok).toBe(true);
    expect(status()).toBe("decided");
    expect(app.row("GA-1008").c.decisions).toHaveLength(2);
  });
});

describe("2 · the review date bounds what is applied", () => {
  it("splits the log at the review date without dropping anything", () => {
    const events = decide(seed(), "GA-1002", "escalate", { id: "dec-x" });
    const { applied, later } = eventsAsOf(events, "2026-12-14");
    expect(later.map((e) => e.id)).toContain("dec-x");
    expect(applied.length + later.length).toBe(events.length);
    expect(eventsAsOf(events, "2026-12-15").later).toEqual([]);
  });

  it("a decision dated after the review date is not applied, but stays stored and exported", async () => {
    const app = await load();
    const id = teach(app);
    expect(app.row("GA-1011").m.recommendation).toBe("temporary_exception");
    const total = app.store.getLedger().events.length;

    app.store.setAsOf("2026-12-13");
    const ws = app.ws();
    expect(ws.later.some((e) => e.id === id)).toBe(true);
    expect(ws.applied.some((e) => e.id === id)).toBe(false);
    expect(ws.precedents).toEqual([]);
    expect(app.row("GA-1002").c.status).toBe("open");
    expect(app.row("GA-1002").c.decisions).toEqual([]);
    expect(app.row("GA-1002").a.activeException).toBeUndefined();
    expect(app.row("GA-1011").m.recommendation).toBe("escalate");
    expect(app.row("GA-1011").m.matches).toEqual([]);
    const proof = app.proof.buildProof(ws, app.store.syncStore.get());
    expect(proof.ok && proof.proof.teacherDecisions).toEqual([]);

    // Nothing was dropped.
    expect(app.store.getLedger().events).toHaveLength(total);
    expect(buildExport(app.store.getLedger().events, new Date()).events).toHaveLength(total);
    expect(window.localStorage.getItem("ghost-access.ledger.v1")).toContain(id);

    // Back on or after the decision date it applies again.
    app.store.setAsOf(null);
    expect(app.row("GA-1011").m.matches.map((m) => m.precedent.eventId)).toEqual([id]);
  });

  it("the past is read-only: no decision, event, reopen, sync or question", async () => {
    const app = await load();
    teach(app);
    app.store.setSyncEnabled(true);
    app.store.setAsOf("2026-12-13");
    const before = app.store.getLedger().events.length;
    expect(app.store.historyLock(app.store.getLedger(), new Date())).toMatch(/2026-12-13/);

    const dec = app.store.recordDecision(
      app.row("GA-1011"),
      { decision: "escalate", rationale: "x" },
      at("2026-12-13"),
    );
    expect(dec.ok).toBe(false);
    expect(app.store.reopenCase("GA-1002", "why", at("2026-12-13")).ok).toBe(false);
    expect(
      app.store.appendEvent({
        type: "access.used",
        at: "2026-12-13T10:00:00.000Z",
        actor: "t",
        payload: { grantId: "GA-1002" },
      }).ok,
    ).toBe(false);
    expect(app.store.getLedger().events).toHaveLength(before);

    const retain = vi.fn();
    const advise = vi.fn();
    const check = vi.fn();
    expect((await app.actions.syncAllWith(retain))?.ok).toBe(false);
    expect((await app.actions.askAdviceWith(advise, "GA-1011"))?.ok).toBe(false);
    expect(await app.actions.refreshPendingWith(check, true)).toBeNull();
    expect(retain).not.toHaveBeenCalled();
    expect(advise).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it("an event cannot be dated after the review date, and cached advice does not follow a date change", async () => {
    const app = await load();
    const future = app.store.appendEvent({
      type: "access.used",
      at: "2026-12-20T10:00:00.000Z",
      actor: "t",
      payload: { grantId: "GA-1002" },
    });
    expect(future.ok).toBe(false);

    app.store.setSyncEnabled(true);
    const answer: AdviceResult = {
      ok: true,
      grantId: "GA-1011",
      bankId: "bank-a",
      generatedAt: NOW.toISOString(),
      text: "t",
      modelRecommendation: "escalate",
      recommendation: "escalate",
      overriddenByHardExpiry: false,
      citations: [],
      recalled: [],
    };
    expect(await app.actions.askAdviceWith(async () => answer, "GA-1011")).toBeNull();
    const shown = () =>
      app.fresh.freshAdvice(app.store.syncStore.get(), app.row("GA-1011"), app.ws().fingerprint);
    expect(shown()).not.toBeNull();
    app.store.setAsOf("2026-12-14");
    expect(shown()).toBeNull();
    app.store.setAsOf(null);
    expect(shown()).toBeNull(); // dropped, not hidden: it must be asked again
  });

  it("a review date moved back while an answer is on its way discards the answer", async () => {
    const app = await load();
    teach(app);
    app.store.setSyncEnabled(true);
    let release!: (v: AdviceResult) => void;
    const pending = app.actions.askAdviceWith(
      () => new Promise<AdviceResult>((r) => (release = r)),
      "GA-1011",
    );
    app.store.setAsOf("2026-12-13");
    release({
      ok: true,
      grantId: "GA-1011",
      bankId: "bank-a",
      generatedAt: NOW.toISOString(),
      text: "t",
      modelRecommendation: "temporary_exception",
      recommendation: "temporary_exception",
      overriddenByHardExpiry: false,
      citations: [],
      recalled: [],
    });
    expect((await pending)?.code).toBe("stale");
    expect(app.store.syncStore.get().advice).toEqual({});
  });
});

describe("3 · a precedent is attributed only to a verified, cited decision", () => {
  const INVENTED = "Reviewers previously decided to keep access after projects ended.";
  const advice = (rec: Rec | null, citations: RemoteMemory[], recalled: RemoteMemory[] = []) => ({
    recommendation: rec,
    modelRecommendation: rec,
    overriddenByHardExpiry: false,
    citations,
    recalled,
  });
  /** GA-1011 on the review date: the rules alone say Escalate. */
  const target = (events: LedgerEvent[], now = NOW) => view(events, "GA-1011", now);
  const docOf = (events: LedgerEvent[], type: LedgerEvent["type"]) => {
    const e = events.find((x) => x.type === type);
    if (!e) throw new Error(`no ${type}`);
    return { e, doc: documentIdFor(e) };
  };

  it("a ledger with no reviewer decision never yields a precedent, whatever the model writes", () => {
    const events = seed();
    expect(events.some((e) => e.type === "decision.recorded")).toBe(false);
    const ended = docOf(events, "project.ended");
    const ev = verifyAdvice(
      advice("temporary_exception", [mem(ended.doc, INVENTED)], [mem(ended.doc, INVENTED)]),
      target(events),
      events,
    );
    expect(ev.baseline).toBe("escalate");
    expect(ev.support).toBe("none");
    expect(ev.citedDecisions).toEqual([]);
    expect(ev.recalledDecisions).toEqual([]);
    expect(ev.citedEvents.map((c) => c.event.id)).toEqual([ended.e.id]);
    expect(ev.ledgerDecisions).toBe(0);
    expect(ev.unsupportedChange).toBe(true);
    expect(ev.summary[0]).toMatch(/no reviewer decision/i);
    expect(ev.summary.join(" ")).toMatch(/not reviewer decisions/);
    // The model's wording never enters the summary.
    expect(ev.summary.join(" ")).not.toContain(INVENTED);
  });

  it("a cited decision document of this ledger is verified and described from the ledger", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      id: "evt-teach",
      until: "2027-01-14",
    });
    const ev = verifyAdvice(
      advice("temporary_exception", [
        mem("ga-dec-evt-teach", INVENTED),
        mem("ga-dec-evt-teach", "second unit of the same document"),
      ]),
      target(events),
      events,
    );
    expect(ev.support).toBe("supported");
    expect(ev.citedDecisions.map((c) => c.decision.id)).toEqual(["evt-teach"]);
    expect(ev.unsupportedChange).toBe(false);
    expect(ev.summary[1]).toContain("[evt-teach] GA-1002: Temporary exception until 2027-01-14");
    expect(ev.summary[1]).toContain("Test rationale");
    expect(ev.summary.join(" ")).not.toContain(INVENTED);
  });

  it("recall-only is told apart, and unknown or mislabelled documents are never credited", () => {
    const events = decide(seed(), "GA-1002", "escalate", { id: "evt-teach" });
    const recallOnly = verifyAdvice(
      advice("escalate", [], [mem("ga-dec-evt-teach")]),
      target(events),
      events,
    );
    expect(recallOnly.support).toBe("recalled_only");
    expect(recallOnly.supporting).toEqual([]);
    expect(recallOnly.recalledDecisions.map((c) => c.decision.id)).toEqual(["evt-teach"]);
    expect(recallOnly.summary.join(" ")).toMatch(/Recall only, not cited/);

    const bogus = verifyAdvice(
      advice("keep", [mem("ga-dec-nope"), mem("ga-evt-evt-teach"), mem(null), mem("other-app-1")]),
      target(events),
      events,
    );
    expect(bogus.support).toBe("none");
    expect(bogus.unverifiedCitations).toBe(4);
    expect(bogus.unsupportedChange).toBe(true);
    expect(bogus.summary[0]).toMatch(/no reviewer decision from this ledger/);
  });

  it("a decision dated after the review date cannot be cited as a precedent", () => {
    const events = decide(seed(), "GA-1002", "escalate", { id: "evt-teach" });
    const { applied } = eventsAsOf(events, "2026-12-14");
    const ev = verifyAdvice(
      advice("escalate", [mem("ga-dec-evt-teach")]),
      target(applied, at("2026-12-14")),
      applied,
    );
    expect(ev.support).toBe("none");
    expect(ev.unverifiedCitations).toBe(1);
  });

  it("Prove the memory gives the guidance with no teacher decision at all", async () => {
    const app = await load();
    app.store.setSyncEnabled(true);
    const ended = docOf(app.store.getLedger().events, "project.ended");
    const res = await app.actions.askAdviceWith(
      async () => ({
        ok: true,
        grantId: "GA-1011",
        bankId: "bank-a",
        generatedAt: NOW.toISOString(),
        text: INVENTED,
        modelRecommendation: "temporary_exception",
        recommendation: "temporary_exception",
        overriddenByHardExpiry: false,
        citations: [mem(ended.doc, INVENTED)],
        recalled: [mem(ended.doc, INVENTED)],
      }),
      "GA-1011",
    );
    expect(res).toBeNull();
    const p = app.proof.buildProof(app.ws(), app.store.syncStore.get());
    if (!p.ok || !("evidence" in p.proof.remote)) throw new Error("no remote proof");
    expect(p.proof.teacherDecisions).toEqual([]);
    expect(p.proof.remote.state).toBe("not_cited");
    expect(p.proof.remote.citation).toBeNull();
    expect(p.proof.remote.evidence.support).toBe("none");
    expect(p.proof.remote.evidence.unsupportedChange).toBe(true);
    // The remote recommendation itself is kept, separately.
    expect(p.proof.remote.advice.recommendation).toBe("temporary_exception");
  });

  it("the server prompt separates evidence from decisions and keeps the hard-expiry rule", () => {
    const prompt = buildAdvicePrompt({
      grantId: "GA-1011",
      caseFile: "file",
      recallQuery: "q",
      hardExpiry: true,
      baseline: "recommend_removal",
    });
    expect(prompt).toMatch(/NOT a reviewer\s+decision/);
    expect(prompt).toContain("No prior reviewer decision found");
    expect(prompt).toMatch(/replaced by another decision[\s\S]*no longer stands/);
    expect(prompt).toContain("if a hard expiry has passed you must answer recommend_removal");
  });
});

describe("4 · Save demo / Restore demo across web addresses", () => {
  const PILOT_KEY = "ghost-access.pilot.v1";
  const retainAll = vi.fn(
    async (o: { data: { docs: { documentId: string }[] } }): Promise<RetainResult> => ({
      ok: true,
      bankId: "bank-a",
      accepted: o.data.docs.map((d) => d.documentId),
      operationId: "op-1",
      async: true,
    }),
  );
  const citing = (docId: string): AdviceResult => ({
    ok: true,
    grantId: "GA-1011",
    bankId: "bank-a",
    generatedAt: NOW.toISOString(),
    text: "t",
    modelRecommendation: "temporary_exception",
    recommendation: "temporary_exception",
    overriddenByHardExpiry: false,
    citations: [mem(docId)],
    recalled: [mem(docId)],
  });
  const saveText = (app: App) =>
    JSON.stringify(buildDemoSave(app.store.getDemoLedger(), new Date()));

  it("save → new address → restore brings back the decision, the review date and the proof", async () => {
    // Address one: teach, pin a review date, sync and get a cited answer.
    let app = await load();
    const seeded = app.store.getLedger().events.length;
    const id = teach(app);
    app.store.setReviewer("vamsi");
    app.store.setAsOf("2026-12-16");
    app.store.setSyncEnabled(true);
    app.store.setPasscode("secret-passcode");
    await app.actions.syncAllWith(retainAll);
    await app.actions.askAdviceWith(async () => citing(`ga-dec-${id}`), "GA-1011");
    const fingerprint = app.ws().fingerprint;
    const text = saveText(app);

    // The file: complete log and review date, and nothing about the cloud.
    const file = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(file).sort()).toEqual(
      ["app", "events", "exportedAt", "kind", "reviewDate", "reviewer", "version"].sort(),
    );
    expect(file["reviewDate"]).toBe("2026-12-16");
    expect((file["events"] as unknown[]).length).toBe(seeded + 1);
    expect(text).not.toMatch(/secret-passcode|bank-a|op-1|passcode|bankId|advice/);

    // Address two: nothing carries over.
    window.localStorage.clear();
    window.sessionStorage.clear();
    app = await load();
    expect(app.store.getLedger().events).toHaveLength(seeded);
    expect(app.row("GA-1011").m.recommendation).toBe("escalate");

    // Reading the file changes nothing; restoring needs the explicit confirmation.
    const parsed = parseDemoSave(text);
    if (!parsed.ok) throw new Error(parsed.errors.join(" "));
    expect(app.store.restoreDemo(parsed.save).ok).toBe(false);
    expect(app.store.getLedger().events).toHaveLength(seeded);
    expect(app.store.restoreDemo(parsed.save, { replace: true })).toEqual({ ok: true });

    const check = (a: App) => {
      expect(a.store.getLedger().events).toHaveLength(seeded + 1);
      expect(a.store.getLedger().asOf).toBe("2026-12-16");
      expect(a.store.getLedger().reviewer).toBe("vamsi");
      expect(a.ws().fingerprint).toBe(fingerprint);
      expect(a.ws().later).toEqual([]);
      const target = a.row("GA-1011");
      expect(target.m.recommendation).toBe("temporary_exception");
      expect(target.m.matches.map((m) => m.precedent.eventId)).toEqual([id]);
      expect(a.row("GA-1002").c.lastDecision?.payload.rationale).toBe(
        "Handover runs to mid-January.",
      );
    };
    check(app);
    // No cloud state came with the file.
    expect(app.store.syncStore.get()).toEqual(app.fresh.freshSync());
    expect(app.store.getPasscode()).toBe("");
    expect(window.localStorage.getItem(PILOT_KEY)).toBeNull();

    // It is on disk: a reload still has it.
    app = await load();
    check(app);

    // Sync and ask again on the new address: every document goes out, the answer is kept.
    retainAll.mockClear();
    app.store.setSyncEnabled(true);
    expect(await app.actions.syncAllWith(retainAll)).toBeNull();
    const sent = retainAll.mock.calls.flatMap((c) => c[0].data.docs.map((d) => d.documentId));
    expect(sent).toHaveLength(seeded + 1);
    expect(sent).toContain(`ga-dec-${id}`);
    expect(
      await app.actions.askAdviceWith(async () => citing(`ga-dec-${id}`), "GA-1011"),
    ).toBeNull();
    const p = app.proof.buildProof(app.ws(), app.store.syncStore.get());
    if (!p.ok) throw new Error("no proof");
    expect(p.proof.remote.state).toBe("cited");
    if (p.proof.remote.state === "cited") {
      expect(p.proof.remote.citation?.decision.id).toBe(id);
      expect(p.proof.remote.evidence.support).toBe("supported");
    }
  });

  it("refuses anything that is not a valid demo save, and changes nothing", async () => {
    const app = await load();
    teach(app);
    const text = saveText(app);
    const good = JSON.parse(text) as { events: Record<string, unknown>[] } & Record<
      string,
      unknown
    >;
    const { kind: _kind, ...plain } = good;
    const bad: string[] = [
      "{oops",
      JSON.stringify(plain), // a plain ledger export
      JSON.stringify({ ...good, events: [] }),
      JSON.stringify({ ...good, events: [...good.events, good.events[0]] }), // duplicate id
      JSON.stringify({ ...good, events: good.events.slice(1) }), // grant missing
      JSON.stringify({ ...good, reviewDate: "16 Dec" }),
      JSON.stringify({
        ...good,
        events: good.events.map((e, i) => (i === 0 ? { ...e, id: "csv-g-1" } : e)),
      }),
      "x".repeat(4_000_001),
    ];
    for (const b of bad) expect(parseDemoSave(b).ok).toBe(false);
    expect(parseDemoSave(text).ok).toBe(true);
    // Events that fail validation are refused by the store too.
    const before = window.localStorage.getItem("ghost-access.ledger.v1");
    expect(
      app.store.restoreDemo(
        { events: [{ nonsense: true }] as never, asOf: null, reviewer: "r", exportedAt: "x" },
        { replace: true },
      ).ok,
    ).toBe(false);
    expect(window.localStorage.getItem("ghost-access.ledger.v1")).toBe(before);
  });

  it("a file saved with the review date following today restores the same way", async () => {
    let app = await load();
    teach(app);
    const text = saveText(app);
    expect((JSON.parse(text) as Record<string, unknown>)["reviewDate"]).toBeNull();
    window.localStorage.clear();
    app = await load();
    app.store.setAsOf("2027-03-01");
    const parsed = parseDemoSave(text);
    if (!parsed.ok) throw new Error("bad");
    app.store.restoreDemo(parsed.save, { replace: true });
    expect(app.store.getLedger().asOf).toBeNull();
  });

  it("restoring the demo never touches a pilot or the workspace on screen", async () => {
    const app = await load();
    const text = saveText(app);
    const csv = await import("@/lib/ghost/csv");
    const snap = csv.readSnapshot(csv.buildTemplateCsv("2026-12-15"), "2026-12-15");
    if (!snap.ok) throw new Error("template did not parse");
    const events = csv.snapshotToEvents(snap.rows);
    expect(
      app.store.applyPilot(events, {
        kind: "csv",
        fileName: "t.csv",
        importedAt: NOW.toISOString(),
        grants: snap.rows.length,
      }).ok,
    ).toBe(true);
    const pilot = window.localStorage.getItem(PILOT_KEY);
    expect(app.store.getMode()).toBe("pilot");
    const parsed = parseDemoSave(text);
    if (!parsed.ok) throw new Error("bad");
    expect(app.store.restoreDemo(parsed.save, { replace: true }).ok).toBe(true);
    expect(window.localStorage.getItem(PILOT_KEY)).toBe(pilot);
    expect(app.store.getMode()).toBe("pilot");
    // A pilot export is never accepted as a demo save.
    expect(parseDemoSave(JSON.stringify(buildExport(events as LedgerEvent[], new Date()))).ok).toBe(
      false,
    );
  });
});
