# Judge demo runbook

About 4 minutes. Everything on screen is computed live from the demo ledger; nothing is
scripted, so say what you see rather than what this page says you will see.

## Before you start (2 minutes, off stage)

1. Pick **one web address** and stay on it. The demo ledger is kept in the browser per
   address: the editor preview, a static preview link and a published address each have their
   own copy, and nothing is kept on a server. Memory → **Save / restore demo** shows the
   address in use.
2. Settings → **Reset demo ledger** (confirm) for a clean start, or Memory → **Restore demo…**
   to continue from a saved file (tick the box, **Restore now**).
3. Memory → **Server settings** → **Check again**. Note which path you are on:
   - **Path B, with Hindsight (required)**: all three rows show "Set". Type the sync passcode now.
   - **Path A, local only (fallback)**: any row shows "Missing". Steps 1 to 7 still run, but
     **this does not satisfy the mandatory Hindsight demo**. Say so; do not present it as one.
4. Do not have a pilot open (the header must not say "Pilot").
5. The header must not show **Looking at the past · read-only**. If it does, press its button:
   the review date is earlier than later ledger events, so they are not applied and nothing can
   be recorded or sent.

## The run

| #   | Do                                                                                                          | Say (only if true on screen)                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Home.** Drag the ghost, click one orbiting node, close the case.                                          | "Each node is a real case in the ledger. Fixed rules scored them; no AI has been called."                                         |
| 2   | Home → **Prove the memory**.                                                                                | "GA-1011: the rules alone say _Escalate_. Four sources, kept apart. Recall and Reflect say _Not run_, because we have not asked." |
| 3   | Step 01 → **Decide GA-1002 →**. Pick **Temporary exception**, type your own rationale, **Record decision**. | "A human decides. I am typing the reason now, so you know it is not canned."                                                      |
| 4   | Back to Memory (**Prove the memory**).                                                                      | "GA-1011 now starts from _Temporary exception_. It cites decision `[evt-…]` and quotes my rationale word for word."               |
| 5   | **↻ Reload page**.                                                                                          | "Same ledger fingerprint, same decision ID. It was read back from storage, not kept in memory."                                   |
| 6   | Step 03, GA-1013. Optional: open GA-1001, record a temporary exception, come back.                          | "This one is past a hard expiry. Memory found my softer preference and refused it. A date is not a judgement call."               |
| 7   | **Open GA-1011**.                                                                                           | "Same thing in the normal review screen: without memory, with memory, and the cited evidence."                                    |

### Path B: the remote proof (required for the Hindsight demo, adds about 1 minute)

8. Memory → section B → tick the opt-in box → **Sync**. Wait until the decision document
   `ga-dec-…` shows **Remote ✓ confirmed** (**Check indexing** to refresh).
9. Prove the memory → source D → **Ask Hindsight about GA-1011**.
10. Read source C (Recall) and D (Reflect) aloud. Say "Remote citation ✓" **only if that tag
    is on screen**. It appears only when Reflect's own source list contains the GA-1002
    decision document from this bank, for this exact ledger and review date.
11. Under the remote recommendation, read the tag and the summary lines: **Reviewer decision
    verified ✓** with the decision ID and rationale taken from the ledger, **Recall only · not
    cited**, or **No verified reviewer decision**. Do not read "Model's own wording" aloud as
    evidence: it is the model's text and is not checked.
12. Memory → **Save demo**. Keep the file: it is the only way to carry this ledger to another
    address or browser.

## Honest fallback

| If                                                          | Then say and do                                                                                                                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Any server setting is "Missing"                             | "Cloud memory is not configured here, so this demo runs in deterministic local mode." Run steps 1 to 7. Do not describe remote results.                                          |
| Sync or Ask fails                                           | Read the error shown. "The call failed and nothing was kept." Continue with the local proof.                                                                                     |
| Documents stay "Indexing…"                                  | "Hindsight indexes asynchronously." Do not ask yet; an early answer may not cite the decision.                                                                                   |
| Reflect answers but shows "No remote citation is claimed"   | Say exactly that. "Recall may have found it; Reflect did not list it as a source, so we do not claim it."                                                                        |
| Reflect disagrees with the local answer                     | Say so. The rules and the hard expiry still decide; AI advice is advice.                                                                                                         |
| The proof says the ledger has no GA-1002 or GA-1011         | Settings → Reset demo ledger.                                                                                                                                                    |
| The ledger is back to the seed (address or browser changed) | "The ledger is local to one address." Memory → **Restore demo…** with the saved file, then **Sync** and **Ask** again. Without a file the decisions are gone: record them again. |
| Reflect answered before any decision was recorded           | The tag reads "No verified reviewer decision". Say that. Anything its wording says about past reviewer decisions is unsupported.                                                 |
| Reflect's recommendation differs with no verified decision  | Read the line "Treat it as the model's opinion." Do not call it memory.                                                                                                          |
| "Looking at the past · read-only" is showing                | Press its button to return to the latest date. Recording and cloud calls are paused until then.                                                                                  |
| An escalated case reappears in the queue                    | Its dated limit passed after the escalation. That is intended: decide again. The earlier decision stays in the timeline.                                                         |

## Never say

- That access was removed or changed. Ghost Access only records recommendations.
- That Hindsight "remembered" something unless source D shows the citation tag.
- Any number that is not on screen.
- That a local-only run is the Hindsight demo. It is a fallback.
- That a reviewer decided something because Reflect's wording says so. Only a verified,
  cited decision ID counts.
- That the ledger is stored on a server. It is in this browser, for this address.

## Status of this runbook

- Local path (steps 1 to 7): exercised in an automated browser check on 2026-12-15, and the
  expiry, review-date and save/restore paths on 2026-12-16.
- Remote path: **one real run against Hindsight Cloud, with synthetic data only, was reported
  by the team on 2026-12-16 on commit `86c50fb`.** It predates the fixes listed under it. The
  build agent did not make or observe this call and has not run the remote path since.
- **Not yet done: a remote run after these fixes.** Rehearse once more and add a row.

| Rehearsal date | Commit    | Path                                     | Result             | Notes                                                                                                                                                                                                              |
| -------------- | --------- | ---------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-16     | `86c50fb` | B, live Hindsight, synthetic demo ledger | Partly as intended | 35 events synced; 36 after decision `evt-mxpr5kz2sju1` (GA-1002, temporary exception for a handover). Reflect for GA-1011 moved from recommend removal to temporary exception and cited `ga-dec-evt-mxpr5kz2sju1`. |
| _pending_      |           | B, after the fixes below                 |                    |                                                                                                                                                                                                                    |

### What that run got wrong (commit `86c50fb`, before the fixes)

1. **Before any reviewer decision existed, Reflect's wording described project endings as
   past reviewer decisions.** No decision document existed to support it.
   Since: a precedent is attributed only when the answer's source list holds the document of a
   decision that exists in the demo ledger; the screen shows a summary built from matched IDs
   and the ledger's own records, the model's wording is collapsed and labelled unverified, and
   the prompt tells the model that evidence is not a decision.
2. **Switching from the static preview address to the live one did not bring the local
   history along.** The ledger is per address and is not on a server.
   Since: **Save demo / Restore demo** on Memory, with a local-only warning that names the address.

The same pass also fixed two rule gaps found in review: a case escalated before its expiry
now returns to the queue once the expiry passes, and a review date moved back no longer
applies decisions dated after it.
