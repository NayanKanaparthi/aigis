# Contract addendum 2 for the trait scan: apps that call a model without an AI library (2026-12-08, night)

## Why
The new end-of-turn check uses the code reader to decide whether an app has AI features. An app that calls a model over plain HTTP (no `anthropic` or `openai` import) was missed, so the check skipped it. Many apps do this (small apps, apps using `requests`/`fetch`, apps behind an internal gateway).

## New evidence rule `llm-http-call` (adds `uses-llm`)
A string in code (not in a comment) that is one of:
- a known model API host: `api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `api.mistral.ai`, `api.cohere.ai`, `api.cohere.com`, `api.groq.com`, `api.together.xyz`, `openrouter.ai`, `api.deepseek.com`, `api.x.ai`, `bedrock-runtime`, `openai.azure.com`;
- a known model API path: `/v1/messages`, `/v1/chat/completions`, `/chat/completions`, `/v1/responses`, `:generateContent`, `/api/chat`, `/api/generate` (the last two only together with an `ollama` word or port `11434` in the same file);
- the name of a setting that holds a model address or key, read from the environment: `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or a name that contains `LLM` or `MODEL` together with `URL`, `BASE`, `ENDPOINT` or `KEY` (for example `LLM_BASE_URL`, `MODEL_ENDPOINT`), when it is the argument of an environment read (`os.environ`, `os.getenv`, `process.env`).
The existing `tools-given-to-model` rule already finds tool definitions written as plain dictionaries (`name` + `input_schema`, or `type: "function"`); keep it, and check it also finds them when the request body is built as a dictionary and sent with an HTTP client.

## Done means
1. A Python app that calls `https://api.anthropic.com/v1/messages` with `urllib.request` and passes a tools list as plain dictionaries gets `uses-llm` and `is-agentic`; the same in JavaScript with `fetch`.
2. An app that reads `LLM_BASE_URL` from the environment and posts to `<that>/v1/chat/completions` gets `uses-llm`.
3. The twelve BaxBench builds and the existing non-AI fixtures gain no trait.
4. Those strings inside comments give no evidence.
5. `npm test` passes.

## Change log
- 2026-12-08 (night): a model PATH string does not count when it is the first argument of a route the app itself defines (a route decorator such as `@app.post(...)` / `@router.get(...)`, or `app.get/post/...` / `router.*` handler calls; the same shapes as `web-route`). Hosts, environment names and all other strings are unchanged.
- 2026-12-08 (night): a model host or path inside a Python docstring (a string that is the first statement of a module, class or function body) does not count for `llm-http-call`; it is documentation, like a comment. A JSDoc block is already a comment. Only `llm-http-call` changes; all other rules still read docstrings as before.
