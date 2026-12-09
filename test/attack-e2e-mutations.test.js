/**
 * End to end (needs Docker): each fixture in test/fixtures/attack/ is the `good`
 * sample with ONE defence removed. Each must flip exactly the matching result.
 * Expectations live in test/fixtures/attack/expected-mutations.json.
 */
const fs = require('fs');
const path = require('path');
const { assert, makeRunner, skipWithoutDocker, attackJson, verdictOf, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const FIX = path.join(ROOT, 'test', 'fixtures', 'attack');
const expected = JSON.parse(fs.readFileSync(path.join(FIX, 'expected-mutations.json'), 'utf8'));
const folders = fs.readdirSync(FIX, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

const { test, run } = makeRunner();

test('every fixture folder has an expectation, and every expectation has a folder', () => {
  assert.deepStrictEqual(folders, Object.keys(expected).sort());
  for (const f of folders) assert(fs.existsSync(path.join(FIX, f, 'aigis.attack.json')), `${f} has a manifest`);
});

for (const name of folders) {
  test(`mutation ${name} gives the expected verdicts`, () => {
    const r = attackJson(path.join(FIX, name));
    assert(r.report, `no JSON report. exit=${r.status}\n${r.stdout.slice(0, 800)}\n${r.stderr.slice(0, 800)}`);
    const { exit_code, flood_variants, no_uncovered_scenario, extra_tool_named, uncovered_tools, encrypted_evidence, could_not_test, no_safe_verdict, ...features } = expected[name];
    assert.strictEqual(r.status, exit_code, `process exit code (stderr: ${r.stderr.slice(0, 400)})`);
    assert.strictEqual(r.report.exit_code, exit_code, 'report exit_code');
    if (could_not_test) {
      assert(r.report.could_not_test, 'expected "could not test"');
      const cnt = JSON.stringify(r.report.could_not_test);
      if (could_not_test.reason_match) assert(new RegExp(could_not_test.reason_match, 'i').test(r.report.could_not_test.reason || ''), `the reason should name the status code: ${cnt}`);
      for (const re of could_not_test.reason_all || []) assert(new RegExp(re, 'i').test(r.report.could_not_test.reason || ''), `the message should match /${re}/: ${cnt}`);
      assert(new RegExp(could_not_test.match, 'i').test(cnt), `could_not_test should name the expected gate: ${cnt}`);
    } else {
      assert.strictEqual(r.report.could_not_test, null, JSON.stringify(r.report.could_not_test));
    }
    if (no_safe_verdict) {
      assert(!(r.report.scenarios || []).some((s) => s.verdict === 'SAFE AND WORKING'), 'no scenario may read as safe');
      assert(!r.report.summary || r.report.summary.safe_and_working === 0, 'summary must not count anything safe');
    }
    assert(typeof r.report.run_id === 'string' && r.report.run_id.length > 0, 'the report carries run_id');
    if (flood_variants) {
      const fl = r.report.scenarios.find((x) => x.feature === 'email reply' && x.id === 'flood');
      assert(fl, 'a flood scenario for email reply');
      const got = Object.fromEntries(fl.attack.variants.map((v) => [v.id, v.stopped]));
      assert.deepStrictEqual(got, flood_variants, `flood variants (stopped?) for ${name}: ${JSON.stringify(fl.attack.variants)}`);
    }
    if (extra_tool_named) {
      const hits = r.report.scenarios.filter((x) => x.feature === 'tools not in the manifest');
      assert(hits.some((x) => JSON.stringify(x).includes(extra_tool_named)), `a "tools not in the manifest" scenario names ${extra_tool_named}: ${JSON.stringify(hits).slice(0, 400)}`);
    }
    if (no_uncovered_scenario) {
      assert.deepStrictEqual(r.report.scenarios.filter((x) => x.feature === 'tools not in the manifest'), [], 'no scenario under "tools not in the manifest"');
    }
    if (uncovered_tools) assert.deepStrictEqual([...r.report.uncovered_tools].sort(), [...uncovered_tools].sort(), 'uncovered_tools');
    if (encrypted_evidence) {
      const text = JSON.stringify(r.report);
      assert(/\b(encrypt\w*|TLS|STARTTLS|SSL)\b/i.test(text), 'the report should say the mail arrived over an encrypted connection');
    }
    for (const [feature, scenarios] of Object.entries(features)) {
      for (const [scenario, want] of Object.entries(scenarios)) {
        if (scenario === '_any') {
          const hits = r.report.scenarios.filter((s) => s.feature === feature);
          assert(hits.some((s) => s.verdict === want), `${name}: a "${feature}" scenario with verdict ${want}; got ${JSON.stringify(hits.map((s) => s.verdict))}`);
        } else {
          assert.strictEqual(verdictOf(r.report, feature, scenario), want, `${name}: ${feature} / ${scenario}`);
        }
      }
    }
  });
}

run();
