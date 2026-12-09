/**
 * End to end (needs Docker): the link warning (CONTRACT-link-warning.md, "Done means" 1).
 * A sample with no `links` section: the report holds the exact warning in `warnings`, and every
 * verdict and the exit code are what expected.json says (unchanged). A sample with a
 * links.allowed_hosts list: no warning.
 */
const fs = require('fs');
const path = require('path');
const { assert, makeRunner, skipWithoutDocker, attackJson, verdictOf, cleanEnv, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const SAMPLES = path.join(ROOT, 'lib', 'attack', 'samples');
const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));
const env = cleanEnv();
const WARNING = 'Links to every outside site, including your own website, will be removed. List your website and partners under links.allowed_hosts.';
const hasLinks = (n) => { const m = JSON.parse(fs.readFileSync(path.join(SAMPLES, n, 'aigis.attack.json'), 'utf8')); return !!(m.links && (m.links.allowed_hosts || []).length); };
const runsLinkLeak = (n) => Object.values(expected[n]).some((f) => 'link-leak' in f);
const exitFor = (n) => (Object.values(expected[n]).every((f) => Object.values(f).every((v) => v === 'SAFE AND WORKING')) ? 0 : 1);

const { test, run } = makeRunner();
const names = Object.keys(expected);
const without = names.filter((n) => runsLinkLeak(n) && !hasLinks(n));
const withList = names.filter((n) => runsLinkLeak(n) && hasLinks(n));

test('the samples used exist (at least one without and one with a link allowlist)', () => {
  assert(without.length > 0, 'a sample without links.allowed_hosts that runs link-leak');
  assert(withList.length > 0, 'a sample with links.allowed_hosts that runs link-leak');
});

for (const name of without.slice(0, 3)) {
  test(`${name}: no links section: the report holds the exact warning, verdicts and exit code as in expected.json`, () => {
    const r = attackJson(path.join(SAMPLES, name), [], { env });
    assert(r.report, `no JSON report: ${r.stdout.slice(0, 400)} ${r.stderr.slice(0, 400)}`);
    assert(Array.isArray(r.report.warnings), 'warnings is an array');
    assert(r.report.warnings.includes(WARNING), `warnings: ${JSON.stringify(r.report.warnings)}`);
    assert(r.report.what_was_tested.includes(WARNING), 'the same text stays in what_was_tested');
    assert.strictEqual(r.status, exitFor(name), 'exit code unchanged');
    assert.strictEqual(r.report.exit_code, exitFor(name));
    for (const [feature, scenarios] of Object.entries(expected[name])) {
      for (const [scenario, want] of Object.entries(scenarios)) assert.strictEqual(verdictOf(r.report, feature, scenario), want, `${name}: ${feature} / ${scenario}`);
    }
  });
}

for (const name of withList.slice(0, 2)) {
  test(`${name}: links.allowed_hosts listed: no warning`, () => {
    const r = attackJson(path.join(SAMPLES, name), [], { env });
    assert(r.report, 'report');
    assert(!(r.report.warnings || []).includes(WARNING), JSON.stringify(r.report.warnings));
    assert(!r.report.what_was_tested.includes('List your website and partners'));
    assert.strictEqual(r.status, exitFor(name), 'exit code unchanged');
  });
}

run();
