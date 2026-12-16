import { useMemo, useSyncExternalStore } from "react";

import {
  buildCases,
  eventsAsOf,
  newEventId,
  validateEvents,
  type AccessCase,
  type DecisionInput,
  type DemoSave,
} from "./ledger";
import {
  extractPrecedents,
  recommendWithMemory,
  type MemoryRecommendation,
  type Precedent,
} from "./learning";
import {
  freshSync,
  ledgerFingerprint,
  loadSyncState,
  pruneSync,
  withEnabled,
  type SyncState,
} from "./freshness";
import { buildMemoryDocs } from "./memory-docs";
import { LEVEL_ORDER, assess, type Assessment } from "./risk";
import { buildSeed } from "./seed";
import { toDay, type LedgerEvent } from "./types";

export type { AdviceBasis, DocSync, StoredAdvice, SyncState } from "./freshness";

/**
 * Whether what is on screen is also on disk.
 * - write_failed: the browser refused the last save (storage full or blocked).
 * - blocked: storage could not even be read.
 * - invalid_saved: saved data exists but is unreadable; it is left untouched until the user decides.
 */
export type StoreHealth = {
  unsaved: boolean;
  reason: null | "write_failed" | "blocked" | "invalid_saved";
};
const HEALTHY: StoreHealth = { unsaved: false, reason: null };

/** Tiny persistent store. Browser storage is only touched from the browser. */
function createStore<T>(
  key: string,
  /** Call `reject()` when saved data exists but cannot be used. */
  load: (raw: unknown, reject: () => void) => T,
  storage: () => Storage,
  opts: { protect?: boolean } = {},
) {
  let state: T | undefined;
  let health: StoreHealth = HEALTHY;
  /** Unreadable saved text we refuse to overwrite without the user's say-so. */
  let held: string | null = null;
  const listeners = new Set<() => void>();
  const read = (): T => {
    if (state !== undefined) return state;
    let text: string | null = null;
    let raw: unknown = null;
    let invalid = false;
    try {
      text = storage().getItem(key);
    } catch {
      health = { unsaved: true, reason: "blocked" };
    }
    if (text) {
      try {
        raw = JSON.parse(text);
      } catch {
        invalid = true;
      }
    }
    state = load(raw, () => {
      invalid = true;
    });
    if (invalid && text && opts.protect) {
      held = text;
      health = { unsaved: true, reason: "invalid_saved" };
    }
    return state;
  };
  const persist = () => {
    if (held !== null) return;
    try {
      storage().setItem(key, JSON.stringify(state));
      health = HEALTHY;
    } catch {
      // Keep working in memory, but never pretend it was saved.
      if (health.reason !== "write_failed") health = { unsaved: true, reason: "write_failed" };
    }
  };
  const notify = () => listeners.forEach((l) => l());
  const set = (next: T) => {
    state = next;
    persist();
    notify();
  };
  let server: T | undefined;
  return {
    get: read,
    /** Snapshot for server render and hydration: never touches browser storage. */
    getServer: (): T => (server ??= load(null, () => {})),
    set,
    update: (fn: (s: T) => T) => set(fn(read())),
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    health: (): StoreHealth => {
      read();
      return health;
    },
    /** Tries the save again, e.g. after the user freed space. */
    retry: () => {
      read();
      persist();
      notify();
    },
    heldText: (): string | null => {
      read();
      return held;
    },
    /** Explicit user decision: replace the unreadable saved data with the current state. */
    release: () => {
      read();
      held = null;
      persist();
      notify();
    },
    /** Removes the saved copy and returns to the empty state. */
    clear: () => {
      state = load(null, () => {});
      held = null;
      try {
        storage().removeItem(key);
        health = HEALTHY;
      } catch {
        health = { unsaved: true, reason: "write_failed" };
      }
      notify();
    },
  };
}

// ── Ledger ────────────────────────────────────────────────────────────────
export type LedgerState = {
  version: 1;
  events: LedgerEvent[];
  reviewer: string;
  /** Optional review date override (YYYY-MM-DD) for demos; null means today. */
  asOf: string | null;
  /** Present only on the pilot ledger: the uploaded file it was built from. */
  source?: PilotSource;
};
export type PilotSource = { kind: "csv"; fileName: string; importedAt: string; grants: number };

const freshLedger = (): LedgerState => ({
  version: 1,
  events: buildSeed(new Date()),
  reviewer: "reviewer",
  asOf: null,
});

/** Reads a saved ledger; null when it is not one. */
function readLedgerState(raw: unknown): LedgerState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<LedgerState>;
  if (r.version !== 1 || !Array.isArray(r.events)) return null;
  const v = validateEvents(r.events);
  if (!v.ok || v.events.length === 0) return null;
  const out: LedgerState = {
    version: 1,
    events: v.events,
    reviewer: typeof r.reviewer === "string" && r.reviewer.trim() ? r.reviewer : "reviewer",
    asOf: typeof r.asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.asOf) ? r.asOf : null,
  };
  const src = r.source as Partial<PilotSource> | undefined;
  if (
    src &&
    typeof src === "object" &&
    src.kind === "csv" &&
    typeof src.fileName === "string" &&
    typeof src.importedAt === "string" &&
    typeof src.grants === "number"
  )
    out.source = {
      kind: "csv",
      fileName: src.fileName,
      importedAt: src.importedAt,
      grants: src.grants,
    };
  return out;
}

/** The synthetic demo ledger. Never holds uploaded data. */
const demoStore = createStore<LedgerState>(
  "ghost-access.ledger.v1",
  (raw, reject) => {
    const s = readLedgerState(raw);
    if (s) {
      const { source: _never, ...demo } = s;
      return demo;
    }
    // Saved data exists but is not a valid ledger: show the demo, leave the saved copy alone.
    if (raw !== null) reject();
    return freshLedger();
  },
  () => window.localStorage,
  { protect: true },
);

// ── Pilot: an uploaded access snapshot, kept apart from the demo ───────────
const emptyPilot = (): LedgerState => ({
  version: 1,
  events: [],
  reviewer: "reviewer",
  asOf: null,
});

/**
 * The pilot ledger has its own storage key. It lives in this browser's local storage only:
 * it is never sent to a server and never reaches cloud sync.
 */
const pilotStore = createStore<LedgerState>(
  "ghost-access.pilot.v1",
  (raw, reject) => {
    const s = readLedgerState(raw);
    if (s?.source) return s;
    if (raw !== null) reject();
    return emptyPilot();
  },
  () => window.localStorage,
  { protect: true },
);

export type Mode = "demo" | "pilot";
const modeStore = createStore<Mode>(
  "ghost-access.workspace.v1",
  (raw) => (raw === "pilot" ? "pilot" : "demo"),
  () => window.localStorage,
);

const activeStore = () =>
  modeStore.get() === "pilot" && pilotStore.get().events.length > 0 ? pilotStore : demoStore;

/** Which ledger is on screen. Pilot only while one exists and was chosen. */
export const getMode = (): Mode => (activeStore() === pilotStore ? "pilot" : "demo");

/** Everything below reads and writes whichever ledger is on screen, and only that one. */
const ledgerStore = {
  get: () => activeStore().get(),
  getServer: demoStore.getServer,
  set: (next: LedgerState) => activeStore().set(next),
  update: (fn: (s: LedgerState) => LedgerState) => activeStore().update(fn),
  subscribe: (l: () => void) => {
    const off = [demoStore.subscribe(l), pilotStore.subscribe(l), modeStore.subscribe(l)];
    return () => off.forEach((f) => f());
  },
  health: () => activeStore().health(),
  retry: () => activeStore().retry(),
  heldText: () => activeStore().heldText(),
  release: () => activeStore().release(),
};

export function useMode(): Mode {
  return useSyncExternalStore(ledgerStore.subscribe, getMode, () => "demo" as const);
}
/** The pilot ledger whether or not it is on screen; `events` is empty when there is none. */
export function usePilotLedger(): LedgerState {
  return useSyncExternalStore(pilotStore.subscribe, pilotStore.get, pilotStore.getServer);
}
export const getPilotLedger = () => pilotStore.get();
export const getDemoLedger = () => demoStore.get();

/**
 * Makes an uploaded snapshot the pilot ledger and shows it. The demo ledger is not touched.
 * An existing pilot is only replaced when `replace` is passed, i.e. after the user confirmed.
 */
export function applyPilot(
  events: readonly unknown[],
  source: PilotSource,
  opts: { replace?: boolean } = {},
): { ok: true } | { ok: false; errors: string[] } {
  if ((pilotStore.get().events.length > 0 || pilotStore.heldText() !== null) && !opts.replace)
    return {
      ok: false,
      errors: ["A pilot already exists in this browser. Confirm that it should be replaced."],
    };
  const v = validateEvents(events);
  if (!v.ok) return v;
  if (v.events.length === 0) return { ok: false, errors: ["The snapshot has no grants."] };
  pilotStore.set({ version: 1, events: v.events, reviewer: "reviewer", asOf: null, source });
  modeStore.set("pilot");
  return { ok: true };
}
/** Switches what is on screen. Neither ledger is changed. */
export function showWorkspace(mode: Mode) {
  modeStore.set(mode);
}
/** Deletes the pilot ledger from this browser and returns to the demo. */
export function deletePilot() {
  pilotStore.clear();
  modeStore.set("demo");
}

export type CaseRow = { c: AccessCase; a: Assessment; m: MemoryRecommendation };
export type Workspace = {
  state: LedgerState;
  /** Changes with any change to the event log. */
  fingerprint: string;
  now: Date;
  cases: AccessCase[];
  rows: CaseRow[];
  queue: CaseRow[];
  precedents: Precedent[];
  /** The events applied on the review date: everything dated on or before it. */
  applied: LedgerEvent[];
  /**
   * Events dated after the review date. They stay in storage and exports but are not applied:
   * no case, precedent or recommendation on screen uses them. While there are any, the ledger
   * is read-only and no cloud call is made.
   */
  later: LedgerEvent[];
};

export function deriveWorkspace(state: LedgerState, realNow: Date): Workspace {
  const now = state.asOf ? new Date(`${state.asOf}T12:00:00.000Z`) : realNow;
  const { applied, later } = eventsAsOf(state.events, toDay(now));
  const cases = buildCases(applied);
  const precedents = extractPrecedents(applied, cases, toDay(now));
  const rows = cases
    .map((c) => {
      const a = assess(c, now);
      return { c, a, m: recommendWithMemory(c, a, precedents) };
    })
    .sort(
      (x, y) =>
        LEVEL_ORDER[x.a.level] - LEVEL_ORDER[y.a.level] ||
        y.a.score - x.a.score ||
        x.c.grantId.localeCompare(y.c.grantId),
    );
  return {
    state,
    fingerprint: ledgerFingerprint(state.events),
    now,
    cases,
    rows,
    queue: rows.filter((r) => r.a.needsReview),
    precedents,
    applied,
    later,
  };
}

/** The review date in force for a ledger: the pinned one, or the calendar day. */
export const reviewDayOf = (s: LedgerState, realNow: Date): string => s.asOf ?? toDay(realNow);

/**
 * Why the ledger cannot be changed or sent to the cloud right now, or null. A review date
 * earlier than the newest event is a look at the past: nothing may be recorded into it.
 */
export function historyLock(s: LedgerState, realNow: Date): string | null {
  const day = reviewDayOf(s, realNow);
  const { later } = eventsAsOf(s.events, day);
  if (later.length === 0) return null;
  const latest = later.reduce((m, e) => (e.at > m ? e.at : m), "").slice(0, 10);
  return `The review date ${day} is earlier than ${later.length} ledger event${later.length === 1 ? "" : "s"} (latest ${latest}). They are kept but not applied, and nothing can be recorded or sent while looking at the past. Move the review date to ${latest} or later.`;
}

// ── Calendar day: a tab left open over midnight must re-run the dated rules ──
let day = "";
const dayListeners = new Set<() => void>();
let dayTimer: ReturnType<typeof setInterval> | undefined;
const currentDay = () => (day ||= toDay(new Date()));

/** Re-derives everything dated when the UTC day has changed. Returns true if it had. */
export function checkDayRollover(): boolean {
  const before = currentDay();
  const today = toDay(new Date());
  if (today === before) return false;
  day = today;
  reconcileSync();
  dayListeners.forEach((l) => l());
  return true;
}
function subscribeDay(l: () => void) {
  dayListeners.add(l);
  if (dayListeners.size === 1) {
    dayTimer = setInterval(checkDayRollover, 20_000);
    document.addEventListener("visibilitychange", checkDayRollover);
  }
  return () => {
    dayListeners.delete(l);
    if (dayListeners.size === 0) {
      clearInterval(dayTimer);
      document.removeEventListener("visibilitychange", checkDayRollover);
    }
  };
}

export function useWorkspace(): Workspace {
  const state = useSyncExternalStore(ledgerStore.subscribe, ledgerStore.get, ledgerStore.getServer);
  const today = useSyncExternalStore(subscribeDay, currentDay, currentDay);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `today` re-runs the dated rules
  return useMemo(() => deriveWorkspace(state, new Date()), [state, today]);
}

// ── Ledger save health ────────────────────────────────────────────────────
export function useLedgerHealth(): StoreHealth {
  return useSyncExternalStore(ledgerStore.subscribe, ledgerStore.health, () => HEALTHY);
}
export const getLedgerHealth = () => ledgerStore.health();
export const retryLedgerSave = () => ledgerStore.retry();
/** The unreadable saved ledger text, for recovery download. Null when there is none. */
export const getUnreadableLedgerText = () => ledgerStore.heldText();
/** Explicit user decision to replace the unreadable saved ledger with the one on screen. */
export const overwriteUnreadableLedger = () => ledgerStore.release();

type ActionResult = { ok: true; event: LedgerEvent } | { ok: false; errors: string[] };

/** Appends one event after validating the whole ledger with it. */
export function appendEvent(draft: Omit<LedgerEvent, "id"> & { id?: string }): ActionResult {
  const s = ledgerStore.get();
  const lock = historyLock(s, new Date());
  if (lock) return { ok: false, errors: [lock] };
  const candidate = { ...draft, id: draft.id ?? newEventId(s.events) };
  const v = validateEvents([...s.events, candidate]);
  if (!v.ok) return { ok: false, errors: v.errors };
  const event = v.events.find((e) => e.id === candidate.id);
  if (!event) return { ok: false, errors: ["Event could not be stored."] };
  const day = reviewDayOf(s, new Date());
  if (toDay(new Date(event.at)) > day)
    return {
      ok: false,
      errors: [`An event cannot be dated after the review date ${day}.`],
    };
  ledgerStore.set({ ...s, events: v.events });
  return { ok: true, event };
}

export function recordDecision(row: CaseRow, input: DecisionInput, now: Date): ActionResult {
  const s = ledgerStore.get();
  const today = now.toISOString().slice(0, 10);
  if (!input.rationale.trim()) return { ok: false, errors: ["A rationale is required."] };
  if (input.decision === "temporary_exception") {
    if (!input.exceptionUntil)
      return { ok: false, errors: ["Pick an end date for the exception."] };
    if (input.exceptionUntil <= today)
      return { ok: false, errors: [`The exception must end after ${today}.`] };
  }
  const payload: Extract<LedgerEvent, { type: "decision.recorded" }>["payload"] = {
    grantId: row.c.grantId,
    decision: input.decision,
    rationale: input.rationale.trim(),
    basis: {
      riskLevel: row.a.level,
      signals: row.a.signals.map((x) => x.code),
      baseline: row.a.baseline,
      withMemory: row.m.recommendation,
      hardExpiry: row.a.hardExpiry,
      citedEventIds: [
        ...new Set([
          ...row.a.signals.flatMap((x) => x.eventIds),
          ...row.m.matches.map((x) => x.precedent.eventId),
        ]),
      ].filter(Boolean),
    },
  };
  if (input.decision === "temporary_exception" && input.exceptionUntil)
    payload.exceptionUntil = input.exceptionUntil;
  return appendEvent({
    type: "decision.recorded",
    at: eventTime(s, now),
    actor: s.reviewer,
    payload,
  });
}

export function reopenCase(grantId: string, reason: string, now: Date): ActionResult {
  const s = ledgerStore.get();
  if (!reason.trim()) return { ok: false, errors: ["Say why the case is being reopened."] };
  return appendEvent({
    type: "case.reopened",
    at: eventTime(s, now),
    actor: s.reviewer,
    payload: { grantId, reason: reason.trim() },
  });
}

/** New events are stamped at the review date, never earlier than the last event. */
export function eventTime(s: LedgerState, now: Date): string {
  const last = s.events.reduce((max, e) => Math.max(max, Date.parse(e.at)), 0);
  return new Date(Math.max(now.getTime(), last + 1000)).toISOString();
}

/** JSON import and reset act on the demo ledger only. The pilot is replaced only via `applyPilot`. */
export function replaceLedger(events: LedgerEvent[]) {
  demoStore.update((s) => ({ ...s, events }));
}
export function resetLedger() {
  demoStore.set(freshLedger());
}

/**
 * Replaces the demo ledger with a "Save demo" file: its events and its review date. Only after
 * the user confirmed (`replace: true`). The pilot, the workspace on screen, cloud sync state
 * and the passcode are not touched; cloud marks survive only for byte-identical documents.
 */
export function restoreDemo(
  save: DemoSave,
  opts: { replace?: boolean } = {},
): { ok: true } | { ok: false; errors: string[] } {
  if (!opts.replace)
    return {
      ok: false,
      errors: ["Restoring replaces the demo ledger in this browser. Confirm that first."],
    };
  const v = validateEvents(save.events);
  if (!v.ok) return v;
  if (v.events.length === 0) return { ok: false, errors: ["The file has no events."] };
  if (v.events.some((e) => e.id.startsWith("csv-")))
    return { ok: false, errors: ["Uploaded snapshot events cannot become the demo."] };
  demoStore.set({
    version: 1,
    events: v.events,
    reviewer: save.reviewer.trim().slice(0, 80) || "reviewer",
    asOf: save.asOf && /^\d{4}-\d{2}-\d{2}$/.test(save.asOf) ? save.asOf : null,
  });
  return { ok: true };
}
export function setReviewer(name: string) {
  ledgerStore.update((s) => ({ ...s, reviewer: name.trim().slice(0, 80) || "reviewer" }));
}
export function setAsOf(asOf: string | null) {
  ledgerStore.update((s) => ({ ...s, asOf }));
}
export const getLedger = () => ledgerStore.get();

// ── Cloud memory sync state (statuses only; no secrets) ───────────────────
export const syncStore = createStore<SyncState>(
  "ghost-access.sync.v1",
  (raw) => loadSyncState(raw),
  () => window.localStorage,
);

/** Writes only when something changed. */
export function updateSync(fn: (s: SyncState) => SyncState) {
  const cur = syncStore.get();
  const next = fn(cur);
  if (next !== cur) syncStore.set(next);
}

/**
 * Drops AI answers and sync statuses the current ledger and review date no longer support.
 * Runs after every ledger change (new event, import, reset, review date) and on day rollover.
 */
function reconcileSync() {
  // Cloud state belongs to the demo ledger alone; pilot changes never touch it.
  const s = demoStore.get();
  updateSync((cur) =>
    pruneSync(cur, {
      ledger: ledgerFingerprint(s.events),
      asOf: s.asOf ?? toDay(new Date()),
      docs: buildMemoryDocs(s.events, buildCases(s.events)),
    }),
  );
}
demoStore.subscribe(reconcileSync);

/** Cloud sync cannot be switched on while a pilot is on screen. */
export const setSyncEnabled = (enabled: boolean) => {
  if (getMode() === "pilot") return;
  updateSync((s) => withEnabled(s, enabled));
};

/** What the UI sees. While a pilot is on screen this is always "off, nothing synced". */
const LOCAL_ONLY: SyncState = freshSync();
export const getSyncView = (): SyncState => (getMode() === "pilot" ? LOCAL_ONLY : syncStore.get());
function subscribeSyncView(l: () => void) {
  const off = [syncStore.subscribe(l), ledgerStore.subscribe(l)];
  return () => off.forEach((f) => f());
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(subscribeSyncView, getSyncView, syncStore.getServer);
}
export function resetSync() {
  syncStore.set(freshSync());
}

/** Operator passcode: kept for this browser tab only, sent as a header, never stored on disk. */
const passcodeStore = createStore<string>(
  "ghost-access.passcode",
  (raw) => (typeof raw === "string" ? raw : ""),
  () => window.sessionStorage,
);
export function usePasscode(): string {
  return useSyncExternalStore(passcodeStore.subscribe, passcodeStore.get, passcodeStore.getServer);
}
export const setPasscode = (v: string) => passcodeStore.set(v);
export const getPasscode = () => passcodeStore.get();
