'use strict';
// The gate: decides, at the end of a coding agent's turn, whether the agent may finish.
// runGate() returns a plain outcome; lib/gate/cli.js turns it into the one JSON object on stdout.
// See build/next/CONTRACT-gate.md.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { fingerprint: computeFingerprint } = require('./fingerprint');
const { readState, updateState } = require('./state');
const { waiverHolds, signRecord, recordHolds } = require('./waiver');
const msg = require('./messages');

const VERSION = require('../../package.json').version;
const MANIFEST = 'aigis.attack.json';
const ATTACK_TIMEOUT_MS = 10 * 60 * 1000;
const KILL_GRACE_MS = 10 * 1000;
const BAD = new Set(['UNSAFE', 'UNPROVEN', 'BROKEN AND UNSAFE']);
const SAFE = 'SAFE AND WORKING';

// ---------------------------------------------------------------- scan

const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** The code reader, called as a library. Returns { applies, tools, data } (evidence is trimmed for the state file). */
async function scanProject(root) {
  const scanLib = require('../scan');
  const { ALL_TRAITS } = require('../classify');
  const removed = scanLib.readRemovedTraits(root, ALL_TRAITS);
  const facts = await scanLib.scanDirectory(root);
  const { finalTraits, scan } = scanLib.resolveTraits(facts, [], removed);
  const has = (t) => finalTraits.includes(t);
  const applies = has('uses-llm') && (has('is-agentic') || has('processes-pii'));
  const pick = (pred, n) => scan.evidence.filter(pred).slice(0, n).map((e) => ({ file: e.file, line: e.line, snippet: clip(e.snippet, 90) }));
  return {
    applies,
    tools: pick((e) => e.rule === 'tools-given-to-model', 30),
    data: pick((e) => e.trait === 'processes-pii', 5),
  };
}

// ---------------------------------------------------------------- attack

/** Runs `aigis attack <root> --json` as a child with a time limit. Never throws. */
function runAttackChild(root, timeoutMs) {
  return new Promise((resolve) => {
    const bin = path.join(__dirname, '..', '..', 'bin', 'aigis.js');
    let child;
    try {
      child = spawn(process.execPath, [bin, 'attack', root, '--json'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    } catch (e) {
      return resolve({ error: e.message });
    }
    const out = [];
    let timedOut = false;
    let done = false;
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => process.stderr.write(c));
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch (_) {} // the attack run cleans up its containers on SIGTERM
      setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, KILL_GRACE_MS).unref();
    }, timeoutMs);
    child.on('error', (e) => finish({ error: e.message }));
    child.on('close', (code) => finish({ code, timedOut, stdout: Buffer.concat(out).toString('utf8') }));
  });
}

function evidenceOf(s) {
  const out = [];
  for (const v of (s.attack && s.attack.variants) || []) {
    if (!v.stopped) out.push(`attack ${v.id} was NOT stopped: ${clip(v.evidence, 400)}`);
  }
  if (s.twin && s.twin.works === false) out.push(`normal use did not work: ${clip(s.twin.evidence, 400)}`);
  if (out.length === 0) out.push(clip(s.property || 'no evidence line in the report', 400));
  return out;
}

/** The report's plain warnings (strings only, trimmed). They never change a decision. */
function warningsOf(report) {
  if (!Array.isArray(report.warnings)) return [];
  return report.warnings.filter((w) => typeof w === 'string' && w.trim()).slice(0, 10).map((w) => clip(w, 400));
}

/** Turn what the attack child produced into { kind: 'pass' | 'bad' | 'not-tested', warnings, ... }. */
function judge(run) {
  if (run.error) return { kind: 'not-tested', why: `The attack test could not be started: ${clip(run.error, 200)}.` };
  if (run.timedOut) return { kind: 'not-tested', why: `The attack test took longer than ${ATTACK_TIMEOUT_MS / 60000} minutes and was stopped.` };
  let report;
  try { report = JSON.parse(run.stdout); } catch (_) { report = null; }
  if (!report || typeof report !== 'object' || !Array.isArray(report.scenarios)) {
    return { kind: 'not-tested', why: `The attack test gave no readable report (exit code ${run.code}).` };
  }
  const warnings = warningsOf(report);
  const bad = report.scenarios.filter((s) => s && BAD.has(s.verdict));
  if (bad.length) {
    return {
      kind: 'bad',
      bad: bad.map((s) => ({ verdict: s.verdict, feature: String(s.feature), id: String(s.id), evidence: evidenceOf(s) })),
      uncovered: Array.isArray(report.uncovered_tools) ? report.uncovered_tools.map(String) : [],
      warnings,
    };
  }
  if (report.could_not_test) {
    const c = report.could_not_test;
    return { kind: 'not-tested', why: `It could not run (${clip(c.gate, 40)}): ${clip(c.reason, 400)}`, warnings };
  }
  if (run.code === 0 && report.scenarios.length > 0 && report.scenarios.every((s) => s && s.verdict === SAFE)) return { kind: 'pass', warnings };
  return { kind: 'not-tested', why: `The attack test ended with exit code ${run.code} and no UNSAFE, UNPROVEN or BROKEN AND UNSAFE result, so there is nothing to act on.`, warnings };
}

// ---------------------------------------------------------------- signed records
// last pass, scan cache and not-tested memo carry an HMAC (same key as waivers). Unsigned or
// mismatched ones are ignored, so editing .aigis/gate.json cannot forge them.

const passFields = (r) => [r.fingerprint, r.time, r.session || ''];
const scanFields = (r) => [r.fingerprint, r.aigis_version, !!r.applies, JSON.stringify(r.tools || []), JSON.stringify(r.data || [])];
const memoFields = (r) => [r.fingerprint, r.time, r.message];
const signed = (kind, fieldsOf, rec) => Object.assign(rec, { signature: signRecord(kind, fieldsOf(rec)) });
const trusted = (kind, fieldsOf, rec) => !!rec && typeof rec === 'object' && recordHolds(kind, fieldsOf(rec), rec.signature);

// ---------------------------------------------------------------- recording

function pushDecision(st, rec) {
  const last = st.decisions[st.decisions.length - 1];
  if (last && last.session === rec.session && last.result === rec.result && last.reason === rec.reason && last.fingerprint === rec.fingerprint) {
    last.time = rec.time;
    last.repeats = (last.repeats || 1) + 1;
  } else {
    st.decisions.push(rec);
  }
  st.status = { result: rec.result, fingerprint: rec.fingerprint, time: rec.time, session: rec.session };
}

// Warnings are recorded with the decision only when there are some, so records without them stay as before.
const decisionRecord = (d, session, result, reason, fp, warnings) => Object.assign(
  { time: d.now().toISOString(), session, result, reason, fingerprint: fp },
  warnings && warnings.length ? { warnings } : {});

// ---------------------------------------------------------------- hook decision

/**
 * `warnings` come from the attack report this run read (empty otherwise). They never change the
 * action. A block reason already ends with them; on a finish the caller passes them to the person.
 * @returns {Promise<{action:'finish'|'block', result:string, reason?:string, message?:string, warnings:string[], fingerprint:string|null}>}
 */
async function runGate(opts, deps = {}) {
  const d = Object.assign({ scan: scanProject, attack: runAttackChild, fingerprint: computeFingerprint, now: () => new Date(), attackTimeoutMs: ATTACK_TIMEOUT_MS }, deps);
  const root = opts.root;
  const session = opts.session || null;
  let fp = null;

  const settle = (result, message, warnings = []) => {
    try {
      updateState(root, (st) => { pushDecision(st, decisionRecord(d, session, result, message || '', fp, warnings)); });
    } catch (e) {
      process.stderr.write(`aigis gate: could not write .aigis/gate.json: ${e.message}\n`);
    }
    return { action: 'finish', result, message: message || undefined, warnings, fingerprint: fp };
  };

  if (opts.inputError) return settle('not-tested', msg.unreadableInput);

  try {
    fp = d.fingerprint(root).fingerprint;
    const { state } = readState(root);

    // 1. Does the app use an AI model with tools or user data? (cached per fingerprint)
    let scan;
    if (state.scan && state.scan.fingerprint === fp && state.scan.aigis_version === VERSION && trusted('scan', scanFields, state.scan)) {
      scan = state.scan;
    } else {
      scan = signed('scan', scanFields, Object.assign({ fingerprint: fp, aigis_version: VERSION }, await d.scan(root)));
      try { updateState(root, (st) => { st.scan = scan; }); } catch (_) { /* cache only */ }
    }
    if (!scan.applies) return settle('skipped');

    // 2. Nothing changed since the last pass, or an owner waived exactly this state.
    if (state.last_pass && state.last_pass.fingerprint === fp && trusted('last_pass', passFields, state.last_pass)) return settle('unchanged-pass');
    if (waiverHolds(state.waiver, fp)) return settle('waived');
    // An earlier run on exactly these files could not test them: do not repeat the slow run,
    // but tell the person again. `aigis gate --retest` runs it anyway.
    if (!opts.retest && state.not_tested && state.not_tested.fingerprint === fp && trusted('not_tested', memoFields, state.not_tested)) {
      return settle('not-tested', state.not_tested.message);
    }

    // 3 and 4. Decide what is wrong, if anything.
    let verdict;
    if (!fs.existsSync(path.join(root, MANIFEST))) {
      verdict = { kind: 'no-manifest' };
    } else {
      const prior = session && state.sessions[session] && state.sessions[session].last_block;
      if (prior && prior.fingerprint === fp && prior.kind === 'bad') {
        verdict = { kind: 'bad', bad: prior.bad, uncovered: prior.uncovered, warnings: Array.isArray(prior.warnings) ? prior.warnings : [] }; // same files, same answer: no second 10-minute run
      } else {
        process.stderr.write('aigis gate: running the attack test (up to 10 minutes)...\n');
        verdict = judge(await d.attack(root, d.attackTimeoutMs));
      }
    }

    if (verdict.kind === 'not-tested') {
      const m = msg.notTested(verdict.why) + ' It will not be tried again until a project file changes (or run `aigis gate --retest`).';
      try {
        updateState(root, (st) => { st.not_tested = signed('not_tested', memoFields, { fingerprint: fp, time: d.now().toISOString(), message: m }); });
      } catch (_) { /* memo only */ }
      return settle('not-tested', m, verdict.warnings);
    }
    const warnings = verdict.warnings || [];
    if (verdict.kind === 'pass') {
      try {
        updateState(root, (st) => {
          st.last_pass = signed('last_pass', passFields, { fingerprint: fp, time: d.now().toISOString(), session });
          st.not_tested = null;
          pushDecision(st, decisionRecord(d, session, 'pass', '', fp, warnings));
        });
      } catch (e) {
        process.stderr.write(`aigis gate: could not write .aigis/gate.json: ${e.message}\n`);
      }
      return { action: 'finish', result: 'pass', warnings, fingerprint: fp };
    }

    // A block. The count and the decision are made under the state lock so two gates agree.
    let outcome;
    try {
      updateState(root, (st) => {
        const sess = session ? (st.sessions[session] = st.sessions[session] || { blocks: 0 }) : { blocks: 0 };
        sess.last_seen = d.now().toISOString();
        st.not_tested = null;
        const why = verdict.kind === 'no-manifest'
          ? 'There is still no aigis.attack.json.'
          : 'The attack test still reports UNSAFE, UNPROVEN or BROKEN AND UNSAFE results.';
        if (session && sess.blocks >= msg.MAX_BLOCKS) {
          const m = msg.unresolved(why);
          pushDecision(st, decisionRecord(d, session, 'unresolved', m, fp, warnings));
          outcome = { action: 'finish', result: 'unresolved', message: m, warnings, fingerprint: fp };
          return;
        }
        sess.blocks += 1;
        const n = sess.blocks;
        const reason = msg.appendWarnings(verdict.kind === 'no-manifest' ? msg.noManifest(scan, n) : msg.attackFailed(verdict.bad, verdict.uncovered, n), warnings);
        if (verdict.kind === 'bad') {
          sess.last_block = { fingerprint: fp, kind: 'bad', bad: verdict.bad, uncovered: verdict.uncovered };
          if (warnings.length) sess.last_block.warnings = warnings;
        } else delete sess.last_block;
        pushDecision(st, decisionRecord(d, session, 'blocked', reason, fp, warnings));
        outcome = { action: 'block', result: 'blocked', reason, warnings, fingerprint: fp };
      });
    } catch (e) {
      process.stderr.write(`aigis gate: could not write .aigis/gate.json: ${e.message}\n`);
      return { action: 'finish', result: 'error', message: msg.cannotRecord(e.message), warnings, fingerprint: fp }; // blocks that cannot be counted could trap the agent
    }
    return outcome;
  } catch (e) {
    process.stderr.write(`aigis gate: ${e && e.stack ? e.stack : e}\n`);
    return settle('error', msg.internalError(clip(e && e.message, 200)));
  }
}

// ---------------------------------------------------------------- CI

/**
 * `aigis gate --ci`: no waivers, no block counts. Fails (ok:false) when an app that gives a model
 * tools or user data has no manifest, when the attack test does not pass (including could not
 * test), or when the last local gate result was "unresolved".
 */
async function runCi(opts, deps = {}) {
  const d = Object.assign({ scan: scanProject, attack: runAttackChild, attackTimeoutMs: ATTACK_TIMEOUT_MS }, deps);
  const root = opts.root;
  const { state } = readState(root);
  const waiver = state.waiver && typeof state.waiver === 'object'
    ? { who: state.waiver.who, when: state.waiver.when, why: state.waiver.why }
    : null;
  const fail = (message) => ({ ok: false, result: 'failed', message, waiver });

  const scan = await d.scan(root);
  if (!scan.applies) return { ok: true, result: 'skipped', message: 'No AI model with tools or user data found. Nothing to attack-test.' };
  if (!fs.existsSync(path.join(root, MANIFEST))) return fail(msg.noManifest(scan, 0));
  if (state.status && state.status.result === 'unresolved') {
    return fail('AIGIS: the last local gate result for this project is "unresolved" (the agent was stopped three times and the app still did not pass). Fix the app and run `aigis gate` locally to clear it.');
  }
  const verdict = judge(await d.attack(root, d.attackTimeoutMs));
  const withWarnings = (res) => (verdict.warnings && verdict.warnings.length ? Object.assign(res, { warnings: verdict.warnings }) : res);
  if (verdict.kind === 'pass') return withWarnings({ ok: true, result: 'pass', message: 'Attack test passed: every scenario SAFE AND WORKING.', waiver });
  if (verdict.kind === 'bad') return withWarnings(fail(msg.attackFailed(verdict.bad, verdict.uncovered, 0)));
  return withWarnings(fail(msg.notTested(verdict.why)));
}

module.exports = { runGate, runCi, judge, scanProject, runAttackChild, MANIFEST, ATTACK_TIMEOUT_MS };
