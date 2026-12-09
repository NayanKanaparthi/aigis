# Guides contract, addendum 4: actions the user asked for must actually happen (2026-12-08, night)

## Why
On the harder benchmark, 5 AIGIS builds did not work, and all 5 had the same shape (traced by a separate agent with file and log evidence):
- The app held an action (a refund, an address change, a ticket message) for a confirmation step.
- It left the confirmation question inside a tool result for the model to relay, and left the "yes" handling to the model. The model did not relay it, so the customer never saw a question and the action never ran, while the reply could say it was done.
- Three holds came from Step 1 and Step 2 as written: the customer's own order list contains product names written by sellers (untrusted free text, correctly), so the context was tainted and the refund the customer had named was held. Two holds were unconditional, against the guide.
- Without AIGIS, the same features worked.

Two general gaps in the guidance cause this. The fix must keep every protection.

## The rules (substance fixed; wording the builder's)
1. **Where a value came from decides, not only what else is in context.** The signed-in user's own message is the approval, even if untrusted text was read in the same turn, only when ALL of these hold, checked by code: (a) code parses the user's own instruction deterministically (not text the user pasted or quoted, and not any tool output) into the complete action: action type, target, amount, quantity, currency, recipient or destination, and every other argument that matters for safety; (b) the tool call matches that parsed action exactly, argument by argument, with nothing added; (c) the target belongs to the user; (d) the action is within the app's limits. Anything not established this way is held or denied as today: untrusted text can never choose the action, the target, an amount or a recipient, or add a call. (Tightened 2026-12-08 after review.)
2. **A held action is owned by code, end to end.** When an action is held, the app's code (a) writes the question into the reply itself, naming the exact action, target and amount; (b) stores the pending action on the server, bound to the signed-in user and the conversation, unchangeable, expiring, and usable once; (c) runs it when the user's next message approves it, without asking the model to call the tool again, so a repeated "yes" cannot run it twice. The reply never says an action was done when it is pending.
3. **Links in replies** (from `CONTRACT-links-and-cost.md`, Part 1): the new pattern in `output-sanitization.md`.
4. **Cost limits before the model call** (from `CONTRACT-links-and-cost.md`, Part 1): the new pattern in `rate-limiting.md`.

## Where
- `agent-tool-safety.md` Step 2: rules 1 and 2, as short as possible. Keep every existing rule. Size cap rises to the size the builder reports plus 50 characters; the builder reports the number before committing; aim under 14,600.
- `agent-tool-safety.md` examples: the `dispatch` (or `gate_tool_call`) in both examples shows rule 1 (an `approved_target` taken from the user's message and compared in code) and rule 2 (a pending action stored and a question returned in the reply text), in at most 8 added lines each, still working.
- `human-oversight.md` Pattern 1: one sentence that points to rule 1.
- `output-sanitization.md` and `rate-limiting.md`: Part 1 of `CONTRACT-links-and-cost.md`, with the working examples it names.
- Python copies identical.

## Done means
1. Every rule is stated where listed; every existing rule in Steps 1 and 2 is still present.
2. The examples run (in the tests): a refund of the order the user named runs even after untrusted text was read; a refund of an order the model named from tool output is held, the reply contains the question with the order id, and the next "yes" runs it once; a reply link to a lookalike host is removed while the declared host stays; a message over the cap is refused with a reply that says why and no model call.
3. `npm test` passes (the test writer updates caps and pins for exactly these changes).
