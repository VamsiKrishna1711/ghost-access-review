import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useState } from "react";

import { buildMemoryDocs, type MemoryDoc } from "@/lib/ghost/memory-docs";
import { SIGNAL_LABELS } from "@/lib/ghost/risk";
import { getLedger, getPasscode, syncStore, type CaseRow, type DocSync } from "@/lib/ghost/store";
import { buildCases } from "@/lib/ghost/ledger";
import { PASSCODE_HEADER, type Failure } from "@/lib/memory-contract";
import {
  checkMemoryDocs,
  getMemoryStatus,
  getRemoteAdvice,
  retainMemoryDocs,
} from "@/lib/memory.functions";

export type DocView = MemoryDoc & { sync: DocSync | null };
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

export function currentDocs(): MemoryDoc[] {
  const { events } = getLedger();
  return buildMemoryDocs(events, buildCases(events));
}

export function caseFile(row: CaseRow): string {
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

export function useMemoryStatus() {
  const fn = useServerFn(getMemoryStatus);
  return useQuery({
    queryKey: ["memory-status"],
    queryFn: () => fn(),
    staleTime: 30_000,
    retry: 1,
  });
}

/** All cloud calls live here. Each one requires the opt-in switch and the operator passcode. */
export function useMemorySync() {
  const retain = useServerFn(retainMemoryDocs);
  const check = useServerFn(checkMemoryDocs);
  const advise = useServerFn(getRemoteAdvice);
  const [busy, setBusy] = useState<null | "sync" | "check" | "advice">(null);

  const patchDocs = (patch: Record<string, DocSync>, lastError: string | null) =>
    syncStore.update((s) => ({ ...s, docs: { ...s.docs, ...patch }, lastError }));

  /** Sends every document that is still local or failed. Returns a failure, or null. */
  const syncAll = useCallback(async (): Promise<Failure | null> => {
    const s = syncStore.get();
    if (!s.enabled)
      return { ok: false, code: "invalid_input", message: "Cloud sync is switched off." };
    const todo = currentDocs().filter((d) => {
      const st = s.docs[d.documentId];
      return !st || st.status === "error";
    });
    if (todo.length === 0) return null;
    setBusy("sync");
    try {
      for (let i = 0; i < todo.length; i += 25) {
        const batch = todo.slice(i, i + 25);
        const res = await retain({ data: { docs: batch }, headers: headers() }).catch(fail);
        const patch: Record<string, DocSync> = {};
        if (res.ok) {
          for (const id of res.accepted) {
            const d: DocSync = { status: "pending", checks: 0, updatedAt: stamp() };
            if (res.operationId) d.operationId = res.operationId;
            patch[id] = d;
          }
          patchDocs(patch, null);
        } else {
          for (const d of batch)
            patch[d.documentId] = {
              status: "error",
              error: res.message,
              checks: 0,
              updatedAt: stamp(),
            };
          patchDocs(patch, res.message);
          return res;
        }
      }
      return null;
    } finally {
      setBusy(null);
    }
  }, [retain]);

  /** Asks Hindsight whether pending documents are indexed yet. */
  const refreshPending = useCallback(
    async (force = false): Promise<Failure | null> => {
      const s = syncStore.get();
      if (!s.enabled) return null;
      const pending = Object.entries(s.docs).filter(
        ([, d]) => d.status === "pending" && (force || d.checks < MAX_CHECKS),
      );
      if (pending.length === 0) return null;
      setBusy("check");
      try {
        for (let i = 0; i < pending.length; i += 40) {
          const chunk = pending.slice(i, i + 40);
          const res = await check({
            data: {
              docs: chunk.map(([documentId, d]) =>
                d.operationId ? { documentId, operationId: d.operationId } : { documentId },
              ),
            },
            headers: headers(),
          }).catch(fail);
          if (!res.ok) {
            syncStore.update((x) => ({ ...x, lastError: res.message }));
            return res;
          }
          const patch: Record<string, DocSync> = {};
          for (const r of res.docs) {
            const prev = syncStore.get().docs[r.documentId];
            if (!prev) continue;
            const next: DocSync = {
              status:
                r.state === "confirmed" ? "confirmed" : r.state === "failed" ? "error" : "pending",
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
      } finally {
        setBusy(null);
      }
    },
    [check],
  );

  const askAdvice = useCallback(
    async (row: CaseRow): Promise<Failure | null> => {
      if (!syncStore.get().enabled)
        return { ok: false, code: "invalid_input", message: "Cloud sync is switched off." };
      setBusy("advice");
      try {
        const reasons = row.a.signals
          .filter((s) => !s.mitigating)
          .map((s) => SIGNAL_LABELS[s.code]);
        const res = await advise({
          data: {
            grantId: row.c.grantId,
            caseFile: caseFile(row),
            recallQuery:
              `Past reviewer decisions and evidence for ${row.c.privilege} access to ${row.c.resource}${reasons.length ? ` flagged for: ${reasons.join(", ")}` : ""}. Also anything about ${row.c.personName} or grant ${row.c.grantId}.`.slice(
                0,
                600,
              ),
            hardExpiry: row.a.hardExpiry,
            baseline: row.a.baseline,
          },
          headers: headers(),
        }).catch(fail);
        if (!res.ok) {
          syncStore.update((x) => ({ ...x, lastError: res.message }));
          return res;
        }
        const { ok: _ok, ...advice } = res;
        syncStore.update((x) => ({
          ...x,
          lastError: null,
          advice: { ...x.advice, [row.c.grantId]: advice },
        }));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [advise],
  );

  return { busy, syncAll, refreshPending, askAdvice };
}
