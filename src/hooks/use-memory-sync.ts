import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useMemo, useState } from "react";

import { docSyncFor, reconcileBank, type DocSync } from "@/lib/ghost/freshness";
import { buildCases } from "@/lib/ghost/ledger";
import { buildMemoryDocs } from "@/lib/ghost/memory-docs";
import { updateSync, useSyncState, type Workspace } from "@/lib/ghost/store";
import {
  askAdviceWith,
  refreshPendingWith,
  syncAllWith,
  type AdviceFn,
  type CheckFn,
  type RetainFn,
} from "@/lib/ghost/sync-actions";
import type { Failure } from "@/lib/memory-contract";
import {
  checkMemoryDocs,
  getMemoryStatus,
  getRemoteAdvice,
  retainMemoryDocs,
} from "@/lib/memory.functions";

export { MAX_CHECKS, caseFile, currentDocs } from "@/lib/ghost/sync-actions";

export function useMemoryStatus(enabled = true) {
  const fn = useServerFn(getMemoryStatus);
  return useQuery({
    queryKey: ["memory-status"],
    queryFn: () => fn(),
    // Never served from cache: a secret added a moment ago must show on the next look.
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    retry: 1,
    enabled,
  });
}

/**
 * While cloud sync is on, keeps saved confirmations and answers tied to the bank the server
 * uses now. If the server was pointed at another bank, they are dropped.
 */
export function useBankGuard() {
  const { enabled } = useSyncState();
  const bank = useMemoryStatus(enabled).data?.bankId;
  useEffect(() => {
    if (enabled && bank) updateSync((s) => reconcileBank(s, bank));
  }, [enabled, bank]);
}

/** Sync status per document id, only for documents whose content is what was sent. */
export function useDocSync(ws: Workspace): Map<string, DocSync> {
  const sync = useSyncState();
  return useMemo(() => {
    const m = new Map<string, DocSync>();
    // Documents cover the whole ledger, including events dated after the review date.
    for (const d of buildMemoryDocs(ws.state.events, buildCases(ws.state.events))) {
      const s = docSyncFor(sync, d);
      if (s) m.set(d.documentId, s);
    }
    return m;
  }, [ws.state.events, sync]);
}

/** All cloud calls live here. Each one requires the opt-in switch and the operator passcode. */
export function useMemorySync() {
  const retain = useServerFn(retainMemoryDocs);
  const check = useServerFn(checkMemoryDocs);
  const advise = useServerFn(getRemoteAdvice);
  const [busy, setBusy] = useState<null | "sync" | "check" | "advice">(null);

  const during = useCallback(
    async (what: "sync" | "check" | "advice", fn: () => Promise<Failure | null>) => {
      setBusy(what);
      try {
        return await fn();
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const syncAll = useCallback(
    () => during("sync", () => syncAllWith(retain as RetainFn)),
    [during, retain],
  );
  const refreshPending = useCallback(
    (force = false) => during("check", () => refreshPendingWith(check as CheckFn, force)),
    [during, check],
  );
  const askAdvice = useCallback(
    (grantId: string) => during("advice", () => askAdviceWith(advise as AdviceFn, grantId)),
    [during, advise],
  );

  return { busy, syncAll, refreshPending, askAdvice };
}
