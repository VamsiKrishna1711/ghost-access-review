import { useMemo, useSyncExternalStore } from "react";

import {
  buildCases,
  newEventId,
  validateEvents,
  type AccessCase,
  type DecisionInput,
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
  };
}

// ── Ledger ────────────────────────────────────────────────────────────────
export type LedgerState = {
  version: 1;
  events: LedgerEvent[];
  reviewer: string;
  /** Optional review date override (YYYY-MM-DD) for demos; null means today. */
  asOf: string | null;
};

const freshLedger = (): LedgerState => ({
  version: 1,
  events: buildSeed(new Date()),
  reviewer: "reviewer",
  asOf: null,
});

const ledgerStore = createStore<LedgerState>(
  "ghost-access.ledger.v1",
  (raw, reject) => {
    if (raw && typeof raw === "object") {
      const r = raw as Partial<LedgerState>;
      if (r.version === 1 && Array.isArray(r.events)) {
        const v = validateEvents(r.events);
        if (v.ok && v.events.length) {
          return {
            version: 1,
            events: v.events,
            reviewer: typeof r.reviewer === "string" && r.reviewer.trim() ? r.reviewer : "reviewer",
            asOf: typeof r.asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.asOf) ? r.asOf : null,
          };
        }
      }
    }
    // Saved data exists but is not a valid ledger: show the demo, leave the saved copy alone.
    if (raw !== null) reject();
    return freshLedger();
  },
  () => window.localStorage,
  { protect: true },
);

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
};

export function deriveWorkspace(state: LedgerState, realNow: Date): Workspace {
  const now = state.asOf ? new Date(`${state.asOf}T12:00:00.000Z`) : realNow;
  const cases = buildCases(state.events);
  const precedents = extractPrecedents(state.events, cases);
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
  };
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
  const candidate = { ...draft, id: draft.id ?? newEventId(s.events) };
  const v = validateEvents([...s.events, candidate]);
  if (!v.ok) return { ok: false, errors: v.errors };
  const event = v.events.find((e) => e.id === candidate.id);
  if (!event) return { ok: false, errors: ["Event could not be stored."] };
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

export function replaceLedger(events: LedgerEvent[]) {
  ledgerStore.update((s) => ({ ...s, events }));
}
export function resetLedger() {
  ledgerStore.set(freshLedger());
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
  const s = ledgerStore.get();
  updateSync((cur) =>
    pruneSync(cur, {
      ledger: ledgerFingerprint(s.events),
      asOf: s.asOf ?? toDay(new Date()),
      docs: buildMemoryDocs(s.events, buildCases(s.events)),
    }),
  );
}
ledgerStore.subscribe(reconcileSync);

export const setSyncEnabled = (enabled: boolean) => updateSync((s) => withEnabled(s, enabled));

export function useSyncState(): SyncState {
  return useSyncExternalStore(syncStore.subscribe, syncStore.get, syncStore.getServer);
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
