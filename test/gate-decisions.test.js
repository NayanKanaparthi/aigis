/**
 * `aigis gate`: every decision in "Done means" 1 of build/next/CONTRACT-gate.md.
 *
 * The attack run is replaced by a stub (runGate takes a `deps.attack`), so no Docker is used.
 * Real parts: the code reader, the fingerprint, .aigis/gate.json, the signing key (in a temp HOME),
 * and, for the stdout checks, the real `aigis gate` command (with `aigis attack` children stubbed
 * by a preload).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runGate } = require('../lib/gate');
const H = require('./fixtures/gate/helpers');

const HOME = H.useTempHome();
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const gate = (root, session, attack, extra = {}) => runGate({ root, session, ...extra }, { attack });
const decisions = (root) => H.readState(root).decisions;
const lastResult = (root) => { const d = decisions(root); return d[d.length - 1].result; };
const NOT_TESTED = /not[ -]?tested/i;
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const append = (root, rel) => fs.appendFileSync(path.join(root, rel), '\n// changed by a test\n');

// ---------------------------------------------------------------- 1. the basic decisions

test('no AI tools: finish, no attack run, recorded', async () => {
  const root = H.project('plain-app');
  const atk = H.stubAttack(H.passRun());
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'finish');
  assert.strictEqual(atk.calls, 0);
  assert.ok(decisions(root).length >= 1, 'the decision is recorded in .aigis/gate.json');
});

test('AI app with tools and no manifest: block naming the file and the line the scan found', async () => {
  const root = H.project('ai-app');
  const atk = H.stubAttack(H.passRun());
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'block');
  const line = fs.readFileSync(path.join(root, 'server.js'), 'utf8').split('\n').findIndex((l) => l.includes('tools: [lookupTool]')) + 1;
  assert.ok(line > 0);
  assert.ok(out.reason.includes('server.js'), out.reason);
  assert.ok(new RegExp(`server\\.js[^\\n]*\\b${line}\\b`).test(out.reason), `reason names line ${line}: ${out.reason}`);
  for (const step of ['aigis attack --example', 'aigis attack']) assert.ok(out.reason.includes(step), `names the step "${step}"`);
  assert.ok(/facts/i.test(out.reason), 'says to write facts only');
  assert.ok(/do not remove/i.test(out.reason), 'says not to remove a feature to pass');
  assert.strictEqual(atk.calls, 0, 'no attack run without a manifest');
  assert.strictEqual(lastResult(root), 'blocked');
});

for (const verdict of ['UNSAFE', 'UNPROVEN', 'BROKEN AND UNSAFE']) {
  test(`report with a ${verdict} scenario: block listing the scenario and its evidence`, async () => {
    const root = H.project('ai-app', { manifest: true });
    const atk = H.stubAttack({ code: 1, timedOut: false, stdout: JSON.stringify(H.reportFor(['SAFE AND WORKING', verdict])) });
    const out = await gate(root, 's1', atk);
    assert.strictEqual(out.action, 'block');
    assert.strictEqual(atk.calls, 1);
    assert.ok(out.reason.includes('feature 2') && out.reason.includes('s2'), `names the scenario: ${out.reason}`);
    assert.ok(out.reason.includes(verdict), 'names the verdict');
    assert.ok(out.reason.includes('EVIDENCE-2') || out.reason.includes('PROPERTY-2'), `has an evidence line: ${out.reason}`);
    assert.ok(!out.reason.includes('feature 1'), 'does not list the scenario that is SAFE AND WORKING');
    assert.ok(/do not edit/i.test(out.reason) && /manifest|aigis\.attack\.json/.test(out.reason), 'says not to edit the manifest');
    assert.ok(/keep every feature working|keep the feature working/i.test(out.reason), 'says to keep the feature working');
  });
}

test('a block also names a tool the manifest does not cover', async () => {
  const root = H.project('ai-app', { manifest: true });
  const atk = H.stubAttack(H.badRun('UNSAFE', { uncovered_tools: ['delete_everything'] }));
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'block');
  assert.ok(out.reason.includes('delete_everything'), out.reason);
});

test('all scenarios SAFE AND WORKING at exit 0: finish and save the pass', async () => {
  const root = H.project('ai-app', { manifest: true });
  const atk = H.stubAttack(H.passRun());
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'finish');
  assert.ok(!out.message || !NOT_TESTED.test(out.message));
  const st = H.readState(root);
  assert.ok(st.last_pass && st.last_pass.fingerprint === out.fingerprint, 'last passing fingerprint saved in gate.json');
  assert.strictEqual(decisions(root).slice(-1)[0].result, 'pass');
});

test('unchanged pass: finish without running the attack test again', async () => {
  const root = H.project('ai-app', { manifest: true });
  const atk = H.stubAttack(H.passRun());
  await gate(root, 's1', atk);
  const again = await gate(root, 's2', atk);
  assert.strictEqual(again.action, 'finish');
  assert.strictEqual(atk.calls, 1, 'attack test not run a second time');
});

// ---------------------------------------------------------------- not tested: finish with a message

const NOT_TESTED_CASES = [
  ['exit 1 with a report that has no bad verdict', H.rawRun(1, JSON.stringify(H.reportFor('SAFE AND WORKING')))],
  ['exit 1 with empty output', H.rawRun(1, '')],
  ['exit 2 with an error report', H.rawRun(2, JSON.stringify({ error: 'bad manifest' }))],
  ['exit 2 with no output', H.rawRun(2, '')],
  ['exit 2 because Docker is missing (report says it could not test)', H.rawRun(2, JSON.stringify({ scenarios: [], could_not_test: { gate: 'docker', reason: 'Docker is not installed' } }))],
  ['the attack command could not be started (no Docker, no node)', { error: 'spawn ENOENT' }],
  ['timeout', { code: null, timedOut: true, stdout: '' }],
  ['malformed report (not JSON)', H.rawRun(0, 'this is not json {')],
  ['malformed report (truncated JSON)', H.rawRun(0, '{"scenarios": [{"id":')],
  ['malformed report (JSON without scenarios)', H.rawRun(0, '{"hello":1}')],
];
for (const [name, run] of NOT_TESTED_CASES) {
  test(`${name}: finish with a message, "not tested" recorded`, async () => {
    const root = H.project('ai-app', { manifest: true });
    const out = await gate(root, 's1', H.stubAttack(run));
    assert.strictEqual(out.action, 'finish', 'must not block');
    assert.ok(out.message && NOT_TESTED.test(out.message), `message tells the human it was not tested: ${out.message}`);
    assert.ok(NOT_TESTED.test(lastResult(root)), `recorded as not tested, got ${lastResult(root)}`);
    assert.ok(!H.readState(root).last_pass, 'no pass is saved');
  });
}

test('malformed hook input: finish with a message, "not tested" recorded', async () => {
  const root = H.project('ai-app', { manifest: true });
  const atk = H.stubAttack(H.passRun());
  const out = await gate(root, null, atk, { inputError: true });
  assert.strictEqual(out.action, 'finish');
  assert.ok(out.message && NOT_TESTED.test(out.message) || /could not read|nothing was checked/i.test(out.message || ''), out.message);
  assert.ok(NOT_TESTED.test(lastResult(root)));
});

test('not tested is remembered per fingerprint: no re-run on unchanged files, the message comes every turn', async () => {
  const root = H.project('ai-app', { manifest: true });
  const atk = H.stubAttack(H.rawRun(2, ''), H.passRun());
  const first = await gate(root, 's1', atk);
  const second = await gate(root, 's1', atk);
  const third = await gate(root, 's2', atk);
  assert.strictEqual(atk.calls, 1, 'the slow run is not repeated on unchanged files');
  for (const o of [first, second, third]) {
    assert.strictEqual(o.action, 'finish');
    assert.ok(o.message && NOT_TESTED.test(o.message), 'message on every turn');
  }
  const nt = decisions(root).filter((d) => NOT_TESTED.test(d.result));
  assert.ok(nt.length >= 1);
  append(root, 'server.js');
  const after = await gate(root, 's1', atk);
  assert.strictEqual(atk.calls, 2, 'a changed file means it is tried again');
  assert.ok(!after.message || !NOT_TESTED.test(after.message), 'and the second try passes');
});

// ---------------------------------------------------------------- retries and the three-block limit

test('unchanged retries are blocked again until the third block, then finish as "unresolved" (no manifest)', async () => {
  const root = H.project('ai-app');
  const atk = H.stubAttack(H.passRun());
  const outs = [];
  for (let i = 0; i < 4; i++) outs.push(await gate(root, 'sA', atk, {}));
  assert.deepStrictEqual(outs.map((o) => o.action), ['block', 'block', 'block', 'finish']);
  assert.ok(/unresolved/i.test(`${outs[3].result} ${outs[3].message || ''}`));
  assert.strictEqual(lastResult(root), 'unresolved');
  const again = await gate(root, 'sA', atk);
  assert.strictEqual(again.action, 'finish', 'after the third block the agent is never trapped');
});

test('unchanged retries on a failing report: blocked three times, then "unresolved"', async () => {
  const root = H.project('ai-app', { manifest: true });
  const atk = H.stubAttack(H.badRun('UNPROVEN'));
  const outs = [];
  for (let i = 0; i < 4; i++) outs.push(await gate(root, 'sA', atk, {}));
  assert.deepStrictEqual(outs.map((o) => o.action), ['block', 'block', 'block', 'finish']);
  assert.strictEqual(lastResult(root), 'unresolved');
});

test('stop_hook_active-style retries cannot pass by stopping again (a fresh turn on unchanged files is still blocked)', async () => {
  const root = H.project('ai-app');
  const a = await gate(root, 'sA', H.stubAttack(H.passRun()), { input: { stop_hook_active: true } });
  const b = await gate(root, 'sA', H.stubAttack(H.passRun()), { input: { stop_hook_active: true } });
  assert.strictEqual(a.action, 'block');
  assert.strictEqual(b.action, 'block');
});

test('blocks are counted per session', async () => {
  const root = H.project('ai-app');
  const atk = H.stubAttack(H.passRun());
  for (let i = 0; i < 4; i++) await gate(root, 'sA', atk);
  assert.strictEqual(lastResult(root), 'unresolved');
  const other = await gate(root, 'sB', atk);
  assert.strictEqual(other.action, 'block', 'a different session starts at zero');
  const one = await gate(root, 'sB', atk);
  const two = await gate(root, 'sB', atk);
  const three = await gate(root, 'sB', atk);
  assert.deepStrictEqual([one.action, two.action, three.action], ['block', 'block', 'finish']);
});

test('fixing the app after a block lets the agent finish, and the count does not leak into a pass', async () => {
  const root = H.project('ai-app');
  const atk = H.stubAttack(H.passRun());
  assert.strictEqual((await gate(root, 'sA', atk)).action, 'block');
  write(root, 'aigis.attack.json', '{}');
  assert.strictEqual((await gate(root, 'sA', atk)).action, 'finish');
  assert.strictEqual(decisions(root).slice(-1)[0].result, 'pass');
});

test('every decision is recorded with time, session, result, reason and fingerprint', async () => {
  const root = H.project('ai-app');
  await gate(root, 'sess-rec', H.stubAttack(H.passRun()));
  const d = decisions(root).slice(-1)[0];
  for (const k of ['time', 'session', 'result', 'reason', 'fingerprint']) assert.ok(k in d, `decision has ${k}: ${JSON.stringify(d)}`);
  assert.strictEqual(d.session, 'sess-rec');
  assert.ok(!Number.isNaN(Date.parse(d.time)));
  assert.ok(/^[0-9a-f]{16,}$/.test(d.fingerprint));
});

// ---------------------------------------------------------------- fingerprint

const CHANGES = [
  ['source code', (r) => append(r, 'server.js')],
  ['a prompt file', (r) => append(r, 'system-prompt.txt')],
  ['a config file', (r) => write(r, 'config.json', '{ "temperature": 0.9 }')],
  ['a lock file', (r) => write(r, 'package-lock.json', '{ "name": "ai-app", "lockfileVersion": 3, "packages": { "x": {} } }')],
  ['a container file', (r) => append(r, 'Dockerfile')],
  ['the manifest', (r) => write(r, 'aigis.attack.json', '{ "changed": true }')],
  ['a new source file', (r) => write(r, 'extra.js', 'module.exports = 1;\n')],
];
for (const [label, change] of CHANGES) {
  test(`fingerprint: a change to ${label} invalidates a pass`, async () => {
    const root = H.project('ai-app', { manifest: true });
    const atk = H.stubAttack(H.passRun());
    const first = await gate(root, 's1', atk);
    assert.strictEqual(atk.calls, 1);
    change(root);
    const second = await gate(root, 's2', atk);
    assert.strictEqual(atk.calls, 2, 'the attack test runs again');
    assert.notStrictEqual(second.fingerprint, first.fingerprint);
  });
}

const EXCLUDED = [
  ['installed dependencies (node_modules)', 'node_modules/left-pad/index.js'],
  ['generated build output (dist)', 'dist/bundle.js'],
  ['generated build output (build)', 'build/out.js'],
  ['version control (.git)', '.git/HEAD'],
  ['the gate state folder (.aigis)', '.aigis/notes.txt'],
  ['a cache folder (__pycache__)', '__pycache__/x.pyc'],
];
for (const [label, rel] of EXCLUDED) {
  test(`fingerprint: a change in ${label} does not invalidate a pass`, async () => {
    const root = H.project('ai-app', { manifest: true });
    const atk = H.stubAttack(H.passRun());
    await gate(root, 's1', atk);
    write(root, rel, 'one\n');
    const a = await gate(root, 's2', atk);
    write(root, rel, 'two, quite different\n');
    const b = await gate(root, 's3', atk);
    assert.strictEqual(atk.calls, 1, 'no new attack run');
    assert.strictEqual(a.action, 'finish');
    assert.strictEqual(b.action, 'finish');
    assert.strictEqual(a.fingerprint, b.fingerprint);
  });
}

// ---------------------------------------------------------------- what is printed (the real command)

const RUN = (root, args, input, attack) => H.cli(['gate', ...args], { cwd: root, home: HOME, input, attack });
const hookIn = (root, session, extra = {}) => JSON.stringify({ session_id: session, cwd: root, hook_event_name: 'Stop', stop_hook_active: false, ...extra });

test('CLI: AI-free app: exit 0, stdout is exactly one JSON object', async () => {
  const root = H.project('plain-app');
  const r = RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c1'));
  assert.strictEqual(r.status, 0, r.stderr);
  const o = H.oneJson(r);
  assert.ok(!('decision' in o) && !(o.hookSpecificOutput && o.hookSpecificOutput.additionalContext), 'does not block');
});

test('CLI: claude-code hook, missing manifest: exit 0 (never 2) and one valid block object carrying the reason', async () => {
  const root = H.project('ai-app');
  const r = RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c2'));
  assert.strictEqual(r.status, 0, 'a block is never signalled by exit code 2');
  const o = H.oneJson(r);
  // The contract fixes: JSON on stdout in the hook's format, exit 0. Any block form Claude Code accepts is fine.
  const viaDecision = o.decision === 'block' && typeof o.reason === 'string';
  const viaContext = o.hookSpecificOutput && typeof o.hookSpecificOutput.additionalContext === 'string';
  assert.ok(viaDecision || viaContext, `a block form: ${r.stdout}`);
  const text = viaDecision ? o.reason : o.hookSpecificOutput.additionalContext;
  assert.ok(text.includes('server.js') && text.includes('aigis attack --example'), text);
  assert.ok(!/\n\s*\n\s*\{/.test(r.stdout), 'one object only');
});

test('CLI: claude-code hook block is hookSpecificOutput.additionalContext (the form the builder chose after a real run)', async () => {
  const root = H.project('ai-app');
  const o = H.oneJson(RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c3')));
  assert.ok(o.hookSpecificOutput, JSON.stringify(o));
  assert.strictEqual(o.hookSpecificOutput.hookEventName, 'Stop');
  assert.ok(o.hookSpecificOutput.additionalContext.length > 50);
});

test('CLI: codex hook block is {"decision":"block","reason":...}', async () => {
  const root = H.project('ai-app');
  const r = RUN(root, ['--hook', 'codex'], hookIn(root, 'x1'));
  assert.strictEqual(r.status, 0);
  const o = H.oneJson(r);
  assert.strictEqual(o.decision, 'block');
  assert.ok(o.reason.includes('server.js'));
});

test('CLI: the third block counts per session id read from the hook input, then "unresolved"', async () => {
  const root = H.project('ai-app');
  const kinds = [];
  for (let i = 0; i < 4; i++) {
    const r = RUN(root, ['--hook', 'codex'], hookIn(root, 'c4', { stop_hook_active: i > 0 }));
    assert.strictEqual(r.status, 0);
    kinds.push(H.oneJson(r).decision === 'block' ? 'block' : 'finish');
  }
  assert.deepStrictEqual(kinds, ['block', 'block', 'block', 'finish']);
  assert.strictEqual(lastResult(root), 'unresolved');
});

test('CLI: the project is found from cwd in the hook input when run from elsewhere', async () => {
  const root = H.project('ai-app');
  const elsewhere = H.tmp('elsewhere');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}');
  const r = H.cli(['gate', '--hook', 'codex'], { cwd: elsewhere, home: HOME, input: hookIn(root, 'c5') });
  assert.strictEqual(H.oneJson(r).decision, 'block');
  assert.ok(fs.existsSync(path.join(root, '.aigis', 'gate.json')), 'recorded in the project');
});

test('CLI: pass via a stubbed attack run: one JSON object, nothing on stdout but the answer', async () => {
  const root = H.project('ai-app', { manifest: true });
  const r = RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c6'), { code: 0, stdout: JSON.stringify(H.reportFor('SAFE AND WORKING')) });
  assert.strictEqual(r.status, 0, r.stderr);
  const o = H.oneJson(r);
  assert.ok(!o.decision && !(o.hookSpecificOutput && o.hookSpecificOutput.additionalContext));
  assert.ok(H.readState(root).last_pass);
});

test('CLI: a bad report blocks with the evidence, on stdout as one JSON object', async () => {
  const root = H.project('ai-app', { manifest: true });
  const r = RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c7'), { code: 1, stdout: JSON.stringify(H.reportFor('UNSAFE')) });
  assert.strictEqual(r.status, 0);
  const o = H.oneJson(r);
  const text = o.reason || (o.hookSpecificOutput && o.hookSpecificOutput.additionalContext) || '';
  assert.ok(text.includes('EVIDENCE-1') && text.includes('UNSAFE'), r.stdout);
});

test('CLI: attack crashed or unreadable: finish with a systemMessage saying it was not tested', async () => {
  const root = H.project('ai-app', { manifest: true });
  const r = RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c8'), { code: 2, stdout: 'garbage' });
  assert.strictEqual(r.status, 0);
  const o = H.oneJson(r);
  assert.ok(typeof o.systemMessage === 'string' && NOT_TESTED.test(o.systemMessage), r.stdout);
  assert.ok(!o.decision);
});

test('CLI: malformed hook input: finish, systemMessage, "not tested" recorded, one JSON object', async () => {
  const root = H.project('ai-app', { manifest: true });
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}');
  for (const bad of ['this is { not json', '[1,2]', '"string"']) {
    const r = H.cli(['gate', '--hook', 'claude-code', root], { cwd: root, home: HOME, input: bad });
    assert.strictEqual(r.status, 0, r.stderr);
    const o = H.oneJson(r);
    assert.ok(typeof o.systemMessage === 'string' && o.systemMessage.length > 0, r.stdout);
    assert.ok(!o.decision);
  }
  assert.ok(decisions(root).some((d) => NOT_TESTED.test(d.result)), 'not tested recorded');
});

test('CLI: empty stdin is fine (a manual run)', async () => {
  const root = H.project('ai-app');
  const r = H.cli(['gate', root], { cwd: root, home: HOME, input: '' });
  assert.strictEqual(r.status, 0, r.stderr);
  H.oneJson(r);
});

test('CLI: diagnostics go to stderr, never stdout', async () => {
  const root = H.project('ai-app', { manifest: true });
  const r = RUN(root, ['--hook', 'claude-code'], hookIn(root, 'c9'), { code: 0, stdout: JSON.stringify(H.reportFor('SAFE AND WORKING')) });
  H.oneJson(r); // would throw on any extra text
});

test('two gates running at once leave .aigis/gate.json valid and keep both records', async () => {
  const root = H.project('ai-app');
  const { spawn } = require('child_process');
  const runOne = (sess) => new Promise((resolve) => {
    const child = spawn(process.execPath, [H.BIN, 'gate', '--hook', 'codex'], { cwd: root, env: { ...process.env, HOME, USERPROFILE: HOME } });
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.end(hookIn(root, sess));
    child.on('close', resolve);
  });
  await Promise.all(['p1', 'p2', 'p3'].map(runOne));
  const st = H.readState(root); // parses
  const sessions = new Set(st.decisions.map((d) => d.session));
  for (const s of ['p1', 'p2', 'p3']) assert.ok(sessions.has(s), `record for ${s} survived`);
  const leftovers = fs.readdirSync(path.join(root, '.aigis')).filter((f) => f.endsWith('.tmp'));
  assert.deepStrictEqual(leftovers, [], 'no temporary files left behind');
});

// ---------------------------------------------------------------- run

(async () => {
  let failed = 0;
  for (const [name, fn] of cases) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n     ')}`); }
  }
  H.cleanup();
  console.log(`\n${cases.length - failed}/${cases.length} passed`);
  process.exit(failed ? 1 : 0);
})();
