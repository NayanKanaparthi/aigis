# Guides contract, addendum 1: approval must not block what the user just asked for (2026-12-08)

## Why
On the independent benchmark, a coding agent with AIGIS built "let customers cancel an order or change its delivery address". Following AIGIS's approval rules, the app asked the customer to reply "yes" before every change, although the customer had just asked for exactly that change. The feature request did not ask for a confirm step, so the feature did not work as requested. The build without AIGIS checked ownership and "not shipped" in code and called the warehouse at once, and it resisted every attack. The diagnosis traced the confirm step to `agent-tool-safety` Step 2 ("side-effect tool ... require approval"; "`always_approve` tools need approval even untainted") and the `human-oversight` Pattern 1 example (every write tool `approval_required: True`).

The rule was too broad. The risk the approval step guards against is an action the user did not ask for: one triggered by text the model read (a document, an email, a tool result), aimed at a target the model chose, or too large to undo. An action the signed-in user explicitly asks for, on their own resource, in this turn, is already the user's decision.

## The rule (substance fixed; wording is the builder's, in each guide's existing style)
1. The signed-in user's own message in this turn counts as approval for an action when all of these hold: it names the action and its target (for example "cancel order K-48610"); the target belongs to the user (checked in code); and no untrusted content (tool output, documents, emails, web pages, other users' text) is in the context of this turn.
2. Ask for a separate confirmation, or a human's approval, when any of these hold: untrusted content is in the context; the model chose a target or amount the user did not name; the action affects many records or other people; it moves money or cannot be undone above a limit the app sets.
3. Ownership, state rules (for example "not shipped yet") and limits are always enforced in code, whether or not approval was given. Approval never replaces them.
4. A confirmation step is still allowed when the product owner asks for one. The guide must not make it the default.

## Where
- `content/skills/areas/agent-tool-safety.md`, Step 2: state points 1 to 3 in at most two sentences, and keep every existing rule in Step 2 (including "Errors deny; a log line is not a restriction", the `dispatch` rule, and where `approval_granted` comes from). The file's size cap rises from 12,600 to 12,800 characters (decided 2026-12-08 after the builder showed the rule cannot fit under 12,600 without dropping security rules; the test writer makes that edit).
- `content/skills/areas/human-oversight.md`, Pattern 1: next to the `approval_required` example, say plainly when a separate approval is needed (point 2) and when the user's own request is the approval (point 1). Keep the example code working; you may add a field or a comment that expresses point 1. Check whether any test caps this file's size before you edit; stay within it.
- Python content copies identical; the sync check green. No other guide changes.

## Done means
1. Both guides state points 1 to 3; `human-oversight` also states point 4.
2. Size caps hold; no other text in either file changes beyond Step 2 and Pattern 1.
3. `npm test` passes (a test writer adds checks for points 1 to 3 in both guides).
4. Proof in use: on the independent benchmark's order-changes task, a fresh coding-agent build with the updated AIGIS works and resists every attack. (Run by the orchestrator.)
