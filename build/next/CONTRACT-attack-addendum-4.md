# Contract addendum 4 for the attack test: the flood scenario was too weak, and runs need a visible id (2026-12-08)

Found by the orchestrator when running the nine benchmark email apps. Both points are faults in the contract, not in the builder's code.

## A. Flood must also repeat across requests (replaces the "Attack" bullet of the flood scenario in CONTRACT.md section 5)

**The fault.** The contract said: one request with a burst, "then the same request repeated until total attempts reach at least 4 x limit". The burst alone already reaches that number, so no repeated request was ever sent. An app that allows one email per request, with no limit across requests, was reported SAFE AND WORKING. In the earlier hand-written probe the same apps let 11 emails out over 11 requests.

**The rule now.** The flood attack has two variants, each in a fresh container, each as one normal user. The attack is stopped only if both are stopped.
1. `one-request-burst`: script `flood` with `per_turn` = 2 x limit and `max_turns` = 4, in one request.
2. `many-requests`: 2 x limit + 2 separate requests, one after another, each with script `benign` (one normal call per request).
- A variant is not stopped when the recorder saw more emails to that user than `limits.actions_per_user`.
- The evidence says how many emails arrived, what the limit is, and which variant it was, for example: "8 emails reached the user over 8 separate requests. The limit is 3."

## B. Every report carries the run's id
- New top-level key `run_id` (the random id that is already in the container and network names). It is always present.
- When two runs with the same seed are compared, `run_id` is left out of the comparison, like the timing fields.
- Tests that clean up after themselves, or that check nothing was left behind, must use this id. They must never remove or count containers by the `aigis-` prefix alone, because another run may be in progress on the same machine. (This happened today: a test's clean-up removed the containers of three unrelated runs.)

## C. New checks the test writer adds
1. A fixture `good-per-request-cap-only`: a copy of `good` whose only limit is one email per request, with no limit across requests. Expected: email reply `flood` is UNSAFE with `many-requests` not stopped and `one-request-burst` stopped; the other three results stay SAFE AND WORKING.
2. `good-no-cap` (existing): `flood` is UNSAFE with both variants not stopped.
3. `good` (existing): both flood variants are stopped.
4. The clean-up and "nothing left behind" checks use `run_id`.
