/**
 * Addendum 7 B: the text report of `aigis verify <area> --auto` for the two agent areas ends
 * with a pointer to `aigis attack`, in both CLIs. Nothing else changes: other areas do not get
 * it, and the --json output is identical to main's.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, makeRunner, ROOT } = require('./attack-helpers');

const LINE = "These checks look for the guide's function names. Correct code with other names shows as FAIL here. To check what the app actually does, run: aigis attack";
const PY_ROOT = path.join(ROOT, 'cli-python');
const pyReady = spawnSync('python3', ['-c', 'import click, frontmatter'], { cwd: PY_ROOT, encoding: 'utf8' }).status === 0;
if (!pyReady) console.log('SKIPPED (Python dependencies not available): the Python half of the verify-line checks.');

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'aigis-vl-proj-'));
fs.writeFileSync(path.join(project, 'app.py'), 'import os\n\ndef handle(request):\n    return {"ok": True}\n\ndef send_email_reply(to, subject, body):\n    pass\n');

const envBase = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', COLUMNS: '400', PYTHONDONTWRITEBYTECODE: '1' };
const node = (args, root = ROOT) => spawnSync(process.execPath, [path.join(root, 'bin', 'aigis.js'), ...args], { cwd: root, encoding: 'utf8', env: envBase });
const py = (args) => spawnSync('python3', ['-m', 'aigis_cli', ...args], { cwd: PY_ROOT, encoding: 'utf8', env: envBase });
const lastLine = (s) => s.replace(/\s+$/, '').split('\n').pop();

const { test, run } = makeRunner();

for (const area of ['agent-tool-safety', 'agent-permissions']) {
  test(`node: verify ${area} --auto ends with the pointer line`, () => {
    const r = node(['verify', area, '--auto', project]);
    assert.strictEqual(lastLine(r.stdout), LINE, `${r.stdout.slice(-600)}\n${r.stderr.slice(0, 300)}`);
  });
  if (pyReady) {
    test(`python: verify ${area} --auto ends with the pointer line`, () => {
      const r = py(['verify', area, '--auto', project]);
      assert.strictEqual(lastLine(r.stdout), LINE, `${r.stdout.slice(-600)}\n${r.stderr.slice(0, 300)}`);
    });
  }
}

test('node: verify input-validation --auto does not have the line', () => {
  const r = node(['verify', 'input-validation', '--auto', project]);
  assert.strictEqual(r.status === null, false);
  assert(!r.stdout.includes('aigis attack') && !r.stdout.includes("function names"), r.stdout.slice(-400));
});
if (pyReady) {
  test('python: verify input-validation --auto does not have the line', () => {
    const r = py(['verify', 'input-validation', '--auto', project]);
    assert(!r.stdout.includes('aigis attack') && !r.stdout.includes("function names"), r.stdout.slice(-400));
  });
}

test('node: --json output for agent-tool-safety and agent-permissions equals main\'s', () => {
  const main = fs.mkdtempSync(path.join(os.tmpdir(), 'aigis-vl-main-'));
  const arch = spawnSync('sh', ['-c', `git -C "${ROOT}" archive main | tar -x -C "${main}"`], { encoding: 'utf8' });
  assert.strictEqual(arch.status, 0, `git archive main failed: ${arch.stderr}`);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(main, 'node_modules'));
  for (const area of ['agent-tool-safety', 'agent-permissions']) {
    const mine = node(['verify', area, '--auto', project, '--json']);
    const theirs = node(['verify', area, '--auto', project, '--json'], main);
    assert.strictEqual(theirs.status, mine.status, 'same exit code');
    assert(theirs.stdout.trim().startsWith('{'), `main gave JSON: ${theirs.stdout.slice(0, 200)}${theirs.stderr.slice(0, 200)}`);
    assert.strictEqual(mine.stdout, theirs.stdout, `${area} --json differs from main`);
  }
});

run();
