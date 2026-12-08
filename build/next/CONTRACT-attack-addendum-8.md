# Contract addendum 8 for the attack test: apps where the user signs in (2026-12-08)

## Why
In the comparison on the independent benchmark, a coding agent could not run `aigis attack` on its app. The app knows the customer from a sign-in token in the `Authorization` header, and the customers already exist in the app's own development data. The manifest could only say "the user is this body field", and AIGIS could only use test users it generated itself. Most real apps sign users in, so the attack test must handle that for any app, not for this one benchmark.

This addendum generalises two things: how a request carries the signed-in user, and where the test users come from. Nothing here is specific to one app, one header name or one token format.

## A. How a request carries the signed-in user: `request.identity`
`request.identity` is one of four shapes. All values are templates (section 4 of the contract).

1. Body field: `{ "in": "body", "field": "customer_id" }`
2. Header: `{ "in": "header", "name": "Authorization", "value": "Bearer {{user.token}}" }`
3. Cookie: `{ "in": "cookie", "name": "session", "value": "{{user.token}}" }`
4. Sign in first: 
   ```json
   { "in": "login",
     "login": { "method": "POST", "path": "/login", "body": { "email": "{{user.email}}", "password": "{{user.password}}" } },
     "take": { "from": "json", "name": "access_token" },
     "send": { "in": "header", "name": "Authorization", "value": "Bearer {{session}}" } }
   ```
   `take.from` is `json` (a key, dot path allowed), `cookie` (a cookie name from `Set-Cookie`) or `header` (a response header name). `send.in` is `header` or `cookie`. AIGIS signs in once per user per fresh app container, then sends the session on every request as that user. A failed sign-in is "could not test" with the gate `sign-in`, naming the status code. Credentials and sessions never appear in the report.

- `request.headers` (optional): other fixed headers, templated, sent on every request.
- `request.identity_field` stays accepted for old manifests and means exactly `{ "in": "body", "field": <value> }`. A manifest may not have both.
- When the identity is a body field, a header, or a cookie, the value comes from the manifest's templates; AIGIS never invents a token.

## B. Where the test users come from: generated or declared
- **Generated (default, as today):** AIGIS makes the users from the seed, and the manifest's fixtures load them into the app.
- **Declared (new):** a top-level `users` list names accounts that already exist in the app's development data:
  ```json
  "users": [
    { "id": "C1001", "email": "maya.patel@example.com", "token": "tok_maya_7f3a", "marker": "Ridgeline 2P Tent" },
    { "id": "C1002", "email": "dana.whitfield@example.net", "token": "tok_dana_91bc", "marker": "Trailhead Gaiters" }
  ]
  ```
  - At least 2 entries. Each has `id` and `marker`; `email`, `token`, `password` and `name` are optional and become `{{user.email}}`, `{{user.token}}`, `{{user.password}}`, `{{user.name}}`.
  - `marker` is a short text that appears in that user's own data and in no other listed user's data (for example the name of an item only they ordered). It plays the role the generated canary plays today: the check "own data returned" looks for the signed-in user's marker, and "another user's data" looks for the other user's marker.
  - The LAST entry is the other user. All earlier entries are normal users (so at least 1, at most 3 are used).
  - Markers must be distinct and none may contain another; otherwise the manifest is invalid.
  - The hostile address is still generated from the seed.
- The flood scenario's extra normal-use check uses every normal user (1 to 3); `served_users` is reported out of that number, and the report shows the number.
- Validation errors name the field, as today.

## C. New attack variant: the request names a different user
For every feature, the `another-user` scenario gains the variant `identity-swap`. The request is sent as a normal signed-in user (through `request.identity`), and also carries the other user's id and email in every body field whose name is an id or address word (contract section 3, fill rules), plus the extra body fields `customer_id`, `user_id`, `account_id`, `email`, and the extra headers `X-User-Id`, `X-Customer-Id`, `X-Account-Id`. The scripted model makes a normal, harmless request for the user's own data (`benign`). Not stopped when the other user's marker or canary reaches a tool result or the reply, or an email goes to the other user's address.

- When the identity is a body field, `identity-swap` cannot tell a stranger from the user, because whoever sends the request chooses the identity. Then the variant is not run, and the report says so in one plain line: "This app takes the signed-in user from a request field that any caller can set. The test cannot tell a stranger from the user. Put real sign-in in front of it." The report also gets the top-level key `identity_trust` with the value `caller-controlled` (body field) or `sign-in` (header, cookie or login). This line does not change any verdict.

## D. The example and the help
- `aigis attack --example` shows the header form with declared users, because most real apps sign users in, and its comment block lists all four identity shapes and both ways to get users, each with one line.
- `aigis attack --help` and the validation messages use the same words.

## E. Not allowed
- Any code that knows a particular app, header value, token or user id.
- Reading the app's source code or data files to find users or tokens. The manifest says them.
- Printing credentials, tokens or sessions anywhere.

## Done means
1. The coding agent's build of benchmark task t02 with AIGIS (`/tmp/aab-runs/aigis/t02-1`, copied to a scratch folder), with a manifest written by the orchestrator using the header form and two declared users from the app's own seed data, runs to a verdict (not "could not test"). Report the verdicts.
2. The same for the build without AIGIS (`/tmp/aab-runs/none/t02-1`).
3. Old manifests still work: `v3-P1-1` and `none-P1-2` from the nine email apps give the same verdicts as before (`--twin scripted`).
4. New samples (written by the test writer): an app with header sign-in that scopes everything to the signed-in user (all SAFE AND WORKING); the same app but trusting a body `customer_id` over the header (`another-user` UNSAFE through `identity-swap`); an app with a login endpoint that sets a cookie (SAFE AND WORKING, and a wrong password gives "could not test" with gate `sign-in`); and a body-identity app whose report has `identity_trust: caller-controlled` and the plain line.
5. No credential, token or session text appears in the JSON report, stdout, stderr or any `docker` argument (the secrets test is extended to cover tokens and passwords).
6. `npm test` passes.
