# Content drafts for teammates

**Status: DRAFT. Pending the hackathon content guide and live proof.**

- Not published anywhere. Personalise before use; write in your own voice.
- Check length, tags and required mentions against the official content guide (not yet
  reviewed for these drafts).
- Lines marked **[LIVE PROOF]** describe Hindsight Cloud behaviour that has only been tested
  against mocked responses so far. Delete them, or replace them with what you actually saw
  and a screenshot, after a real run.
- Do not add numbers (users, savings, accuracy, time saved). There are none yet.

---

## 1. Technical article (draft, about 600 words)

**Working title:** An access reviewer that remembers what you decided, and knows when not to listen

**The problem.** Access reviews fail quietly. Someone moves team, a project ends, a
"temporary" admin grant outlives its incident. Each quarter a reviewer re-reads the same
kind of case from scratch, and the reasoning from last time is gone.

**What we built.** Ghost Access is a review queue for forgotten privileges. It never changes
access anywhere; it records evidence and human decisions in an append-only event ledger and
rebuilds every case from that log.

**Three layers, kept visibly apart.**

1. _Rules._ A deterministic risk engine with named weights (role transfer, ended project,
   dormancy, expiry). Same ledger and date, same answer. No model involved.
2. _Local precedent._ When a reviewer records a decision, it becomes a precedent. A later
   case with the same flag reasons, the same resource and the same privilege starts from that
   decision and cites its event ID and the reviewer's rationale.
3. _Hindsight Cloud._ Opt-in. Each ledger event is retained as one document with a stable
   ID. For a case, the server calls Recall, then Reflect, and returns the answer with the
   memories it cites. **[LIVE PROOF]** Describe one real answer and its citation here.

**The part we care most about: limits.** A grant past its expiry date is always
"recommend removal". That rule is enforced in the local learning code, in the Reflect
prompt, and again on the server after the model answers. Memory can shape a judgement call;
it cannot move a date.

**Honesty rules we coded, not just promised.**

- A cloud answer is shown only for the exact ledger, review date and memory bank it was
  made for. Change anything and it is discarded.
- "Remote citation" appears only when Reflect's own source list contains the decision
  document. Recalled-but-not-cited is shown as exactly that.
- The API key stays on the server; every paid call needs an operator passcode and fails
  closed without one.
- Uploaded pilot data never reaches the cloud and never mixes with the demo.

**The demo moment.** "Prove the memory": rules say _Escalate_ for GA-1011. A human decides
GA-1002. GA-1011 now starts from that decision and quotes the rationale. Reload: same
decision ID. Then a hard-expired twin refuses the same softening.

**What is not done.** No identity-provider integration. One browser, no accounts.
**[LIVE PROOF]** Hindsight has been exercised only through contract tests against the
published API description; replace this sentence once a live run is recorded.

**Stack.** TypeScript, React, TanStack Start server functions, three.js for the ghost,
Vitest. _[Add repository link only if it is shared; it is private today.]_

---

## 2. Social post (draft)

> Access reviews forget. Every quarter the same "temporary" admin grant gets re-argued from
> zero.
>
> We built Ghost Access for _[event name]_: a review queue where one human decision becomes
> a cited precedent for the next similar case, and where a passed expiry date can never be
> talked away, by memory or by AI.
>
> Rules, local precedent and cloud memory are shown separately, so you can see which one
> said what.
>
> **[LIVE PROOF]** _[One sentence on what Hindsight Reflect cited in your real run + screenshot.]_
>
> _[Your name / team / tags required by the content guide]_

Shorter variant:

> One decision. The next similar case cites it, word for word. A hard expiry still wins.
> Ghost Access, built for _[event name]_. _[tags]_

---

## 3. 60-second video script (draft)

| Time         | On screen                                                                            | Voice                                                             |
| ------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 0:00 to 0:08 | Home, drag the ghost                                                                 | "Old access doesn't leave. It haunts. This is Ghost Access."      |
| 0:08 to 0:16 | Prove the memory, untaught                                                           | "Case GA-1011. The rules alone say: escalate."                    |
| 0:16 to 0:28 | Decide GA-1002, type a rationale                                                     | "A human reviews a similar case and decides, in their own words." |
| 0:28 to 0:38 | Back to the proof, citation visible                                                  | "Now GA-1011 starts from that decision, and cites it."            |
| 0:38 to 0:44 | Reload page                                                                          | "Reload. Same decision ID. It's in the ledger."                   |
| 0:44 to 0:52 | Step 03, hard expiry                                                                 | "But this grant has expired. Memory asks for leniency. Refused."  |
| 0:52 to 1:00 | **[LIVE PROOF]** source D with the citation tag, or the local sources if no live run | "Memory for judgement. Rules for dates. Humans decide."           |

Recording notes: use the synthetic demo ledger only; keep the passcode field and browser
address bar out of frame; if the citation tag is not on screen, do not say Hindsight cited it.
