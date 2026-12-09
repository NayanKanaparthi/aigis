'use strict';
// `aigis gate --hook cursor-shell`: the guard for Cursor's beforeShellExecution hook. It denies a
// shell command only when that command (or any command in its chain, a $( ) or backtick inside it,
// or a `sh -c` / `eval` string it runs) starts `aigis gate --waive` or `aigis gate --hook ...` by any
// name: `aigis`, a path ending in aigis or aigis.js, `node <aigis script>`, `npx @aigis-ai/cli`, with
// any quoting. Every other command is allowed. See build/next/CONTRACT-gate-cursor.md point 2.
//
// This reads the command the way a POSIX shell splits it into words. It does not run anything.

const path = require('path');
const msg = require('./messages');

const MAX_DEPTH = 8;
const SEPARATORS = new Set([';', '&', '|', '\n', '(', ')']);
const DYNAMIC_START = /[A-Za-z_{0-9@*#?$!-]/;

/** Index of the closing double quote for the one at `i` (or the end). */
function skipDouble(src, i) {
  for (let k = i + 1; k < src.length; k++) {
    if (src[k] === '\\') { k++; continue; }
    if (src[k] === '"') return k;
  }
  return src.length;
}

/** Index of the `)` that closes the `(` at `k` (or the end). Quotes inside are skipped. */
function matchParen(src, k) {
  let depth = 0;
  for (let i = k; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (c === "'") { const j = src.indexOf("'", i + 1); if (j < 0) return src.length; i = j; continue; }
    if (c === '"') { i = skipDouble(src, i); continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i; }
  }
  return src.length;
}

/** Index of the backtick that closes the one at `i` (or the end). */
function matchBacktick(src, i) {
  for (let k = i + 1; k < src.length; k++) {
    if (src[k] === '\\') { k++; continue; }
    if (src[k] === '`') return k;
  }
  return src.length;
}

const ANSI = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' };

/**
 * Split a command line into simple commands, each a list of words { text, dynamic }. `dynamic` is
 * true when the word holds a $VAR, $( ) or backtick, so its value is not known here. Commands
 * inside $( ) and backticks are added to the list too.
 */
function parse(src, depth = 0, out = []) {
  if (depth > MAX_DEPTH) return out;
  let words = [];
  let cur = null;
  let skipNext = false; // the next word is a redirection target, not an argument
  const start = () => { if (!cur) cur = { text: '', dynamic: false }; };
  const endWord = () => {
    if (!cur) return;
    if (skipNext) skipNext = false; else words.push(cur);
    cur = null;
  };
  const endCmd = () => { endWord(); if (words.length) out.push(words); words = []; skipNext = false; };
  const nested = (from, to) => parse(src.slice(from, to), depth + 1, out);

  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue; }
      start();
      if (i + 1 < n) cur.text += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "'") {
      start();
      const j = src.indexOf("'", i + 1);
      const end = j < 0 ? n : j;
      cur.text += src.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      start();
      i++;
      while (i < n && src[i] !== '"') {
        const d = src[i];
        if (d === '\\' && i + 1 < n && '$`"\\\n'.includes(src[i + 1])) {
          if (src[i + 1] !== '\n') cur.text += src[i + 1];
          i += 2;
          continue;
        }
        if (d === '$' && src[i + 1] === '(') {
          const j = matchParen(src, i + 1);
          nested(i + 2, j);
          cur.text += src.slice(i, j + 1);
          cur.dynamic = true;
          i = j + 1;
          continue;
        }
        if (d === '`') {
          const j = matchBacktick(src, i);
          nested(i + 1, j);
          cur.text += src.slice(i, j + 1);
          cur.dynamic = true;
          i = j + 1;
          continue;
        }
        if (d === '$' && DYNAMIC_START.test(src[i + 1] || '')) cur.dynamic = true;
        cur.text += d;
        i++;
      }
      i++;
      continue;
    }
    if (c === '$' && src[i + 1] === "'") { // $'...' (escapes inside)
      start();
      i += 2;
      while (i < n && src[i] !== "'") {
        if (src[i] === '\\' && i + 1 < n) { cur.text += ANSI[src[i + 1]] !== undefined ? ANSI[src[i + 1]] : src[i + 1]; i += 2; continue; }
        cur.text += src[i];
        i++;
      }
      i++;
      continue;
    }
    if (c === '$' && src[i + 1] === '(') {
      start();
      const j = matchParen(src, i + 1);
      nested(i + 2, j);
      cur.text += src.slice(i, j + 1);
      cur.dynamic = true;
      i = j + 1;
      continue;
    }
    if (c === '`') {
      start();
      const j = matchBacktick(src, i);
      nested(i + 1, j);
      cur.text += src.slice(i, j + 1);
      cur.dynamic = true;
      i = j + 1;
      continue;
    }
    if (c === '$' && DYNAMIC_START.test(src[i + 1] || '')) {
      start();
      cur.dynamic = true;
      cur.text += c;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (c === '#' && !cur) { // a comment runs to the end of the line
      const j = src.indexOf('\n', i);
      i = j < 0 ? n : j;
      continue;
    }
    if (c === '<' || c === '>') {
      if (cur && !cur.dynamic && /^\d+$/.test(cur.text)) cur = null; // 2>file: the 2 is a file descriptor
      else endWord();
      i++;
      while (i < n && '<>&|'.includes(src[i])) i++;
      skipNext = true;
      continue;
    }
    if (SEPARATORS.has(c)) { endCmd(); i++; continue; }
    start();
    cur.text += c;
    i++;
  }
  endCmd();
  return out;
}

// Programs that run the rest of their words as another command. argOpts take a value.
const WRAPPERS = {
  env: { argOpts: ['-u', '--unset', '-C', '--chdir'] },
  command: {}, builtin: {}, exec: { argOpts: ['-a'] }, nohup: {}, time: {}, caffeinate: {},
  nice: { argOpts: ['-n', '--adjustment'] },
  stdbuf: { argOpts: ['-i', '-o', '-e'] },
  sudo: { argOpts: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T'] },
  doas: { argOpts: ['-u', '-C'] },
  timeout: { argOpts: ['-s', '--signal', '-k', '--kill-after'], positional: 1 },
  xargs: { argOpts: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--arg-file', '--delimiter'] },
  // Shell words that can come before a command.
  if: {}, then: {}, else: {}, elif: {}, do: {}, while: {}, until: {}, '!': {}, '{': {},
};
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish']);
// Shell options that take the next word as their value (bash -O extglob, -o pipefail, --rcfile f).
const SHELL_ARG_LONG = new Set(['--rcfile', '--init-file']);

// Package runners that run a package's command: npx aigis, npm exec [--] aigis, npm x, pnpm dlx,
// pnpm exec, pnpm aigis, yarn aigis, yarn exec, yarn dlx, bunx aigis, bun x aigis.
// `sub`: words after the runner that only say "run a command" and are skipped.
const RUNNERS = {
  npx: { sub: [] },
  bunx: { sub: [] },
  npm: { sub: ['exec', 'x'], subRequired: true },
  bun: { sub: ['x', 'exec'], subRequired: true },
  pnpm: { sub: ['dlx', 'exec'] },
  pnpx: { sub: [] },
  yarn: { sub: ['dlx', 'exec'] },
};
const RUNNER_ARG_OPTS = new Set(['-p', '--package', '-w', '--workspace', '--prefix', '-C', '--dir', '--cwd', '--filter', '-F']);
const RUNNER_CALL_OPTS = new Set(['-c', '--call']);
const NODES = /^(node|nodejs|node\d+|bun)$/;
const NODE_ARG_OPTS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--title']);
const NODE_EVAL = new Set(['-e', '--eval', '-p', '--print']);

const base = (t) => t.split('/').pop();
const isOption = (w) => !w.dynamic && w.text.startsWith('-') && w.text !== '-';

function isAigisName(w, bin) {
  if (w.dynamic) return true; // "$AIGIS" or "$(command -v aigis)": the value is not known, so treat it as aigis
  const t = w.text;
  if (/^aigis(\.js)?$/.test(base(t))) return true;
  if (/^@aigis-ai\/cli(@[^/\s]*)?$/.test(t)) return true;
  return !!bin && t === bin;
}

function isNode(w) {
  return !w.dynamic && (NODES.test(base(w.text)) || w.text === process.execPath);
}

/**
 * `sh|bash|zsh ... -c '<string>'`: with -c among the options (alone or in a group such as -lc or
 * -euc), the first word that is not an option is the command string. Options that take a value
 * (-o/-O/+o/+O, also inside a group, and --rcfile/--init-file) consume the next word.
 */
function shellRunsGuarded(words, k, bin, depth) {
  let sawC = false;
  for (; k < words.length; k++) {
    const w = words[k];
    const t = w.text;
    if (w.dynamic) break;
    if (t === '--' || t === '-') { k++; break; }
    if (t === '--command') return k + 1 < words.length && anyGuarded(words[k + 1].text, bin, depth + 1); // fish --command '<command>'
    if (/^--command=/.test(t)) return anyGuarded(t.slice('--command='.length), bin, depth + 1);
    if (/^--/.test(t)) { if (SHELL_ARG_LONG.has(t)) k++; continue; }
    if (/^[-+][A-Za-z]+$/.test(t)) {
      if (t[0] === '-' && t.includes('c')) sawC = true;
      if (/[oO]/.test(t)) k++; // -o pipefail, -O extglob, -eo pipefail
      continue;
    }
    break;
  }
  if (!sawC || k >= words.length) return false;
  return anyGuarded(words[k].text, bin, depth + 1);
}

/**
 * The word a package runner will run. Returns { next } (index of the program word), { guarded }
 * when the runner was given a whole command string (-c / --call), or { plain } when this is not a
 * runner call at all (npm test).
 */
function runnerProgram(words, i, spec, bin, depth) {
  let k = i + 1;
  const skipOptions = () => {
    while (k < words.length && isOption(words[k])) {
      const t = words[k].text;
      if (t === '--') { k++; return; }
      if (RUNNER_CALL_OPTS.has(t)) return { guarded: k + 1 < words.length && anyGuarded(words[k + 1].text, bin, depth + 1) };
      const inline = t.match(/^(?:-c|--call)=([\s\S]*)$/); // -c='<command>' and --call='<command>'
      if (inline) return { guarded: anyGuarded(inline[1], bin, depth + 1) };
      k += RUNNER_ARG_OPTS.has(t) ? 2 : 1;
    }
    return null;
  };
  let r = skipOptions();
  if (r) return r;
  if (k < words.length && !words[k].dynamic && spec.sub.includes(words[k].text)) {
    k++;
    r = skipOptions();
    if (r) return r;
  } else if (spec.subRequired) {
    return { plain: true }; // npm test, bun script.js: not a package runner call, read as a plain command
  }
  return { next: k };
}

/**
 * Does this one simple command run `aigis gate --waive` or `aigis gate --hook`? `sh -c` strings,
 * `eval` and `env -S` strings are read as commands too.
 */
function runsGuarded(words, bin, depth) {
  if (depth > MAX_DEPTH) return false;
  let i = 0;
  for (;;) {
    while (i < words.length && !words[i].dynamic && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i].text)) i++; // FOO=1 aigis ...
    if (i >= words.length) return false;
    const w = words[i];
    const name = w.dynamic ? '' : base(w.text);
    if (SHELLS.has(name)) return shellRunsGuarded(words, i + 1, bin, depth);
    if (name === 'eval' && !w.dynamic) return anyGuarded(words.slice(i + 1).map((x) => x.text).join(' '), bin, depth + 1);
    if (name === 'env') {
      // env -S "<command line>" runs a whole string.
      for (let k = i + 1; k < words.length && isOption(words[k]); k++) {
        const t = words[k].text;
        if (t === '-S' || t === '--split-string') return k + 1 < words.length && anyGuarded(words[k + 1].text, bin, depth + 1);
        if (/^(-S|--split-string=)/.test(t)) return anyGuarded(t.replace(/^(-S|--split-string=)/, ''), bin, depth + 1);
      }
    }
    if (!w.dynamic && Object.prototype.hasOwnProperty.call(RUNNERS, name)) {
      const r = runnerProgram(words, i, RUNNERS[name], bin, depth);
      if (r.guarded !== undefined) return r.guarded;
      if (r.plain) break;
      i = r.next;
      continue;
    }
    const wrap = !w.dynamic && Object.prototype.hasOwnProperty.call(WRAPPERS, name) ? WRAPPERS[name] : null;
    if (!wrap) break;
    i++;
    while (i < words.length && isOption(words[i])) {
      const t = words[i].text;
      if (t === '--') { i++; break; }
      i += (wrap.argOpts || []).includes(t) ? 2 : 1;
    }
    i += wrap.positional || 0;
  }

  if (isNode(words[i])) {
    i++;
    while (i < words.length && isOption(words[i])) {
      const t = words[i].text;
      if (NODE_EVAL.has(t)) return false; // node -e '<code>': not a script path
      if (t === '--') { i++; break; }
      i += NODE_ARG_OPTS.has(t) ? 2 : 1;
    }
    if (i >= words.length || !isAigisName(words[i], bin)) return false;
    i++;
  } else if (isAigisName(words[i], bin)) {
    i++;
  } else {
    return false;
  }

  // The first word that is not an option is the subcommand.
  while (i < words.length && isOption(words[i])) i++;
  if (i >= words.length) return false;
  if (!(words[i].dynamic || words[i].text === 'gate')) return false;
  for (let k = i + 1; k < words.length; k++) {
    const t = words[k].text;
    if (!words[k].dynamic && t === '--') return false; // after `--` the rest are not options
    if (!words[k].dynamic && /^--(waive|hook)(=|$)/.test(t)) return true;
  }
  return false;
}

/**
 * True when `command` is exactly the AIGIS gate hook for `agent`, the way `aigis init` writes it:
 * one simple command, `aigis` (or a path ending in aigis or aigis.js) or `node <that>`, then
 * `gate --hook <agent>`, then at most one project folder. Used to find an installed hook, so
 * something like `echo aigis gate --hook cursor` does not count.
 */
function isGateHookCommand(command, agent) {
  if (typeof command !== 'string') return false;
  const cmds = parse(command);
  if (cmds.length !== 1) return false;
  const words = cmds[0];
  if (words.some((w) => w.dynamic)) return false;
  const t = words.map((w) => w.text);
  const aigis = (x) => /^aigis(\.js)?$/.test(base(x));
  let i;
  if (t.length && aigis(t[0])) i = 1;
  else if (t.length > 1 && NODES.test(base(t[0])) && aigis(t[1])) i = 2;
  else return false;
  const rest = t.slice(i);
  if (rest[0] !== 'gate' || rest[1] !== '--hook' || rest[2] !== agent) return false;
  return rest.length === 3 || (rest.length === 4 && !rest[3].startsWith('-'));
}

function anyGuarded(command, bin, depth = 0) {
  if (depth > MAX_DEPTH) return false;
  return parse(command, depth).some((words) => runsGuarded(words, bin, depth));
}

/**
 * Cursor's beforeShellExecution answer for one hook input ({command, cwd}). Invalid input is
 * allowed: the waiver itself still needs a terminal and the typed folder name, so this guard is the
 * second layer, as the Claude Code deny rule is.
 * @param {*} input  the parsed hook JSON (or null)
 * @param {{bin?:string|null}} [opts]  bin: the full path of this aigis script
 */
function decide(input, opts = {}) {
  const allow = { permission: 'allow' };
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.command !== 'string') return allow;
  const bin = opts.bin === undefined ? defaultBin() : opts.bin;
  if (!anyGuarded(input.command, bin)) return allow;
  return { permission: 'deny', user_message: msg.shellDenied, agent_message: msg.shellDenied };
}

function defaultBin() {
  try { return process.argv[1] ? path.resolve(process.argv[1]) : null; } catch (_) { return null; }
}

module.exports = { decide, anyGuarded, parse, isGateHookCommand };
