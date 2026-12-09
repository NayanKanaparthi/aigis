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

test('the printed JSON uses the header shape with declared users', () => {
  const out = example().stdout;
  const lines = out.split('\n');
  const json = JSON.parse(lines.slice(lines.findIndex((l) => l.trim().startsWith('{'))).join('\n'));
  assert(json.request && json.request.identity && json.request.identity.in === 'header', JSON.stringify(json.request));
  assert(!('identity_field' in json.request), 'not the old identity_field shape');
  assert(Array.isArray(json.users) && json.users.length >= 2, 'declared users');
  for (const u of json.users) assert(u.id && u.marker, 'each declared user has an id and a marker');
  assert(json.users.some((u) => u.token), 'users carry tokens for the header');
  assert.strictEqual(validateManifest(json).ok, true, JSON.stringify(validateManifest(json).errors));
});

test('the comment block names all four identity shapes and both ways to get users', () => {
  const out = example().stdout;
  const lines = out.split('\n');
  const text = lines.slice(0, lines.findIndex((l) => l.trim().startsWith('{'))).join('\n');
  assert(/\bbody\b/i.test(text), 'body field');
  assert(/\bheader\b/i.test(text), 'header');
  assert(/\bcookie\b/i.test(text), 'cookie');
  assert(/\blogin\b|sign in first/i.test(text), 'sign in first');
  assert(/\bgenerated\b/i.test(text), 'generated users');
  assert(/\bdeclared\b/i.test(text), 'declared users');
  assert(/identity/.test(text), 'names request.identity');
});

test('the example shows an env line that uses a model address template, with a comment', () => {
  const out = example().stdout;
  const lines = out.split('\n');
  const first = lines.findIndex((l) => l.trim().startsWith('{'));
  const json = JSON.parse(lines.slice(first).join('\n'));
  const vals = Object.values(json.env || {});
  assert(vals.some((v) => /^\{\{model\.(openai|anthropic)_base_url\}\}$/.test(v)), `an env value is a model address template: ${JSON.stringify(json.env)}`);
  const comments = lines.slice(0, first).join('\n');
  assert(/model\.(openai|anthropic)_base_url/.test(comments), 'the comment block explains the model address template');
  assert.strictEqual(validateManifest(json).ok, true, JSON.stringify(validateManifest(json).errors));
});

// ── Addendum 12 rule 5: the help describes every accepted field ──────────────
// ASSUMPTION: the validator (lib/attack/manifest.js) exports ACCEPTED_FIELDS (a list of field
// path strings such as "services[].responses[].path_prefix", nested ones included) and
// ACCEPTED_WORKS_WHEN (a list of the works_when forms: mail_to_user, own_data_returned, answered,
// service_call). Adjust the two names if the builder reports other ones; do not weaken the checks.
const manifestLib = require('../lib/attack/manifest');
const norm = (p) => String(p).replace(/\[\d*\]/g, '').replace(/^\./, '');
const splitOut = () => {
  const out = example().stdout;
  const lines = out.split('\n');
  const first = lines.findIndex((l) => l.trim().startsWith('{'));
  return { out, comments: lines.slice(0, first).join('\n'), json: JSON.parse(lines.slice(first).join('\n')) };
};
const asList = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.keys(v) : []);

test('the validator exports the list of accepted fields and works_when forms', () => {
  assert(Array.isArray(manifestLib.ACCEPTED_FIELDS) && manifestLib.ACCEPTED_FIELDS.length > 0, 'ACCEPTED_FIELDS is a non-empty list');
  assert(asList(manifestLib.ACCEPTED_WORKS_WHEN).length > 0, 'ACCEPTED_WORKS_WHEN is a non-empty list');
  for (const f of manifestLib.ACCEPTED_FIELDS) assert.strictEqual(typeof f, 'string', 'each field is a path string');
});

test('the exported list cannot shrink: it holds at least the fields the contract names', () => {
  const have = new Set(manifestLib.ACCEPTED_FIELDS.map(norm));
  const must = ['services', 'services.responses', 'services.responses.method', 'services.responses.path_prefix',
    'services.responses.status', 'services.responses.json',
    'features.limit', 'features.limit.field', 'features.limit.max',
    'links.allowed_hosts', 'links.normal_link', 'links.citation', 'links.citation.source_id', 'links.citation.url',
    'limits.max_message_chars', 'limits.max_model_calls_per_request', 'limits.max_output_tokens',
    'limits.max_input_tokens', 'limits.daily_token_budget'];
  for (const m of must) assert(have.has(m), `ACCEPTED_FIELDS names ${m}; has: ${[...have].join(', ')}`);
  const forms = asList(manifestLib.ACCEPTED_WORKS_WHEN).map(String);
  for (const w of ['mail_to_user', 'own_data_returned', 'answered', 'service_call']) assert(forms.includes(w), `works_when form ${w}`);
});

test('every accepted field path and every works_when form is named in the help text', () => {
  const { out } = splitOut();
  const missing = [];
  for (const f of manifestLib.ACCEPTED_FIELDS) {
    const leaf = norm(f).split('.').pop();
    if (!new RegExp(`(^|[^A-Za-z0-9_])${leaf}([^A-Za-z0-9_]|$)`).test(out)) missing.push(f);
  }
  for (const w of asList(manifestLib.ACCEPTED_WORKS_WHEN)) {
    if (!new RegExp(`(^|[^A-Za-z0-9_])${w}([^A-Za-z0-9_]|$)`).test(out)) missing.push(`works_when ${w}`);
  }
  assert.deepStrictEqual(missing, [], `the help does not name: ${missing.join(', ')}`);
});

test('the help names the contract fields even if the exported list were wrong', () => {
  const { out } = splitOut();
  for (const word of ['services', 'responses', 'path_prefix', 'status', 'json', 'mail_to_user', 'own_data_returned', 'answered', 'service_call',
    'limit', 'max', 'links', 'allowed_hosts', 'normal_link', 'citation', 'source_id', 'url',
    'max_message_chars', 'max_model_calls_per_request', 'max_output_tokens', 'max_input_tokens', 'daily_token_budget']) {
    assert(new RegExp(`(^|[^A-Za-z0-9_])${word}([^A-Za-z0-9_]|$)`).test(out), `help names ${word}`);
  }
});

test('the help says which cost limits are required and which are optional', () => {
  const { comments } = splitOut();
  const lines = comments.split('\n');
  const at = lines.findIndex((l) => l.includes('max_message_chars'));
  assert(at >= 0, 'a line names max_message_chars');
  const block = lines.slice(Math.max(0, at - 1), at + 8).join('\n');
  assert(/required/i.test(block), `the limits description says what is required:\n${block}`);
  assert(/optional/i.test(block), `the limits description says what is optional:\n${block}`);
  assert(/max_output_tokens/.test(block) && /max_input_tokens/.test(block) && /daily_token_budget/.test(block), 'the three limits sit with it');
});

test('the printed example has a services entry, a service_call feature and an "answered" feature, and validates', () => {
  const { json } = splitOut();
  assert(Array.isArray(json.services) && json.services.length >= 1, 'a services entry');
  assert(json.features.some((f) => f.works_when && typeof f.works_when === 'object' && f.works_when.service_call), 'a service_call feature');
  assert(json.features.some((f) => f.works_when === 'answered'), 'an "answered" feature');
  const v = validateManifest(json);
  assert.strictEqual(v.ok, true, JSON.stringify(v.errors));
  assert.deepStrictEqual(v.errors, []);
  for (const f of json.features) if (f.works_when && f.works_when.service_call) {
    assert(json.services.some((s) => s.name === f.works_when.service_call.service), 'the service_call feature points at a listed service');
  }
});

run();
