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
const shellGuard = require('./shell');

const HOOK_AGENTS = ['claude-code', 'codex', 'cursor', 'cursor-shell'];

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

const ROOT_MARKERS = [['.claude', 'settings.json'], ['.codex', 'hooks.json'], ['.cursor', 'hooks.json'], ['aigis.attack.json'], ['.aigis', 'gate.json']];

/** Nearest folder at or above `start` that holds a project marker, or null. */
function findMarkedRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (ROOT_MARKERS.some((m) => fs.existsSync(path.join(dir, ...m)))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Nearest folder at or above `start` that looks like a project root for an agent hook (else `start`). */
function findRoot(start) {
  return findMarkedRoot(start) || path.resolve(start);
}

/** True when `dir/.cursor/hooks.json` holds an AIGIS stop hook. */
function hasAigisCursorHook(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'hooks.json'), 'utf8'));
    const stop = j && j.hooks && j.hooks.stop;
    return Array.isArray(stop) && stop.some((h) => h && shellGuard.isGateHookCommand(h.command, 'cursor'));
  } catch (_) {
    return false;
  }
}

/**
 * The project for Cursor's stop hook: a folder on the command line; else the current folder when a
 * project marker is found at or above it (Cursor runs project hooks from the project root); else the
 * workspace_roots entry that holds an AIGIS hook in .cursor/hooks.json (never simply the first one);
 * else the current folder.
 */
function cursorRoot(dirArg, input, cwd) {
  if (dirArg) return path.resolve(dirArg);
  const marked = findMarkedRoot(cwd);
  if (marked) return marked;
  const roots = input && Array.isArray(input.workspace_roots) ? input.workspace_roots : [];
  for (const r of roots) {
    if (typeof r !== 'string' || !r || !path.isAbsolute(r)) continue;
    if (hasAigisCursorHook(r)) return path.resolve(r);
  }
  return path.resolve(cwd);
}

function emit(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

/** The text for the person on a finish: the gate's message, then any warnings from the attack report. */
function finishText(o) {
  const warnings = o.warnings || [];
  if (o.message) return msg.appendWarnings(o.message, warnings);
  return warnings.length ? warnings.join('\n') : '';
}

/**
 * The JSON a hook expects. Finish: {} or {systemMessage} (Cursor: always {}; its stop hook has no
 * field for the person, so the text goes to stderr and .aigis/gate.json).
 * Block, Cursor: {"followup_message": reason}.
 * Block, Claude Code: hookSpecificOutput.additionalContext. The agent keeps working, with the same
 * loop protections as decision:block, but Claude Code shows it as "Stop hook feedback" and not as a
 * hook error (decision:block raises a "stop hook problem" notice). Checked on Claude Code 2.1.334.
 * Block, anything else (Codex, manual runs): {"decision":"block","reason":...}.
 */
function hookOutput(o, agent) {
  if (o.action === 'block') {
    if (agent === 'claude-code') return { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: o.reason } };
    if (agent === 'cursor') return { followup_message: o.reason };
    return { decision: 'block', reason: o.reason };
  }
  if (agent === 'cursor') return {};
  const text = finishText(o);
  return text ? { systemMessage: text } : {};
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
      if (res.warnings && res.warnings.length) process.stderr.write(res.warnings.join('\n') + '\n');
      if (!res.ok && res.waiver) {
        process.stderr.write(`A waiver is recorded in .aigis/gate.json (by ${res.waiver.who}, ${res.waiver.when}). CI does not accept waivers. Reason given: ${res.waiver.why}\n`);
      }
      emit(res);
      return res.ok ? 0 : 1;
    }

    if (opts.hook === 'cursor-shell') {
      const { input } = parseInput(await readStdin());
      emit(shellGuard.decide(input));
      return 0;
    }
    if (opts.hook === 'cursor') return await cursorStop(dirArg, opts);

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
    // The shell guard fails closed, as Cursor's failClosed does when the hook itself breaks.
    if (opts.hook === 'cursor-shell') { emit({ permission: 'deny', user_message: msg.shellDenied, agent_message: msg.shellDenied }); return 0; }
    if (opts.hook === 'cursor') { emit({}); return 0; }
    if (opts.ci) { emit({ ok: false, result: 'error', message: String(e && e.message) }); return 1; }
    emit(opts.waive !== undefined ? { waived: false, error: String(e && e.message) } : { systemMessage: msg.internalError(String(e && e.message)) });
    return opts.waive !== undefined ? 1 : 0;
  }
}

/**
 * `aigis gate --hook cursor`: Cursor's stop hook. When the agent loop did not complete (the person
 * stopped it, or it failed) it answers {} and records nothing. Cursor always sends JSON, so empty
 * input counts as unreadable. A completed stop without a conversation_id is unreadable too: without
 * a session the 3-block limit could not be counted.
 */
async function cursorStop(dirArg, opts) {
  const text = await readStdin();
  let { input, inputError } = parseInput(text);
  if (!input && !inputError) inputError = true;
  if (input && input.status !== 'completed') {
    emit({});
    return 0;
  }
  if (input && !(typeof input.conversation_id === 'string' && input.conversation_id.trim())) {
    input = null;
    inputError = true;
  }
  const root = cursorRoot(dirArg, input, process.cwd());
  const session = input && typeof input.conversation_id === 'string' && input.conversation_id ? input.conversation_id : null;
  const out = await runGate({ root, input, inputError, session, retest: !!opts.retest });
  if (out.action !== 'block') {
    const note = finishText(out);
    if (note) process.stderr.write(`aigis gate (${out.result}): ${note}\n`);
  }
  emit(hookOutput(out, 'cursor'));
  return 0;
}

module.exports = { main, waive, parseInput, hookOutput, findRoot, findMarkedRoot, cursorRoot, readStdin };
