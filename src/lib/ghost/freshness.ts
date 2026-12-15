import type { RemoteAdvice } from "../memory-contract";
import type { MemoryDoc } from "./memory-docs";
import type { LedgerEvent } from "./types";

/**
 * Freshness rules for everything cached from the cloud. Pure: no storage, no React.
 * A cached answer or sync mark is only ever shown while the facts it was made from still hold.
 */

/** Small, fast, deterministic text hash (cyrb53). Used for change detection, not security. */
export function hashText(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Changes whenever any event is added, replaced or removed. */
export const ledgerFingerprint = (events: readonly LedgerEvent[]): string =>
  hashText(JSON.stringify(events));

/** Changes whenever anything that would be sent to Hindsight for this document changes. */
export const docHash = (d: MemoryDoc): string =>
  hashText(
    JSON.stringify([d.documentId, d.kind, d.content, d.context, d.timestamp, d.tags, d.metadata]),
  );

export type DocSync = {
  status: "pending" | "confirmed" | "error";
  /** Hash of the document content this status is about. */
  hash: string;
  operationId?: string;
  error?: string;
  memoryUnits?: number;
  checks: number;
  updatedAt: string;
};

/** The facts an AI answer was produced from. */
export type AdviceBasis = { ledger: string; asOf: string };
export type StoredAdvice = { basis: AdviceBasis; advice: RemoteAdvice };

export type SyncState = {
  version: 1;
  /** Explicit opt-in. Nothing leaves the browser while this is false. */
  enabled: boolean;
  /** The Hindsight bank every status in `docs` and answer in `advice` belongs to. */
  bankId: string | null;
  docs: Record<string, DocSync>;
  advice: Record<string, StoredAdvice>;
  lastError: string | null;
};

export const freshSync = (): SyncState => ({
  version: 1,
  enabled: false,
  bankId: null,
  docs: {},
  advice: {},
  lastError: null,
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Reads saved sync state. Entries that cannot be tied to a bank, content or basis are dropped. */
export function loadSyncState(raw: unknown): SyncState {
  if (!isObj(raw) || raw["version"] !== 1) return freshSync();
  const bankId = typeof raw["bankId"] === "string" && raw["bankId"] ? raw["bankId"] : null;
  const docs: Record<string, DocSync> = {};
  const advice: Record<string, StoredAdvice> = {};
  if (bankId !== null) {
    if (isObj(raw["docs"])) {
      for (const [id, v] of Object.entries(raw["docs"])) {
        if (
          isObj(v) &&
          typeof v["hash"] === "string" &&
          typeof v["checks"] === "number" &&
          typeof v["updatedAt"] === "string" &&
          (v["status"] === "pending" || v["status"] === "confirmed" || v["status"] === "error")
        )
          docs[id] = v as DocSync;
      }
    }
    if (isObj(raw["advice"])) {
      for (const [id, v] of Object.entries(raw["advice"])) {
        if (!isObj(v) || !isObj(v["basis"]) || !isObj(v["advice"])) continue;
        const { basis, advice: a } = v;
        if (
          typeof basis["ledger"] === "string" &&
          typeof basis["asOf"] === "string" &&
          a["grantId"] === id &&
          a["bankId"] === bankId &&
          typeof a["text"] === "string" &&
          Array.isArray(a["citations"]) &&
          Array.isArray(a["recalled"])
        )
          advice[id] = v as StoredAdvice;
      }
    }
  }
  return {
    version: 1,
    enabled: raw["enabled"] === true,
    bankId,
    docs,
    advice,
    lastError: typeof raw["lastError"] === "string" ? raw["lastError"] : null,
  };
}

/** Sync status of a document, or null when the saved status is about different content. */
export function docSyncFor(sync: SyncState, doc: MemoryDoc): DocSync | null {
  const s = sync.docs[doc.documentId];
  return s && s.hash === docHash(doc) ? s : null;
}

/** A different bank knows nothing we recorded: every confirmation and answer is dropped. */
export function reconcileBank(sync: SyncState, bankId: string): SyncState {
  if (sync.bankId === bankId) return sync;
  return { ...sync, bankId, docs: {}, advice: {} };
}

/** Opting out discards AI answers. Confirmations stay: they are still true for that bank. */
export function withEnabled(sync: SyncState, enabled: boolean): SyncState {
  if (sync.enabled === enabled) return sync;
  return enabled ? { ...sync, enabled } : { ...sync, enabled, advice: {} };
}

/**
 * Drops what the current ledger and review date no longer support. Statuses of unchanged
 * documents are kept, so they are not sent again. Returns the same object when nothing changed.
 */
export function pruneSync(
  sync: SyncState,
  now: { ledger: string; asOf: string; docs: readonly MemoryDoc[] },
): SyncState {
  const live = new Map(now.docs.map((d) => [d.documentId, d]));
  const docs = Object.entries(sync.docs).filter(([id, s]) => {
    const d = live.get(id);
    return d !== undefined && docHash(d) === s.hash;
  });
  const advice = Object.entries(sync.advice).filter(
    ([, a]) => a.basis.ledger === now.ledger && a.basis.asOf === now.asOf,
  );
  if (
    docs.length === Object.keys(sync.docs).length &&
    advice.length === Object.keys(sync.advice).length
  )
    return sync;
  return { ...sync, docs: Object.fromEntries(docs), advice: Object.fromEntries(advice) };
}

/**
 * The only way the UI reads AI advice. Returns it only if sync is on and it was produced for
 * this exact ledger, review date and bank. A cached answer that does not say "remove" is never
 * returned for a case past a hard expiry.
 */
export function freshAdvice(
  sync: SyncState,
  row: { c: { grantId: string }; a: { asOf: string; hardExpiry: boolean } },
  ledger: string,
): RemoteAdvice | null {
  if (!sync.enabled || sync.bankId === null) return null;
  const s = sync.advice[row.c.grantId];
  if (!s) return null;
  if (s.basis.ledger !== ledger || s.basis.asOf !== row.a.asOf) return null;
  if (s.advice.bankId !== sync.bankId) return null;
  if (row.a.hardExpiry && s.advice.recommendation !== "recommend_removal") return null;
  return s.advice;
}
