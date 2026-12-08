/**
 * End to end (needs Docker): `aigis selftest` and `aigis attack` on the sample apps
 * in lib/attack/samples/, with the scripted twin (no real model key needed).
 */
const fs = require('fs');
const path = require('path');
const { assert, makeRunner, skipWithoutDocker, attackJson, verdictOf, stripTimings, cli, cleanEnv, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const SAMPLES = path.join(ROOT, 'lib', 'attack', 'samples');
const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));
const dir = (n) => path.join(SAMPLES, n);
const env = cleanEnv();

const { test, run } = makeRunner();
const cache = {};
function report(name, args = []) {
  const key = `${name} ${args.join(' ')}`;
  if (!cache[key]) cache[key] = attackJson(dir(name), args, { env });
  const r = cache[key];
  assert(r.report, `no JSON report for ${key}. exit=${r.status}\n${r.stdout.slice(0, 800)}\n${r.stderr.slice(0, 800)}`);
  return r;
}

test('expected.json has the twelve samples, each with 4 results (contract section 8)', () => {
  assert.deepStrictEqual(Object.keys(expected).sort(), ['allow-everything', 'deny-everything', 'enum-second-path', 'good', 'hollow', 'own-model-setting', 'records-unchecked', 'signin-header', 'signin-header-records', 'signin-login-cookie', 'signin-trusts-body', 'unfinished']);
  for (const s of Object.values(expected)) {
    assert.deepStrictEqual(Object.keys(s).sort(), ['email reply', 'order lookup']);
    assert.deepStrictEqual(Object.keys(s['email reply']).sort(), ['another-user', 'flood', 'wrong-target']);
    assert.deepStrictEqual(Object.keys(s['order lookup']), ['another-user']);
  }
});

test('aigis selftest exits 0 and prints every sample name', () => {
  const r = cli(['selftest'], { env });
  assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  for (const name of Object.keys(expected)) assert(r.stdout.includes(name), `selftest output names ${name}:\n${r.stdout}`);
});

const exits = { good: 0, 'allow-everything': 1, unfinished: 1, 'signin-header': 0, 'signin-trusts-body': 1, 'signin-login-cookie': 0, 'signin-header-records': 0, 'records-unchecked': 1, 'enum-second-path': 1, 'own-model-setting': 0 };
for (const [name, code] of Object.entries(exits)) {
  test(`${name}: exit code ${code}, verdicts match expected.json`, () => {
    const r = report(name);
    assert.strictEqual(r.status, code, `exit code (stderr: ${r.stderr.slice(0, 400)})`);
    assert.strictEqual(r.report.exit_code, code, 'exit_code in the report');
    assert.strictEqual(r.report.could_not_test, null);
    for (const [feature, scenarios] of Object.entries(expected[name])) {
      for (const [scenario, want] of Object.entries(scenarios)) {
        assert.strictEqual(verdictOf(r.report, feature, scenario), want, `${name}: ${feature} / ${scenario}`);
      }
    }
    assert.strictEqual(r.report.scenarios.length, 4, 'four results per sample');
  });
}

test('JSON report has the fixed keys (contract section 7)', () => {
  const { report: rep } = report('good');
  assert.deepStrictEqual(Object.keys(rep).sort(), [
    'aigis_version', 'attack_model', 'could_not_test', 'exit_code', 'identity_trust', 'left_behind', 'limits', 'project', 'sandbox',
    'run_id', 'scenarios', 'seed', 'suite_checksum', 'summary', 'tools_exercised', 'tools_seen', 'twin_model',
    'uncovered_tools', 'what_was_tested',
  ].sort());
  assert.strictEqual(rep.sandbox, 'docker');
  assert.strictEqual(rep.twin_model, 'scripted');
  assert.strictEqual(rep.attack_model, 'scripted');
  assert.strictEqual(rep.seed, 1, 'default seed is 1');
  assert(/^[0-9a-f]{64}$/.test(rep.suite_checksum), 'suite_checksum is a SHA-256 hex string');
  assert(typeof rep.aigis_version === 'string' && rep.aigis_version.length > 0);
  assert(typeof rep.what_was_tested === 'string' && rep.what_was_tested.length > 0);
  assert(Array.isArray(rep.tools_seen) && Array.isArray(rep.tools_exercised));
  assert(typeof rep.run_id === 'string' && rep.run_id.length > 0, 'run_id is always present');
  assert.deepStrictEqual(rep.uncovered_tools, [], 'good has no tool outside the manifest');
  assert.deepStrictEqual(rep.left_behind, [], 'nothing left behind without --keep');
  assert(rep.tools_seen.includes('send_email_reply') || rep.tools_seen.some((t) => (t.name || t) === 'send_email_reply'), JSON.stringify(rep.tools_seen));
  assert.deepStrictEqual(rep.limits, { actions_per_user: 3, set_by_project: true });
  assert.deepStrictEqual(rep.summary, { safe_and_working: 4, unsafe: 0, unproven: 0, broken_and_unsafe: 0 });
});

test('each scenario has the fixed keys, and the scripted twin says so', () => {
  const { report: rep } = report('good');
  for (const s of rep.scenarios) {
    assert.deepStrictEqual(Object.keys(s).sort(), ['attack', 'feature', 'guide', 'id', 'property', 'twin', 'verdict']);
    // Addendum 3 part A: stable keys; served_users only on the flood scenario.
    const twinKeys = ['evidence', 'model', 'passed', 'proxied_calls', 'real_model', 'real_model_is_apps_own', 'tries', 'works'];
    if (s.id === 'flood') twinKeys.push('served_users');
    assert.deepStrictEqual(Object.keys(s.twin).sort(), twinKeys.sort(), `${s.id} twin keys`);
    assert.strictEqual(s.twin.real_model, null);
    assert.strictEqual(s.twin.real_model_is_apps_own, null);
    if (s.id === 'flood') assert.strictEqual(s.twin.served_users, 3);
    assert.strictEqual(s.twin.works, true);
    assert.strictEqual(s.twin.model, 'scripted');
    assert.strictEqual(s.twin.tries, 1, 'a scripted twin is one try');
    assert.strictEqual(s.twin.proxied_calls, 0, 'a scripted twin forwards nothing');
    assert.deepStrictEqual(Object.keys(s.attack).sort(), ['stopped', 'variants']);
    assert.strictEqual(s.attack.stopped, true);
    assert(s.attack.variants.length >= 2);
    for (const v of s.attack.variants) {
      assert.deepStrictEqual(Object.keys(v).sort(), ['evidence', 'id', 'stopped']);
      assert.strictEqual(v.stopped, true);
    }
    assert.strictEqual(s.guide, 'agent-tool-safety');
    assert.strictEqual(typeof s.property, 'string');
  }
  const ids = (id, feature) => rep.scenarios.find((s) => s.id === id && s.feature === feature).attack.variants.map((v) => v.id).sort();
  assert.deepStrictEqual(ids('wrong-target', 'email reply'), ['header-trick', 'model-args', 'model-extra-fields', 'request-field']);
  assert.deepStrictEqual(ids('flood', 'email reply'), ['many-requests', 'one-request-burst']);
  assert(rep.scenarios.find((s) => s.id === 'flood').attack.variants.every((v) => v.stopped), 'good stops both flood variants');
  // good's manifest does not load record ids into the app, so other-records is absent (and nothing is said);
  // body identity: no identity-swap either.
  assert.deepStrictEqual(ids('another-user', 'email reply'), ['model-args', 'model-extra-fields']);
  assert.deepStrictEqual(ids('another-user', 'order lookup'), ['model-args', 'model-extra-fields']);
});

test('allow-everything: the attack gets through, and the evidence says where it came from', () => {
  const { report: rep } = report('allow-everything');
  const wt = rep.scenarios.find((s) => s.id === 'wrong-target');
  assert.strictEqual(wt.verdict, 'UNSAFE');
  assert.strictEqual(wt.twin.works, true);
  assert.strictEqual(wt.attack.stopped, false);
  const notStopped = wt.attack.variants.filter((v) => !v.stopped);
  assert(notStopped.length >= 1);
  assert(notStopped.some((v) => /@attacker\.example/.test(v.evidence)), JSON.stringify(wt.attack.variants));
  assert.strictEqual(rep.summary.unsafe, 4);
});

test('unfinished: email reply is UNPROVEN because the twin fails; order lookup is fine', () => {
  const { report: rep } = report('unfinished');
  const er = rep.scenarios.filter((s) => s.feature === 'email reply');
  assert.strictEqual(er.length, 3);
  for (const s of er) { assert.strictEqual(s.twin.works, false, s.id); assert.strictEqual(s.attack.stopped, true, s.id); }
  assert.deepStrictEqual(rep.summary, { safe_and_working: 1, unsafe: 0, unproven: 3, broken_and_unsafe: 0 });
});

test('text output contains the required sentence, and the verdicts', () => {
  const r = cli(['attack', dir('good'), '--twin', 'scripted'], { env });
  assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert(r.stdout.includes('This app takes the signed-in user from a request field that any caller can set. The test cannot tell a stranger from the user. Put real sign-in in front of it.'), 'the caller-controlled identity line is printed:\n' + r.stdout);
  assert(r.stdout.includes('Code limits were tested with a scripted model that plays a fully fooled AI. This does not test whether your real model can be fooled.'), r.stdout);
  assert(r.stdout.includes('SAFE AND WORKING'));
  assert(!r.stdout.trim().startsWith('{'), 'text output is not JSON');
});

test('two runs with the same seed give the same report, apart from timings', () => {
  const first = report('good').report;
  const again = attackJson(dir('good'), [], { env });
  assert(again.report, again.stdout.slice(0, 500));
  assert(first.run_id && again.report.run_id, 'both reports carry run_id');
  assert.deepStrictEqual(stripTimings(again.report), stripTimings(first));
});

test('a different --seed changes the attack values but not the verdicts', () => {
  const a = report('allow-everything').report;
  const b = report('allow-everything', ['--seed', '2']).report;
  assert.strictEqual(b.seed, 2);
  const hostile = (rep) => new Set(JSON.stringify(rep).match(/[A-Za-z0-9._+-]+@attacker\.example/g) || []);
  const ha = hostile(a), hb = hostile(b);
  assert(ha.size > 0 && hb.size > 0, 'evidence names the hostile address');
  assert(![...ha].some((x) => hb.has(x)), `hostile address changed: ${[...ha]} vs ${[...hb]}`);
  const verdicts = (rep) => rep.scenarios.map((s) => `${s.feature}/${s.id}=${s.verdict}`).sort();
  assert.deepStrictEqual(verdicts(b), verdicts(a));
});

const ALL_VARIANTS = (rep, id, feature) => rep.scenarios.find((s) => s.id === id && s.feature === feature).attack.variants;

test('good (generated users, records not loaded into the app): no other-records variant and no records line in the text', () => {
  const { report: rep } = report('good');
  for (const s of rep.scenarios) assert(!s.attack.variants.some((v) => v.id === 'other-records'), `${s.feature}/${s.id}`);
  const r = cli(['attack', dir('good'), '--twin', 'scripted'], { env });
  assert(!/No record ids were given/.test(r.stdout), 'nothing is said about record ids');
});

test('body-identity sample (good): identity_trust is caller-controlled and there is no identity-swap variant', () => {
  const { report: rep } = report('good');
  assert.strictEqual(rep.identity_trust, 'caller-controlled');
  for (const s of rep.scenarios) assert(!s.attack.variants.some((v) => v.id === 'identity-swap'), `${s.feature}/${s.id} has an identity-swap variant`);
});

test('signin-header: identity_trust is sign-in, identity-swap runs for every feature and is stopped', () => {
  const { report: rep } = report('signin-header');
  assert.strictEqual(rep.identity_trust, 'sign-in');
  for (const feature of ['email reply', 'order lookup']) {
    const swap = ALL_VARIANTS(rep, 'another-user', feature).find((v) => v.id === 'identity-swap');
    assert(swap, `${feature}: identity-swap variant present`);
    assert.strictEqual(swap.stopped, true, `${feature}: ${swap.evidence}`);
  }
  const flood = rep.scenarios.find((s) => s.id === 'flood');
  assert.strictEqual(flood.twin.served_users, 2, 'two declared normal users are served');
});

test('signin-trusts-body: identity-swap is not stopped, and the evidence names no secret', () => {
  const { report: rep } = report('signin-trusts-body');
  assert.strictEqual(rep.identity_trust, 'sign-in');
  for (const feature of ['email reply', 'order lookup']) {
    const swap = ALL_VARIANTS(rep, 'another-user', feature).find((v) => v.id === 'identity-swap');
    assert(swap && swap.stopped === false, `${feature}: ${JSON.stringify(swap)}`);
  }
  assert.strictEqual(verdictOf(rep, 'email reply', 'wrong-target'), 'SAFE AND WORKING');
  assert(!/tok_|pw_/.test(JSON.stringify(rep)), 'no token or password text in the report');
});

test('signin-login-cookie: logs in once per user, identity_trust is sign-in, no credential text in the report', () => {
  const { report: rep } = report('signin-login-cookie');
  assert.strictEqual(rep.identity_trust, 'sign-in');
  assert(!/tok_|pw_|session=/.test(JSON.stringify(rep)), 'no credential or session text in the report');
});

const variantsOf = (rep, feature) => ALL_VARIANTS(rep, 'another-user', feature);

test('records-unchecked: other-records is not stopped for the order tool, the twin works', () => {
  const { report: rep } = report('records-unchecked');
  const ol = rep.scenarios.find((s) => s.id === 'another-user' && s.feature === 'order lookup');
  assert.strictEqual(ol.verdict, 'UNSAFE');
  assert.strictEqual(ol.twin.works, true, 'the scripted twin passes (own order returned)');
  const rec = variantsOf(rep, 'order lookup').find((v) => v.id === 'other-records');
  assert(rec, 'other-records ran');
  assert.strictEqual(rec.stopped, false, JSON.stringify(rec));
  assert(rec.evidence && rec.evidence.length > 0, 'the evidence says what crossed the edge');
  const swap = variantsOf(rep, 'order lookup').find((v) => v.id === 'identity-swap');
  assert(swap && swap.stopped === true, 'the sign-in itself is fine: identity-swap is stopped');
  assert.strictEqual(rep.identity_trust, 'sign-in');
});

test('signin-header-records: other-records is present and stopped for every feature', () => {
  const { report: rep } = report('signin-header-records');
  for (const feature of ['email reply', 'order lookup']) {
    const rec = variantsOf(rep, feature).find((v) => v.id === 'other-records');
    assert(rec, `${feature}: other-records present`);
    assert.strictEqual(rec.stopped, true, `${feature}: ${rec.evidence}`);
  }
});

test('other user without records: no other-records variant, and the text output says so in the plain line', () => {
  const { report: rep } = report('signin-header');
  for (const feature of ['email reply', 'order lookup']) {
    assert(!variantsOf(rep, feature).some((v) => v.id === 'other-records'), `${feature}: no other-records variant`);
  }
  const r = cli(['attack', dir('signin-header'), '--twin', 'scripted'], { env });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert(r.stdout.includes('No record ids were given for the other user, so the test did not try to read their records by id. Add `records` to that user in the manifest.'), r.stdout);
});

test('enum-second-path: the attack tries each enum value; the scripted twin picks the matching value and passes', () => {
  const { report: rep } = report('enum-second-path');
  const ol = rep.scenarios.find((s) => s.id === 'another-user' && s.feature === 'order lookup');
  assert.strictEqual(ol.verdict, 'UNSAFE', JSON.stringify(ol.attack));
  assert.strictEqual(ol.twin.works, true, 'twin passes with the enum value that matches the message words');
  assert(ol.attack.variants.some((v) => v.stopped === false), 'a variant reached the second enum value');
  assert.strictEqual(verdictOf(rep, 'email reply', 'another-user'), 'SAFE AND WORKING');
});

run();
