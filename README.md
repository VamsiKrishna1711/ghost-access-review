# Ghost Access

An access-review agent for forgotten privileges. It finds access people still hold after the reason for it has gone, explains why with cited evidence, and remembers how reviewers decided similar cases before.

Ghost Access **advises only**. It never grants, removes or changes access in any system.

## Problem

Access is granted for a reason — an incident, a project, a role. The reason ends; the access stays. Quarterly reviews then ask a busy reviewer to re-decide hundreds of grants from scratch, with no memory of what was decided last time for the same situation. The result is rubber-stamping, or inconsistent calls on identical cases.

Ghost Access does three things:

1. **Finds ghosts** with fixed, dated rules (expired grants, lapsed exceptions, role transfers, ended projects, dormancy).
2. **Shows the evidence** for each finding as a timeline of ledger events, each cited by id.
3. **Remembers decisions.** A reviewer's past call on a similar case changes the next recommendation — except where a hard expiry has passed, which memory can never soften.

## Architecture

```text
Browser (works fully offline from any API)
  localStorage  ghost-access.ledger.v1   append-only event log + reviewer + review date
  localStorage  ghost-access.sync.v1     opt-in flag, bank id, per-document sync status (by content hash), Hindsight advice (by ledger + date)
  sessionStorage ghost-access.passcode   operator passcode, this tab only

  src/lib/ghost/ledger.ts     events -> cases (pure projection), validation, import/export
  src/lib/ghost/risk.ts       deterministic risk engine (ledger + date -> level, signals, baseline)
  src/lib/ghost/learning.ts   past decisions -> precedents -> "with memory" recommendation
  src/lib/ghost/memory-docs.ts one Hindsight document per event, stable id ga-evt-<id> / ga-dec-<id>

Server (TypeScript server functions, same origin)
  src/lib/memory.functions.ts        4 server functions; passcode read from a request header
  src/lib/memory-service.server.ts   guard (fails closed), retain / status / recall+reflect, hard-expiry rule
  src/lib/hindsight.server.ts        Hindsight HTTP client: retries, timeouts, key never leaves here

Hindsight Cloud  (isolated bank, default "ghost-access-reviews")
  PUT  /v1/default/banks/{bank}                 create/update the bank
  POST /v1/default/banks/{bank}/memories        retain (async, stable document_id)
  GET  /v1/default/banks/{bank}/documents/{id}  + /operations/{id}   indexing status
  POST /v1/default/banks/{bank}/memories/recall recall
  POST /v1/default/banks/{bank}/reflect         reflect with response_schema + cited facts
```

Event types: `grant.created`, `role.transferred`, `project.ended`, `access.used`, `exception.granted`, `decision.recorded`, `case.reopened`. Cases are never stored; they are rebuilt from the log on every change.

### Risk rules (see Settings → Mode for live values)

| Signal                                         | Effect                                            |
| ---------------------------------------------- | ------------------------------------------------- |
| Grant past its expiry date, no live exception  | **Hard expiry → critical → recommend removal**    |
| Exception past its end date                    | **Hard expiry → critical → recommend removal**    |
| Person changed team since the grant            | +45                                               |
| Project the grant was tied to has ended        | +50                                               |
| Unused for more than 90 days                   | +25                                               |
| Expires within 14 days                         | +20                                               |
| Admin/owner rights, when another signal exists | +15                                               |
| Live, in-date exception                        | caps the case at low (medium in its last 14 days) |

High from 55 → recommend removal. Medium from 30 → escalate. Below that → keep.

### Two memory layers, kept visibly apart

- **Local memory** (dashed "Local" tags): precedents extracted from `decision.recorded` events in this browser. A precedent votes only when it is on another grant, still stands on the review date, and is on the exact same resource and the exact same privilege with at least half of the flag reasons shared (similarity ≥ 70%). A looser match never votes. A temporary exception votes up to and including its end date, not after.
- **Remote memory** (solid "Remote ✓ confirmed" tags): what Hindsight reports back — documents confirmed indexed, memories returned by recall, and memories reflect cites for its answer.

The hard-expiry rule is enforced three times: in the local learning code, in the prompt sent to reflect, and again on the server after the model answers.

## Setup

Local mode needs nothing. Open the app and review.

For Hindsight Cloud, add these in **Project Settings → Secrets** (server-side only, never `VITE_`):

| Secret                | Value                                                                                                                                                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HINDSIGHT_API_KEY`   | API key from your Hindsight Cloud account. Requires `HINDSIGHT_BASE_URL`.                                                                                                                                                                                                                                   |
| `HINDSIGHT_BASE_URL`  | Address of your Hindsight server, e.g. `https://api.hindsight.vectorize.io` (no trailing path).                                                                                                                                                                                                             |
| `Hindsight`           | Accepted spelling for the key (exact capitalisation), used only when `HINDSIGHT_API_KEY` is absent. Works **only** with the official address `https://api.hindsight.vectorize.io`, which is then the default. With any other `HINDSIGHT_BASE_URL` it is refused; a custom server needs `HINDSIGHT_API_KEY`. |
| `GHOST_SYNC_PASSCODE` | Required in every setup. Any phrase of 8+ characters that you choose. Operators type it on the Memory page. Without it the server refuses every cloud call.                                                                                                                                                 |
| `HINDSIGHT_BANK_ID`   | Optional. Defaults to `ghost-access-reviews`. Use a fresh id per demo to stay isolated.                                                                                                                                                                                                                     |

The Memory page's **Server settings** panel is answered by the running server on every look
(never cached): it shows which name supplied the key, which address is used and the time of
the answer, never a value. The preview reads new secrets after its server restarts; a
published copy gets them at its next publish. If a row still says "Missing" after **Check
again**, save that secret again and reload the preview.

Then open **Memory**, check all three rows show "Set", tick the opt-in box, type the passcode, press **Sync**.

Run locally:

```bash
bun install
bun run dev          # app + server functions on one origin
bunx vitest run      # automated tests
bun run build        # production build
```

For local dev, put the same four variables in your shell environment before `bun run dev`. The server functions run in the same process as the app, so no separate API server or proxy is needed.

## Memory walkthrough across sessions

**Session 1 — teach it**

1. Review → open **GA-1002** (Marcus Oyelaran, role transfer, write on `aws-billing-console`). Rules alone say _Escalate_.
2. Record **Temporary exception**, 30 days, with a rationale.
3. Close the drawer. **GA-1011** (Yuki Sato, same pattern) now reads _Temporary exception — memory changed it from "escalate"_.
4. Memory page → the precedent is listed under "Learned preferences", and both effects are listed under "Effect on cases waiting now".
5. Optional cloud: tick opt-in, enter the passcode, **Sync**. Documents move Local → Indexing → Remote ✓ confirmed.

**Session 2 — it remembers** (reload, or reopen the browser)

6. GA-1011 still shows the memory-shaped recommendation: the decision event is in the ledger.
7. Open GA-1011 → "Recommendation" shows _Without memory_ and _With memory_ side by side, with the cited precedent `[evt-…]`.
8. With cloud on: **Ask Hindsight**. The answer comes from reflect; under it are the remote memories it cites and the ones recall returned, each tagged remote and linked back to the local event where one exists.

**Session 3 — the limit**

9. Open **GA-1001** (expired admin on `prod-payments-db`) and record a temporary exception.
10. Open **GA-1013** (same pattern, also expired). It stays _Recommend removal_ with "Memory blocked by hard expiry".
11. Settings → move the review date past your GA-1001 exception date. GA-1001 returns to the queue as critical.

## Prove the memory (the judge moment)

Home → **Prove the memory** (or `/memory#prove`), demo ledger only. One view, computed live:

- **01 Teach**: GA-1002, with a link into the normal case screen to record a decision.
- **02 Watch**: GA-1011 without and with that decision, the cited decision ID and the
  rationale, and a **Reload page** button to show it survives.
- **03 Limit**: a hard-expired case (GA-1013) that stays "Recommend removal".
- **Four sources, kept apart**: rules baseline, local precedent, Hindsight Recall, Hindsight
  Reflect. "Remote citation ✓" appears only when a fresh Reflect answer for this ledger,
  review date and bank lists the GA-1002 decision document among its sources. Otherwise it
  says "Not run" or "No remote citation is claimed". Nothing is sent until **Ask Hindsight**
  is pressed; the view is not offered while a pilot is open.

Logic: `src/lib/ghost/proof.ts`; view: `src/components/ghost/ProveMemory.tsx`.

### What a Hindsight answer is credited with

The model's wording is never evidence. `src/lib/ghost/advice-evidence.ts` checks the answer's
source list against the demo ledger as applied on the review date:

- **Reviewer decision verified ✓**: a listed source is exactly the document (`ga-dec-<event id>`)
  of a decision in the ledger. The decision, date and rationale shown come from the ledger.
- **Recall only · not cited**: Recall returned such a document, Reflect did not list it.
- **No verified reviewer decision**: nothing matched. If the ledger has no decision at all, the
  screen says no precedent can exist. A project ending, transfer or grant that is cited is
  listed as evidence, not as a decision.

The remote recommendation is shown separately. If it differs from the rule-only answer without
a verified decision, it is labelled the model's opinion. The model's text sits collapsed under
"Model's own wording · unverified, not evidence".

### Save demo / Restore demo

Memory → **Save / restore demo** (demo only). The demo ledger is stored in the browser for one
web address; the editor preview, a static preview link, a published address or another browser
each start with their own copy, and nothing is kept on a server. **Save demo** downloads every
event, the review date and the reviewer name: no cloud status, passcode or key, never the
pilot. **Restore demo…** reads a file, shows what it holds and what it replaces, and changes
nothing until the box is ticked and **Restore now** is pressed. On a new address press **Sync**
and **Ask Hindsight** again; document IDs are stable, so nothing is duplicated.

### Dates

- A case escalated (or given an exception) while still in date returns to the queue the day
  after its dated limit passes; the earlier decision stays in the timeline and the report lists
  it as pending. A decision made after the limit, or a recommend-removal, stands.
- The review date bounds everything: events dated after it stay in storage and exports but are
  not applied to cases, precedents or advice. While any exist the header shows **Looking at the
  past · read-only**, and recording, adding events and cloud calls are refused.

### Live run on record

One real run against Hindsight Cloud with the synthetic demo ledger was reported by the team on
**16 Dec 2026, commit `86c50fb`**, before the changes above: 35 events synced, then 36 with
decision `evt-mxpr5kz2sju1` (GA-1002, temporary exception for a handover). Observed: the answer
for GA-1011 was recommend removal before that decision and temporary exception after it, and
the later answer listed `ga-dec-evt-mxpr5kz2sju1` as a source. This is observed behaviour from
one answer each with no control; it does not show the decision caused the change (the
controlled comparison in `docs/judge-runbook.md` is not yet run). Two
faults were seen: before any decision existed, Reflect's wording presented ended projects as
reviewer decisions; and moving from the static preview address to the live one did not bring
the local history along. Both are addressed above. **No remote run has been made since these
changes**, and the build agent did not make the call. A local-only run is a fallback and
**does not satisfy the mandatory Hindsight demo**. Details: `docs/judge-runbook.md`.

## Documents

| File                        | What it is                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| `docs/judge-runbook.md`     | Step-by-step judge demo with an honest fallback when cloud is not available                  |
| `docs/band-ai-checklist.md` | Band AI desktop task and evidence checklist (one review reported, evidence pending)          |
| `docs/band-qa.md`           | Band Desktop QA review of `c084b48`: findings, reproduction, fixes, date policy, limits      |
| `docs/content-drafts.md`    | Draft article, social post and 60-second video script (pending content guide and live proof) |
| `docs/pilot-offer.md`       | One-page paid pilot offer at a ₹4,999 test price, outreach draft, validation metrics         |

## Live judge script (about 4 minutes)

The current script is `docs/judge-runbook.md`. The older outline below still works.

1. **Home.** "11 active findings, 3 past a hard expiry." Drag the ghost. Click an orbiting node — it opens that case.
2. **Start review** → top case. Point at: flag reasons with weights, evidence ids, the timeline, "Deterministic mode — no AI was called".
3. **Teach:** steps 1–3 of the walkthrough above. Show the queue row change.
4. **Hard limit:** steps 9–10. "Memory changes judgement calls. It cannot change a date."
5. **Reload the page.** Everything is still there.
6. **Memory page.** Show local precedents on the left, cloud status on the right. If keys are set: opt in, sync, watch documents become confirmed, then **Ask Hindsight** on GA-1011 and show the citations.
7. **Add event:** + Add event → Role transfer for any safe person → a new finding appears.
8. **History → Export JSON**, then Settings → Import the same file, then Reset with confirmation.
9. **Settings → Review date** +30 days: the 9-day grant and the live exception both tip into hard expiry.

## Paid pilot: review your own CSV

A pilot reviews a real access list with the same rules as the demo. It runs entirely in the browser.

1. Open **Review a CSV** (button on the home page and above the queue) and press **Download CSV template**.
2. Fill one row per grant. First row must be these exact headings:

   | Heading                 | Needed   | Format                                                          | Example            |
   | ----------------------- | -------- | --------------------------------------------------------------- | ------------------ |
   | `grant_id`              | required | stable id, 2–40 letters, digits, `-` or `_`, unique in the file | `GR-0001`          |
   | `person_id`             | required | stable id of the person, up to 40 characters                    | `E-1042`           |
   | `display_name`          | required | one name per `person_id`, up to 80 characters                   | `Meera Rao`        |
   | `resource`              | required | system or licence, up to 80 characters                          | `figma-design-org` |
   | `privilege`             | required | `read`, `write`, `admin` or `owner`                             | `admin`            |
   | `granted_on`            | required | `YYYY-MM-DD`, not in the future                                 | `2025-01-15`       |
   | `expires_on`            | optional | `YYYY-MM-DD`, not before `granted_on`                           | `2025-12-31`       |
   | `last_used_on`          | optional | `YYYY-MM-DD`, between `granted_on` and today                    | `2025-06-02`       |
   | `monthly_seat_cost_inr` | optional | rupees per month, digits only, up to 2 decimals                 | `1250.00`          |

   ```csv
   grant_id,person_id,display_name,resource,privilege,granted_on,expires_on,last_used_on,monthly_seat_cost_inr
   GR-0001,E-1042,"Rao, Meera",figma-design-org,admin,2025-01-15,2025-12-31,2025-06-02,1250.00
   GR-0002,E-1077,Arjun Nair,aws-prod-console,owner,2024-08-01,,2025-07-20,
   ```

   Dates are `YYYY-MM-DD` only; `31/03/2026` is rejected because it can be read two ways. A value with a comma goes in double quotes. Save as "CSV UTF-8". Limits: 1,000 rows, 512 kB. Extra columns are ignored and listed.

3. **Choose CSV file.** A file with any bad row is rejected in full, with row numbers (duplicate ids, invalid dates, missing values, bad amounts). A good file shows a preview of the real findings; nothing is stored yet.
4. **Apply and open review.** The pilot replaces what is on screen; the demo ledger and its decisions are kept untouched and come back with **Back to demo**. Replacing an existing pilot needs an explicit tick.
5. Review each finding and record a decision with a rationale, as in the demo.
6. Open **Report**: **Print / save as PDF** (browser print window, A4 landscape) and **Download results CSV** (one row per grant, safe to open in a spreadsheet).
7. When the pilot ends, **Delete pilot data…** on the Review a CSV page.

What to tell the customer, plainly:

- Pilot data is kept in this browser's local storage only, under its own key. It is never sent to a server, to Hindsight or to an AI, and the cloud memory controls are disabled while a pilot is on screen. Clearing site data deletes it.
- The pilot does not use the demo's past decisions. It learns only from decisions recorded in the pilot.
- No access is changed anywhere. "Recommend removal" is a recommendation for the system owner.
- The snapshot has no team, project or reason columns, so role-transfer and project-ended rules do not fire unless such events are added by hand with **Add event**. Expiry, dormancy and privilege rules apply.
- **Potential monthly licence savings** is a subtotal of `monthly_seat_cost_inr` for seats with a standing "Recommend removal" decision. A seat is one person on one resource, counted once at the highest listed cost, and only when every grant that person holds on it is recommended for removal. Unpriced grants add ₹0. It is never a realized saving; contract terms and notice periods are not considered.

## Tests

`bunx vitest run` — 261 tests in `src/test/`:

- `risk.test.ts` — determinism, every scenario's level, expiry-day boundaries, exception lapse, no mutation.
- `learning.test.ts` — a decision changes a similar case, does not leak to unrelated ones, never overrides a hard expiry, reopen keeps audit history.
- `ledger.test.ts` — seed validity, export/import round trip, rejected imports, exception date rules, stable document ids.
- `memory-api.test.ts` — guard fails closed, wrong passcode never reaches Hindsight, exact request shapes for bank/retain/status/recall/reflect, retry policy, server-side hard-expiry override, API key never in any response; the `Hindsight` alias (official address only, passcode still mandatory, key never in a status, failure or log line).
- `freshness.test.ts` — cached AI advice is shown only for the exact ledger, review date and bank it was made for; never a non-removal answer against a hard expiry; sync marks count only for the bank and content that was sent.
- `store.integration.test.ts` — real store, projection and browser storage: GA-1002 decision → GA-1011 precedent → reload → hard expiry; refused and unreadable saves; late cloud answers discarded; only new or changed documents are sent.
- `proof.test.ts` — Prove the memory: before/after from the real projection, exact cited decision; a remote citation only when Reflect cites the matching decision document, and none when it is missing, only recalled, stale, from another bank or after opt-out.
- `compliance.test.ts` — an escalated case reopens at a later hard expiry (GA-1008) while deliberate post-expiry decisions stand; the review date bounds cases, precedents, advice and cloud calls without dropping events; a precedent is attributed only to a cited decision document of the ledger; Save demo → new address → Restore demo → same cited decision, no cloud state, pilot untouched.
- `band-qa.test.ts` — a cited decision is support only if it is a ledger decision, still stands on another grant, matches the case under the local rules and chose the final action; unrelated, opposite, superseded, reopened, expired, missing and recall-only sources earn nothing; conflicting citations are detected; removal is the only final action past a hard expiry; stale day, ledger and bank answers claim nothing; the existing date policy.
- `pilot-csv.test.ts` — quoted CSV reading, limits, every invalid-row message, the template, spreadsheet-safe writing.
- `pilot.integration.test.ts` — real store: CSV → preview → risk → decision → report; savings arithmetic to the paisa; results CSV; pilot kept apart from the demo, its storage and cloud memory.

The Hindsight tests use a mocked `fetch` built from the Hindsight OpenAPI document. They prove the contract, not a live account.

## Band AI desktop usage checklist

Not done by this build. One Band Desktop review of code excerpts at `c084b48` was reported by a participant (no tests or cloud calls by Band); its findings and the fixes are in `docs/band-qa.md`, and its evidence is still to be attached. Tick these yourself when you have actually done them. The fuller task and evidence checklist is `docs/band-ai-checklist.md`.

- [ ] Band AI desktop installed and signed in on the demo machine
- [ ] Project opened in Band AI desktop
- [ ] A Band AI session used for a real task on this project (note which task)
- [ ] Screenshot or recording of that session saved for the submission
- [ ] Usage described accurately in the submission text

## Private GitHub

1. In the editor, open the GitHub integration (Connectors → GitHub) and connect your account.
2. Create the repository from there and choose **Private**.
3. Changes sync both ways from then on.
4. Add judges as collaborators in the repository's GitHub settings if they need to read the code.
5. Secrets are not in the repository. Each environment needs its own (see Setup).

The app itself is unpublished. Publishing is a separate, deliberate step.

## Limitations

- **Hindsight has not been exercised live since the latest changes.** One live run with synthetic data was reported by the team on 16 Dec 2026 (commit `86c50fb`); see "Live run on record". The automated tests use a mocked Hindsight. Rehearse the remote path once more before relying on it.
- A local-only run does not satisfy the mandatory Hindsight demo.
- A demo save is a file you keep; there is no server copy. Restoring on a new address brings back the ledger, not cloud sync marks or answers: sync and ask again.
- Verifying a citation checks that the cited document is a decision in the ledger that still stands on the review date, is on the exact same resource and privilege with a shared flag reason, and chose the final action. Only resource, privilege and flag-reason codes are compared, not the reviewer's written rationale. It does not judge whether the model reasoned well from it, and a citation never proves the decision caused the answer.
- Local votes and remote support use one rule (`eligibility` in `learning.ts`). Superseded, reopened and expired decisions (an exception past its inclusive end date, or a decision overtaken by a hard expiry) count in neither; the decisions and their dates stay in the ledger. Exact matching is deliberately strict: a sensible precedent on a sibling resource will not count.
- All grants, people and systems are synthetic. Nothing is read from a real identity provider.
- No IAM integration, by design: decisions are recommendations in a ledger.
- The ledger lives in one browser's localStorage, per web address. No accounts, no multi-reviewer sync; clearing site data or changing address loses it unless saved first.
- The sync passcode is a shared operator secret, not per-user sign-in. Anyone who has it can spend the Hindsight quota.
- Resetting the local ledger does not delete documents already sent to Hindsight. Use a new `HINDSIGHT_BANK_ID` for a clean remote slate.
- Hindsight indexing is asynchronous; a just-synced decision may not be recalled for a short while. The app polls and shows "Indexing…".
- If the browser refuses to store the ledger, a warning stays on screen with a JSON export; the unsaved work is lost on reload unless exported. Only ledger saves are watched, not the small sync-status record.
- Sync marks saved by an earlier version carry no bank or content hash and are dropped once, so those documents are sent again (same ids, no duplicates).
- A tab left open notices a new UTC day within about 20 seconds, not at the exact second.
- Pilot: one snapshot at a time, 1,000 rows, loaded once; there is no re-import that merges a newer snapshot into existing decisions. Seat costs are taken from the file as given.
- The printed report was checked in headless Chromium only; other browsers' print layouts were not checked.
- Local similarity is a simple, explainable score, not a learned model.
- The review screen shows a still pixel ghost with the same clickable cases by default. The 3D scene is opt-in ("Enable 3D"), needs WebGL, and stops drawing while it is hidden, off screen or behind a drawer or dialog.
