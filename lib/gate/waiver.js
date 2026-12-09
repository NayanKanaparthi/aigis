'use strict';
// Owner waivers. A waiver is signed (HMAC-SHA256) with a key kept outside the project, so
// editing .aigis/gate.json cannot forge one. Honest limit: a coding agent running as the same
// user on the same machine could read the key; the terminal requirement and CI are what stop
// that in practice.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const keyFile = () => path.join(os.homedir(), '.config', 'aigis', 'waiver-key');

/** Read the key, creating it (owner-only) when `create` is true. Returns a string or null. */
function loadKey({ create = false } = {}) {
  const file = keyFile();
  try {
    const k = fs.readFileSync(file, 'utf8').trim();
    if (k) return k;
  } catch (e) {
    if (e.code !== 'ENOENT') return null;
  }
  if (!create) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fresh = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(file, fresh + '\n', { flag: 'wx', mode: 0o600 });
    return fresh;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    return fs.readFileSync(file, 'utf8').trim() || null;
  }
}

const payload = (w) => JSON.stringify([w.who, w.when, w.why, w.fingerprint, w.project]);
const sign = (key, w) => crypto.createHmac('sha256', key).update(payload(w)).digest('hex');

function makeWaiver({ who, why, fingerprint, project, now = new Date() }) {
  const key = loadKey({ create: true });
  if (!key) throw new Error('could not create the signing key');
  const w = { who, when: now.toISOString(), why, fingerprint, project };
  w.signature = sign(key, w);
  return w;
}

/** True only when the waiver is complete, its signature matches, and it was made for `fingerprint`. */
function waiverHolds(w, fingerprint) {
  if (!w || typeof w !== 'object') return false;
  for (const k of ['who', 'when', 'why', 'fingerprint', 'project', 'signature']) {
    if (typeof w[k] !== 'string' || !w[k]) return false;
  }
  if (w.fingerprint !== fingerprint) return false;
  const key = loadKey();
  if (!key) return false;
  const want = Buffer.from(sign(key, w), 'hex');
  const got = Buffer.from(w.signature, 'hex');
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// Same key and method for the other records the gate trusts later (last pass, scan cache,
// not-tested memo): without a matching signature they are ignored, so editing .aigis/gate.json
// cannot forge them. Same honest limit as waivers.
function signRecord(kind, fields) {
  let key = null;
  try { key = loadKey({ create: true }); } catch (_) { key = null; }
  if (!key) return null; // unsigned records are never trusted
  return crypto.createHmac('sha256', key).update(JSON.stringify([kind, ...fields])).digest('hex');
}

function recordHolds(kind, fields, signature) {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const key = loadKey();
  if (!key) return false;
  const want = crypto.createHmac('sha256', key).update(JSON.stringify([kind, ...fields])).digest();
  return crypto.timingSafeEqual(want, Buffer.from(signature, 'hex'));
}

module.exports = { makeWaiver, waiverHolds, signRecord, recordHolds, loadKey, keyFile };
