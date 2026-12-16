import { setAsOf, useWorkspace } from "@/lib/ghost/store";
import { toDay } from "@/lib/ghost/types";

/**
 * Shown while the review date is earlier than events in the ledger. Those events are kept and
 * exported but not applied; the ledger is read-only and no cloud call is made until the date
 * is moved forward again. Also rendered in the case drawer, which hides the page header.
 */
export function HistoryNotice({ testId = "history-notice" }: { testId?: string }) {
  const ws = useWorkspace();
  if (ws.later.length === 0) return null;
  const latest = ws.later.reduce((m, e) => (e.at > m ? e.at : m), "").slice(0, 10);
  const today = toDay(new Date());
  const decisions = ws.later.filter((e) => e.type === "decision.recorded").length;
  const n = ws.later.length;
  return (
    <div
      role="status"
      data-testid={testId}
      className="border-t-[3px] border-foreground bg-foreground text-background"
    >
      <div className="mx-auto grid max-w-[1500px] gap-2 px-4 py-2.5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
        <p className="min-w-0 text-sm font-semibold">
          <strong className="font-black uppercase">Looking at the past · read-only. </strong>
          The review date {toDay(ws.now)} is earlier than {n} ledger event{n === 1 ? "" : "s"}
          {decisions > 0
            ? `, ${decisions} of them reviewer decision${decisions === 1 ? "" : "s"}`
            : ""}{" "}
          (latest {latest}). They are kept and exported, but not applied to anything on screen.
          Nothing can be recorded or sent to cloud memory until the review date is {latest} or
          later.
        </p>
        <button
          type="button"
          {...(testId === "history-notice" ? { id: "review-date-fix" } : {})}
          className="border-2 border-background px-2.5 py-1.5 text-xs font-extrabold uppercase tracking-tight hover:bg-background hover:text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-background"
          onClick={() => setAsOf(latest <= today ? null : latest)}
        >
          {latest <= today ? "Back to today" : `Use ${latest}`}
        </button>
      </div>
    </div>
  );
}
