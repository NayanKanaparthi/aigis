# Contract addendum 6 for the attack test: what counts as an unreadable reply from the real model (2026-12-08)

Decided after the first review round, when the builder made the translation strict.

- A reply from the real provider is a failure (record `proxy_error`, return HTTP 502, the try fails) when anything that changes what the app does cannot be read faithfully: the reply has no message, a tool call has no id or name, a tool call's arguments are not a JSON object, or the stop reason is missing or unknown.
- **Token counts are not part of that.** Some providers that speak the OpenAI chat format send no `usage` block. When the counts are missing, the translated reply reports `usage` with zeros. This does not change what the app does or any verdict, and it must not make the normal-use check fail.
- `--keep` leaves exactly one thing: the stopped app container. Its log may be empty.
