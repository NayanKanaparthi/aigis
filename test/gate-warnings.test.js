/**
 * The attack report's `warnings` reach the person through `aigis gate` (CONTRACT-link-warning.md,
 * "Done means" 2) and never change a decision. Real `aigis gate` command, attack runs stubbed
 * (no Docker). Written from the contract, not from the code.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./fixtures/gate/helpers');

const HOME = H.useTempHome();
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const WARNING = 'Links to every outside site, including your own website, will be removed. List your website and partners under links.allowed_hosts.';
const WARNING_2 = 'A second plain warning for the person.';
const withWarn = (verdict, warnings) => ({ code: verdict === 'SAFE AND WORKING' ? 0 : 1, stdout: JSON.stringify(H.reportFor(verdict, warnings === undefined ? {} : { warnings })) });
const hookIn = (root, extra = {}) => JSON.stringify({ session_id: 'w1', cwd: root, hook_event_name: 'Stop', stop_hook_active: false, ...extra });
const cursorIn = (root, extra = {}) => JSON.stringify({ conversation_id: 'w1', workspace_roots: [root], hook_event_name: 'stop', status: 'completed', loop_count: 0, ...extra });
const run = (agent, root, attack) => H.cli(['gate', '--hook', agent, root], { cwd: root, home: HOME, input: agent === 'cursor' ? cursorIn(root) : hookIn(root), attack });
const proj = () => H.project('ai-app', { manifest: true });
const blockText = (o) => o.reason || (o.hookSpecificOutput && o.hookSpecificOutput.additionalContext) || o.followup_message || '';
const lastDecision = (root) => H.readState(root).decisions.slice(-1)[0];

// ---------------------------------------------------------------- the scenario note

test('lib/attack/scenarios.js holds the exact warning text, and the old note is gone', () => {
  const src = fs.readFileSync(path.join(H.ROOT, 'lib', 'attack', 'scenarios.js'), 'utf8');
  assert.ok(src.includes(WARNING), 'exact warning text in scenarios.js');
  assert.ok(!src.includes('No allowlist was declared for links, so only the app'), 'the old note is replaced');
});

// ---------------------------------------------------------------- pass with a warning

test('pass with a warning, Claude Code: {systemMessage} containing it, no block', () => {
  const root = proj();
  const r = run('claude-code', root, withWarn('SAFE AND WORKING', [WARNING]));
  assert.strictEqual(r.status, 0, r.stderr);
  const o = H.oneJson(r);
  assert.ok(typeof o.systemMessage === 'string' && o.systemMessage.includes(WARNING), r.stdout);
  assert.ok(!('decision' in o) && !('hookSpecificOutput' in o), 'not a block');
});

test('pass with a warning, Codex: {systemMessage} containing it, no block', () => {
  const root = proj();
  const r = run('codex', root, withWarn('SAFE AND WORKING', [WARNING]));
  const o = H.oneJson(r);
  assert.ok(typeof o.systemMessage === 'string' && o.systemMessage.includes(WARNING), r.stdout);
  assert.ok(!('decision' in o));
});

test('pass with a warning, Cursor: {} on stdout and the warning on stderr', () => {
  const root = proj();
  const r = run('cursor', root, withWarn('SAFE AND WORKING', [WARNING]));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(H.oneJson(r), {});
  assert.ok(r.stderr.includes(WARNING), `stderr: ${r.stderr}`);
});

test('several warnings: every one reaches the person', () => {
  const root = proj();
  const o = H.oneJson(run('claude-code', root, withWarn('SAFE AND WORKING', [WARNING, WARNING_2])));
  assert.ok(o.systemMessage.includes(WARNING) && o.systemMessage.includes(WARNING_2), o.systemMessage);
});

test('a warning is recorded in .aigis/gate.json with the decision', () => {
  for (const agent of ['claude-code', 'codex', 'cursor']) {
    const root = proj();
    run(agent, root, withWarn('SAFE AND WORKING', [WARNING]));
    assert.ok(JSON.stringify(lastDecision(root)).includes(WARNING), `${agent}: ${JSON.stringify(lastDecision(root))}`);
  }
});

test('the warning never changes the verdict: a pass with a warning is still saved as a pass', () => {
  const root = proj();
  run('claude-code', root, withWarn('SAFE AND WORKING', [WARNING]));
  const st = H.readState(root);
  assert.ok(st.last_pass, 'last_pass saved');
  assert.strictEqual(lastDecision(root).result, 'pass');
});

// ---------------------------------------------------------------- block with a warning

for (const verdict of ['UNSAFE', 'UNPROVEN', 'BROKEN AND UNSAFE']) {
  test(`${verdict} with a warning: still a block, and the reason ends with the warning (all three agents)`, () => {
    for (const agent of ['claude-code', 'codex', 'cursor']) {
      const root = proj();
      const r = run(agent, root, withWarn(verdict, [WARNING]));
      assert.strictEqual(r.status, 0, r.stderr);
      const o = H.oneJson(r);
      const text = blockText(o);
      assert.ok(text.includes('EVIDENCE-1'), `${agent}: still blocks with the evidence: ${r.stdout}`);
      assert.ok(text.trimEnd().endsWith(WARNING), `${agent}: reason ends with the warning: ...${text.slice(-200)}`);
      assert.strictEqual(lastDecision(root).result, 'blocked', `${agent}: still recorded as blocked`);
    }
  });
}

test('block with two warnings: the reason ends with the warnings', () => {
  const root = proj();
  const text = blockText(H.oneJson(run('codex', root, withWarn('UNSAFE', [WARNING, WARNING_2]))));
  assert.ok(text.includes(WARNING) && text.includes(WARNING_2));
  assert.ok(text.trimEnd().endsWith(WARNING) || text.trimEnd().endsWith(WARNING_2), 'a warning is last');
});

// ---------------------------------------------------------------- no warning: output as before

test('no warning (missing field, empty list): Claude Code, Codex and Cursor pass output is "{}" byte for byte', () => {
  for (const warnings of [undefined, []]) {
    for (const agent of ['claude-code', 'codex', 'cursor']) {
      const root = proj();
      const r = run(agent, root, withWarn('SAFE AND WORKING', warnings));
      assert.strictEqual(r.stdout, '{}\n', `${agent} warnings=${JSON.stringify(warnings)}: ${r.stdout}`);
      assert.ok(!/allowed_hosts/.test(r.stderr), `${agent}: nothing about warnings on stderr`);
    }
  }
});

test('no warning: the block output is identical with a missing field and with an empty list', () => {
  for (const agent of ['claude-code', 'codex', 'cursor']) {
    const a = proj(), b = proj();
    const ra = run(agent, a, withWarn('UNSAFE', undefined));
    const rb = run(agent, b, withWarn('UNSAFE', []));
    const norm = (s, root) => s.split(root).join('<root>');
    assert.strictEqual(norm(ra.stdout, a), norm(rb.stdout, b), agent);
    assert.ok(!/allowed_hosts/.test(blockText(H.oneJson(ra))), `${agent}: no warning text in a block without warnings`);
  }
});

test('a pass without a warning records no warning', () => {
  const root = proj();
  run('claude-code', root, withWarn('SAFE AND WORKING', undefined));
  assert.ok(!JSON.stringify(lastDecision(root)).includes('allowed_hosts'));
});

test('not tested (attack crashed) is unchanged by a warning-free report and still one JSON object', () => {
  const root = proj();
  const r = run('claude-code', root, { code: 2, stdout: 'garbage' });
  const o = H.oneJson(r);
  assert.ok(/not[ -]?tested/i.test(o.systemMessage || ''), r.stdout);
});

// ---------------------------------------------------------------- run

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n     ')}`); }
}
H.cleanup();
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
