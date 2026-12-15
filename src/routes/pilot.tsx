import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { RiskBadge, SectionTitle, Tag } from "@/components/ghost/bits";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  CSV_LIMITS,
  SNAPSHOT_COLUMNS,
  buildTemplateCsv,
  readSnapshot,
  snapshotToEvents,
  type RowError,
} from "@/lib/ghost/csv";
import { downloadText } from "@/lib/ghost/download";
import { buildExport } from "@/lib/ghost/ledger";
import {
  applyPilot,
  deletePilot,
  deriveWorkspace,
  showWorkspace,
  useMode,
  usePilotLedger,
  type PilotSource,
  type Workspace,
} from "@/lib/ghost/store";
import { RISK_LEVELS, type LedgerEvent } from "@/lib/ghost/types";

const META = "Upload a local access snapshot as CSV and review it with the Ghost Access rules.";

export const Route = createFileRoute("/pilot")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Review a CSV — Ghost Access" },
      { name: "description", content: META },
      { property: "og:title", content: "Review a CSV — Ghost Access" },
      { property: "og:description", content: META },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PilotPage,
});

type Preview =
  | { kind: "errors"; fileName: string; errors: RowError[]; total: number }
  | {
      kind: "ok";
      fileName: string;
      events: LedgerEvent[];
      source: PilotSource;
      ws: Workspace;
      ignored: string[];
      priced: number;
    };

function PilotPage() {
  const mode = useMode();
  const pilot = usePilotLedger();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [replaceOk, setReplaceOk] = useState(false);
  const [applyErrors, setApplyErrors] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const hasPilot = pilot.events.length > 0;
  const pilotDecisions = useMemo(
    () => pilot.events.filter((e) => e.type === "decision.recorded").length,
    [pilot.events],
  );

  const onFile = async (f: File | undefined) => {
    if (file.current) file.current.value = "";
    if (!f) return;
    setApplyErrors([]);
    setReplaceOk(false);
    if (f.size > CSV_LIMITS.maxChars)
      return setPreview({
        kind: "errors",
        fileName: f.name,
        total: 1,
        errors: [
          {
            row: 0,
            column: null,
            message: `File is larger than ${CSV_LIMITS.maxChars / 1000} kB.`,
          },
        ],
      });
    const res = readSnapshot(await f.text(), today);
    if (!res.ok)
      return setPreview({
        kind: "errors",
        fileName: f.name,
        errors: res.errors,
        total: res.totalErrors,
      });
    const events = snapshotToEvents(res.rows);
    const source: PilotSource = {
      kind: "csv",
      fileName: f.name.slice(0, 120),
      importedAt: new Date().toISOString(),
      grants: res.rows.length,
    };
    // Same engine as the review queue, run on the file alone. Nothing is stored yet.
    const ws = deriveWorkspace(
      { version: 1, events, reviewer: "reviewer", asOf: null, source },
      new Date(),
    );
    setPreview({
      kind: "ok",
      fileName: f.name,
      events,
      source,
      ws,
      ignored: res.ignoredColumns,
      priced: res.rows.filter((r) => r.monthlySeatCostInr !== undefined).length,
    });
  };

  const apply = () => {
    if (preview?.kind !== "ok") return;
    const res = applyPilot(preview.events, preview.source, { replace: hasPilot && replaceOk });
    if (!res.ok) return setApplyErrors(res.errors);
    setPreview(null);
    toast.success("Pilot workspace ready", {
      description: `${preview.source.grants} grants loaded. The demo ledger was not changed.`,
    });
    void navigate({ to: "/" });
  };

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
      <p className="label-mono">Pilot · your own access snapshot · stays in this browser</p>
      <h1 className="display mt-4 text-[clamp(3.5rem,12vw,9rem)]">Review a CSV.</h1>
      <p className="mt-6 max-w-2xl text-lg font-semibold leading-snug">
        Upload a list of who holds which access. Ghost Access applies the same dated rules as the
        demo, you record the decisions, and the report is yours to print. Nothing is uploaded to a
        server and no access is changed anywhere.
      </p>

      <div className="mt-8 border-[3px] border-foreground p-4" data-testid="pilot-status">
        <div className="flex flex-wrap items-center gap-2">
          <Tag solid>{mode === "pilot" ? "Pilot on screen" : "Demo on screen"}</Tag>
          <Tag className="border-dashed">Local storage · this browser only</Tag>
          <Tag className="border-dashed">No cloud · no AI</Tag>
        </div>
        {hasPilot && pilot.source ? (
          <>
            <p className="mt-3 text-sm font-semibold">
              Pilot from <span className="font-mono">{pilot.source.fileName}</span>, loaded{" "}
              {pilot.source.importedAt.slice(0, 10)}: {pilot.source.grants} grants, {pilotDecisions}{" "}
              decision{pilotDecisions === 1 ? "" : "s"} recorded.
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              {mode === "pilot" ? (
                <>
                  <Link to="/" className="gbtn gbtn-sm gbtn-primary">
                    Open pilot review
                  </Link>
                  <button
                    type="button"
                    className="gbtn gbtn-sm"
                    onClick={() => showWorkspace("demo")}
                  >
                    Back to demo
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="gbtn gbtn-sm gbtn-primary"
                  onClick={() => showWorkspace("pilot")}
                >
                  Switch to pilot
                </button>
              )}
              <Link to="/report" className="gbtn gbtn-sm">
                Report
              </Link>
              <button type="button" className="gbtn gbtn-sm" onClick={() => setConfirmDelete(true)}>
                Delete pilot data…
              </button>
            </div>
          </>
        ) : (
          <p className="mt-3 text-sm">
            No pilot in this browser yet. The demo ledger is on screen.
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          The pilot and the demo are kept in separate places in this browser. Switching between them
          changes neither. Pilot data stays until you delete it here or clear this site’s data; it
          is not sent to a server, to Hindsight, or to anyone else. The pilot does not use the
          demo’s past decisions.
        </p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-12">
        <section className="min-w-0 lg:col-span-7">
          <SectionTitle index="01">Prepare the file</SectionTitle>
          <button
            type="button"
            className="gbtn gbtn-primary"
            onClick={() =>
              downloadText(
                "ghost-access-snapshot-template.csv",
                buildTemplateCsv(today),
                "text/csv;charset=utf-8",
              )
            }
          >
            Download CSV template
          </button>
          <p className="mt-3 text-sm">
            UTF-8 CSV, one row per grant, these exact headings in the first row. The template has
            three invented example rows: replace them with your own.
          </p>
          <div className="mt-3 overflow-x-auto border-[3px] border-foreground">
            <table className="w-full min-w-[560px] border-collapse text-left text-sm">
              <thead className="bg-foreground text-background">
                <tr>
                  {["Heading", "Needed", "What goes in it", "Example"].map((h) => (
                    <th key={h} scope="col" className="label-mono px-2.5 py-2 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SNAPSHOT_COLUMNS.map((c) => (
                  <tr key={c.name} className="border-t-2 border-foreground align-top">
                    <td className="px-2.5 py-2 font-mono text-xs font-semibold">{c.name}</td>
                    <td className="label-mono px-2.5 py-2">
                      {c.required ? "Required" : "Optional"}
                    </td>
                    <td className="px-2.5 py-2">{c.format}</td>
                    <td className="px-2.5 py-2 font-mono text-xs">{c.example}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            <li>
              Dates are <strong>YYYY-MM-DD</strong> only (2026-03-31). 31/03/2026 and 03-31-2026 are
              rejected, because they can be read two ways.
            </li>
            <li>
              A value containing a comma goes in double quotes: <code>"Rao, Meera"</code>. A quote
              inside a value is doubled.
            </li>
            <li>
              Limits: {CSV_LIMITS.maxRows} rows and {CSV_LIMITS.maxChars / 1000} kB per file. Extra
              columns are ignored and listed.
            </li>
            <li>A file with any bad row is rejected in full, with the row numbers.</li>
          </ul>
        </section>

        <section className="min-w-0 lg:col-span-5">
          <SectionTitle index="02">Upload and preview</SectionTitle>
          <button type="button" className="gbtn gbtn-primary" onClick={() => file.current?.click()}>
            Choose CSV file
          </button>
          <input
            ref={file}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            aria-label="Access snapshot CSV file"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          <p className="mt-3 text-sm">
            The file is read by this page only. You see the findings first; nothing is stored until
            you apply it.
          </p>

          {preview?.kind === "errors" ? (
            <div
              role="alert"
              className="mt-4 border-[3px] border-foreground p-3 text-sm"
              data-testid="csv-errors"
            >
              <p className="label-mono font-semibold">
                {preview.fileName} rejected · {preview.total} problem
                {preview.total === 1 ? "" : "s"} · nothing was changed
              </p>
              <ul className="mt-2 space-y-1">
                {preview.errors.map((e, i) => (
                  <li key={i} className="font-semibold">
                    ✕ {e.row ? `Row ${e.row}` : "File"}
                    {e.column ? ` · ${e.column}` : ""}: {e.message}
                  </li>
                ))}
              </ul>
              {preview.total > preview.errors.length ? (
                <p className="mt-2">…and {preview.total - preview.errors.length} more.</p>
              ) : null}
            </div>
          ) : null}

          {preview?.kind === "ok" ? (
            <div className="brut mt-4 p-3 text-sm" data-testid="csv-preview">
              <div className="flex flex-wrap items-center gap-2">
                <Tag solid>Preview</Tag>
                <Tag className="border-dashed">Held in this tab only · not stored</Tag>
              </div>
              <p className="mt-2 font-semibold">
                <span className="font-mono">{preview.fileName}</span>: {preview.source.grants}{" "}
                grants, review date {today}.
              </p>
              <p className="display mt-3 text-6xl" data-testid="preview-findings">
                {preview.ws.queue.length}
              </p>
              <p className="label-mono mt-1">
                finding{preview.ws.queue.length === 1 ? "" : "s"} need review ·{" "}
                {RISK_LEVELS.map(
                  (l) => `${preview.ws.rows.filter((r) => r.a.level === l).length} ${l}`,
                ).join(" · ")}
              </p>
              <p className="label-mono mt-1">
                {preview.ws.rows.filter((r) => r.a.hardExpiry).length} past a hard expiry ·{" "}
                {preview.priced} of {preview.source.grants} grants have a seat cost
              </p>
              {preview.ignored.length ? (
                <p className="mt-2">Ignored columns: {preview.ignored.join(", ")}.</p>
              ) : null}
              <ul className="mt-3 space-y-1.5">
                {preview.ws.queue.slice(0, 6).map((r) => (
                  <li
                    key={r.c.grantId}
                    className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 border-2 border-foreground p-2"
                  >
                    <RiskBadge level={r.a.level} />
                    <div className="min-w-0">
                      <p className="truncate font-semibold">
                        {r.c.grantId} · {r.c.personName} · {r.c.resource}
                      </p>
                      <p>{r.a.headline}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {preview.ws.queue.length > 6 ? (
                <p className="mt-1.5">…and {preview.ws.queue.length - 6} more in the queue.</p>
              ) : null}

              {hasPilot && pilot.source ? (
                <div className="mt-4 border-[3px] border-dashed border-foreground p-2.5">
                  <p className="font-extrabold uppercase">This replaces the current pilot</p>
                  <p className="mt-1">
                    {pilot.source.fileName}: {pilot.source.grants} grants and {pilotDecisions}{" "}
                    recorded decision{pilotDecisions === 1 ? "" : "s"} will be removed from this
                    browser. The demo ledger is not affected.
                  </p>
                  <button
                    type="button"
                    className="gbtn gbtn-sm mt-2"
                    onClick={() =>
                      downloadText(
                        `ghost-access-pilot-${today}.json`,
                        JSON.stringify(buildExport(pilot.events, new Date()), null, 2),
                      )
                    }
                  >
                    Export current pilot first
                  </button>
                  <label className="mt-3 grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 cursor-pointer appearance-none border-[3px] border-foreground bg-background checked:bg-foreground"
                      checked={replaceOk}
                      onChange={(e) => setReplaceOk(e.target.checked)}
                    />
                    <span className="font-semibold">Yes, replace the current pilot</span>
                  </label>
                </div>
              ) : null}

              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  className="gbtn gbtn-primary"
                  disabled={hasPilot && !replaceOk}
                  onClick={apply}
                >
                  {hasPilot ? "Replace pilot and open review" : "Apply and open review"}
                </button>
                <button type="button" className="gbtn" onClick={() => setPreview(null)}>
                  Discard preview
                </button>
              </div>
              {applyErrors.length ? (
                <ul role="alert" className="mt-3 font-semibold">
                  {applyErrors.map((e) => (
                    <li key={e}>✕ {e}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent className="border-[3px] border-foreground shadow-brut sm:rounded-none">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-2xl font-black uppercase tracking-tight">
              Delete the pilot data?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-foreground">
              {pilot.source?.grants ?? 0} grants and {pilotDecisions} recorded decision
              {pilotDecisions === 1 ? "" : "s"} will be deleted from this browser. This cannot be
              undone. Download the report or results CSV first if you need them. The demo ledger
              stays as it is.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-3">
            <AlertDialogCancel className="gbtn">Keep the pilot</AlertDialogCancel>
            <AlertDialogAction
              className="gbtn gbtn-primary"
              onClick={() => {
                deletePilot();
                toast.success("Pilot data deleted. Demo ledger on screen.");
              }}
            >
              Delete pilot data
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
