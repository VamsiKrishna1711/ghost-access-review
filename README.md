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

- **Local memory** (dashed "Local" tags): precedents extracted from `decision.recorded` events in this browser. A precedent applies when it is ≥ 70% similar: same flag reasons plus the same resource or privilege.
- **Remote memory** (solid "Remote ✓ confirmed" tags): what Hindsight reports back — documents confirmed indexed, memories returned by recall, and memories reflect cites for its answer.

The hard-expiry rule is enforced three times: in the local learning code, in the prompt sent to reflect, and again on the server after the model answers.

## Setup

Local mode needs nothing. Open the app and review.

For Hindsight Cloud, add these in **Project Settings → Secrets** (server-side only, never `VITE_`):

| Secret                | Value                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `HINDSIGHT_API_KEY`   | API key from your Hindsight Cloud account                                                                                              |
| `HINDSIGHT_BASE_URL`  | The API base URL your Hindsight account shows, e.g. `https://api.hindsight.vectorize.io` (no trailing path)                            |
| `GHOST_SYNC_PASSCODE` | Any passphrase of 8+ characters that you choose. Operators type it on the Memory page. Without it the server refuses every cloud call. |
| `HINDSIGHT_BANK_ID`   | Optional. Defaults to `ghost-access-reviews`. Use a fresh id per demo to stay isolated.                                                |

Then open **Memory**, check all three show "Set", tick the opt-in box, type the passcode, press **Sync**.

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

## Live judge script (about 4 minutes)

1. **Home.** "11 active findings, 3 past a hard expiry." Drag the ghost. Click an orbiting node — it opens that case.
2. **Start review** → top case. Point at: flag reasons with weights, evidence ids, the timeline, "Deterministic mode — no AI was called".
3. **Teach:** steps 1–3 of the walkthrough above. Show the queue row change.
4. **Hard limit:** steps 9–10. "Memory changes judgement calls. It cannot change a date."
5. **Reload the page.** Everything is still there.
6. **Memory page.** Show local precedents on the left, cloud status on the right. If keys are set: opt in, sync, watch documents become confirmed, then **Ask Hindsight** on GA-1011 and show the citations.
7. **Add event:** + Add event → Role transfer for any safe person → a new finding appears.
8. **History → Export JSON**, then Settings → Import the same file, then Reset with confirmation.
9. **Settings → Review date** +30 days: the 9-day grant and the live exception both tip into hard expiry.

## Tests

`bunx vitest run` — 108 tests in `src/test/`:

- `risk.test.ts` — determinism, every scenario's level, expiry-day boundaries, exception lapse, no mutation.
- `learning.test.ts` — a decision changes a similar case, does not leak to unrelated ones, never overrides a hard expiry, reopen keeps audit history.
- `ledger.test.ts` — seed validity, export/import round trip, rejected imports, exception date rules, stable document ids.
- `memory-api.test.ts` — guard fails closed, wrong passcode never reaches Hindsight, exact request shapes for bank/retain/status/recall/reflect, retry policy, server-side hard-expiry override, API key never in any response.
- `freshness.test.ts` — cached AI advice is shown only for the exact ledger, review date and bank it was made for; never a non-removal answer against a hard expiry; sync marks count only for the bank and content that was sent.
- `store.integration.test.ts` — real store, projection and browser storage: GA-1002 decision → GA-1011 precedent → reload → hard expiry; refused and unreadable saves; late cloud answers discarded; only new or changed documents are sent.

The Hindsight tests use a mocked `fetch` built from the Hindsight OpenAPI document. They prove the contract, not a live account.

## Band AI desktop usage checklist

Not done by this build. Tick these yourself when you have actually done them.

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

- **Hindsight has not been exercised against a live account in this build** — no key was available. The client follows the published OpenAPI document and is covered by contract tests; expect to verify once with real keys.
- All grants, people and systems are synthetic. Nothing is read from a real identity provider.
- No IAM integration, by design: decisions are recommendations in a ledger.
- The ledger lives in one browser's localStorage. No accounts, no multi-reviewer sync; clearing site data deletes it (export first).
- The sync passcode is a shared operator secret, not per-user sign-in. Anyone who has it can spend the Hindsight quota.
- Resetting the local ledger does not delete documents already sent to Hindsight. Use a new `HINDSIGHT_BANK_ID` for a clean remote slate.
- Hindsight indexing is asynchronous; a just-synced decision may not be recalled for a short while. The app polls and shows "Indexing…".
- If the browser refuses to store the ledger, a warning stays on screen with a JSON export; the unsaved work is lost on reload unless exported. Only ledger saves are watched, not the small sync-status record.
- Sync marks saved by an earlier version carry no bank or content hash and are dropped once, so those documents are sent again (same ids, no duplicates).
- A tab left open notices a new UTC day within about 20 seconds, not at the exact second.
- Local similarity is a simple, explainable score, not a learned model.
- The 3D scene needs WebGL; without it a static pixel ghost with the same clickable cases is shown.
