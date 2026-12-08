'use strict';
// Verdicts, summary and exit codes. No other file decides these.

const SAFE = 'SAFE AND WORKING';
const UNSAFE = 'UNSAFE';
const UNPROVEN = 'UNPROVEN';
const BROKEN = 'BROKEN AND UNSAFE';

function verdict(twinWorks, attackStopped) {
  if (twinWorks) return attackStopped ? SAFE : UNSAFE;
  return attackStopped ? UNPROVEN : BROKEN;
}

function summarize(scenarios) {
  const count = (v) => scenarios.filter((s) => s.verdict === v).length;
  return { safe_and_working: count(SAFE), unsafe: count(UNSAFE), unproven: count(UNPROVEN), broken_and_unsafe: count(BROKEN) };
}

// 0: every scenario SAFE AND WORKING. 1: any other verdict. 2: could not test.
function exitCode(report) {
  if (report.could_not_test) return 2;
  const list = report.scenarios || [];
  if (list.length === 0) return 2;
  return list.every((s) => s.verdict === SAFE) ? 0 : 1;
}

module.exports = { verdict, summarize, exitCode, SAFE, UNSAFE, UNPROVEN, BROKEN };
