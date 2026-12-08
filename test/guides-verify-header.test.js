// Contract "Done means" 10: `verify --auto` text report never claims "Controls satisfied" without at least one passing automatic check.
const h = require('./guides-helpers');
const { assert, fs, os, path, spawnSync, ROOT, pyDeps } = h;

const NONE = 'Controls in scope (no automatic checks; judgment required):';
const SAT = 'Controls satisfied';
const PARTIAL = 'Controls in scope (partial';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-home-'));
const baseEnv = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', FORCE_COLOR: '0' };
function node(args, cwd, root = ROOT) { return spawnSync(process.execPath, [path.join(root, 'bin', 'aigis.js'), ...args], { cwd, encoding: 'utf8', env: baseEnv }); }
// Same way test/atlas-python-parity.test.js runs it: from cli-python/, so the working-tree package is used (an older aigis_cli may be installed). The project is passed as an absolute path instead of ".".
function python(args, cwd) {
  return spawnSync('python3', ['-c', 'from aigis_cli.cli import cli; cli()', ...args.map((a) => (a === '.' ? cwd : a))], { cwd: path.join(ROOT, 'cli-python'), encoding: 'utf8', env: baseEnv });
}
function project(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-proj-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(d, name), text);
  return d;
}
const headerLine = (out) => (out.match(/^.*Controls (?:satisfied|in scope).*$/m) || [''])[0].replace(/[─\s]+$/, '').replace(/^[─\s]+/, '');
function both(args, cwd) {
  const out = [['Node', node(args, cwd)]];
  if (pyDeps()) out.push(['Python', python(args, cwd)]); else console.log('SKIPPED Python half (python3 or click/frontmatter missing)');
  for (const [who, r] of out) assert.strictEqual(r.status, 0, `Done means 10 (${who}) ${args.join(' ')} exit ${r.status}: ${r.stderr}`);
  return out;
}

h.runCases([
  ['done-means 10: areas with zero automatic checks print the "no automatic checks" header, never "Controls satisfied"', () => {
    const dir = project({ 'app.py': 'x = 1\n' });
    for (const area of ['binding-claims', 'rag-security']) {
      for (const [who, r] of both(['verify', area, '--auto', '.'], dir)) {
        assert.ok(r.stdout.includes(NONE), `Done means 10 (${who}, ${area}): header "${NONE}" missing`);
        assert.ok(!r.stdout.includes(SAT), `Done means 10 (${who}, ${area}): must not print "${SAT}"`);
      }
    }
  }],
  ['done-means 10: an area whose automatic checks all pass still prints "Controls satisfied"', () => {
    // data-integrity has one automatic rule (V1: checksum, hashlib hexdigest, ingestion_date, provenance).
    const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/index/auto-verify-rules.json'), 'utf8'));
    assert.strictEqual(Object.keys(rules['data-integrity'].auto).length, 1, 'fixture assumption: data-integrity has exactly one automatic rule');
    const dir = project({ 'app.py': 'checksum = "abc"\ningested_at = "2026-01-01"\nprovenance = "upload"\n' });
    for (const [who, r] of both(['verify', 'data-integrity', '--auto', '.'], dir)) {
      assert.ok(r.stdout.includes(SAT), `Done means 10 (${who}): "${SAT}" missing when all automatic checks pass\n${r.stdout}`);
      assert.ok(!r.stdout.includes(NONE), `Done means 10 (${who}): wrong "no automatic checks" header`);
    }
  }],
  ['done-means 10: an area with a failing automatic check prints the partial header only', () => {
    const dir = project({ 'app.py': 'x = 1\n' });
    for (const [who, r] of both(['verify', 'data-integrity', '--auto', '.'], dir)) {
      assert.ok(r.stdout.includes(PARTIAL), `Done means 10 (${who}): partial header missing\n${r.stdout}`);
      assert.ok(!r.stdout.includes(SAT) && !r.stdout.includes(NONE), `Done means 10 (${who}): printed a satisfied or no-checks header despite a failing check`);
    }
  }],
  ['done-means 10: Node and Python print the same header line', () => {
    if (!pyDeps()) { console.log('SKIPPED Python header comparison (python3 or click/frontmatter missing)'); return; }
    const pass = project({ 'app.py': 'checksum = "abc"\ningested_at = "2026-01-01"\nprovenance = "upload"\n' });
    const fail = project({ 'app.py': 'x = 1\n' });
    for (const [area, dir] of [['binding-claims', fail], ['rag-security', fail], ['data-integrity', pass], ['data-integrity', fail]]) {
      const n = headerLine(node(['verify', area, '--auto', '.'], dir).stdout), p = headerLine(python(['verify', area, '--auto', '.'], dir).stdout);
      assert.ok(n.length > 0, `Done means 10: Node printed no header for ${area}`);
      assert.strictEqual(p, n, `Done means 10: header differs for ${area}: Node "${n}" vs Python "${p}"`);
    }
  }],
  ['done-means 10: --json output for rag-security is byte-identical to the code at main', () => {
    const old = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-main-'));
    const tar = spawnSync('sh', ['-c', `git archive main | tar -x -C "${old}"`], { cwd: ROOT, encoding: 'utf8' });
    assert.strictEqual(tar.status, 0, `git archive main failed: ${tar.stderr}`);
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(old, 'node_modules'));
    const dir = project({ 'app.py': 'x = 1\n' });
    const before = node(['verify', 'rag-security', '--auto', dir, '--json'], dir, old), after = node(['verify', 'rag-security', '--auto', dir, '--json'], dir);
    assert.strictEqual(before.status, 0, `main code failed: ${before.stderr}`);
    assert.strictEqual(after.stdout, before.stdout, 'Done means 10: --json output for rag-security changed');
    fs.rmSync(old, { recursive: true, force: true });
  }],
]);
