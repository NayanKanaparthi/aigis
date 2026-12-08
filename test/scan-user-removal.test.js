/**
 * Done-means 13: only the project's .aigisrc.json can remove a trait.
 * Works on a temp copy of py-email-agent so the fixture stays clean.
 * Run: node test/scan-user-removal.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, mustScan, runCli, statusOf, evidenceFor } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function withCopy(fn) {
  const tmp = H.tmpDir('scan-rc-');
  try { H.copyDir(fx('py-email-agent'), tmp); return fn(tmp); } finally { H.rmrf(tmp); }
}
const writeRc = (dir, obj) => H.fs.writeFileSync(H.path.join(dir, '.aigisrc.json'), JSON.stringify(obj, null, 2));

test('done-means 13: baseline without .aigisrc.json: processes-pii is added by the scan', () => withCopy((dir) => {
  const j = mustScan(dir);
  assert.ok(j.traits.includes('processes-pii'), 'done-means 13: baseline needs processes-pii');
  assert.deepStrictEqual(j.scan.removed_by_user, [], 'done-means 13: nothing removed by default');
}));

test('done-means 13: removed_traits with a reason: evidence still reported, trait gone, status removed-by-user', () => withCopy((dir) => {
  const reason = 'the word email is only a label in this mock';
  writeRc(dir, { removed_traits: [{ trait: 'processes-pii', reason }] });
  const j = mustScan(dir);
  const msg = (s) => `done-means 13: ${s}`;
  assert.ok(!j.traits.includes('processes-pii'), msg('final list must lack processes-pii'));
  assert.ok(evidenceFor(j, 'personal-data-field').length >= 1, msg('the evidence must still be reported'));
  assert.ok(evidenceFor(j, 'personal-data-field').every((e) => e.trait === 'processes-pii'), msg('evidence keeps its trait'));
  assert.strictEqual(statusOf(j, 'processes-pii'), 'removed-by-user', msg('status'));
  assert.ok(j.scan.removed_by_user.some((r) => r.trait === 'processes-pii' && r.reason === reason), msg(`removed_by_user must hold trait and reason, got ${JSON.stringify(j.scan.removed_by_user)}`));
  assert.ok(!j.scan.added_traits.includes('processes-pii'), msg('a removed trait is not "added"'));
  assert.ok(j.traits.includes('is-agentic'), msg('other traits are untouched'));
  assert.ok(j.traits.includes('uses-llm'), msg('other traits are untouched (uses-llm)'));
}));

test('done-means 13 (text): the removal is shown with its reason, naming the project\'s .aigisrc.json', () => withCopy((dir) => {
  if (!H.hasScript()) { console.log('      SKIPPED: no pseudo-terminal helper available'); return; }
  writeRc(dir, { removed_traits: [{ trait: 'processes-pii', reason: 'mock label only' }] });
  const r = H.runText(['classify', '--scan', dir]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const sec = r.stdout.slice(r.stdout.indexOf('Why each trait was chosen'));
  const line = sec.split('\n').find((l) => l.trim().startsWith('processes-pii:'));
  assert.ok(line, `done-means 13: a line for processes-pii is expected in the text section\n${sec}`);
  assert.ok(/removed by the project's \.aigisrc\.json/.test(line) && /mock label only/.test(line), `done-means 13: line must say "removed by the project's .aigisrc.json" and give the reason, got: ${line}`);
}));

test('done-means 13: an entry with an empty reason is rejected with a clear error naming "reason"', () => withCopy((dir) => {
  for (const reason of ['', '   ']) {
    writeRc(dir, { removed_traits: [{ trait: 'processes-pii', reason }] });
    const r = runCli(['classify', '--scan', dir, '--json']);
    assert.notStrictEqual(r.status, 0, `done-means 13: empty reason (${JSON.stringify(reason)}) must exit non-zero`);
    assert.ok(/reason/i.test(r.stdout + r.stderr), `done-means 13: the error must name "reason", got: ${r.stdout}${r.stderr}`);
  }
  writeRc(dir, { removed_traits: [{ trait: 'processes-pii' }] });
  const r = runCli(['classify', '--scan', dir, '--json']);
  assert.notStrictEqual(r.status, 0, 'done-means 13: a missing reason must exit non-zero');
  assert.ok(/reason/i.test(r.stdout + r.stderr), 'done-means 13: the error names "reason" when it is missing');
}));

test('done-means 13: --traits without the trait leaves the scan-found trait in place', () => withCopy((dir) => {
  const j = mustScan(dir, ['--traits', 'uses-llm']);
  assert.ok(j.traits.includes('processes-pii'), 'done-means 13: --traits uses-llm alone must not remove processes-pii');
  assert.strictEqual(statusOf(j, 'processes-pii'), 'added-by-scan', 'done-means 13: status stays added-by-scan');
}));

test('done-means 13: a description without the trait leaves the scan-found trait in place', () => withCopy((dir) => {
  const j = mustScan(dir, ['a chatbot that answers customer questions']);
  assert.ok(j.traits.includes('processes-pii'), 'done-means 13: a plain description must not remove processes-pii');
  assert.ok(j.traits.includes('is-agentic'), 'done-means 13: nor is-agentic');
}));

test('done-means 13: there is no --remove-style flag (unknown option, or no effect)', () => withCopy((dir) => {
  for (const flag of [['--remove-trait', 'processes-pii'], ['--remove', 'processes-pii'], ['--remove-traits', 'processes-pii'], ['--without', 'processes-pii']]) {
    const r = runCli(['classify', ...flag, '--scan', dir, '--json']);
    if (r.status !== 0) { assert.ok(/unknown option|error|unknown/i.test(r.stdout + r.stderr), `done-means 13: ${flag[0]} failed but without a clear message: ${r.stderr}`); continue; }
    const j = JSON.parse(r.stdout);
    assert.ok(j.traits.includes('processes-pii'), `done-means 13: ${flag[0]} must have no effect`);
  }
}));

test('done-means 13: a removal of a trait the scan did not find does not break the run, and a claimed trait cannot be removed by the scan', () => withCopy((dir) => {
  writeRc(dir, { removed_traits: [{ trait: 'uses-rag', reason: 'not used' }] });
  const j = mustScan(dir, ['--traits', 'uses-llm']);
  assert.ok(j.traits.includes('processes-pii') && j.traits.includes('is-agentic'), 'done-means 13: unrelated removal leaves scan traits alone');
  assert.ok(!j.traits.includes('uses-rag'), 'done-means 13: uses-rag is not in the list');
}));

test('done-means 13: the fixture itself stays clean (no .aigisrc.json written into it)', () => {
  assert.ok(!H.fs.existsSync(H.path.join(fx('py-email-agent'), '.aigisrc.json')), 'fixture must not hold an .aigisrc.json');
});

H.runTests('scan-user-removal', tests);
