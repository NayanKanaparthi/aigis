/**
 * `aigis init claude-code` and `aigis init codex` install the gate (CONTRACT-gate.md points 5 and 6;
 * "Done means" 2). Every run uses a temp project and a temp HOME.
 */
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const H = require('./fixtures/gate/helpers');

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const SETTINGS = '.claude/settings.json';
function setup(files = {}) {
  const cwd = H.tmp('init-proj');
  const home = H.tmp('init-home');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  }
  return { cwd, home, init: (agent) => H.cli(['init', agent], { cwd, home }), read: (rel) => fs.readFileSync(path.join(cwd, rel), 'utf8'), has: (rel) => fs.existsSync(path.join(cwd, rel)) };
}
const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;
const stopCommands = (j) => ((j.hooks || {}).Stop || []).flatMap((g) => (g.hooks || []).map((h) => h.command));
const isGate = (c) => /gate --hook claude-code/.test(c);

const EXISTING = {
  model: 'sonnet',
  env: { KEEP_ME: '1' },
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'echo existing-stop-hook', timeout: 5 }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre-tool-hook' }] }],
  },
  permissions: { allow: ['Bash(npm test:*)', 'Read(./src/**)'], deny: ['Read(./.env)'] },
};
const existingText = JSON.stringify(EXISTING, null, 2) + '\n';

test('existing settings: every existing key, hook and rule is kept; the Stop hook and the deny rule are added', () => {
  const p = setup({ [SETTINGS]: existingText });
  const r = p.init('claude-code');
  assert.strictEqual(r.status, 0, out(r));
  const j = JSON.parse(p.read(SETTINGS));
  assert.strictEqual(j.model, 'sonnet');
  assert.deepStrictEqual(j.env, { KEEP_ME: '1' });
  assert.deepStrictEqual(j.hooks.PreToolUse, EXISTING.hooks.PreToolUse);
  assert.deepStrictEqual(j.hooks.Stop[0], EXISTING.hooks.Stop[0], 'the other Stop hook is untouched and still first');
  assert.deepStrictEqual(j.permissions.allow, EXISTING.permissions.allow);
  assert.strictEqual(j.permissions.deny[0], 'Read(./.env)', 'existing deny rule kept, in place');
  const gate = stopCommands(j).filter(isGate);
  assert.strictEqual(gate.length, 1, 'one gate hook');
  assert.ok(j.permissions.deny.includes('Bash(aigis gate --waive:*)'), 'the waive deny rule');
  const entry = j.hooks.Stop.flatMap((g) => g.hooks).find((h) => isGate(h.command));
  assert.strictEqual(entry.type, 'command');
  assert.strictEqual(entry.timeout, 900);
  assert.ok(/Stop hook/i.test(out(r)) && /gate --waive/.test(out(r)), 'prints what it added');
});

test('run twice: nothing added twice, file byte-identical after the second run', () => {
  const p = setup({ [SETTINGS]: existingText });
  p.init('claude-code');
  const first = fs.readFileSync(path.join(p.cwd, SETTINGS));
  const skill1 = fs.readFileSync(path.join(p.cwd, '.claude/skills/aigis/SKILL.md'));
  const r = p.init('claude-code');
  assert.strictEqual(r.status, 0, out(r));
  assert.ok(first.equals(fs.readFileSync(path.join(p.cwd, SETTINGS))), 'settings.json byte-identical');
  assert.ok(skill1.equals(fs.readFileSync(path.join(p.cwd, '.claude/skills/aigis/SKILL.md'))), 'skill byte-identical');
  const j = JSON.parse(p.read(SETTINGS));
  assert.strictEqual(stopCommands(j).filter(isGate).length, 1);
  assert.strictEqual(new Set(j.permissions.deny).size, j.permissions.deny.length, 'no duplicate rules');
});

test('no settings file yet: it is created with the Stop hook and the deny rule', () => {
  const p = setup();
  const r = p.init('claude-code');
  assert.strictEqual(r.status, 0, out(r));
  const j = JSON.parse(p.read(SETTINGS));
  assert.strictEqual(stopCommands(j).filter(isGate).length, 1);
  assert.ok(j.permissions.deny.includes('Bash(aigis gate --waive:*)'));
});

for (const [label, text] of [['broken JSON', '{ "hooks": { "Stop": [ '], ['trailing comma', '{ "model": "x", }'], ['not an object', '[1, 2]'], ['empty file', '']]) {
  test(`invalid settings (${label}): refuses with a clear message and changes nothing`, () => {
    const p = setup({ [SETTINGS]: text });
    const r = p.init('claude-code');
    assert.notStrictEqual(r.status, 0, 'non-zero exit');
    assert.ok(/settings\.json/.test(out(r)) && /(valid JSON|JSON|empty)/i.test(out(r)), out(r));
    assert.strictEqual(p.read(SETTINGS), text, 'file untouched');
    assert.ok(!p.has('.claude/skills/aigis/SKILL.md'), 'nothing else written either');
  });
}

test('wrong shapes in settings (hooks.Stop not a list) are refused, not overwritten', () => {
  const text = JSON.stringify({ hooks: { Stop: 'nope' } });
  const p = setup({ [SETTINGS]: text });
  const r = p.init('claude-code');
  assert.notStrictEqual(r.status, 0, out(r));
  assert.strictEqual(p.read(SETTINGS), text);
});

test('the project skill file .claude/skills/aigis/SKILL.md is written, and the home copy as before', () => {
  const p = setup();
  const r = p.init('claude-code');
  assert.strictEqual(r.status, 0, out(r));
  const proj = p.read('.claude/skills/aigis/SKILL.md');
  assert.ok(proj.includes('Aigis core skill'));
  const homeCopy = fs.readFileSync(path.join(p.home, '.claude', 'skills', 'aigis', 'SKILL.md'), 'utf8');
  assert.strictEqual(proj, homeCopy, 'same content in both places');
});

test('the hook command uses absolute paths to node and aigis when they are known, and the command works with an empty PATH', () => {
  const p = setup();
  p.init('claude-code');
  const j = JSON.parse(p.read(SETTINGS));
  const cmd = stopCommands(j).find(isGate);
  assert.ok(cmd.includes(process.execPath), `absolute node in: ${cmd}`);
  assert.ok(cmd.includes(H.BIN), `absolute aigis in: ${cmd}`);
  // Run the very command the agent would run, with nothing on PATH, in an app with no AI.
  const plain = H.project('plain-app');
  const r = spawnSync('/bin/sh', ['-c', cmd], {
    cwd: plain, input: JSON.stringify({ session_id: 'i1', cwd: plain }), encoding: 'utf8',
    env: { PATH: '/nonexistent', HOME: p.home, USERPROFILE: p.home },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  H.oneJson(r);
});

test('init claude-code leaves other project files alone', () => {
  const p = setup({ 'src/app.js': 'x', 'package.json': '{}' });
  p.init('claude-code');
  assert.strictEqual(p.read('src/app.js'), 'x');
  assert.strictEqual(p.read('package.json'), '{}');
});

// ---------------------------------------------------------------- codex

test('init codex writes the Stop hook in .codex/hooks.json and says the owner must approve it once', () => {
  const p = setup();
  const r = p.init('codex');
  assert.strictEqual(r.status, 0, out(r));
  const j = JSON.parse(p.read('.codex/hooks.json'));
  const cmds = stopCommands(j);
  assert.strictEqual(cmds.length, 1);
  assert.ok(/gate --hook codex/.test(cmds[0]), cmds[0]);
  assert.strictEqual(j.hooks.Stop[0].hooks[0].timeout, 900);
  assert.ok(/approve/i.test(out(r)), 'prints the one-time approval note');
});

test('init codex: existing hooks kept, run twice adds nothing twice, invalid JSON refused', () => {
  const existing = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], PreToolUse: [{ hooks: [{ type: 'command', command: 'echo pre' }] }] } }, null, 2) + '\n';
  const p = setup({ '.codex/hooks.json': existing });
  p.init('codex');
  const first = p.read('.codex/hooks.json');
  const j = JSON.parse(first);
  assert.strictEqual(j.hooks.Stop[0].hooks[0].command, 'echo mine');
  assert.strictEqual(j.hooks.PreToolUse[0].hooks[0].command, 'echo pre');
  assert.strictEqual(stopCommands(j).length, 2);
  p.init('codex');
  assert.strictEqual(p.read('.codex/hooks.json'), first, 'byte-identical on the second run');
  const bad = setup({ '.codex/hooks.json': '{ nope' });
  const r = bad.init('codex');
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(bad.read('.codex/hooks.json'), '{ nope');
});

test('other agents (copilot, windsurf) get no Stop hook (cursor has its own hooks file, see gate-cursor-init.test.js)', () => {
  for (const agent of ['copilot', 'windsurf']) {
    const p = setup();
    p.init(agent);
    assert.ok(!p.has(SETTINGS) && !p.has('.codex/hooks.json'), `${agent} wrote a hook file`);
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
