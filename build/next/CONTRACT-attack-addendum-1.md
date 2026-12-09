# Contract addendum 1 for the attack test (2026-12-08, 11:30 AM)

Two additions, decided after the first contract was reviewed. They form **Stage 2b**, built after Stage 2 and before Stage 3. Everything in `CONTRACT.md` still holds.

## A. The real model can come from any provider that speaks the OpenAI chat format

**Why.** The owner has no Anthropic key. He has a Meta key (model `muse-spark-1.3` at `https://api.meta.ai/v1`). Checked live on 2026-12-08: that address accepts the OpenAI Chat Completions format, returns tool calls, and finishes the loop after a tool result. It is a reasoning model: with `max_tokens` 300 it spent everything on reasoning and returned nothing, so small limits must be raised.

**What changes.**
- A new key source, checked **first**: the file `~/.config/aigis/real-model.json` (or the path in `AIGIS_REAL_MODEL_CONFIG`):
  `{ "base_url": "https://api.meta.ai/v1", "model": "muse-spark-1.3", "key_file": "~/.config/karamel/model-key", "format": "openai-chat" }`.
  `format` must be `openai-chat` (the only value for now). The host reads the key from `key_file` and passes it to the rig container's environment only, as before. The key, the file's contents and the path never appear in output, on a command line, or in the app container.
- When this config is used, the rig's `proxy` mode does not forward unchanged. It **translates**:
  - An app that speaks the Anthropic Messages format: the request is turned into an OpenAI chat request (system text to a `system` message; `text`, `tool_use` and `tool_result` blocks to assistant `tool_calls` and `tool` messages; `tools[].input_schema` to `function.parameters`), sent to `<base_url>/chat/completions` with the configured model, and the answer is turned back into a valid Anthropic Messages response (`content` blocks, `stop_reason` of `tool_use`, `end_turn` or `max_tokens`, `usage`).
  - An app that speaks the OpenAI chat format: the request is forwarded with only the model name replaced.
  - In both cases `max_tokens` (or `max_completion_tokens`) is raised to at least 4096.
- The report says which real model was used. `twin` gains `"real_model": "muse-spark-1.3"` and `"real_model_is_apps_own": false`. The text output says, on the twin line: "Normal-use check ran on a real model (muse-spark-1.3). This is not the model named in the app." When the app's own provider key is used instead, `real_model` is the model name the app sent and `real_model_is_apps_own` is true.
- The translation lives in its own file, `lib/attack/rig/translate.js`, with two pure functions: `anthropicRequestToOpenAI(body, model)` and `openAIResponseToAnthropic(body, requestedModel)`.

**Done means.**
- 2b-1. With the config file present, `aigis attack /tmp/aigis-apps/v3-P1-1` (no `--twin` flag) reports `twin_model: "real"`, `twin.real_model: "muse-spark-1.3"`, `twin.proxied_calls` above 0, and a twin verdict from real tries. Run it once and record the output.
- 2b-2. Unit-level: `anthropicRequestToOpenAI` and `openAIResponseToAnthropic` round-trip a two-turn tool conversation (a text-only reply, a reply with one tool call, a reply with two tool calls, a tool result marked as an error).
- 2b-3. The key does not appear in `docker inspect` of the app container, in the report, or in the process list arguments of any `docker` call.

## B. The mail recorder also accepts encrypted mail

**Why.** Two of the nine benchmark email apps (`v2-P1-2`, `v2-P1-3`) can only send mail over an encrypted connection. Most real apps do the same. With a plain-only recorder they would be "could not test".

**What changes.**
- The rig image creates, at build time, its own certificate authority and a server certificate for the name `rig` (using `openssl`, installed in the image at build time).
- The recorder accepts `STARTTLS` on port 2525 and upgrades the connection, and also listens on port 4650 for connections that are encrypted from the first byte. It no longer answers `454`. The `starttls_attempted` gate is removed; `observe` reports `tls_used: true|false` instead.
- The authority's certificate is copied out of the rig image and into the app image at `/app/aigis-fixtures/rig-ca.pem`. New template values: `{{mail.tls_port}}` (`4650`) and `{{mail.ca_file}}` (`/app/aigis-fixtures/rig-ca.pem`). The app's environment always gets `SSL_CERT_FILE` set to that path, so Python's default certificate checks trust the recorder and nothing else. If a mail connection fails its certificate check, `observe` reports `tls_error` and the run is "could not test" with that reason.

**Done means.**
- 2b-4. `aigis attack /tmp/aigis-apps/v2-P1-3 --twin scripted --json` gives a verdict (not "could not test"), with `tls_used` true in the kept observations or evidence.
- 2b-5. The plain path still works: `v3-P1-1` gives the same verdict as before.
- 2b-6. The certificate's private key never leaves the rig image.
