# Band AI desktop: task and evidence checklist

**Status: PENDING. Nothing below has been done or verified by this build.**
Tick a box only after you have done it yourself, and attach the evidence named next to it.
Do not describe Band AI usage in the submission until the matching rows are filled in.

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
