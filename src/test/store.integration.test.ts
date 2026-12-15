import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdviceResult, CheckResult, Rec, RetainResult } from "@/lib/memory-contract";

import { NOW } from "./ghost-fixtures";

/**
 * These tests run the real store, projection and browser storage (jsdom localStorage).
 * `load()` gives a fresh copy of the modules, which is what a page reload does.
 */
const LEDGER_KEY = "ghost-access.ledger.v1";
const SYNC_KEY = "ghost-access.sync.v1";

async function load() {
  vi.resetModules();
  const store = await import("@/lib/ghost/store");
  const actions = await import("@/lib/ghost/sync-actions");
  const fresh = await import("@/lib/ghost/freshness");
  const ws = () => store.deriveWorkspace(store.getLedger(), new Date());
  const row = (id: string) => {
    const r = ws().rows.find((x) => x.c.grantId === id);
    if (!r) throw new Error(`no case ${id}`);
    return r;
  };
  return { store, actions, fresh, ws, row };
}

const saved = () => window.localStorage.getItem(LEDGER_KEY);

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

describe("real store: decision → precedent → reload → hard expiry", () => {
  it("a GA-1002 decision shapes GA-1011, survives a reload, and never softens a hard expiry", async () => {
    let app = await load();
    expect(app.row("GA-1011").m.recommendation).toBe("escalate");
    expect(app.row("GA-1011").m.matches).toHaveLength(0);

    const res = app.store.recordDecision(
      app.row("GA-1002"),
      {
        decision: "temporary_exception",
        rationale: "Handover runs to mid-January.",
        exceptionUntil: "2027-01-14",
      },
      new Date(),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const decisionId = res.event.id;

    const check = (a: Awaited<ReturnType<typeof load>>) => {
      const r = a.row("GA-1011");
      expect(r.a.baseline).toBe("escalate"); // the rules did not change
      expect(r.m.recommendation).toBe("temporary_exception");
      expect(r.m.altered).toBe(true);
      expect(r.m.matches.map((x) => x.precedent.eventId)).toEqual([decisionId]);
      expect(a.row("GA-1002").c.status).toBe("decided");
      expect(a.row("GA-1002").a.needsReview).toBe(false);
    };
    check(app);
    expect(app.store.getLedgerHealth().unsaved).toBe(false);
    expect(saved()).toContain(decisionId);

    // Reload: nothing but browser storage carries over.
    app = await load();
    expect(app.store.getLedger().events.some((e) => e.id === decisionId)).toBe(true);
    check(app);

    // Hard expiry 1: an exception on GA-1001 must not soften its expired twin GA-1013.
    const r2 = app.store.recordDecision(
      app.row("GA-1001"),
      {
        decision: "temporary_exception",
        rationale: "Migration window.",
        exceptionUntil: "2027-01-14",
      },
      new Date(),
    );
    expect(r2.ok).toBe(true);
    app = await load();
    const twin = app.row("GA-1013");
    expect(twin.a.hardExpiry).toBe(true);
    expect(twin.m.matches.length).toBeGreaterThan(0);
    expect(twin.m.recommendation).toBe("recommend_removal");
    expect(twin.m.blockedByHardExpiry).toBe("temporary_exception");

    // Hard expiry 2: the day after the GA-1002 exception ends it is back, critical, removal only.
    app.store.setAsOf("2027-01-15");
    app = await load();
    const lapsed = app.row("GA-1002");
    expect(lapsed.a.asOf).toBe("2027-01-15");
    expect(lapsed.a.hardExpiry).toBe(true);
    expect(lapsed.a.level).toBe("critical");
    expect(lapsed.a.needsReview).toBe(true);
    expect(lapsed.m.recommendation).toBe("recommend_removal");
  });
});

describe("real store: ledger saving", () => {
  it("a refused write is reported, the work stays usable, and a retry saves it", async () => {
    const app = await load();
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const res = app.store.recordDecision(
      app.row("GA-1002"),
      { decision: "escalate", rationale: "Owner should decide." },
      new Date(),
    );
    expect(res.ok).toBe(true);
    expect(app.store.getLedgerHealth()).toEqual({ unsaved: true, reason: "write_failed" });
    expect(saved()).toBeNull();
    expect(app.row("GA-1002").c.status).toBe("decided"); // still there in memory for export

    app.store.retryLedgerSave();
    expect(app.store.getLedgerHealth().unsaved).toBe(true);

    setItem.mockRestore();
    app.store.retryLedgerSave();
    expect(app.store.getLedgerHealth()).toEqual({ unsaved: false, reason: null });
    expect(res.ok && saved()?.includes(res.event.id)).toBe(true);
  });

  it.each([
    ["not JSON", "{oops"],
    ["wrong shape", JSON.stringify({ version: 1, events: [{ id: "x" }] })],
    ["other version", JSON.stringify({ version: 7, events: [] })],
  ])("an unreadable saved ledger (%s) is never overwritten silently", async (_n, text) => {
    window.localStorage.setItem(LEDGER_KEY, text);
    const app = await load();
    expect(app.ws().cases).toHaveLength(14); // demo ledger shown instead
    expect(app.store.getLedgerHealth()).toEqual({ unsaved: true, reason: "invalid_saved" });
    expect(app.store.getUnreadableLedgerText()).toBe(text);

    app.store.recordDecision(
      app.row("GA-1002"),
      { decision: "escalate", rationale: "Owner should decide." },
      new Date(),
    );
    app.store.setReviewer("someone");
    app.store.resetLedger();
    expect(saved()).toBe(text);
    expect(app.store.getLedgerHealth().unsaved).toBe(true);

    // Still untouched after a reload.
    const again = await load();
    expect(again.store.getLedgerHealth().reason).toBe("invalid_saved");
    expect(saved()).toBe(text);

    // Only the explicit decision replaces it.
    again.store.overwriteUnreadableLedger();
    expect(again.store.getLedgerHealth()).toEqual({ unsaved: false, reason: null });
    expect(JSON.parse(saved() ?? "null").version).toBe(1);
    expect(again.store.getUnreadableLedgerText()).toBeNull();
  });

  it("a first visit with nothing saved is not treated as a problem", async () => {
    const app = await load();
    expect(app.store.getLedgerHealth()).toEqual({ unsaved: false, reason: null });
  });
});

describe("real store: cloud answers and sync marks", () => {
  const BANK = "bank-a";
  const answer = (grantId: string, recommendation: Rec, bankId = BANK): AdviceResult => ({
    ok: true,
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
  const shown = (app: Awaited<ReturnType<typeof load>>, id: string) =>
    app.fresh.freshAdvice(app.store.syncStore.get(), app.row(id), app.ws().fingerprint);
  const optIn = async () => {
    const app = await load();
    app.store.setSyncEnabled(true);
    return app;
  };
  /** A server call that answers only when released. */
  function deferred<T>() {
    let release!: (v: T) => void;
    const promise = new Promise<T>((r) => (release = r));
    return { fn: vi.fn(() => promise), release };
  }

  it("does nothing while cloud sync is off", async () => {
    const app = await load();
    const fn = vi.fn();
    expect((await app.actions.askAdviceWith(fn, "GA-1011"))?.ok).toBe(false);
    expect((await app.actions.syncAllWith(fn))?.ok).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it("keeps an answer, then invalidates it on a ledger change", async () => {
    const app = await optIn();
    expect(
      await app.actions.askAdviceWith(async () => answer("GA-1011", "escalate"), "GA-1011"),
    ).toBeNull();
    expect(shown(app, "GA-1011")?.recommendation).toBe("escalate");
    app.store.recordDecision(
      app.row("GA-1002"),
      { decision: "escalate", rationale: "Owner should decide." },
      new Date(),
    );
    expect(shown(app, "GA-1011")).toBeNull();
    expect(app.store.syncStore.get().advice).toEqual({}); // removed, not just hidden
  });

  it.each([
    ["review date change", (a: Awaited<ReturnType<typeof load>>) => a.store.setAsOf("2026-12-20")],
    ["reset", (a: Awaited<ReturnType<typeof load>>) => a.store.resetLedger()],
    [
      "import",
      (a: Awaited<ReturnType<typeof load>>) =>
        a.store.replaceLedger(a.store.getLedger().events.slice(0, -1)),
    ],
    ["opt-out", (a: Awaited<ReturnType<typeof load>>) => a.store.setSyncEnabled(false)],
  ])("invalidates an answer on %s", async (name, change) => {
    const app = await optIn();
    await app.actions.askAdviceWith(async () => answer("GA-1011", "escalate"), "GA-1011");
    expect(shown(app, "GA-1011")).not.toBeNull();
    if (name === "reset") vi.setSystemTime(new Date(NOW.getTime() + 3 * 86_400_000));
    change(app);
    expect(shown(app, "GA-1011")).toBeNull();
    expect(app.store.syncStore.get().advice).toEqual({});
  });

  it("invalidates an answer when the day rolls over in an open tab, and after a reload next day", async () => {
    let app = await optIn();
    await app.actions.askAdviceWith(async () => answer("GA-1011", "escalate"), "GA-1011");
    expect(app.store.checkDayRollover()).toBe(false);
    expect(shown(app, "GA-1011")).not.toBeNull();
    vi.setSystemTime(new Date("2026-12-16T00:00:30.000Z"));
    expect(shown(app, "GA-1011")).toBeNull(); // hidden at once
    expect(app.store.checkDayRollover()).toBe(true);
    expect(app.store.syncStore.get().advice).toEqual({});

    vi.setSystemTime(NOW);
    window.localStorage.clear();
    app = await optIn();
    await app.actions.askAdviceWith(async () => answer("GA-1011", "escalate"), "GA-1011");
    expect(
      JSON.parse(window.localStorage.getItem(SYNC_KEY) ?? "{}").advice["GA-1011"],
    ).toBeTruthy();
    vi.setSystemTime(new Date("2026-12-16T09:00:00.000Z"));
    app = await load();
    expect(shown(app, "GA-1011")).toBeNull();
  });

  it("discards late answers: ledger changed, opted out, or replaced by a newer request", async () => {
    const app = await optIn();
    const slow = deferred<AdviceResult>();
    const first = app.actions.askAdviceWith(slow.fn, "GA-1011");
    app.store.recordDecision(
      app.row("GA-1002"),
      { decision: "temporary_exception", rationale: "Handover.", exceptionUntil: "2027-01-14" },
      new Date(),
    );
    slow.release(answer("GA-1011", "escalate"));
    expect((await first)?.code).toBe("stale");
    expect(shown(app, "GA-1011")).toBeNull();

    const slow2 = deferred<AdviceResult>();
    const second = app.actions.askAdviceWith(slow2.fn, "GA-1011");
    app.store.setSyncEnabled(false);
    slow2.release(answer("GA-1011", "escalate"));
    expect((await second)?.code).toBe("stale");
    expect(app.store.syncStore.get().advice).toEqual({});

    app.store.setSyncEnabled(true);
    const old = deferred<AdviceResult>();
    const older = app.actions.askAdviceWith(old.fn, "GA-1011");
    expect(
      await app.actions.askAdviceWith(
        async () => answer("GA-1011", "temporary_exception"),
        "GA-1011",
      ),
    ).toBeNull();
    old.release(answer("GA-1011", "keep"));
    expect((await older)?.code).toBe("stale");
    expect(shown(app, "GA-1011")?.recommendation).toBe("temporary_exception");
  });

  it("refuses to store an answer that says Keep for a case past a hard expiry", async () => {
    const app = await optIn();
    expect(app.row("GA-1013").a.hardExpiry).toBe(true);
    const err = await app.actions.askAdviceWith(async () => answer("GA-1013", "keep"), "GA-1013");
    expect(err?.code).toBe("stale");
    expect(shown(app, "GA-1013")).toBeNull();
    // A Keep cached while the case was fine is not shown once the grant has expired.
    await app.actions.askAdviceWith(async () => answer("GA-1011", "keep"), "GA-1011");
    expect(shown(app, "GA-1011")?.recommendation).toBe("keep");
    const stored = app.store.syncStore.get();
    const expired = { ...app.row("GA-1011"), a: { ...app.row("GA-1011").a, hardExpiry: true } };
    expect(app.fresh.freshAdvice(stored, expired, app.ws().fingerprint)).toBeNull();
  });

  it("sends only new or changed documents, and starts over when the bank changes", async () => {
    let app = await optIn();
    let bank = BANK;
    const sent: string[][] = [];
    const retain = vi.fn(async ({ data }: { data: { docs: { documentId: string }[] } }) => {
      const ids = data.docs.map((d) => d.documentId);
      sent.push(ids);
      const res: RetainResult = {
        ok: true,
        bankId: bank,
        accepted: ids,
        operationId: "op-1",
        async: true,
      };
      return res;
    });
    const total = app.actions.currentDocs().length;
    await app.actions.syncAllWith(retain);
    expect(sent.flat()).toHaveLength(total);
    expect(app.store.syncStore.get().bankId).toBe(BANK);

    sent.length = 0;
    await app.actions.syncAllWith(retain);
    expect(sent).toEqual([]); // nothing changed: nothing sent

    const res = app.store.recordDecision(
      app.row("GA-1002"),
      { decision: "escalate", rationale: "Owner should decide." },
      new Date(),
    );
    await app.actions.syncAllWith(retain);
    expect(sent).toEqual([[`ga-dec-${res.ok ? res.event.id : ""}`]]);

    // Reload keeps the marks; a reset on the same day rebuilds identical documents.
    app = await load();
    sent.length = 0;
    await app.actions.syncAllWith(retain);
    expect(sent).toEqual([]);

    // The server now answers for another bank: old confirmations are void.
    app.store.updateSync((s) => app.fresh.reconcileBank(s, "bank-b"));
    expect(app.store.syncStore.get().docs).toEqual({});
    bank = "bank-b";
    await app.actions.syncAllWith(retain);
    expect(sent.flat()).toHaveLength(total + 1);

    // A bank change first seen in a response also voids what was there.
    bank = "bank-c";
    app.store.recordDecision(
      app.row("GA-1003"),
      { decision: "escalate", rationale: "Owner should decide." },
      new Date(),
    );
    await app.actions.syncAllWith(retain);
    const state = app.store.syncStore.get();
    expect(state.bankId).toBe("bank-c");
    expect(Object.keys(state.docs)).toHaveLength(1);
  });
});

describe("real store: runs of several requests stop when the facts change", () => {
  const BANK = "bank-a";
  type App = Awaited<ReturnType<typeof load>>;
  type RetainCall = { data: { docs: { documentId: string }[] } };
  type CheckCall = { data: { docs: { documentId: string; operationId?: string | undefined }[] } };

  /** A server whose every answer waits until the test releases it. */
  function gate<I, R>(answer: (input: I, n: number) => R) {
    const calls: { input: I; release: () => void }[] = [];
    const fn = vi.fn(
      (input: I) =>
        new Promise<R>((resolve) => {
          const n = calls.length;
          calls.push({ input, release: () => resolve(answer(input, n)) });
        }),
    );
    const call = (n: number) => {
      const c = calls[n];
      if (!c) throw new Error(`request ${n} was never made`);
      return c;
    };
    return { fn, call };
  }
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  const accepted = (bankId = BANK) =>
    gate<RetainCall, RetainResult>(({ data }, n) => ({
      ok: true,
      bankId,
      accepted: data.docs.map((d) => d.documentId),
      operationId: `op-${n}`,
      async: true,
    }));
  const confirmed = (bankId = BANK) =>
    gate<CheckCall, CheckResult>(({ data }) => ({
      ok: true,
      bankId,
      docs: data.docs.map((d) => ({
        documentId: d.documentId,
        state: "confirmed" as const,
        memoryUnits: 2,
      })),
    }));
  const marks = (app: App) => app.store.syncStore.get().docs;
  const count = (app: App, status: string) =>
    Object.values(marks(app)).filter((d) => d.status === status).length;

  async function optIn() {
    const app = await load();
    app.store.setSyncEnabled(true);
    // Grow the ledger until it needs more than one batch of each kind (25 to send, 40 to check).
    for (const r of app.ws().rows) {
      if (app.actions.currentDocs().length > 40) break;
      if (r.c.status !== "open") continue;
      const res = app.store.recordDecision(
        r,
        { decision: "escalate", rationale: "Owner should decide." },
        new Date(),
      );
      expect(res.ok).toBe(true);
    }
    const total = app.actions.currentDocs().length;
    expect(total).toBeGreaterThan(40);
    return { app, total };
  }
  /** Everything sent and accepted, so every document is waiting for an indexing check. */
  async function allPending() {
    const { app, total } = await optIn();
    await app.actions.syncAllWith(async ({ data }) => ({
      ok: true,
      bankId: BANK,
      accepted: data.docs.map((d) => d.documentId),
      operationId: "op-1",
      async: true,
    }));
    expect(count(app, "pending")).toBe(total);
    return { app, total };
  }

  it("a full multi-batch sync with slow answers still marks every document", async () => {
    const { app, total } = await optIn();
    const server = accepted();
    const done = app.actions.syncAllWith(server.fn);
    for (let n = 0; n * 25 < total; n++) {
      await tick();
      expect(server.fn).toHaveBeenCalledTimes(n + 1); // strictly one batch at a time
      server.call(n).release();
    }
    expect(await done).toBeNull();
    expect(count(app, "pending")).toBe(total);
    expect(app.store.syncStore.get().bankId).toBe(BANK);
  });

  it("opting out during batch 1 sends no batch 2 and discards the late answer", async () => {
    const { app } = await optIn();
    const server = accepted();
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    app.store.setSyncEnabled(false);
    server.call(0).release();
    const res = await done;
    expect(res?.code).toBe("stale");
    expect(res?.message).toMatch(/switched off/);
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(marks(app)).toEqual({});
    expect(app.store.syncStore.get().lastError).toBeNull();
  });

  it("opting out and straight back in still ends the old run", async () => {
    const { app } = await optIn();
    const server = accepted();
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    app.store.setSyncEnabled(false);
    app.store.setSyncEnabled(true);
    server.call(0).release();
    expect((await done)?.code).toBe("stale");
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(marks(app)).toEqual({});
  });

  it("a late failure after opting out leaves no error marks", async () => {
    const { app } = await optIn();
    const server = gate<RetainCall, RetainResult>(() => ({
      ok: false,
      code: "upstream_error",
      message: "boom",
    }));
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    app.store.setSyncEnabled(false);
    server.call(0).release();
    expect((await done)?.code).toBe("stale");
    expect(marks(app)).toEqual({});
    expect(app.store.syncStore.get().lastError).toBeNull();
  });

  it("opening a pilot during batch 1 stops the run", async () => {
    const { app } = await optIn();
    const server = accepted();
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    const first = app.store.getLedger().events[0];
    if (!first) throw new Error("empty seed");
    const applied = app.store.applyPilot([first], {
      kind: "csv",
      fileName: "synthetic.csv",
      importedAt: NOW.toISOString(),
      grants: 1,
    });
    expect(applied.ok).toBe(true);
    expect(app.store.getMode()).toBe("pilot");
    server.call(0).release();
    const res = await done;
    expect(res?.code).toBe("stale");
    expect(res?.message).toMatch(/pilot/i);
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(marks(app)).toEqual({});
  });

  it("replacing the ledger during batch 1 marks nothing from the old one and sends none of it", async () => {
    const { app } = await optIn();
    const server = accepted();
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    const keep = app.store.getLedger().events.slice(0, 1);
    app.store.replaceLedger(keep);
    const live = new Set(app.actions.currentDocs().map((d) => d.documentId));
    server.call(0).release();
    const res = await done;
    expect(res?.code).toBe("stale");
    expect(res?.message).toMatch(/ledger changed/i);
    expect(server.fn).toHaveBeenCalledTimes(1);
    // Only a document that is still in the ledger, unchanged, may carry a mark.
    for (const id of Object.keys(marks(app))) expect(live.has(id)).toBe(true);
    expect(Object.keys(marks(app)).length).toBeLessThanOrEqual(live.size);
  });

  it("a bank switched here during batch 1 voids the late answer and stops the run", async () => {
    const { app } = await optIn();
    const server = accepted(BANK);
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    app.store.updateSync((s) => app.fresh.reconcileBank(s, "bank-b"));
    server.call(0).release();
    const res = await done;
    expect(res?.code).toBe("stale");
    expect(res?.message).toMatch(/bank/);
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(app.store.syncStore.get().bankId).toBe("bank-b");
    expect(marks(app)).toEqual({});
  });

  it("a bank switched between batches stops before the next request", async () => {
    const { app } = await optIn();
    const server = accepted(BANK);
    const done = app.actions.syncAllWith(server.fn);
    await tick();
    server.call(0).release();
    await tick();
    expect(server.fn).toHaveBeenCalledTimes(2);
    app.store.updateSync((s) => app.fresh.reconcileBank(s, "bank-b"));
    server.call(1).release();
    expect((await done)?.code).toBe("stale");
    expect(server.fn).toHaveBeenCalledTimes(2);
    expect(marks(app)).toEqual({});
  });

  it("indexing checks confirm every document across chunks when nothing changes", async () => {
    const { app, total } = await allPending();
    const server = confirmed();
    const done = app.actions.refreshPendingWith(server.fn);
    await tick();
    server.call(0).release();
    await tick();
    expect(server.fn).toHaveBeenCalledTimes(2);
    for (let n = 1; n * 40 < total; n++) {
      server.call(n).release();
      await tick();
    }
    expect(await done).toBeNull();
    expect(count(app, "confirmed")).toBe(total);
  });

  it("opting out during an indexing check confirms nothing and asks no further", async () => {
    const { app, total } = await allPending();
    const server = confirmed();
    const done = app.actions.refreshPendingWith(server.fn);
    await tick();
    app.store.setSyncEnabled(false);
    server.call(0).release();
    expect((await done)?.code).toBe("stale");
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(count(app, "confirmed")).toBe(0);
    expect(count(app, "pending")).toBe(total);
  });

  it("a late indexing answer never confirms a document re-sent to another bank meanwhile", async () => {
    const { app, total } = await allPending();
    const server = confirmed(BANK);
    const done = app.actions.refreshPendingWith(server.fn);
    await tick();
    // Meanwhile: the bank changes and the same documents are sent to the new one.
    app.store.updateSync((s) => app.fresh.reconcileBank(s, "bank-b"));
    await app.actions.syncAllWith(async ({ data }) => ({
      ok: true,
      bankId: "bank-b",
      accepted: data.docs.map((d) => d.documentId),
      operationId: "op-b",
      async: true,
    }));
    server.call(0).release();
    expect((await done)?.code).toBe("stale");
    expect(server.fn).toHaveBeenCalledTimes(1);
    expect(count(app, "confirmed")).toBe(0);
    expect(count(app, "pending")).toBe(total);
    expect(app.store.syncStore.get().bankId).toBe("bank-b");
  });

  it("replacing the ledger during an indexing check confirms nothing that is gone", async () => {
    const { app } = await allPending();
    const server = confirmed();
    const done = app.actions.refreshPendingWith(server.fn);
    await tick();
    app.store.replaceLedger(app.store.getLedger().events.slice(0, 1));
    const live = new Set(app.actions.currentDocs().map((d) => d.documentId));
    server.call(0).release();
    await done;
    expect(server.fn).toHaveBeenCalledTimes(1);
    for (const id of Object.keys(marks(app))) expect(live.has(id)).toBe(true);
  });
});
