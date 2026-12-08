/**
 * Done-means 11 (no --scan: output unchanged versus the commit before the scan work) and
 * 12 (python -m aigis_cli points to the Node CLI). Run: node test/scan-regression.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, ROOT, runCli, spawnSync } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const OLD_COMMIT = '4f45541';

// Extract the old tree into /tmp and link node_modules, once.
let oldDir = null;
function oldTree() {
  if (oldDir) return oldDir;
  const tmp = H.tmpDir('scan-old-');
  const arch = spawnSync('git', ['archive', OLD_COMMIT], { cwd: ROOT, maxBuffer: 512 * 1024 * 1024 });
  assert.strictEqual(arch.status, 0, `could not run git archive ${OLD_COMMIT}: ${arch.stderr}`);
  const tar = spawnSync('tar', ['-x', '-C', tmp], { input: arch.stdout, maxBuffer: 512 * 1024 * 1024 });
  assert.strictEqual(tar.status, 0, `tar failed: ${tar.stderr}`);
  H.fs.symlinkSync(H.path.join(ROOT, 'node_modules'), H.path.join(tmp, 'node_modules'));
  oldDir = tmp;
  return tmp;
}
process.on('exit', () => { if (oldDir) H.rmrf(oldDir); });

const CASES = [
  ['--traits uses-llm,is-agentic --json', ['classify', '--traits', 'uses-llm,is-agentic', '--json']],
  ['--traits with jurisdiction --json', ['classify', '--traits', 'uses-llm,handles-financial,jurisdiction-eu', '--json']],
  ['description --json', ['classify', 'a RAG chatbot over our documents', '--json']],
  ['description that resolves nothing --json', ['classify', 'zzz qqq xyzzy', '--json']],
  ['--traits non-TTY (auto JSON)', ['classify', '--traits', 'uses-llm,is-agentic']],
];

for (const [name, args] of CASES) {
  test(`done-means 11: no --scan, ${name}: byte-identical to commit ${OLD_COMMIT}`, () => {
    const old = oldTree();
    const a = runCli(args);
    const b = runCli(args, { bin: H.path.join(old, 'bin', 'aigis.js'), cwd: old });
    assert.strictEqual(a.status, b.status, `done-means 11: exit code changed (${b.status} -> ${a.status})`);
    assert.strictEqual(a.stdout, b.stdout, `done-means 11: stdout changed for ${args.join(' ')}`);
    assert.strictEqual(a.stderr, b.stderr, `done-means 11: stderr changed for ${args.join(' ')}`);
  });
}

for (const [name, args] of [
  ['text, --traits', ['classify', '--traits', 'uses-llm,is-agentic']],
  ['text, description', ['classify', 'a RAG chatbot over our documents']],
]) {
  test(`done-means 11: no --scan, ${name}: byte-identical to commit ${OLD_COMMIT}`, () => {
    if (!H.hasScript()) { console.log('      SKIPPED: no pseudo-terminal helper (python3) available'); return; }
    const old = oldTree();
    const a = H.runText(args);
    const b = H.runText(args, { bin: H.path.join(old, 'bin', 'aigis.js'), cwd: old });
    assert.ok(b.stdout.includes('Recommended areas'), `done-means 11: baseline text run produced no text output\n${b.stdout}${b.stderr}`);
    assert.strictEqual(a.status, b.status, 'done-means 11: exit code changed');
    assert.strictEqual(a.stdout, b.stdout, `done-means 11: text output changed for ${args.join(' ')}`);
    assert.ok(!a.stdout.includes('Why each trait was chosen'), 'done-means 11: the scan section must not appear without --scan');
  });
}

test('done-means 11: no "scan" key in JSON without --scan', () => {
  const j = JSON.parse(runCli(['classify', '--traits', 'uses-llm', '--json']).stdout);
  assert.ok(!('scan' in j), 'done-means 11: "scan" key must be absent without --scan');
});

test('done-means 11: npm test passes is checked by the runner; the existing classify regression test passes unchanged', () => {
  const r = spawnSync(process.execPath, [H.path.join(ROOT, 'test', 'atlas-regression.test.js')], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `done-means 11: test/atlas-regression.test.js failed\n${(r.stdout || '').slice(-800)}${(r.stderr || '').slice(-800)}`);
  const d = spawnSync('git', ['diff', '--stat', OLD_COMMIT, 'HEAD', '--', 'test/atlas-regression.test.js', 'test/atlas-failsoft.test.js', 'test/jurisdiction.test.js', 'test/report.test.js'], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual((d.stdout || '').trim(), '', `done-means 11: existing tests were edited since ${OLD_COMMIT}:\n${d.stdout}`);
});

test('done-means 12: python -m aigis_cli classify --scan <dir> points to the Node CLI and exits non-zero', () => {
  const probe = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) { console.log('      SKIPPED: python3 is not installed, done-means 12 not checked'); return; }
  const r = spawnSync('python3', ['-m', 'aigis_cli', 'classify', '--scan', fx('py-email-agent')], { cwd: H.path.join(ROOT, 'cli-python'), encoding: 'utf8' });
  assert.notStrictEqual(r.status, 0, `done-means 12: must exit non-zero, got ${r.status}\n${r.stdout}${r.stderr}`);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.ok(/node/i.test(out), `done-means 12: the message must mention the Node CLI, got:\n${out}`);
  assert.ok(/aigis/i.test(out) && /classify/.test(out) && /--scan/.test(out), `done-means 12: the message should name the command to run, got:\n${out}`);
  assert.ok(!/Traceback/.test(out), `done-means 12: no Python traceback expected\n${out}`);
});

test('done-means 12: test/atlas-python-parity.test.js exits 0, prints RAN and never SKIP (Python checks really ran)', () => {
  const probe = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) { console.log('      SKIPPED: python3 is not installed, parity check not run'); return; }
  const r = spawnSync(process.execPath, [H.path.join(ROOT, 'test', 'atlas-python-parity.test.js')], { cwd: ROOT, encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.strictEqual(r.status, 0, `done-means 12: parity test exit ${r.status}\n${out.slice(-800)}`);
  assert.ok(/RAN/.test(out), `done-means 12: output must contain RAN\n${out}`);
  assert.ok(!/SKIP/.test(out), `done-means 12: output must not contain SKIP\n${out}`);
});

H.runTests('scan-regression', tests);
