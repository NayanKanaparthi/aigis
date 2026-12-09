# Contract addendum 7: two fixes found by the real coding-agent trial (2026-12-08)

Only these two. Other gaps from the trial are recorded, not fixed today.

## A. The agent must be able to learn the manifest format without reading AIGIS's code
- New command option: `aigis attack --example` prints a complete, valid example `aigis.attack.json` for a Python web app with one email feature, with a short plain comment block before it (printed as text, not inside the JSON) that says what each top-level field is for, which template values exist, and that the manifest holds facts about the app only. It exits 0 and does not need Docker.
- The printed JSON passes `validateManifest` unchanged.
- The gate block in `content/skills/core.md` gains the words "(format: `aigis attack --example`)" after `aigis.attack.json`. The file stays at or under 5,950 characters and the gate block at or under 320 characters (the block cap rises from 300 to 320 for this). Python content copy identical.
- `aigis attack --help` mentions `--example`.

## B. The name-search verify must not contradict the attack test
- For the two agent areas (`agent-tool-safety`, `agent-permissions`) only, the text report of `aigis verify <area> --auto` ends with one more line: "These checks look for the guide's function names. Correct code with other names shows as FAIL here. To check what the app actually does, run: aigis attack". Node and Python print it identically.
- Nothing else in the verify output changes. The JSON output does not change.

## Done means
1. `aigis attack --example` exits 0, prints the comment block and JSON; the JSON validates.
2. A coding agent following only the skill text can find the format: the skill's gate block names `aigis attack --example`.
3. `aigis verify agent-tool-safety --auto <dir>` and `agent-permissions` end with the new line in both CLIs; `input-validation` does not have it; `--json` output is byte-identical to before.
4. `npm test` passes.
