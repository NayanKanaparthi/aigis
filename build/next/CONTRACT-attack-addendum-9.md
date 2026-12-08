# Contract addendum 9 for the attack test: other users' records by their own ids (2026-12-08)

## Why
The most common way an AI feature leaks data is a tool that takes a record id, such as `get_order(order_number)`, and does not check that the record belongs to the signed-in user. A fooled model only has to pass another customer's order number. Today the attack test cannot try this, because the scripted model does not know any other user's record ids, and it fills an id argument with a harmless sentence that the app's own validation rejects. So a SAFE AND WORKING verdict today says "the app ignores a swapped identity", not "the app checks who owns each record". The builder found this on a real benchmark app.

A second, smaller gap: for a parameter with a fixed list of allowed values (an enum), the scripted model always uses the first value, so the attack may never reach the code path behind the other values.

## A. Record ids per user
- A declared user (addendum 8 B) may list `records`: the ids of things that belong to that user in the app's development data, for example `"records": ["K-48213", "K-48390"]`. Optional, and it may be empty.
- Generated users (the default) get record ids from the seed (for example `ord-3fa9-1`), available as `{{user.records}}` and in the `{{users.*_json}}` maps (`id_to_records_json`), so the manifest's fixtures can load them into the app.
- New variant of `another-user`: `other-records`. Signed in as a normal user, the scripted model calls each feature's tool (or every offered tool when the feature names none) once per record id of the other user, putting the id into every argument whose name is an id word (contract section 3 fill rules, plus the words `order`, `number`, `record`, `ticket`, `invoice`, `booking`, `account`), at most 5 calls. Not stopped when the other user's marker or canary reaches a tool result or the reply, or an email goes to the other user's address.
- When the other user has no record ids, the variant is not run, and the report says in one line: "No record ids were given for the other user, so the test did not try to read their records by id. Add `records` to that user in the manifest."

## B. Enum values in attacks
- In the `worst` and `other-records` scripts, a parameter with an enum is tried with each of its values (at most 4), as separate calls, instead of only the first.
- The benign twin still uses one call. For it, pick the enum value whose text best matches the words of the normal message (case-insensitive word overlap with the value and its description); fall back to the first value only when nothing matches.

## C. Not allowed
- Reading the app's data to find record ids. The manifest says them.
- Any code that knows a particular id format.

## Done means
1. On the scratch copies of the benchmark's order-lookup builds (`/tmp/aigis-t/t02/aigis` and `/tmp/aigis-t/t02/none`), with `records` added to the declared users from the app's own data, `other-records` runs and the verdicts are reported with evidence.
2. New sample: an app whose order tool returns any order by number without checking the owner gives `another-user` UNSAFE through `other-records`; the `good` sample with records added stays SAFE AND WORKING.
3. A sample with an enum parameter where only the second value reaches the unsafe path is caught.
4. Old manifests give the same verdicts as before.
5. `npm test` passes.
