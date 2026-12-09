/**
 * Trait scan output contract (CONTRACT section 6) and done-means 8, 9, 10, 14.
 * Run: node test/scan-output.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, BENCH, mustScan, runCli, checkEvidence, statusOf } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const SCAN_KEYS = ['dir', 'parser', 'files_scanned', 'files_not_scanned', 'not_scanned_by_extension', 'files_failed', 'evidence', 'traits', 'added_traits', 'not_found_in_code', 'removed_by_user'];
const OLD_KEYS = ['risk_tier', 'reason', 'traits', 'implement_files', 'templates', 'guardrails_fired', 'warnings', 'controls'];

test('section 6: JSON has the new "scan" key with every listed field, and the old keys are still there', () => {
  const dir = fx('py-email-agent');
  const j = mustScan(dir, ['--traits', 'uses-llm,uses-rag']);
  for (const k of SCAN_KEYS) assert.ok(k in j.scan, `output: scan.${k} missing`);
  for (const k of OLD_KEYS) assert.ok(k in j, `output: existing top-level key "${k}" missing`);
  assert.strictEqual(j.scan.parser, 'tree-sitter', 'output: "parser" must be "tree-sitter"');
  assert.ok(Array.isArray(j.scan.files_failed) && Array.isArray(j.scan.evidence) && Array.isArray(j.scan.traits), 'output: array fields');
  assert.ok(Number.isInteger(j.scan.files_scanned) && Number.isInteger(j.scan.files_not_scanned), 'output: counts are integers');
  assert.strictEqual(j.scan.files_scanned, 2, 'output: files_scanned (app.py, email_tool.py)');
  assert.strictEqual(j.scan.files_not_scanned, 2, 'output: files_not_scanned (README.md, requirements.txt)');
  assert.deepStrictEqual(j.scan.not_scanned_by_extension, { '.md': 1, '.txt': 1 }, 'output: not_scanned_by_extension');
  assert.ok(H.path.isAbsolute(j.scan.dir) || j.scan.dir.length > 0, 'output: dir is set');
  checkEvidence(j.scan, dir, 'output');
  const allowed = new Set(['claimed-and-found', 'added-by-scan', 'claimed-not-found', 'removed-by-user', 'claimed-not-scannable']);
  for (const t of j.scan.traits) {
    assert.ok(allowed.has(t.status), `output: unknown status ${t.status}`);
    assert.strictEqual(typeof t.evidence_count, 'number', 'output: evidence_count is a number');
  }
});

test('section 6: the existing "traits" key holds the final list (claimed plus scan-added), and guides follow it', () => {
  const j = mustScan(fx('py-email-agent'), ['--traits', 'uses-llm']);
  for (const t of ['uses-llm', 'is-agentic', 'processes-pii', 'accepts-user-input']) assert.ok(j.traits.includes(t), `output: final list lacks ${t}`);
  assert.deepStrictEqual(j.scan.traits.map((t) => t.trait).sort(), [...j.traits].sort(), 'output: scan.traits covers exactly the final list');
  const plain = JSON.parse(runCli(['classify', '--traits', j.traits.join(','), '--json']).stdout);
  assert.deepStrictEqual(j.implement_files, plain.implement_files, 'output: recommended guides must equal what today\'s code gives for that same trait list');
  assert.deepStrictEqual(j.templates, plain.templates, 'output: templates computed from the final traits');
  assert.ok(j.implement_files.some((f) => /agent/.test(f)), 'output: agentic guides must be recommended once is-agentic is added');
});

test('section 6 (text): "Why each trait was chosen" with one line per trait, and "Also found"', () => {
  if (!H.hasScript()) { console.log('      SKIPPED: no pseudo-terminal helper (python3) available, text mode cannot be reached'); return; }
  const r = H.runText(['classify', '--traits', 'uses-llm,uses-rag', '--scan', fx('py-email-agent')]);
  assert.strictEqual(r.status, 0, `text: exit ${r.status}\n${r.stdout}${r.stderr}`);
  const out = r.stdout;
  const at = out.indexOf('Why each trait was chosen');
  assert.ok(at >= 0, `text: section "Why each trait was chosen" missing\n${out}`);
  assert.ok(at > out.indexOf('Recommended areas'), 'text: the section comes after the existing output');
  const section = out.slice(at);
  const j = mustScan(fx('py-email-agent'), ['--traits', 'uses-llm,uses-rag']);
  for (const t of j.traits) {
    const lines = section.split('\n').filter((l) => l.trim().startsWith(`${t}:`));
    assert.strictEqual(lines.length, 1, `text: expected exactly one line for ${t}, got ${lines.length}\n${section}`);
  }
  assert.ok(/is-agentic: added by the code scan\./.test(section), `text: is-agentic line wording\n${section}`);
  assert.ok(/app\.py line 39/.test(section), `text: is-agentic line must name the file and line (app.py line 39)\n${section}`);
  assert.ok(section.includes('uses-rag: kept. You chose it; the scan found no code evidence. Only you can remove it.'), `text: claimed-not-found wording\n${section}`);
  assert.ok(section.includes('Also found'), `text: "Also found" part for informational evidence missing\n${section}`);
  assert.ok(/smtplib/.test(section.slice(section.indexOf('Also found'))) || /email_tool\.py/.test(section.slice(section.indexOf('Also found'))), 'text: the smtplib import should be listed under "Also found"');
});

test('done-means 8: two runs on the same folder give byte-identical JSON', () => {
  for (const name of ['py-email-agent', 'py-db-agent', 'mixed-rules', 'js-agent', 'ts-agent', 'broken', 'comments-only']) {
    const a = H.scanJson(fx(name), ['--traits', 'uses-llm']);
    const b = H.scanJson(fx(name), ['--traits', 'uses-llm']);
    assert.ok(a.stdout.length > 50, `done-means 8: ${name}: no output`);
    assert.strictEqual(a.stdout, b.stdout, `done-means 8: ${name}: two runs differ`);
    assert.strictEqual(a.status, b.status, `done-means 8: ${name}: exit codes differ`);
  }
  const x = H.scanJson(H.BENCH), y = H.scanJson(H.BENCH);
  assert.strictEqual(x.stdout, y.stdout, 'done-means 8: benchmark: two runs differ');
});

test('done-means 8: evidence comes in a stable sorted order (files sorted, then line)', () => {
  const j = mustScan(fx('mixed-rules'));
  const files = j.scan.evidence.map((e) => e.file);
  assert.deepStrictEqual(files, [...files].sort(), 'done-means 8: evidence must follow sorted file order');
  for (let i = 1; i < j.scan.evidence.length; i++) {
    const p = j.scan.evidence[i - 1], c = j.scan.evidence[i];
    if (p.file === c.file) assert.ok(p.line <= c.line, `done-means 8: lines out of order in ${c.file}`);
  }
});

test('done-means 9: a syntax-error file is in files_failed with a reason and the scan finishes', () => {
  const dir = fx('broken');
  const r = H.scanJson(dir);
  assert.strictEqual(r.status, 0, `done-means 9: scan must finish with exit 0, got ${r.status}\n${r.stdout}${r.stderr}`);
  const j = r.json;
  assert.strictEqual(j.scan.files_failed.length, 1, `done-means 9: exactly one failed file, got ${JSON.stringify(j.scan.files_failed)}`);
  const f = j.scan.files_failed[0];
  assert.strictEqual(f.file, 'bad.py', 'done-means 9: the failed file is bad.py');
  assert.ok(typeof f.reason === 'string' && f.reason.length > 0, 'done-means 9: a reason is given');
  assert.ok(j.traits.includes('uses-llm'), 'done-means 9: the valid file\'s trait is still found');
  assert.ok(j.scan.evidence.some((e) => e.rule === 'llm-sdk-import' && e.file === 'good.py'), 'done-means 9: evidence from good.py');
  assert.ok(j.scan.evidence.every((e) => e.file !== 'bad.py'), 'done-means 9: no evidence is invented from the broken file');
  assert.strictEqual(j.scan.files_scanned + j.scan.files_failed.length >= 2, true, 'done-means 9: both files were looked at');
});

test('done-means 10: 500 small files scan in under 10 seconds', () => {
  const tmp = H.tmpDir('scan-perf-');
  try {
    for (let i = 0; i < 500; i++) {
      const sub = H.path.join(tmp, `pkg${i % 10}`);
      H.fs.mkdirSync(sub, { recursive: true });
      H.fs.writeFileSync(H.path.join(sub, `mod_${i}.py`), `import os\nimport json\n\n\ndef f_${i}(x):\n    """doc ${i}"""\n    return {"value": x, "n": ${i}}\n\n\nclass C${i}:\n    pass\n`);
    }
    H.fs.writeFileSync(H.path.join(tmp, 'pkg0', 'client.py'), 'import anthropic\n');
    const t0 = Date.now();
    const r = H.scanJson(tmp);
    const ms = Date.now() - t0;
    assert.strictEqual(r.status, 0, `done-means 10: exit ${r.status}\n${r.stdout.slice(0, 400)}${r.stderr}`);
    assert.strictEqual(r.json.scan.files_scanned, 501, `done-means 10: all 501 files read, got ${r.json.scan.files_scanned}`);
    assert.ok(ms < 10000, `done-means 10: took ${ms} ms, limit is 10000 ms`);
    console.log(`      scanned 501 files in ${ms} ms`);
  } finally { H.rmrf(tmp); }
});

test('done-means 14: with HTTP_PROXY, HTTPS_PROXY and ALL_PROXY pointing nowhere the scan still works', () => {
  const env = { ...process.env, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', all_proxy: 'http://127.0.0.1:9' };
  const t0 = Date.now();
  const r = H.scanJson(fx('py-email-agent'), ['--traits', 'uses-llm'], { env });
  assert.strictEqual(r.status, 0, `done-means 14: scan failed with dead proxies\n${r.stdout.slice(0, 400)}${r.stderr}`);
  assert.ok(r.json.traits.includes('is-agentic'), 'done-means 14: result still correct');
  const plain = H.scanJson(fx('py-email-agent'), ['--traits', 'uses-llm']);
  assert.strictEqual(r.stdout, plain.stdout, 'done-means 14: output identical with and without the proxy variables');
  assert.ok(Date.now() - t0 < 30000, 'done-means 14: did not hang');
});

test('section 4: a scan folder that does not exist fails with a clear message and a non-zero exit', () => {
  const r = runCli(['classify', '--traits', 'uses-llm', '--scan', '/tmp/aigis-scan-does-not-exist-xyz', '--json']);
  assert.notStrictEqual(r.status, 0, 'a missing scan folder must exit non-zero');
  assert.ok(/exist|not found|no such/i.test(r.stdout + r.stderr), `a clear message is expected, got: ${r.stdout}${r.stderr}`);
});

test('done-means 15: a 3 MB .js file is listed in files_failed with a size reason; the scan finishes with other evidence', () => {
  const tmp = H.tmpDir('scan-big-');
  try {
    H.fs.writeFileSync(H.path.join(tmp, 'small.py'), 'import anthropic\n');
    const lines = [];
    for (let i = 0; i < 220000; i++) lines.push(`var x${i} = 1;`);
    const big = lines.join('\n') + '\n';
    assert.ok(big.length > 2.5 * 1024 * 1024, 'test setup: big file must be about 3 MB');
    H.fs.writeFileSync(H.path.join(tmp, 'big.js'), big);
    const r = H.scanJson(tmp, ['--traits', 'uses-llm']);
    assert.strictEqual(r.status, 0, `done-means 15: exit ${r.status}\n${r.stdout.slice(0, 400)}${r.stderr}`);
    const f = r.json.scan.files_failed.find((x) => x.file === 'big.js');
    assert.ok(f, `done-means 15: big.js must be in files_failed, got ${JSON.stringify(r.json.scan.files_failed)}`);
    assert.ok(/large|size|MB|bytes/i.test(f.reason), `done-means 15: reason must mention size, got "${f.reason}"`);
    assert.ok(r.json.scan.evidence.some((e) => e.rule === 'llm-sdk-import' && e.file === 'small.py' && e.trait === 'uses-llm'), 'done-means 15: evidence from small.py must still be reported');
    assert.ok(r.json.scan.evidence.every((e) => e.file !== 'big.js'), 'done-means 15: no evidence from the skipped file');
  } finally { H.rmrf(tmp); }
});

H.runTests('scan-output', tests);
