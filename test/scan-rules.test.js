/**
 * Trait scan: language samples (done-means 6), comments-only (7), and every remaining rule once
 * (CONTRACT section 5). Run: node test/scan-rules.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, mustScan, checkEvidence, evidenceFor, readLine } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const FOUR = ['uses-llm', 'is-agentic', 'accepts-user-input', 'processes-pii'];

function sample(dirName, file, label, extra) {
  const dir = fx(dirName);
  const j = mustScan(dir);
  for (const t of FOUR) assert.ok(j.traits.includes(t), `${label}: ${t} missing, got ${JSON.stringify(j.traits)}`);
  checkEvidence(j.scan, dir, label);
  const need = {
    'llm-sdk-import': /anthropic|openai/, 'tools-given-to-model': /tools|type:\s*'function'/,
    'web-route': /\.post\(/, 'personal-data-field': /email|phone/i,
  };
  for (const [rule, re] of Object.entries(need)) {
    const ev = evidenceFor(j, rule, file);
    assert.ok(ev.length >= 1, `${label}: no ${rule} evidence in ${file}`);
    assert.ok(ev.some((e) => re.test(readLine(dir, file, e.line))), `${label}: ${rule} evidence does not point at the expected source line`);
  }
  assert.ok(evidenceFor(j, 'tools-given-to-model', file).every((e) => e.trait === 'is-agentic'), `${label}: tools evidence trait`);
  assert.deepStrictEqual([...j.scan.added_traits].sort(), [...FOUR].sort(), `${label}: all four traits are added by a scan-only run`);
  assert.strictEqual(j.scan.parser, 'tree-sitter', `${label}: parser`);
}

test('done-means 6: JS sample (Express + @anthropic-ai/sdk + tools: + email) gives the four traits', () => sample('js-agent', 'server.js', 'done-means 6 (js)'));
test('done-means 6: TS sample (router + openai + tools + phoneNumber) gives the four traits', () => sample('ts-agent', 'api.ts', 'done-means 6 (ts)'));

test('done-means 7: comments-only gives an empty evidence list (python and js)', () => {
  const dir = fx('comments-only');
  const j = mustScan(dir, ['--traits', 'uses-llm']); // --traits so classify has something to resolve
  assert.deepStrictEqual(j.scan.evidence, [], `done-means 7: expected no evidence, got ${JSON.stringify(j.scan.evidence)}`);
  assert.deepStrictEqual(j.scan.added_traits, [], 'done-means 7: nothing may be added');
  assert.strictEqual(j.scan.files_scanned, 2, 'done-means 7: both files must be read (otherwise "no evidence" proves nothing)');
  assert.deepStrictEqual(j.scan.files_failed, [], 'done-means 7: neither file may fail to parse');
  assert.deepStrictEqual(j.traits, ['uses-llm'], 'done-means 7: final list is exactly the claimed trait');
});

test('done-means 7: scan alone on comments-only adds nothing (may exit non-zero with "no traits")', () => {
  const r = H.scanJson(fx('comments-only'));
  assert.ok(r.json && r.json.scan, `done-means 7: scan key missing\n${r.stdout}\n${r.stderr}`);
  assert.deepStrictEqual(r.json.scan.evidence, [], 'done-means 7: evidence must be empty');
  assert.deepStrictEqual(r.json.scan.added_traits, [], 'done-means 7: added_traits must be empty');
});

test('section 5: every remaining rule fires once on mixed-rules, with the right trait', () => {
  const dir = fx('mixed-rules');
  const j = mustScan(dir);
  checkEvidence(j.scan, dir, 'rules');
  const expect = [
    ['vector-store-import', 'uses-rag', 'vectors.py'], ['vector-store-import', 'uses-rag', 'vectors.js'],
    ['financial-field', 'handles-financial', 'money.py'], ['financial-field', 'handles-financial', 'money.ts'],
    ['health-field', 'handles-health', 'clinic.py'], ['health-field', 'handles-health', 'clinic.js'],
    ['database-driver', null, 'database.py'], ['database-driver', null, 'database.js'],
    ['outgoing-call', null, 'outgoing.py'], ['outgoing-call', null, 'outgoing.ts'],
    ['tools-given-to-model', 'is-agentic', 'decorated.py'],   // @tool decorator
    ['tools-given-to-model', 'is-agentic', 'schema_dict.py'], // dict with name + input_schema
    ['tools-given-to-model', 'is-agentic', 'schema_obj.js'],  // object with name + input_schema
  ];
  for (const [rule, trait, file] of expect) {
    const ev = evidenceFor(j, rule, file);
    assert.ok(ev.length >= 1, `rules: ${rule} did not fire in ${file}`);
    assert.ok(ev.every((e) => e.trait === trait), `rules: ${rule} in ${file} must have trait ${trait}, got ${JSON.stringify(ev.map((e) => e.trait))}`);
  }
  assert.ok(/@tool/.test(readLine(dir, 'decorated.py', evidenceFor(j, 'tools-given-to-model', 'decorated.py')[0].line)), 'rules: decorator evidence must be on the @tool line');
  assert.ok(/card_number/.test(readLine(dir, 'money.py', evidenceFor(j, 'financial-field', 'money.py')[0].line)), 'rules: card_number line');
  assert.ok(/accountNumber/.test(readLine(dir, 'money.ts', evidenceFor(j, 'financial-field', 'money.ts')[0].line)), 'rules: accountNumber (camelCase) line');
  for (const t of ['uses-rag', 'handles-financial', 'handles-health', 'is-agentic']) assert.ok(j.traits.includes(t), `rules: ${t} missing from final list`);
});

test('section 5: informational rules (database-driver, outgoing-call) add no trait', () => {
  const dir = fx('mixed-rules');
  for (const only of [['database.py', 'database.js'], ['outgoing.py', 'outgoing.ts']]) {
    const tmp = H.tmpDir('scan-info-');
    try {
      for (const f of only) H.fs.copyFileSync(H.path.join(dir, f), H.path.join(tmp, f));
      const r = H.scanJson(tmp, ['--traits', 'uses-llm']);
      assert.strictEqual(r.status, 0, `info rule run failed: ${r.stdout} ${r.stderr}`);
      assert.ok(r.json.scan.evidence.length >= 2, `informational evidence must still be listed (${only})`);
      assert.deepStrictEqual(r.json.scan.added_traits, [], `informational evidence must add no trait (${only})`);
      assert.deepStrictEqual(r.json.traits, ['uses-llm'], `final list must be unchanged (${only})`);
    } finally { H.rmrf(tmp); }
  }
});

test('section 3: file types that are not scanned are counted by extension', () => {
  const j = mustScan(fx('mixed-rules'));
  assert.strictEqual(j.scan.files_scanned, 13, 'not-scanned: files_scanned should be the 13 .py/.js/.ts files');
  assert.strictEqual(j.scan.files_not_scanned, 1, 'not-scanned: files_not_scanned');
  assert.deepStrictEqual(j.scan.not_scanned_by_extension, { '.rb': 1 }, 'not-scanned: not_scanned_by_extension');
  const k = mustScan(fx('py-db-agent'));
  assert.deepStrictEqual(k.scan.not_scanned_by_extension, { '.md': 1, '.txt': 1 }, 'not-scanned: .md and .txt counted');
});

test('section 3: skipped folders (node_modules, .venv, __pycache__, hidden) are not read', () => {
  const tmp = H.tmpDir('scan-skip-');
  try {
    H.fs.writeFileSync(H.path.join(tmp, 'ok.py'), 'import os\n');
    for (const d of ['node_modules', '.venv', '__pycache__', '.hidden', 'dist', 'build', '.git']) {
      H.fs.mkdirSync(H.path.join(tmp, d), { recursive: true });
      H.fs.writeFileSync(H.path.join(tmp, d, 'x.py'), 'import openai\n');
    }
    const r = H.scanJson(tmp, ['--traits', 'accepts-user-input']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.deepStrictEqual(r.json.scan.evidence, [], 'skip: nothing inside skipped folders may produce evidence');
    assert.strictEqual(r.json.scan.files_scanned, 1, 'skip: only ok.py is scanned');
  } finally { H.rmrf(tmp); }
});

H.runTests('scan-rules', tests);
