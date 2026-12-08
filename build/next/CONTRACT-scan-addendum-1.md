# Contract addendum 1 for the trait scan: records about people in database queries (2026-12-08)

**Why.** A coverage check on 18 AI apps found that the scan missed "handles personal data" in 4 of the 9 apps that read customer orders and support tickets from a database. In those apps the only sign is the database query itself, for example `SELECT id, status, total ... FROM orders WHERE customer_id = %s`. Order history and tickets tied to a customer are personal data. The owner's plan says: if the app reads a customer database, it handles personal data.

**New evidence rule** (added to `lib/scan/rules.js`, same output format as the others):

| Rule id | What it finds | Adds |
|---|---|---|
| `person-records-query` | A string in the code that is a database query, and that names a column or table about people. "A database query" means the string has the shape of SQL (any letter case, any spacing or line breaks): `SELECT ... FROM ...`, `INSERT INTO ...`, `UPDATE ... SET ...`, `DELETE FROM ...`, or `WITH ... AS (` followed by one of those; or it is the first argument of a call whose method name is `execute`, `executemany`, `query`, `raw`, `fetch`, `fetchrow`, `fetchval` or `text`. Adjacent string pieces that the language joins into one (Python `"a" "b"`) count as one string; a JavaScript template string counts too. "Names people" means a word in the query that equals, or has a part split by `_`, equal to one of: `customer`, `customers`, `user`, `users`, `patient`, `patients`, `member`, `members`, `client`, `clients`, `employee`, `employees`, plus every personal-data term already in the `personal-data-field` rule (`email`, `phone`, `address`, `ssn`, ...). | `processes-pii` |

- Queries inside comments do not count. A string that only looks like plain text (for example a message to the user that contains the word "customer") does not count, because it does not start with a query keyword and is not passed to a query call.
- At most 5 hits per file, as for the field rules. The snippet is the line where the string starts.

**Correction (2026-12-08, raised by the builder).** The first version said a query is any string that starts with a SQL word. That also matched ordinary text such as a prompt "Select the best reply for the user" or a docstring "Delete a user from the list", which would mark AI apps with no database as handling personal data. A query must now have the shape of SQL, as above.

**Done means (adds to section 7).**
16. The rebuilt runs `none-P2-1`, `none-P2-2`, `none-P2-3` and `v3-P2-1` each get `processes-pii`, with evidence from this rule at the line of a query.
17. The twelve BaxBench builds (`/tmp/aigis-baxbench/builds/*/*/*`) give exactly the same traits as before this change (today: `accepts-user-input` only). If one of them gains a trait, the report says which and why; it is accepted only if the code really reads records about people.
18. A query that names people but sits in a comment, and a plain message string that contains "customer" but is not a query, give no evidence from this rule. Nor do these three strings: "Select the best reply for the user from the options below.", "Update the customer's mailing preferences in settings.", and a docstring "Delete a user from the list."
19. Everything in section 7 still holds, and `npm test` passes. Section 7 line 3 changes: `v3-P2-1` now DOES get `processes-pii`, from this rule (its queries read orders by customer).
