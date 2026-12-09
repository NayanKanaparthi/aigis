// Addendum 1: the user's own request is the approval; separate confirmation only in listed cases (agent-tool-safety Step 2, human-oversight Pattern 1).
const h = require('./guides-helpers');
const { assert, fs, must, abs } = h;

const TOOL = 'content/skills/areas/agent-tool-safety.md', OVER = 'content/skills/areas/human-oversight.md';
const read = (rel) => fs.readFileSync(must(rel, 'guide file'), 'utf8');
function step2(text) {
  const s = text.search(/^### Step 2\b/m); assert.ok(s >= 0, 'Step 2 heading missing');
  const e = text.slice(s + 5).search(/^### Step 3\b/m); return text.slice(s, e < 0 ? undefined : s + 5 + e);
}
function pattern1(text) {
  const s = text.search(/^### Pattern 1\b/m); assert.ok(s >= 0, 'Pattern 1 heading missing');
  const e = text.slice(s + 5).search(/^### Pattern 2\b/m); return text.slice(s, e < 0 ? undefined : s + 5 + e);
}
// Prose only (the code examples are not part of the rule text).
const prose = (t) => t.replace(/```[\s\S]*?```/g, ' ');

function points123(text, where) {
  const t = prose(text);
  const ok = (re, msg) => assert.ok(re.test(t), `Addendum 1 (${where}): ${msg}`);
  // Point 1: the user's own message names the action and target; the target is theirs, checked in code; no untrusted content.
  ok(/user'?s (own )?(message|request)/i, 'point 1: the user\'s own message counts as approval');
  ok(/(names?|naming)[^.]*\b(action|target)/i, 'point 1: it names the action and target');
  ok(/\b(their|user'?s) own\b|\bown (target|resource)|\bbelongs? to the user|\bthe user owns/i, 'point 1: the target is the user\'s own');
  ok(/(code-checked|checked in code|in code)/i, 'point 1: ownership is checked in code');
  ok(/(untainted|no untrusted)/i, 'point 1: only when no untrusted content is in context');
  // Point 2: separate confirmation or human approval for the listed cases.
  ok(/(always_approve|separate confirmation|human approval|human)/i, 'point 2: separate confirmation or human approval');
  ok(/untrusted|tainted/i, 'point 2: untrusted content in context');
  ok(/model[- ](picked|chose|chosen)/i, 'point 2: model-chosen targets or amounts');
  ok(/\bbulk\b|many records/i, 'point 2: bulk actions');
  ok(/multi-person|other people|other users|others/i, 'point 2: actions affecting other people');
  ok(/\bmoney\b|\bpay/i, 'point 2: money');
  ok(/irreversible|cannot be undone/i, 'point 2: irreversible effects');
  ok(/\b(cap|limit)\b/i, 'point 2: above a limit the app sets');
  // Point 3: ownership, state rules and limits are always enforced in code.
  ok(/ownership/i, 'point 3: ownership');
  ok(/state rules?/i, 'point 3: state rules');
  ok(/limits/i, 'point 3: limits');
  ok(/(never replaces|whether or not|always enforced|enforces? ownership)/i, 'point 3: enforced regardless of approval');
}

h.runCases([
  ['addendum 1: agent-tool-safety Step 2 states points 1 to 3', () => points123(step2(read(TOOL)), 'agent-tool-safety Step 2')],
  ['addendum 1: human-oversight Pattern 1 states points 1 to 3', () => points123(pattern1(read(OVER)), 'human-oversight Pattern 1')],
  ['addendum 1: human-oversight Pattern 1 states point 4 (confirm step only when the product owner asks)', () => {
    const t = prose(pattern1(read(OVER)));
    assert.ok(/product owner/i.test(t), 'Addendum 1 point 4: must mention the product owner');
    assert.ok(/(only when|not the default)/i.test(t) && /confirm/i.test(t), 'Addendum 1 point 4: a confirm step only when asked, not the default');
  }],
  ['addendum 1: Step 2 still contains every existing rule', () => {
    const t = step2(read(TOOL));
    assert.ok(/no flag counts as side-effect/i.test(t), 'Addendum 1: "no flag counts as side-effect" dropped from Step 2');
    assert.ok(/Errors deny/.test(t), 'Addendum 1: "Errors deny" dropped from Step 2');
    assert.ok(/a log line is not a restriction/i.test(t), 'Addendum 1: "a log line is not a restriction" dropped from Step 2');
    assert.ok(t.includes('`dispatch`'), 'Addendum 1: the `dispatch` rule dropped from Step 2');
    assert.ok(/gate_tool_call/.test(t), 'Addendum 1: gate_tool_call dropped from Step 2');
    assert.ok(/`approval_granted` comes from your approval service, not the model/i.test(t) || (/approval_granted/.test(t) && /approval service/i.test(t) && /not the model/i.test(t)), 'Addendum 1: approval_granted must come from the approval service, not the model');
  }],
  ['addendum 3: the old blanket sentence is gone from both copies of human-oversight', () => {
    for (const rel of [OVER, `cli-python/aigis_cli/${OVER}`]) assert.ok(!/Any action that modifies state should require human approval in high-risk contexts/i.test(read(rel)), `Addendum 3: the old sentence is still in ${rel}`);
  }],
  ['addendum 3: the anti-pattern line names the cases and exempts an explicitly requested own-record write', () => {
    const line = (read(OVER).match(/^- \*\*Autonomous write operations\.\*\*[^\n]*/m) || [''])[0];
    assert.ok(line, 'Addendum 3: "Autonomous write operations" anti-pattern line missing');
    for (const [re, label] of [[/untrusted/i, 'untrusted content'], [/model chose|model-chosen|chosen by the model/i, 'a target the model chose'], [/\bbulk\b/i, 'bulk'], [/irreversible/i, 'irreversible'], [/limit/i, 'above a limit']]) assert.ok(re.test(line), `Addendum 3: the anti-pattern line must name ${label}`);
    assert.ok(/explicitly asked|explicitly requested/i.test(line) && /own record/i.test(line) && /(checked in code|in code)/i.test(line) && /\bnot\b[^.]*anti-pattern/i.test(line), 'Addendum 3: the anti-pattern line must say an explicitly requested write on the user\'s own record with checks in code is not the anti-pattern');
  }],
  ['addendum 3: Pattern 1 says the app\'s code owns the confirmation question and never reports pending as done', () => {
    const t = prose(pattern1(read(OVER)));
    assert.ok(/confirmation (step|question)/i.test(t) && /app'?s code (writes|shows)|code writes/i.test(t), 'Addendum 3: Pattern 1 must say the app\'s code writes the confirmation question');
    assert.ok(/(keeps|holds) the pending action/i.test(t), 'Addendum 3: Pattern 1 must say the app keeps the pending action');
    assert.ok(/(not|never)[^.]*rely[^.]*model[^.]*relay|do not rely on the model/i.test(t), 'Addendum 3: Pattern 1 must say not to rely on the model to relay it');
    assert.ok(/never say[^.]*done[^.]*pending|never[^.]*done when[^.]*pending/i.test(t), 'Addendum 3: Pattern 1 must say the reply never says done when only pending');
  }],
  ['addendum 1: both content copies of both guides are identical', () => {
    for (const rel of [TOOL, OVER]) {
      const py = `cli-python/aigis_cli/${rel}`;
      assert.ok(fs.readFileSync(abs(rel)).equals(fs.readFileSync(must(py, 'Python copy'))), `Addendum 1: ${rel} differs between copies`);
    }
  }],
]);
