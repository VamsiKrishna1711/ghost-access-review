import { Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import { useEffect } from "react";

import { MAX_CHECKS, useBankGuard, useMemorySync } from "@/hooks/use-memory-sync";
import { getPasscode, useSyncState } from "@/lib/ghost/store";

import { GhostMark } from "./Logo";
import { StorageWarning } from "./StorageWarning";

const LINKS = [
  { to: "/", label: "Review" },
  { to: "/memory", label: "Memory" },
  { to: "/history", label: "History" },
] as const;

/** While cloud sync is on, keep asking Hindsight whether pending documents finished indexing. */
function usePendingPoller() {
  const sync = useSyncState();
  const { refreshPending } = useMemorySync();
  const waiting =
    sync.enabled &&
    Object.values(sync.docs).some((d) => d.status === "pending" && d.checks < MAX_CHECKS);
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => {
      if (getPasscode()) void refreshPending();
    }, 8000);
    return () => window.clearInterval(id);
  }, [waiting, refreshPending]);
  return sync.enabled;
}

export function AppHeader() {
  const cloud = usePendingPoller();
  useBankGuard();
  return (
    <header className="sticky top-0 z-40 border-b-[3px] border-foreground bg-background">
      <div className="mx-auto grid max-w-[1500px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 sm:px-6 md:grid-cols-[auto_minmax(0,1fr)_auto]">
        <Link
          to="/"
          className="flex min-w-0 items-center gap-2.5 py-2.5"
          aria-label="Ghost Access home"
        >
          <GhostMark className="size-8 shrink-0 text-foreground" />
          <span className="truncate text-xl font-black uppercase tracking-tighter">
            Ghost Access
          </span>
        </Link>
        <nav
          aria-label="Main"
          className="order-3 col-span-2 -mx-4 flex border-t-[3px] border-foreground md:order-none md:col-span-1 md:mx-0 md:justify-center md:border-t-0"
        >
          {LINKS.map((l) => (
            <Link
              key={l.to}
              to={l.to}
              activeOptions={{ exact: true, includeSearch: false }}
              className="flex-1 border-r-[3px] border-foreground px-4 py-2.5 text-center text-sm font-extrabold uppercase tracking-tight last:border-r-0 hover:bg-accent md:flex-none md:border-l-[3px] md:border-r-0 md:px-6 md:py-4 md:last:border-r-[3px]"
              activeProps={{ className: "!bg-foreground !text-background", "aria-current": "page" }}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          <span className="label-mono hidden border-2 border-foreground px-1.5 py-1 lg:inline-block">
            {cloud ? "Hindsight sync on" : "Local · deterministic"}
          </span>
          <Link
            to="/settings"
            aria-label="Settings"
            className="grid size-10 place-items-center border-[3px] border-foreground shadow-brut-sm hover:bg-accent"
            activeProps={{ className: "!bg-foreground !text-background" }}
          >
            <Settings className="size-5" strokeWidth={2.5} />
          </Link>
        </div>
      </div>
      <StorageWarning />
    </header>
  );
}
