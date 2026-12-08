// Shared helpers for test/guides-*.test.js (not itself a test; the runner only picks *.test.js).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const matter = require('gray-matter');

const ROOT = path.join(__dirname, '..');
const ID = 'binding-claims';
const TITLE = 'Binding promises and factual claims in replies';
const REL = `content/skills/areas/${ID}.md`;
// The Python package ships a byte copy of content/ (see scripts/check-content-sync.js).
const PY_REL = `cli-python/aigis_cli/${REL}`;
const abs = (rel) => path.join(ROOT, rel);

function must(rel, why) {
  assert.ok(fs.existsSync(abs(rel)), `${why}: ${rel} is missing`);
  return abs(rel);
}
function guideText() { return fs.readFileSync(must(REL, 'guide file'), 'utf8'); }
function guideMatter() { return matter(guideText()); }
// Text of a "## heading" section, up to the next "## " heading.
function section(text, heading) {
  const start = text.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `section "${heading}" missing`);
  const end = text.indexOf('\n## ', start + 4);
  return text.slice(start, end < 0 ? undefined : end);
}
// The seven step bodies, keyed 1..7.
function steps(text) {
  const proc = section(text, 'Implementation procedure');
  const parts = proc.split(/^### (?=Step \d)/m).slice(1);
  return parts;
}
function sentences(text) { return text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/); }
function has(text, re) { return re.test(text); }

function run(args, opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'guides-home-'));
  return spawnSync(process.execPath, [path.join(ROOT, 'bin', 'aigis.js'), ...args], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', FORCE_COLOR: '0', ...(opts.env || {}) },
  });
}
// Same way test/atlas-python-parity.test.js runs the Python CLI.
const pyRoot = path.join(ROOT, 'cli-python');
function pyDeps() { return spawnSync('python3', ['-c', 'import click, frontmatter'], { cwd: pyRoot, encoding: 'utf8' }).status === 0; }
function py(args) {
  return spawnSync('python3', ['-c', 'from aigis_cli.cli import cli; cli()', ...args], {
    cwd: pyRoot, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
}
function hasPython3() { const r = spawnSync('python3', ['--version'], { encoding: 'utf8' }); return !(r.error && r.error.code === 'ENOENT'); }

// Tiny runner: every case runs, failures are listed, exit 1 if any failed.
function runCases(cases) {
  let failed = 0;
  for (const [name, fn] of cases) {
    try { fn(); console.log(`ok   ${name}`); }
    catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message || e).split('\n').join('\n     ')}`); }
  }
  if (failed) { console.log(`${failed} of ${cases.length} failed`); process.exit(1); }
  console.log(`${cases.length} passed`);
}

module.exports = { assert, fs, os, path, spawnSync, matter, ROOT, ID, TITLE, REL, PY_REL, abs, must, guideText, guideMatter, section, steps, sentences, has, run, py, pyDeps, hasPython3, runCases };
