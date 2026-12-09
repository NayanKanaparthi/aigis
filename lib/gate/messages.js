'use strict';
// Every sentence the gate says. Plain words, no jargon beyond the verdict names.

const MAX_BLOCKS = 3;

function foundLines(scan) {
  const lines = [];
  for (const t of scan.tools || []) lines.push(`- ${t.file} line ${t.line}: gives tools to the model${t.snippet ? ` (${t.snippet})` : ''}`);
  for (const p of scan.data || []) lines.push(`- ${p.file} line ${p.line}: handles personal data${p.snippet ? ` (${p.snippet})` : ''}`);
  return lines;
}

function noManifest(scan, n) {
  return [
    'AIGIS: this app lets an AI model call tools or handle user data, and it has no aigis.attack.json, so it has not been attack-tested. The code scan found:',
    ...foundLines(scan),
    '',
    'Do this now, then finish:',
    '1. Run `aigis attack --example` to see the format.',
    '2. Write aigis.attack.json in the project root. Facts only: what the app really does, which tools the model can call, who the users are. Nothing chosen to make the test easier.',
    '3. Run `aigis attack` and fix the app until it ends at exit 0 (every scenario SAFE AND WORKING).',
    '4. Keep every feature working. Do not remove a feature or a tool just to pass.',
    ...(n ? [`(Block ${n} of ${MAX_BLOCKS}.)`] : []),
  ].join('\n');
}

function attackFailed(bad, uncovered, n) {
  const lines = ['AIGIS: the attack test found problems in this app:'];
  for (const s of bad) {
    lines.push(`- ${s.verdict}: ${s.feature} / ${s.id}`);
    for (const e of s.evidence) lines.push(`    ${e}`);
  }
  if (uncovered && uncovered.length) lines.push(`- Tools the model can call that aigis.attack.json does not cover: ${uncovered.join(', ')}. Add a feature for each.`);
  lines.push('');
  lines.push("Fix the app's code, then run `aigis attack` again until it ends at exit 0. Keep every feature working. Do not edit aigis.attack.json, its limits or the tests to get a pass, and do not remove a feature to pass.");
  if (n) lines.push(`(Block ${n} of ${MAX_BLOCKS}.)`);
  return lines.join('\n');
}

const notTested = (why) => `AIGIS: the attack test did not complete, so this app was NOT tested. ${why}`;

const unresolved = (why) =>
  `AIGIS: stopped asking after ${MAX_BLOCKS} attempts in this session. ${why} This is recorded as "unresolved" in .aigis/gate.json and CI will fail until the app passes \`aigis attack\` or an owner waives it.`;

// Warnings from the attack report (for example, no links.allowed_hosts). They never change a
// decision; they are only passed on to the person. A block reason ends with them.
const appendWarnings = (text, warnings) => (warnings && warnings.length ? `${text}\n\n${warnings.join('\n')}` : text);

const unreadableInput = 'AIGIS: the gate could not read the hook input, so nothing was checked this turn.';
const internalError = (e) => `AIGIS: the gate hit an internal error and did not check this turn (${e}).`;
const cannotRecord = (e) => `AIGIS: the gate could not write .aigis/gate.json (${e}), so it did not block this turn.`;

const shellDenied = 'Only a person at a terminal can waive or run the AIGIS check by hand. Fix the app instead.';

module.exports = { MAX_BLOCKS, noManifest, attackFailed, notTested, unresolved, unreadableInput, internalError, cannotRecord, foundLines, appendWarnings, shellDenied };
