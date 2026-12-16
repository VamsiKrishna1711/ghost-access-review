import { Link } from "@tanstack/react-router";
import { useMemo, useState, type ReactNode } from "react";

import { AdviceSummary } from "@/components/ghost/AdviceSummary";
import { RecLabel, SyncBadge, Tag, fmtDay, fmtStamp } from "@/components/ghost/bits";
import type { DocSync, SyncState } from "@/lib/ghost/freshness";
import { documentIdFor } from "@/lib/ghost/memory-docs";
import { PROOF, buildProof, type Proof } from "@/lib/ghost/proof";
import { SIGNAL_LABELS } from "@/lib/ghost/risk";
import type { CaseRow, Workspace } from "@/lib/ghost/store";
import { DECISION_LABELS } from "@/lib/ghost/types";
import type { RemoteMemory } from "@/lib/memory-contract";

type Props = {
  ws: Workspace;
  sync: SyncState;
  docSync: Map<string, DocSync>;
  /** Cloud is configured, opted in and unlocked, and no other call is running. */
  canAsk: boolean;
  asking: boolean;
  onAsk: (grantId: string) => void;
  /** Why Ask is disabled and the one control that fixes it. Null when nothing is in the way. */
  blocker: AskBlocker | null;
};

export type AskBlocker = { text: string; label: string; targetId: string };

/** Scrolls to the control that unblocks Ask Hindsight and puts the keyboard focus on it. */
function goTo(targetId: string) {
  const el = document.getElementById(targetId);
  if (!el) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
  el.focus({ preventScroll: true });
}

/** The judge moment. Demo ledger only; every value is derived live, nothing is scripted. */
export function ProveMemory({ ws, sync, docSync, canAsk, asking, onAsk, blocker }: Props) {
  const result = useMemo(() => buildProof(ws, sync), [ws, sync]);
  const [loadedAt] = useState(() => new Date().toISOString());

  return (
    <section
      id="prove"
      data-testid="prove-memory"
      aria-labelledby="prove-title"
      className="mt-10 scroll-mt-24 border-[3px] border-foreground shadow-[8px_8px_0_0_var(--color-foreground)]"
    >
      <header className="scene-floor px-4 py-6 text-background sm:px-6 sm:py-8">
        <p className="label-mono inline-block bg-foreground px-1">
          Judge moment · computed live from this ledger · nothing scripted
        </p>
        <h2
          id="prove-title"
          className="display mt-3 inline-block bg-foreground pr-3 text-[clamp(2.75rem,9vw,6.5rem)] leading-[0.88]"
        >
          Prove the memory.
        </h2>
        <p className="mt-4 max-w-2xl bg-foreground text-base font-semibold leading-snug sm:text-lg">
          One human decision on {PROOF.TEACHER}. Watch {PROOF.TARGET} change. Reload: it still cites
          that decision. Then try to soften a hard expiry, and fail.
        </p>
        <p className="label-mono mt-4 inline-block bg-foreground px-1" data-testid="prove-stamp">
          Ledger {ws.fingerprint} · page loaded {loadedAt.slice(11, 19)} UTC
        </p>
      </header>

      {result.ok ? (
        <Body
          proof={result.proof}
          sync={sync}
          docSync={docSync}
          canAsk={canAsk}
          asking={asking}
          onAsk={onAsk}
          blocker={blocker}
        />
      ) : (
        <div className="p-4 sm:p-6" data-testid="prove-unavailable">
          <p className="text-xl font-black uppercase tracking-tight">
            This ledger has no {result.missing.join(" or ")}.
          </p>
          <p className="mt-2 max-w-2xl text-sm">
            The proof uses two demo cases with the same pattern. They are not in the ledger that is
            loaded now, so nothing is shown rather than something made up. Reset the demo ledger in
            Settings to bring them back.
          </p>
          <Link to="/settings" className="gbtn gbtn-sm mt-4">
            Open Settings
          </Link>
        </div>
      )}
    </section>
  );
}

function Step({
  n,
  verb,
  grantId,
  row,
  children,
}: {
  n: string;
  verb: string;
  grantId: string;
  row: CaseRow | null;
  children: ReactNode;
}) {
  return (
    <div
      className="min-w-0 border-foreground p-4 sm:p-5 max-lg:[&:not(:last-child)]:border-b-[3px] lg:[&:not(:last-child)]:border-r-[3px]"
      data-testid={`prove-step-${n}`}
    >
      <p className="flex items-baseline gap-2">
        <span className="display text-5xl leading-none">{n}</span>
        <span className="text-lg font-black uppercase tracking-tight">{verb}</span>
        <span className="label-mono ml-auto font-semibold">{grantId}</span>
      </p>
      {row ? (
        <p className="label-mono mt-2 truncate">
          {row.c.personName} · {row.c.privilege} · {row.c.resource}
        </p>
      ) : null}
      <div className="mt-4 space-y-3 text-sm">{children}</div>
    </div>
  );
}

function Big({ label, children, solid }: { label: string; children: ReactNode; solid?: boolean }) {
  return (
    <div
      className={`min-w-0 border-[3px] border-foreground p-3 ${solid ? "bg-foreground text-background" : ""}`}
    >
      <p className="label-mono">{label}</p>
      <p className="display mt-2 text-[clamp(1.75rem,3vw,2.5rem)] uppercase leading-[0.95] [overflow-wrap:anywhere]">
        {children}
      </p>
    </div>
  );
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

function Body({
  proof,
  sync,
  docSync,
  canAsk,
  asking,
  onAsk,
  blocker,
}: { proof: Proof } & Omit<Props, "ws">) {
  const { teacher, target, teacherDecisions, before, after, cited, contrast, remote } = proof;
  const latest = teacherDecisions[teacherDecisions.length - 1];
  const taught = latest !== undefined;
  const reasons = target.a.signals.filter((s) => !s.mitigating).map((s) => SIGNAL_LABELS[s.code]);
  const advice = "advice" in remote ? remote.advice : null;

  return (
    <>
      <div className="grid lg:grid-cols-3">
        <Step n="01" verb="Teach" grantId={PROOF.TEACHER} row={teacher}>
          {latest ? (
            <div data-testid="prove-teacher-decision">
              <p className="label-mono">
                Decision [{latest.id}] · {fmtDay(latest.at)} · {latest.actor}
              </p>
              <p className="mt-1 text-xl font-black uppercase leading-tight tracking-tight">
                {DECISION_LABELS[latest.payload.decision]}
                {latest.payload.exceptionUntil ? ` until ${latest.payload.exceptionUntil}` : ""}
              </p>
              <p className="mt-1">“{latest.payload.rationale}”</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <SyncBadge sync={docSync.get(documentIdFor(latest))} />
                <span className="label-mono">{documentIdFor(latest)}</span>
              </div>
              {teacher.c.status === "open" ? (
                <p className="mt-2 text-xs" data-testid="prove-teacher-inactive">
                  <strong>No longer standing.</strong> {PROOF.TEACHER} was reopened after this
                  decision. It stays in the ledger history, but it has no vote until a new decision
                  is recorded.
                </p>
              ) : teacherDecisions.length > 1 ? (
                <p className="mt-2 text-xs">
                  {teacherDecisions.length - 1} earlier decision
                  {teacherDecisions.length === 2 ? "" : "s"} on {PROOF.TEACHER} stay
                  {teacherDecisions.length === 2 ? "s" : ""} in the history without a vote. Only
                  this latest one counts.
                </p>
              ) : null}
            </div>
          ) : (
            <p>
              <strong>No human decision yet.</strong> Open the case and record one in your own
              words. Whatever you decide is what {PROOF.TARGET} will follow; a temporary exception
              shows the clearest change from the rule-only answer.
            </p>
          )}
          <Link
            to="/"
            search={{ case: PROOF.TEACHER, show: "all" }}
            className={`gbtn gbtn-sm ${taught ? "" : "gbtn-primary"}`}
          >
            {taught ? `Open ${PROOF.TEACHER}` : `Decide ${PROOF.TEACHER} →`}
          </Link>
        </Step>

        <Step n="02" verb="Watch" grantId={PROOF.TARGET} row={target}>
          <div className="grid items-stretch gap-2 sm:max-lg:grid-cols-2">
            <Big label={taught ? `Local · without ${PROOF.TEACHER}` : "Now · rules only"}>
              <span data-testid="prove-before">{DECISION_LABELS[before.recommendation]}</span>
            </Big>
            {taught ? (
              <Big label={`→ Local · with ${PROOF.TEACHER}`} solid>
                <span data-testid="prove-after">{DECISION_LABELS[after.recommendation]}</span>
              </Big>
            ) : (
              <div className="hatch grid min-h-20 place-items-center border-[3px] border-dashed border-foreground p-3">
                <p className="label-mono bg-background px-1 text-center" data-testid="prove-after">
                  Waiting for step 01
                </p>
              </div>
            )}
          </div>
          {taught ? (
            cited ? (
              <div data-testid="prove-local-citation">
                <Tag solid={proof.changed}>
                  {proof.changed ? "Changed by memory" : "Memory agrees with the rules"}
                </Tag>
                <p className="mt-2">
                  Cites decision <strong className="font-mono">[{cited.precedent.eventId}]</strong>{" "}
                  on {PROOF.TEACHER} ({pct(cited.similarity)} similar): “{cited.precedent.rationale}
                  ”
                </p>
                <p className="mt-1 text-xs">
                  Local comparison: the same fixed rules, run in this browser with and without the{" "}
                  {PROOF.TEACHER} decision. No AI is involved in these two boxes.
                </p>
                {after.suggestedExceptionDays ? (
                  <p className="label-mono mt-1">
                    Suggested length: {after.suggestedExceptionDays} days
                  </p>
                ) : null}
              </div>
            ) : (
              <p data-testid="prove-local-citation">
                <strong>Not applied.</strong> No standing {PROOF.TEACHER} decision matches this case
                right now (reopened, replaced, past its end date, or not on the same resource and
                privilege), so no citation is shown. {after.explanation}
              </p>
            )
          ) : (
            <p>{after.explanation}</p>
          )}
          <div className="flex flex-wrap gap-3">
            <Link to="/" search={{ case: PROOF.TARGET, show: "all" }} className="gbtn gbtn-sm">
              Open {PROOF.TARGET}
            </Link>
            <button type="button" className="gbtn gbtn-sm" onClick={() => window.location.reload()}>
              ↻ Reload page
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            Reload reads the ledger back from this browser’s storage. The same decision ID should
            still be cited.
          </p>
        </Step>

        <Step n="03" verb="Limit" grantId={contrast?.c.grantId ?? "—"} row={contrast}>
          {contrast ? (
            <div data-testid="prove-contrast">
              <div className="grid gap-2 sm:max-lg:grid-cols-2">
                <Big label="Rules only">{DECISION_LABELS[contrast.a.baseline]}</Big>
                <Big label="→ With memory" solid>
                  <span data-testid="prove-contrast-rec">
                    {DECISION_LABELS[contrast.m.recommendation]}
                  </span>
                </Big>
              </div>
              <p className="mt-3">
                <Tag solid>Hard expiry passed</Tag>
                {contrast.c.expiresAt ? (
                  <span className="label-mono ml-2">expired {contrast.c.expiresAt}</span>
                ) : null}
              </p>
              <p className="mt-2">
                {contrast.m.blockedByHardExpiry ? (
                  <>
                    <strong>
                      Past preference “{DECISION_LABELS[contrast.m.blockedByHardExpiry]}” was not
                      applied.
                    </strong>{" "}
                    Found in {contrast.m.matches.map((x) => `[${x.precedent.eventId}]`).join(" ")},
                    and refused: memory never overrides a hard expiry.
                  </>
                ) : contrast.m.matches.length > 0 ? (
                  contrast.m.explanation
                ) : (
                  <>
                    No similar past decision exists yet, and none could change this.{" "}
                    {contrast.c.grantId === PROOF.CONTRAST
                      ? "To test it, record a softer decision on GA-1001 (same pattern) and come back: this stays removal."
                      : "Any softer precedent would be refused."}
                  </>
                )}
              </p>
              <Link
                to="/"
                search={{ case: contrast.c.grantId, show: "all" }}
                className="gbtn gbtn-sm mt-3"
              >
                Open {contrast.c.grantId}
              </Link>
            </div>
          ) : (
            <p data-testid="prove-contrast">
              No case in this ledger is past a hard expiry on the current review date, so there is
              nothing to contrast.
            </p>
          )}
        </Step>
      </div>

      <div className="border-t-[3px] border-foreground">
        <p className="label-mono border-b-[3px] border-foreground px-4 py-2 font-semibold sm:px-5">
          Four sources for {PROOF.TARGET}, kept apart
        </p>
        <div className="grid sm:grid-cols-2 xl:grid-cols-4">
          <Source n="A" title="Rules baseline" tag={<Tag>Deterministic</Tag>} testId="src-rules">
            <p className="text-lg leading-tight">
              <RecLabel rec={target.a.baseline} />
            </p>
            <p>
              {reasons.length > 0
                ? `Flagged for: ${reasons.join(", ")}.`
                : "Nothing is flagged on the current review date."}
            </p>
          </Source>

          <Source
            n="B"
            title="Local precedent"
            tag={<Tag className="border-dashed">Local · this browser</Tag>}
            testId="src-local"
          >
            <p className="text-lg leading-tight">
              <RecLabel rec={after.recommendation} />
            </p>
            <p>
              {after.matches.length > 0
                ? `Cites ${after.matches.map((m) => `[${m.precedent.eventId}]`).join(" ")}.`
                : "No similar decision in this ledger yet."}
            </p>
          </Source>

          <Source n="C" title="Hindsight Recall" tag={<Tag solid>Remote</Tag>} testId="src-recall">
            {advice && "recallHits" in remote ? (
              <>
                <p className="text-lg font-extrabold uppercase leading-tight tracking-tight">
                  {advice.recalled.length} returned · {remote.recallHits.length} from{" "}
                  {PROOF.TEACHER}’s decision
                </p>
                {advice.recalled.length === 0 ? (
                  <p>Recall returned nothing. The documents may still be indexing.</p>
                ) : (
                  <MemoryList items={remote.recallHits} empty="None of them is that decision." />
                )}
              </>
            ) : (
              <RemoteEmpty remote={remote} what="Recall" bank={sync.bankId} />
            )}
          </Source>

          <Source
            n="D"
            title="Hindsight Reflect"
            tag={<Tag solid>Remote</Tag>}
            testId="src-reflect"
          >
            {advice && "citation" in remote ? (
              <>
                <p className="text-lg leading-tight">
                  {remote.evidence.finalAction ? (
                    <RecLabel rec={remote.evidence.finalAction} />
                  ) : (
                    <span className="font-extrabold uppercase">No structured answer</span>
                  )}
                </p>
                <p className="label-mono">
                  bank {advice.bankId} · {fmtStamp(advice.generatedAt)} · {advice.citations.length}{" "}
                  cited
                </p>
                <AdviceSummary evidence={remote.evidence} text={advice.text} />
                {remote.citation ? (
                  <div data-testid="remote-citation">
                    <p className="flex flex-wrap gap-1.5">
                      <Tag solid>Teacher decision cited ✓</Tag>
                      {remote.citation.check.applicable && remote.citation.check.agrees ? (
                        <Tag solid>Relevant support ✓</Tag>
                      ) : (
                        <Tag className="border-dashed">Not support for this answer</Tag>
                      )}
                    </p>
                    <p className="mt-1.5">
                      Reflect lists document{" "}
                      <strong className="font-mono">{remote.citation.memory.documentId}</strong> as
                      a source: decision [{remote.citation.decision.id}] on {PROOF.TEACHER}, “
                      {remote.citation.decision.payload.rationale}”
                    </p>
                    <p className="mt-1 text-xs">
                      {remote.citation.check.applicable
                        ? remote.citation.check.agrees
                          ? "That decision still stands, matches this case under the local rules and chose the final action."
                          : "That decision applies to this case but chose a different action than the final answer."
                        : `It does not count as support: ${remote.citation.check.notApplicable}.`}{" "}
                      A citation is a listed source, not proof that it caused the answer.
                    </p>
                    <p className="mt-1 text-xs">Memory text: {remote.citation.memory.text}</p>
                  </div>
                ) : (
                  <p data-testid="remote-no-citation">
                    <strong>No remote citation is claimed.</strong>{" "}
                    {!taught
                      ? `${PROOF.TEACHER} has no reviewer decision on this review date, so there is nothing for Reflect to cite. If its wording mentions a past decision, that is unsupported. Record a decision on ${PROOF.TEACHER}, sync, wait for “Remote ✓ confirmed”, then ask again.`
                      : remote.state === "recalled_only"
                        ? `Recall found the ${PROOF.TEACHER} decision, but Reflect did not list it as a source. Recall alone is never counted as support.`
                        : `Reflect did not list a ${PROOF.TEACHER} decision document as a source.`}
                  </p>
                )}
              </>
            ) : (
              <RemoteEmpty remote={remote} what="Reflect" bank={sync.bankId} />
            )}
            <button
              type="button"
              className="gbtn gbtn-sm"
              disabled={!canAsk}
              onClick={() => onAsk(PROOF.TARGET)}
            >
              {asking
                ? "Asking Hindsight…"
                : advice
                  ? "Ask Hindsight again"
                  : `Ask Hindsight about ${PROOF.TARGET}`}
            </button>
            {!canAsk && !asking && blocker ? (
              <div className="border-2 border-foreground p-2 text-xs" data-testid="ask-next-step">
                <p>
                  <span className="label-mono font-semibold">Next step · </span>
                  {blocker.text}
                </p>
                <button
                  type="button"
                  className="mt-1.5 font-semibold underline underline-offset-2"
                  onClick={() => goTo(blocker.targetId)}
                >
                  {blocker.label} ↓
                </button>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">Nothing is sent until you press Ask.</p>
          </Source>
        </div>
      </div>
    </>
  );
}

function Source({
  n,
  title,
  tag,
  testId,
  children,
}: {
  n: string;
  title: string;
  tag: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="min-w-0 border-foreground p-4 max-sm:[&:not(:last-child)]:border-b-[3px] sm:max-xl:odd:border-r-[3px] sm:max-xl:[&:nth-child(-n+2)]:border-b-[3px] xl:[&:not(:last-child)]:border-r-[3px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-baseline gap-2 font-black uppercase tracking-tight">
          <span className="label-mono">{n}</span>
          {title}
        </h3>
        {tag}
      </div>
      <div className="mt-3 space-y-2 text-sm">{children}</div>
    </div>
  );
}

function RemoteEmpty({
  remote,
  what,
  bank,
}: {
  remote: Proof["remote"];
  what: string;
  bank: string | null;
}) {
  return (
    <div data-testid={`remote-empty-${what.toLowerCase()}`}>
      <p className="text-lg font-extrabold uppercase leading-tight tracking-tight">Not run</p>
      <p className="mt-2">
        {remote.state === "off"
          ? `Cloud sync is off, so ${what} has not been asked and nothing is shown.`
          : remote.state === "no_answer" && remote.discarded
            ? "An earlier answer was discarded because the ledger, review date or bank changed since. Ask again."
            : `No ${what} result yet for ${PROOF.TARGET}${bank ? ` in bank ${bank}` : ""}.`}
      </p>
    </div>
  );
}

function MemoryList({ items, empty }: { items: RemoteMemory[]; empty: string }) {
  if (items.length === 0) return <p>{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {items.slice(0, 3).map((m) => (
        <li key={m.id} className="border-2 border-foreground p-2">
          <p className="label-mono font-semibold">{m.documentId}</p>
          <p className="mt-1 text-xs">{m.text}</p>
        </li>
      ))}
    </ul>
  );
}
