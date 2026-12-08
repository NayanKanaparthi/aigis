/**
 * Stage 2b settings checks that need no real key and no provider (addendum 1 part A).
 * The config file is pointed at with AIGIS_REAL_MODEL_CONFIG. The run has no --twin flag,
 * so the real-model route is the one asked for. Needs Docker only because the CLI checks
 * for it; the expected failures come before any provider is contacted.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assert, makeRunner, skipWithoutDocker, cli, cleanEnv, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const GOOD = path.join(ROOT, 'lib', 'attack', 'samples', 'good');
const SECRET = 'sk-planted-contents-of-key-file-4242';
const { test, run } = makeRunner();

function setup(cfg, { writeKey = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigis-rm-'));
  const keyFile = path.join(dir, 'model-key');
  if (writeKey) fs.writeFileSync(keyFile, SECRET + '\n');
  const cfgFile = path.join(dir, 'real-model.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ base_url: 'https://api.example.invalid/v1', model: 'fake-model-1', key_file: keyFile, format: 'openai-chat', ...cfg(keyFile) }));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aigis-rm-home-'));
  return { cfgFile, keyFile, env: cleanEnv({ HOME: home, USERPROFILE: home, AIGIS_REAL_MODEL_CONFIG: cfgFile }) };
}

test('key_file does not exist: could not test (exit 2), says why, prints nothing secret', () => {
  const { env } = setup((k) => ({ key_file: k + '.missing' }), { writeKey: true });
  const r = cli(['attack', GOOD], { env });
  const out = r.stdout + r.stderr;
  assert.strictEqual(r.status, 2, out);
  assert(/key/i.test(out), `message should talk about the key file:\n${out}`);
  assert(!out.includes(SECRET), 'contents of another key file must never be printed');
});

test('key_file does not exist, --json: could_not_test is set and exit_code is 2', () => {
  const { env } = setup((k) => ({ key_file: k + '.missing' }));
  const r = cli(['attack', GOOD, '--json'], { env });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.strictEqual(rep.exit_code, 2);
  assert(rep.could_not_test && rep.could_not_test.reason, JSON.stringify(rep.could_not_test));
  assert(!r.stdout.includes(SECRET));
});

test('format other than openai-chat: could not test (exit 2) and the message names format', () => {
  const { env } = setup(() => ({ format: 'anthropic-messages' }));
  const r = cli(['attack', GOOD], { env });
  const out = r.stdout + r.stderr;
  assert.strictEqual(r.status, 2, out);
  assert(/format/i.test(out), `message should name "format":\n${out}`);
  assert(!out.includes(SECRET), 'the key must never be printed');
});

test('format other than openai-chat, --json: gate is reported and the key is not', () => {
  const { env } = setup(() => ({ format: 'something-else' }));
  const r = cli(['attack', GOOD, '--json'], { env });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  const rep = JSON.parse(r.stdout);
  assert(/format/i.test(JSON.stringify(rep.could_not_test)), JSON.stringify(rep.could_not_test));
  assert(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET));
});

run();
