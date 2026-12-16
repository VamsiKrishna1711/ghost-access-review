# Band AI desktop: task and evidence checklist

**Status: ONE REVIEW REPORTED BY A PARTICIPANT, EVIDENCE NOT YET ATTACHED. Everything else is
pending.** The build did not run Band, did not see Band's screen and holds no screenshot.
Tick a box only after you have done it yourself, and attach the evidence named next to it.
Do not describe Band AI usage in the submission until the matching rows are filled in.

## On record: Band Desktop QA review of commit `c084b48`

Reported to the build by a participant on 2026-12-16. Details, reproduction and fixes:
`docs/band-qa.md`.

| Fact                  | Value                                                                            |
| --------------------- | -------------------------------------------------------------------------------- |
| Tool                  | Band Desktop                                                                     |
| Output title          | "Ghost Access — Band QA"                                                         |
| What Band was given   | Excerpts of the code at commit `c084b48` only, not the whole repository          |
| Tests run by Band     | None                                                                             |
| Cloud calls by Band   | None                                                                             |
| Done by               | _to be filled in by the participant_                                             |
| Date of the session   | _to be filled in by the participant_                                             |
| Band output, unedited | _not in this repository: attach the file or link_                                |
| Screenshot/recording  | _none supplied: attach if one exists, otherwise leave blank_                     |
| What a human did      | The participant reproduced the false-support finding on `c084b48` before the fix |
| What changed after    | See `docs/band-qa.md`; fix commit: the one that adds that file                   |

- [ ] Original Band output attached (file or link)
- [ ] "Done by" and session date filled in
- [ ] Screenshot or recording attached, if any exists
- [ ] Submission text describes this as a code-reading review of excerpts, with no tests and
      no cloud calls by Band

## Setup

- [ ] Band AI desktop installed on the demo machine. Evidence: version shown in the app.
- [ ] Signed in with the team account. Evidence: screenshot of the signed-in state.
- [ ] This repository opened in Band AI desktop. Evidence: screenshot showing the repo name.

## Tasks (pick real ones; these are suggestions, not claims)

| #   | Task done in Band AI desktop                                                     | Done by | Date | Evidence file or link |
| --- | -------------------------------------------------------------------------------- | ------- | ---- | --------------------- |
| 1   | _pending_: e.g. review `src/lib/ghost/risk.ts` rule weights and note any change  |         |      |                       |
| 2   | _pending_: e.g. rehearse `docs/judge-runbook.md` and log the result in its table |         |      |                       |
| 3   | _pending_: e.g. first live Hindsight run (sync, Ask, citation) with notes        |         |      |                       |
| 4   | _pending_: review the four compliance cases below in Band AI desktop             |         |      |                       |
| 5   | **reported, evidence pending**: QA review of excerpts at `c084b48` (see above)   |         |      | `docs/band-qa.md`     |
| 6   | _pending_: re-review `src/lib/ghost/advice-evidence.ts` after the fix            |         |      |                       |

### Task 4 in detail (to be done, not done)

Open this repository in Band AI desktop and ask it to review each case against the code and
`src/test/compliance.test.ts`, then record what it found and what a human accepted or rejected.

- [ ] **GA-1008, escalated before expiry**: does it return to the queue the day after the
      expiry, with the earlier decision kept, and does the report list it as pending?
      (`risk.ts`, `expiredSinceDecision`)
- [ ] **Review date moved back**: is a later decision left out of cases, precedents and
      advice, while staying in storage and exports, and are recording and sync refused?
      (`eventsAsOf`, `historyLock`)
- [ ] **Reflect with no reviewer decision**: is any precedent attributed without a cited
      decision document from the ledger? (`advice-evidence.ts`)
- [ ] **GA-1002 → GA-1011 after Save demo / Restore demo** on another address: same decision
      ID cited, no cloud state carried over. (`parseDemoSave`, `restoreDemo`)

This task mirrors the real run of 2026-12-16 (commit `86c50fb`) described in
`docs/judge-runbook.md`. That run was done in the app, not in Band AI desktop, and is not
evidence of Band AI usage.

## Evidence to collect for each task

- [ ] What was asked (prompt or task text), copied verbatim
- [ ] What Band AI produced (diff, answer or file), unedited
- [ ] What a human changed or rejected afterwards, and why
- [ ] Screenshot or screen recording with date and time visible
- [ ] Commit hash, if code changed

## Before submitting

- [ ] Every claim about Band AI in the submission maps to a filled row above
- [ ] No secret, passcode or customer data is visible in any screenshot or recording
- [ ] Anything not done is described as not done
