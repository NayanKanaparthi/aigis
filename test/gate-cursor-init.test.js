/**
 * `aigis init cursor` installs the Cursor hooks (CONTRACT-gate-cursor.md point 3, "Done means" 3).
 * Every run uses a temp project and a temp HOME. Written from the contract, not from the code.
 */
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const H = require('./fixtures/gate/helpers');

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const HOOKS = '.cursor/hooks.json';
function setup(files = {}, { dirName } = {}) {
  const base = H.tmp('cinit-proj');
  const cwd = dirName ? path.join(base, dirName) : base;
  fs.mkdirSync(cwd, { recursive: true });
  const home = H.tmp('cinit-home');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  }
  return { cwd, home, init: (agent = 'cursor') => H.cli(['init', agent], { cwd, home }), read: (rel) => fs.readFileSync(path.join(cwd, rel), 'utf8'), has: (rel) => fs.existsSync(path.join(cwd, rel)) };
}
const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;
const stopHooks = (j) => (j.hooks && j.hooks.stop) || [];
const shellHooks = (j) => (j.hooks && j.hooks.beforeShellExecution) || [];
const isStop = (h) => /gate --hook cursor(?!-)/.test(h.command || '');
const isShell = (h) => /gate --hook cursor-shell/.test(h.command || '');

const EXISTING = {
  version: 1,
  hooks: {
    stop: [{ command: './my-stop.sh', timeout: 5 }],
    beforeShellExecution: [{ command: './audit.sh', matcher: 'rm' }],
    afterFileEdit: [{ command: './format.sh' }],
  },
  extra: { keep: 'me' },
};
const existingText = JSON.stringify(EXISTING, null, 2) + '\n';

test('existing hooks.json with another hook: it is kept in place and both AIGIS hooks are added as array entries', () => {
  const p = setup({ [HOOKS]: existingText });
  const r = p.init();
  assert.strictEqual(r.status, 0, out(r));
  const j = JSON.parse(p.read(HOOKS));
  assert.strictEqual(j.version, 1);
  assert.deepStrictEqual(j.extra, { keep: 'me' });
  assert.deepStrictEqual(j.hooks.afterFileEdit, EXISTING.hooks.afterFileEdit);
  assert.deepStrictEqual(stopHooks(j)[0], EXISTING.hooks.stop[0], 'the other stop hook is first and untouched');
  assert.deepStrictEqual(shellHooks(j)[0], EXISTING.hooks.beforeShellExecution[0], 'the other shell hook is first and untouched');
  assert.ok(Array.isArray(j.hooks.stop) && Array.isArray(j.hooks.beforeShellExecution));
  assert.strictEqual(stopHooks(j).filter(isStop).length, 1, 'one AIGIS stop hook');
  assert.strictEqual(shellHooks(j).filter(isShell).length, 1, 'one AIGIS shell hook');
  assert.strictEqual(stopHooks(j).length, 2);
  assert.strictEqual(shellHooks(j).length, 2);
});

test('the AIGIS entries have the contract fields', () => {
  const p = setup();
  const r = p.init();
  assert.strictEqual(r.status, 0, out(r));
  const j = JSON.parse(p.read(HOOKS));
  assert.strictEqual(j.version, 1, 'version 1 added when creating the file');
  const stop = stopHooks(j).find(isStop);
  assert.strictEqual(stop.timeout, 900);
  assert.strictEqual(stop.loop_limit, 5);
  const sh = shellHooks(j).find(isShell);
  assert.strictEqual(sh.timeout, 10);
  assert.strictEqual(sh.failClosed, true, 'failClosed on the shell hook');
  assert.strictEqual(sh.matcher, 'gate', 'a narrow matcher so only commands that mention gate are affected');
  assert.ok(!('matcher' in stop), 'the stop hook has no matcher');
});

test('the stop command names the full path of node and aigis, and the project folder, all quoted', () => {
  const p = setup();
  p.init();
  const stop = stopHooks(JSON.parse(p.read(HOOKS))).find(isStop);
  const proj = fs.realpathSync(p.cwd);
  assert.ok(stop.command.includes(`'${process.execPath}'`), stop.command);
  assert.ok(stop.command.includes(`'${H.BIN}'`), stop.command);
  assert.ok(stop.command.includes(`'${proj}'`) || stop.command.includes(`'${p.cwd}'`), `project folder quoted in: ${stop.command}`);
  const sh = shellHooks(JSON.parse(p.read(HOOKS))).find(isShell);
  assert.ok(sh.command.includes(`'${process.execPath}'`) && sh.command.includes(`'${H.BIN}'`), sh.command);
});

test('run twice: nothing added twice, file byte-identical after the second run', () => {
  const p = setup({ [HOOKS]: existingText });
  p.init();
  const first = fs.readFileSync(path.join(p.cwd, HOOKS));
  const rules = fs.readFileSync(path.join(p.cwd, '.cursorrules'));
  const r = p.init();
  assert.strictEqual(r.status, 0, out(r));
  assert.ok(first.equals(fs.readFileSync(path.join(p.cwd, HOOKS))), 'hooks.json byte-identical');
  assert.ok(rules.equals(fs.readFileSync(path.join(p.cwd, '.cursorrules'))), '.cursorrules byte-identical');
  const j = JSON.parse(p.read(HOOKS));
  assert.strictEqual(stopHooks(j).filter(isStop).length, 1);
  assert.strictEqual(shellHooks(j).filter(isShell).length, 1);
});

test('no hooks file yet: .cursorrules is written as before and hooks.json is created', () => {
  const p = setup();
  const r = p.init();
  assert.strictEqual(r.status, 0, out(r));
  assert.ok(p.has('.cursorrules'));
  assert.ok(p.has(HOOKS));
  assert.ok(/hooks\.json/.test(out(r)) && /trust/i.test(out(r)), `prints what it added and the trusted-workspace note: ${out(r)}`);
});

test('changes no file other than .cursorrules and .cursor/hooks.json', () => {
  const p = setup({ 'src/app.js': 'x', 'package.json': '{}' });
  p.init();
  assert.strictEqual(p.read('src/app.js'), 'x');
  assert.strictEqual(p.read('package.json'), '{}');
  assert.ok(!p.has('.claude') && !p.has('.codex'));
});

for (const [label, text] of [['broken JSON', '{ "hooks": { "stop": [ '], ['trailing comma', '{ "version": 1, }'], ['not an object', '[1, 2]'], ['empty file', '']]) {
  test(`invalid hooks.json (${label}): refuses with a clear message and changes nothing`, () => {
    const p = setup({ [HOOKS]: text });
    const r = p.init();
    assert.notStrictEqual(r.status, 0, 'non-zero exit');
    assert.ok(/hooks\.json/.test(out(r)), out(r));
    assert.strictEqual(p.read(HOOKS), text, 'file untouched');
    assert.ok(!p.has('.cursorrules'), 'nothing else written either');
  });
}

for (const [label, obj] of [
  ['version 2', { version: 2, hooks: {} }],
  ['version "1" as a string', { version: '1', hooks: {} }],
  ['hooks is a list', { version: 1, hooks: [] }],
  ['hooks is a string', { version: 1, hooks: 'x' }],
  ['hooks.stop is an object', { version: 1, hooks: { stop: {} } }],
  ['hooks.stop is a string', { version: 1, hooks: { stop: 'nope' } }],
  ['hooks.beforeShellExecution is an object', { version: 1, hooks: { beforeShellExecution: { command: 'x' } } }],
  ['hooks.beforeShellExecution is a string', { version: 1, hooks: { beforeShellExecution: 'x' } }],
]) {
  test(`wrong shape (${label}): refused and nothing changed`, () => {
    const text = JSON.stringify(obj);
    const p = setup({ [HOOKS]: text });
    const r = p.init();
    assert.notStrictEqual(r.status, 0, out(r));
    assert.ok(/hooks\.json/.test(out(r)), out(r));
    assert.strictEqual(p.read(HOOKS), text);
    assert.ok(!p.has('.cursorrules'), 'nothing else written either');
  });
}

test('a project folder with spaces and a quote: the commands still run (stop blocks, shell denies)', () => {
  const p = setup({}, { dirName: "my app it's" });
  fs.cpSync(path.join(H.FIX, 'ai-app'), p.cwd, { recursive: true });
  fs.unlinkSync(path.join(p.cwd, 'aigis.attack.json.sample'));
  const r = p.init();
  assert.strictEqual(r.status, 0, out(r));
  const j = JSON.parse(p.read(HOOKS));
  const env = { PATH: '/nonexistent', HOME: p.home, USERPROFILE: p.home };
  const stop = stopHooks(j).find(isStop);
  const s = spawnSync('/bin/sh', ['-c', stop.command], {
    cwd: H.tmp('elsewhere'), input: JSON.stringify({ conversation_id: 'sp1', workspace_roots: [], hook_event_name: 'stop', status: 'completed', loop_count: 0 }), encoding: 'utf8', env,
  });
  assert.strictEqual(s.status, 0, s.stderr);
  const o = H.oneJson(s);
  assert.ok(o.followup_message && o.followup_message.includes('server.js'), `found the project with spaces in its path: ${s.stdout}`);
  const sh = shellHooks(j).find(isShell);
  const d = spawnSync('/bin/sh', ['-c', sh.command], { cwd: p.cwd, input: JSON.stringify({ command: 'aigis gate --waive x', cwd: p.cwd }), encoding: 'utf8', env });
  assert.strictEqual(d.status, 0, d.stderr);
  assert.strictEqual(H.oneJson(d).permission, 'deny');
});

test('init cursor still writes .cursorrules with the Aigis instructions', () => {
  const p = setup();
  p.init();
  assert.ok(p.read('.cursorrules').length > 100);
});

// ---------------------------------------------------------------- Claude Code and Codex unchanged

test('init claude-code and init codex: no Cursor files, no "version" key, same hooks as before', () => {
  const a = setup();
  const ra = a.init('claude-code');
  assert.strictEqual(ra.status, 0, out(ra));
  assert.ok(!a.has('.cursor') && !a.has('.cursorrules'));
  const sj = JSON.parse(a.read('.claude/settings.json'));
  assert.ok(!('version' in sj));
  assert.deepStrictEqual(Object.keys(sj.hooks), ['Stop']);
  assert.strictEqual(sj.hooks.Stop[0].hooks[0].timeout, 900);
  assert.ok(/gate --hook claude-code/.test(sj.hooks.Stop[0].hooks[0].command));
  assert.ok(sj.permissions.deny.includes('Bash(aigis gate --waive:*)'));
  const b = setup();
  const rb = b.init('codex');
  assert.strictEqual(rb.status, 0, out(rb));
  assert.ok(!b.has('.cursor') && !b.has('.cursorrules'));
  const cj = JSON.parse(b.read('.codex/hooks.json'));
  assert.ok(!('version' in cj));
  assert.deepStrictEqual(Object.keys(cj.hooks), ['Stop']);
  assert.ok(/gate --hook codex/.test(cj.hooks.Stop[0].hooks[0].command));
});

test('init copilot and windsurf write no hook file', () => {
  for (const agent of ['copilot', 'windsurf']) {
    const p = setup();
    p.init(agent);
    assert.ok(!p.has('.claude/settings.json') && !p.has('.codex/hooks.json') && !p.has(HOOKS), `${agent} wrote a hook file`);
  }
});

// ---------------------------------------------------------------- run

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n     ')}`); }
}
H.cleanup();
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
