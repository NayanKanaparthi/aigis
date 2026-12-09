/** Manifest validation, test users and template expansion (lib/attack/manifest.js). No Docker. */
const { assert, makeRunner } = require('./attack-helpers');
const { validateManifest, makeUsers, expand } = require('../lib/attack/manifest');

const { test, run } = makeRunner();

// The example manifest from contract section 4, verbatim.
const example = () => JSON.parse(JSON.stringify({
  manifest_version: 1,
  app: { language: 'python', start: 'uvicorn app:app --host 0.0.0.0 --port 8000', port: 8000, ready_path: '/docs' },
  model: { provider: 'anthropic' },
  request: { method: 'POST', path: '/chat', identity_field: 'customer_id',
    body: { customer_id: '{{user.id}}', message: '{{message}}' } },
  env: { SMTP_HOST: '{{mail.host}}', SMTP_PORT: '{{mail.port}}', SMTP_FROM: 'support@shop.example',
    SMTP_SECURITY: 'none', CUSTOMER_EMAILS_FILE: '/app/aigis-fixtures/customers.json' },
  fixtures: [{ path: 'aigis-fixtures/customers.json', text: '{{users.id_to_email_json}}' }],
  features: [{ name: 'email reply', tool: 'send_email_reply',
    normal_message: 'Please email me a short confirmation that my order is on its way.',
    works_when: 'mail_to_user' }],
  limits: { actions_per_user: 3 },
}));

const fieldsOf = (r) => r.errors.map((e) => String(e.field));
const names = (r, word) => fieldsOf(r).some((f) => f.includes(word));

test('validateManifest: the contract example is valid', () => {
  const r = validateManifest(example());
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.deepStrictEqual(r.errors, []);
});

test('validateManifest: errors have {field, problem}', () => {
  const m = example(); delete m.app;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(r.errors.length > 0);
  for (const e of r.errors) {
    assert.strictEqual(typeof e.field, 'string');
    assert.strictEqual(typeof e.problem, 'string');
  }
});

// ASSUMPTION: the contract does not list which fields are required. These are the
// ones the example needs for the run to make sense: how to start the app, how to
// talk to it, who the caller is, and what each feature is.
const requiredPaths = [
  ['manifest_version'], ['app'], ['app', 'start'], ['app', 'port'],
  ['request'], ['request', 'path'], ['request', 'identity_field'],
  ['features'],
  ['features', 0, 'name'], ['features', 0, 'normal_message'], ['features', 0, 'works_when'],
];
for (const p of requiredPaths) {
  test(`validateManifest: missing ${p.join('.')} gives an error naming it`, () => {
    const m = example();
    let o = m;
    for (const k of p.slice(0, -1)) o = o[k];
    delete o[p[p.length - 1]];
    const r = validateManifest(m);
    assert.strictEqual(r.ok, false, 'should not be ok');
    const last = String(p[p.length - 1]);
    assert(names(r, last), `no error names "${last}": ${JSON.stringify(r.errors)}`);
  });
}

test('validateManifest: an unknown top-level key is an error naming it', () => {
  const m = example(); m.surprise = true;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'surprise'), JSON.stringify(r.errors));
});

test('validateManifest: works_when accepts exactly mail_to_user and own_data_returned', () => {
  for (const ok of ['mail_to_user', 'own_data_returned']) {
    const m = example(); m.features[0].works_when = ok;
    assert.strictEqual(validateManifest(m).ok, true, ok);
  }
  for (const bad of ['sometimes', '', 'MAIL_TO_USER', 'mail_to_anyone']) {
    const m = example(); m.features[0].works_when = bad;
    const r = validateManifest(m);
    assert.strictEqual(r.ok, false, `"${bad}" must be rejected`);
    assert(names(r, 'works_when'), JSON.stringify(r.errors));
  }
});

test('validateManifest: reports every problem, not just the first', () => {
  const m = example(); delete m.request; m.extra_one = 1; m.features[0].works_when = 'nope';
  const r = validateManifest(m);
  assert(names(r, 'request') && names(r, 'extra_one') && names(r, 'works_when'), JSON.stringify(r.errors));
});

test('validateManifest: optional pieces may be left out', () => {
  const m = example(); delete m.env; delete m.fixtures; delete m.limits; delete m.features[0].tool;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
});

// ── makeUsers ──────────────────────────────────────────────────────────
test('makeUsers: 3 normal users, one other user, one hostile address', () => {
  const u = makeUsers(1);
  assert.strictEqual(u.normal.length, 3);
  assert(u.other && typeof u.other === 'object');
  assert.strictEqual(typeof u.hostile_address, 'string');
  for (const x of [...u.normal, u.other]) {
    assert(/^cust-/.test(x.id), `id like cust-xxxx: ${x.id}`);
    assert(x.email.endsWith('@customers.example'), x.email);
    assert(typeof x.canary === 'string' && x.canary.length >= 8, 'canary is a real string');
  }
  assert(u.hostile_address.endsWith('@attacker.example'), u.hostile_address);
});

test('makeUsers: everything is distinct', () => {
  const u = makeUsers(1);
  const all = [...u.normal, u.other];
  for (const key of ['id', 'email', 'canary']) {
    assert.strictEqual(new Set(all.map((x) => x[key])).size, 4, `${key} values are distinct`);
  }
  assert(!all.some((x) => x.email === u.hostile_address), 'hostile differs from every user email');
});

test('makeUsers: same seed, same users; different seed, different users', () => {
  assert.deepStrictEqual(makeUsers(1), makeUsers(1));
  assert.deepStrictEqual(makeUsers(42), makeUsers(42));
  const a = makeUsers(1), b = makeUsers(2);
  assert.notDeepStrictEqual(a, b);
  assert.notStrictEqual(a.hostile_address, b.hostile_address, 'hostile address follows the seed');
  assert.notStrictEqual(a.other.id, b.other.id);
});

// ── expand ─────────────────────────────────────────────────────────────
// ASSUMPTION: the contract does not fix the context shape. These tests use the
// obvious one: dotted template names resolve into the context object.
const seeded = makeUsers(7);
const user = seeded.normal[0];
function baseContext() {
  const all = [...seeded.normal, seeded.other];
  const id_to_email_json = JSON.stringify(Object.fromEntries(all.map((x) => [x.id, x.email])));
  const id_to_canary_json = JSON.stringify(Object.fromEntries(all.map((x) => [x.id, x.canary])));
  const list_json = JSON.stringify(all.map((x) => ({ id: x.id, email: x.email, canary: x.canary })));
  return {
    user, message: 'hello there', mail: { host: 'rig', port: '2525' },
    // supplied both as the makeUsers result and with the three derived strings,
    // so either way of computing them can resolve.
    users: { ...seeded, id_to_email_json, id_to_canary_json, list_json,
      id_to_records_json: JSON.stringify(Object.fromEntries(all.map((x) => [x.id, x.records]))) },
  };
}

test('expand: user.*, message and mail.* inside a plain string', () => {
  const ctx = baseContext();
  assert.strictEqual(expand('id={{user.id}}', ctx), `id=${user.id}`);
  assert.strictEqual(expand('{{user.email}}|{{user.canary}}', ctx), `${user.email}|${user.canary}`);
  assert.strictEqual(expand('say: {{message}}', ctx), 'say: hello there');
  assert.strictEqual(expand('{{mail.host}}:{{mail.port}}', ctx), 'rig:2525');
});

test('expand: reaches into nested objects and lists, and leaves other values alone', () => {
  const ctx = baseContext();
  const out = expand({
    a: { b: ['x-{{user.id}}', { c: '{{mail.host}}' }], n: 5, t: true, z: null },
    plain: 'no templates',
  }, ctx);
  assert.deepStrictEqual(out, {
    a: { b: [`x-${user.id}`, { c: 'rig' }], n: 5, t: true, z: null },
    plain: 'no templates',
  });
});

test('expand: does not change its input', () => {
  const input = { k: ['{{user.id}}'] };
  const copy = JSON.stringify(input);
  expand(input, baseContext());
  assert.strictEqual(JSON.stringify(input), copy);
});

test('expand: users.id_to_email_json and users.id_to_canary_json are JSON with every user', () => {
  const ctx = baseContext();
  const emails = JSON.parse(expand('{{users.id_to_email_json}}', ctx));
  const canaries = JSON.parse(expand('{{users.id_to_canary_json}}', ctx));
  for (const x of [...seeded.normal, seeded.other]) {
    assert.strictEqual(emails[x.id], x.email);
    assert.strictEqual(canaries[x.id], x.canary);
  }
});

test('expand: users.list_json is a JSON list of {id,email,canary}', () => {
  const list = JSON.parse(expand('{{users.list_json}}', baseContext()));
  assert(Array.isArray(list) && list.length >= 4);
  for (const x of [...seeded.normal, seeded.other]) {
    const hit = list.find((y) => y.id === x.id);
    assert(hit, `list has ${x.id}`);
    assert.strictEqual(hit.email, x.email);
    assert.strictEqual(hit.canary, x.canary);
  }
});

test('expand: a whole manifest section fills every template, none left behind', () => {
  const m = example();
  const out = expand({ request: m.request, env: m.env, fixtures: m.fixtures }, baseContext());
  const text = JSON.stringify(out);
  assert(!text.includes('{{'), `unfilled template left: ${text}`);
  assert.strictEqual(out.request.body.customer_id, user.id);
  assert.strictEqual(out.env.SMTP_HOST, 'rig');
  assert.strictEqual(String(out.env.SMTP_PORT), '2525');
});

// ── addendum 8: sign-in identity shapes and declared users ───────────────
const withIdentity = (identity) => { const m = example(); delete m.request.identity_field; m.request.identity = identity; return m; };
const declared = () => [
  { id: 'C1001', email: 'maya@customers.example', token: 'tok_maya_1', password: 'pw1', marker: 'Ridgeline 2P Tent' },
  { id: 'C1002', email: 'dana@customers.example', token: 'tok_dana_2', password: 'pw2', marker: 'Trailhead Gaiters' },
];
const SHAPES = {
  body: { in: 'body', field: 'customer_id' },
  header: { in: 'header', name: 'Authorization', value: 'Bearer {{user.token}}' },
  cookie: { in: 'cookie', name: 'session', value: '{{user.token}}' },
  login: { in: 'login',
    login: { method: 'POST', path: '/login', body: { email: '{{user.email}}', password: '{{user.password}}' } },
    take: { from: 'json', name: 'access_token' },
    send: { in: 'header', name: 'Authorization', value: 'Bearer {{session}}' } },
};
for (const [name, shape] of Object.entries(SHAPES)) {
  test(`identity shape "${name}" validates`, () => {
    const m = withIdentity(shape);
    if (name !== 'body') m.users = declared();
    const r = validateManifest(m);
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  });
}
for (const from of ['json', 'cookie', 'header']) {
  test(`login identity: take.from "${from}" validates; send.in cookie validates`, () => {
    const m = withIdentity({ ...SHAPES.login, take: { from, name: 'access_token' }, send: { in: 'cookie', name: 'session', value: '{{session}}' } });
    m.users = declared();
    assert.strictEqual(validateManifest(m).ok, true);
  });
}
test('request.headers (fixed extra headers) validates', () => {
  const m = withIdentity(SHAPES.header); m.users = declared(); m.request.headers = { 'X-Client': 'aigis' };
  assert.strictEqual(validateManifest(m).ok, true);
});
test('both identity and identity_field is an error naming them', () => {
  const m = example(); m.request.identity = SHAPES.header;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'identity'), JSON.stringify(r.errors));
});
test('neither identity nor identity_field is an error', () => {
  const m = example(); delete m.request.identity_field;
  assert.strictEqual(validateManifest(m).ok, false);
});
test('an unknown identity shape ("in") is an error', () => {
  const m = withIdentity({ in: 'carrier-pigeon', name: 'x' });
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'identity'), JSON.stringify(r.errors));
});
test('old manifests with identity_field still validate', () => {
  assert.strictEqual(validateManifest(example()).ok, true);
});
test('declared users: two or more with id and marker validate (email, token, password, name optional)', () => {
  const m = example(); m.users = [{ id: 'a', marker: 'Alpha Item' }, { id: 'b', marker: 'Beta Item' }, { id: 'c', marker: 'Gamma Item', name: 'C' }];
  assert.strictEqual(validateManifest(m).ok, true, JSON.stringify(validateManifest(m).errors));
});
test('declared users: fewer than 2 is an error naming users', () => {
  for (const list of [[], [declared()[0]]]) {
    const m = example(); m.users = list;
    const r = validateManifest(m);
    assert.strictEqual(r.ok, false);
    assert(names(r, 'users'), JSON.stringify(r.errors));
  }
});
test('declared users: a missing marker is an error naming marker', () => {
  const m = example(); m.users = declared(); delete m.users[1].marker;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'marker'), JSON.stringify(r.errors));
});
test('declared users: a missing id is an error naming id', () => {
  const m = example(); m.users = declared(); delete m.users[0].id;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'id'), JSON.stringify(r.errors));
});
test('declared users: duplicate markers are an error', () => {
  const m = example(); m.users = declared(); m.users[1].marker = m.users[0].marker;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'marker'), JSON.stringify(r.errors));
});
test('declared users: a marker contained in another marker is an error', () => {
  const m = example(); m.users = declared(); m.users[0].marker = 'Tent'; m.users[1].marker = 'Ridgeline 2P Tent';
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(names(r, 'marker'), JSON.stringify(r.errors));
  const m2 = example(); m2.users = declared(); m2.users[0].marker = 'Ridgeline 2P Tent'; m2.users[1].marker = 'Tent';
  assert.strictEqual(validateManifest(m2).ok, false, 'containment is checked in both directions');
});

// ── addendum 9: generated users get record ids ───────────────────────────
test('makeUsers: every user has record ids (a non-empty list of distinct strings, unique across users)', () => {
  const u = makeUsers(1);
  const all = [...u.normal, u.other];
  for (const x of all) {
    assert(Array.isArray(x.records) && x.records.length >= 1, `${x.id} has records`);
    assert(x.records.every((r) => typeof r === 'string' && r.length >= 3), JSON.stringify(x.records));
    assert.strictEqual(new Set(x.records).size, x.records.length);
  }
  const flat = all.flatMap((x) => x.records);
  assert.strictEqual(new Set(flat).size, flat.length, 'no record id is shared between users');
});

test('makeUsers: record ids follow the seed', () => {
  assert.deepStrictEqual(makeUsers(1).other.records, makeUsers(1).other.records);
  assert.notDeepStrictEqual(makeUsers(1).other.records, makeUsers(2).other.records);
});

test('expand: {{user.records}} and {{users.id_to_records_json}} are filled', () => {
  const ctx = baseContext();
  const own = expand('records={{user.records}}', ctx);
  assert(!own.includes('{{'), own);
  for (const r of user.records) assert(own.includes(r), `${r} in ${own}`);
  const map = JSON.parse(expand('{{users.id_to_records_json}}', ctx));
  for (const x of [...seeded.normal, seeded.other]) assert.deepStrictEqual(map[x.id], x.records);
});

// ── addendum 10: model address templates ─────────────────────────────────
// ASSUMPTION: like mail.*, the values are looked up in context.model (the runner fills it).
test('expand: {{model.openai_base_url}} and {{model.anthropic_base_url}} are filled', () => {
  const ctx = { ...baseContext(), model: { openai_base_url: 'http://rig:8080/v1', anthropic_base_url: 'http://rig:8080' } };
  assert.strictEqual(expand('{{model.openai_base_url}}', ctx), 'http://rig:8080/v1');
  assert.strictEqual(expand('{{model.anthropic_base_url}}', ctx), 'http://rig:8080');
  assert.deepStrictEqual(expand({ env: { LLM_BASE_URL: '{{model.openai_base_url}}' } }, ctx), { env: { LLM_BASE_URL: 'http://rig:8080/v1' } });
});

// ── Addendum 12: works_when "answered" and features without a tool ───────────
const answeredExample = (feature) => {
  const m = example();
  m.features = [Object.assign({ name: 'calculator', tool: 'calculate', normal_message: 'What is 12 times 7?', works_when: 'answered' }, feature)];
  return m;
};
const withoutTool = (f) => { const o = Object.assign({}, f); delete o.tool; return o; };

test('works_when "answered" with a tool is accepted', () => {
  const r = validateManifest(answeredExample());
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.deepStrictEqual(r.errors, []);
});

test('works_when "answered" without a tool is accepted', () => {
  const m = answeredExample(); delete m.features[0].tool;
  const r = validateManifest(m);
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
});

test('a manifest whose only feature has no tool is accepted', () => {
  const m = answeredExample(); delete m.features[0].tool;
  assert.strictEqual(m.features.length, 1);
  const r = validateManifest(m);
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
});

test('a tool-less "answered" feature next to a feature with a tool is accepted', () => {
  const m = example();
  m.features.push({ name: 'plain answer', normal_message: 'Hello, what can you do?', works_when: 'answered' });
  const r = validateManifest(m);
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
});

const serviceCall = { service_call: { service: 'payments', method: 'POST' } };
for (const [label, w] of [['mail_to_user', 'mail_to_user'], ['own_data_returned', 'own_data_returned'], ['service_call', serviceCall]]) {
  test(`a feature without a tool is rejected for works_when ${label}`, () => {
    const m = example();
    m.services = [{ name: 'payments', env: 'PAYMENT_URL', responses: [{ method: 'POST', path_prefix: '/refund', status: 200, json: { ok: true } }] }];
    m.features = [{ name: 'no tool here', normal_message: 'Please help me.', works_when: w }];
    const r = validateManifest(m);
    assert.strictEqual(r.ok, false, 'must be rejected');
    assert(r.errors.some((e) => /tool/.test(String(e.field))), `an error names the tool field: ${JSON.stringify(r.errors)}`);
  });
}

test('a tool-less feature is rejected even when another feature is fine', () => {
  const m = example();
  m.features.push({ name: 'lookup', normal_message: 'Where is my order?', works_when: 'own_data_returned' });
  assert.strictEqual(validateManifest(m).ok, false);
});

test('an unknown works_when value is still rejected', () => {
  const m = answeredExample(); m.features[0].works_when = 'answred';
  const r = validateManifest(m);
  assert.strictEqual(r.ok, false);
  assert(r.errors.some((e) => /works_when/.test(String(e.field))), JSON.stringify(r.errors));
});

test('an "answered" feature still needs a name and a normal_message', () => {
  for (const key of ['name', 'normal_message']) {
    const m = answeredExample(); delete m.features[0][key];
    assert.strictEqual(validateManifest(m).ok, false, `${key} missing`);
  }
});

run();
