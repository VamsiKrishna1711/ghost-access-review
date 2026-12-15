import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";

import { RiskBadge, Tag } from "@/components/ghost/bits";
import { downloadText } from "@/lib/ghost/download";
import {
  SAVINGS_NOTE_LABELS,
  STATUS_LABELS,
  buildReport,
  formatInr,
  reportCsv,
} from "@/lib/ghost/report";
import { useWorkspace } from "@/lib/ghost/store";
import { DECISIONS, DECISION_LABELS, RISK_LEVELS } from "@/lib/ghost/types";

const META = "Print-ready access review report with decisions, evidence and next actions.";

export const Route = createFileRoute("/report")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Report — Ghost Access" },
      { name: "description", content: META },
      { property: "og:title", content: "Report — Ghost Access" },
      { property: "og:description", content: META },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ReportPage,
});

function ReportPage() {
  const ws = useWorkspace();
  const report = useMemo(() => buildReport(ws, new Date()), [ws]);
  const { scope, counts, savings } = report;
  const listed = report.rows.filter((r) => r.status !== "no_finding");
  const stamp = scope.generatedAt.slice(0, 16).replace("T", " ");

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8 print:max-w-none print:p-0">
      <div className="flex flex-wrap items-end justify-between gap-4 print:hidden">
        <div>
          <p className="label-mono">Report · built from the ledger on screen</p>
          <h1 className="display mt-4 text-[clamp(4rem,13vw,9rem)]">Report.</h1>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="gbtn gbtn-primary" onClick={() => window.print()}>
            Print / save as PDF
          </button>
          <button
            type="button"
            className="gbtn"
            onClick={() =>
              downloadText(
                `ghost-access-results-${scope.reviewDate}.csv`,
                reportCsv(report),
                "text/csv;charset=utf-8",
              )
            }
          >
            Download results CSV
          </button>
        </div>
      </div>
      <p className="mt-3 max-w-2xl text-sm print:hidden">
        “Print / save as PDF” opens your browser’s print window; choose “Save as PDF” there. The CSV
        has one row per grant and opens safely in a spreadsheet.
      </p>

      <article
        data-testid="report"
        className="mt-8 border-[3px] border-foreground p-5 print:mt-0 print:border-0 print:p-0"
      >
        <header className="border-b-[3px] border-foreground pb-4">
          <p className="label-mono">Ghost Access · access review report</p>
          <h2 className="mt-2 text-3xl font-black uppercase leading-none tracking-tighter sm:text-4xl">
            {scope.kind === "pilot" ? "Pilot access review" : "Demo access review"}
          </h2>
          <p className="mt-2 text-sm font-semibold">{scope.label}</p>
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            {[
              ["Source file", scope.sourceFile ?? "None (built-in demo data)"],
              ["Snapshot loaded", scope.importedAt ? scope.importedAt.slice(0, 10) : "—"],
              ["Review date", scope.reviewDate],
              ["Report generated", `${stamp} UTC`],
              ["Grants in scope", String(scope.grants)],
              ["People · resources", `${scope.people} · ${scope.resources}`],
              [
                "Grant dates",
                scope.earliestGrant ? `${scope.earliestGrant} to ${scope.latestGrant}` : "—",
              ],
              ["Reviewer · ledger events", `${scope.reviewer} · ${scope.ledgerEvents}`],
            ].map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="label-mono text-muted-foreground">{k}</dt>
                <dd className="break-words font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        </header>

        <section className="mt-5 break-inside-avoid">
          <h3 className="label-mono font-semibold">Status of {scope.grants} grants</h3>
          <div className="mt-2 grid grid-cols-3 border-[3px] border-foreground">
            {(
              [
                ["pending", counts.pending, "Pending review"],
                ["decided", counts.decided, "Decided"],
                ["no-finding", counts.noFinding, "No finding"],
              ] as const
            ).map(([k, n, label]) => (
              <div key={k} className="border-r-[3px] border-foreground p-3 last:border-r-0">
                <p className="display text-5xl" data-testid={`report-${k}`}>
                  {n}
                </p>
                <p className="label-mono mt-2">{label}</p>
              </div>
            ))}
          </div>
          <p className="label-mono mt-2">
            Risk: {RISK_LEVELS.map((l) => `${counts.byLevel[l]} ${l}`).join(" · ")} ·{" "}
            {counts.pastHardExpiry} past a hard expiry
          </p>
          <p className="label-mono mt-1">
            Decisions:{" "}
            {DECISIONS.map((d) => `${counts.byDecision[d]} ${DECISION_LABELS[d]}`).join(" · ")}
          </p>
        </section>

        <section className="mt-5 break-inside-avoid border-[3px] border-dashed border-foreground p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <h3 className="text-lg font-black uppercase tracking-tight">
              Potential monthly licence savings
            </h3>
            <Tag solid>Potential · not realized</Tag>
          </div>
          <p className="display mt-2 text-5xl" data-testid="savings-subtotal">
            {formatInr(savings.subtotalInr)}
          </p>
          <p className="mt-1 text-sm font-semibold">
            per month, from {savings.seatsCounted} seat{savings.seatsCounted === 1 ? "" : "s"}{" "}
            recommended for removal. A subtotal of what the file states, not a forecast.
          </p>
          <p className="label-mono mt-2" data-testid="savings-coverage">
            Coverage: {savings.removalGrantsPriced} of {savings.removalGrants} grants recommended
            for removal have a seat cost · {savings.grantsPriced} of {savings.grantsTotal} grants in
            scope have a seat cost · {savings.seatsNotPriced} seat
            {savings.seatsNotPriced === 1 ? "" : "s"} without a cost add ₹0 ·{" "}
            {savings.seatsOtherAccessRemains} not counted because other access remains
            {savings.seatsWithDifferingCosts
              ? ` · ${savings.seatsWithDifferingCosts} with differing costs (highest used)`
              : ""}
          </p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
            {savings.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </section>

        <section className="mt-6">
          <h3 className="label-mono break-after-avoid font-semibold">
            Findings and decisions ({listed.length}) · {counts.noFinding} grants with no finding are
            in the results CSV
          </h3>
          {listed.length === 0 ? (
            <p className="mt-2 text-sm">No grant in scope is flagged or decided.</p>
          ) : (
            <div className="mt-2 overflow-x-auto print:overflow-visible">
              <table className="report-table w-full min-w-[900px] border-collapse border-[3px] border-foreground text-left text-xs print:min-w-0">
                <thead className="bg-foreground text-background">
                  <tr>
                    {[
                      "Grant · person",
                      "Access",
                      "Risk · status",
                      "Reason · evidence ids",
                      "Decision · rationale",
                      "Next action",
                      "Seat cost / month",
                    ].map((h) => (
                      <th key={h} scope="col" className="label-mono px-2 py-1.5 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {listed.map((r) => (
                    <tr key={r.grantId} className="border-t-2 border-foreground align-top">
                      <td className="px-2 py-1.5">
                        <p className="font-mono font-semibold">{r.grantId}</p>
                        <p className="font-semibold">{r.personName}</p>
                        <p className="label-mono text-muted-foreground">{r.personId}</p>
                      </td>
                      <td className="px-2 py-1.5">
                        <p className="break-all font-mono font-semibold">{r.resource}</p>
                        <p className="label-mono">{r.privilege}</p>
                        <p className="label-mono">
                          granted {r.grantedOn}
                          <br />
                          {r.expiresOn ? `expires ${r.expiresOn}` : "no expiry"}
                          <br />
                          {r.lastUsedOn ? `used ${r.lastUsedOn}` : "no use recorded"}
                        </p>
                      </td>
                      <td className="px-2 py-1.5">
                        <RiskBadge level={r.level} />
                        <p className="label-mono mt-1">score {r.score}</p>
                        <p className="mt-1 font-extrabold uppercase">{STATUS_LABELS[r.status]}</p>
                      </td>
                      <td className="px-2 py-1.5">
                        {r.reasons.map((x) => (
                          <p key={x}>{x}</p>
                        ))}
                        <p className="label-mono mt-1 break-all text-muted-foreground">
                          {r.evidenceIds.map((id) => `[${id}]`).join(" ")}
                        </p>
                        <p className="label-mono mt-1">Rules: {r.ruleRecommendation}</p>
                      </td>
                      <td className="px-2 py-1.5">
                        {r.decision ? (
                          <>
                            <p className="font-extrabold uppercase">
                              {DECISION_LABELS[r.decision]}
                              {r.exceptionUntil ? ` until ${r.exceptionUntil}` : ""}
                            </p>
                            <p className="label-mono">
                              {r.decidedOn} · {r.reviewer}
                            </p>
                            <p className="mt-1">“{r.rationale}”</p>
                          </>
                        ) : (
                          <p className="text-muted-foreground">No decision yet</p>
                        )}
                      </td>
                      <td className="px-2 py-1.5">{r.nextAction}</td>
                      <td className="px-2 py-1.5">
                        <p className="font-mono font-semibold">
                          {r.monthlySeatCostInr === null ? "—" : formatInr(r.monthlySeatCostInr)}
                        </p>
                        {r.savingsNote ? (
                          <p className="label-mono mt-1">{SAVINGS_NOTE_LABELS[r.savingsNote]}</p>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <footer className="mt-6 break-inside-avoid border-t-[3px] border-foreground pt-3 text-xs">
          <p>
            Ghost Access advises a human reviewer. It has not granted, removed or changed any
            access, and it has not cancelled any licence. Risk levels come from fixed, dated rules
            applied to the ledger on the review date above.
            {scope.kind === "demo"
              ? " All people, systems and grants in this report are invented."
              : ""}
          </p>
          <div className="mt-6 hidden grid-cols-2 gap-8 print:grid">
            <p className="border-t-2 border-foreground pt-1">Reviewed by (name, signature)</p>
            <p className="border-t-2 border-foreground pt-1">Owner sign-off (name, date)</p>
          </div>
        </footer>
      </article>

      <p className="mt-6 text-sm print:hidden">
        <Link to="/" className="underline underline-offset-2">
          Back to the review queue
        </Link>
        {" · "}
        <Link to="/pilot" className="underline underline-offset-2">
          Review a CSV
        </Link>
      </p>
    </div>
  );
}
