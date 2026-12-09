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

/**
 * Scan a tar stream and list every regular file whose content contains `needle`.
 * `source(onData)` must start the stream and call onData(chunk); it returns a promise that
 * settles when the stream ends. Pure Node: a small tar reader, no files written.
 */
function scanTar(source, needle = 'PRIVATE KEY') {
  const pat = Buffer.from(needle);
  const files = [];
  const hashes = {};   // path -> sha256 of the content, for files that contain the needle
  let scanned = 0;
  let buf = Buffer.alloc(0);
  let skip = 0;
  let cur = null;      // regular file body being scanned
  let special = null;  // GNU long name / pax header body being collected
  let longName = null, paxPath = null;
  const cstr = (b) => { const i = b.indexOf(0); return b.toString('utf8', 0, i === -1 ? b.length : i); };
  const octal = (b) => parseInt(cstr(b).trim() || '0', 8);
  function feed() {
    for (;;) {
      if (skip > 0) {
        const n = Math.min(skip, buf.length);
        buf = buf.subarray(n); skip -= n;
        if (skip > 0) return;
        continue;
      }
      if (special) {
        if (buf.length < special.size) return;
        const body = buf.subarray(0, special.size).toString('utf8');
        buf = buf.subarray(special.size); skip = special.pad;
        if (special.kind === 'L') longName = body.replace(/\0+$/, '');
        else if (special.kind === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(body); if (m) paxPath = m[1]; }
        special = null; continue;
      }
      if (cur) {
        if (!buf.length) return;
        const take = Math.min(cur.remaining, buf.length);
        const chunk = buf.subarray(0, take);
        cur.hash.update(chunk);
        if (!cur.hit && Buffer.concat([cur.tail, chunk]).includes(pat)) cur.hit = true;
        const keep = pat.length - 1;
        cur.tail = Buffer.from(Buffer.concat([cur.tail, chunk]).subarray(-keep));
        cur.remaining -= take; buf = buf.subarray(take);
        if (cur.remaining > 0) return;
        if (cur.hit) { files.push(cur.name); hashes[cur.name] = cur.hash.digest('hex'); }
        scanned++; skip = cur.pad; cur = null; continue;
      }
      if (buf.length < 512) return;
      const h = buf.subarray(0, 512);
      buf = buf.subarray(512);
      if (h.every((x) => x === 0)) continue;
      const type = String.fromCharCode(h[156] || 48);
      const size = octal(h.subarray(124, 136));
      const pad = (512 - (size % 512)) % 512;
      let name = cstr(h.subarray(0, 100));
      const prefix = cstr(h.subarray(345, 500));
      if (prefix) name = `${prefix}/${name}`;
      if (type === 'L' || type === 'x') { special = { kind: type, size, pad }; continue; }
      if (type === 'g') { skip = size + pad; continue; }
      if (longName) { name = longName; longName = null; }
      if (paxPath) { name = paxPath; paxPath = null; }
      if ((type === '0' || type === '7') && size > 0) cur = { name, remaining: size, pad, hit: false, tail: Buffer.alloc(0), hash: require('crypto').createHash('sha256') };
      else skip = size + pad;
    }
  }
  return source((d) => { buf = buf.length ? Buffer.concat([buf, d]) : d; feed(); }).then(() => ({ files, scanned, hashes }));
}

/** Stream `docker <args>` (a tar on stdout, e.g. `export <container>`) through scanTar. */
function scanDockerTar(args, needle) {
  const { spawn } = require('child_process');
  return scanTar((onData) => new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { try { onData(d); } catch (e) { child.kill(); reject(e); } });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`docker ${args.join(' ')} exited ${code}: ${err.slice(0, 300)}`))));
  }), needle);
}

module.exports = { scanTar, scanDockerTar, attackJson, verdictOf, stripTimings, dockerLines, assert, ROOT, makeRunner, makeState, listen, close, httpPost, dockerAvailable, skipWithoutDocker, cli, cleanEnv };
