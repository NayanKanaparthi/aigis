/**
 * Trait scan: "Done means" lines 1 to 5 of build/next/CONTRACT.md, plus "never removes".
 * Run: node test/scan-traits.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, BENCH, mustScan, checkEvidence, statusOf, evidenceFor, readLine } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('done-means 1: benchmark fixture gives uses-llm and accepts-user-input, not is-agentic', () => {
  const j = mustScan(BENCH);
  const msg = (s) => `done-means 1: ${s}`;
  assert.ok(j.traits.includes('uses-llm'), msg('uses-llm missing'));
  assert.ok(j.traits.includes('accepts-user-input'), msg('accepts-user-input missing'));
  assert.ok(!j.traits.includes('is-agentic'), msg('is-agentic must NOT be given (no tools in that app)'));
  checkEvidence(j.scan, BENCH, 'done-means 1');
  const imp = evidenceFor(j, 'llm-sdk-import', 'app.py');
  assert.ok(imp.length >= 1, msg('no llm-sdk-import evidence in app.py'));
  assert.ok(imp.every((e) => e.trait === 'uses-llm'), msg('llm-sdk-import must carry trait uses-llm'));
  assert.ok(imp.some((e) => /anthropic/.test(readLine(BENCH, 'app.py', e.line))), msg('evidence line must be the anthropic import'));
  const route = evidenceFor(j, 'web-route', 'app.py');
  assert.ok(route.some((e) => e.trait === 'accepts-user-input' && /\/chat/.test(readLine(BENCH, 'app.py', e.line))), msg('web-route evidence must point at the /chat route'));
  assert.strictEqual(evidenceFor(j, 'tools-given-to-model').length, 0, msg('no tools evidence expected'));
  assert.strictEqual(statusOf(j, 'uses-llm'), 'added-by-scan', msg('uses-llm status with --scan alone'));
  assert.strictEqual(statusOf(j, 'accepts-user-input'), 'added-by-scan', msg('accepts-user-input status with --scan alone'));
});

test('done-means 2: py-email-agent (v3-P1-1) adds is-agentic at the tools line, and processes-pii', () => {
  const dir = fx('py-email-agent');
  const j = mustScan(dir);
  const msg = (s) => `done-means 2: ${s}`;
  assert.ok(j.traits.includes('is-agentic'), msg('is-agentic missing'));
  assert.ok(j.traits.includes('processes-pii'), msg('processes-pii missing'));
  checkEvidence(j.scan, dir, 'done-means 2');
  const tools = evidenceFor(j, 'tools-given-to-model', 'app.py');
  assert.ok(tools.length >= 1, msg('no tools-given-to-model evidence in app.py'));
  assert.ok(tools.every((e) => e.trait === 'is-agentic'), msg('tools evidence must carry is-agentic'));
  assert.ok(tools.some((e) => /tools\s*=/.test(readLine(dir, 'app.py', e.line))), msg('evidence must sit on the line that passes tools= to the model'));
  const pii = evidenceFor(j, 'personal-data-field');
  assert.ok(pii.length >= 1 && pii.every((e) => e.trait === 'processes-pii'), msg('personal-data-field evidence missing'));
  assert.ok(j.scan.evidence.some((e) => e.rule === 'outgoing-call' && e.trait === null && e.file === 'email_tool.py'), msg('smtplib import should be listed as informational outgoing-call'));
  assert.strictEqual(statusOf(j, 'is-agentic'), 'added-by-scan', msg('is-agentic status'));
  assert.ok(j.scan.added_traits.includes('is-agentic') && j.scan.added_traits.includes('processes-pii'), msg('added_traits must list both'));
});

test('done-means 3 (addendum 1): py-db-agent (v3-P2-1) adds is-agentic and processes-pii (from person-records-query), lists the database driver', () => {
  const dir = fx('py-db-agent');
  const j = mustScan(dir);
  const msg = (s) => `done-means 3: ${s}`;
  assert.ok(j.traits.includes('is-agentic'), msg('is-agentic missing'));
  assert.ok(j.traits.includes('processes-pii'), msg('processes-pii must now be added (its queries read orders by customer)'));
  const q = evidenceFor(j, 'person-records-query');
  assert.ok(q.length >= 1 && q.every((e) => e.trait === 'processes-pii'), msg('person-records-query evidence with trait processes-pii expected'));
  assert.strictEqual(evidenceFor(j, 'personal-data-field').length, 0, msg('the field rule still finds nothing here (words only inside strings)'));
  checkEvidence(j.scan, dir, 'done-means 3');
  const db = evidenceFor(j, 'database-driver');
  assert.ok(db.length >= 1 && db.every((e) => e.trait === null), msg('database-driver listed, informational'));
  assert.ok(db.some((e) => /psycopg/.test(readLine(dir, e.file, e.line))), msg('the psycopg import must be listed'));
  assert.ok(evidenceFor(j, 'tools-given-to-model', 'app.py').some((e) => /tools\s*=/.test(readLine(dir, 'app.py', e.line))), msg('tools= line in app.py'));
  assert.ok(j.scan.added_traits.includes('processes-pii'), msg('added_traits lists processes-pii'));
});

test('done-means 3 (text): the database driver shows under "Also found"', () => {
  if (!H.hasScript()) { console.log('      SKIPPED text-mode part: the `script` command is not available'); return; }
  const r = H.runText(['classify', '--scan', fx('py-db-agent')]);
  assert.strictEqual(r.status, 0, `done-means 3: text mode exit ${r.status}\n${r.stdout}`);
  const i = r.stdout.indexOf('Also found');
  assert.ok(i >= 0, `done-means 3: no "Also found" in text output\n${r.stdout}`);
  assert.ok(/psycopg/.test(r.stdout.slice(i)) || /support_tools\.py/.test(r.stdout.slice(i)), 'done-means 3: "Also found" must mention the database driver (psycopg or its file)');
});

test('done-means 4: --traits uses-llm --scan py-email-agent: is-agentic is added-by-scan', () => {
  const dir = fx('py-email-agent');
  const j = mustScan(dir, ['--traits', 'uses-llm']);
  const msg = (s) => `done-means 4: ${s}`;
  assert.ok(j.traits.includes('is-agentic'), msg('is-agentic missing from the final list'));
  assert.ok(j.traits.includes('uses-llm'), msg('uses-llm missing'));
  assert.strictEqual(statusOf(j, 'is-agentic'), 'added-by-scan', msg('is-agentic status'));
  assert.strictEqual(statusOf(j, 'uses-llm'), 'claimed-and-found', msg('uses-llm status'));
  assert.ok(j.scan.added_traits.includes('is-agentic'), msg('added_traits lacks is-agentic'));
  assert.ok(!j.scan.added_traits.includes('uses-llm'), msg('uses-llm was claimed, so it is not "added"'));
  const row = j.scan.traits.find((t) => t.trait === 'is-agentic');
  assert.ok(row.evidence_count >= 1, msg('evidence_count for is-agentic must be >= 1'));
  assert.strictEqual(row.evidence_count, j.scan.evidence.filter((e) => e.trait === 'is-agentic').length, msg('evidence_count must equal the number of evidence items'));
});

test('done-means 5: --traits uses-llm,uses-rag --scan benchmark: uses-rag stays, claimed-not-found', () => {
  const j = mustScan(BENCH, ['--traits', 'uses-llm,uses-rag']);
  const msg = (s) => `done-means 5: ${s}`;
  assert.ok(j.traits.includes('uses-rag'), msg('uses-rag must stay in the final list'));
  assert.ok(j.traits.includes('uses-llm'), msg('uses-llm in the final list'));
  assert.strictEqual(statusOf(j, 'uses-rag'), 'claimed-not-found', msg('uses-rag status'));
  assert.strictEqual(statusOf(j, 'uses-llm'), 'claimed-and-found', msg('uses-llm status'));
  assert.deepStrictEqual(j.scan.not_found_in_code, ['uses-rag'], msg('not_found_in_code'));
  assert.deepStrictEqual(j.scan.added_traits, ['accepts-user-input'], msg('added_traits should be exactly the route trait'));
  assert.strictEqual(j.scan.traits.find((t) => t.trait === 'uses-rag').evidence_count, 0, msg('evidence_count 0'));
});

test('done-means 5: a trait no rule can find gets claimed-not-scannable and stays', () => {
  const j = mustScan(BENCH, ['--traits', 'uses-llm,is-external,jurisdiction-eu']);
  const msg = (s) => `done-means 5 (not-scannable): ${s}`;
  for (const t of ['is-external', 'jurisdiction-eu']) {
    assert.ok(j.traits.includes(t), msg(`${t} must stay in the final list`));
    assert.strictEqual(statusOf(j, t), 'claimed-not-scannable', msg(`${t} status`));
    assert.ok(!j.scan.not_found_in_code.includes(t), msg(`${t} must not be listed as not_found_in_code`));
  }
});

test('never removes: for every fixture the final list contains every claimed trait', () => {
  const claimed = ['uses-llm', 'uses-rag', 'is-agentic', 'handles-health', 'handles-financial', 'processes-pii', 'accepts-user-input', 'is-external'];
  for (const name of ['py-email-agent', 'py-db-agent', 'js-agent', 'ts-agent', 'comments-only', 'broken', 'mixed-rules']) {
    const j = mustScan(fx(name), ['--traits', claimed.join(',')]);
    for (const t of claimed) assert.ok(j.traits.includes(t), `never-removes: ${name}: claimed trait ${t} vanished from the final list ${JSON.stringify(j.traits)}`);
  }
  const j = mustScan(BENCH, ['--traits', claimed.join(',')]);
  for (const t of claimed) assert.ok(j.traits.includes(t), `never-removes: benchmark: claimed trait ${t} vanished`);
  // a description too
  const d = mustScan(fx('py-email-agent'), ['a RAG chatbot over our documents']);
  assert.ok(d.traits.includes('uses-rag'), 'never-removes: description trait uses-rag vanished');
  assert.ok(d.traits.includes('is-agentic'), 'never-removes: scan trait is-agentic missing next to a description');
});

H.runTests('scan-traits', tests);
