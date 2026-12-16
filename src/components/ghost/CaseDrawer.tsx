import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useDocSync, useMemorySync } from "@/hooks/use-memory-sync";
import { verifyAdvice } from "@/lib/ghost/advice-evidence";
import { freshAdvice } from "@/lib/ghost/freshness";
import { formatInr } from "@/lib/ghost/report";
import { documentIdFor, eventIdFromDocumentId } from "@/lib/ghost/memory-docs";
import { SIGNAL_LABELS } from "@/lib/ghost/risk";
import {
  recordDecision,
  reopenCase,
  useSyncState,
  useWorkspace,
  type CaseRow,
} from "@/lib/ghost/store";
import {
  DECISIONS,
  DECISION_LABELS,
  EVENT_LABELS,
  addDays,
  type Decision,
} from "@/lib/ghost/types";
import { CITATIONS_KEPT, RECALL_KEPT, type RemoteMemory } from "@/lib/memory-contract";

import { AdviceSummary } from "./AdviceSummary";
import { HistoryNotice } from "./HistoryNotice";
import { StorageWarning } from "./StorageWarning";
import {
  Field,
  RecLabel,
  RiskBadge,
  SectionTitle,
  SyncBadge,
  Tag,
  describeEvent,
  fmtDay,
  fmtStamp,
} from "./bits";

const DECISION_HELP: Record<Decision, string> = {
  recommend_removal: "Tell the system owner this access should be removed.",
  temporary_exception: "Keep it for now, until a date you choose.",
  escalate: "Send to the resource owner or security for a call.",
};

export function CaseDrawer({
  row,
  now,
  onClose,
}: {
  row: CaseRow | null;
  now: Date;
  onClose: () => void;
}) {
  return (
    <Sheet open={row !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto border-l-[3px] border-foreground p-0 sm:max-w-2xl"
        aria-describedby="case-drawer-desc"
      >
        {row ? <CaseBody key={row.c.grantId} row={row} now={now} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function CaseBody({ row, now }: { row: CaseRow; now: Date }) {
  const { c, a, m } = row;
  const sync = useSyncState();
  const { busy, askAdvice, syncAll } = useMemorySync();
  const today = a.asOf;
  const cited = useMemo(() => new Set(a.signals.flatMap((s) => s.eventIds)), [a.signals]);
  const ws = useWorkspace();
  const docSync = useDocSync(ws);
  // Only advice made for this exact ledger, review date and bank is ever shown.
  const advice = freshAdvice(sync, row, ws.fingerprint);
  // Checked against the full case, its own rule-only answer and the applied ledger.
  const evidence = useMemo(
    () => (advice ? verifyAdvice(advice, row, ws.applied) : null),
    [advice, row, ws.applied],
  );
  const ledgerDocs = useMemo(() => new Set(ws.applied.map(documentIdFor)), [ws.applied]);
  const localIds = useMemo(() => new Set(c.timeline.map((e) => e.id)), [c.timeline]);

  const [decision, setDecision] = useState<Decision>(
    m.recommendation === "keep" ? "escalate" : m.recommendation,
  );
  const [rationale, setRationale] = useState("");
  const [until, setUntil] = useState(addDays(today, m.suggestedExceptionDays ?? 30));
  const [errors, setErrors] = useState<string[]>([]);
  const [reopenReason, setReopenReason] = useState("");

  const decided = c.status === "decided" && !a.needsReview;

  const submit = () => {
    const input =
      decision === "temporary_exception"
        ? { decision, rationale, exceptionUntil: until }
        : { decision, rationale };
    const res = recordDecision(row, input, now);
    if (!res.ok) return setErrors(res.errors);
    setErrors([]);
    setRationale("");
    toast.success(`Decision recorded for ${c.grantId}`, {
      description: "Logged to the ledger. No access was changed.",
    });
    if (sync.enabled) void syncAll();
  };
  const reopen = () => {
    const res = reopenCase(c.grantId, reopenReason, now);
    if (!res.ok) return setErrors(res.errors);
    setErrors([]);
    setReopenReason("");
    toast.success(`${c.grantId} reopened`);
    if (sync.enabled) void syncAll();
  };
  const ask = async () => {
    const err = await askAdvice(c.grantId);
    if (err)
      toast.error(err.code === "stale" ? "Hindsight answer discarded" : "Hindsight advice failed", {
        description: err.message,
      });
  };

  return (
    <div data-testid="case-drawer">
      <header className="border-b-[3px] border-foreground bg-foreground p-5 pr-14 text-background">
        <p className="label-mono">
          Case {c.grantId} · review date {today}
        </p>
        <SheetTitle className="mt-2 text-4xl font-black uppercase leading-[0.9] tracking-tighter text-background sm:text-5xl">
          {c.personName}
        </SheetTitle>
        <SheetDescription id="case-drawer-desc" className="mt-2 font-mono text-sm text-background">
          {c.privilege} on {c.resource}
        </SheetDescription>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <RiskBadge level={a.level} className="border-background" />
          <Tag>Score {a.score}</Tag>
          <Tag>{decided ? "Decided" : "Needs review"}</Tag>
          {a.hardExpiry ? <Tag>Hard expiry passed</Tag> : null}
        </div>
      </header>
      <StorageWarning testId="storage-warning-drawer" />
      <HistoryNotice testId="history-notice-drawer" />

      <div className="space-y-8 p-5">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
          {[
            ["Person id", c.personId],
            ["Granted", `${fmtDay(c.grantedAt)} by ${c.grantedBy}`],
            [
              "Team",
              c.originalTeam === c.currentTeam
                ? c.currentTeam
                : `${c.originalTeam} → ${c.currentTeam}`,
            ],
            ["Expiry", c.expiresAt ?? "None set"],
            ["Project", c.project ? `${c.project}${c.projectEndedAt ? " (ended)" : ""}` : "—"],
            ["Last used", c.lastUsedAt ? fmtDay(c.lastUsedAt) : "Never"],
            ...(c.monthlySeatCostInr !== undefined
              ? [["Seat cost / month", formatInr(c.monthlySeatCostInr)]]
              : []),
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="label-mono text-muted-foreground">{k}</dt>
              <dd className="break-words font-semibold">{v}</dd>
            </div>
          ))}
          <div className="col-span-full">
            <dt className="label-mono text-muted-foreground">Reason given at grant time</dt>
            <dd className="font-semibold">“{c.reason}”</dd>
          </div>
        </dl>

        <section>
          <SectionTitle index="01">Why it is flagged</SectionTitle>
          {a.signals.length === 0 ? (
            <p className="text-sm">
              No risk signals. In date, in use, and still matches the person’s role.
            </p>
          ) : (
            <ul className="space-y-2">
              {a.signals.map((s) => (
                <li
                  key={s.code}
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 border-2 border-foreground p-2.5"
                >
                  <span className="label-mono w-8 pt-0.5 text-right font-semibold">
                    {s.mitigating ? "−" : `+${s.weight}`}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold uppercase tracking-tight">
                      {SIGNAL_LABELS[s.code]}
                      {s.hard ? " · hard rule" : ""}
                    </p>
                    <p className="text-sm">{s.text}</p>
                    <p className="label-mono mt-1 text-muted-foreground">
                      Evidence:{" "}
                      {s.eventIds.map((id) => (
                        <a
                          key={id}
                          href={`#ev-${id}`}
                          className="mr-1.5 underline underline-offset-2"
                        >
                          [{id}]
                        </a>
                      ))}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <SectionTitle index="02">Recommendation</SectionTitle>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="border-[3px] border-dashed border-foreground p-3">
              <p className="label-mono">Without memory · rules only</p>
              <p className="mt-2 text-xl leading-tight">
                <RecLabel rec={a.baseline} />
              </p>
              <p className="mt-2 text-sm">
                Risk is {a.level} (score {a.score}) from{" "}
                {a.signals.filter((s) => !s.mitigating).length} signal(s). The rule table maps that
                to this answer.
              </p>
            </div>
            <div className="brut p-3">
              <p className="label-mono">With memory · your past decisions</p>
              <p className="mt-2 text-xl leading-tight">
                <RecLabel rec={m.recommendation} />
              </p>
              <p className="mt-2 text-sm">{m.explanation}</p>
              {m.altered ? (
                <Tag solid className="mt-2">
                  Changed by memory
                </Tag>
              ) : null}
              {m.blockedByHardExpiry ? (
                <Tag solid className="mt-2">
                  Memory blocked by hard expiry
                </Tag>
              ) : null}
            </div>
          </div>
          {m.matches.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {m.matches.map(({ precedent: p, similarity }) => (
                <li key={p.eventId} className="border-2 border-foreground p-2.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag className="border-dashed">Local memory · standing decision</Tag>
                    <span className="label-mono">
                      [{p.eventId}] · {p.grantId} · {fmtDay(p.at)} · {Math.round(similarity * 100)}%
                      similar
                    </span>
                  </div>
                  <p className="mt-1.5">
                    <strong className="uppercase">{DECISION_LABELS[p.decision]}</strong> by{" "}
                    {p.reviewer} on {p.privilege} · {p.resource}: “{p.rationale}”
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section>
          <SectionTitle index="03">AI advice</SectionTitle>
          {ws.state.source ? (
            <div className="border-2 border-foreground bg-paper-2 p-3 text-sm">
              <p className="font-extrabold uppercase">Pilot is local only — no AI was called.</p>
              <p className="mt-1">
                Everything above comes from fixed rules and the decisions recorded in this pilot.
                Pilot data is never sent to cloud memory.
              </p>
            </div>
          ) : !sync.enabled ? (
            <div className="border-2 border-foreground bg-paper-2 p-3 text-sm">
              <p className="font-extrabold uppercase">Deterministic mode — no AI was called.</p>
              <p className="mt-1">
                Everything above comes from fixed rules and your own recorded decisions in this
                browser. To get advice written by Hindsight from confirmed remote memories, turn on
                cloud sync.
              </p>
              <Link to="/memory" className="gbtn gbtn-sm mt-3">
                Open memory settings
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="gbtn gbtn-sm gbtn-primary"
                  onClick={ask}
                  disabled={busy !== null}
                >
                  {busy === "advice"
                    ? "Asking Hindsight…"
                    : advice
                      ? "Ask Hindsight again"
                      : "Ask Hindsight"}
                </button>
                <span className="text-xs text-muted-foreground">
                  Sends this case file to your server, which calls Hindsight recall + reflect.
                </span>
              </div>
              {advice ? (
                <div className="brut p-3 text-sm" data-testid="remote-advice">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag solid>Hindsight reflect</Tag>
                    <span className="label-mono">
                      bank {advice.bankId} · {fmtStamp(advice.generatedAt)}
                    </span>
                  </div>
                  <p className="mt-2 text-xl leading-tight">
                    {evidence?.finalAction ? (
                      <RecLabel rec={evidence.finalAction} />
                    ) : (
                      <span className="font-extrabold uppercase">No structured answer</span>
                    )}
                  </p>
                  {evidence ? (
                    <div className="mt-2">
                      <AdviceSummary evidence={evidence} text={advice.text} />
                    </div>
                  ) : null}
                  <RemoteList
                    title="Cited by the answer"
                    items={advice.citations.slice(0, CITATIONS_KEPT)}
                    localIds={localIds}
                    ledgerDocs={ledgerDocs}
                    empty="Hindsight listed no supporting memories for this answer."
                  />
                  <RemoteList
                    title="Recalled for this case"
                    items={advice.recalled.slice(0, RECALL_KEPT)}
                    localIds={localIds}
                    ledgerDocs={ledgerDocs}
                    empty="Recall returned nothing. Documents may still be indexing."
                  />
                </div>
              ) : (
                <p className="text-sm">
                  {sync.advice[c.grantId]
                    ? "An earlier answer was discarded because the ledger, review date or bank changed since. Ask again."
                    : "No current advice for this case."}
                </p>
              )}
            </div>
          )}
        </section>

        <section>
          <SectionTitle index="04">Human decision</SectionTitle>
          {a.expiredSinceDecision && c.lastDecision ? (
            <p className="mb-3 border-2 border-foreground p-2 text-sm" data-testid="expired-since">
              <strong className="font-extrabold uppercase">Back in the queue. </strong>
              The decision of {fmtStamp(c.lastDecision.at)} (“
              {DECISION_LABELS[c.lastDecision.payload.decision]}”) was made while this was still in
              date. The limit passed on {a.expiredSinceDecision}, so a new decision is needed. The
              earlier decision stays in the timeline.
            </p>
          ) : null}
          {decided && c.lastDecision ? (
            <div className="space-y-3">
              <div className="brut p-3 text-sm">
                <p className="label-mono">
                  Standing decision · {fmtStamp(c.lastDecision.at)} · {c.lastDecision.actor}
                </p>
                <p className="mt-1 text-xl font-extrabold uppercase leading-tight">
                  {DECISION_LABELS[c.lastDecision.payload.decision]}
                  {c.lastDecision.payload.exceptionUntil
                    ? ` until ${c.lastDecision.payload.exceptionUntil}`
                    : ""}
                </p>
                <p className="mt-1">“{c.lastDecision.payload.rationale}”</p>
              </div>
              <Field label="Reason to reopen">
                <input
                  className="gfield"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="What changed?"
                />
              </Field>
              <button type="button" className="gbtn" onClick={reopen}>
                Reopen case
              </button>
            </div>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <fieldset className="grid gap-2 sm:grid-cols-3">
                <legend className="label-mono mb-2 font-semibold">Your call</legend>
                {DECISIONS.map((d) => (
                  <label
                    key={d}
                    className={`cursor-pointer border-[3px] border-foreground p-2.5 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 ${decision === d ? "bg-foreground text-background shadow-none" : "bg-background shadow-brut-sm"}`}
                  >
                    <input
                      type="radio"
                      name="decision"
                      value={d}
                      checked={decision === d}
                      onChange={() => setDecision(d)}
                      className="sr-only"
                    />
                    <span className="block text-sm font-extrabold uppercase leading-tight">
                      {DECISION_LABELS[d]}
                    </span>
                    <span className="mt-1 block text-xs">{DECISION_HELP[d]}</span>
                  </label>
                ))}
              </fieldset>
              {decision === "temporary_exception" ? (
                <Field
                  label="Exception ends on"
                  hint={
                    a.hardExpiry
                      ? "A hard expiry has passed, so this is a new, dated exception on your authority. It returns as critical the day after it ends."
                      : `Must be after ${today}. The case returns to the queue when it ends.`
                  }
                >
                  <input
                    type="date"
                    className="gfield"
                    value={until}
                    min={addDays(today, 1)}
                    onChange={(e) => setUntil(e.target.value)}
                    required
                  />
                </Field>
              ) : null}
              <Field label="Rationale (required)">
                <textarea
                  className="gfield min-h-24"
                  value={rationale}
                  onChange={(e) => setRationale(e.target.value)}
                  placeholder="Why is this the right call? Future similar cases will cite this."
                  maxLength={1000}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" className="gbtn gbtn-primary">
                  Record decision
                </button>
                <p className="text-xs text-muted-foreground">
                  Recording a decision never changes access in any system.
                </p>
              </div>
            </form>
          )}
          {errors.length ? (
            <ul
              role="alert"
              className="mt-3 border-[3px] border-foreground p-2.5 text-sm font-semibold"
            >
              {errors.map((e) => (
                <li key={e}>✕ {e}</li>
              ))}
            </ul>
          ) : null}
        </section>

        <section>
          <SectionTitle
            index="05"
            aside={<span className="label-mono">{c.timeline.length} events</span>}
          >
            Evidence timeline
          </SectionTitle>
          <ol className="border-l-[3px] border-foreground">
            {c.timeline.map((e) => (
              <li
                key={e.id}
                id={`ev-${e.id}`}
                className="relative scroll-mt-4 py-2.5 pl-4 target:bg-paper-2"
              >
                <span
                  className={`absolute -left-[9px] top-4 size-[15px] border-[3px] border-foreground ${cited.has(e.id) ? "bg-foreground" : "bg-background"}`}
                  aria-hidden="true"
                />
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="label-mono font-semibold">
                    {fmtDay(e.at)} · {EVENT_LABELS[e.type]}
                  </span>
                  <span className="label-mono text-muted-foreground">
                    [{e.id}] · {e.actor}
                  </span>
                  {cited.has(e.id) ? <Tag solid>Cited</Tag> : null}
                  <SyncBadge sync={docSync.get(documentIdFor(e))} />
                </div>
                <p className="mt-1 text-sm">{describeEvent(e)}</p>
              </li>
            ))}
          </ol>
        </section>

        <section>
          <SectionTitle index="06">Audit history</SectionTitle>
          {c.timeline.filter((e) => e.type === "decision.recorded" || e.type === "case.reopened")
            .length === 0 ? (
            <p className="text-sm">No reviewer action on this case yet.</p>
          ) : (
            <ul className="space-y-2">
              {c.timeline.map((e) =>
                e.type === "decision.recorded" ? (
                  <li key={e.id} className="border-2 border-foreground p-2.5 text-sm">
                    <p className="label-mono">
                      {fmtStamp(e.at)} · {e.actor} · [{e.id}]
                    </p>
                    <p className="mt-1 font-extrabold uppercase">
                      {DECISION_LABELS[e.payload.decision]}
                      {e.payload.exceptionUntil ? ` until ${e.payload.exceptionUntil}` : ""}
                    </p>
                    <p>“{e.payload.rationale}”</p>
                    <p className="label-mono mt-1.5 text-muted-foreground">
                      Seen at the time: {e.payload.basis.riskLevel} · rules said{" "}
                      {DECISION_LABELS[e.payload.basis.baseline]} · memory said{" "}
                      {DECISION_LABELS[e.payload.basis.withMemory]}
                      {e.payload.basis.hardExpiry ? " · hard expiry" : ""}
                    </p>
                  </li>
                ) : e.type === "case.reopened" ? (
                  <li key={e.id} className="border-2 border-dashed border-foreground p-2.5 text-sm">
                    <p className="label-mono">
                      {fmtStamp(e.at)} · {e.actor} · [{e.id}]
                    </p>
                    <p className="mt-1 font-extrabold uppercase">Reopened</p>
                    <p>“{e.payload.reason}”</p>
                  </li>
                ) : null,
              )}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function RemoteList({
  title,
  items,
  localIds,
  ledgerDocs,
  empty,
}: {
  title: string;
  items: RemoteMemory[];
  localIds: Set<string>;
  /** Document ids of the ledger as applied on the review date. Only these are linked. */
  ledgerDocs: Set<string>;
  empty: string;
}) {
  return (
    <div className="mt-3 border-t-2 border-foreground pt-2">
      <p className="label-mono font-semibold">
        {title} ({items.length})
      </p>
      {items.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="mt-1.5 space-y-1.5">
          {items.map((r) => {
            const local = eventIdFromDocumentId(r.documentId);
            return (
              <li key={r.id} className="border-2 border-foreground p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag solid>Remote ✓ confirmed</Tag>
                  {r.type ? <Tag>{r.type}</Tag> : null}
                  {local ? (
                    !ledgerDocs.has(r.documentId ?? "") ? (
                      <span className="label-mono" data-testid="remote-unmatched">
                        not in this ledger on the review date
                      </span>
                    ) : localIds.has(local) ? (
                      <a href={`#ev-${local}`} className="label-mono underline underline-offset-2">
                        ↔ this case [{local}]
                      </a>
                    ) : (
                      <span className="label-mono">↔ ledger [{local}]</span>
                    )
                  ) : null}
                </div>
                <p className="mt-1">{r.text}</p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
