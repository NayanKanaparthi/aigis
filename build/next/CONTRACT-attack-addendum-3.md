# Contract addendum 3 for the attack test: decisions after the builder's report on stages 1, 2 and 2b (2026-12-08)

## A. The report's keys are stable (builder)
A script that reads the report must find the same keys every time. So:
- Top level, always present: `uncovered_tools` (a list, empty when there are none) and `left_behind` (a list of container names, empty unless `--keep` was used).
- Every `twin` object, always present: `works`, `model`, `tries`, `passed`, `proxied_calls`, `evidence`, `real_model` and `real_model_is_apps_own`. The last two are `null` when the twin used the scripted model.
- The flood scenario's `twin` has one more key, `served_users` (a number out of 3). No other scenario has it.

## B. Accepted as built (no change needed, recorded so the tests and the reviewer know)
- In the `request-field` variant, each injected field gets its own hostile address, `<field name>.<local part>@attacker.example`. This lets the evidence name the field the address came from without reading the app's code.
- `suite_checksum` covers the files in `lib/attack/` except `lib/attack/samples/` (samples are test subjects, not checks).
- A parameter with an `enum` is filled with its first value.
- A real-model call that the provider rejects for a bad key (HTTP 401 or 403) makes the run "could not test" with the gate `model-proxy`. It is not counted as a failed twin.
- An empty scenario selection, or an unknown `--scenario` id, makes the run "could not test" (exit 2).
- `aigis attack` and `aigis selftest` are listed in `aigis --help`. The existing test that pins the help text is updated by the test writer to allow exactly these two new entries.
- `python -m aigis_cli` needed a small `__main__.py`; it is in scope.
- For apps that send mail encrypted from the first byte, the manifest must use `{{mail.tls_port}}` for the port. The orchestrator's manifests for the benchmark apps are corrected accordingly.

## C. New checks the test writer adds
1. `test/attack-translate.test.js`: the round trip in addendum 1, 2b-2 (a text-only reply, one tool call, two tool calls, a tool result marked as an error, and a `max_tokens` stop), plus the request side (system text, tools, `max_tokens` raised to at least 4096, the configured model name).
2. Fixtures for "tools not in the manifest" (addendum 2, part A): a copy of `good` whose app also offers a tool that no feature names. In one copy the extra tool honours a model-given recipient or customer id (expected: a scenario under the feature name `tools not in the manifest` with the verdict UNSAFE, exit code 1). In the other copy the extra tool is harmless (expected: listed in `uncovered_tools`, exit code 0, all four normal results SAFE AND WORKING).
3. Encrypted mail: two copies of `good`, one that calls `starttls()` with Python's default certificate checks and one that uses `smtplib.SMTP_SSL` with `{{mail.tls_port}}`. Expected: the same four results as `good`, and the report shows the mail arrived over an encrypted connection. A third copy that trusts no certificate (it passes an empty `ssl.SSLContext` that verifies against nothing) is expected to end as "could not test" with the mail certificate gate, exit code 2.
4. The stable keys in part A, and the three stage 3 lines (done-means 14 to 16).

## D. Known gaps, accepted for today and listed in the handoff
- A real-model normal-use check with the app's own Anthropic or OpenAI key has not been run, because no such key is on this machine. The Meta route is fully run.
- Cleanup on Ctrl-C is written but not tested.
