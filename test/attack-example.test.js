/**
 * Addendum 7 A: `aigis attack --example` prints a comment block and a valid manifest, needs no
 * Docker, and `aigis attack --help` mentions it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assert, makeRunner, cli, cleanEnv } = require('./attack-helpers');
const { validateManifest } = require('../lib/attack/manifest');

const { test, run } = makeRunner();
const noDockerPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aigis-nodocker-'));
const env = cleanEnv({ PATH: noDockerPath });

function example() { return cli(['attack', '--example'], { env, timeout: 60000 }); }

test('--example exits 0 with docker not on PATH', () => {
  const r = example();
  assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert(r.stdout.length > 200);
});

test('--example prints a comment block, then a JSON part', () => {
  const out = example().stdout;
  const lines = out.split('\n');
  const first = lines.findIndex((l) => l.trim().startsWith('{'));
  assert(first > 0, 'JSON starts after something else');
  const comments = lines.slice(0, first).filter((l) => l.trim());
  assert(comments.length >= 3, 'a comment block comes first');
  assert(comments.every((l) => /^\s*(#|\/\/)/.test(l)), `every line before the JSON is a comment:\n${comments.join('\n')}`);
  const text = comments.join('\n');
  assert(/facts about the app/i.test(text), 'says the manifest holds facts about the app only');
  assert(/\{\{user\.id\}\}/.test(text) && /\{\{mail\.host\}\}/.test(text), 'lists template values');
  for (const key of ['manifest_version', 'app', 'request', 'features', 'limits']) assert(text.includes(key), `explains ${key}`);
  assert.doesNotThrow(() => JSON.parse(lines.slice(first).join('\n')), 'the rest is JSON');
});

test('the printed JSON passes validateManifest unchanged', () => {
  const out = example().stdout;
  const lines = out.split('\n');
  const json = JSON.parse(lines.slice(lines.findIndex((l) => l.trim().startsWith('{'))).join('\n'));
  const v = validateManifest(json);
  assert.strictEqual(v.ok, true, JSON.stringify(v.errors));
  assert.deepStrictEqual(v.errors, []);
  assert(json.features.length >= 1 && json.features[0].works_when === 'mail_to_user', 'one email feature');
});

test('aigis attack --help mentions --example', () => {
  const r = cli(['attack', '--help'], { env, timeout: 60000 });
  assert.strictEqual(r.status, 0);
  assert(r.stdout.includes('--example'), r.stdout);
});

run();
