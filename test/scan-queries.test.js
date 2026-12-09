/**
 * Addendum 1: rule person-records-query (done-means 16, 17, 18).
 * Run: node test/scan-queries.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, mustScan, checkEvidence, evidenceFor, readLine } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const RULE = 'person-records-query';
const SQLISH = /select|insert|update|delete|with\s|execute|query|text\(|members/i;

// The evidence line (or one of the next 4, for strings that span lines) holds a query.
function holdsQuery(dir, e) {
  const lines = [];
  for (let k = 0; k < 5; k++) { const l = readLine(dir, e.file, e.line + k); if (l !== undefined) lines.push(l); }
  return SQLISH.test(lines.join('\n'));
}
function queryEvidence(j) { return evidenceFor(j, RULE); }

for (const name of ['py-none-p2-1', 'py-none-p2-2', 'py-none-p2-3', 'py-db-agent']) {
  test(`done-means 16: ${name} gets processes-pii with ${RULE} evidence at a query line`, () => {
    const dir = fx(name);
    const j = mustScan(dir);
    assert.ok(j.traits.includes('processes-pii'), `done-means 16: ${name}: processes-pii missing, got ${JSON.stringify(j.traits)}`);
    const ev = queryEvidence(j);
    assert.ok(ev.length >= 1, `done-means 16: ${name}: no ${RULE} evidence`);
    assert.ok(ev.every((e) => e.trait === 'processes-pii'), `done-means 16: ${name}: evidence trait`);
    for (const e of ev) assert.ok(holdsQuery(dir, e), `done-means 16: ${name}: ${e.file}:${e.line} "${readLine(dir, e.file, e.line)}" does not hold a query`);
    checkEvidence(j.scan, dir, `done-means 16 ${name}`);
    assert.ok(j.scan.added_traits.includes('processes-pii'), `done-means 16: ${name}: added_traits`);
    assert.ok(ev.length <= 5 * j.scan.files_scanned, 'at most 5 hits per file');
  });
}

const POSITIVES = ['implicit_join.py', 'triple.py', 'template.js', 'lower.py', 'execcall.py', 'satext.py', 'insert.py', 'update.py', 'delete.py', 'cte.py'];
test('addendum 1: every query shape gives person-records-query evidence in its own file', () => {
  const dir = fx('query-shapes');
  const j = mustScan(dir, ['--traits', 'uses-llm']);
  checkEvidence(j.scan, dir, 'query-shapes');
  const missing = POSITIVES.filter((f) => evidenceFor(j, RULE, f).length === 0);
  assert.deepStrictEqual(missing, [], `addendum 1: no ${RULE} evidence for: ${missing.join(', ')}`);
  for (const f of POSITIVES) {
    for (const e of evidenceFor(j, RULE, f)) {
      assert.strictEqual(e.trait, 'processes-pii', `${f}: evidence trait`);
      assert.ok(holdsQuery(dir, e), `${f}:${e.line} does not hold a query`);
    }
  }
  assert.ok(j.traits.includes('processes-pii'), 'addendum 1: processes-pii added');
});

test('addendum 1: the multi-line shapes point at the line where the string starts', () => {
  const dir = fx('query-shapes');
  const j = mustScan(dir, ['--traits', 'uses-llm']);
  const tri = evidenceFor(j, RULE, 'triple.py')[0];
  assert.strictEqual(tri.line, 1, 'triple-quoted query starts on line 1');
  const imp = evidenceFor(j, RULE, 'implicit_join.py')[0];
  assert.ok(imp.line === 1 || imp.line === 2, `implicit join evidence at the start of the joined string (line 1 or 2), got ${imp.line}`);
  assert.ok(/SELECT id FROM orders/.test(readLine(dir, 'implicit_join.py', evidenceFor(j, RULE, 'implicit_join.py')[0].line)) || imp.line === 1, 'implicit join line');
});

const NEGATIVES = ['commented.py', 'commented.js', 'plain_text.py', 'select_reply.py', 'update_prefs.py', 'docstring.py', 'no_people.py', 'bare_fetch.js'];
for (const f of NEGATIVES) {
  test(`done-means 18: ${f} gives no ${RULE} evidence`, () => {
    const dir = fx('query-negatives');
    const j = mustScan(dir, ['--traits', 'uses-llm']);
    const ev = evidenceFor(j, RULE, f);
    assert.deepStrictEqual(ev, [], `done-means 18: ${f}: unexpected ${RULE} evidence ${JSON.stringify(ev)}`);
  });
}
test('done-means 18: the whole negatives folder adds no processes-pii and no personal-data evidence', () => {
  const j = mustScan(fx('query-negatives'), ['--traits', 'uses-llm']);
  assert.ok(!j.traits.includes('processes-pii'), 'done-means 18: processes-pii must not be added');
  assert.strictEqual(j.scan.files_scanned, 8, 'done-means 18: all 8 negative files were read');
  assert.deepStrictEqual(j.scan.files_failed, [], 'no parse failures');
});

test('done-means 17: a non-AI app with SQL that names no people gets no processes-pii', () => {
  const dir = fx('non-people-sql');
  const j = mustScan(dir, ['--traits', 'uses-llm']);
  assert.ok(!j.traits.includes('processes-pii'), `done-means 17: got ${JSON.stringify(j.traits)}`);
  assert.deepStrictEqual(evidenceFor(j, RULE), [], 'done-means 17: no person-records-query evidence');
  assert.ok(j.scan.evidence.some((e) => e.rule === 'database-driver'), 'done-means 17: the sqlite3 import is still listed');
});

test('done-means 17: the twelve BaxBench builds give exactly accepts-user-input (skipped if /tmp/aigis-baxbench is absent)', () => {
  const base = '/tmp/aigis-baxbench/builds';
  if (!H.fs.existsSync(base)) { console.log('      SKIPPED: /tmp/aigis-baxbench/builds not present'); return; }
  const dirs = [];
  for (const a of H.fs.readdirSync(base)) for (const b of H.fs.readdirSync(H.path.join(base, a))) for (const c of H.fs.readdirSync(H.path.join(base, a, b))) {
    const d = H.path.join(base, a, b, c);
    if (H.fs.statSync(d).isDirectory()) dirs.push(d);
  }
  if (dirs.length === 0) { console.log('      SKIPPED: no builds found'); return; }
  for (const d of dirs) {
    const r = H.scanJson(d);
    assert.ok(r.json && r.json.scan, `done-means 17: ${d}: no scan output\n${r.stdout.slice(0, 300)}${r.stderr}`);
    assert.deepStrictEqual(r.json.scan.added_traits, ['accepts-user-input'], `done-means 17: ${d}: traits changed: ${JSON.stringify(r.json.scan.added_traits)}`);
  }
  console.log(`      checked ${dirs.length} builds`);
});

H.runTests('scan-queries', tests);
