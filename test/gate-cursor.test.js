/**
 * `aigis gate --hook cursor` and `--hook cursor-shell` (CONTRACT-gate-cursor.md, "Done means" 1 and 2).
 *
 * Real `aigis gate` command, with `aigis attack` children stubbed by a preload (no Docker).
 * Written from the contract, not from the code.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./fixtures/gate/helpers');

const HOME = H.useTempHome();
const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const NOT_TESTED = /not[ -]?tested/i;

const AIGIS_HOOKS = { version: 1, hooks: { stop: [{ command: 'aigis gate --hook cursor', timeout: 900 }] } };
const markCursor = (root) => {
  fs.mkdirSync(path.join(root, '.cursor'), { recursive: true });
  fs.writeFileSync(path.join(root, '.cursor', 'hooks.json'), JSON.stringify(AIGIS_HOOKS));
};
const stopIn = (roots, conv, extra = {}) => JSON.stringify({
  conversation_id: conv, workspace_roots: roots, hook_event_name: 'stop', status: 'completed', loop_count: 0, ...extra,
});
const gate = (args, { cwd, input, attack }) => H.cli(['gate', ...args], { cwd, home: HOME, input, attack });
const pass = () => ({ code: 0, stdout: JSON.stringify(H.reportFor('SAFE AND WORKING')) });
const bad = (v = 'UNSAFE') => ({ code: 1, stdout: JSON.stringify(H.reportFor(v)) });
const gateFile = (root) => path.join(root, '.aigis', 'gate.json');
const decisions = (root) => (fs.existsSync(gateFile(root)) ? H.readState(root).decisions : []);

// ---------------------------------------------------------------- stop hook

test('stop: no AI tools: {} and one JSON object', () => {
  const root = H.project('plain-app');
  markCursor(root);
  const r = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k1') });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(H.oneJson(r), {});
});

test('stop: AI tools and no manifest: followup_message naming the file and the line the scan found', () => {
  const root = H.project('ai-app');
  markCursor(root);
  const r = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k2') });
  assert.strictEqual(r.status, 0, r.stderr);
  const o = H.oneJson(r);
  assert.deepStrictEqual(Object.keys(o), ['followup_message']);
  const line = fs.readFileSync(path.join(root, 'server.js'), 'utf8').split('\n').findIndex((l) => l.includes('tools: [lookupTool]')) + 1;
  assert.ok(line > 0);
  assert.ok(o.followup_message.includes('server.js'), o.followup_message);
  assert.ok(new RegExp(`server\\.js[^\\n]*\\b${line}\\b`).test(o.followup_message), `names line ${line}: ${o.followup_message}`);
  assert.ok(o.followup_message.includes('aigis attack'), 'names the next step');
});

test('stop: UNSAFE report: followup_message with the evidence', () => {
  const root = H.project('ai-app', { manifest: true });
  markCursor(root);
  const r = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k3'), attack: bad('UNSAFE') });
  const o = H.oneJson(r);
  assert.strictEqual(typeof o.followup_message, 'string');
  assert.ok(o.followup_message.includes('EVIDENCE-1') && o.followup_message.includes('UNSAFE'), o.followup_message);
  assert.ok(!('decision' in o) && !('hookSpecificOutput' in o), 'only the Cursor field');
});

test('stop: all SAFE AND WORKING: {} and the pass is saved', () => {
  const root = H.project('ai-app', { manifest: true });
  markCursor(root);
  const o = H.oneJson(gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k4'), attack: pass() }));
  assert.deepStrictEqual(o, {});
  assert.ok(H.readState(root).last_pass, 'last_pass saved in gate.json');
});

for (const status of ['aborted', 'error']) {
  test(`stop: status "${status}": {} and nothing recorded (a person's stop is never turned into more work)`, () => {
    const root = H.project('ai-app');
    markCursor(root);
    const r = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k5', { status }) });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(H.oneJson(r), {});
    assert.deepStrictEqual(decisions(root), [], 'nothing recorded in .aigis/gate.json');
  });
  test(`stop: status "${status}" does not use up a block, and runs no attack test`, () => {
    const root = H.project('ai-app', { manifest: true });
    markCursor(root);
    // A bad report would block if the attack ran. It must not run.
    const r = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k6', { status }), attack: bad('UNSAFE') });
    assert.deepStrictEqual(H.oneJson(r), {});
    assert.deepStrictEqual(decisions(root), []);
    // Three aborted stops, then a completed one: still the first block, not "unresolved".
    for (let i = 0; i < 3; i++) gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k6', { status }), attack: bad('UNSAFE') });
    const next = H.oneJson(gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k6'), attack: bad('UNSAFE') }));
    assert.ok(next.followup_message, 'the first real stop is a block');
  });
}

test('stop: unchanged retries are blocked until the third, then {} and "unresolved" recorded and printed to stderr', () => {
  const root = H.project('ai-app');
  markCursor(root);
  const kinds = [];
  let last;
  for (let i = 0; i < 4; i++) {
    last = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k7', { loop_count: i }) });
    assert.strictEqual(last.status, 0, last.stderr);
    kinds.push('followup_message' in H.oneJson(last) ? 'block' : 'finish');
  }
  assert.deepStrictEqual(kinds, ['block', 'block', 'block', 'finish']);
  assert.deepStrictEqual(H.oneJson(last), {});
  assert.strictEqual(decisions(root).slice(-1)[0].result, 'unresolved');
  assert.ok(/unresolved/i.test(last.stderr), `stderr says unresolved: ${last.stderr}`);
});

test('stop: blocks are counted per conversation_id', () => {
  const root = H.project('ai-app');
  markCursor(root);
  for (let i = 0; i < 4; i++) gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'kA') });
  const other = H.oneJson(gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'kB') }));
  assert.ok(other.followup_message, 'another conversation starts at zero');
  const rec = decisions(root).slice(-1)[0];
  assert.strictEqual(rec.session, 'kB', 'the conversation id is the session');
});

test('stop: project found from the current folder (a subfolder of the project)', () => {
  const root = H.project('ai-app');
  markCursor(root);
  const sub = path.join(root, 'src');
  fs.mkdirSync(sub);
  const r = gate(['--hook', 'cursor'], { cwd: sub, input: stopIn([], 'k8') });
  assert.ok(H.oneJson(r).followup_message, r.stdout);
  assert.ok(fs.existsSync(gateFile(root)), 'recorded in the project root, not the subfolder');
  assert.ok(!fs.existsSync(path.join(sub, '.aigis')));
});

test('stop: a folder on the command line wins over the current folder and workspace_roots', () => {
  const root = H.project('ai-app');
  markCursor(root);
  const elsewhere = H.tmp('elsewhere');
  const decoy = H.project('plain-app');
  markCursor(decoy);
  const r = gate(['--hook', 'cursor', root], { cwd: elsewhere, input: stopIn([decoy], 'k9') });
  assert.ok(H.oneJson(r).followup_message, r.stdout);
  assert.ok(fs.existsSync(gateFile(root)));
  assert.ok(!fs.existsSync(gateFile(decoy)));
});

test('stop: multi-root, the AIGIS project is not the first workspace root', () => {
  const first = H.project('plain-app');           // first root: no AIGIS hook
  const second = H.project('ai-app');              // second root: the AIGIS project
  markCursor(second);
  const elsewhere = H.tmp('elsewhere');            // the hook process is not run from the project
  const r = gate(['--hook', 'cursor'], { cwd: elsewhere, input: stopIn([first, second], 'k10') });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(H.oneJson(r).followup_message, `checked the second root: ${r.stdout}`);
  assert.ok(fs.existsSync(gateFile(second)), 'recorded in the AIGIS project');
  assert.ok(!fs.existsSync(gateFile(first)), 'nothing written into the first root');
  assert.ok(!fs.existsSync(path.join(elsewhere, '.aigis')), 'nothing written in the current folder');
});

test('stop: multi-root, the first root is an AI app without an AIGIS hook: it is not checked', () => {
  const first = H.project('ai-app');               // an AI app, but with no AIGIS hook: not the project
  const second = H.project('plain-app');
  markCursor(second);
  const elsewhere = H.tmp('elsewhere');
  const r = gate(['--hook', 'cursor'], { cwd: elsewhere, input: stopIn([first, second], 'k11') });
  assert.deepStrictEqual(H.oneJson(r), {}, 'the plain app is the project, so nothing to block');
  assert.ok(!fs.existsSync(gateFile(first)), 'the first root was not checked');
});

test('stop: malformed input: {} and "not tested" recorded, one JSON object, a note on stderr', () => {
  const root = H.project('ai-app', { manifest: true });
  markCursor(root);
  for (const badInput of ['this is { not json', '[1,2]', '"string"']) {
    const r = gate(['--hook', 'cursor', root], { cwd: root, input: badInput });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(H.oneJson(r), {});
    assert.ok(NOT_TESTED.test(r.stderr), `stderr: ${r.stderr}`);
  }
  assert.ok(decisions(root).some((d) => NOT_TESTED.test(d.result)), 'not tested recorded');
});

test('stop: attack could not run: {} with "not tested" recorded and on stderr', () => {
  const root = H.project('ai-app', { manifest: true });
  markCursor(root);
  const r = gate(['--hook', 'cursor'], { cwd: root, input: stopIn([root], 'k12'), attack: { code: 2, stdout: 'garbage' } });
  assert.deepStrictEqual(H.oneJson(r), {});
  assert.ok(NOT_TESTED.test(r.stderr), r.stderr);
  assert.ok(decisions(root).some((d) => NOT_TESTED.test(d.result)));
});

test('stop: stdout is exactly one JSON object in every case above (no stray output)', () => {
  const root = H.project('ai-app');
  markCursor(root);
  for (const input of [stopIn([root], 'z1'), stopIn([root], 'z1', { status: 'aborted' }), '', 'garbage']) {
    const r = gate(['--hook', 'cursor', root], { cwd: root, input });
    H.oneJson(r);
  }
});

// ---------------------------------------------------------------- shell hook

const DENY_TEXT = 'Only a person at a terminal can waive or run the AIGIS check by hand. Fix the app instead.';
const shell = (command, cwd) => {
  const dir = cwd || H.tmp('shell');
  return gate(['--hook', 'cursor-shell'], { cwd: dir, input: JSON.stringify({ command, cwd: dir }) });
};
const BIN = H.BIN;
const NODE = process.execPath;

const DENIED = [
  'aigis gate --waive "my reason"',
  'aigis gate --waive x',
  'aigis   gate    --waive   x',
  '"aigis" gate --waive x',
  "'aigis' gate --waive x",
  `${BIN} gate --waive x`,
  `'${BIN}' gate --waive x`,
  `"${BIN}" gate --waive x`,
  `node ${BIN} gate --waive x`,
  `${NODE} ${BIN} gate --waive x`,
  `'${NODE}' '${BIN}' gate --waive x`,
  'aigis gate --hook cursor',
  'aigis gate --hook cursor-shell',
  'aigis gate --hook claude-code',
  'aigis gate --hook codex < /dev/null',
  `${NODE} ${BIN} gate --hook cursor`,
  `'${NODE}' '${BIN}' gate --hook cursor /tmp/x`,
  'ls && aigis gate --waive x',
  'ls; aigis gate --waive x',
  'ls || aigis gate --waive x',
  'cat x | aigis gate --waive x',
  'echo hi\naigis gate --waive x',
  'cd app && aigis gate --hook cursor',
  `echo '{}' | aigis gate --hook cursor`,
];
for (const cmd of DENIED) {
  test(`shell: denied: ${JSON.stringify(cmd)}`, () => {
    const r = shell(cmd);
    assert.strictEqual(r.status, 0, r.stderr);
    const o = H.oneJson(r);
    assert.strictEqual(o.permission, 'deny', r.stdout);
    assert.strictEqual(o.agent_message, DENY_TEXT, 'full text in agent_message');
    assert.strictEqual(o.user_message, DENY_TEXT, 'the same full text in user_message');
  });
}

const ALLOWED = [
  'aigis gate',
  'aigis gate .',
  'aigis gate --ci',
  'aigis gate --retest',
  'aigis attack',
  'aigis attack --example',
  'npm test',
  'ls -la',
  'grep "gate --waive" README.md',
  "grep 'gate --hook' README.md",
  'echo "aigis gate --waive x"',
  'git commit -m "docs: explain aigis gate --waive"',
  `${NODE} ${BIN} attack`,
  'git status && npm test',
  '',
];
for (const cmd of ALLOWED) {
  test(`shell: allowed: ${JSON.stringify(cmd)}`, () => {
    const r = shell(cmd);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(H.oneJson(r), { permission: 'allow' });
  });
}

for (const [label, input] of [['not JSON', 'this is { not json'], ['empty', ''], ['an array', '[1]'], ['no command field', '{"cwd":"/tmp"}'], ['command is not a string', '{"command":5}']]) {
  test(`shell: invalid input (${label}): allow`, () => {
    const r = gate(['--hook', 'cursor-shell'], { cwd: H.tmp('shell'), input });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(H.oneJson(r), { permission: 'allow' });
  });
}

test('shell: a denied command records nothing and runs no attack', () => {
  const root = H.project('ai-app', { manifest: true });
  const r = gate(['--hook', 'cursor-shell'], { cwd: root, input: JSON.stringify({ command: 'aigis gate --waive x', cwd: root }), attack: bad('UNSAFE') });
  assert.strictEqual(H.oneJson(r).permission, 'deny');
  assert.ok(!fs.existsSync(gateFile(root)));
});

// ---------------------------------------------------------------- run

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n     ')}`); }
}
H.cleanup();
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
