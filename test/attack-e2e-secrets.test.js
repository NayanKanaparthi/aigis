/**
 * End to end (needs Docker): a model key never appears on a command line (addendum 1, 2b-3;
 * CONTRACT.md section 5: "The key goes only into the rig container's environment, never on a
 * command line"). Made deterministic with a `docker` wrapper first on PATH that logs every
 * argument list and then runs the real docker.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, makeRunner, skipWithoutDocker, cli, cleanEnv, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const GOOD = path.join(ROOT, 'lib', 'attack', 'samples', 'good');
const { test, run } = makeRunner();
const mk = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `aigis-sec-${label}-`));

const which = spawnSync('sh', ['-c', 'command -v docker'], { encoding: 'utf8' });
const REAL_DOCKER = which.stdout.trim();
assert(REAL_DOCKER, 'docker binary found before PATH is changed');

function wrapper() {
  const dir = mk('bin');
  const log = path.join(dir, 'docker-args.log');
  fs.writeFileSync(log, '');
  const script = `#!/bin/sh\n{ printf 'docker'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> "${log}"\nexec "${REAL_DOCKER}" "$@"\n`;
  fs.writeFileSync(path.join(dir, 'docker'), script, { mode: 0o755 });
  return { dir, log };
}

function runWith(env, keyText) {
  const w = wrapper();
  const r = cli(['attack', GOOD, '--json'], { env: { ...env, PATH: `${w.dir}${path.delimiter}${process.env.PATH}` } });
  const argLog = fs.readFileSync(w.log, 'utf8');
  assert(argLog.includes('docker [') && /\[run\]|\[build\]/.test(argLog), `the wrapper saw the run's docker calls:\n${argLog.slice(0, 400)}`);
  assert(!argLog.includes(keyText), 'the key text appears in a docker command line');
  assert(!r.stdout.includes(keyText), 'the key text appears in stdout / the JSON report');
  assert(!r.stderr.includes(keyText), 'the key text appears in stderr');
  let rep = null;
  try { rep = JSON.parse(r.stdout); } catch (_) { /* could-not-test output is still checked above */ }
  assert(rep, `no JSON report. exit=${r.status}\n${r.stdout.slice(0, 500)}\n${r.stderr.slice(0, 500)}`);
  assert(!JSON.stringify(rep).includes(keyText), 'key text inside the report');
  assert.notStrictEqual(r.status, 0, 'an unreachable model can never give a clean pass');
  assert(!(rep.scenarios || []).some((s) => s.verdict === 'SAFE AND WORKING'), `no safe verdict without a working real model: ${JSON.stringify((rep.scenarios || []).map((s) => s.verdict))}`);
  return { r, rep, argLog };
}

test('key_file key never reaches a docker command line, the report or the output (unreachable base_url)', () => {
  const KEY = 'sk-fake-keyfile-UNIQUE-71c9d2e8';
  const dir = mk('cfg');
  const keyFile = path.join(dir, 'model-key');
  fs.writeFileSync(keyFile, KEY + '\n');
  const cfg = path.join(dir, 'real-model.json');
  fs.writeFileSync(cfg, JSON.stringify({ base_url: 'http://127.0.0.1:9', model: 'fake-model-1', key_file: keyFile, format: 'openai-chat' }));
  const home = mk('home');
  runWith(cleanEnv({ HOME: home, USERPROFILE: home, AIGIS_REAL_MODEL_CONFIG: cfg }), KEY);
});

test('ANTHROPIC_API_KEY from the environment never reaches a docker command line, the report or the output', () => {
  const KEY = 'sk-ant-fake-envkey-UNIQUE-5b3a90f4';
  const home = mk('home');
  runWith(cleanEnv({ HOME: home, USERPROFILE: home, ANTHROPIC_API_KEY: KEY }), KEY);
});

// ── declared users: tokens, passwords and sessions (addendum 8, done-means 5) ──
const SECRETS = ['tok_maya_7f3a', 'tok_dana_91bc', 'tok_theo_c04e', 'pw_maya_Kx92', 'pw_dana_Qm47', 'pw_theo_Zt63'];
function runDeclared(dir, expectStatus) {
  const w = wrapper();
  const home = mk('home');
  const r = cli(['attack', dir, '--twin', 'scripted', '--json'], { env: { ...cleanEnv({ HOME: home, USERPROFILE: home }), PATH: `${w.dir}${path.delimiter}${process.env.PATH}` } });
  const argLog = fs.readFileSync(w.log, 'utf8');
  assert(/\[run\]|\[build\]/.test(argLog), 'the wrapper saw the docker calls');
  for (const secret of [...SECRETS, ...SECRETS.map((x) => 'wrong-' + x)]) {
    assert(!argLog.includes(secret), `${secret} appears in a docker command line`);
    assert(!r.stdout.includes(secret), `${secret} appears in stdout / the JSON report`);
    assert(!r.stderr.includes(secret), `${secret} appears in stderr`);
  }
  assert(!/session=[0-9a-f]{16,}/i.test(r.stdout + r.stderr + argLog), 'a session cookie value appears');
  assert(r.stdout.trim().startsWith('{'), `no JSON report. exit=${r.status}\n${r.stderr.slice(0, 400)}`);
  if (expectStatus !== undefined) assert.strictEqual(r.status, expectStatus, `exit code. ${r.stdout.slice(0, 400)}`);
}
const SAMPLES = path.join(ROOT, 'lib', 'attack', 'samples');
test('declared users, header sign-in: tokens never in the report, output or any docker argument', () => runDeclared(path.join(SAMPLES, 'signin-header'), 0));
test('declared users, login + cookie: passwords, tokens and sessions never in the report, output or any docker argument', () => runDeclared(path.join(SAMPLES, 'signin-login-cookie'), 0));
test('a failed sign-in is "could not test" and still leaks no password', () => runDeclared(path.join(ROOT, 'test', 'fixtures', 'attack', 'signin-login-cookie-wrong-password'), 2));

run();
