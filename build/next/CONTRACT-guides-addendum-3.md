# Guides contract, addendum 3: two leftovers that still push agents to confirm every change (2026-12-08, evening)

## Why
In every build of the benchmark's order-changes task with AIGIS (4 of 4), the app added a code gate that asks the customer to confirm before any cancel or address change, although the customer had just asked for exactly that change. The trace found two things in AIGIS that still push agents that way, after the approval rule was fixed:

1. `human-oversight.md`, Anti-patterns: "**Autonomous write operations.** Any action that modifies state should require human approval in high-risk contexts." This contradicts the fixed Pattern 1, and the agent quoted the "high risk" framing when it added the gate.
2. When an app does ask for confirmation, the builds put the question inside the tool result ("Nothing has been changed yet. Ask the customer to confirm…") and rely on the model to pass it on. If the model does not pass it on, the customer never sees a question, nothing happens, and the reply can even say the change was made. That is a real failure with any model, not only with the benchmark's stand-in.

## The rule (substance fixed; wording the builder's)
1. Replace the anti-pattern line with one consistent with Pattern 1: the anti-pattern is a state-changing action the user did not clearly ask for (triggered by untrusted content, aimed at a target the model chose, bulk, or irreversible above the app's limit) running without approval. A write the signed-in user explicitly asked for, on their own record, with ownership, state and limits checked in code, is not the anti-pattern.
2. Add to Pattern 1: when a confirmation step is used, the app's code writes the confirmation question to the user and keeps the pending action itself; the model is not relied on to relay it. The reply must never say an action was done when it is only pending.

## Where
- `content/skills/areas/human-oversight.md` only (Anti-patterns line, and Pattern 1). Python copy identical. No size cap exists for this file; keep the addition short.

## Done means
1. The anti-pattern line states point 1; the old sentence is gone.
2. Pattern 1 states point 2.
3. Nothing else in the file changes.
4. `npm test` passes (the test writer updates the `human-oversight` pins for exactly these two changes and adds checks for both points).
