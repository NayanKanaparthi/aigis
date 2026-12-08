/**
 * Shared helpers for test/scan-*.test.js. Plain Node, no framework.
 * Lives under fixtures/scan so the test runner (which only runs *.test.js) skips it.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const BIN = path.join(ROOT, 'bin', 'aigis.js');
const FIX = __dirname;
const fx = (name) => path.join(FIX, name);
const BENCH = path.join(ROOT, 'build', 'atlas', 'evals', 'l4', 'fixture');

function runCli(args, opts = {}) {
  const r = spawnSync(process.execPath, [opts.bin || BIN, ...args], {
    cwd: opts.cwd || ROOT,
    encoding: 'utf8',
    env: opts.env || process.env,
    timeout: opts.timeout || 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

// Always `--json`; returns { status, stdout, stderr, json } (json is null when stdout is not JSON).
function scanJson(dir, extra = [], opts = {}) {
  const r = runCli(['classify', ...extra, '--scan', dir, '--json'], opts);
  let json = null;
  try { json = JSON.parse(r.stdout); } catch (e) { /* leave null */ }
  return { ...r, json };
}

function mustScan(dir, extra = [], opts = {}) {
  const r = scanJson(dir, extra, opts);
  assert.strictEqual(r.status, 0, `classify --scan ${dir} ${extra.join(' ')} exited ${r.status}\n${r.stdout.slice(0, 600)}\n${r.stderr.slice(0, 600)}`);
  assert.ok(r.json && r.json.scan, `no "scan" key in output for ${dir}\n${r.stdout.slice(0, 600)}`);
  return r.json;
}

// Text mode needs a terminal (classify switches to JSON when stdout is not a TTY).
// We give the child a pseudo-terminal through a tiny python3 helper (python3 -I -c ...).
const PTY_PY = [
  'import os, pty, subprocess, sys',
  'm, s = pty.openpty()',
  'p = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=s, stderr=subprocess.PIPE)',
  'os.close(s)',
  'out = b""',
  'while True:',
  '    try:',
  '        d = os.read(m, 65536)',
  '    except OSError:',
  '        break',
  '    if not d:',
  '        break',
  '    out += d',
  'rc = p.wait()',
  'sys.stderr.buffer.write(p.stderr.read())',
  'sys.stdout.buffer.write(out)',
  'sys.exit(rc)',
].join('\n');
function hasScript() {
  const r = spawnSync('python3', ['-I', '-c', PTY_PY, 'true'], { encoding: 'utf8' });
  return !r.error && r.status === 0;
}
function runText(args, opts = {}) {
  const bin = opts.bin || BIN;
  const r = spawnSync('python3', ['-I', '-c', PTY_PY, process.execPath, bin, ...args], { cwd: opts.cwd || ROOT, encoding: 'utf8', timeout: 120000 });
  const stdout = (r.stdout || '').replace(/\r\n/g, '\n').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  return { status: r.status, stdout, stderr: r.stderr || '', error: r.error };
}

function readLine(dir, rel, line) {
  const text = fs.readFileSync(path.join(dir, rel), 'utf8').split(/\r?\n/);
  return text[line - 1];
}

const RULE_WORDS = {
  'llm-sdk-import': /import|require|from/,
  'tools-given-to-model': /tools|input_schema|name|function|@/,
  'vector-store-import': /import|require|from/,
  'web-route': /\.(get|post|put|patch|delete|route)|@/,
  'personal-data-field': /email|phone|ssn|dob|birth|passport|address|first_?name|last_?name|full_?name/i,
  'financial-field': /card_?number|credit_?card|iban|account_?number|routing_?number|payment|refund|invoice/i,
  'health-field': /diagnosis|patient|medical|prescription|health_?record/i,
  'database-driver': /import|require|from/,
  'outgoing-call': /import|require|from|fetch/,
};

// Every evidence item: has the 5 keys, points at a real line, snippet is that line, <= 160 chars,
// and the line mentions what the rule is about.
function checkEvidence(scan, dir, label) {
  assert.ok(Array.isArray(scan.evidence), `${label}: scan.evidence must be an array`);
  for (const e of scan.evidence) {
    for (const k of ['rule', 'trait', 'file', 'line', 'snippet']) {
      assert.ok(Object.prototype.hasOwnProperty.call(e, k), `${label}: evidence item lacks "${k}": ${JSON.stringify(e)}`);
    }
    assert.ok(typeof e.rule === 'string' && e.rule, `${label}: rule must be a string`);
    assert.ok(e.trait === null || typeof e.trait === 'string', `${label}: trait must be a string or null`);
    assert.ok(Number.isInteger(e.line) && e.line >= 1, `${label}: line must be a positive integer: ${JSON.stringify(e)}`);
    assert.ok(typeof e.snippet === 'string' && e.snippet.length <= 160, `${label}: snippet over 160 chars: ${JSON.stringify(e)}`);
    assert.ok(!path.isAbsolute(e.file), `${label}: file must be relative: ${e.file}`);
    assert.ok(fs.existsSync(path.join(dir, e.file)), `${label}: evidence file does not exist: ${e.file}`);
    const src = readLine(dir, e.file, e.line);
    assert.ok(src !== undefined, `${label}: line ${e.line} is past the end of ${e.file}`);
    const probe = e.snippet.slice(0, 40).trim();
    assert.ok(src.includes(probe), `${label}: ${e.file}:${e.line} is "${src.trim()}" but snippet is "${e.snippet}"`);
    const words = RULE_WORDS[e.rule];
    if (words) assert.ok(words.test(src), `${label}: ${e.file}:${e.line} "${src.trim()}" does not look like rule ${e.rule}`);
  }
}

const finalTraits = (j) => j.traits;
const statusOf = (j, trait) => ((j.scan.traits || []).find((t) => t.trait === trait) || {}).status;
const evidenceFor = (j, rule, file) => j.scan.evidence.filter((e) => e.rule === rule && (!file || e.file === file));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
}
function copyDir(src, dst) {
  fs.cpSync(src, dst, { recursive: true });
}
function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }

// Minimal runner: each test is { name, fn }. Prints PASS/FAIL, exits non-zero on any failure.
async function runTests(file, tests) {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS  ${t.name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${t.name}\n      ${String(e && e.message || e).split('\n').join('\n      ')}`);
    }
  }
  console.log(`\n${file}: ${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
}

module.exports = {
  assert, fs, os, path, spawnSync, ROOT, BIN, FIX, fx, BENCH,
  runCli, scanJson, mustScan, runText, hasScript, readLine, checkEvidence,
  finalTraits, statusOf, evidenceFor, tmpDir, copyDir, rmrf, runTests,
};
