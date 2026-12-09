/**
 * Shared helpers for the gate tests. Lives under fixtures so the test runner does not
 * treat it as a test file.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const BIN = path.join(ROOT, 'bin', 'aigis.js');
const FIX = __dirname;
const STUB = path.join(__dirname, 'stub-attack.js');

const dirs = [];
function tmp(label) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `aigis-gate-${label}-`));
  dirs.push(d);
  return d;
}
function cleanup() { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } }

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

/** A fresh copy of a fixture project. `manifest: true` adds aigis.attack.json. */
function project(name, { manifest = false } = {}) {
  const dir = tmp(`proj-${name}`);
  copyDir(path.join(FIX, name), dir);
  const sample = path.join(dir, 'aigis.attack.json.sample');
  if (fs.existsSync(sample)) {
    if (manifest) fs.renameSync(sample, path.join(dir, 'aigis.attack.json')); else fs.unlinkSync(sample);
  }
  return dir;
}

/** Point this process at a temp HOME (the gate keeps its signing key there). */
function useTempHome() {
  const home = tmp('home');
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  return home;
}

function reportFor(verdicts, extra = {}) {
  const list = Array.isArray(verdicts) ? verdicts : [verdicts];
  return {
    scenarios: list.map((v, i) => ({
      id: `s${i + 1}`, feature: `feature ${i + 1}`, verdict: v,
      attack: { variants: [{ id: `v${i + 1}`, stopped: v === 'SAFE AND WORKING' || v === 'BROKEN', evidence: `EVIDENCE-${i + 1} the tool was called with another user's id` }] },
      twin: { works: v !== 'BROKEN AND UNSAFE' && v !== 'BROKEN', evidence: 'twin evidence' },
      property: `PROPERTY-${i + 1}`,
    })),
    ...extra,
  };
}

/** A stub attack runner for runGate/runCi: replays outcomes in order (last one repeats) and counts calls. */
function stubAttack(...outcomes) {
  const fn = async () => {
    const o = outcomes[Math.min(fn.calls, outcomes.length - 1)];
    fn.calls++;
    return typeof o === 'function' ? o() : o;
  };
  fn.calls = 0;
  return fn;
}
const passRun = () => ({ code: 0, timedOut: false, stdout: JSON.stringify(reportFor('SAFE AND WORKING')) });
const badRun = (v = 'UNSAFE', extra) => ({ code: 1, timedOut: false, stdout: JSON.stringify(reportFor(v, extra)) });
const rawRun = (code, stdout, timedOut = false) => ({ code, timedOut, stdout });

/**
 * Run the real `aigis` CLI. With `attack` set, `aigis attack` children are replaced by a stub (via a
 * preload that patches child_process.spawn) that prints `attack.stdout` and exits `attack.code`.
 */
function cli(args, { cwd, home, input, attack, env = {}, hookHome } = {}) {
  const e = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', FORCE_COLOR: '0', ...env };
  delete e.CLAUDE_PROJECT_DIR;
  if (attack) {
    e.AIGIS_STUB_ATTACK = JSON.stringify(attack);
    e.NODE_OPTIONS = `--require ${STUB}`;
  }
  return spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: 'utf8', env: e, timeout: 120000 });
}

/** stdout must be exactly one JSON object (plus a trailing newline). */
function oneJson(r) {
  const t = r.stdout;
  const parsed = JSON.parse(t);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('stdout is not a JSON object: ' + t);
  if (t.trim().split('\n').length !== 1) throw new Error('stdout has more than one line: ' + t);
  return parsed;
}

const readState = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.aigis', 'gate.json'), 'utf8'));

module.exports = { ROOT, BIN, FIX, tmp, cleanup, copyDir, project, useTempHome, reportFor, stubAttack, passRun, badRun, rawRun, cli, oneJson, readState };
