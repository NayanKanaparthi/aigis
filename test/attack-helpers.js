/**
 * Shared helpers for the attack-* tests. Plain Node, no framework.
 * Not a test file itself (does not end in .test.js), so the runner skips it.
 */
const assert = require('assert');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function makeRunner() {
  const tests = [];
  return {
    test(name, fn) { tests.push({ name, fn }); },
    async run() {
      let failed = 0;
      for (const { name, fn } of tests) {
        try { await fn(); console.log(`  ok  ${name}`); }
        catch (e) { failed++; console.error(`  FAIL  ${name}\n    ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n    ')}`); }
      }
      console.log(`\n${tests.length - failed}/${tests.length} passed`);
      process.exit(failed ? 1 : 0);
    },
  };
}

/**
 * The state object handed to createModelServer / createMailRecorder.
 * ASSUMPTION (contract is silent): it carries the same fields the `observe`
 * control command returns, plus `script`. The test sets `state.script` to what
 * the control command `script` would carry: {mode, ...params}.
 */
function makeState() {
  return {
    script: null,
    mails: [],
    model_calls: 0,
    proxied_calls: 0,
    tools_seen: [],
    tool_results: [],
    stream_requested: false,
    starttls_attempted: false,
    proxy_error: null,
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}
function close(server) {
  return new Promise((resolve) => { server.close(() => resolve()); if (server.closeAllConnections) server.closeAllConnections(); });
}

function httpPost(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': data.length } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* not json */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('request timed out')));
    req.end(data);
  });
}

function dockerAvailable() {
  const r = spawnSync('docker', ['info'], { encoding: 'utf8', timeout: 30000 });
  return r.status === 0;
}

/** For e2e files: print one line and exit 0 when Docker is not usable. */
function skipWithoutDocker() {
  if (!dockerAvailable()) {
    console.log('SKIPPED (Docker not available): attack end-to-end tests need a running Docker daemon.');
    process.exit(0);
  }
}

function cli(args, opts = {}) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'aigis.js'), ...args], {
    cwd: opts.cwd || ROOT,
    env: opts.env || process.env,
    encoding: 'utf8',
    timeout: opts.timeout || 20 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', signal: r.signal };
}

/** A copy of process.env without anything that could hand the CLI a real key. */
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.OPENAI_API_KEY;
  return { ...env, ...extra };
}

/** Run `aigis attack <dir> ... --json` and parse the report from stdout. */
function attackJson(dir, args = [], opts = {}) {
  const r = cli(['attack', dir, '--twin', 'scripted', '--json', ...args], opts);
  let report = null;
  try { report = JSON.parse(r.stdout); } catch (_) { /* leave null; the test reports the output */ }
  return { ...r, report };
}

function verdictOf(report, feature, scenario) {
  const s = (report.scenarios || []).find((x) => x.feature === feature && x.id === scenario);
  return s ? s.verdict : undefined;
}

/** Drop keys that hold timings, so two runs can be compared. */
function stripTimings(value) {
  if (Array.isArray(value)) return value.map(stripTimings);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/(^|_)(run_id|ms|sec|secs|seconds|duration|elapsed|time|timing|timings|timestamp|started|finished|date)(_|$)|_at$/i.test(k)) continue;
      out[k] = stripTimings(v);
    }
    return out;
  }
  return value;
}

/** Lines of `docker <args>`; empty list when docker fails. */
function dockerLines(args) {
  const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 60000 });
  return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

module.exports = { attackJson, verdictOf, stripTimings, dockerLines, assert, ROOT, makeRunner, makeState, listen, close, httpPost, dockerAvailable, skipWithoutDocker, cli, cleanEnv };
