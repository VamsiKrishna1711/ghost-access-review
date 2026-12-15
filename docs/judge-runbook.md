# Judge demo runbook

About 4 minutes. Everything on screen is computed live from the demo ledger; nothing is
scripted, so say what you see rather than what this page says you will see.

## Before you start (2 minutes, off stage)

1. Open the preview. Settings → **Reset demo ledger** (confirm) for a clean start.
2. Memory → **Server settings** → **Check again**. Note which path you are on:
   - **Path A, local only**: any row shows "Missing". This is a complete demo.
   - **Path B, with Hindsight**: all three rows show "Set". Type the sync passcode now.
3. Do not have a pilot open (the header must not say "Pilot").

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

### Path B only: the remote proof (adds about 1 minute)

8. Memory → section B → tick the opt-in box → **Sync**. Wait until the decision document
   `ga-dec-…` shows **Remote ✓ confirmed** (**Check indexing** to refresh).
9. Prove the memory → source D → **Ask Hindsight about GA-1011**.
10. Read source C (Recall) and D (Reflect) aloud. Say "Remote citation ✓" **only if that tag
    is on screen**. It appears only when Reflect's own source list contains the GA-1002
    decision document from this bank, for this exact ledger and review date.

## Honest fallback

| If                                                        | Then say and do                                                                                                                         |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Any server setting is "Missing"                           | "Cloud memory is not configured here, so this demo runs in deterministic local mode." Run steps 1 to 7. Do not describe remote results. |
| Sync or Ask fails                                         | Read the error shown. "The call failed and nothing was kept." Continue with the local proof.                                            |
| Documents stay "Indexing…"                                | "Hindsight indexes asynchronously." Do not ask yet; an early answer may not cite the decision.                                          |
| Reflect answers but shows "No remote citation is claimed" | Say exactly that. "Recall may have found it; Reflect did not list it as a source, so we do not claim it."                               |
| Reflect disagrees with the local answer                   | Say so. The rules and the hard expiry still decide; AI advice is advice.                                                                |
| The proof says the ledger has no GA-1002 or GA-1011       | Settings → Reset demo ledger.                                                                                                           |

## Never say

- That access was removed or changed. Ghost Access only records recommendations.
- That Hindsight "remembered" something unless source D shows the citation tag.
- Any number that is not on screen.

## Status of this runbook

- Local path (steps 1 to 7): exercised in an automated browser check on 2026-12-15.
- Remote path (steps 8 to 10): **not yet run against a live Hindsight account.** Rehearse it
  once with the real key and passcode before relying on it, and record the result below.

| Rehearsal date | Path | Result | Notes |
| -------------- | ---- | ------ | ----- |
| _pending_      |      |        |       |
