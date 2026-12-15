import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { SyncBadge, Tag, describeEvent, fmtStamp } from "@/components/ghost/bits";
import { downloadText } from "@/lib/ghost/download";
import { buildExport } from "@/lib/ghost/ledger";
import { documentIdFor } from "@/lib/ghost/memory-docs";
import { useDocSync } from "@/hooks/use-memory-sync";
import { useWorkspace } from "@/lib/ghost/store";
import { EVENT_LABELS, type EventType } from "@/lib/ghost/types";

const META =
  "The full append-only event ledger behind every Ghost Access case, with reviewer decisions.";

export const Route = createFileRoute("/history")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "History — Ghost Access" },
      { name: "description", content: META },
      { property: "og:title", content: "History — Ghost Access" },
      { property: "og:description", content: META },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: History,
});

function History() {
  const ws = useWorkspace();
  const docSync = useDocSync(ws);
  const [type, setType] = useState<EventType | "">("");
  const [q, setQ] = useState("");

  const events = useMemo(() => {
    const needle = q.toLowerCase();
    return [...ws.state.events]
      .reverse()
      .filter(
        (e) =>
          (!type || e.type === type) &&
          (!needle || `${e.id} ${e.actor} ${describeEvent(e)}`.toLowerCase().includes(needle)),
      );
  }, [ws.state.events, type, q]);
  const decisions = ws.state.events.filter((e) => e.type === "decision.recorded").length;

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
      <p className="label-mono">Audit · append-only ledger</p>
      <h1 className="display mt-4 text-[clamp(4rem,13vw,9rem)]">History.</h1>
      <div className="mt-8 grid gap-3 border-t-[3px] border-foreground pt-4 lg:grid-cols-[auto_minmax(0,1fr)_auto_auto] lg:items-center">
        <p className="label-mono">
          {ws.state.events.length} events · {decisions} decisions · {ws.cases.length} grants
        </p>
        <label className="block">
          <span className="sr-only">Search events</span>
          <input
            type="search"
            className="gfield"
            placeholder="Search id, actor, text…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select
          className="gfield lg:w-52"
          aria-label="Event type"
          value={type}
          onChange={(e) => setType(e.target.value as EventType | "")}
        >
          <option value="">All event types</option>
          {(Object.keys(EVENT_LABELS) as EventType[]).map((t) => (
            <option key={t} value={t}>
              {EVENT_LABELS[t]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="gbtn"
          onClick={() =>
            downloadText(
              `ghost-access-ledger-${ws.now.toISOString().slice(0, 10)}.json`,
              JSON.stringify(buildExport(ws.state.events, new Date()), null, 2),
            )
          }
        >
          Export JSON
        </button>
      </div>

      {events.length === 0 ? (
        <p className="brut mt-6 p-5 text-lg font-black uppercase">No events match.</p>
      ) : (
        <ol className="mt-6 border-[3px] border-foreground shadow-brut">
          {events.map((e) => (
            <li
              key={e.id}
              className="grid gap-x-4 gap-y-1 border-b-2 border-foreground p-3 last:border-b-0 md:grid-cols-[11rem_12rem_minmax(0,1fr)_auto]"
            >
              <p className="label-mono font-semibold">{fmtStamp(e.at)}</p>
              <div>
                <Tag solid={e.type === "decision.recorded"}>{EVENT_LABELS[e.type]}</Tag>
              </div>
              <div className="min-w-0">
                <p className="text-sm">{describeEvent(e)}</p>
                <p className="label-mono mt-1 text-muted-foreground">
                  [{e.id}] · by {e.actor}
                </p>
              </div>
              <div>
                <SyncBadge sync={docSync.get(documentIdFor(e))} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
