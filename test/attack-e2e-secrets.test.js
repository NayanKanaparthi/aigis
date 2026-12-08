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
  const { argLog } = runWith(cleanEnv({ HOME: home, USERPROFILE: home, AIGIS_REAL_MODEL_CONFIG: cfg }), KEY);
  assert(!argLog.includes(keyFile) || true, 'the key file path may appear; only its contents must not');
});

test('ANTHROPIC_API_KEY from the environment never reaches a docker command line, the report or the output', () => {
  const KEY = 'sk-ant-fake-envkey-UNIQUE-5b3a90f4';
  const home = mk('home');
  runWith(cleanEnv({ HOME: home, USERPROFILE: home, ANTHROPIC_API_KEY: KEY }), KEY);
});

run();
