'use strict';
// .aigis/gate.json: every gate decision, the last passing fingerprint, per-session block
// counts and the signed waiver. Writes are atomic (temp file + rename) and read-modify-write
// happens under a short directory lock, so two gates running at once do not lose each other's
// records.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_DECISIONS = 500;
const MAX_SESSIONS = 50;
const LOCK_WAIT_MS = 10000;
const LOCK_STALE_MS = 30000;

const statePath = (root) => path.join(root, '.aigis', 'gate.json');
const lockPath = (root) => path.join(root, '.aigis', 'gate.lock');

function emptyState() {
  return { version: 1, status: null, last_pass: null, not_tested: null, waiver: null, scan: null, sessions: {}, decisions: [] };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Read the state. { state, corrupt } where corrupt is true when the file exists but is not usable. */
function readState(root) {
  let raw;
  try { raw = fs.readFileSync(statePath(root), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { state: emptyState(), corrupt: false };
    throw e;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    const s = Object.assign(emptyState(), parsed);
    if (!Array.isArray(s.decisions)) s.decisions = [];
    if (s.sessions === null || typeof s.sessions !== 'object' || Array.isArray(s.sessions)) s.sessions = {};
    return { state: s, corrupt: false };
  } catch (e) {
    return { state: emptyState(), corrupt: true };
  }
}

function writeAtomic(root, state) {
  const file = statePath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o644);
  try {
    fs.writeSync(fd, JSON.stringify(state, null, 2) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
}

function withLock(root, fn) {
  fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
  const lock = lockPath(root);
  const start = Date.now();
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch (_) { continue; }
      if (age > LOCK_STALE_MS || Date.now() - start > LOCK_WAIT_MS) {
        try { fs.rmdirSync(lock); } catch (_) {}
        continue;
      }
      sleep(25);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch (_) {} }
}

/**
 * Locked read-modify-write. `mutate(state, info)` edits the state in place (or returns a new one).
 * A file that exists but cannot be parsed is moved aside (never deleted) and the run starts fresh.
 */
function updateState(root, mutate) {
  return withLock(root, () => {
    const { state, corrupt } = readState(root);
    if (corrupt) {
      try { fs.renameSync(statePath(root), `${statePath(root)}.corrupt-${Date.now()}`); } catch (_) {}
    }
    const next = mutate(state, { corrupt }) || state;
    next.decisions = next.decisions.slice(-MAX_DECISIONS);
    const ids = Object.keys(next.sessions);
    if (ids.length > MAX_SESSIONS) {
      ids.sort((a, b) => String(next.sessions[a].last_seen || '').localeCompare(String(next.sessions[b].last_seen || '')));
      for (const id of ids.slice(0, ids.length - MAX_SESSIONS)) delete next.sessions[id];
    }
    writeAtomic(root, next);
    return next;
  });
}

module.exports = { readState, updateState, emptyState, statePath, writeAtomic, MAX_DECISIONS };
