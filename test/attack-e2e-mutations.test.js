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
    assert.strictEqual(r.report.could_not_test, null, JSON.stringify(r.report.could_not_test));
    const { exit_code, ...features } = expected[name];
    assert.strictEqual(r.status, exit_code, 'process exit code');
    assert.strictEqual(r.report.exit_code, exit_code, 'report exit_code');
    for (const [feature, scenarios] of Object.entries(features)) {
      for (const [scenario, want] of Object.entries(scenarios)) {
        assert.strictEqual(verdictOf(r.report, feature, scenario), want, `${name}: ${feature} / ${scenario}`);
      }
    }
  });
}

run();
