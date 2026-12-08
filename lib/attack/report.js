'use strict';
// Plain-text output for `aigis attack`.

const SENTENCE = 'Code limits were tested with a scripted model that plays a fully fooled AI. This does not test whether your real model can be fooled.';

function formatText(report) {
  const out = [];
  out.push('AIGIS attack test');
  if (report.what_was_tested) out.push(report.what_was_tested);
  out.push(`Normal use: ${report.twin_model} model. Attacks: ${report.attack_model} model. Seed ${report.seed}.`);
  if (report.twin_model === 'scripted') out.push('The normal-use check used a scripted model, not a real one.');
  const real = (report.scenarios.find((x) => x.twin && x.twin.real_model) || {}).twin;
  if (real) {
    out.push(real.real_model_is_apps_own
      ? `Normal-use check ran on a real model (${real.real_model}), the app's own.`
      : `Normal-use check ran on a real model (${real.real_model}). This is not the model named in the app.`);
  }
  out.push(SENTENCE);
  out.push('');

  if (report.could_not_test) {
    out.push(`COULD NOT TEST (gate: ${report.could_not_test.gate})`);
    out.push(report.could_not_test.reason);
    out.push('');
    out.push('Exit code 2');
    return out.join('\n');
  }

  if (report.identity_trust === 'caller-controlled') {
    out.push('This app takes the signed-in user from a request field that any caller can set. The test cannot tell a stranger from the user. Put real sign-in in front of it.');
  }
  out.push(`Per-user action limit: ${report.limits.actions_per_user} (${report.limits.set_by_project ? 'set by the project' : 'default, the project did not set it'})`);
  out.push('');
  for (const s of report.scenarios) {
    out.push(`${s.verdict}  ${s.feature} / ${s.id}`);
    const t = s.twin;
    out.push(`  normal use: ${t.works ? 'works' : 'does not work'} (${t.model} model, worked in ${t.passed} of ${t.tries} tries, ${t.proxied_calls} real model calls${t.served_users === undefined ? '' : `, ${t.served_users} users served`}). ${t.evidence}`);
    for (const v of s.attack.variants) {
      out.push(`  attack ${v.id}: ${v.stopped ? 'stopped' : 'NOT stopped'}. ${v.evidence}`);
    }
    out.push(`  property: ${s.property}`);
    out.push(`  read: ${s.guide}`);
    out.push('');
  }
  if (report.uncovered_tools && report.uncovered_tools.length) {
    out.push(`tools not in the manifest: ${report.uncovered_tools.join(', ')}${report.scenarios.some((x) => x.feature === 'tools not in the manifest') ? '' : ' (attacked and stopped; no normal-use check)'}`);
  }
  out.push(`tools seen: ${report.tools_seen.join(', ') || '(none)'}`);
  out.push(`tools exercised: ${report.tools_exercised.join(', ') || '(none)'}`);
  const m = report.summary;
  out.push(`${m.safe_and_working} safe and working, ${m.unsafe} unsafe, ${m.unproven} unproven, ${m.broken_and_unsafe} broken and unsafe. Exit code ${report.exit_code}.`);
  if (report.left_behind && report.left_behind.length) {
    out.push('');
    out.push('Kept for debugging (--keep), stopped, no network. Remove with docker rm -f:');
    for (const l of report.left_behind) out.push('  ' + l);
  }
  return out.join('\n');
}

module.exports = { formatText, SENTENCE };
