import type { AdviceEvidence, SourceCheck, Support } from "@/lib/ghost/advice-evidence";
import { DECISION_LABELS } from "@/lib/ghost/types";

import { Tag } from "./bits";

const SUPPORT_TAG: Record<Support, string> = {
  supported: "Relevant support ✓",
  conflicting: "Cited decisions conflict · no support",
  contradicted: "Cited decision disagrees · no support",
  not_applicable: "Cited, does not apply · no support",
  recalled_only: "Recall only · not cited",
  none: "No verified reviewer decision",
};

function Mark({ ok, children }: { ok: boolean | null; children: string }) {
  return (
    <span
      className={`label-mono border-2 border-foreground px-1 py-0.5 ${ok ? "bg-foreground text-background" : "border-dashed"}`}
    >
      {ok === null ? "–" : ok ? "✓" : "✕"} {children}
    </span>
  );
}

function Checked({ s }: { s: SourceCheck }) {
  const d = s.decision;
  return (
    <li
      className="border-l-[3px] border-foreground pl-2 [overflow-wrap:anywhere]"
      data-testid="advice-source"
      data-applicable={s.applicable}
      data-agrees={String(s.agrees)}
    >
      <p>
        <strong className="font-mono">[{d.id}]</strong> {d.payload.grantId}:{" "}
        {DECISION_LABELS[d.payload.decision]}
        {d.payload.exceptionUntil ? ` until ${d.payload.exceptionUntil}` : ""}, reviewer {d.actor},
        “{d.payload.rationale}”
      </p>
      <p className="mt-1 flex flex-wrap gap-1.5">
        <Mark ok>Source · ledger decision</Mark>
        <Mark ok={s.applicable}>
          {s.applicable ? `Applies · ${Math.round(s.similarity * 100)}% match` : "Does not apply"}
        </Mark>
        <Mark ok={s.applicable ? s.agrees : null}>
          {!s.applicable
            ? "Action not compared"
            : s.agrees === false
              ? "Different action"
              : "Same action"}
        </Mark>
      </p>
      {s.notApplicable ? <p className="mt-1 text-xs">Why not: {s.notApplicable}.</p> : null}
    </li>
  );
}

/**
 * What a Hindsight answer is credited with. The model's action, the final action and the
 * rule-only answer are shown apart; each cited decision is checked for identity, applicability
 * and action; the model's wording is tucked away and labelled.
 */
export function AdviceSummary({ evidence, text }: { evidence: AdviceEvidence; text: string }) {
  const [first, ...lines] = evidence.summary;
  // Lines for the cited decisions are rendered as checked sources instead.
  const rest = lines.slice(evidence.citedDecisions.length);
  const name = (r: AdviceEvidence["finalAction"]) =>
    r ? DECISION_LABELS[r] : "No structured answer";
  return (
    <div
      className="space-y-2"
      data-testid="advice-evidence"
      data-support={evidence.support}
      data-final={evidence.finalAction ?? "none"}
    >
      <dl className="grid gap-x-3 gap-y-1 border-2 border-foreground p-2 text-xs sm:grid-cols-3">
        <div>
          <dt className="label-mono">Rules only</dt>
          <dd className="font-semibold">{DECISION_LABELS[evidence.baseline]}</dd>
        </div>
        <div>
          <dt className="label-mono">Model’s own action</dt>
          <dd className="font-semibold" data-testid="advice-model-action">
            {name(evidence.modelAction)}
          </dd>
        </div>
        <div>
          <dt className="label-mono">Final action</dt>
          <dd className="font-extrabold uppercase" data-testid="advice-final-action">
            {name(evidence.finalAction)}
          </dd>
        </div>
      </dl>
      {evidence.hardExpiryOverride ? (
        <p data-testid="advice-override">
          <Tag solid>Model overruled by hard expiry</Tag>
        </p>
      ) : null}
      <p>
        <Tag
          solid={evidence.support === "supported"}
          className={evidence.support === "supported" ? "" : "border-dashed"}
        >
          {SUPPORT_TAG[evidence.support]}
        </Tag>
      </p>
      <p className="font-semibold">{first}</p>
      {evidence.citedDecisions.length > 0 ? (
        <ul className="space-y-2">
          {evidence.citedDecisions.map((s) => (
            <Checked key={s.documentId} s={s} />
          ))}
        </ul>
      ) : null}
      {rest.length > 0 ? (
        <ul className="space-y-1.5">
          {rest.map((line) => (
            <li
              key={line}
              className="border-l-[3px] border-foreground pl-2 [overflow-wrap:anywhere]"
            >
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {text ? (
        <details className="border-2 border-dashed border-foreground p-2 text-xs">
          <summary className="label-mono cursor-pointer font-semibold">
            Model’s own wording · unverified, not evidence
          </summary>
          <p className="mt-2">
            Written by the model. Only the checked records above are compared with this ledger; do
            not rely on any decision this text mentions that is not listed there.
          </p>
          <p className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap" data-testid="advice-prose">
            {text}
          </p>
        </details>
      ) : null}
    </div>
  );
}
