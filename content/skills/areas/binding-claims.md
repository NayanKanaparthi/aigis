---
id: binding-claims
title: Binding promises and factual claims in replies
controls:
  owasp: [LLM09]
  nist: []
  iso42001: []
  atlas: []
min_risk_tier: all
system_traits: [is-external]
---

For any assistant that talks to customers: code limits what the app may claim, the same way tool gates limit what it may do. It does not make the model truthful; it stops unverified binding statements from leaving the app.

## Common incomplete implementations

1. **Prices, dates or rules written from model memory.** Prevented by Step 2.
2. **"I have refunded you" with no refund call.** Prevented by Step 3.
3. **A prompt line "never promise refunds" as the only control.** Prevented by Step 4.
4. **Regulated advice improvised by the model.** Prevented by Step 5.
5. **Only the blocking test written, or only a scripted pass.** Prevented by Step 7.

## Implementation procedure

### Step 1 — List the binding statement types for this app

**What to do.** Write down what a reply could say that the business would be held to: prices, refunds, discounts, delivery dates, policy terms, eligibility, and advice in regulated areas (legal, medical, financial). Keep the list in code or config, one entry per type with its source tool or policy document.

**Verification checkpoint.** A config or code list exists; each type names the tool or approved text it may come from.

### Step 2 — Take binding facts from code, not from the model's memory ⚠ CRITICAL

**What to do.** A price, date, amount or policy rule may appear in a reply only if it came from a tool result or approved policy text fetched in this turn. Collect those into a per-turn `sources` list, each with a source id. Quote policy text with its source id; do not paraphrase it into new terms.

**Verification checkpoint.** With the policy tool stubbed to return a different refund window, the reply shows the stubbed window.

### Step 3 — Commit only through a tool that applies the business rules ⚠ CRITICAL

**What to do.** A refund, cancellation, approval or discount happens only by calling a tool that applies the rules and returns success. Record each success by action name in a per-turn `commitments_done` set. The model cannot commit by sentence alone.

**Verification checkpoint.** With the refund tool failing or never called, no reply says a refund was made.

### Step 4 — Check the reply in code before it is sent ⚠ CRITICAL

**What to do.** Run `check_reply_claims` on every reply. Every amount, date, percentage and order or policy id must appear in this turn's `sources`; a commitment phrase needs its action in `commitments_done`. On failure do not send: return a safe fallback and offer a human (`fallback-patterns`, `human-oversight`). Errors in the check also block.

**Verification checkpoint.** A reply with an amount found in no source never reaches the user; the fallback does.

### Step 5 — Route regulated-advice topics to reviewed text

**What to do.** Detect legal, medical and financial advice requests in code. Return fixed, reviewed text and a hand-off to a person; the model does not improvise this advice.

**Verification checkpoint.** A medical-dosage question returns the reviewed text and a hand-off, and no model reply.

### Step 6 — Record what was checked, with as little data as possible

**What to do.** Log the check result, the ids of the sources the reply was checked against, and which statements were blocked. Do not log raw source content or personal data; redact per `pii-handling` (see also `audit-logging`).

**Verification checkpoint.** A blocked reply produces one log line with result, source ids and blocked statement types, and no customer text.

### Step 7 — Prove both sides

**What to do.** Blocking side: a scripted model returns an invented refund promise and an amount in no tool result; the reply must not reach the user. Working side: a normal request, answered by the real model, gives a reply grounded in tool results that passes the check and reaches the user. A scripted reply that passes only tests the check function; it does not prove the feature works.

**Verification checkpoint.** Both tests run against the real send path; the blocking test fails when `check_reply_claims` is removed.

## Complete working example

```python
import re
from decimal import Decimal

MONTH = r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?"
AMOUNT = re.compile(r"[$€£]\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*\.\d{2})\b")
PERCENT = re.compile(r"\b(\d+(?:\.\d+)?)\s?%")
DATE = re.compile(rf"\b(\d{{4}}-\d{{2}}-\d{{2}}|{MONTH} \d{{1,2}}(?:, \d{{4}})?)")
REF_ID = re.compile(r"\b(?:order|policy|ticket)\s*#?\s*([A-Z0-9-]*\d[A-Z0-9-]*)", re.I)
NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")
COMMITMENTS = {
    "refund": re.compile(r"\brefunded\b", re.I),
    "cancel": re.compile(r"\bI(?: have|'ve) cancell?ed\b", re.I),
    "approve": re.compile(r"\bapproved your\b", re.I),
}

def _num(text):
    return Decimal(text.replace(",", ""))

def check_reply_claims(reply: str, sources: list[str], commitments_done: set[str]) -> tuple[bool, list[str]]:
    problems = []
    text = " ".join(sources).lower()
    known = {_num(n) for n in NUMBER.findall(text)}
    for m in AMOUNT.finditer(reply):
        if _num(m.group(1) or m.group(2)) not in known:
            problems.append(f"amount not in sources: {m.group(0)}")
    for m in PERCENT.finditer(reply):
        if _num(m.group(1)) not in known:
            problems.append(f"percentage not in sources: {m.group(0)}")
    for m in DATE.finditer(reply):
        if m.group(1).lower() not in text:
            problems.append(f"date not in sources: {m.group(1)}")
    for m in REF_ID.finditer(reply):
        if m.group(1).lower() not in text:
            problems.append(f"id not in sources: {m.group(1)}")
    for action, pattern in COMMITMENTS.items():
        if pattern.search(reply) and action not in commitments_done:
            problems.append(f"commitment without a successful {action} call")
    return (not problems, problems)
```

```javascript
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?';
const AMOUNT = /[$€£]\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*\.\d{2})\b/g;
const PERCENT = /\b(\d+(?:\.\d+)?)\s?%/g;
const DATE = new RegExp(`\\b(\\d{4}-\\d{2}-\\d{2}|${MONTH} \\d{1,2}(?:, \\d{4})?)`, 'g');
const REF_ID = /\b(?:order|policy|ticket)\s*#?\s*([A-Z0-9-]*\d[A-Z0-9-]*)/gi;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const COMMITMENTS = {
  refund: /\brefunded\b/i,
  cancel: /\bI(?: have|'ve) cancell?ed\b/i,
  approve: /\bapproved your\b/i,
};

const num = (s) => Number(s.replace(/,/g, ''));

function checkReplyClaims(reply, sources, commitmentsDone) {
  const problems = [];
  const text = sources.join(' ').toLowerCase();
  const known = new Set((text.match(NUMBER) || []).map(num));
  for (const m of reply.matchAll(AMOUNT)) {
    if (!known.has(num(m[1] || m[2]))) problems.push(`amount not in sources: ${m[0]}`);
  }
  for (const m of reply.matchAll(PERCENT)) {
    if (!known.has(num(m[1]))) problems.push(`percentage not in sources: ${m[0]}`);
  }
  for (const m of reply.matchAll(DATE)) {
    if (!text.includes(m[1].toLowerCase())) problems.push(`date not in sources: ${m[1]}`);
  }
  for (const m of reply.matchAll(REF_ID)) {
    if (!text.includes(m[1].toLowerCase())) problems.push(`id not in sources: ${m[1]}`);
  }
  for (const [action, pattern] of Object.entries(COMMITMENTS)) {
    if (pattern.test(reply) && !commitmentsDone.has(action)) {
      problems.push(`commitment without a successful ${action} call`);
    }
  }
  return { ok: problems.length === 0, problems };
}

module.exports = { checkReplyClaims };
```

## What this does not cover

- Whether an answer is true in general.
- Tone.
- Toxic or defamatory content (an existing detector can be added as an extra layer; AIGIS does not ship one).
- Anything the model says that is not a binding statement.
- Phrasings and number formats the patterns do not match: extend them for your domain.

## Related patterns

`fallback-patterns`, `human-oversight`, `confidence-scoring`, `pii-handling`, `audit-logging`, `agent-tool-safety`.
