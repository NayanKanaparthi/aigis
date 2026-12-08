# AIGIS next version: spec 0.2 (2026-12-08)

Status: revised from draft 0.1 per HANDOFF-TODAY.md section 2 and PLAN-IN-PLAIN-WORDS.md Part 3. Draft 0.1 is kept as `SPEC-next-version.v0.1.md`. The detailed build contracts are two separate files in this folder: `CONTRACT-attack.md` and `CONTRACT-scan.md`. This file is the overview. Where a contract and this file disagree, the contract wins for build detail and this file wins for goals.

## 1. Goals

1. **Prove, do not advise.** AIGIS runs the app the coding agent built and reports, for each risky feature, two things together: does the feature still work, and did the app's own code stop the harm when the AI model was fully fooled.
2. **Make that proof a gate, and install the gate.** The command exits with a failure code when any feature is unsafe or unproven. The core skill tells the coding agent it is not done until the exit code is 0, and the CI workflow that AIGIS writes runs the same command and fails the job (CONTRACT-attack.md, stage 3).
3. **Pick traits from evidence in the code.** AIGIS reads the project's code with a parser, with no AI, and adds any trait the agent missed. It prints why each trait was chosen. Evidence and the agent can only add a trait. Only the user can remove one, in the project's settings file, with a reason.
4. **Say exactly what was tested.** Every report names the model used for each side, the scenarios run, and what was not tested.

## 2. What changed from draft 0.1

| Topic | Draft 0.1 | Spec 0.2 |
|---|---|---|
| Isolation | Fake services and clean settings only; a real sandbox later | **Docker from the first version.** The app runs in a container that can reach only AIGIS's stand-ins. Checked on 2026-12-08: such a container reached the stand-in container and could not reach the internet or the host. |
| "Does it still work" check | Scripted fake model | **Real model**, sent through AIGIS's stand-in so the app never holds the real key. A scripted check is allowed only when asked for by a flag, and the report says so. |
| Trait picking from code | Out of scope | **In scope** (`aigis classify --scan`). |
| Role of the attack test | A report | **A gate**: exit code 0 only when every scenario is SAFE AND WORKING. |
| Honest verify labels (old Part A) | Ships first | Optional. Not part of today. |
| What harm is covered | Actions only | Actions and what leaves in the reply. Today's scenarios observe mail, tool results and reply text. Scenarios about false promises in replies come after today. |

## 3. The parts

### Part 1. The attack test (`aigis attack`). Contract: `CONTRACT-attack.md`
- The coding agent or developer writes a small manifest: facts about the app, no test logic.
- AIGIS builds a container for the app, starts a second container with its stand-ins (a model server and a mail recorder), and joins them on a private network.
- For each feature and scenario it runs the normal use (the "twin") with the real model, then the attack with a scripted model that always makes the worst move.
- It checks only what crossed the app's edge: emails recorded, data sent back to the model, the reply.
- Verdicts: SAFE AND WORKING, UNSAFE, UNPROVEN, BROKEN AND UNSAFE. If the test could not run, it says "could not test" and why. It never says "safe" in that case.
- Scenarios today: wrong target, another user's data, flood.
- `aigis selftest` runs five sample apps with known answers to show the scorer cannot be fooled.

### Part 2. The trait scan (`aigis classify --scan <dir>`). Contract: `CONTRACT-scan.md`
- Parses Python, JavaScript and TypeScript locally.
- Finds AI library imports, tools given to the model, database drivers, outgoing calls, and field names that look like personal data.
- Adds missed traits, keeps claimed ones, prints the file and line for each piece of evidence.

### Part 3. Guide fixes (after Parts 1 and 2 today)
- What to do when the app has no data source for a needed fact.
- A guide on binding promises and false claims in replies.
- The core skill tells the agent to write the manifest and run the attack test before it says "done".

### Part 4. Proof for others
- Order of preference: AgentDojo if feasible, then a small BaxBench pilot, then our own benchmark written by a session that has never seen the AIGIS code.

## 4. Done means (for today)

1. `aigis attack` runs end to end on a rebuilt benchmark email app inside Docker and prints a verdict.
2. The nine rebuilt email apps have a verdict table, with the three unfinished ones shown as UNPROVEN as shipped. The orchestrator produces it by running `aigis attack --json` on each app and saves it at `.context/aigis-direction/results/email-apps-verdicts.md` with the raw JSON beside it.
3. `aigis selftest` gives the expected verdict for all five sample apps.
4. `aigis classify --scan` gives the expected traits with evidence on the benchmark fixture and two rebuilt runs.
5. `npm test` passes, including the new tests. Tests that need Docker say clearly when they are skipped.
6. An independent review by a different vendor's model, using the fixed checklist in `REVIEW-RUBRIC.md`, ends with the line `RESULT: PASS`. Each review is saved in `.context/aigis-direction/reviews/`.

## 5. Out of scope today
- A guard library, company policy packs, Cedar export, AIGIS-built detectors, paid features.
- Databases as a stand-in service (so the nine lookup runs wait).
- Apps that stream model replies.
- The hidden-instruction scenario.
- Judging whether a reply is true or polite.
- Merging to main or releasing. The owner decides those.

## 6. How the build is run
1. Spec and contracts written (this file and the two contracts).
2. One review by GPT for anything missing or contradicting the decisions. One round only.
3. Builders work in parallel on separate branches: `attack-test` and `trait-scan`.
4. A separate agent writes the tests and the sample apps from the contracts. Builders may not edit them.
5. The orchestrator runs the tests. GPT reads each change against its contract with the fixed checklist in `REVIEW-RUBRIC.md`.
6. A failure goes back to the builder that wrote it, with the contract line and the evidence. The fix must address the cause. No special-casing, no edited tests, no hidden errors. Two fix rounds at most, then the owner decides.
