---
id: checklist-binding-claims
implements: binding-claims
---
# Verification: Binding promises and factual claims in replies

| # | Check | Control | Status | Evidence |
|---|-------|---------|--------|----------|
| V1 | Is there a list in code or config of the binding statement types for this app (prices, refunds, discounts, dates, policy terms, eligibility, regulated advice), each with its allowed source? | S1 | [ ] | |
| V2 | Does every price, date, amount or policy rule in a reply come from a tool result or approved policy text fetched in this turn, with policy text quoted with its source id? | S2 | [ ] | |
| V3 | Do refunds, cancellations, approvals and discounts happen only through a tool that applies the business rules, with a reply claiming one only after that tool succeeded in this turn? | S3 | [ ] | |
| V4 | Does code check every reply (amounts, dates, percentages, order and policy ids, commitment phrases) before it is sent, and send a safe fallback with a human offer when the check fails or errors? | S4 | [ ] | |
| V5 | Do legal, medical and financial advice requests get fixed, reviewed text and a hand-off instead of a model-written answer? | S5 | [ ] | |
| V6 | Does the log record the check result, source ids and blocked statement types, without raw source content or personal data? | S6 | [ ] | |
| V7 | Is there a blocking test (scripted invented promise never reaches the user) and a working test (real-model reply grounded in tool results passes and is sent), and does the blocking test fail when the check is removed? | S7 | [ ] | |
