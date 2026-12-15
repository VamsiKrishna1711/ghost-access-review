import { Link, createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { AddEventDialog } from "@/components/ghost/AddEventDialog";
import { Field, SectionTitle } from "@/components/ghost/bits";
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
import { downloadText } from "@/lib/ghost/download";
import { buildExport, parseImport } from "@/lib/ghost/ledger";
import { RULES } from "@/lib/ghost/risk";
import {
  replaceLedger,
  resetLedger,
  setAsOf,
  setReviewer,
  useSyncState,
  useWorkspace,
} from "@/lib/ghost/store";

const META = "Reviewer name, review date, and import, export or reset of the Ghost Access ledger.";

export const Route = createFileRoute("/settings")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Settings — Ghost Access" },
      { name: "description", content: META },
      { property: "og:title", content: "Settings — Ghost Access" },
      { property: "og:description", content: META },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const ws = useWorkspace();
  const sync = useSyncState();
  const pilot = ws.state.source;
  const file = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const today = new Date().toISOString().slice(0, 10);

  const onImport = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2_000_000) return setImportErrors(["File is larger than 2 MB."]);
    const res = parseImport(await f.text());
    if (file.current) file.current.value = "";
    if (!res.ok) return setImportErrors(res.errors);
    setImportErrors([]);
    // The store drops cloud answers and the sync marks of documents that changed.
    replaceLedger(res.events);
    toast.success("Ledger imported", {
      description: `${res.events.length} events validated and loaded.`,
    });
  };

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
      <p className="label-mono">Settings · stored in this browser</p>
      <h1 className="display mt-4 text-[clamp(4rem,13vw,9rem)]">Settings.</h1>

      <div className="mt-10 grid gap-10 lg:grid-cols-2">
        <section>
          <SectionTitle index="01">Reviewer</SectionTitle>
          <div className="space-y-4">
            <Field label="Reviewer name" hint="Stamped on every decision you record.">
              <input
                className="gfield"
                defaultValue={ws.state.reviewer}
                onBlur={(e) => setReviewer(e.target.value)}
                maxLength={80}
              />
            </Field>
            <Field
              label="Review date"
              hint="Risk is always computed for this date. Move it forward to watch grants and exceptions expire."
            >
              <input
                type="date"
                className="gfield"
                value={ws.state.asOf ?? today}
                onChange={(e) =>
                  setAsOf(e.target.value && e.target.value !== today ? e.target.value : null)
                }
              />
            </Field>
            {ws.state.asOf ? (
              <button type="button" className="gbtn gbtn-sm" onClick={() => setAsOf(null)}>
                Back to today ({today})
              </button>
            ) : null}
          </div>

          <div className="mt-10">
            <SectionTitle index="02">Mode</SectionTitle>
            <p className="text-lg font-black uppercase tracking-tight">
              {sync.enabled ? "Hindsight sync on" : "Local · deterministic"}
            </p>
            <p className="mt-2 text-sm">
              Risk levels always come from fixed, dated rules: hard expiry → critical; role transfer
              +{RULES.WEIGHT.ROLE_TRANSFER}; project ended +{RULES.WEIGHT.PROJECT_ENDED}; unused for
              more than {RULES.DORMANT_DAYS} days +{RULES.WEIGHT.DORMANT}; expiring within{" "}
              {RULES.SOON_DAYS} days +{RULES.WEIGHT.EXPIRING_SOON}; admin or owner rights +
              {RULES.WEIGHT.PRIVILEGED}. High from {RULES.LEVEL.high}, medium from{" "}
              {RULES.LEVEL.medium}.
            </p>
            <p className="mt-2 text-sm">
              No AI is called unless you opt in to cloud memory. Ghost Access never grants, removes
              or changes access anywhere.
            </p>
            <Link to="/memory" className="gbtn gbtn-sm mt-4">
              Cloud memory settings
            </Link>
          </div>
        </section>

        <section>
          <SectionTitle
            index="03"
            aside={<span className="label-mono">{ws.state.events.length} events</span>}
          >
            Ledger data
          </SectionTitle>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="gbtn gbtn-primary" onClick={() => setAdding(true)}>
              + Add event
            </button>
            <button
              type="button"
              className="gbtn"
              onClick={() =>
                downloadText(
                  `ghost-access-ledger-${today}.json`,
                  JSON.stringify(buildExport(ws.state.events, new Date()), null, 2),
                )
              }
            >
              Export JSON
            </button>
            {pilot ? null : (
              <button type="button" className="gbtn" onClick={() => file.current?.click()}>
                Import JSON
              </button>
            )}
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              aria-label="Import ledger file"
              onChange={(e) => void onImport(e.target.files?.[0])}
            />
          </div>
          {pilot ? (
            <p className="mt-3 text-sm" data-testid="settings-pilot-note">
              The pilot ledger is on screen. It is replaced or deleted only from{" "}
              <Link to="/pilot" className="font-semibold underline underline-offset-2">
                Review a CSV
              </Link>
              . JSON import and demo reset are for the demo ledger and are hidden here.
            </p>
          ) : null}
          <p className={pilot ? "hidden" : "mt-3 text-sm"}>
            Import replaces the whole ledger. Every event is checked first: shape, unique ids, known
            grants, and exception dates. A file with any error is rejected in full.
          </p>
          {importErrors.length ? (
            <ul
              role="alert"
              className="mt-3 border-[3px] border-foreground p-3 text-sm font-semibold"
            >
              <li className="label-mono mb-1">Import rejected · nothing was changed</li>
              {importErrors.map((e) => (
                <li key={e}>✕ {e}</li>
              ))}
            </ul>
          ) : null}

          <div
            className={pilot ? "hidden" : "mt-10 border-[3px] border-dashed border-foreground p-4"}
          >
            <p className="text-lg font-black uppercase tracking-tight">Reset demo</p>
            <p className="mt-1 text-sm">
              Deletes every event and decision in this browser and reloads the synthetic ledger,
              dated from today. Anything already sent to Hindsight stays there.
            </p>
            <button type="button" className="gbtn mt-4" onClick={() => setConfirm(true)}>
              Reset ledger…
            </button>
          </div>
        </section>
      </div>

      <AddEventDialog open={adding} onOpenChange={setAdding} ws={ws} />
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent className="border-[3px] border-foreground shadow-brut sm:rounded-none">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-2xl font-black uppercase tracking-tight">
              Reset the ledger?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-foreground">
              {ws.state.events.length} events, including{" "}
              {ws.state.events.filter((e) => e.type === "decision.recorded").length} recorded
              decisions, will be deleted from this browser. This cannot be undone. Export first if
              you want a copy.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-3">
            <AlertDialogCancel className="gbtn">Keep my ledger</AlertDialogCancel>
            <AlertDialogAction
              className="gbtn gbtn-primary"
              onClick={() => {
                resetLedger();
                toast.success("Ledger reset to the demo data");
              }}
            >
              Delete and reset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
