import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { toast } from "sonner";

import { DemoBackup } from "@/components/ghost/DemoBackup";
import { ProveMemory, type AskBlocker } from "@/components/ghost/ProveMemory";
import { RecLabel, SectionTitle, SyncBadge, Tag, fmtDay } from "@/components/ghost/bits";
import { MAX_CHECKS, useDocSync, useMemoryStatus, useMemorySync } from "@/hooks/use-memory-sync";
import { freshAdvice } from "@/lib/ghost/freshness";
import { buildCases } from "@/lib/ghost/ledger";
import { buildMemoryDocs } from "@/lib/ghost/memory-docs";
import { SIGNAL_LABELS, type SignalCode } from "@/lib/ghost/risk";
import {
  setPasscode,
  setSyncEnabled,
  usePasscode,
  useSyncState,
  useWorkspace,
} from "@/lib/ghost/store";
import { DECISION_LABELS } from "@/lib/ghost/types";

const META =
  "What Ghost Access has learned from past reviewer decisions, and what is confirmed in Hindsight Cloud.";

export const Route = createFileRoute("/memory")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Memory — Ghost Access" },
      { name: "description", content: META },
      { property: "og:title", content: "Memory — Ghost Access" },
      { property: "og:description", content: META },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Memory,
});

function Memory() {
  const ws = useWorkspace();
  const sync = useSyncState();
  const passcode = usePasscode();
  // No server call at all while a pilot is on screen.
  const status = useMemoryStatus(!ws.state.source);
  const { busy, syncAll, refreshPending, askAdvice } = useMemorySync();

  const docs = useMemo(
    () => buildMemoryDocs(ws.state.events, buildCases(ws.state.events)),
    [ws.state.events],
  );
  const docSync = useDocSync(ws);
  const tally = useMemo(() => {
    const t = { local: 0, pending: 0, confirmed: 0, error: 0 };
    for (const d of docs) {
      const s = docSync.get(d.documentId);
      if (!s) t.local++;
      else t[s.status]++;
    }
    return t;
  }, [docs, docSync]);
  const affected = ws.queue.filter((r) => r.m.matches.length > 0);
  const ready = Boolean(status.data?.hindsightConfigured && status.data.guardConfigured);
  // A review date earlier than later ledger events is read-only: no cloud call is offered.
  const past = ws.later.length > 0;
  const canCall = sync.enabled && ready && passcode.length > 0 && busy === null && !past;

  // The one thing standing between the reviewer and a live call, in the order it must be fixed.
  const blocker: AskBlocker | null = past
    ? {
        text: "The review date is earlier than later ledger events, so cloud calls are paused.",
        label: "Move the review date forward",
        targetId: "review-date-fix",
      }
    : status.isPending
      ? null
      : status.isError || !status.data
        ? {
            text: "The server could not be reached, so its settings are unknown.",
            label: "Check the server again",
            targetId: "cloud-check",
          }
        : !ready
          ? {
              text: "The server is missing a setting. Only you can add it, in Project Settings → Secrets.",
              label: "See what is missing",
              targetId: "cloud-check",
            }
          : !sync.enabled
            ? {
                text: "Cloud sync is off. Nothing can be asked until you switch it on.",
                label: "Go to the opt-in switch",
                targetId: "cloud-opt-in",
              }
            : !passcode
              ? {
                  text: "The sync passcode is not entered in this tab.",
                  label: "Enter the passcode",
                  targetId: "cloud-passcode",
                }
              : null;
  // Proof of a real answer: a document Hindsight accepted, or a current AI answer, for this bank.
  const accepted = tally.pending + tally.confirmed;
  const answered = ws.rows.filter((r) => freshAdvice(sync, r, ws.fingerprint) !== null).length;
  const liveProof = accepted + answered > 0;

  const st = status.data;
  const settings: { name: string; ok: boolean; note: string }[] = st
    ? [
        {
          name: "Hindsight API key",
          ok: st.keySource !== null,
          note: st.keySource
            ? `Set · read from ${st.keySource}`
            : st.aliasBlocked
              ? "Found as Hindsight, but refused: see below"
              : "Missing · add HINDSIGHT_API_KEY or Hindsight",
        },
        {
          name: "Hindsight address",
          ok: st.baseSource !== null,
          note:
            st.baseSource === "official_default"
              ? "Official address (default)"
              : st.baseSource === "custom"
                ? "Set · HINDSIGHT_BASE_URL"
                : st.aliasBlocked
                  ? "Custom address needs HINDSIGHT_API_KEY"
                  : st.missing.includes("HINDSIGHT_BASE_URL")
                    ? "Missing · HINDSIGHT_BASE_URL"
                    : "Decided by the key",
        },
        {
          name: "GHOST_SYNC_PASSCODE",
          ok: st.guardConfigured,
          note: st.guardConfigured ? "Set" : "Missing, or shorter than 8 characters",
        },
      ]
    : [];

  const run = async (fn: () => Promise<{ message: string } | null>, okMsg: string) => {
    const err = await fn();
    if (err) toast.error("Hindsight sync failed", { description: err.message });
    else toast.success(okMsg);
  };

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
      <p className="label-mono">Memory · two layers, kept apart</p>
      <h1 className="display mt-4 text-[clamp(4rem,13vw,9rem)]">Memory.</h1>
      <p className="mt-6 max-w-2xl text-lg font-semibold leading-snug">
        A decision you record is a precedent for as long as it stands. Later cases on the same
        resource and the same privilege, flagged for a shared reason, start from what you decided,
        not from the rule table alone. A decision that is replaced, whose case is reopened or whose
        date has passed stays in the history without a vote. A hard expiry is never softened.
      </p>

      {ws.state.source ? null : (
        <>
          <ProveMemory
            ws={ws}
            sync={sync}
            docSync={docSync}
            canAsk={canCall}
            asking={busy === "advice"}
            blocker={blocker}
            onAsk={(id) =>
              void run(() => askAdvice(id), `Hindsight answered for ${id}. See source D.`)
            }
          />
          <DemoBackup ws={ws} />
        </>
      )}

      <div className="mt-10 grid gap-10 lg:grid-cols-12">
        <section className="min-w-0 lg:col-span-5">
          <SectionTitle index="A" aside={<Tag className="border-dashed">Local · this browser</Tag>}>
            Learned preferences
          </SectionTitle>
          {ws.precedents.length === 0 ? (
            <div className="brut p-4">
              <p className="text-xl font-black uppercase tracking-tight">
                No decisions recorded yet.
              </p>
              {ws.state.source ? (
                <p className="mt-2 text-sm">
                  Decisions you record in this pilot become precedents for similar pilot grants. The
                  demo’s past decisions are not used here.
                </p>
              ) : (
                <>
                  <p className="mt-2 text-sm">
                    Try it: open GA-1002 (role transfer on the billing console), record a temporary
                    exception, then look at GA-1011. Its recommendation changes because it is on the
                    same resource and privilege, flagged for the same reason.
                  </p>
                  <Link
                    to="/"
                    search={{ case: "GA-1002" }}
                    className="gbtn gbtn-sm gbtn-primary mt-4"
                  >
                    Open GA-1002
                  </Link>
                </>
              )}
            </div>
          ) : (
            <ul className="space-y-3">
              {[...ws.precedents].reverse().map((p) => (
                <li key={p.eventId} className="border-[3px] border-foreground p-3">
                  <p className="label-mono">
                    [{p.eventId}] · {fmtDay(p.at)} · {p.reviewer}
                    {p.standing === "current"
                      ? ""
                      : p.standing === "superseded"
                        ? " · replaced by a later decision, no vote"
                        : p.standing === "expired"
                          ? " · date passed, no vote"
                          : " · case reopened, no vote"}
                  </p>
                  <p className="mt-1.5 text-sm">
                    When{" "}
                    <strong>
                      {p.signals.map((s) => SIGNAL_LABELS[s as SignalCode] ?? s).join(" + ") ||
                        "no flag"}
                    </strong>{" "}
                    on <span className="font-mono font-semibold">{p.resource}</span> ({p.privilege}
                    ):
                  </p>
                  <p className="mt-1 text-lg font-black uppercase leading-tight tracking-tight">
                    {DECISION_LABELS[p.decision]}
                    {p.exceptionDays ? ` · ${p.exceptionDays} days` : ""}
                  </p>
                  <p className="mt-1 text-sm">“{p.rationale}”</p>
                  <Link
                    to="/"
                    search={{ case: p.grantId, show: "all" }}
                    className="label-mono mt-2 inline-block underline underline-offset-2"
                  >
                    From case {p.grantId}
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <h3 className="label-mono mb-2 mt-8 font-semibold">
            Effect on cases waiting now ({affected.length})
          </h3>
          {affected.length === 0 ? (
            <p className="text-sm">No waiting case resembles a past decision yet.</p>
          ) : (
            <ul className="space-y-2">
              {affected.map((r) => (
                <li key={r.c.grantId} className="border-2 border-foreground p-2.5 text-sm">
                  <Link
                    to="/"
                    search={{ case: r.c.grantId }}
                    className="font-black uppercase underline underline-offset-2"
                  >
                    {r.c.grantId} · {r.c.personName}
                  </Link>
                  <p className="mt-1">
                    Rules: <RecLabel rec={r.a.baseline} /> → with memory:{" "}
                    <RecLabel rec={r.m.recommendation} />
                  </p>
                  <p className="label-mono mt-1">
                    {r.m.blockedByHardExpiry
                      ? `Past preference “${DECISION_LABELS[r.m.blockedByHardExpiry]}” not applied: hard expiry`
                      : r.m.altered
                        ? "Changed by memory"
                        : "Memory agrees with rules"}{" "}
                    · cites {r.m.matches.map((x) => `[${x.precedent.eventId}]`).join(" ")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="min-w-0 lg:col-span-7">
          <SectionTitle index="B" aside={<Tag solid>Remote · Hindsight Cloud</Tag>}>
            Cloud memory
          </SectionTitle>

          {ws.state.source ? (
            <div className="brut p-4" data-testid="pilot-no-cloud">
              <p className="text-xl font-black uppercase tracking-tight">
                Not available for the pilot.
              </p>
              <p className="mt-2 text-sm">
                Pilot data stays in this browser. It is never sent to Hindsight, and no AI advice is
                requested for it. Cloud memory belongs to the demo ledger only; go back to the demo
                to use it.
              </p>
            </div>
          ) : null}
          <div className={ws.state.source ? "hidden" : "contents"}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="border-[3px] border-foreground p-3">
                <p className="label-mono font-semibold">Server settings</p>
                {status.isPending ? (
                  <p className="mt-2 text-sm">Checking the server…</p>
                ) : status.isError || !status.data ? (
                  <div className="mt-2 text-sm">
                    <p className="font-semibold">
                      The server could not be reached. Local review still works fully.
                    </p>
                    <button
                      type="button"
                      id="cloud-check"
                      className="gbtn gbtn-sm mt-2"
                      onClick={() => void status.refetch()}
                    >
                      Check again
                    </button>
                  </div>
                ) : (
                  <>
                    <ul className="mt-2 space-y-2" data-testid="server-settings">
                      {settings.map((x) => (
                        <li key={x.name}>
                          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                            <span className="truncate font-mono text-xs font-semibold">
                              {x.name}
                            </span>
                            <Tag solid={x.ok} className={x.ok ? "" : "border-dashed"}>
                              {x.ok ? "Set" : "Missing"}
                            </Tag>
                          </div>
                          <p className="mt-0.5 font-mono text-[0.6875rem] leading-tight">
                            {x.note}
                          </p>
                        </li>
                      ))}
                    </ul>
                    {status.data.aliasBlocked ? (
                      <p role="alert" className="mt-3 border-2 border-foreground p-2 text-xs">
                        A key saved as <span className="font-mono">Hindsight</span> only works with
                        the official Hindsight address. Either remove{" "}
                        <span className="font-mono">HINDSIGHT_BASE_URL</span>, or save the key as{" "}
                        <span className="font-mono">HINDSIGHT_API_KEY</span> to use your own server.
                      </p>
                    ) : null}
                    {!ready ? (
                      <div className="mt-3 border-2 border-foreground p-2 text-xs">
                        <p className="font-semibold">What this server still needs</p>
                        <ol className="mt-1 list-decimal space-y-1 pl-4">
                          {status.data.keySource === null && !status.data.aliasBlocked ? (
                            <li>
                              Your Hindsight Cloud key, saved as{" "}
                              <span className="font-mono">HINDSIGHT_API_KEY</span> or{" "}
                              <span className="font-mono">Hindsight</span>.
                            </li>
                          ) : null}
                          {status.data.missing.includes("HINDSIGHT_BASE_URL") ? (
                            <li>
                              <span className="font-mono">HINDSIGHT_BASE_URL</span>, the address of
                              your Hindsight server (needed with{" "}
                              <span className="font-mono">HINDSIGHT_API_KEY</span>).
                            </li>
                          ) : null}
                          {!status.data.guardConfigured ? (
                            <li>
                              <span className="font-mono">GHOST_SYNC_PASSCODE</span>: any phrase of
                              8 or more characters that you choose. It is required; without it the
                              server refuses every cloud call.
                            </li>
                          ) : null}
                        </ol>
                        <p className="mt-2">
                          Add them in Project Settings → Secrets, then press Check again. The
                          preview reads new secrets straight away; a published copy gets them at its
                          next publish.
                        </p>
                      </div>
                    ) : null}
                    <p className="label-mono mt-3">Isolated bank: {status.data.bankId}</p>
                    <p className="label-mono mt-1" data-testid="status-checked">
                      Answered by the running server · {fmtDay(status.data.checkedAt)}{" "}
                      {status.data.checkedAt.slice(11, 23)} UTC
                    </p>
                    <div
                      className="mt-3 border-2 border-foreground p-2 text-xs"
                      data-testid="cloud-proof"
                    >
                      {liveProof ? (
                        <>
                          <Tag solid>Live response received</Tag>
                          <p className="mt-1.5">
                            Hindsight itself has answered in this browser: {accepted} document
                            {accepted === 1 ? "" : "s"} accepted, {answered} current AI answer
                            {answered === 1 ? "" : "s"}, bank {sync.bankId ?? "unknown"}.
                          </p>
                        </>
                      ) : (
                        <>
                          <Tag className="border-dashed">
                            {ready ? "Settings detected" : "Settings incomplete"}
                          </Tag>
                          <p className="mt-1.5">
                            {ready
                              ? "The names are present on the server. That is all this shows: no call to Hindsight has succeeded from this browser yet, so the key itself is unproven until a Sync or Ask works."
                              : "No call to Hindsight is possible yet, and none has succeeded from this browser."}
                          </p>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      id="cloud-check"
                      className="gbtn gbtn-sm mt-3"
                      disabled={status.isFetching}
                      onClick={() => void status.refetch()}
                    >
                      {status.isFetching ? "Checking…" : "Check again"}
                    </button>
                  </>
                )}
                <p className="mt-3 text-xs text-muted-foreground">
                  Only names are shown. Keys stay on the server and are never sent to this page.
                </p>
              </div>

              <div className="border-[3px] border-foreground p-3">
                <p className="label-mono font-semibold">Opt in</p>
                <label className="mt-2 grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
                  <input
                    type="checkbox"
                    id="cloud-opt-in"
                    className="mt-0.5 size-6 cursor-pointer appearance-none border-[3px] border-foreground bg-background checked:bg-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    checked={sync.enabled}
                    disabled={!ready && !sync.enabled}
                    onChange={(e) => setSyncEnabled(e.target.checked)}
                  />
                  <span className="text-sm font-semibold">
                    Send ledger evidence and my decisions to Hindsight Cloud
                    <span className="mt-1 block font-normal text-muted-foreground">
                      {ready
                        ? "Off by default. Nothing leaves this browser until you tick this and press Sync."
                        : "Unavailable until the server settings on the left all show Set."}
                    </span>
                  </span>
                </label>
                <label className="mt-3 block">
                  <span className="label-mono mb-1 block font-semibold">Sync passcode</span>
                  <input
                    type="password"
                    id="cloud-passcode"
                    autoComplete="off"
                    className="gfield"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Matches GHOST_SYNC_PASSCODE"
                  />
                </label>
                <p className="mt-1 text-xs text-muted-foreground">
                  Kept for this tab only. Without it the server refuses every cloud call.
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 border-[3px] border-foreground sm:grid-cols-4">
              {(
                [
                  ["local", "Local only"],
                  ["pending", "Indexing"],
                  ["confirmed", "Remote confirmed"],
                  ["error", "Errors"],
                ] as const
              ).map(([k, label]) => (
                <div
                  key={k}
                  className="border-foreground p-3 odd:border-r-[3px] sm:border-r-[3px] sm:last:border-r-0 [&:nth-child(-n+2)]:border-b-[3px] sm:[&:nth-child(-n+2)]:border-b-0"
                >
                  <p className="display text-5xl" data-testid={`tally-${k}`}>
                    {tally[k]}
                  </p>
                  <p className="label-mono mt-2">{label}</p>
                </div>
              ))}
            </div>

            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                className="gbtn gbtn-primary"
                disabled={!canCall || tally.local + tally.error === 0}
                onClick={() => void run(syncAll, "Sent to Hindsight. Indexing started.")}
              >
                {busy === "sync"
                  ? "Sending…"
                  : `Sync ${tally.local + tally.error} document${tally.local + tally.error === 1 ? "" : "s"}`}
              </button>
              <button
                type="button"
                className="gbtn"
                disabled={!canCall || tally.pending === 0}
                onClick={() => void run(() => refreshPending(true), "Indexing status updated.")}
              >
                {busy === "check" ? "Checking…" : `Check ${tally.pending} indexing`}
              </button>
            </div>
            {!sync.enabled ? (
              <p className="mt-3 text-sm">
                Cloud sync is off. Ghost Access is running in deterministic local mode and has made
                no cloud calls.
              </p>
            ) : !passcode ? (
              <p className="mt-3 text-sm font-semibold">
                Enter the sync passcode to enable these buttons.
              </p>
            ) : null}
            {sync.lastError ? (
              <p
                role="alert"
                className="mt-3 border-[3px] border-foreground p-2.5 text-sm font-semibold"
              >
                ✕ Last cloud error: {sync.lastError} Failed documents stay marked and are re-sent on
                the next Sync.
              </p>
            ) : null}

            <h3 className="label-mono mb-2 mt-8 font-semibold">
              Documents ({docs.length}) · one per ledger event, stable id
              {sync.bankId ? ` · statuses for bank ${sync.bankId}` : ""}
            </h3>
            <div className="max-h-[520px] overflow-auto border-[3px] border-foreground">
              <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-foreground text-background">
                  <tr>
                    {["Document id", "Kind", "Where it lives", "Facts"].map((h) => (
                      <th key={h} scope="col" className="label-mono px-2.5 py-2 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...docs].reverse().map((d) => {
                    const s = docSync.get(d.documentId);
                    return (
                      <tr key={d.documentId} className="border-t-2 border-foreground align-top">
                        <td className="px-2.5 py-2 font-mono text-xs font-semibold">
                          {d.documentId}
                          <p className="mt-1 max-w-md font-sans text-xs font-normal text-muted-foreground">
                            {d.content}
                          </p>
                        </td>
                        <td className="label-mono px-2.5 py-2">{d.kind}</td>
                        <td className="px-2.5 py-2">
                          <SyncBadge sync={s} />
                          {s?.error ? <p className="mt-1 text-xs">{s.error}</p> : null}
                          {s?.status === "pending" && s.checks >= MAX_CHECKS ? (
                            <p className="mt-1 text-xs">
                              Still indexing after {s.checks} checks. Use “Check indexing”.
                            </p>
                          ) : null}
                        </td>
                        <td className="label-mono px-2.5 py-2">{s?.memoryUnits ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
