'use strict';
// Fingerprint of every project file that can change how the app behaves.
// Included: source, prompts, configuration, dependency manifests and lock files, build and
// container files, aigis.attack.json (everything not excluded below, hidden FILES included).
// Excluded: version-control, installed-dependency, cache and build-output folders (the same
// SKIP_DIRS the code reader skips), every hidden folder (.git, .aigis, .claude, ...), and a few
// file kinds that are produced by running things, not written by people.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SKIP_DIRS } = require('../auto-verify');

const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const IGNORED_EXTS = new Set(['.log', '.pyc', '.pyo', '.sqlite', '.sqlite3', '.db', '.tsbuildinfo']);

const byteCompare = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

function hashFile(abs) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function listProjectFiles(root) {
  const out = [];
  (function walk(dir, rel) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => byteCompare(a.name, b.name));
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(path.join(dir, e.name), relPath);
      } else if (e.isFile()) { // symlinks are not followed: they could point outside the project
        if (IGNORED_FILES.has(e.name) || IGNORED_EXTS.has(path.extname(e.name).toLowerCase())) continue;
        out.push(relPath);
      }
    }
  })(root, '');
  return out.sort(byteCompare);
}

/** { fingerprint: <hex sha256>, files: <count> } */
function fingerprint(root) {
  const files = listProjectFiles(root);
  const h = crypto.createHash('sha256');
  for (const rel of files) {
    h.update(`${rel}\0${hashFile(path.join(root, rel))}\n`);
  }
  return { fingerprint: h.digest('hex'), files: files.length };
}

module.exports = { fingerprint, listProjectFiles };
