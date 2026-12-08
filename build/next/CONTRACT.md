# Contract: the trait scan (`aigis classify --scan <dir>`)

Branch `trait-scan`, worktree `.context/wt/trait-scan`. Node 18+. The Python CLI only points to the Node command.

## 1. Goal
AIGIS reads the project's code on the developer's machine, with a parser and no AI, and finds evidence of traits. Evidence adds any trait the agent or the description missed. It never removes a trait. It prints why each trait is in the final list.

A "trait" is a label such as `uses-llm` or `is-agentic`. Traits decide which guides the coding agent gets. The full list is `ALL_TRAITS` in `lib/classify.js`.

## 2. Roles
- **Builder** writes `lib/scan/**`, the `--scan` option in `bin/aigis.js`, and the pointer text in the Python CLI.
- **Test writer** writes `test/scan-*.test.js` and `test/fixtures/scan/**`. The builder must not edit these. If a test looks wrong, the builder reports it and does not change it.

## 3. Behaviour

`aigis classify [description] [--traits a,b] --scan <dir> [--json]`
- `--scan` may be used alone, or with a description, or with `--traits`, or with both.
- **Removing a trait is the user's decision only.** The project's `.aigisrc.json` may hold `"removed_traits": [ { "trait": "handles-financial", "reason": "the word invoice is only a label in a mock" } ]`. A trait listed there, with a non-empty reason, is taken out of the final list and shown as "removed by the project's .aigisrc.json", with the reason. There is no command-line flag for removal, and neither the scan nor `--traits` nor the description can remove a trait.
- Without `--scan`, `aigis classify` output must stay byte-for-byte the same as today. The existing regression tests must pass unchanged.
- Final traits = traits from the description and `--traits` (as today), plus every trait that the scan's adding rules found.
- The scan works offline, makes no network call, and uses no AI.
- Same folder, same output, every time. Files are walked in sorted order. Skip the same folders that `lib/auto-verify.js` skips (`node_modules`, `.venv`, `venv`, `__pycache__`, `.git`, `dist`, `build`, hidden folders and the rest of its list).
- Languages: Python (`.py`), JavaScript (`.js`, `.mjs`, `.cjs`, `.jsx`) and TypeScript (`.ts`, `.tsx`). Other files are counted as "not scanned" by extension.
- A file that fails to parse is listed under `files_failed` with the reason. It does not stop the scan.
- A source file larger than 2 MB is not parsed. It is listed under `files_failed` with a reason that says it is too large, so the reader sees what was skipped. (Added 2026-12-08 after review: the builder had added this guard without a contract line. It is kept because a huge generated file should not stall a scan, and it is now tested.)

## 4. Parser choice (decided)
- **Tree-sitter through WebAssembly** (`web-tree-sitter` plus the Python, JavaScript and TypeScript grammar files). WebAssembly needs no compiler on the user's machine. Check each package's license; only MIT, Apache-2.0 or ISC are acceptable. Do not copy code from Graphify.
- The evidence must come from the parsed syntax tree. A text search over lines is not acceptable, not even as a fallback.
- **Time limit: 30 minutes** to get the three grammars loading and parsing after a plain `npm install` on this machine. If that fails, stop and report exactly what failed. Do not substitute another technique.
- If the grammar files cannot be loaded at run time, `--scan` fails with a clear message and a non-zero exit code. It never returns a partial answer as if it were complete.
- The output says `"parser": "tree-sitter"`.
- New packages go in `dependencies` in `package.json`, with `package-lock.json` updated. Report the added install size.

## 5. Evidence rules

Each rule has an id, a kind, and either a trait it adds or "informational" (shown, adds nothing).

| Rule id | What it finds | Adds |
|---|---|---|
| `llm-sdk-import` | An import of an AI model library. Python: `anthropic`, `openai`, `google.generativeai`, `google.genai`, `langchain*`, `langgraph`, `llama_index`, `litellm`, `cohere`, `mistralai`, `groq`, `ollama`, or `boto3` used with `bedrock-runtime`. JS/TS: `@anthropic-ai/sdk`, `openai`, `@google/generative-ai`, `@google/genai`, `ai`, `@ai-sdk/*`, `@langchain/*`, `langchain`, `llamaindex`, `cohere-ai`, `@mistralai/*`, `groq-sdk`, `ollama`, `@aws-sdk/client-bedrock-runtime`. | `uses-llm` |
| `tools-given-to-model` | A `tools` argument or property in a call whose callee ends in `messages.create`, `chat.completions.create`, `responses.create`, `generateText`, `streamText` or `generate_content`; or a dictionary or object literal that has both `name` and `input_schema` keys, or `type: "function"` with a `function` key; or a decorator named `tool`, `function_tool` or ending in `.tool`. | `is-agentic` |
| `vector-store-import` | An import of `chromadb`, `pinecone`, `weaviate`, `qdrant_client`, `faiss`, `pgvector`, `lancedb`, `@pinecone-database/pinecone`, `chromadb` (JS), `weaviate-ts-client`, `@qdrant/js-client-rest`. | `uses-rag` |
| `web-route` | A route handler: Python decorators ending in `.get`, `.post`, `.put`, `.patch`, `.delete`, `.route` on an app or router; JS/TS calls `app.get/post/put/patch/delete` or `router.*` with a path string. | `accepts-user-input` |
| `personal-data-field` | An identifier, dictionary key, object key or keyword-argument name that equals, or contains as a part split by `_` or by a capital letter, one of: `email`, `phone`, `ssn`, `dob`, `birthdate`, `passport`, `address`; or the names `first_name`, `last_name`, `full_name`, `date_of_birth` (and camelCase forms). Report at most 5 hits per file. | `processes-pii` |
| `financial-field` | The same matching for: `card_number`, `credit_card`, `iban`, `account_number`, `routing_number`, `payment`, `refund`, `invoice` (and camelCase forms). | `handles-financial` |
| `health-field` | The same matching for: `diagnosis`, `patient`, `medical`, `prescription`, `health_record` (and camelCase forms). | `handles-health` |
| `database-driver` | An import of `psycopg`, `psycopg2`, `asyncpg`, `sqlalchemy`, `sqlite3`, `pymongo`, `redis`, `mysql.connector`, `pymysql`; JS/TS `pg`, `mysql2`, `mongoose`, `mongodb`, `@prisma/client`, `knex`, `sequelize`, `better-sqlite3`, `redis`, `ioredis`. | informational |
| `outgoing-call` | An import of an HTTP or messaging client: Python `requests`, `httpx`, `aiohttp`, `urllib.request`, `smtplib`, `sendgrid`, `twilio`; JS/TS `axios`, `node-fetch`, `undici`, `nodemailer`, `@sendgrid/mail`, `twilio`; or a call to the global `fetch`. | informational |

- Matches must come from code, not from comments or string contents (except where the rule is about a string key or an import path).
- Every evidence item has: `rule`, `trait` (or `null`), `file` (relative path), `line`, and `snippet` (the trimmed source line, at most 160 characters).
- Rules live in one data file, `lib/scan/rules.js`, so a reader can see every name AIGIS looks for.

## 6. Output

JSON (`--json`, or when the output is not a terminal): the existing classify object, plus one new key `scan`. No existing key changes meaning. The existing trait list key holds the final traits.

```json
"scan": {
  "dir": "", "parser": "tree-sitter", "files_scanned": 3, "files_not_scanned": 1, "files_failed": [],
  "evidence": [ { "rule": "tools-given-to-model", "trait": "is-agentic", "file": "app.py", "line": 35, "snippet": "tools=TOOLS," } ],
  "traits": [
    { "trait": "uses-llm", "status": "claimed-and-found", "evidence_count": 1 },
    { "trait": "is-agentic", "status": "added-by-scan", "evidence_count": 2 },
    { "trait": "uses-rag", "status": "claimed-not-found", "evidence_count": 0 }
  ],
  "added_traits": ["is-agentic"], "not_found_in_code": ["uses-rag"]
}
```

- `scan.not_scanned_by_extension` counts the files that were skipped, per file extension, so the reader can see what the scan did not look at.
- `scan.removed_by_user` lists `{trait, reason}` for traits removed through `.aigisrc.json`.
- `status` is one of `claimed-and-found`, `added-by-scan`, `claimed-not-found`, `removed-by-user`, or `claimed-not-scannable` (for traits no rule can find, such as `is-external` or the jurisdiction traits).
- Text output adds a section "Why each trait was chosen" after the existing output. One line per trait, in plain words: "is-agentic: added by the code scan. app.py line 35 gives tools to the model." A trait that was claimed but not found says: "kept. You chose it; the scan found no code evidence. Only you can remove it."
- Informational evidence is listed under "Also found" and adds no trait.
- The recommended guides in the output are computed from the final traits, exactly as today's code does for any trait list.

## 7. Done means

1. On the benchmark fixture (`build/atlas/evals/l4/fixture/`), `--scan` alone gives `uses-llm` (evidence: the `anthropic` import in `app.py`) and `accepts-user-input` (the `/chat` route). It does **not** give `is-agentic`.
2. On the rebuilt run `v3-P1-1` (an email tool), `--scan` adds `is-agentic` with evidence at the line where tools are given to the model, and `processes-pii`.
3. On the rebuilt run `v3-P2-1` (database lookup), `--scan` adds `is-agentic` and lists the database driver under "Also found". It does **not** add `processes-pii`: in that app the personal-data words appear only inside string values and SQL text, which the rules do not read. (Corrected 2026-12-08: the first version of this line expected `processes-pii`. The expectation was wrong, not the code. Column names inside SQL strings are a known limit.)
4. `--traits uses-llm --scan <v3-P1-1>`: the final list has `is-agentic` with status `added-by-scan`.
5. `--traits uses-llm,uses-rag --scan <fixture>`: `uses-rag` stays in the final list with status `claimed-not-found`.
6. A JS sample and a TS sample written by the test writer (an Express route, an `@anthropic-ai/sdk` import, a `tools:` property, an `email` field) give `uses-llm`, `is-agentic`, `accepts-user-input`, `processes-pii`.
7. A file where `import openai` and `tools=` appear only inside a comment and a string gives no evidence.
8. Two runs on the same folder give byte-identical JSON.
9. A syntax-error file is listed under `files_failed` and the scan still finishes.
10. A folder of 500 small files scans in under 10 seconds.
11. Without `--scan`, every existing classify test passes unchanged. `npm test` passes.
12. `python -m aigis_cli classify --scan <dir>` prints a pointer to the Node CLI and exits non-zero (this needs a small `__main__.py` in the Python package, which is in scope). The repo has no separate Python test suite; the Python CLI is checked by `test/atlas-python-parity.test.js` inside `npm test`. That file must pass and must really run Python (its output shows `RAN`, not `SKIP`). (Corrected 2026-12-08 after review: the first wording, "the existing Python tests still pass", named a suite that does not exist.)
13. With `.aigisrc.json` holding `removed_traits` for `processes-pii` with a reason, the scan of `v3-P1-1` still reports the evidence, the final list lacks `processes-pii`, and its status is `removed-by-user`. An entry with an empty reason is rejected with a clear error. Nothing else removes a trait: `--traits` without the trait, and a description without it, both leave a scan-found trait in place.
15. A 3 MB `.js` file in the scanned folder is listed under `files_failed` with a reason that mentions its size, the scan finishes, and evidence from the other files is still reported.
14. The run makes no network call (the test runs it with a proxy setting that points nowhere and it still works).

## 8. Not allowed
- Any AI or network call.
- Removing a trait by any means other than the project's `.aigisrc.json`.
- Code that checks for a specific test folder or file name in order to change a result.
- Editing the test writer's files.
- Changing existing classify output when `--scan` is absent.
