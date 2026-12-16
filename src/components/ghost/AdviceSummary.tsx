import type { AdviceEvidence } from "@/lib/ghost/advice-evidence";

import { Tag } from "./bits";

/**
 * What a Hindsight answer is credited with. Only matched document ids and the ledger's own
 * decision records are shown as evidence; the model's wording is tucked away and labelled.
 */
export function AdviceSummary({ evidence, text }: { evidence: AdviceEvidence; text: string }) {
  const [first, ...rest] = evidence.summary;
  return (
    <div className="space-y-2" data-testid="advice-evidence" data-precedent={evidence.precedent}>
      <p>
        {evidence.precedent === "verified" ? (
          <Tag solid>Reviewer decision verified ✓</Tag>
        ) : evidence.precedent === "recalled_only" ? (
          <Tag className="border-dashed">Recall only · not cited</Tag>
        ) : (
          <Tag className="border-dashed">No verified reviewer decision</Tag>
        )}
      </p>
      <p className="font-semibold">{first}</p>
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
            Written by the model. Only the matched records above are checked against this ledger; do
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
