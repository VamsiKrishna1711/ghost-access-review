import { useMemo, useSyncExternalStore } from "react";

import type { RemoteAdvice } from "../memory-contract";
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
import { LEVEL_ORDER, assess, type Assessment } from "./risk";
import { buildSeed } from "./seed";
import type { LedgerEvent } from "./types";

/** Tiny persistent store. Browser storage is only touched from the browser. */
function createStore<T>(key: string, load: (raw: unknown) => T, storage: () => Storage) {
  let state: T | undefined;
  const listeners = new Set<() => void>();
  const read = (): T => {
    if (state !== undefined) return state;
    let raw: unknown = null;
    try {
      const text = storage().getItem(key);
      raw = text ? JSON.parse(text) : null;
    } catch {
      raw = null;
    }
    state = load(raw);
    return state;
  };
  const set = (next: T) => {
    state = next;
    try {
      storage().setItem(key, JSON.stringify(next));
    } catch {
      /* storage full or blocked: keep working in memory */
    }
    listeners.forEach((l) => l());
  };
  let server: T | undefined;
  return {
    get: read,
    /** Snapshot for server render and hydration: never touches browser storage. */
    getServer: (): T => (server ??= load(null)),
    set,
    update: (fn: (s: T) => T) => set(fn(read())),
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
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
  (raw) => {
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
    return freshLedger();
  },
  () => window.localStorage,
);

export type CaseRow = { c: AccessCase; a: Assessment; m: MemoryRecommendation };
export type Workspace = {
  state: LedgerState;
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
  return { state, now, cases, rows, queue: rows.filter((r) => r.a.needsReview), precedents };
}

export function useWorkspace(): Workspace {
  const state = useSyncExternalStore(ledgerStore.subscribe, ledgerStore.get, ledgerStore.getServer);
  return useMemo(() => deriveWorkspace(state, new Date()), [state]);
}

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
export type DocSync = {
  status: "pending" | "confirmed" | "error";
  operationId?: string;
  error?: string;
  memoryUnits?: number;
  checks: number;
  updatedAt: string;
};
export type SyncState = {
  version: 1;
  /** Explicit opt-in. Nothing leaves the browser while this is false. */
  enabled: boolean;
  docs: Record<string, DocSync>;
  advice: Record<string, RemoteAdvice>;
  lastError: string | null;
};
const freshSync = (): SyncState => ({
  version: 1,
  enabled: false,
  docs: {},
  advice: {},
  lastError: null,
});

export const syncStore = createStore<SyncState>(
  "ghost-access.sync.v1",
  (raw) => {
    if (raw && typeof raw === "object" && (raw as SyncState).version === 1) {
      const r = raw as SyncState;
      return {
        version: 1,
        enabled: r.enabled === true,
        docs: r.docs && typeof r.docs === "object" ? r.docs : {},
        advice: r.advice && typeof r.advice === "object" ? r.advice : {},
        lastError: typeof r.lastError === "string" ? r.lastError : null,
      };
    }
    return freshSync();
  },
  () => window.localStorage,
);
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
