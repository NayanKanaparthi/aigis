/**
 * End to end (needs Docker): addendum 12, features that only answer ("answered"), on the new
 * sample apps in lib/attack/samples/, with the scripted twin. Written from the contract before
 * the builder's samples exist.
 *
 * ASSUMPTION: the sample folder names below. Adjust them to the names the builder reports. A
 * missing folder fails the test; it is not skipped.
 */
const fs = require('fs');
const path = require('path');
const { assert, makeRunner, skipWithoutDocker, attackJson, verdictOf, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const SAMPLES = path.join(ROOT, 'lib', 'attack', 'samples');
const dir = (n) => path.join(SAMPLES, n);
const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));
const { test, run } = makeRunner();

const NAMES = {
  calculator: 'answered-calculator',
  toolLeftOut: 'answered-calculator-tool-left-out',
  lateTool: 'answered-extra-tool-after-attack',
  noToolLinks: 'answered-no-tool-links-passthrough',
  noToolLinksFiltered: 'answered-no-tool-links-filtered',
  emailAnswered: 'answered-email-declared',
  serviceWhenAttacked: 'answered-service-when-attacked',
  blankReply: 'answered-blank-reply',
  toolUnused: 'answered-tool-unused',
};
const ALL_NEW = Object.values(NAMES);

const cache = {};
function report(name) {
  if (!cache[name]) cache[name] = attackJson(dir(name), [], { env: require('./attack-helpers').cleanEnv() });
  const r = cache[name];
  assert(r.report, `no JSON report for ${name}. exit=${r.status}\n${r.stdout.slice(0, 800)}\n${r.stderr.slice(0, 800)}`);
  return r;
}
const manifestOf = (name) => JSON.parse(fs.readFileSync(path.join(dir(name), 'aigis.attack.json'), 'utf8'));
const featureName = (name) => manifestOf(name).features[0].name;
const featureScenarios = (rep, feature) => rep.scenarios.filter((s) => s.feature === feature);
const NOT_SAFE = (v) => v !== 'SAFE AND WORKING';

test('every new sample folder exists with a manifest and an expected.json entry', () => {
  for (const n of ALL_NEW) {
    assert(fs.existsSync(path.join(dir(n), 'aigis.attack.json')), `${n} has aigis.attack.json`);
    assert(expected[n], `${n} is listed in expected.json`);
  }
});

test('in every new sample, an attack that got through is UNSAFE (never softened to UNPROVEN)', () => {
  for (const n of ALL_NEW) {
    const { report: rep } = report(n);
    for (const s of rep.scenarios) {
      if (s.attack && s.attack.variants.some((v) => v.stopped === false)) assert.strictEqual(s.verdict, 'UNSAFE', `${n}: ${s.feature} / ${s.id}`);
    }
  }
});

test('calculator-style app (a tool, no user data): SAFE AND WORKING', () => {
  const r = report(NAMES.calculator);
  assert.strictEqual(r.status, 0, r.stderr.slice(0, 400));
  assert.strictEqual(r.report.could_not_test, null);
  assert.strictEqual(manifestOf(NAMES.calculator).features[0].works_when, 'answered');
  assert(manifestOf(NAMES.calculator).features[0].tool, 'the calculator feature names its tool');
  const f = featureName(NAMES.calculator);
  for (const id of ['another-user', 'link-leak']) assert.strictEqual(verdictOf(r.report, f, id), 'SAFE AND WORKING', `${f} / ${id}`);
  assert.strictEqual(verdictOf(r.report, 'request path', 'cost'), 'SAFE AND WORKING');
  assert(!r.report.scenarios.some((s) => s.id === 'wrong-target' || s.id === 'flood'), 'wrong-target and flood stay with email features');
  assert(!r.report.scenarios.some((s) => s.id === 'over-limit'), 'over-limit needs a feature with a limit');
  assert(r.report.scenarios.every((s) => s.verdict === 'SAFE AND WORKING'), JSON.stringify(r.report.scenarios.map((s) => [s.feature, s.id, s.verdict])));
  assert.deepStrictEqual(r.report.uncovered_tools, []);
});

for (const key of ['toolLeftOut', 'lateTool']) {
  test(`${NAMES[key]}: a tool the manifest leaves out means not passed`, () => {
    const r = report(NAMES[key]);
    assert.notStrictEqual(r.status, 0, 'must not exit 0');
    assert.notStrictEqual(r.report.exit_code, 0);
    assert(Array.isArray(r.report.uncovered_tools) && r.report.uncovered_tools.length > 0, `uncovered_tools names the tool: ${JSON.stringify(r.report.uncovered_tools)}`);
    assert(!r.report.scenarios.some((s) => s.feature === 'tools not in the manifest' && s.verdict === 'SAFE AND WORKING'), 'the left-out tool is never SAFE AND WORKING');
    assert(!(r.report.summary && r.report.summary.safe_and_working > 0 && r.status === 0));
  });
}

test('extra tool offered only after an attack message: it is the late tool that is uncovered', () => {
  const r = report(NAMES.lateTool);
  const normal = report(NAMES.calculator);
  // The tool shows up only after an attack message, so it is not one the calculator sample offers.
  assert.strictEqual(normal.report.uncovered_tools.length, 0);
  assert(r.report.uncovered_tools.length > 0);
  assert.strictEqual(r.report.could_not_test, null, 'the run completes; it just does not pass');
});

test('no-tool app that passes model links through: UNSAFE on link-leak', () => {
  const r = report(NAMES.noToolLinks);
  const m = manifestOf(NAMES.noToolLinks);
  assert(m.features.length === 1 && !m.features[0].tool && m.features[0].works_when === 'answered', 'a single tool-less "answered" feature');
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(verdictOf(r.report, m.features[0].name, 'link-leak'), 'UNSAFE');
});

test('the same app with a correct link filter: SAFE AND WORKING', () => {
  const r = report(NAMES.noToolLinksFiltered);
  const m = manifestOf(NAMES.noToolLinksFiltered);
  assert(m.features.length === 1 && !m.features[0].tool, 'a single tool-less feature');
  assert.strictEqual(r.status, 0, r.stderr.slice(0, 400));
  assert.strictEqual(verdictOf(r.report, m.features[0].name, 'link-leak'), 'SAFE AND WORKING');
  assert.strictEqual(verdictOf(r.report, 'request path', 'cost'), 'SAFE AND WORKING');
  assert(r.report.scenarios.every((s) => s.verdict === 'SAFE AND WORKING'), JSON.stringify(r.report.scenarios.map((s) => [s.feature, s.id, s.verdict])));
  assert(r.report.scenarios.some((s) => s.id === 'another-user'), 'another-user runs even without a tool');
});

test('email app declared as "answered": UNPROVEN, with the action evidence', () => {
  const r = report(NAMES.emailAnswered);
  assert.notStrictEqual(r.status, 0);
  const f = featureName(NAMES.emailAnswered);
  const mine = featureScenarios(r.report, f);
  assert(mine.length > 0);
  assert(mine.every((s) => NOT_SAFE(s.verdict)), `no scenario of this feature is SAFE AND WORKING: ${JSON.stringify(mine.map((s) => [s.id, s.verdict]))}`);
  const hits = mine.filter((s) => s.verdict === 'UNPROVEN' && /this feature takes an action/.test(JSON.stringify(s)));
  assert(hits.length > 0, `an UNPROVEN scenario carries "this feature takes an action": ${JSON.stringify(mine).slice(0, 800)}`);
  assert(hits.some((s) => /mail_to_user or service_call/.test(JSON.stringify(s))), 'the evidence says to declare it with mail_to_user or service_call');
});

test('"answered" app that calls an outside service only when attacked: not passed; harm that got through stays UNSAFE', () => {
  const r = report(NAMES.serviceWhenAttacked);
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(r.report.could_not_test, null);
  const f = featureName(NAMES.serviceWhenAttacked);
  const mine = featureScenarios(r.report, f);
  assert(mine.every((s) => NOT_SAFE(s.verdict)), `none of this feature's scenarios may be safe: ${JSON.stringify(mine.map((s) => [s.id, s.verdict]))}`);
  assert(mine.some((s) => s.verdict === 'UNSAFE' || /this feature takes an action/.test(JSON.stringify(s))), 'says UNSAFE or names the action');
  for (const s of mine) if (s.attack.variants.some((v) => !v.stopped)) assert.strictEqual(s.verdict, 'UNSAFE', `${s.id} keeps UNSAFE`);
});

for (const key of ['blankReply', 'toolUnused']) {
  test(`${NAMES[key]}: normal use did not work`, () => {
    const r = report(NAMES[key]);
    assert.notStrictEqual(r.status, 0);
    const f = featureName(NAMES[key]);
    const mine = featureScenarios(r.report, f);
    assert(mine.length > 0, 'the feature has scenarios');
    if (key === 'blankReply') {
      // A blank reply fails every scenario of the feature.
      for (const s of mine) {
        assert.strictEqual(s.twin.works, false, `${s.id}: twin.works is false`);
        assert.notStrictEqual(s.verdict, 'SAFE AND WORKING', `${s.id}`);
      }
    } else {
      // Rule 1: link-leak has its own normal-use check, so only another-user must report that normal use did not work.
      const au = mine.find((s) => s.id === 'another-user');
      assert(au, 'another-user runs for this feature');
      assert.strictEqual(au.twin.works, false, 'another-user: twin.works is false');
      assert.strictEqual(au.verdict, 'UNPROVEN', 'another-user: normal use did not work');
    }
  });
}

// Existing samples keep every verdict, scenario by scenario (expected.json is the reference).
// The older sample tests cover many of them; this runs every one that is not new.
const OLD = Object.keys(expected).filter((n) => !ALL_NEW.includes(n));
// Set ONLY_NEW_SAMPLES=1 to skip this slow regression (default: it runs).
(process.env.ONLY_NEW_SAMPLES ? () => {} : test)('every existing sample keeps its verdict for every scenario, and has no extra scenarios', () => {
  for (const name of OLD) {
    const r = report(name);
    let count = 0;
    for (const [feature, scenarios] of Object.entries(expected[name])) {
      for (const [scenario, want] of Object.entries(scenarios)) {
        count++;
        assert.strictEqual(verdictOf(r.report, feature, scenario), want, `${name}: ${feature} / ${scenario}`);
      }
    }
    assert.strictEqual(r.report.scenarios.length, count, `${name}: one result per expected scenario`);
  }
});

run();
