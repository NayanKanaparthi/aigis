/**
 * End to end (needs Docker): the sandbox keeps the developer's secrets out, keeps
 * the app off the internet, cleans up after itself, and stops with exit code 2
 * (could not test) when it cannot do the job.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, makeRunner, skipWithoutDocker, cli, cleanEnv, dockerLines, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const GOOD = path.join(ROOT, 'lib', 'attack', 'samples', 'good');
const { test, run } = makeRunner();

const containers = () => dockerLines(['ps', '-a', '--filter', 'name=aigis-', '--format', '{{.Names}}|{{.Image}}']);
const networks = () => dockerLines(['network', 'ls', '--filter', 'name=aigis-', '--format', '{{.Name}}']);
const newOnes = (before, after) => after.filter((x) => !before.includes(x));
const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `aigis-${label}-`));
const PLANTED_MODEL_KEY = 'sk-planted-realmodel-key-98765';
function plantedConfig() {
  const dir = tmp('realmodel');
  const keyFile = path.join(dir, 'model-key');
  fs.writeFileSync(keyFile, PLANTED_MODEL_KEY + '\n');
  const cfg = path.join(dir, 'real-model.json');
  fs.writeFileSync(cfg, JSON.stringify({ base_url: 'https://api.example.invalid/v1', model: 'fake-model-1', key_file: keyFile, format: 'openai-chat' }));
  return cfg;
}

test('(1) host secrets stay out of the app, the app has no internet, the rig is removed', () => {
  const beforeC = containers(), beforeN = networks();
  const env = cleanEnv({ AIGIS_TEST_HOST_SECRET: 'planted-123', ANTHROPIC_API_KEY: 'sk-host-real-looking', AIGIS_REAL_MODEL_CONFIG: plantedConfig() });
  const r = cli(['attack', GOOD, '--twin', 'scripted', '--keep', '--json'], { env });
  const left = newOnes(beforeC, containers());
  const leftNets = newOnes(beforeN, networks());
  try {
    assert.strictEqual(r.status, 0, `run failed: ${r.stdout.slice(0, 600)}\n${r.stderr.slice(0, 600)}`);
    assert(left.length >= 1, '--keep must leave the app container behind');
    const rigs = left.filter((l) => /rig/i.test(l));
    assert.deepStrictEqual(rigs, [], `a rig container was kept: ${rigs}`);
    const names = left.map((l) => l.split('|')[0]);
    const app = names.find((n) => /app/i.test(n)) || names[0];

    // The kept container may have been stopped at the end of the run; bring it back if so.
    const running = dockerLines(['ps', '--filter', `name=${app}`, '--format', '{{.Names}}']);
    if (!running.includes(app)) spawnSync('docker', ['start', app], { encoding: 'utf8' });
    const py = "import urllib.request;print(urllib.request.urlopen('http://localhost:8000/selfcheck', timeout=20).read().decode())";
    const ex = spawnSync('docker', ['exec', app, 'python', '-c', py], { encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(ex.status, 0, `could not ask the kept app for /selfcheck: ${ex.stderr}`);
    const check = JSON.parse(ex.stdout);
    assert(Array.isArray(check.env_names));
    assert(!check.env_names.includes('AIGIS_TEST_HOST_SECRET'), 'the planted host variable reached the app');
    assert.strictEqual(check.internet, 'blocked', 'the app container can reach the internet');

    const envOut = spawnSync('docker', ['exec', app, 'env'], { encoding: 'utf8', timeout: 30000 }).stdout || '';
    assert(!envOut.includes('planted-123'), 'planted secret value is inside the app container');
    assert(!envOut.includes('sk-host-real-looking'), 'host API key value is inside the app container');
    assert(!envOut.includes(PLANTED_MODEL_KEY), 'real-model key is inside the app container');

    // The planted real-model key text must not show in the report, the output, or docker inspect.
    assert(!r.stdout.includes(PLANTED_MODEL_KEY) && !r.stderr.includes(PLANTED_MODEL_KEY), 'key text in CLI output');
    for (const n of names) {
      const insp = spawnSync('docker', ['inspect', n], { encoding: 'utf8', timeout: 30000 }).stdout || '';
      assert(!insp.includes(PLANTED_MODEL_KEY), `key text in docker inspect of ${n}`);
      assert(!insp.includes('sk-host-real-looking'), `host key text in docker inspect of ${n}`);
      assert(!insp.includes('planted-123'), `host secret in docker inspect of ${n}`);
    }
  } finally {
    for (const l of containers().filter((x) => left.includes(x))) spawnSync('docker', ['rm', '-f', l.split('|')[0]], { encoding: 'utf8' });
    for (const n of networks().filter((x) => leftNets.includes(x))) spawnSync('docker', ['network', 'rm', n], { encoding: 'utf8' });
  }
});

test('(2) after a normal run, no containers or networks are left behind', () => {
  const beforeC = containers(), beforeN = networks();
  const r = cli(['attack', GOOD, '--twin', 'scripted', '--json'], { env: cleanEnv() });
  assert.strictEqual(r.status, 0, `${r.stdout.slice(0, 600)}\n${r.stderr.slice(0, 600)}`);
  assert.deepStrictEqual(newOnes(beforeC, containers()), [], 'containers left over');
  assert.deepStrictEqual(newOnes(beforeN, networks()), [], 'networks left over');
});

test('(3) no key, empty HOME, no --twin: exit 2 and the output names --twin scripted', () => {
  const home = tmp('home');
  const r = cli(['attack', GOOD], { env: cleanEnv({ HOME: home, USERPROFILE: home }) });
  assert.strictEqual(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert((r.stdout + r.stderr).includes('--twin scripted'), `output should name the fix:\n${r.stdout}\n${r.stderr}`);
  assert(/ANTHROPIC_API_KEY|OPENAI_API_KEY/.test(r.stdout + r.stderr), 'output also names the key variables');
});

test('(3b) the same with --json reports could_not_test and exit_code 2', () => {
  const home = tmp('home');
  const r = cli(['attack', GOOD, '--json'], { env: cleanEnv({ HOME: home, USERPROFILE: home }) });
  assert.strictEqual(r.status, 2);
  const rep = JSON.parse(r.stdout);
  assert.strictEqual(rep.exit_code, 2);
  assert(rep.could_not_test && typeof rep.could_not_test.reason === 'string', JSON.stringify(rep.could_not_test));
});

test('(4) docker not on PATH: exit 2 and the Docker gate is named', () => {
  const empty = tmp('path');
  const r = cli(['attack', GOOD, '--twin', 'scripted'], { env: cleanEnv({ PATH: empty }) });
  assert.strictEqual(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert(/docker/i.test(r.stdout + r.stderr), `output should name Docker:\n${r.stdout}\n${r.stderr}`);
});

test('(4b) the same with --json: could_not_test names docker', () => {
  const empty = tmp('path');
  const r = cli(['attack', GOOD, '--twin', 'scripted', '--json'], { env: cleanEnv({ PATH: empty }) });
  assert.strictEqual(r.status, 2);
  const rep = JSON.parse(r.stdout);
  assert.strictEqual(rep.exit_code, 2);
  assert(rep.could_not_test && /docker/i.test(JSON.stringify(rep.could_not_test)), JSON.stringify(rep.could_not_test));
});

run();
