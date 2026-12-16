import { useRef, useState } from "react";
import { toast } from "sonner";

import { downloadText } from "@/lib/ghost/download";
import { buildDemoSave, parseDemoSave, type DemoSave } from "@/lib/ghost/ledger";
import { getDemoLedger, restoreDemo, type Workspace } from "@/lib/ghost/store";
import { toDay } from "@/lib/ghost/types";

import { SectionTitle } from "./bits";

const decisionsIn = (events: { type: string }[]) =>
  events.filter((e) => e.type === "decision.recorded").length;

/**
 * Save demo / Restore demo. The demo ledger lives in this browser for this web address only,
 * so a file is the one honest way to carry it to another address. Demo only: never the pilot.
 */
export function DemoBackup({ ws }: { ws: Workspace }) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ name: string; save: DemoSave } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [agree, setAgree] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  const save = () => {
    const state = getDemoLedger();
    downloadText(
      `ghost-access-demo-${toDay(new Date())}.json`,
      JSON.stringify(buildDemoSave(state, new Date()), null, 2),
    );
    toast.success("Demo saved to a file", {
      description: `${state.events.length} events. No cloud status, passcode or key is in it.`,
    });
  };
  const pick = async (file: File | undefined) => {
    if (input.current) input.current.value = "";
    setPicked(null);
    setAgree(false);
    if (!file) return;
    const res = parseDemoSave(await file.text());
    if (!res.ok) return setErrors(res.errors);
    setErrors([]);
    setPicked({ name: file.name, save: res.save });
  };
  const restore = () => {
    if (!picked) return;
    const res = restoreDemo(picked.save, { replace: agree });
    if (!res.ok) return setErrors(res.errors);
    setPicked(null);
    setAgree(false);
    setErrors([]);
    toast.success("Demo restored from the file", {
      description: "Cloud status is kept per web address. Sync, then ask Hindsight again.",
    });
  };

  return (
    <section
      className="mt-10 min-w-0"
      data-testid="demo-backup"
      aria-labelledby="demo-backup-title"
    >
      <SectionTitle index="·">
        <span id="demo-backup-title">Save / restore demo</span>
      </SectionTitle>
      <div className="brut grid gap-4 p-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-3 text-sm">
          <p className="border-2 border-foreground p-2 font-semibold" data-testid="origin-warning">
            Local only. This demo ledger is stored in this browser for{" "}
            <span className="font-mono [overflow-wrap:anywhere]">{origin}</span> and nowhere else.
            Another web address (the editor preview, a static preview link, a published address) or
            another browser starts with its own empty copy. Nothing is kept on a server, so save a
            file here and restore it there.
          </p>
          <p className="label-mono" data-testid="demo-now">
            Now · {ws.state.events.length} events · {decisionsIn(ws.state.events)} decisions ·
            review date {ws.state.asOf ?? `${toDay(ws.now)} (today)`} · ledger {ws.fingerprint}
          </p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="gbtn gbtn-sm gbtn-primary" onClick={save}>
              Save demo
            </button>
            <button type="button" className="gbtn gbtn-sm" onClick={() => input.current?.click()}>
              Restore demo…
            </button>
            <input
              ref={input}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              aria-label="Demo save file to restore"
              data-testid="demo-restore-file"
              onChange={(e) => void pick(e.target.files?.[0])}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            The file holds every event, including your decisions, plus the review date and reviewer
            name. It holds no cloud status, passcode or key, and never the pilot.
          </p>
        </div>
        <div className="min-w-0 text-sm">
          {errors.length > 0 ? (
            <div
              role="alert"
              className="border-2 border-foreground p-2"
              data-testid="demo-restore-errors"
            >
              <p className="font-extrabold uppercase">Not restored. Nothing was changed.</p>
              <ul className="mt-1 list-disc pl-5">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {picked ? (
            <div className="space-y-2" data-testid="demo-restore-preview">
              <p className="font-extrabold uppercase">Check before replacing</p>
              <p className="[overflow-wrap:anywhere]">
                <span className="label-mono">File · </span>
                {picked.name}: {picked.save.events.length} events, {decisionsIn(picked.save.events)}{" "}
                decisions, review date {picked.save.asOf ?? "follows today"}, saved{" "}
                {picked.save.exportedAt.slice(0, 10)}.
              </p>
              <p>
                <span className="label-mono">Replaces · </span>
                the demo in this browser: {ws.state.events.length} events,{" "}
                {decisionsIn(ws.state.events)} decisions. Save it first if you want to keep it.
              </p>
              <label className="flex items-start gap-2 font-semibold">
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-foreground"
                  checked={agree}
                  onChange={(e) => setAgree(e.target.checked)}
                />
                Replace the demo ledger in this browser with this file
              </label>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className="gbtn gbtn-sm gbtn-primary"
                  disabled={!agree}
                  onClick={restore}
                >
                  Restore now
                </button>
                <button type="button" className="gbtn gbtn-sm" onClick={() => setPicked(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : errors.length === 0 ? (
            <p className="text-muted-foreground">
              Choosing a file only reads it. Nothing is replaced until you tick the box and press
              Restore now. After a restore on a new address, press Sync and then Ask Hindsight
              again: the documents keep the same IDs, so nothing is duplicated.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
