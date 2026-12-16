# Band QA review: findings, reproduction, fixes, limits

## What the review was

- A participant ran a review in **Band Desktop** and supplied its output, titled
  **"Ghost Access — Band QA"**, to the build.
- Band reviewed **excerpts of the code at commit `c084b48` only**. It did not see the whole
  repository.
- **Band ran no tests and made no cloud calls.** Its findings are from reading code.
- The Band output itself is **not stored in this repository**. This page records the points
  that reached the build through the participant's brief. Where a point may be the
  participant's own addition rather than Band's wording, it is listed as "from the review
  brief". Attach the original output as evidence (see `docs/band-ai-checklist.md`).
- No screenshot, recording or reviewer name is recorded here, because none was given.

## Findings and what was done

| #   | Finding (from the review brief)                                                                                                                                                                                                                                                                       | Reproduced?                                                                                                                                                                                                                 | Fix in this pass                                                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **False support.** Any cited decision document of the ledger made an answer "verified". A GA-1003 decision (gcp-atlas-staging, recommend removal) cited for GA-1011 (aws-billing-console) with answer "temporary exception" over a rule-only "escalate" gave `verified`, `unsupportedChange = false`. | Yes, by the participant on `c084b48`. Here: regression test `band-qa.test.ts`, "reproduced bug". It was not run against the old code in this pass; the old outcome follows from the old rule (any ledger decision counted). | `verifyAdvice` now asks three separate questions of each cited source: identity, applicability, action agreement (below). The same case now gives `not_applicable`, `unsupportedChange = true`.                                                                                                                |
| 2   | `verifyAdvice` took a loose baseline; `remoteProof` took the teacher decisions as a parameter and, when called directly, fell back to the remote answer's own recommendation as the baseline.                                                                                                         | Yes, by reading `proof.ts` at `c084b48` (`baseline ?? advice.recommendation ?? "keep"`).                                                                                                                                    | `verifyAdvice(advice, target, applied)` needs the full target case and assessment and the applied ledger; the baseline is the target's own. `remoteProof` derives teacher decision ids from the applied events. No fallback remains.                                                                           |
| 3   | Superseded and reopened decisions still voted in the local "with memory" answer.                                                                                                                                                                                                                      | Yes. At `c084b48` every `decision.recorded` event was a precedent, and a reopened case's own decision could count for itself.                                                                                               | A precedent carries `standing` (`current`, `superseded`, `reopened`). Only a `current` decision on another grant votes. The events stay in the ledger, the timeline, exports and the Memory list.                                                                                                              |
| 4   | A citation could be read as the cause of the answer; the model's raw action and the final action were not shown apart.                                                                                                                                                                                | Yes, in the wording of the Prove the memory view and the case drawer.                                                                                                                                                       | Both show "Rules only", "Model's own action" and "Final action" side by side; the teacher citation tag ("Teacher decision cited ✓") is separate from "Relevant support ✓"; a line states that a citation is a listed source, not proof of cause. Local before/after boxes are labelled as local and rule-only. |
| 5   | Hard expiry versus a conflicting model answer.                                                                                                                                                                                                                                                        | **Not a defect in the full code.** The excerpts did not include all of it: the server (`remoteAdvice`), the sync step (`sync-actions.ts`) and `freshAdvice` each already force or require removal.                          | Kept all three. Added a fourth, explicit one in `verifyAdvice` (`finalAction` is always removal past a hard expiry) and a visible "Model overruled by hard expiry" tag. Regression: GA-1013 with a fresh answer citing a softer, relevant decision.                                                            |
| 6   | Date policy at the edges was untested and undocumented.                                                                                                                                                                                                                                               | Confirmed untested for the cases listed under "Date policy".                                                                                                                                                                | Tests added that record the existing behaviour. **No rule was changed.**                                                                                                                                                                                                                                       |
| 7   | An older browser check expected a missing server setting.                                                                                                                                                                                                                                             | Yes. It failed once all three settings were present.                                                                                                                                                                        | The check now reads what the running server reports and asserts the matching path. It is a working script outside the repository (the repository holds no browser scripts).                                                                                                                                    |

Other places checked for the same rule, after the fix:

- Case drawer source lists ("Cited by the answer", "Recalled for this case"): a source was
  linked as "ledger [id]" from the shape of its id alone. It is now linked only if that
  document is in the applied ledger; otherwise it reads "not in this ledger on the review date".
- Memory page: the list of past decisions marks the ones with no vote; the intro no longer
  says every decision is a precedent.
- Server prompt: tells the model that a replaced or reopened decision no longer stands.
- Read and found consistent, no change: Home queue, "Effect on cases waiting now", the basis
  saved with a new decision, the case file sent to Hindsight (it holds no precedents), the
  report and its CSV (they do not use memory), History, and the pilot (same local rules).

## The three questions (`src/lib/ghost/advice-evidence.ts`)

1. **Source identity.** The cited memory's document id is exactly the document of a
   `decision.recorded` event in the demo ledger as applied on the review date. Unknown ids,
   memories without a document, evidence documents and decisions dated after the review date
   earn nothing.
2. **Applicability.** The decision
   - is on a **different grant** than the one being reviewed,
   - still **stands**: not replaced by a later decision on its case, not reopened, and its
     date has not passed (a temporary exception past its end date, or a case that passed a
     hard expiry after the decision),
   - **matches** the target under the existing local rule engine: `similarity` at or above
     `LEARNING.MIN_SIMILARITY` (shared flag reasons, then resource, then privilege).
3. **Action agreement.** The reviewer chose the action the final answer gives.

Outcome, shown as one tag:

| Tag                                   | Meaning                                                                  | Counts as support |
| ------------------------------------- | ------------------------------------------------------------------------ | ----------------- |
| Relevant support ✓                    | A cited decision passes all three, and no applicable cited one disagrees | Yes               |
| Cited decisions conflict · no support | Applicable cited decisions both agree and disagree                       | No                |
| Cited decision disagrees · no support | Every applicable cited decision chose another action                     | No                |
| Cited, does not apply · no support    | Real decisions are cited, none applies                                   | No                |
| Recall only · not cited               | Recall returned a decision; the answer did not cite one                  | No, never         |
| No verified reviewer decision         | Nothing cited is a decision of this ledger                               | No                |

Without support, the screen says one of two things: the final action **differs** from the
rule-only answer ("treat it as the model's opinion"), or it **equals** the rule-only answer
("no reviewer decision backs it: the rules do"). The source list, the ledger's own rationale
text and the model's wording (collapsed, labelled unverified) are always kept.

Only the first 8 Recall results and the first 12 listed sources are kept by the server and
read by the client (`RECALL_KEPT`, `CITATIONS_KEPT`). A decision ranked ninth by Recall is not
listed at all.

## Date policy (existing behaviour, now tested, not changed)

Tests: `band-qa.test.ts`, "existing date policy, unchanged".

| Situation                                   | What the rule engine does                                                                                                                                            |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overlapping exceptions                      | The exception that **ends last** governs, whichever was approved last.                                                                                               |
| Expired grant, in-date exception            | Not a hard expiry; out of the queue until the exception ends.                                                                                                        |
| Two deadlines (grant date and an exception) | Once any exception exists, **its end date is the limit**. An exception that ends before the grant's own date becomes a hard expiry the day after the exception ends. |
| Last valid day                              | A grant or exception is valid on its end date. An escalation recorded on that day counts as made before the expiry, so the case returns the next day.                |
| Deliberate action after the expiry          | Stands. "Recommend removal" chosen before the expiry also stands. A temporary exception recorded after the expiry covers the case until its own date.                |

Days are UTC calendar days.

## Limits

- **Nothing here was checked against live Hindsight.** Every Recall and Reflect answer in the
  tests and the browser check is synthetic. No cloud call was made in this pass.
- Band read excerpts, so it could miss code outside them (finding 5), and a clean Band result
  on other areas would not mean those areas were reviewed.
- Applicability reuses the local similarity rule. It does not judge whether the model reasoned
  well from a source, and a citation never proves cause.
- **Local votes and lapsed exceptions.** Superseded and reopened decisions lost their local
  vote, as the review asked. A temporary-exception decision whose end date has passed still
  votes locally until its case is decided again or reopened; it is refused as support for a
  remote answer. This difference is existing local policy left unchanged, and is recorded in a
  test. Decide whether you want it aligned.
- The "two deadlines" rule (a short exception can end a longer grant early) is existing
  policy. It is documented, not endorsed: confirm it is what you want.
- The browser check covers headless Chromium only.
