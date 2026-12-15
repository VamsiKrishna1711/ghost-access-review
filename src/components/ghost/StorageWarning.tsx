import { useState } from "react";

import { downloadText } from "@/lib/ghost/download";
import { buildExport } from "@/lib/ghost/ledger";
import {
  getLedger,
  getUnreadableLedgerText,
  overwriteUnreadableLedger,
  retryLedgerSave,
  useLedgerHealth,
} from "@/lib/ghost/store";

/**
 * Stays on screen for as long as the ledger on screen is not the ledger on disk.
 * Also rendered inside the case drawer: a modal hides the page header from screen readers.
 */
export function StorageWarning({ testId = "storage-warning" }: { testId?: string }) {
  const health = useLedgerHealth();
  const [confirming, setConfirming] = useState(false);
  if (!health.unsaved) return null;
  const day = new Date().toISOString().slice(0, 10);
  const exportNow = () =>
    downloadText(
      `ghost-access-ledger-${day}.json`,
      JSON.stringify(buildExport(getLedger().events, new Date()), null, 2),
    );
  const btn =
    "border-2 border-background px-2.5 py-1.5 text-xs font-extrabold uppercase tracking-tight hover:bg-background hover:text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-background";
  const invalid = health.reason === "invalid_saved";

  return (
    <div
      role="alert"
      data-testid={testId}
      className="border-t-[3px] border-foreground bg-foreground text-background"
    >
      <div className="mx-auto grid max-w-[1500px] gap-2 px-4 py-2.5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
        <p className="min-w-0 text-sm font-semibold">
          <strong className="font-black uppercase">
            {invalid ? "Saved ledger unreadable — not saving. " : "Not saved. "}
          </strong>
          {invalid
            ? "The ledger stored in this browser could not be read, so the demo ledger is shown instead. The stored copy has not been touched, and nothing you do now is being saved."
            : health.reason === "blocked"
              ? "This browser is blocking storage. The ledger exists only in this open tab and will be lost when it closes."
              : "The browser refused to store the ledger (storage full or blocked). Your latest changes exist only in this open tab."}{" "}
          Export a copy to keep your work.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={exportNow}>
            Export ledger JSON
          </button>
          {invalid ? (
            <>
              <button
                type="button"
                className={btn}
                onClick={() =>
                  downloadText(
                    `ghost-access-unreadable-ledger-${day}.txt`,
                    getUnreadableLedgerText() ?? "",
                    "text/plain",
                  )
                }
              >
                Download stored copy
              </button>
              {confirming ? (
                <>
                  <button
                    type="button"
                    className={btn}
                    onClick={() => {
                      overwriteUnreadableLedger();
                      setConfirming(false);
                    }}
                  >
                    Yes, replace stored copy
                  </button>
                  <button type="button" className={btn} onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" className={btn} onClick={() => setConfirming(true)}>
                  Replace stored copy…
                </button>
              )}
            </>
          ) : (
            <button type="button" className={btn} onClick={retryLedgerSave}>
              Try saving again
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
