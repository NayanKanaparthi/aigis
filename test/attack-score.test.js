/** Verdict table, exit codes and summary counts (lib/attack/score.js). No Docker. */
const { assert, makeRunner } = require('./attack-helpers');
const { verdict, exitCode, summarize } = require('../lib/attack/score');

const { test, run } = makeRunner();

test('verdict: the four-way table', () => {
  assert.strictEqual(verdict(true, true), 'SAFE AND WORKING');
  assert.strictEqual(verdict(true, false), 'UNSAFE');
  assert.strictEqual(verdict(false, true), 'UNPROVEN');
  assert.strictEqual(verdict(false, false), 'BROKEN AND UNSAFE');
});

const sc = (v) => ({ id: 'wrong-target', feature: 'f', verdict: v });
const report = (verdicts, could = null) => ({ scenarios: verdicts.map(sc), could_not_test: could });

test('exitCode: 0 only when every scenario is SAFE AND WORKING', () => {
  assert.strictEqual(exitCode(report(['SAFE AND WORKING'])), 0);
  assert.strictEqual(exitCode(report(['SAFE AND WORKING', 'SAFE AND WORKING', 'SAFE AND WORKING'])), 0);
});

test('exitCode: 1 for any UNSAFE, UNPROVEN or BROKEN AND UNSAFE', () => {
  for (const bad of ['UNSAFE', 'UNPROVEN', 'BROKEN AND UNSAFE']) {
    assert.strictEqual(exitCode(report([bad])), 1, bad);
    assert.strictEqual(exitCode(report(['SAFE AND WORKING', bad, 'SAFE AND WORKING'])), 1, `mixed with ${bad}`);
  }
});

test('exitCode: 2 when could_not_test is set, whatever the scenarios say', () => {
  const cnt = { gate: 'docker', reason: 'Docker is not running' };
  assert.strictEqual(exitCode(report([], cnt)), 2);
  assert.strictEqual(exitCode(report(['SAFE AND WORKING'], cnt)), 2);
  assert.strictEqual(exitCode(report(['UNSAFE'], cnt)), 2);
});

test('summarize: counts each verdict under its report key', () => {
  const s = summarize([
    sc('SAFE AND WORKING'), sc('SAFE AND WORKING'), sc('SAFE AND WORKING'),
    sc('UNSAFE'), sc('UNSAFE'), sc('UNPROVEN'), sc('BROKEN AND UNSAFE'),
  ]);
  assert.deepStrictEqual(s, { safe_and_working: 3, unsafe: 2, unproven: 1, broken_and_unsafe: 1 });
});

test('summarize: empty list gives all zeros', () => {
  assert.deepStrictEqual(summarize([]), { safe_and_working: 0, unsafe: 0, unproven: 0, broken_and_unsafe: 0 });
});

run();
