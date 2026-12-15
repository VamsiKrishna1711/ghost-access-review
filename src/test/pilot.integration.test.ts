import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdviceResult, RetainResult } from "@/lib/memory-contract";

import { NOW } from "./ghost-fixtures";

/** Real store, real projection, real browser storage (jsdom). `load()` is a page reload. */
const DEMO_KEY = "ghost-access.ledger.v1";
const PILOT_KEY = "ghost-access.pilot.v1";
const MODE_KEY = "ghost-access.workspace.v1";
const SYNC_KEY = "ghost-access.sync.v1";
const TODAY = "2026-12-15";

// Synthetic snapshot. Review date 2026-12-15.
const CSV = [
  "grant_id,person_id,display_name,resource,privilege,granted_on,expires_on,last_used_on,monthly_seat_cost_inr",
  'P-001,E-1,"Rao, Meera",figma-org,admin,2025-01-10,2026-11-01,2026-05-01,1250.10', // expired
  'P-002,E-1,"Rao, Meera",figma-org,read,2025-02-10,2026-11-01,,1000', // expired, same seat as P-001
  "P-003,E-2,Arjun Nair,aws-prod,owner,2025-03-01,,2026-01-01,", // dormant owner, no cost
  "P-004,E-3,Sana Iqbal,notion,read,2026-10-01,2027-10-01,2026-12-10,800.20", // healthy
  "P-005,E-4,Dev Shah,slack,admin,2025-01-01,2026-10-01,2026-02-01,0.20", // expired
  "P-006,E-4,Dev Shah,jira,write,2025-01-01,2026-10-01,2026-02-01,499.90", // expired
  "P-007,E-5,Lee Wu,slack,admin,2025-01-01,2026-10-01,,300", // expired; Lee keeps P-008 on slack
  "P-008,E-5,Lee Wu,slack,read,2026-11-01,2027-11-01,2026-12-14,300", // healthy
  "P-009,E-6,Ana Roy,zoom,write,2025-01-01,2026-10-01,2026-02-01,999", // expired
].join("\r\n");
const SOURCE = {
  kind: "csv" as const,
  fileName: "snapshot.csv",
  importedAt: NOW.toISOString(),
  grants: 9,
};

async function load() {
  vi.resetModules();
  const store = await import("@/lib/ghost/store");
  const actions = await import("@/lib/ghost/sync-actions");
  const csv = await import("@/lib/ghost/csv");
  const rep = await import("@/lib/ghost/report");
  const fresh = await import("@/lib/ghost/freshness");
  const ws = () => store.deriveWorkspace(store.getLedger(), new Date());
  const row = (id: string) => {
    const r = ws().rows.find((x) => x.c.grantId === id);
    if (!r) throw new Error(`no case ${id}`);
    return r;
  };
  const report = () => rep.buildReport(ws(), new Date());
  const events = (text = CSV) => {
    const r = csv.readSnapshot(text, TODAY);
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join("; "));
    return csv.snapshotToEvents(r.rows);
  };
  const decide = (
    id: string,
    decision: "recommend_removal" | "temporary_exception" | "escalate",
    rationale = "Reviewed.",
  ) => {
    const res = store.recordDecision(
      row(id),
      decision === "temporary_exception"
        ? { decision, rationale, exceptionUntil: "2027-01-31" }
        : { decision, rationale },
      new Date(),
    );
    if (!res.ok) throw new Error(res.errors.join("; "));
    return res.event;
  };
  return { store, actions, csv, rep, fresh, ws, row, report, events, decide };
}
type App = Awaited<ReturnType<typeof load>>;
const get = (k: string) => window.localStorage.getItem(k);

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

describe("pilot: CSV → preview → risk → decision → report", () => {
  it("previews with the same engine, then applies, decides and reports from the ledger", async () => {
    const app = await load();
    const events = app.events();

    // Preview: the engine run on the file alone, nothing stored.
    const preview = app.store.deriveWorkspace(
      { version: 1, events, reviewer: "reviewer", asOf: null, source: SOURCE },
      new Date(),
    );
    expect(get(PILOT_KEY)).toBeNull();
    expect(app.store.getMode()).toBe("demo");
    const level = (ws: typeof preview, id: string) => ws.rows.find((r) => r.c.grantId === id)?.a;
    expect(level(preview, "P-001")).toMatchObject({
      level: "critical",
      hardExpiry: true,
      baseline: "recommend_removal",
    });
    expect(level(preview, "P-003")).toMatchObject({
      level: "medium",
      hardExpiry: false,
      baseline: "escalate",
    });
    expect(level(preview, "P-004")).toMatchObject({ level: "safe", needsReview: false });
    expect(preview.queue.map((r) => r.c.grantId).sort()).toEqual([
      "P-001",
      "P-002",
      "P-003",
      "P-005",
      "P-006",
      "P-007",
      "P-009",
    ]);

    expect(app.store.applyPilot(events, SOURCE)).toEqual({ ok: true });
    expect(app.store.getMode()).toBe("pilot");
    // What was previewed is exactly what is now under review.
    expect(app.ws().queue.map((r) => [r.c.grantId, r.a.level, r.a.score])).toEqual(
      preview.queue.map((r) => [r.c.grantId, r.a.level, r.a.score]),
    );

    let report = app.report();
    expect(report.scope).toMatchObject({
      kind: "pilot",
      sourceFile: "snapshot.csv",
      reviewDate: TODAY,
      grants: 9,
      people: 6,
      resources: 6,
      ledgerEvents: 16,
      earliestGrant: "2025-01-01",
      latestGrant: "2026-11-01",
    });
    expect(report.counts).toMatchObject({
      pending: 7,
      decided: 0,
      noFinding: 2,
      pastHardExpiry: 6,
    });
    expect(report.savings.subtotalInr).toBe(0);
    expect(report.savings).toMatchObject({
      seatsCounted: 0,
      removalGrants: 0,
      grantsPriced: 8,
      grantsTotal: 9,
    });

    const d1 = app.decide("P-001", "recommend_removal", "Left the design team in May.");
    report = app.report();
    expect(report.counts).toMatchObject({ pending: 6, decided: 1, noFinding: 2 });
    const r1 = report.rows.find((r) => r.grantId === "P-001");
    expect(r1).toMatchObject({
      status: "decided",
      decision: "recommend_removal",
      rationale: "Left the design team in May.",
      reviewer: "reviewer",
      decidedOn: TODAY,
      expiresOn: "2026-11-01",
      lastUsedOn: "2026-05-01",
      monthlySeatCostInr: 1250.1,
      ruleRecommendation: "Recommend removal",
    });
    expect(r1?.evidenceIds).toContain("csv-g-P-001");
    expect(r1?.reasons.join(" ")).toMatch(/expir/i);
    expect(r1?.nextAction).toMatch(/Ghost Access has not removed it/);
    // Meera still holds P-002 on the same seat: nothing is counted yet.
    expect(r1?.savingsNote).toBe("other_access_remains");
    expect(report.savings.subtotalInr).toBe(0);
    expect(app.store.getLedger().events.at(-1)?.id).toBe(d1.id);

    const pending = report.rows.find((r) => r.grantId === "P-003");
    expect(pending).toMatchObject({ status: "pending", decision: null, rationale: null });
    expect(pending?.nextAction).toBe("Reviewer to record a decision.");
    expect(report.rows.find((r) => r.grantId === "P-004")).toMatchObject({
      status: "no_finding",
      nextAction: "None.",
    });

    // Survives a reload, still on the pilot.
    const again = await load();
    expect(again.store.getMode()).toBe("pilot");
    expect(again.report().counts).toMatchObject({ pending: 6, decided: 1 });
    expect(again.report().rows.find((r) => r.grantId === "P-001")?.rationale).toBe(
      "Left the design team in May.",
    );
  });

  it("a hard expiry stays removal-only in the pilot, and an exception shows its end and re-review date", async () => {
    const app = await load();
    app.store.applyPilot(app.events(), SOURCE);
    app.decide("P-005", "temporary_exception");
    expect(app.row("P-006").m.recommendation).toBe("recommend_removal"); // same person, also expired
    const r = app.report().rows.find((x) => x.grantId === "P-005");
    expect(r).toMatchObject({ status: "decided", exceptionUntil: "2027-01-31", savingsNote: null });
    expect(r?.nextAction).toBe("Keep until 2027-01-31; review again on 2027-02-01.");
    app.store.setAsOf("2027-02-01");
    expect(app.report().rows.find((x) => x.grantId === "P-005")).toMatchObject({
      status: "pending",
      level: "critical",
    });
  });
});

describe("pilot: potential savings arithmetic", () => {
  async function decided() {
    const app = await load();
    app.store.applyPilot(app.events(), SOURCE);
    app.decide("P-001", "recommend_removal");
    app.decide("P-002", "recommend_removal"); // completes Meera's figma seat
    app.decide("P-003", "recommend_removal"); // no cost in file
    app.decide("P-005", "recommend_removal");
    app.decide("P-006", "recommend_removal");
    app.decide("P-007", "recommend_removal"); // Lee keeps P-008 on slack
    app.decide("P-009", "temporary_exception"); // priced but not a removal
    return app;
  }

  it("counts each seat once, only priced removals, exactly to the paisa", async () => {
    const app = await decided();
    const { savings, rows, counts } = app.report();
    expect(counts).toMatchObject({ pending: 0, decided: 7, noFinding: 2 });
    expect(counts.byDecision).toEqual({
      recommend_removal: 6,
      temporary_exception: 1,
      escalate: 0,
    });
    // 1250.10 (figma seat, once, highest of 1250.10 / 1000) + 0.20 + 499.90
    expect(savings.subtotalInr).toBe(1750.2);
    expect(savings).toMatchObject({
      seatsCounted: 3,
      removalGrants: 6,
      removalGrantsPriced: 5,
      seatsOtherAccessRemains: 1,
      seatsNotPriced: 1,
      seatsWithDifferingCosts: 1,
      grantsPriced: 8,
      grantsTotal: 9,
    });
    const note = (id: string) => {
      const r = rows.find((x) => x.grantId === id);
      return [r?.savingsNote, r?.potentialSavingInr];
    };
    expect(note("P-001")).toEqual(["counted", 1250.1]);
    expect(note("P-002")).toEqual(["same_seat_counted_once", 0]);
    expect(note("P-003")).toEqual(["not_priced", 0]);
    expect(note("P-005")).toEqual(["counted", 0.2]);
    expect(note("P-006")).toEqual(["counted", 499.9]);
    expect(note("P-007")).toEqual(["other_access_remains", 0]);
    expect(note("P-008")).toEqual([null, 0]);
    expect(note("P-009")).toEqual([null, 0]);
    // The subtotal is exactly the sum of the rows marked as counted, and nothing else.
    const paise = rows.reduce((s, r) => s + Math.round(r.potentialSavingInr * 100), 0);
    expect(paise).toBe(175020);
    expect(
      rows.filter((r) => r.potentialSavingInr > 0).every((r) => r.savingsNote === "counted"),
    ).toBe(true);
    expect(savings.assumptions.join(" ")).toMatch(/Potential, not realized/);
    expect(app.rep.formatInr(savings.subtotalInr)).toBe("₹1,750.20");
    expect(app.rep.formatInr(1234567.5)).toBe("₹12,34,567.50");
  });

  it("drops a seat from the subtotal as soon as its decision no longer stands", async () => {
    const app = await decided();
    const res = app.store.reopenCase("P-005", "Still needed for audit.", new Date());
    expect(res.ok).toBe(true);
    const { savings, rows } = app.report();
    expect(savings.subtotalInr).toBe(1750);
    expect(savings.seatsCounted).toBe(2);
    expect(rows.find((r) => r.grantId === "P-005")).toMatchObject({
      status: "pending",
      savingsNote: null,
    });
  });

  it("the demo has no seat costs, so its report states ₹0 rather than inventing a figure", async () => {
    const app = await load();
    app.decide("GA-1001", "recommend_removal");
    const { savings, scope } = app.report();
    expect(scope.kind).toBe("demo");
    expect(scope.label).toMatch(/invented/);
    expect(savings).toMatchObject({
      subtotalInr: 0,
      seatsCounted: 0,
      removalGrants: 1,
      removalGrantsPriced: 0,
      grantsPriced: 0,
    });
  });
});

describe("pilot: exports", () => {
  it("results CSV has one row per grant, matches the report, and cannot run as a formula", async () => {
    const app = await load();
    app.store.applyPilot(app.events(), SOURCE);
    app.decide("P-001", "recommend_removal", '=HYPERLINK("http://x","click")');
    app.decide("P-002", "recommend_removal", 'Said "no longer needed", twice.\nSecond line.');
    app.decide("P-005", "recommend_removal", "+1 from the owner");
    const report = app.report();
    const text = app.rep.reportCsv(report);
    expect(text.startsWith("\uFEFF")).toBe(true);
    const t = app.csv.parseCsv(text);
    if (!t.ok) throw new Error(t.error);
    const [head, ...body] = t.records.map((r) => r.cells);
    expect(head).toEqual([...app.rep.RESULTS_HEADINGS]);
    expect(body).toHaveLength(9);
    expect(body.every((r) => r.length === app.rep.RESULTS_HEADINGS.length)).toBe(true);
    const col = (name: (typeof app.rep.RESULTS_HEADINGS)[number]) =>
      app.rep.RESULTS_HEADINGS.indexOf(name);
    const line = (id: string) => body.find((r) => r[0] === id) ?? [];
    expect(body.map((r) => r[0])).toEqual(report.rows.map((r) => r.grantId));
    expect(line("P-001")[col("rationale")]).toBe('\'=HYPERLINK("http://x","click")');
    expect(line("P-002")[col("rationale")]).toBe('Said "no longer needed", twice.\nSecond line.');
    expect(line("P-005")[col("rationale")]).toBe("'+1 from the owner");
    expect(line("P-001")[col("display_name")]).toBe("Rao, Meera");
    expect(line("P-001")[col("status")]).toBe("Decided");
    expect(line("P-001")[col("decision")]).toBe("Recommend removal");
    expect(line("P-001")[col("evidence_event_ids")]).toContain("csv-g-P-001");
    expect(line("P-003")[col("status")]).toBe("Pending review");
    expect(line("P-004")[col("status")]).toBe("No finding");
    expect(line("P-001")[col("monthly_seat_cost_inr")]).toBe("1250.1");
    // The money column adds up to the report's subtotal: 1250.10 + 0.20.
    const sum = body.reduce(
      (s, r) => s + Math.round(Number(r[col("potential_monthly_saving_inr")] || 0) * 100),
      0,
    );
    expect(sum).toBe(125030);
    expect(report.savings.subtotalInr).toBe(1250.3);
    // No raw cell starts with a formula trigger.
    expect(text).not.toMatch(/(^|,)"[=+@-]/m);
  });
});

describe("pilot: isolation from the demo, storage and cloud", () => {
  async function demoWithHistory() {
    const app = await load();
    app.decide("GA-1002", "temporary_exception", "Handover.");
    expect(app.row("GA-1011").m.altered).toBe(true);
    return app;
  }

  it("keeps the demo ledger byte-for-byte, in its own storage, and gives it back on switch", async () => {
    let app = await demoWithHistory();
    const demoBefore = get(DEMO_KEY);
    expect(demoBefore).toContain("Handover.");

    app.store.applyPilot(app.events(), SOURCE);
    expect(JSON.parse(get(MODE_KEY) ?? "null")).toBe("pilot");
    expect(get(DEMO_KEY)).toBe(demoBefore);
    expect(get(PILOT_KEY)).toContain("csv-g-P-001");
    expect(get(PILOT_KEY)).not.toContain("GA-1002");
    expect(get(DEMO_KEY)).not.toContain("P-001");

    // The pilot starts with no memory at all: no demo precedent leaks in.
    expect(app.ws().precedents).toEqual([]);
    expect(app.ws().rows.every((r) => r.m.matches.length === 0 && !r.m.altered)).toBe(true);
    expect(
      app
        .ws()
        .cases.map((c) => c.grantId)
        .some((id) => id.startsWith("GA-")),
    ).toBe(false);

    const d = app.decide("P-001", "recommend_removal");
    app.store.setReviewer("Owner");
    app.store.setAsOf("2026-12-20");
    expect(get(DEMO_KEY)).toBe(demoBefore);
    expect(app.ws().precedents.map((p) => p.eventId)).toEqual([d.id]); // only its own

    // Demo-only actions cannot reach the pilot while it is on screen.
    const pilotBefore = get(PILOT_KEY);
    app.store.resetLedger();
    app.store.replaceLedger(app.store.getDemoLedger().events);
    expect(get(PILOT_KEY)).toBe(pilotBefore);
    expect(app.store.getMode()).toBe("pilot");
    expect(app.store.getLedger().events.some((e) => e.id === d.id)).toBe(true);

    // Reload, then switch back: the demo and its decision are as they were left.
    window.localStorage.setItem(DEMO_KEY, demoBefore ?? "");
    app = await load();
    expect(app.store.getMode()).toBe("pilot");
    app.store.showWorkspace("demo");
    expect(app.store.getMode()).toBe("demo");
    expect(app.row("GA-1002").c.status).toBe("decided");
    expect(app.row("GA-1011").m.altered).toBe(true);
    expect(app.ws().state.reviewer).toBe("reviewer");
    expect(app.ws().state.asOf).toBeNull();
    expect(app.ws().precedents.some((p) => p.grantId === "P-001")).toBe(false);
    expect(get(PILOT_KEY)).toBe(pilotBefore);

    app.store.showWorkspace("pilot");
    expect(app.row("P-001").c.status).toBe("decided");
    expect(app.ws().state).toMatchObject({ reviewer: "Owner", asOf: "2026-12-20" });
  });

  it("never replaces an existing pilot without explicit confirmation, and deletes only on request", async () => {
    const app = await demoWithHistory();
    const demoBefore = get(DEMO_KEY);
    app.store.applyPilot(app.events(), SOURCE);
    app.decide("P-001", "recommend_removal");
    const pilotBefore = get(PILOT_KEY);

    const other = app.events(
      "grant_id,person_id,display_name,resource,privilege,granted_on\nZ-01,E-9,New Person,crm,admin,2025-01-01",
    );
    const refused = app.store.applyPilot(other, { ...SOURCE, fileName: "second.csv", grants: 1 });
    expect(refused.ok).toBe(false);
    expect(get(PILOT_KEY)).toBe(pilotBefore);
    // Refused from the demo side too.
    app.store.showWorkspace("demo");
    expect(app.store.applyPilot(other, SOURCE).ok).toBe(false);
    expect(get(PILOT_KEY)).toBe(pilotBefore);
    expect(app.store.getMode()).toBe("demo");
    // A broken snapshot never replaces anything, even when confirmed.
    expect(app.store.applyPilot([{ nonsense: true }], SOURCE, { replace: true }).ok).toBe(false);
    expect(app.store.applyPilot([], SOURCE, { replace: true }).ok).toBe(false);
    expect(get(PILOT_KEY)).toBe(pilotBefore);

    expect(
      app.store.applyPilot(
        other,
        { ...SOURCE, fileName: "second.csv", grants: 1 },
        { replace: true },
      ).ok,
    ).toBe(true);
    expect(app.ws().cases.map((c) => c.grantId)).toEqual(["Z-01"]);
    expect(get(DEMO_KEY)).toBe(demoBefore);

    app.store.deletePilot();
    expect(get(PILOT_KEY)).toBeNull();
    expect(app.store.getMode()).toBe("demo");
    expect(app.store.getPilotLedger().events).toEqual([]);
    expect(get(DEMO_KEY)).toBe(demoBefore);
    expect(app.row("GA-1002").c.status).toBe("decided");
    // With no pilot, asking for it shows the demo.
    app.store.showWorkspace("pilot");
    expect(app.store.getMode()).toBe("demo");
  });

  it("an unreadable stored pilot is not overwritten silently, and a refused save is reported", async () => {
    window.localStorage.setItem(PILOT_KEY, "{oops");
    window.localStorage.setItem(MODE_KEY, JSON.stringify("pilot"));
    let app = await load();
    expect(app.store.getMode()).toBe("demo"); // nothing readable to show
    expect(app.store.applyPilot(app.events(), SOURCE).ok).toBe(false);
    expect(app.store.applyPilot(app.events(), SOURCE, { replace: true }).ok).toBe(true);
    expect(get(PILOT_KEY)).toBe("{oops"); // still there until the user confirms in the warning
    expect(app.store.getLedgerHealth()).toEqual({ unsaved: true, reason: "invalid_saved" });
    expect(app.store.getUnreadableLedgerText()).toBe("{oops");
    app.store.overwriteUnreadableLedger();
    expect(get(PILOT_KEY)).toContain("csv-g-P-001");
    expect(app.store.getLedgerHealth().unsaved).toBe(false);

    window.localStorage.clear();
    app = await load();
    app.store.applyPilot(app.events(), SOURCE);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    app.decide("P-001", "recommend_removal");
    expect(app.store.getLedgerHealth()).toEqual({ unsaved: true, reason: "write_failed" });
    expect(get(PILOT_KEY)).not.toContain("decision.recorded");
  });

  it("makes no cloud call for the pilot and leaves the demo's cloud state alone", async () => {
    const app = await demoWithHistory();
    app.store.setSyncEnabled(true);
    const retain = vi.fn(async ({ data }: { data: { docs: { documentId: string }[] } }) => {
      const res: RetainResult = {
        ok: true,
        bankId: "bank-a",
        accepted: data.docs.map((d) => d.documentId),
        operationId: "op",
        async: true,
      };
      return res;
    });
    const answer = (grantId: string): AdviceResult => ({
      ok: true,
      grantId,
      bankId: "bank-a",
      generatedAt: NOW.toISOString(),
      text: "a",
      modelRecommendation: "escalate",
      recommendation: "escalate",
      overriddenByHardExpiry: false,
      citations: [],
      recalled: [],
    });
    await app.actions.syncAllWith(retain);
    await app.actions.askAdviceWith(async () => answer("GA-1011"), "GA-1011");
    const demoFp = app.ws().fingerprint;
    const demoRow = app.row("GA-1011");
    const cloudBefore = get(SYNC_KEY);
    expect(Object.keys(app.store.syncStore.get().docs).length).toBeGreaterThan(10);

    // A slow advice call is still in flight when the pilot is opened.
    let release!: (v: AdviceResult) => void;
    const slow = app.actions.askAdviceWith(
      () => new Promise<AdviceResult>((r) => (release = r)),
      "GA-1012",
    );

    app.store.applyPilot(app.events(), SOURCE);
    retain.mockClear();
    const fn = vi.fn();

    // The UI's view of sync is "off, nothing synced", and it cannot be switched on.
    expect(app.store.getSyncView()).toEqual(app.fresh.freshSync());
    app.store.setSyncEnabled(false);
    app.store.setSyncEnabled(true);
    expect(get(SYNC_KEY)).toBe(cloudBefore);
    expect(
      app.fresh.freshAdvice(app.store.getSyncView(), app.row("P-001"), app.ws().fingerprint),
    ).toBeNull();

    // No action reaches the server function.
    for (const result of [
      await app.actions.syncAllWith(fn),
      await app.actions.refreshPendingWith(fn, true),
      await app.actions.askAdviceWith(fn, "P-001"),
    ]) {
      expect(result).toMatchObject({ ok: false });
      expect(result?.message).toMatch(/local only/);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(retain).not.toHaveBeenCalled();

    // Pilot work does not prune or alter what the demo had synced.
    app.decide("P-001", "recommend_removal");
    app.store.setAsOf("2026-12-25");
    expect(get(SYNC_KEY)).toBe(cloudBefore);

    release(answer("GA-1012"));
    expect((await slow)?.code).toBe("stale");
    expect(get(SYNC_KEY)).toBe(cloudBefore);
    expect(get(SYNC_KEY)).not.toContain("P-001");

    // Back on the demo, its answer and marks are as they were.
    app.store.showWorkspace("demo");
    expect(app.fresh.freshAdvice(app.store.getSyncView(), demoRow, demoFp)?.recommendation).toBe(
      "escalate",
    );
    retain.mockClear();
    await app.actions.syncAllWith(retain);
    expect(retain).not.toHaveBeenCalled(); // nothing to resend
  });
});
