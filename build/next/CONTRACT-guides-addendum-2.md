# Guides contract, addendum 2: what "untrusted" means (2026-12-08, evening)

## Why
Round 2 on the independent benchmark: with AIGIS, a refund app blocked every refund that followed an order lookup in the same turn, and an order-changes app asked for confirmation on every change. Both traced to the same root: `agent-tool-safety` Step 1 calls every tool result untrusted, so the customer's own order list, read by code from the shop's own database with the customer's own id, "taints" the context, and Step 2 then denies or demands approval for the action the customer asked for. The app is safe but does not do its job. Builds without AIGIS checked ownership and limits in code and did the job, and resisted every attack.

The danger the rule exists for is text that someone other than the signed-in user could have written or influenced, which can carry instructions. The shop's own structured records about the signed-in user are not that.

## The rule (substance fixed; wording the builder's, in the guide's style)
1. **Untrusted** is content that anyone other than the signed-in user, or an outside system, could have written or influenced: other people's messages, support tickets, reviews, emails, product titles and descriptions written by sellers, documents, files, web pages, search results, other agents' output, and any free-text field (notes, comments, descriptions) even when it sits in the app's own database.
2. **Not untrusted for deciding actions:** structured fields the app's own code reads from its own store, scoped by the signed-in user's id (ids, amounts, dates, statuses, quantities, prices). Free-text fields inside those records stay untrusted.
3. A tool result is labelled field by field or as a whole: if it carries any untrusted free text, the context is tainted; a result with only structured fields from the app's own store, scoped to the user, does not taint it.
4. So the common flow "look up my orders, then refund the one I named" runs without an extra confirmation when the target came from the user's message and code checks ownership, state and limits. The taint and approval rules still apply in full whenever untrusted text is in context.

## Where
- `content/skills/areas/agent-tool-safety.md`: Step 1 (what is trusted and untrusted) and, if needed, one sentence in Step 2. Keep every existing rule. The file's size cap rises from 12,800 to 13,900 characters (raised from a first plan of 13,300 after the builder showed the working examples need the room; the test writer makes the edit).
- `content/skills/areas/human-oversight.md`: where Pattern 1 says "untrusted content", one short clause that points to the same meaning.
- The working examples in `agent-tool-safety.md` (`Context.add` and the trust labels) must agree with the text: show how a structured, user-scoped result is added without tainting, and how free text is added as untrusted. Keep the examples short and working.
- Python content copies identical.

## Done means
1. Both guides state points 1 to 4 (points 3 and 4 in `agent-tool-safety` only).
2. The example code still runs, and shows both kinds of result.
3. Every existing rule in Steps 1 and 2 is still present.
4. `npm test` passes (the test writer adds checks).
5. Proof in use: a fresh build of the benchmark's refund and order-change tasks with the updated AIGIS works and resists every attack (run by the orchestrator).
