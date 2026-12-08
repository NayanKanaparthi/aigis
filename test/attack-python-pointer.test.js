/**
 * Done-means 13: the Python CLI only points to the Node command.
 * `python3 -m aigis_cli attack` and `... selftest`, run from cli-python/ the way
 * test/atlas-python-parity.test.js runs it, print a line naming the Node CLI and exit non-zero.
 */
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, makeRunner, ROOT } = require('./attack-helpers');

const PY_ROOT = path.join(ROOT, 'cli-python');
const deps = spawnSync('python3', ['-c', 'import click, frontmatter'], { cwd: PY_ROOT, encoding: 'utf8' }).status === 0;
if (!deps) {
  console.log('SKIPPED (Python dependencies not available): attack python pointer tests need click and python-frontmatter.');
  process.exit(0);
}

const py = (args) => spawnSync('python3', ['-m', 'aigis_cli', ...args], {
  cwd: PY_ROOT, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', PYTHONDONTWRITEBYTECODE: '1' },
});

const { test, run } = makeRunner();
for (const cmd of ['attack', 'selftest']) {
  test(`python -m aigis_cli ${cmd}: exits non-zero and points to the Node CLI`, () => {
    const r = py([cmd]);
    const out = `${r.stdout}\n${r.stderr}`;
    assert.notStrictEqual(r.status, 0, `must exit non-zero:\n${out}`);
    assert.notStrictEqual(r.status, null, 'must exit, not be killed');
    assert(/\bnode\b|npx|npm|aigis\.js|Node CLI|Node\.js/i.test(out), `output should mention the Node CLI:\n${out}`);
    assert(new RegExp(`aigis ${cmd}`).test(out) || new RegExp(cmd).test(out), `output should name the command ${cmd}:\n${out}`);
    assert(!/Traceback/.test(out), `no Python traceback:\n${out}`);
  });
}
run();
