# Contract addendum 5 for the attack test: the gate line in the core skill must be clear (2026-12-08)

**The fault.** The core skill had 102 characters of room under an existing size cap (5,650 characters). The builder fitted the gate rule into exactly that room. The result is too terse for the one line that carries the gate: "Tools/user data: write `aigis.attack.json`; `aigis attack` must exit 0 (UNSAFE, UNPROVEN: not done)." The builder reported this and did not touch the cap. The cap was written before the gate existed.

**The rule now.**
- The size cap for `content/skills/core.md` rises from 5,650 to 5,950 characters. The test writer makes that edit. This costs about 75 more tokens of always-loaded text, which is accepted because this line is the gate.
- The gate text in the core skill is replaced by a short block of at most 300 characters, in plain words, that says all of these:
  1. When: the app lets the model call tools or read user data.
  2. Do: write `aigis.attack.json` (facts about the app only), then run `aigis attack`.
  3. Done only when it exits 0. UNSAFE or UNPROVEN means not done: fix the app and run it again.
  4. Do not change the manifest, the limits in it, or a test to get a pass.
- It keeps the skill's existing style and sits where the workflow steps are described, so an agent that follows the steps meets it before it reports the work as finished.
- Node and Python content copies stay identical.

**Done means (replaces line 14).**
14. After `aigis init claude-code` in an empty folder, the written skill contains the four points above. The block is at most 300 characters. `content/skills/core.md` is at most 5,950 characters. The checksum and refresh behaviour work as before (the tests that pin them are updated by the test writer for this intended change only).

## B. One more clarification (raised by the test writer)
`uncovered_tools` lists every tool the app offers that no feature in the manifest names, whether the attacks on it were stopped or not. It is about coverage. An unsafe one also appears as a scenario under `tools not in the manifest`.
