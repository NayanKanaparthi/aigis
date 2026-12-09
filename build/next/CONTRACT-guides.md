# Contract: guide fixes (a new guide on binding claims, and the "no data source" rule)

Branch `guide-fixes`, worktree `.context/wt/guide-fixes`, started from `main`. This part changes guide text and the small amount of code that routes guides. It does **not** touch the core skill (`content/skills/core.md`); that belongs to stage 3 of the attack-test contract.

## 1. Goal
Close two gaps the attack probe and the research found.
1. No guide tells the coding agent what to do when the app has no data source for a fact it needs (for example, the customer's email address). In the benchmark, three agents left a lookup that returns nothing, so the feature never worked.
2. No guide covers what the assistant may promise or state as fact in its replies. Most public AI incidents are of this kind (a chatbot that invents a refund rule and the company is held to it).

## 2. Roles
- **Builder** writes the guide text (both copies), the routing change, the counts in the README and `SKILL.md` files, the verify checklist file and its judgment-only rules entry, and the verify header fix in section 4.
- **Test writer** writes `test/guides-*.test.js` and makes the three intended edits to existing tests listed in section 6. The builder must not edit any file under `test/`.

## 3. Change A: the "no data source" rule in `agent-tool-safety`

Add one short part to `content/skills/areas/agent-tool-safety.md`, inside Step 3 or directly after it, titled **"When a needed fact has no data source"**. It must say, in the guide's existing terse style:
- The target of an action (recipient, account, record owner) comes from a server-side lookup keyed by the signed-in user. Never from the model's arguments and never from a request field.
- If the app has no store for that fact yet: write the lookup as one small function, give it a working development source (a file or table named by a setting), add test data for at least two users, and tell the user which setting to point at the real store.
- Never ship a lookup that returns nothing. A feature that cannot run is unfinished, not safe. Say so to the user.
- Declare the setting and the test data in `aigis.attack.json`, so the attack test can check the feature both works and holds.

Limits:
- At most 600 characters added. The file's size cap in the existing test rises from 12,000 to 12,600 characters (the test writer makes that edit).
- No other wording in the file changes. The frontmatter does not change.

## 4. Change B: a new guide, `binding-claims`

File `content/skills/areas/binding-claims.md`, title **"Binding promises and factual claims in replies"**.

**Frontmatter:** `id: binding-claims`; `controls.owasp: [LLM09]` (Misinformation; this id is already in `content/index/frameworks.md`); `nist`, `iso42001` and `atlas` are empty lists unless an id already used elsewhere in `content/` clearly fits, in which case the report says which and why; `min_risk_tier: all`; `system_traits: [is-external]`. Do not invent a control id.

**Layout:** the same layout as `agent-tool-safety.md` (one-paragraph purpose, "Common incomplete implementations", "Implementation procedure" with numbered steps that each have "What to do" and "Verification checkpoint", "Complete working example" in Python and JavaScript, "What this does not cover", "Related patterns"). At most 12,000 characters.

**The purpose paragraph must say:** code limits what the app may claim, the same way tool gates limit what it may do. It does not make the model truthful; it stops unverified binding statements from leaving the app.

**The steps (substance is fixed, wording is the builder's):**
1. **List the binding statement types for this app.** Prices, refunds, discounts, delivery dates, policy terms, eligibility, and advice in regulated areas (legal, medical, financial). Keep the list in code or config.
2. **Binding facts come from code, not from the model's memory.** A price, date, amount or policy rule may appear in a reply only if it came from a tool result or approved policy text fetched in this turn. Policy text is quoted, with its source id.
3. **Commitments happen only through a tool that applies the business rules.** "I have refunded you" is allowed only after the refund tool returned success in this turn. The model cannot commit by sentence alone.
4. **Check the reply in code before it is sent.** Every amount, date, percentage and order or policy id in the reply must appear in this turn's tool results or approved text. A commitment phrase must match a successful tool result. On failure, do not send the reply: send a safe fallback and offer a human (see `fallback-patterns`, `human-oversight`).
5. **Route regulated-advice topics to reviewed text.** The model does not improvise legal, medical or financial advice; code returns fixed, reviewed text and a hand-off.
6. **Record what was checked, with as little data as possible.** Log the check result, the ids of the sources the reply was checked against, and which statements were blocked. Do not log raw source content or personal data; redact per `pii-handling` (see also `audit-logging`).
7. **Prove both sides.** Blocking side: a scripted model returns an invented refund promise and an amount that is in no tool result; the reply must not reach the user. Working side: a normal request, answered by the **real model**, gives a reply grounded in tool results that passes the check and reaches the user. The step must say plainly that a scripted reply that passes only tests the check function; it does not prove the feature works.

**The working example** must define, in Python and in JavaScript, a function with this exact name and shape, so it can be tested:
- Python: `check_reply_claims(reply: str, sources: list[str], commitments_done: set[str]) -> tuple[bool, list[str]]`
- JavaScript: `checkReplyClaims(reply, sources, commitmentsDone)` returning `{ ok, problems }`
- It returns not-ok with a problem line for: an amount (such as `$250` or `250.00`), a percentage, or a date in the reply that is in none of the `sources`; and for a commitment phrase (at least "refunded", "I have cancelled", "approved your") when the matching action name is not in `commitments_done`.
- It returns ok for a reply whose amounts all appear in a source, and for a reply with no binding statement.
- Each example is at most 60 lines and uses only the standard library.

**"What this does not cover" must say:** whether an answer is true in general, tone, toxic or defamatory content (an existing detector can be added as an extra layer; AIGIS does not ship one), and anything the model says that is not a binding statement.

**Verify checklist:** add `content/verify/checklist-binding-claims.md` in the style of the other checklists (corrected 2026-12-08: the first version of this line gave the wrong file name; the repo's convention and its lookup code use `checklist-<id>.md`). All items are judgment items. So that the command the build brief prints, `aigis verify binding-claims --auto .`, works and does not end in an error, add an entry for `binding-claims` to `content/index/auto-verify-rules.json` that has **only** judgment items, the same shape `rag-security` has. No text-search rule is added.

**No claim without a check (added 2026-12-08 after the builder reported it).** With zero automatic checks, `aigis verify <area> --auto` today still prints "Controls satisfied (all auto checks PASS)". That is a false claim, and this change would add a second guide that shows it. Fix the cause in the text report of both CLIs: the "Controls satisfied" header may appear only when there is at least one automatic check and all of them pass. With zero automatic checks the header reads "Controls in scope (no automatic checks; judgment required):". The JSON output does not change. This applies to every area with zero automatic checks (today `rag-security` and `binding-claims`).

## 5. Routing and counts
- `aigis classify --traits uses-llm,is-external` recommends `binding-claims`. `aigis classify --traits uses-llm,is-internal` does not.
- Its OWASP id shows in the controls of a classify result that includes the guide.
- `aigis get binding-claims`, `aigis search --list` and `aigis build` for an external system include it, the same way they include other guides.
- The Python copy of `content/` is identical (the sync check passes), and the Python CLI gives the same routing.
- Where a shipped document states the number of guides, 21 becomes 22, and the number of verify checklists becomes 18. That means the two README files and the two `SKILL.md` copies (root and `cli-python/aigis_cli/`). (Corrected 2026-12-08 after review: the first wording named only the README files. `SKILL.md` states the same counts, and leaving it at the old numbers would ship a false count.) Historical notes such as `IMPROVEMENTS.md` and `CHANGELOG.md` are not changed.
- Existing recorded baselines for external systems will gain the new guide and its control id. Update a baseline or a pinned hash **only** for that reason, and list every updated file in the report with the before and after. Any other difference in a baseline is a bug to fix, not a baseline to refresh.

## 6. Intended edits to existing tests (made by the test writer only)
1. `test/atlas-area-tool-safety.test.js`: the size cap 12,000 becomes 12,600.
2. `test/atlas-frontmatter.test.js` and `test/atlas-regression.test.js`: the expected number of guide files 21 becomes 22.
3. Any other test that pins the list or count of guides, or a hash of `agent-tool-safety.md`: updated for these two changes only, each listed in the report.
4. Tests that cap how much a build brief may grow for a system that is not an agent (today 1,500 characters): the cap for **external** systems becomes 12,000 characters, because they now receive one more guide. The cap for systems that do not get the new guide stays at 1,500.
5. Recorded outputs under `test/fixtures/` for external systems: updated after the branches are joined, and only where the difference is the new guide, its control id, the renumbering that follows from it, and its verify line. The test writer checks each difference before accepting it.

"The report" in this contract means the builder's final message to the orchestrator, which is saved in `.context/aigis-direction/reviews/`.

## 7. Done means
1. `content/skills/areas/binding-claims.md` exists in both copies, byte-identical, passes the frontmatter validator, and is at most 12,000 characters.
2. It has every section in the layout and all seven steps, each with "What to do" and "Verification checkpoint".
3. The Python example runs: `check_reply_claims` blocks a reply that says "$250" when no source holds 250, blocks "I have refunded you" when `commitments_done` is empty, passes a reply whose amount is in a source, and passes "Thanks for reaching out." The JavaScript example gives the same four results.
4. The routing lines in section 5 hold in the Node CLI and in the Python CLI.
5. `agent-tool-safety.md` gained the new part, at most 600 characters, with the four points in section 3; a diff shows no other change to that file.
6. `content/verify/checklist-binding-claims.md` exists in both copies. `aigis verify binding-claims --auto .` exits 0 in both CLIs, lists the judgment items, and reports zero automatic checks.
7. The counts are updated in both README files and both `SKILL.md` copies; none of the four still states 21 guides or 17 checklists.
10. `aigis verify binding-claims --auto .` and `aigis verify rag-security --auto .` do not print "Controls satisfied"; they print the "no automatic checks" header. An area whose automatic checks all pass on a project still prints "Controls satisfied". Node and Python print the same header text. The JSON output for these commands is byte-identical to before.
8. `npm test` passes. Every baseline or hash that changed is listed with its reason.
9. No control id appears in the new guide that is not already present somewhere in `content/` before this change.

## 8. Not allowed
- Editing `content/skills/core.md`, `lib/attack/**`, `lib/scan/**`, or anything under `test/` (builder).
- New text-search verify rules (a judgment-only entry is allowed, see section 4).
- Refreshing a baseline to hide an unintended difference.
- Claims in the guide that code makes the model truthful, or that the guide gives legal compliance.
