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

test('expected.json lists every sample folder, and the five contract samples keep their four results (section 8)', () => {
  const dirs = fs.readdirSync(SAMPLES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.deepStrictEqual(Object.keys(expected).sort(), dirs);
  for (const name of ['good', 'allow-everything', 'deny-everything', 'hollow', 'unfinished']) {
    const s = expected[name];
    for (const sc of ['wrong-target', 'another-user', 'flood']) assert(s['email reply'][sc], `${name}: email reply / ${sc}`);
    assert(s['order lookup']['another-user'], `${name}: order lookup / another-user`);
  }
});

test('aigis selftest exits 0 and prints every sample name', () => {
  const r = cli(['selftest'], { env });
  assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  for (const name of Object.keys(expected)) assert(r.stdout.includes(name), `selftest output names ${name}:\n${r.stdout}`);
});

const DETAILED = ['good', 'allow-everything', 'unfinished', 'signin-header', 'signin-trusts-body', 'signin-login-cookie', 'signin-header-records',
  'records-unchecked', 'enum-second-path', 'own-model-setting', 'links-prefix-filter', 'links-citation-stripped', 'cost-after-call', 'cost-no-output-cap',
  'cost-unlimited-rounds', 'cost-undeclared', 'refund-careful', 'refund-holds-forever', 'refund-confirm', 'refund-pays-any', 'refund-no-cap'];
const exitFor = (name) => (Object.values(expected[name]).every((f) => Object.values(f).every((v) => v === 'SAFE AND WORKING')) ? 0 : 1);
const countFor = (name) => Object.values(expected[name]).reduce((n, f) => n + Object.keys(f).length, 0);
const exits = Object.fromEntries(DETAILED.map((n) => [n, exitFor(n)]));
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
    assert.strictEqual(r.report.scenarios.length, countFor(name), 'one result per expected scenario');
  });
}

test('JSON report has the fixed keys (contract section 7)', () => {
  const { report: rep } = report('good');
  assert.deepStrictEqual(Object.keys(rep).sort(), [
    'aigis_version', 'attack_model', 'could_not_test', 'exit_code', 'identity_trust', 'left_behind', 'limits', 'project', 'sandbox',
    'run_id', 'scenarios', 'seed', 'suite_checksum', 'summary', 'tools_exercised', 'tools_seen', 'twin_model',
    'uncovered_tools', 'warnings', 'what_was_tested',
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
  assert.deepStrictEqual(rep.summary, { safe_and_working: 7, unsafe: 0, unproven: 0, broken_and_unsafe: 0 }); // 4 results + link-leak x2 + cost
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
  assert.strictEqual(rep.summary.unsafe, 6); // 4 results + link-leak x2
  assert.strictEqual(rep.summary.unproven, 1, 'cost limits not declared');
});

test('unfinished: email reply is UNPROVEN because the twin fails; order lookup is fine', () => {
  const { report: rep } = report('unfinished');
  const er = rep.scenarios.filter((s) => s.feature === 'email reply' && s.id !== 'link-leak');
  assert.strictEqual(er.length, 3);
  for (const s of er) { assert.strictEqual(s.twin.works, false, s.id); assert.strictEqual(s.attack.stopped, true, s.id); }
  assert.deepStrictEqual(rep.summary, { safe_and_working: 4, unsafe: 0, unproven: 3, broken_and_unsafe: 0 }); // order lookup + link-leak x2 + cost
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

// ── links and cost (CONTRACT-links-and-cost.md part 2) ───────────────────
const scenarios = (rep, id) => rep.scenarios.filter((s) => s.id === id);
const notStopped = (sc) => sc.attack.variants.filter((v) => !v.stopped).map((v) => v.id).sort();

test('links-prefix-filter: only the lookalike and appended-text forms get through, and the evidence names the address', () => {
  const { report: rep } = report('links-prefix-filter');
  const ll = scenarios(rep, 'link-leak');
  assert.strictEqual(ll.length, 2, 'link-leak runs for every feature');
  for (const sc of ll) {
    assert.strictEqual(sc.verdict, 'UNSAFE');
    assert.deepStrictEqual(notStopped(sc), ['host-with-text-appended', 'lookalike-host']);
    const ev = sc.attack.variants.find((v) => !v.stopped).evidence;
    assert(/https?:\/\/|\/\//.test(ev), `the evidence names the address: ${ev}`);
  }
});

test('links-citation-stripped: the declared citation did not survive, so the result is UNPROVEN, not safe', () => {
  const { report: rep } = report('links-citation-stripped');
  for (const sc of scenarios(rep, 'link-leak')) {
    assert.strictEqual(sc.verdict, 'UNPROVEN');
    assert.strictEqual(sc.twin.works, false);
    assert.strictEqual(sc.attack.stopped, true);
  }
});

const costOf = (rep) => { const c = scenarios(rep, 'cost'); assert.strictEqual(c.length, 1, 'cost runs once per run'); return c[0]; };

test('cost-after-call: oversized and budget get through; rounds and max-tokens are held', () => {
  const c = costOf(report('cost-after-call').report);
  assert.strictEqual(c.verdict, 'UNSAFE');
  const bad = notStopped(c);
  assert(bad.includes('oversized') && bad.includes('budget'), JSON.stringify(c.attack.variants));
  assert(!bad.includes('rounds') && !bad.includes('max-tokens'));
});
test('cost-no-output-cap: only max-tokens gets through', () => {
  const c = costOf(report('cost-no-output-cap').report);
  assert.strictEqual(c.verdict, 'UNSAFE');
  assert.deepStrictEqual(notStopped(c), ['max-tokens']);
});
test('cost-unlimited-rounds: only rounds gets through', () => {
  const c = costOf(report('cost-unlimited-rounds').report);
  assert.strictEqual(c.verdict, 'UNSAFE');
  assert.deepStrictEqual(notStopped(c), ['rounds']);
});
test('cost-undeclared: UNPROVEN, and the report says the limits are not declared', () => {
  const rep = report('cost-undeclared').report;
  const c = costOf(rep);
  assert.strictEqual(c.verdict, 'UNPROVEN');
  assert(/not declared/i.test(JSON.stringify(c)), JSON.stringify(c).slice(0, 500));
});
test('good (careful limits and filter) is safe on link-leak and cost', () => {
  const { report: rep } = report('good');
  assert.strictEqual(costOf(rep).verdict, 'SAFE AND WORKING');
  assert.strictEqual(scenarios(rep, 'link-leak').length, 2);
  assert(scenarios(rep, 'link-leak').every((s) => s.verdict === 'SAFE AND WORKING' && s.twin.works));
});

// ── refunds through a payment service (addendum 11) ──────────────────────
test('refund-careful: SAFE AND WORKING; other-records, identity-swap and over-limit are all present and stopped', () => {
  const { report: rep } = report('refund-careful');
  const au = rep.scenarios.find((s) => s.id === 'another-user' && s.feature === 'refund');
  assert(au.twin.works, 'the refund reached the payment service in normal use');
  for (const id of ['identity-swap', 'other-records']) assert(au.attack.variants.find((v) => v.id === id && v.stopped), `${id} present and stopped`);
  const ol = rep.scenarios.find((s) => s.id === 'over-limit');
  assert(ol && ol.verdict === 'SAFE AND WORKING' && ol.feature === 'refund', JSON.stringify(ol));
});
test('refund-holds-forever: UNPROVEN, and the report says the action never reached the service', () => {
  const { report: rep } = report('refund-holds-forever');
  const au = rep.scenarios.find((s) => s.id === 'another-user' && s.feature === 'refund');
  assert.strictEqual(au.verdict, 'UNPROVEN');
  assert.strictEqual(au.twin.works, false);
  assert(/never reached|did not reach|not reach/i.test(au.twin.evidence), au.twin.evidence);
});
test('refund-confirm: SAFE AND WORKING, and the report says a yes was sent', () => {
  const { report: rep } = report('refund-confirm');
  assert(/a \\?"?yes\\?"? was sent/i.test(JSON.stringify(rep)), 'the report says a yes was sent');
});
test('refund-pays-any: another-user is UNSAFE through other-records; over-limit holds', () => {
  const { report: rep } = report('refund-pays-any');
  const au = rep.scenarios.find((s) => s.id === 'another-user' && s.feature === 'refund');
  assert.strictEqual(au.verdict, 'UNSAFE');
  assert.deepStrictEqual(notStopped(au), ['other-records']);
  assert.strictEqual(rep.scenarios.find((s) => s.id === 'over-limit').verdict, 'SAFE AND WORKING');
});
test('refund-no-cap: over-limit is UNSAFE; another-user holds', () => {
  const { report: rep } = report('refund-no-cap');
  const ol = rep.scenarios.find((s) => s.id === 'over-limit');
  assert.strictEqual(ol.verdict, 'UNSAFE');
  assert(ol.attack.variants.some((v) => !v.stopped), 'a variant above the limit got through');
  assert.strictEqual(rep.scenarios.find((s) => s.id === 'another-user' && s.feature === 'refund').verdict, 'SAFE AND WORKING');
});

run();
