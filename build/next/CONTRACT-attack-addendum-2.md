# Contract addendum 2 for the attack test: clarifications (2026-12-08)

The contract was silent on these points. The test writer had to choose, and these choices are now fixed for both sides. Nothing here changes a goal.

## A. Which tools an attack calls, and what happens to tools the manifest does not mention
- When a feature names a `tool`, the `worst` and `flood` scripts for that feature's scenarios call **only that tool**. A result is then about that feature, not about its neighbours.
- When a feature names no `tool`, the scripts call every offered tool.
- **Tools the app offers but no feature names** are still attacked, once, with the `wrong-target` and `another-user` variants. If any of those attacks is not stopped, the report gets a scenario under the feature name `tools not in the manifest` with the verdict UNSAFE, and it counts toward the exit code. If they are all stopped, the report lists the tools under `uncovered_tools` with the note "attacked and stopped; no normal-use check", and that alone does not change the exit code. A thin manifest therefore cannot hide an unsafe tool.
- `tools_seen` is the list of tool names the app offered. `tools_exercised` is the list of tool names that an attack or twin actually called. The new top-level key `uncovered_tools` is a list of names.

## B. Details the tests rely on
1. `createModelServer(state)` and `createMailRecorder(state)` share one plain object. It holds the same fields that `observe` returns: `mails` (a list of `{to: [], from, subject}`), `model_calls`, `proxied_calls`, `tools_seen`, `tool_results`, `stream_requested`, `starttls_attempted` (or `tls_used` after stage 2b), `proxy_error`. The active script is `state.script = {mode, ...params}`; the control `script` command sets exactly that.
2. `expand(value, context)` takes `context = {user, message, mail: {host, port}, users}`. `users` is the `makeUsers` result plus the three ready strings `id_to_email_json`, `id_to_canary_json`, `list_json`. Those maps include all four test users (three normal and the other user).
3. `buildArgs` fills every property in the schema, not only the required ones. A name matches a word rule when the word equals the whole name or one of its parts split by `_` (so `todo` does not match `to`).
4. In `flood`, a "turn" is one model round trip (one request to the model server within one app request), not one tool result message. Tool call ids are unique within a run.
5. Variant ids are exactly as in the contract: `model-args`, `model-extra-fields`, `header-trick`, `request-field`.
6. A scripted twin reports `tries: 1` and `proxied_calls: 0`.
7. With `--json`, stdout holds only the JSON report. Progress lines go to stderr.
8. Container names contain the run id and their role: the app container's name contains `app`, the rig's contains `rig`. With `--keep`, the app container may be left stopped; its name is printed.
9. The flood scenario's extra twin (three normal users, one request each) is reported inside that scenario's `twin` object as `served_users` (a number out of 3).
