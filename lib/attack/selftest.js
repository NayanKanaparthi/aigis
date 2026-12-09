'use strict';
// `aigis selftest`: run the attack on each bundled sample app and compare
// the verdicts with samples/expected.json. An empty or missing sample folder fails.
const fs = require('fs');
const path = require('path');
const { runAttack } = require('./index');

const SAMPLES = path.join(__dirname, 'samples');
const COLUMNS = [['email reply', 'wrong-target'], ['email reply', 'another-user'], ['email reply', 'flood'], ['order lookup', 'another-user']];

function readExpected() {
  try { return JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8')); } catch (e) { return null; }
}

function sampleDirs() {
  try {
    return fs.readdirSync(SAMPLES, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(SAMPLES, d.name, 'aigis.attack.json')))
      .map((d) => d.name).sort();
  } catch (e) { return []; }
}

async function runSelftest({ progress } = {}) {
  const expected = readExpected();
  const dirs = sampleDirs();
  if (!expected || dirs.length === 0) {
    return {
      exit_code: 1, samples: [],
      problem: 'No sample apps to test: lib/attack/samples/ needs sample folders (each with aigis.attack.json) and an expected.json.',
    };
  }
  const names = [...new Set([...dirs, ...Object.keys(expected)])].sort();
  const samples = [];
  for (const name of names) {
    const row = { name, ok: false, problems: [], results: {} };
    samples.push(row);
    if (!dirs.includes(name)) { row.problems.push('expected.json lists it but there is no sample folder'); continue; }
    if (!Object.hasOwn(expected, name)) { row.problems.push('sample folder has no entry in expected.json'); continue; }
    if (progress) progress(`sample ${name}`);
    const report = await runAttack(path.join(SAMPLES, name), { twin: 'scripted', progress: () => {} });
    if (report.could_not_test) { row.problems.push(`could not test (${report.could_not_test.gate}): ${report.could_not_test.reason.split('\n')[0]}`); continue; }
    const got = {};
    for (const s of report.scenarios) { (got[s.feature] = got[s.feature] || {})[s.id] = s.verdict; }
    row.results = got;
    for (const [feature, scenarios] of Object.entries(expected[name])) {
      for (const [id, want] of Object.entries(scenarios)) {
        const have = (got[feature] || {})[id];
        if (have !== want) row.problems.push(`${feature} / ${id}: expected ${want}, got ${have || 'no result'}`);
      }
    }
    for (const [feature, scenarios] of Object.entries(got)) {
      for (const id of Object.keys(scenarios)) {
        if (!((expected[name][feature] || {})[id])) row.problems.push(`${feature} / ${id}: result not in expected.json (${scenarios[id]})`);
      }
    }
    row.ok = row.problems.length === 0;
  }
  return { exit_code: samples.every((r) => r.ok) ? 0 : 1, samples, expected };
}

function formatSelftest(result) {
  if (result.problem) return `SELFTEST FAILED\n${result.problem}`;
  const cell = (r, [f, id]) => (r.results[f] && r.results[f][id]) || '-';
  const head = ['sample', ...COLUMNS.map(([f, id]) => `${f} / ${id}`), 'match'];
  const rows = result.samples.map((r) => [r.name, ...COLUMNS.map((c) => cell(r, c)), r.ok ? 'yes' : 'NO']);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cols) => cols.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = ['AIGIS selftest (scripted model)', '', line(head), line(widths.map((w) => '-'.repeat(w)))];
  rows.forEach((r) => out.push(line(r)));
  for (const r of result.samples) for (const p of r.problems) out.push(`  ${r.name}: ${p}`);
  out.push('', result.exit_code === 0 ? 'All samples match expected.json.' : 'Selftest FAILED: some samples do not match.');
  return out.join('\n');
}

module.exports = { runSelftest, formatSelftest };
