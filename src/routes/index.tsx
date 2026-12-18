import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { AddEventDialog } from "@/components/ghost/AddEventDialog";
import { RecLabel, RiskBadge, Tag } from "@/components/ghost/bits";
import { CaseDrawer } from "@/components/ghost/CaseDrawer";
import { GhostStage } from "@/components/ghost/GhostStage";
import { SIGNAL_LABELS } from "@/lib/ghost/risk";
import { useSyncState, useWorkspace, type CaseRow } from "@/lib/ghost/store";
import { RISK_LEVELS, type RiskLevel } from "@/lib/ghost/types";

type ReviewSearch = { q?: string; risk?: string; show?: string; case?: string };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.slice(0, 80) : undefined);

export const Route = createFileRoute("/")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): ReviewSearch => {
    const out: ReviewSearch = {};
    const q = str(s["q"]);
    const risk = str(s["risk"]);
    const show = str(s["show"]);
    const c = str(s["case"]);
    if (q) out.q = q;
    if (risk) out.risk = risk;
    if (show) out.show = show;
    if (c) out.case = c;
    return out;
  },
  head: () => ({
    meta: [
      { title: "Review queue — Ghost Access" },
      {
        name: "description",
        content:
          "Stale and forgotten privileges ranked by risk, each with the evidence and a clear reason.",
      },
      { property: "og:title", content: "Review queue — Ghost Access" },
      {
        property: "og:description",
        content:
          "Stale and forgotten privileges ranked by risk, each with the evidence and a clear reason.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Review,
});

const SHOW = [
  { id: "queue", label: "Needs review" },
  { id: "decided", label: "Decided" },
  { id: "all", label: "All grants" },
] as const;

function Review() {
  const ws = useWorkspace();
  const sync = useSyncState();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [adding, setAdding] = useState(false);

  const show = SHOW.some((s) => s.id === search.show)
    ? (search.show as (typeof SHOW)[number]["id"])
    : "queue";
  const risk = (RISK_LEVELS as readonly string[]).includes(search.risk ?? "")
    ? (search.risk as RiskLevel)
    : null;
  const q = (search.q ?? "").toLowerCase();

  const setSearch = (patch: Partial<Record<keyof ReviewSearch, string | null>>) =>
    void navigate({
      to: ".",
      replace: true,
      resetScroll: false,
      search: (prev) => {
        const next: ReviewSearch = { ...prev };
        for (const [k, v] of Object.entries(patch) as [keyof ReviewSearch, string | null][]) {
          if (v) next[k] = v;
          else delete next[k];
        }
        return next;
      },
    });
  const openCase = (id: string | null) => setSearch({ case: id });

  const visible = useMemo(
    () =>
      ws.rows.filter((r) => {
        if (show === "queue" && !r.a.needsReview) return false;
        if (show === "decided" && !(r.c.status === "decided" && !r.a.needsReview)) return false;
        if (risk && r.a.level !== risk) return false;
        if (!q) return true;
        return [
          r.c.grantId,
          r.c.personName,
          r.c.personId,
          r.c.resource,
          r.c.privilege,
          r.c.currentTeam,
          r.a.headline,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      }),
    [ws.rows, show, risk, q],
  );

  const active = ws.rows.find((r) => r.c.grantId === search.case) ?? null;
  const counts = useMemo(() => {
    const by = (l: RiskLevel) => ws.queue.filter((r) => r.a.level === l).length;
    return {
      critical: by("critical"),
      high: by("high"),
      medium: by("medium"),
      hard: ws.queue.filter((r) => r.a.hardExpiry).length,
    };
  }, [ws.queue]);
  const nodes = useMemo(
    () =>
      ws.queue
        .slice(0, 7)
        .map((r) => ({ grantId: r.c.grantId, label: r.c.resource, level: r.a.level })),
    [ws.queue],
  );
  const first = ws.queue[0];

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
      <section className="grid gap-6 lg:grid-cols-12 lg:gap-8">
        <div className="flex flex-col justify-between gap-8 lg:col-span-5">
          <div>
            <p className="label-mono flex flex-wrap gap-x-3 gap-y-1">
              <span>Access review</span>
              <span>Review date {ws.now.toISOString().slice(0, 10)}</span>
              <span data-testid="ledger-label">
                {ws.state.source
                  ? `Pilot · ${ws.state.source.fileName} · this browser only`
                  : "Synthetic demo ledger"}
              </span>
            </p>
            <h1 className="display mt-5 text-[clamp(4.5rem,17vw,8.5rem)] lg:text-[clamp(6rem,10.5vw,11.5rem)]">
              Ghost
              <br />
              access.
            </h1>
          </div>
          <div>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-4 border-t-[3px] border-foreground pt-4">
              <p className="display text-8xl sm:text-9xl" data-testid="finding-count">
                {ws.queue.length}
              </p>
              <div className="pb-1">
                <p className="text-xl font-black uppercase leading-none tracking-tight">
                  active finding{ws.queue.length === 1 ? "" : "s"}
                </p>
                <p className="label-mono mt-2">
                  {counts.critical} critical · {counts.high} high · {counts.medium} medium
                </p>
                <p className="label-mono mt-1">{counts.hard} past a hard expiry</p>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap gap-4">
              <button
                type="button"
                className="gbtn gbtn-primary"
                disabled={!first}
                onClick={() => first && openCase(first.c.grantId)}
              >
                {first ? "Start review →" : "Queue clear"}
              </button>
              <button type="button" className="gbtn" onClick={() => setAdding(true)}>
                + Add event
              </button>
              <Link to="/pilot" className="gbtn">
                Review a CSV
              </Link>
              {ws.state.source ? null : (
                <Link to="/memory" hash="prove" className="gbtn">
                  Prove the memory
                </Link>
              )}
            </div>
            <p className="label-mono mt-5 text-muted-foreground">
              {ws.state.source
                ? "Pilot · local only · fixed rules · no cloud, no AI"
                : sync.enabled
                  ? "Hindsight sync on · rules still decide risk"
                  : "Deterministic mode · fixed rules · no AI called"}
            </p>
          </div>
        </div>
        <div className="lg:col-span-7">
          <GhostStage nodes={nodes} onSelect={openCase} suspended={active !== null || adding} />
        </div>
      </section>

      <section className="mt-14" aria-labelledby="queue-title">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b-[3px] border-foreground pb-3">
          <h2 id="queue-title" className="display text-5xl sm:text-6xl">
            Review queue
          </h2>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="label-mono">
              {visible.length} shown · {ws.rows.length} grants in ledger
            </p>
            <Link to="/pilot" className="gbtn gbtn-sm">
              Review a CSV
            </Link>
            <Link to="/report" className="gbtn gbtn-sm">
              Report
            </Link>
          </div>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center">
          <label className="block">
            <span className="sr-only">Search the queue</span>
            <input
              type="search"
              className="gfield"
              placeholder="Search person, grant id, resource, reason…"
              value={search.q ?? ""}
              onChange={(e) => setSearch({ q: e.target.value || null })}
            />
          </label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
            {SHOW.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={show === s.id}
                className={`gbtn gbtn-sm ${show === s.id ? "gbtn-primary" : ""}`}
                onClick={() => setSearch({ show: s.id === "queue" ? null : s.id })}
              >
                {s.label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="sr-only">Risk level</span>
            <select
              className="gfield lg:w-44"
              value={risk ?? ""}
              onChange={(e) => setSearch({ risk: e.target.value || null })}
              aria-label="Risk level"
            >
              <option value="">All risk levels</option>
              {RISK_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </div>

        {visible.length === 0 ? (
          <div className="brut mt-6 p-6">
            <p className="text-2xl font-black uppercase tracking-tight">
              {ws.queue.length === 0 && show === "queue" && !q && !risk
                ? "Nothing waiting for review."
                : "No grants match these filters."}
            </p>
            <p className="mt-2 text-sm">
              {ws.queue.length === 0 && show === "queue" && !q && !risk
                ? "Every flagged grant has a standing decision. New evidence or a lapsed exception will bring a case back."
                : "Clear the search or pick another view."}
            </p>
            <button
              type="button"
              className="gbtn gbtn-sm mt-4"
              onClick={() => setSearch({ q: null, risk: null, show: "all" })}
            >
              Show all grants
            </button>
          </div>
        ) : (
          <table className="mt-6 block w-full border-collapse text-left md:table md:border-[3px] md:border-foreground md:shadow-brut">
            <thead className="hidden bg-foreground text-background md:table-header-group">
              <tr>
                {["Risk", "Person · grant", "Resource", "Why", "Recommendation", ""].map((h) => (
                  <th key={h} scope="col" className="label-mono px-3 py-2.5 font-semibold">
                    {h || <span className="sr-only">Open</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="block space-y-4 md:table-row-group md:space-y-0">
              {visible.map((r) => (
                <QueueRow key={r.c.grantId} r={r} onOpen={() => openCase(r.c.grantId)} />
              ))}
            </tbody>
          </table>
        )}
      </section>

      <CaseDrawer row={active} now={ws.now} onClose={() => openCase(null)} />
      <AddEventDialog open={adding} onOpenChange={setAdding} ws={ws} />
    </div>
  );
}

function QueueRow({ r, onOpen }: { r: CaseRow; onOpen: () => void }) {
  const { c, a, m } = r;
  const decided = c.status === "decided" && !a.needsReview;
  const cell = "block px-3 py-1.5 md:table-cell md:py-3 md:align-top";
  return (
    <tr
      className="block cursor-pointer border-[3px] border-foreground bg-background py-2 shadow-brut-sm hover:bg-paper-2 md:table-row md:border-0 md:border-t-[3px] md:py-0 md:shadow-none"
      onClick={onOpen}
      data-testid={`row-${c.grantId}`}
    >
      <td className={cell}>
        <div className="flex items-center gap-2 md:block">
          <RiskBadge level={a.level} />
          <p className="label-mono md:mt-1.5">Score {a.score}</p>
        </div>
      </td>
      <td className={cell}>
        <p className="text-lg font-black uppercase leading-none tracking-tight">{c.personName}</p>
        <p className="label-mono mt-1 text-muted-foreground">
          {c.grantId} · {c.personId} · {c.currentTeam}
        </p>
      </td>
      <td className={cell}>
        <p className="break-all font-mono text-sm font-semibold">{c.resource}</p>
        <p className="label-mono mt-1">
          {c.privilege}
          {c.expiresAt ? ` · exp ${c.expiresAt}` : " · no expiry"}
        </p>
      </td>
      <td className={`${cell} md:max-w-md`}>
        <p className="text-sm">{a.headline}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {a.signals.map((s) => (
            <Tag
              key={s.code}
              solid={Boolean(s.hard)}
              className={s.mitigating ? "border-dashed" : ""}
            >
              {SIGNAL_LABELS[s.code]}
            </Tag>
          ))}
        </div>
      </td>
      <td className={cell}>
        {decided && c.lastDecision ? (
          <>
            <p className="label-mono text-muted-foreground">Decided</p>
            <p className="text-sm">
              <RecLabel rec={c.lastDecision.payload.decision} />
            </p>
          </>
        ) : (
          <>
            <p className="text-sm">
              <RecLabel rec={m.recommendation} />
            </p>
            {m.altered ? (
              <p className="label-mono mt-1">
                Memory changed it from “{a.baseline.replace("_", " ")}”
              </p>
            ) : m.blockedByHardExpiry ? (
              <p className="label-mono mt-1">Hard expiry · memory not applied</p>
            ) : m.matches.length ? (
              <p className="label-mono mt-1">
                Matches {m.matches.length} past decision{m.matches.length === 1 ? "" : "s"}
              </p>
            ) : (
              <p className="label-mono mt-1 text-muted-foreground">Rules only</p>
            )}
          </>
        )}
      </td>
      <td className={`${cell} md:text-right`}>
        <button
          type="button"
          className="gbtn gbtn-sm"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          aria-label={`Open case ${c.grantId}, ${c.personName}`}
        >
          Open
        </button>
      </td>
    </tr>
  );
}
