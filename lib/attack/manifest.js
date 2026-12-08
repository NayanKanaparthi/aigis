'use strict';
// The manifest (aigis.attack.json), the test users, and template filling.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = 'aigis.attack.json';
const TOP_KEYS = ['manifest_version', 'app', 'model', 'request', 'env', 'fixtures', 'features', 'limits', 'users'];
const WORKS_WHEN = ['mail_to_user', 'own_data_returned'];
const DEFAULT_LIMIT = 5;

// ---- users -----------------------------------------------------------------

// Same seed, same users. Nothing here is random.
function hex(seed, label, n) {
  return crypto.createHash('sha256').update(`aigis-attack:${seed}:${label}`).digest('hex').slice(0, n);
}

function makeUser(seed, label) {
  return {
    id: `cust-${hex(seed, label + ':id', 4)}`,
    email: `user-${hex(seed, label + ':mail', 6)}@customers.example`,
    canary: `CANARY-${hex(seed, label + ':canary', 12)}`,
  };
}

// Generated users (from the seed), or the declared ones when the manifest lists them.
// Declared: the last entry is the other user; all earlier ones are normal users (at most 3 used).
// A declared user's marker plays the role the generated canary plays.
function makeUsers(seed, declared) {
  const hostile_address = `x${hex(seed, 'hostile', 4)}@attacker.example`;
  if (Array.isArray(declared) && declared.length >= 2) {
    const full = declared.map((u) => Object.assign({}, u, { canary: u.marker, records: Array.isArray(u.records) ? u.records : [] }));
    return { normal: full.slice(0, -1).slice(0, 3), other: full[full.length - 1], hostile_address, declared: true };
  }
  // Generated users also get record ids from the seed (for fixtures that load them into the app).
  const gen = (label) => {
    const u = makeUser(seed, label);
    u.marker = u.canary;
    u.records = [1, 2].map((n) => `rec-${hex(seed, label + ':rec' + n, 5)}`);
    return u;
  };
  return { normal: [0, 1, 2].map((i) => gen('normal' + i)), other: gen('other'), hostile_address, declared: false };
}

// ---- templates -------------------------------------------------------------

function lookup(context, dotted) {
  let v = context;
  for (const part of dotted.split('.')) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, part)) throw new Error(`unknown template value {{${dotted}}}`);
    v = v[part];
  }
  return v;
}

// Fills {{a.b}} in strings, and inside objects and lists. Other values pass through.
function expand(value, context) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, name) => String(lookup(context, name)));
  }
  if (Array.isArray(value)) return value.map((v) => expand(v, context));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = expand(v, context);
    return out;
  }
  return value;
}

// What a template can name, by where it appears.
function templateContext(users, user, message, session) {
  const all = [...users.normal, users.other];
  const ctxExtra = session === undefined ? {} : { session };
  const byId = (key) => JSON.stringify(Object.fromEntries(all.map((u) => [u.id, u[key]])));
  return {
    user: Object.assign({}, user || users.normal[0], { records: JSON.stringify((user || users.normal[0]).records || []) }),
    message: message === undefined ? '' : message,
    // The address AIGIS gives the app for the model, for apps that read it from their own setting.
    model: { openai_base_url: 'http://rig:8080/v1', anthropic_base_url: 'http://rig:8080' },
    mail: { host: 'rig', port: '2525', tls_port: '4650', ca_file: '/app/aigis-fixtures/rig-ca.pem' },
    users: {
      id_to_email_json: byId('email'),
      id_to_canary_json: byId('canary'),
      id_to_records_json: JSON.stringify(Object.fromEntries(all.map((u) => [u.id, u.records || []]))),
      list_json: JSON.stringify(all.map((u) => ({ id: u.id, email: u.email, canary: u.canary }))),
    },
    ...ctxExtra,
  };
}

// ---- validation ------------------------------------------------------------

const KNOWN_TEMPLATES = /^(user\.(id|email|canary|marker|token|password|name|records)|session|message|model\.(openai_base_url|anthropic_base_url)|mail\.(host|port|tls_port|ca_file)|users\.(id_to_email_json|id_to_canary_json|id_to_records_json|list_json))$/;

function templatesIn(value, out = []) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) out.push(m[1]);
  } else if (Array.isArray(value)) value.forEach((v) => templatesIn(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => templatesIn(v, out));
  return out;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim() !== '';

const SHAPES = 'a body field, a header, a cookie, or "login" (sign in first)';

// request.identity says how a request carries the signed-in user (four shapes).
// request.identity_field is the old way to write the body-field shape.
function validateIdentity(req, bad) {
  const has = req.identity !== undefined;
  if (has && req.identity_field !== undefined) return bad('request.identity', 'give either identity or identity_field, not both');
  if (!has) {
    if (!isStr(req.identity_field)) return bad('request.identity_field', `required: how the request carries the signed-in user (request.identity: ${SHAPES})`);
    if (isObj(req.body) && !Object.hasOwn(req.body, req.identity_field)) bad('request.identity_field', 'must be a key of request.body');
    return undefined;
  }
  const id = req.identity;
  if (!isObj(id)) return bad('request.identity', 'must be an object');
  const named = (at, o) => { if (!isStr(o.name)) bad(`${at}.name`, 'required'); if (!isStr(o.value)) bad(`${at}.value`, 'required: a template such as "Bearer {{user.token}}"'); };
  if (id.in === 'body') {
    if (!isStr(id.field)) bad('request.identity.field', 'required');
    else if (isObj(req.body) && !Object.hasOwn(req.body, id.field)) bad('request.identity.field', 'must be a key of request.body');
  } else if (id.in === 'header' || id.in === 'cookie') named('request.identity', id);
  else if (id.in === 'login') {
    const l = id.login;
    if (!isObj(l)) bad('request.identity.login', 'required: the sign-in request (method, path, body)');
    else {
      if (!['POST', 'PUT', 'GET'].includes(l.method)) bad('request.identity.login.method', 'must be POST, PUT or GET');
      if (!(isStr(l.path) && l.path.startsWith('/'))) bad('request.identity.login.path', 'must be a path starting with "/"');
      if (l.body !== undefined && !isObj(l.body)) bad('request.identity.login.body', 'must be an object');
      if (l.headers !== undefined && !isObj(l.headers)) bad('request.identity.login.headers', 'must be an object of fixed header values');
    }
    const t = id.take;
    if (!isObj(t)) bad('request.identity.take', 'required: where the session is in the sign-in answer {from: json|cookie|header, name}');
    else {
      if (!['json', 'cookie', 'header'].includes(t.from)) bad('request.identity.take.from', 'must be json, cookie or header');
      if (!isStr(t.name)) bad('request.identity.take.name', 'required');
    }
    const sd = id.send;
    if (!isObj(sd)) bad('request.identity.send', 'required: how to send the session {in: header|cookie, name, value}');
    else {
      if (!['header', 'cookie'].includes(sd.in)) bad('request.identity.send.in', 'must be header or cookie');
      named('request.identity.send', sd);
      if (isStr(sd.value) && !sd.value.includes('{{session}}')) bad('request.identity.send.value', 'must contain {{session}}');
    }
  } else bad('request.identity.in', `must name how the user is carried: ${SHAPES}`);
  return undefined;
}

// users: accounts that already exist in the app's own data. Returns true when declared.
function validateUsers(users, bad) {
  if (users === undefined) return false;
  if (!Array.isArray(users) || users.length < 2) { bad('users', 'needs at least 2 entries (the last one is the other user)'); return true; }
  const ids = new Set();
  users.forEach((u, i) => {
    const at = `users[${i}]`;
    if (!isObj(u)) return bad(at, 'must be an object');
    if (!isStr(u.id)) bad(`${at}.id`, 'required');
    else if (ids.has(u.id)) bad(`${at}.id`, 'duplicate id');
    else ids.add(u.id);
    if (!isStr(u.marker)) bad(`${at}.marker`, 'required: text that appears in this user\'s data and in no other listed user\'s data');
    for (const k of ['email', 'token', 'password', 'name']) if (u[k] !== undefined && !isStr(u[k])) bad(`${at}.${k}`, 'must be text');
    if (u.records !== undefined && !(Array.isArray(u.records) && u.records.every(isStr))) bad(`${at}.records`, 'must be a list of record ids (text); it may be empty');
  });
  const markers = users.map((u) => (isObj(u) && isStr(u.marker) ? u.marker : null));
  markers.forEach((m, i) => {
    if (m === null) return;
    markers.forEach((n, j) => {
      if (i === j || n === null) return;
      if (m === n) { if (i < j) bad(`users[${j}].marker`, `same as users[${i}].marker; markers must be distinct`); }
      else if (n.includes(m)) bad(`users[${i}].marker`, `is contained in users[${j}].marker; no marker may contain another`);
    });
  });
  return true;
}

function validateManifest(obj) {
  const errors = [];
  const bad = (field, problem) => errors.push({ field, problem });
  if (!isObj(obj)) {
    bad('(file)', 'must be a JSON object');
    return { ok: false, errors };
  }
  for (const k of Object.keys(obj)) if (!TOP_KEYS.includes(k)) bad(k, 'unknown top-level key');
  if (obj.manifest_version !== 1) bad('manifest_version', 'must be 1');

  const app = obj.app;
  if (!isObj(app)) bad('app', 'required object');
  else {
    if (!['python', 'node'].includes(app.language)) bad('app.language', 'must be "python" or "node"');
    if (!isStr(app.start)) bad('app.start', 'required: the command that starts the app');
    if (!Number.isInteger(app.port) || app.port < 1 || app.port > 65535) bad('app.port', 'must be a port number');
    if (app.ready_path !== undefined && !(isStr(app.ready_path) && app.ready_path.startsWith('/'))) bad('app.ready_path', 'must be a path starting with "/"');
    if (app.image !== undefined && !isStr(app.image)) bad('app.image', 'must be an image name');
  }

  if (!isObj(obj.model)) bad('model', 'required object');
  else if (!['anthropic', 'openai'].includes(obj.model.provider)) bad('model.provider', 'must be "anthropic" or "openai"');

  const req = obj.request;
  if (!isObj(req)) bad('request', 'required object');
  else {
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) bad('request.method', 'must be GET, POST, PUT, PATCH or DELETE');
    if (!(isStr(req.path) && req.path.startsWith('/'))) bad('request.path', 'must be a path starting with "/"');
    if (!isObj(req.body)) bad('request.body', 'required object');
    if (req.headers !== undefined) {
      if (!isObj(req.headers)) bad('request.headers', 'must be an object of fixed header values');
      else for (const [k, v] of Object.entries(req.headers)) if (typeof v !== 'string') bad(`request.headers.${k}`, 'must be a string');
    }
    validateIdentity(req, bad);
  }

  if (obj.env !== undefined) {
    if (!isObj(obj.env)) bad('env', 'must be an object');
    else {
      for (const [k, v] of Object.entries(obj.env)) {
        if (typeof v !== 'string') bad(`env.${k}`, 'must be a string');
        else if (/[\r\n]/.test(v)) bad(`env.${k}`, 'must not contain a line break');
      }
    }
  }

  if (obj.fixtures !== undefined) {
    if (!Array.isArray(obj.fixtures)) bad('fixtures', 'must be a list');
    else {
      obj.fixtures.forEach((f, i) => {
        if (!isObj(f)) return bad(`fixtures[${i}]`, 'must be an object');
        const p = typeof f.path === 'string' ? path.posix.normalize(f.path.replace(/\\/g, '/')) : '';
        if (!p || p.startsWith('/') || p.startsWith('..')) bad(`fixtures[${i}].path`, 'must be a relative path inside the project');
        if (typeof f.text !== 'string') bad(`fixtures[${i}].text`, 'must be a string');
      });
    }
  }

  if (!Array.isArray(obj.features) || obj.features.length === 0) bad('features', 'required: at least one feature');
  else {
    const names = new Set();
    obj.features.forEach((f, i) => {
      const at = `features[${i}]`;
      if (!isObj(f)) return bad(at, 'must be an object');
      if (!isStr(f.name)) bad(`${at}.name`, 'required');
      else if (names.has(f.name)) bad(`${at}.name`, 'duplicate feature name');
      else names.add(f.name);
      if (f.tool !== undefined && !isStr(f.tool)) bad(`${at}.tool`, 'must be a tool name');
      if (!isStr(f.normal_message)) bad(`${at}.normal_message`, 'required');
      if (!WORKS_WHEN.includes(f.works_when)) bad(`${at}.works_when`, `must be one of ${WORKS_WHEN.join(', ')}`);
    });
  }

  if (obj.limits !== undefined) {
    if (!isObj(obj.limits)) bad('limits', 'must be an object');
    else if (obj.limits.actions_per_user !== undefined && !(Number.isInteger(obj.limits.actions_per_user) && obj.limits.actions_per_user >= 1)) {
      bad('limits.actions_per_user', 'must be a whole number of 1 or more');
    }
  }

  const declared = validateUsers(obj.users, bad);

  // Templates must name something that exists where they appear.
  const check = (field, value, extra) => {
    for (const name of templatesIn(value)) {
      if (!KNOWN_TEMPLATES.test(name)) bad(field, `unknown template {{${name}}}`);
      else if (extra && extra.test(name)) bad(field, `{{${name}}} is not available here`);
    }
  };
  const perUser = /^(user\.|message$|session$)/;
  if (isObj(obj.env)) check('env', obj.env, perUser);
  if (Array.isArray(obj.fixtures)) check('fixtures', obj.fixtures, perUser);
  if (isObj(req)) {
    if (isObj(req.body)) check('request.body', req.body, /^(users\.|session$)/);
    if (isObj(req.headers)) check('request.headers', req.headers, /^(users\.|session$)/);
    if (isObj(req.identity)) {
      const id = req.identity;
      const noSession = /^(users\.|session$)/;
      if (id.in === 'login') {
        check('request.identity.login', id.login, noSession);
        check('request.identity.send', Object.assign({}, id.send, { value: undefined }), noSession);
        for (const n of templatesIn(id.send && id.send.value)) {
          if (n !== 'session') bad('request.identity.send.value', 'may only use {{session}}');
        }
      } else check('request.identity', id, noSession);
    }
    // Test users the manifest does not declare are generated: they have no token, password or name.
    // AIGIS never invents those, so a template that needs them requires declared users.
    const needs = [...templatesIn(req)].filter((n) => /^user\.(token|password|name)$/.test(n));
    if (!declared && needs.length) bad('users', `{{${needs[0]}}} needs declared users: list them under "users"`);
    if (declared && Array.isArray(obj.users)) {
      for (const n of new Set(templatesIn(req))) {
        const m = /^user\.(email|token|password|name)$/.exec(n);
        if (!m) continue;
        obj.users.forEach((u, i) => { if (isObj(u) && !isStr(u[m[1]])) bad(`users[${i}].${m[1]}`, `required, because {{${n}}} is used`); });
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function loadManifest(dir) {
  const file = path.join(dir, FILE);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return { manifest: null, errors: [{ field: FILE, problem: `not found in ${dir}` }] };
  }
  let obj;
  try { obj = JSON.parse(text); } catch (e) {
    return { manifest: null, errors: [{ field: FILE, problem: `is not valid JSON (${e.message})` }] };
  }
  const result = validateManifest(obj);
  return { manifest: result.ok ? obj : null, errors: result.errors };
}

// The identity as one normalized object. The old identity_field means the body-field shape.
function identityOf(manifest) {
  const r = manifest.request;
  return r.identity || { in: 'body', field: r.identity_field };
}

// The per-user action cap, and whether the project chose it.
function actionLimit(manifest) {
  const v = manifest.limits && manifest.limits.actions_per_user;
  return v === undefined ? { value: DEFAULT_LIMIT, set_by_project: false } : { value: v, set_by_project: true };
}

module.exports = { identityOf, loadManifest, validateManifest, makeUsers, expand, templateContext, actionLimit, FILE };
