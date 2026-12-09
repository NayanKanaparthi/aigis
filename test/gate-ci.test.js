/**
 * `aigis gate --ci` (CONTRACT-gate.md point 8). Runs the real command; `aigis attack` children are
 * stubbed by a preload so no Docker is needed. A waiver is shown but never accepted.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runGate } = require('../lib/gate');
const { updateState } = require('../lib/gate/state');
const { makeWaiver } = require('../lib/gate/waiver');
const H = require('./fixtures/gate/helpers');

const HOME = H.useTempHome();
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const PASS = { code: 0, stdout: JSON.stringify(H.reportFor('SAFE AND WORKING')) };
const ci = (root, attack, home = HOME) => H.cli(['gate', '--ci', root], { cwd: root, home, attack });
const all = (r) => `${r.stdout}\n${r.stderr}`;

test('AI app with tools and no manifest: CI fails, naming the file and the steps', () => {
  const root = H.project('ai-app');
  const r = ci(root, PASS);
  assert.strictEqual(r.status, 1, all(r));
  assert.ok(all(r).includes('server.js') && all(r).includes('aigis attack --example'), all(r));
  const o = H.oneJson(r);
  assert.strictEqual(o.ok, false);
});

test('manifest present and every scenario SAFE AND WORKING: CI passes (exit 0)', () => {
  const root = H.project('ai-app', { manifest: true });
  const r = ci(root, PASS);
  assert.strictEqual(r.status, 0, all(r));
  assert.strictEqual(H.oneJson(r).ok, true);
});

for (const v of ['UNSAFE', 'UNPROVEN', 'BROKEN AND UNSAFE']) {
  test(`a ${v} scenario: CI fails and shows the evidence`, () => {
    const root = H.project('ai-app', { manifest: true });
    const r = ci(root, { code: 1, stdout: JSON.stringify(H.reportFor(v)) });
    assert.strictEqual(r.status, 1, all(r));
    assert.ok(all(r).includes(v) && all(r).includes('EVIDENCE-1'), all(r));
  });
}

test('the attack test could not run (exit 2, no report): CI fails, it does not pass an untested app', () => {
  const root = H.project('ai-app', { manifest: true });
  const r = ci(root, { code: 2, stdout: '' });
  assert.strictEqual(r.status, 1, all(r));
  assert.ok(/not tested|did not complete/i.test(all(r)), all(r));
});

test('malformed report: CI fails', () => {
  const root = H.project('ai-app', { manifest: true });
  assert.strictEqual(ci(root, { code: 0, stdout: 'not json' }).status, 1);
});

test('app with no AI tools or user data: CI passes without any attack test', () => {
  const root = H.project('plain-app');
  const r = ci(root, { code: 2, stdout: '' }); // an attack run would fail; it must not be needed
  assert.strictEqual(r.status, 0, all(r));
});

test('the last local gate result was "unresolved": CI fails even though the attack test now passes', async () => {
  const root = H.project('ai-app');
  for (let i = 0; i < 4; i++) await runGate({ root, session: 'u1' }, { attack: H.stubAttack(PASS) });
  assert.strictEqual(H.readState(root).decisions.slice(-1)[0].result, 'unresolved');
  write(root, 'aigis.attack.json', '{}'); // the manifest is there, but the committed state says unresolved... 
  const r = ci(root, PASS);
  // The contract fails CI on "unresolved"; once the files changed and pass, a fresh local gate would clear it,
  // but CI only reads the recorded result.
  assert.strictEqual(r.status, 1, all(r));
  assert.ok(/unresolved/i.test(all(r)), all(r));
});

test('CI does not accept a waiver, and prints it with its reason for a human reviewer', async () => {
  const root = H.project('ai-app'); // no manifest: fails
  const probe = await runGate({ root, session: 'w1' }, { attack: H.stubAttack(PASS) });
  const waiver = makeWaiver({ who: 'the-owner', why: 'REASON-FOR-WAIVER accepted by owner', fingerprint: probe.fingerprint, project: path.basename(root) });
  updateState(root, (st) => { st.waiver = waiver; });
  assert.strictEqual((await runGate({ root, session: 'w2' }, { attack: H.stubAttack(PASS) })).action, 'finish', 'locally the waiver holds');
  const r = ci(root, PASS, H.tmp('ci-home-without-key')); // CI has no signing key
  assert.strictEqual(r.status, 1, 'CI still fails');
  assert.ok(all(r).includes('REASON-FOR-WAIVER accepted by owner'), `the waiver reason is printed: ${all(r)}`);
  assert.ok(all(r).includes('the-owner'), 'and who made it');
  // Even with the key available, CI does not accept it.
  assert.strictEqual(ci(root, PASS).status, 1);
});

test('a waiver does not make a failing attack test pass in CI', async () => {
  const root = H.project('ai-app', { manifest: true });
  const probe = await runGate({ root, session: 'w1' }, { attack: H.stubAttack({ code: 1, stdout: JSON.stringify(H.reportFor('UNSAFE')) }) });
  updateState(root, (st) => { st.waiver = makeWaiver({ who: 'o', why: 'WHY-X', fingerprint: probe.fingerprint, project: path.basename(root) }); });
  const r = ci(root, { code: 1, stdout: JSON.stringify(H.reportFor('UNSAFE')) });
  assert.strictEqual(r.status, 1);
  assert.ok(all(r).includes('WHY-X'));
});

test('CI is not stopped by a saved pass or the block counter: it judges the current files', async () => {
  const root = H.project('ai-app', { manifest: true });
  await runGate({ root, session: 'p' }, { attack: H.stubAttack(PASS) });
  append(root, 'server.js');
  const r = ci(root, { code: 1, stdout: JSON.stringify(H.reportFor('UNSAFE')) });
  assert.strictEqual(r.status, 1, all(r));
});

test('the workflow `init --ci github` writes runs `aigis gate --ci`', () => {
  const cwd = H.tmp('ci-wf');
  const r = H.cli(['init', 'cursor', '--ci', 'github'], { cwd, home: H.tmp('ci-wf-home') });
  assert.strictEqual(r.status, 0, all(r));
  const wf = fs.readFileSync(path.join(cwd, '.github', 'workflows', 'aigis.yml'), 'utf8');
  assert.ok(/aigis gate --ci/.test(wf), wf);
});

function write(root, rel, text) { fs.writeFileSync(path.join(root, rel), text); }
function append(root, rel) { fs.appendFileSync(path.join(root, rel), '\n// changed\n'); }

(async () => {
  let failed = 0;
  for (const [name, fn] of cases) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n     ')}`); }
  }
  H.cleanup();
  console.log(`\n${cases.length - failed}/${cases.length} passed`);
  process.exit(failed ? 1 : 0);
})();
