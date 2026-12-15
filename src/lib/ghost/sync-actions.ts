import {
  PASSCODE_HEADER,
  type AdviceInput,
  type AdviceResult,
  type CheckInput,
  type CheckResult,
  type Failure,
  type RetainInput,
  type RetainResult,
} from "../memory-contract";
import { docHash, docSyncFor, reconcileBank, type DocSync } from "./freshness";
import { buildCases } from "./ledger";
import { buildMemoryDocs, type MemoryDoc } from "./memory-docs";
import { SIGNAL_LABELS } from "./risk";
import { deriveWorkspace, getLedger, getMode, getPasscode, syncStore, updateSync } from "./store";
import type { CaseRow } from "./store";

/**
 * Cloud calls and what happens to their answers. The server function is passed in, so the
 * rules here (what is sent, what is kept, what is thrown away) are testable without a server.
 */
type Call<I, R> = (opts: { data: I; headers: Record<string, string> }) => Promise<R>;
export type RetainFn = Call<RetainInput, RetainResult>;
export type CheckFn = Call<CheckInput, CheckResult>;
export type AdviceFn = Call<AdviceInput, AdviceResult>;

export const MAX_CHECKS = 40;

const stamp = () => new Date().toISOString();
const headers = () => ({ [PASSCODE_HEADER]: getPasscode() });
const fail = (e: unknown): Failure => ({
  ok: false,
  code: "upstream_error",
  message:
    e instanceof Error && /fetch|network/i.test(e.message)
      ? "The server could not be reached."
      : "The request failed.",
});
const OFF: Failure = { ok: false, code: "invalid_input", message: "Cloud sync is switched off." };
/** A pilot is local only: no cloud call is ever made while one is on screen. */
const PILOT: Failure = {
  ok: false,
  code: "invalid_input",
  message: "The pilot workspace is local only. Cloud memory is not available for it.",
};
const stale = (message: string): Failure => ({ ok: false, code: "stale", message });

export function currentDocs(): MemoryDoc[] {
  const { events } = getLedger();
  return buildMemoryDocs(events, buildCases(events));
}

export function caseFile(row: Pick<CaseRow, "c" | "a">): string {
  const { c, a } = row;
  return [
    `Grant ${c.grantId}: ${c.personName} (${c.personId}) holds ${c.privilege} on ${c.resource}.`,
    `Granted ${c.grantedAt.slice(0, 10)} by ${c.grantedBy} while in team ${c.originalTeam}; now in team ${c.currentTeam}.`,
    `Stated reason: ${c.reason}`,
    c.expiresAt ? `Expiry date: ${c.expiresAt}.` : "No expiry date.",
    c.project
      ? `Project: ${c.project}${c.projectEndedAt ? ` (ended ${c.projectEndedAt.slice(0, 10)})` : ""}.`
      : "",
    `Review date: ${a.asOf}. Risk: ${a.level} (score ${a.score}).`,
    "Signals:",
    ...a.signals.map((s) => `- ${s.code}: ${s.text}`),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 3900);
}

const patchDocs = (patch: Record<string, DocSync>, lastError: string | null) =>
  syncStore.update((s) => ({ ...s, docs: { ...s.docs, ...patch }, lastError }));

/** Every answer names its bank. A different bank drops what we believed about the old one. */
const adoptBank = (bankId: string) => updateSync((s) => reconcileBank(s, bankId));

/**
 * Sends documents that are new, changed since they were last sent, or failed.
 * Unchanged documents already accepted by the current bank are not sent again.
 */
export async function syncAllWith(retain: RetainFn): Promise<Failure | null> {
  if (getMode() === "pilot") return PILOT;
  const s = syncStore.get();
  if (!s.enabled) return OFF;
  const todo = currentDocs().filter((d) => {
    const st = docSyncFor(s, d);
    return !st || st.status === "error";
  });
  for (let i = 0; i < todo.length; i += 25) {
    if (getMode() === "pilot") return PILOT;
    const batch = todo.slice(i, i + 25);
    const hashes = new Map(batch.map((d) => [d.documentId, docHash(d)]));
    const res = await retain({ data: { docs: batch }, headers: headers() }).catch(fail);
    const patch: Record<string, DocSync> = {};
    if (res.ok) {
      adoptBank(res.bankId);
      for (const id of res.accepted) {
        const hash = hashes.get(id);
        if (!hash) continue;
        const d: DocSync = { status: "pending", hash, checks: 0, updatedAt: stamp() };
        if (res.operationId) d.operationId = res.operationId;
        patch[id] = d;
      }
      patchDocs(patch, null);
    } else {
      for (const [id, hash] of hashes)
        patch[id] = { status: "error", hash, error: res.message, checks: 0, updatedAt: stamp() };
      patchDocs(patch, res.message);
      return res;
    }
  }
  return null;
}

/** Asks Hindsight whether pending documents are indexed yet. */
export async function refreshPendingWith(check: CheckFn, force = false): Promise<Failure | null> {
  if (getMode() === "pilot") return PILOT;
  const s = syncStore.get();
  if (!s.enabled) return null;
  const pending = currentDocs().flatMap((d) => {
    const st = docSyncFor(s, d);
    return st && st.status === "pending" && (force || st.checks < MAX_CHECKS)
      ? [{ documentId: d.documentId, st }]
      : [];
  });
  for (let i = 0; i < pending.length; i += 40) {
    if (getMode() === "pilot") return PILOT;
    const chunk = pending.slice(i, i + 40);
    const sent = new Map(chunk.map((p) => [p.documentId, p.st.hash]));
    const res = await check({
      data: {
        docs: chunk.map(({ documentId, st }) =>
          st.operationId ? { documentId, operationId: st.operationId } : { documentId },
        ),
      },
      headers: headers(),
    }).catch(fail);
    if (!res.ok) {
      syncStore.update((x) => ({ ...x, lastError: res.message }));
      return res;
    }
    adoptBank(res.bankId);
    const patch: Record<string, DocSync> = {};
    for (const r of res.docs) {
      const prev = syncStore.get().docs[r.documentId];
      // Late answer about content that has since changed or a bank we left: ignore it.
      if (!prev || prev.hash !== sent.get(r.documentId)) continue;
      const next: DocSync = {
        status: r.state === "confirmed" ? "confirmed" : r.state === "failed" ? "error" : "pending",
        hash: prev.hash,
        checks: prev.checks + 1,
        updatedAt: stamp(),
        memoryUnits: r.memoryUnits,
      };
      if (prev.operationId) next.operationId = prev.operationId;
      if (r.error) next.error = r.error;
      patch[r.documentId] = next;
    }
    patchDocs(patch, null);
  }
  return null;
}

const adviceSeq = new Map<string, number>();

/**
 * Asks Hindsight for advice on one case. The answer is kept only if, when it arrives, sync is
 * still on, it is the latest request for the case, and the ledger and review date are exactly
 * what was sent. Anything else is discarded, never shown.
 */
export async function askAdviceWith(advise: AdviceFn, grantId: string): Promise<Failure | null> {
  if (getMode() === "pilot") return PILOT;
  if (!syncStore.get().enabled) return OFF;
  const before = deriveWorkspace(getLedger(), new Date());
  const row = before.rows.find((r) => r.c.grantId === grantId);
  if (!row) return { ok: false, code: "invalid_input", message: `Unknown case ${grantId}.` };
  const basis = { ledger: before.fingerprint, asOf: row.a.asOf };
  const seq = (adviceSeq.get(grantId) ?? 0) + 1;
  adviceSeq.set(grantId, seq);

  const reasons = row.a.signals.filter((s) => !s.mitigating).map((s) => SIGNAL_LABELS[s.code]);
  const res = await advise({
    data: {
      grantId,
      caseFile: caseFile(row),
      recallQuery:
        `Past reviewer decisions and evidence for ${row.c.privilege} access to ${row.c.resource}${reasons.length ? ` flagged for: ${reasons.join(", ")}` : ""}. Also anything about ${row.c.personName} or grant ${grantId}.`.slice(
          0,
          600,
        ),
      hardExpiry: row.a.hardExpiry,
      baseline: row.a.baseline,
    },
    headers: headers(),
  }).catch(fail);

  if (getMode() === "pilot")
    return stale("A pilot workspace was opened while Hindsight was answering. Answer discarded.");
  if (!syncStore.get().enabled)
    return stale("Cloud sync was switched off while Hindsight was answering. Answer discarded.");
  if (adviceSeq.get(grantId) !== seq)
    return stale("A newer request for this case replaced this one. Answer discarded.");
  if (!res.ok) {
    syncStore.update((x) => ({ ...x, lastError: res.message }));
    return res;
  }
  const after = deriveWorkspace(getLedger(), new Date());
  const now = after.rows.find((r) => r.c.grantId === grantId);
  if (!now || after.fingerprint !== basis.ledger || now.a.asOf !== basis.asOf)
    return stale(
      "The ledger or review date changed while Hindsight was answering. Answer discarded; ask again.",
    );
  const { ok: _ok, ...advice } = res;
  if (advice.grantId !== grantId) return stale("The answer was for a different case. Discarded.");
  if (now.a.hardExpiry && advice.recommendation !== "recommend_removal")
    return stale("The answer did not respect a passed hard expiry. Discarded.");
  adoptBank(advice.bankId);
  syncStore.update((x) => ({
    ...x,
    lastError: null,
    advice: { ...x.advice, [grantId]: { basis, advice } },
  }));
  return null;
}
