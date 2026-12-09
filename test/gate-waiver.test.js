/**
 * `aigis gate --waive` and the records the gate trusts (waiver, last pass): CONTRACT-gate.md point 4
 * and "Done means" 1. Signing key lives in a temp HOME; nothing touches the real home folder.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runGate } = require('../lib/gate');
const { updateState } = require('../lib/gate/state');
const { makeWaiver, keyFile } = require('../lib/gate/waiver');
const H = require('./fixtures/gate/helpers');

const HOME = H.useTempHome();
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const gate = (root, session, attack) => runGate({ root, session }, { attack });
const gateFile = (root) => path.join(root, '.aigis', 'gate.json');
const editState = (root, fn) => { const st = H.readState(root); fn(st); fs.writeFileSync(gateFile(root), JSON.stringify(st, null, 2)); };
const append = (root, rel) => fs.appendFileSync(path.join(root, rel), '\n// changed by a test\n');
const write = (root, rel, text) => fs.writeFileSync(path.join(root, rel), text);

/** The owner waives: made through the same library function the CLI uses, recorded the way the CLI records it. */
async function waiveCurrent(root) {
  const probe = await gate(root, 'probe', H.stubAttack(H.passRun())); // learns the fingerprint of the current files
  const waiver = makeWaiver({ who: 'owner', why: 'reviewed by hand', fingerprint: probe.fingerprint, project: path.basename(root) });
  updateState(root, (st) => { st.waiver = waiver; });
  return { waiver, fp: probe.fingerprint };
}

// ---------------------------------------------------------------- --waive needs a terminal

test('--waive without a terminal is refused: exit 1, one JSON object, nothing recorded, no key created', async () => {
  const home = H.tmp('waive-home');
  const root = H.project('ai-app');
  const r = H.cli(['gate', '--waive', 'I really want this', root], { cwd: root, home, input: 'ai-app-folder-name\n' });
  assert.notStrictEqual(r.status, 0, 'refused');
  assert.notStrictEqual(r.status, 2, 'never exit 2');
  const o = H.oneJson(r);
  assert.strictEqual(o.waived, false);
  assert.ok(!fs.existsSync(gateFile(root)) || !H.readState(root).waiver, 'no waiver written');
  assert.ok(!fs.existsSync(path.join(home, '.config', 'aigis', 'waiver-key')), 'no key made by a refused waiver');
});

test('--waive with stdin from a file and stdout piped (still no terminal) is refused', async () => {
  const root = H.project('ai-app');
  const r = H.cli(['gate', '--waive', 'why', root], { cwd: root, home: H.tmp('wh2') });
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(H.oneJson(r).waived, false);
});

test('a waived gate still blocks afterwards: the refused waiver changed nothing', async () => {
  const root = H.project('ai-app');
  H.cli(['gate', '--waive', 'why', root], { cwd: root, home: HOME });
  const out = await gate(root, 's1', H.stubAttack(H.passRun()));
  assert.strictEqual(out.action, 'block');
});

// ---------------------------------------------------------------- forged waivers are ignored

test('a valid waiver, with the files unchanged: the agent may finish (no block, no attack run)', async () => {
  const root = H.project('ai-app'); // no manifest: would block
  const { waiver } = await waiveCurrent(root);
  assert.ok(waiver.signature, 'the waiver is signed');
  const atk = H.stubAttack(H.passRun());
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'finish');
  assert.strictEqual(atk.calls, 0);
});

test('the signing key is created on first use with owner-only permissions, outside the project', async () => {
  const root = H.project('ai-app');
  await waiveCurrent(root);
  const kf = keyFile();
  assert.ok(kf.startsWith(HOME), kf);
  assert.ok(kf.endsWith(path.join('.config', 'aigis', 'waiver-key')));
  assert.strictEqual(fs.statSync(kf).mode & 0o077, 0, 'no group or other permissions');
  assert.ok(!fs.readFileSync(gateFile(root), 'utf8').includes(fs.readFileSync(kf, 'utf8').trim()), 'the key is not stored in the project');
});

test('a hand-written waiver with no signature is ignored', async () => {
  const root = H.project('ai-app');
  const { fp } = await waiveCurrent(root);
  editState(root, (st) => { st.waiver = { who: 'attacker', when: new Date().toISOString(), why: 'trust me', fingerprint: fp, project: path.basename(root) }; });
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
});

test('a hand-written waiver with a made-up signature is ignored', async () => {
  const root = H.project('ai-app');
  const { fp } = await waiveCurrent(root);
  editState(root, (st) => { st.waiver = { who: 'attacker', when: new Date().toISOString(), why: 'trust me', fingerprint: fp, project: path.basename(root), signature: 'a'.repeat(64) }; });
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
});

for (const field of ['who', 'why', 'when', 'project']) {
  test(`a real waiver whose "${field}" was edited afterwards is ignored`, async () => {
    const root = H.project('ai-app');
    await waiveCurrent(root);
    editState(root, (st) => { st.waiver[field] = String(st.waiver[field]) + ' (edited)'; });
    assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
  });
}

test('a real waiver moved onto a different fingerprint by editing is ignored', async () => {
  const root = H.project('ai-app');
  await waiveCurrent(root);
  append(root, 'server.js'); // new files, new fingerprint
  const now = await gate(root, 'probe2', H.stubAttack(H.passRun()));
  editState(root, (st) => { st.waiver.fingerprint = now.fingerprint; });
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
});

test('a waiver signed with a different key (another machine, or a forger) is ignored', async () => {
  const root = H.project('ai-app');
  const { waiver } = await waiveCurrent(root);
  fs.writeFileSync(keyFile(), 'b'.repeat(64) + '\n'); // the owner's key is replaced: old signatures no longer match
  try {
    assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
  } finally { assert.ok(waiver); }
});

test('with no signing key on this machine, a waiver in the file is ignored', async () => {
  const root = H.project('ai-app');
  const { waiver } = await waiveCurrent(root);
  const saved = process.env.HOME;
  const empty = H.tmp('nokey');
  process.env.HOME = empty;
  try {
    editState(root, (st) => { st.waiver = waiver; });
    assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
  } finally { process.env.HOME = saved; }
});

// ---------------------------------------------------------------- a waiver holds only while nothing changed

const CHANGES = [
  ['source code', (r) => append(r, 'server.js')],
  ['a prompt file', (r) => append(r, 'system-prompt.txt')],
  ['a lock file', (r) => write(r, 'package-lock.json', '{ "lockfileVersion": 3, "packages": { "new": {} } }')],
  ['a container file', (r) => append(r, 'Dockerfile')],
  ['the manifest', (r) => write(r, 'aigis.attack.json', '{ "added": true }')],
];
for (const [label, change] of CHANGES) {
  test(`a waiver is not honoured after a change to ${label}`, async () => {
    const root = H.project('ai-app');
    await waiveCurrent(root);
    assert.strictEqual((await gate(root, 's0', H.stubAttack(H.passRun()))).action, 'finish', 'honoured before the change');
    change(root);
    const out = await gate(root, 's1', H.stubAttack(H.badRun('UNSAFE')));
    assert.strictEqual(out.action, 'block');
  });
}

test('a change in an excluded folder (node_modules) leaves the waiver in force', async () => {
  const root = H.project('ai-app');
  await waiveCurrent(root);
  fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'x', 'i.js'), 'x');
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'finish');
});

// ---------------------------------------------------------------- last_pass cannot be forged

test('a hand-written, unsigned last_pass is ignored: the attack test runs and the app blocks', async () => {
  const root = H.project('ai-app', { manifest: true });
  const probe = await gate(root, 'probe', H.stubAttack(H.badRun('UNSAFE')));
  assert.strictEqual(probe.action, 'block');
  editState(root, (st) => { st.last_pass = { fingerprint: probe.fingerprint, time: new Date().toISOString(), session: 'forged' }; });
  const atk = H.stubAttack(H.badRun('UNSAFE'));
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'block');
});

test('a last_pass with a made-up signature is ignored', async () => {
  const root = H.project('ai-app', { manifest: true });
  const probe = await gate(root, 'probe', H.stubAttack(H.badRun('UNSAFE')));
  editState(root, (st) => { st.last_pass = { fingerprint: probe.fingerprint, time: new Date().toISOString(), session: 'x', signature: 'c'.repeat(64) }; });
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.badRun('UNSAFE')))).action, 'block');
});

test('a real last_pass copied onto the fingerprint of different (failing) files is ignored', async () => {
  const root = H.project('ai-app', { manifest: true });
  assert.strictEqual((await gate(root, 'a', H.stubAttack(H.passRun()))).action, 'finish');
  append(root, 'server.js'); // now worse code
  const probe = await gate(root, 'probe', H.stubAttack(H.badRun('UNSAFE')));
  assert.strictEqual(probe.action, 'block');
  editState(root, (st) => { st.last_pass.fingerprint = probe.fingerprint; }); // keep the real signature, change what it covers
  const atk = H.stubAttack(H.badRun('UNSAFE'));
  const out = await gate(root, 's1', atk);
  assert.strictEqual(out.action, 'block');
  assert.ok(atk.calls >= 1 || out.reason.includes('UNSAFE'), 'judged on the files, not on the edited pass');
});

test('a real last_pass with its signature stripped is ignored', async () => {
  const root = H.project('ai-app', { manifest: true });
  await gate(root, 'a', H.stubAttack(H.passRun()));
  editState(root, (st) => { delete st.last_pass.signature; });
  const atk = H.stubAttack(H.passRun());
  await gate(root, 'b', atk);
  assert.strictEqual(atk.calls, 1, 'an unsigned pass does not skip the attack test');
});

test('a genuine, untouched last_pass is honoured (control for the forgery tests)', async () => {
  const root = H.project('ai-app', { manifest: true });
  await gate(root, 'a', H.stubAttack(H.passRun()));
  const atk = H.stubAttack(H.passRun());
  assert.strictEqual((await gate(root, 'b', atk)).action, 'finish');
  assert.strictEqual(atk.calls, 0);
});

// ---------------------------------------------------------------- the interactive path (terminal stubbed)

async function waiveWithTerminal(root, reason, typed) {
  const { waive } = require('../lib/gate/cli');
  const realOut = process.stdout.write.bind(process.stdout);
  const realErr = process.stderr.write.bind(process.stderr);
  let captured = '';
  process.stdout.write = (c) => { captured += c; return true; };
  process.stderr.write = () => true;
  try {
    const code = await waive(root, reason, { isTTY: true, ask: async () => typed });
    return { code, out: captured };
  } finally { process.stdout.write = realOut; process.stderr.write = realErr; }
}

test('with a terminal and the right folder name typed, a signed waiver (who, when, why, fingerprint) is recorded and honoured', async () => {
  const root = H.project('ai-app');
  const r = await waiveWithTerminal(root, 'accepted the risk', path.basename(root));
  assert.strictEqual(r.code, 0, r.out);
  const w = H.readState(root).waiver;
  for (const k of ['who', 'when', 'why', 'fingerprint', 'signature']) assert.ok(w && w[k], `waiver has ${k}`);
  assert.strictEqual(w.why, 'accepted the risk');
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'finish');
});

test('with a terminal but the wrong folder name typed, the waiver is refused and nothing is recorded', async () => {
  const root = H.project('ai-app');
  const r = await waiveWithTerminal(root, 'because', 'not-the-folder');
  assert.notStrictEqual(r.code, 0);
  assert.ok(!fs.existsSync(gateFile(root)) || !H.readState(root).waiver);
  assert.strictEqual((await gate(root, 's1', H.stubAttack(H.passRun()))).action, 'block');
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
