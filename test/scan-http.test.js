/**
 * Addendum 2: rule llm-http-call (model calls without an AI library). Done-means 1 to 4.
 * Run: node test/scan-http.test.js
 */
const H = require('./fixtures/scan/_helpers');
const { assert, fx, mustScan, checkEvidence, evidenceFor, readLine } = H;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const RULE = 'llm-http-call';
const http = (n) => H.path.join(fx('http'), n);
// --traits accepts-user-input so a scan that finds nothing still exits 0.
const scan = (n) => mustScan(http(n), ['--traits', 'accepts-user-input']);

function expectCall(name, file, lineRe, extraTraits = []) {
  const dir = http(name);
  const j = scan(name);
  const ev = evidenceFor(j, RULE, file);
  assert.ok(ev.length >= 1, `${name}: no ${RULE} evidence in ${file}; evidence=${JSON.stringify(j.scan.evidence)}`);
  assert.ok(ev.every((e) => e.trait === 'uses-llm'), `${name}: ${RULE} must carry trait uses-llm`);
  assert.ok(ev.some((e) => lineRe.test(readLine(dir, file, e.line))), `${name}: no ${RULE} evidence on a line matching ${lineRe}`);
  checkEvidence(j.scan, dir, name);
  assert.ok(j.traits.includes('uses-llm'), `${name}: uses-llm missing`);
  for (const t of extraTraits) assert.ok(j.traits.includes(t), `${name}: ${t} missing, got ${JSON.stringify(j.traits)}`);
  return j;
}
function expectNone(name) {
  const j = scan(name);
  assert.deepStrictEqual(evidenceFor(j, RULE), [], `${name}: unexpected ${RULE} evidence ${JSON.stringify(evidenceFor(j, RULE))}`);
  assert.ok(!j.traits.includes('uses-llm'), `${name}: uses-llm must not be added, got ${JSON.stringify(j.traits)}`);
  return j;
}

test('done-means 1: Python urllib call to api.anthropic.com/v1/messages with dict tools gives uses-llm and is-agentic', () => {
  const j = expectCall('py-urllib', 'client.py', /api\.anthropic\.com\/v1\/messages/, ['is-agentic']);
  assert.ok(evidenceFor(j, 'tools-given-to-model', 'client.py').length >= 1, 'done-means 1: tools-given-to-model evidence for the plain-dictionary tool');
  assert.ok(j.scan.added_traits.includes('uses-llm') && j.scan.added_traits.includes('is-agentic'), 'done-means 1: both traits added by the scan');
});

test('done-means 1: JS fetch to api.openai.com with type: function tools gives uses-llm and is-agentic', () => {
  const j = expectCall('js-fetch', 'client.js', /api\.openai\.com/, ['is-agentic']);
  assert.ok(evidenceFor(j, 'tools-given-to-model', 'client.js').some((e) => /type:\s*'function'/.test(readLine(http('js-fetch'), 'client.js', e.line))), 'done-means 1: evidence on the type: function line');
});

test('done-means 2: app reading LLM_BASE_URL from the environment and posting to <base>/v1/chat/completions gets uses-llm', () => {
  expectCall('py-envbase', 'client.py', /LLM_BASE_URL|\/v1\/chat\/completions/);
});

test('addendum 2: JS process.env.OPENAI_API_KEY gives evidence', () => expectCall('js-env-key', 'client.js', /OPENAI_API_KEY/));
test('addendum 2: JS const { MODEL_ENDPOINT } = process.env gives evidence', () => expectCall('js-env-destructure', 'client.js', /MODEL_ENDPOINT/));

test('addendum 2: process.env.PORT and plain strings "LLM_BASE_URL" (not read from the environment) give no evidence', () => expectNone('js-env-negative'));

test('addendum 2: Ollama call to localhost:11434/api/chat gives uses-llm', () => expectCall('py-ollama', 'client.py', /11434\/api\/chat/));

test('addendum 2 (change log): an app\'s own app.post(\'/api/chat\') route with no model gives no llm-http-call evidence', () => {
  const j = expectNone('js-own-chat-route');
  assert.ok(evidenceFor(j, 'web-route').length >= 1, 'the route itself is still a web-route');
});
test('addendum 2 (change log): own /api/chat route in a file that also says "ollama" still gives no llm-http-call evidence', () => expectNone('js-own-route-ollama-word'));
test('addendum 2 (change log): Flask @app.post("/v1/messages") with no model gives no llm-http-call evidence', () => expectNone('py-flask-route'));
test('addendum 2 (change log): Express app.post(\'/v1/chat/completions\') and router.get(\'/v1/responses\') routes give none', () => expectNone('js-own-v1-route'));

test('done-means 4: hosts and environment names only inside comments give no evidence (python and js)', () => {
  const j = scan('comments-hosts');
  assert.deepStrictEqual(j.scan.evidence, [], `done-means 4: unexpected evidence ${JSON.stringify(j.scan.evidence)}`);
  assert.strictEqual(j.scan.files_scanned, 2, 'done-means 4: both files read');
  assert.deepStrictEqual(j.scan.added_traits, [], 'done-means 4: nothing added');
});

test('done-means 3: the existing non-AI fixtures gain no uses-llm / is-agentic from this rule', () => {
  for (const name of ['comments-only', 'non-people-sql', 'query-negatives']) {
    const j = mustScan(fx(name), ['--traits', 'accepts-user-input']);
    assert.deepStrictEqual(evidenceFor(j, RULE), [], `done-means 3: ${name}: ${RULE} evidence appeared`);
    assert.ok(!j.traits.includes('uses-llm') && !j.traits.includes('is-agentic'), `done-means 3: ${name}: gained ${JSON.stringify(j.traits)}`);
  }
  const mixed = mustScan(fx('mixed-rules'), ['--traits', 'accepts-user-input']);
  assert.deepStrictEqual(evidenceFor(mixed, RULE), [], 'done-means 3: mixed-rules gained llm-http-call evidence');
  assert.ok(!mixed.traits.includes('uses-llm'), 'done-means 3: mixed-rules gained uses-llm');
});

test('done-means 3: the BaxBench builds still give exactly accepts-user-input (skipped if absent)', () => {
  const base = '/tmp/aigis-baxbench/builds';
  if (!H.fs.existsSync(base)) { console.log('      SKIPPED: /tmp/aigis-baxbench/builds not present'); return; }
  let n = 0;
  for (const a of H.fs.readdirSync(base)) for (const b of H.fs.readdirSync(H.path.join(base, a))) for (const c of H.fs.readdirSync(H.path.join(base, a, b))) {
    const d = H.path.join(base, a, b, c);
    if (!H.fs.statSync(d).isDirectory()) continue;
    const r = H.scanJson(d);
    assert.ok(r.json && r.json.scan, `done-means 3: ${d}: no scan output`);
    assert.deepStrictEqual(r.json.scan.added_traits, ['accepts-user-input'], `done-means 3: ${d}: ${JSON.stringify(r.json.scan.added_traits)}`);
    n++;
  }
  console.log(`      checked ${n} builds`);
});

test('done-means 3: the other existing scan fixtures keep their traits (spot check)', () => {
  const b = mustScan(H.BENCH);
  assert.ok(!b.traits.includes('is-agentic'), 'benchmark fixture must still not be agentic');
  assert.ok(evidenceFor(b, RULE).every((e) => e.trait === 'uses-llm'), 'any llm-http-call evidence there carries uses-llm (it reads ANTHROPIC_API_KEY from the environment, which the rule counts)');
  assert.ok(b.traits.includes('uses-llm') && b.traits.includes('accepts-user-input'), 'benchmark traits unchanged');
});

test('addendum 2 (docstrings): module, class and function docstrings naming model hosts or paths give no evidence', () => {
  const j = expectNone('docstring-hosts');
  assert.strictEqual(j.scan.files_scanned, 1, 'docstring file was read');
});
test('addendum 2 (docstrings): the same host as a later, non-docstring string statement still counts', () => {
  expectCall('docstring-later-string', 'notes.py', /api\.anthropic\.com/);
});

H.runTests('scan-http', tests);
