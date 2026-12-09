'use strict';
// `aigis gate`: stdin/stdout/exit-code handling around runGate. Stdout carries exactly one JSON
// object; everything else goes to stderr. Never exits 2 (a known Claude Code bug ignores an
// exit-2 block): a block is {"decision":"block","reason":...} on stdout with exit 0.

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { runGate, runCi } = require('./index');
const { fingerprint } = require('./fingerprint');
const { updateState } = require('./state');
const { makeWaiver } = require('./waiver');
const msg = require('./messages');

const HOOK_AGENTS = ['claude-code', 'codex'];

function readStdin(timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve(null);
    const chunks = [];
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; clearTimeout(t); process.stdin.pause(); resolve(v); };
    const t = setTimeout(() => done(Buffer.concat(chunks).toString('utf8')), timeoutMs);
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => done(Buffer.concat(chunks).toString('utf8')));
  });
}

/** Parse hook input. { input, inputError }. Empty input is fine (a manual run). */
function parseInput(text) {
  if (text === null || text.trim() === '') return { input: null, inputError: false };
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return { input: v, inputError: false };
  } catch (_) {
    return { input: null, inputError: true };
  }
}

/** Nearest folder at or above `start` that looks like a project root for an agent hook. */
function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.claude', 'settings.json')) || fs.existsSync(path.join(dir, '.codex', 'hooks.json')) ||
        fs.existsSync(path.join(dir, 'aigis.attack.json')) || fs.existsSync(path.join(dir, '.aigis', 'gate.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}

function emit(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

/**
 * The JSON a hook expects. Finish: {} or {systemMessage}.
 * Block, Claude Code: hookSpecificOutput.additionalContext. The agent keeps working, with the same
 * loop protections as decision:block, but Claude Code shows it as "Stop hook feedback" and not as a
 * hook error (decision:block raises a "stop hook problem" notice). Checked on Claude Code 2.1.334.
 * Block, anything else (Codex, manual runs): {"decision":"block","reason":...}.
 */
function hookOutput(o, agent) {
  if (o.action === 'block') {
    if (agent === 'claude-code') return { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: o.reason } };
    return { decision: 'block', reason: o.reason };
  }
  return o.message ? { systemMessage: o.message } : {};
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    rl.question(question, (a) => { rl.close(); resolve(a); });
  });
}

/** `aigis gate --waive "<reason>"`. Interactive terminal only. Returns the exit code. */
async function waive(root, reason, deps = {}) {
  const isTTY = deps.isTTY !== undefined ? deps.isTTY : !!(process.stdin.isTTY && process.stdout.isTTY);
  const prompt = deps.ask || ask;
  const refuse = (error) => { process.stderr.write(`aigis gate --waive: ${error}\n`); emit({ waived: false, error }); return 1; };
  if (!isTTY) return refuse('a waiver can only be made by a person in an interactive terminal (standard input and output must both be a terminal). Nothing was changed.');
  if (!reason || !reason.trim()) return refuse('a waiver needs a reason.');
  const project = path.basename(path.resolve(root));
  const typed = String(await prompt(`This waives the AIGIS gate for the project's current files. Type the project folder name (${project}) to confirm: `)).trim();
  if (typed !== project) return refuse('the folder name did not match. Nothing was changed.');
  let fp;
  let waiver;
  try {
    fp = fingerprint(root).fingerprint;
    waiver = makeWaiver({ who: os.userInfo().username, why: reason.trim(), fingerprint: fp, project });
    updateState(root, (st) => {
      st.waiver = waiver;
      st.decisions.push({ time: waiver.when, session: null, result: 'waiver-created', reason: waiver.why, fingerprint: fp });
    });
  } catch (e) {
    return refuse(`could not record the waiver: ${e.message}`);
  }
  process.stderr.write('Waiver recorded. It holds only while the project files stay exactly as they are now.\n');
  emit({ waived: true, who: waiver.who, when: waiver.when, why: waiver.why, fingerprint: fp });
  return 0;
}

/** Entry point from bin/aigis.js. Returns the process exit code. */
async function main(dirArg, opts) {
  try {
    if (opts.waive !== undefined) {
      return await waive(path.resolve(dirArg || '.'), opts.waive);
    }
    if (opts.hook !== undefined && !HOOK_AGENTS.includes(opts.hook)) {
      process.stderr.write(`aigis gate: --hook must be one of: ${HOOK_AGENTS.join(', ')}.\n`);
      emit({});
      return 0;
    }
    if (opts.ci) {
      const res = await runCi({ root: path.resolve(dirArg || '.') });
      process.stderr.write(res.message + '\n');
      if (!res.ok && res.waiver) {
        process.stderr.write(`A waiver is recorded in .aigis/gate.json (by ${res.waiver.who}, ${res.waiver.when}). CI does not accept waivers. Reason given: ${res.waiver.why}\n`);
      }
      emit(res);
      return res.ok ? 0 : 1;
    }

    const { input, inputError } = parseInput(await readStdin());
    let start = dirArg;
    if (!start && opts.hook === 'claude-code' && process.env.CLAUDE_PROJECT_DIR) start = process.env.CLAUDE_PROJECT_DIR;
    const root = dirArg ? path.resolve(dirArg) : findRoot(start || (input && typeof input.cwd === 'string' && input.cwd) || process.cwd());
    const session = input && typeof input.session_id === 'string' && input.session_id ? input.session_id : null;
    const out = await runGate({ root, input, inputError, session, retest: !!opts.retest });
    const body = hookOutput(out, opts.hook);
    // Without --hook (a person running it) the answer also says what happened.
    emit(opts.hook ? body : Object.assign(body, { aigis: { result: out.result, fingerprint: out.fingerprint } }));
    return 0;
  } catch (e) {
    process.stderr.write(`aigis gate: ${e && e.stack ? e.stack : e}\n`);
    if (opts.ci) { emit({ ok: false, result: 'error', message: String(e && e.message) }); return 1; }
    emit(opts.waive !== undefined ? { waived: false, error: String(e && e.message) } : { systemMessage: msg.internalError(String(e && e.message)) });
    return opts.waive !== undefined ? 1 : 0;
  }
}

module.exports = { main, waive, parseInput, hookOutput, findRoot, readStdin };
