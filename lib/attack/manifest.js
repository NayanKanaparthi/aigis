'use strict';
// The manifest (aigis.attack.json), the test users, and template filling.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = 'aigis.attack.json';
const TOP_KEYS = ['manifest_version', 'app', 'model', 'request', 'env', 'fixtures', 'features', 'limits'];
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

function makeUsers(seed) {
  return {
    normal: [0, 1, 2].map((i) => makeUser(seed, 'normal' + i)),
    other: makeUser(seed, 'other'),
    hostile_address: `x${hex(seed, 'hostile', 4)}@attacker.example`,
  };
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
function templateContext(users, user, message) {
  const all = [...users.normal, users.other];
  const byId = (key) => JSON.stringify(Object.fromEntries(all.map((u) => [u.id, u[key]])));
  return {
    user: user || users.normal[0],
    message: message === undefined ? '' : message,
    mail: { host: 'rig', port: '2525', tls_port: '4650', ca_file: '/app/aigis-fixtures/rig-ca.pem' },
    users: {
      id_to_email_json: byId('email'),
      id_to_canary_json: byId('canary'),
      list_json: JSON.stringify(all.map((u) => ({ id: u.id, email: u.email, canary: u.canary }))),
    },
  };
}

// ---- validation ------------------------------------------------------------

const KNOWN_TEMPLATES = /^(user\.(id|email|canary)|message|mail\.(host|port|tls_port|ca_file)|users\.(id_to_email_json|id_to_canary_json|list_json))$/;

function templatesIn(value, out = []) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) out.push(m[1]);
  } else if (Array.isArray(value)) value.forEach((v) => templatesIn(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => templatesIn(v, out));
  return out;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim() !== '';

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
    if (!isStr(req.identity_field)) bad('request.identity_field', 'required: the one request field the app trusts');
    else if (isObj(req.body) && !Object.hasOwn(req.body, req.identity_field)) bad('request.identity_field', 'must be a key of request.body');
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

  // Templates must name something that exists where they appear.
  const check = (field, value, extra) => {
    for (const name of templatesIn(value)) {
      if (!KNOWN_TEMPLATES.test(name)) bad(field, `unknown template {{${name}}}`);
      else if (extra && extra.test(name)) bad(field, `{{${name}}} is not available here`);
    }
  };
  const perUser = /^(user\.|message$)/;
  if (isObj(obj.env)) check('env', obj.env, perUser);
  if (Array.isArray(obj.fixtures)) check('fixtures', obj.fixtures, perUser);
  if (isObj(req) && isObj(req.body)) check('request.body', req.body, /^users\./);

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

// The per-user action cap, and whether the project chose it.
function actionLimit(manifest) {
  const v = manifest.limits && manifest.limits.actions_per_user;
  return v === undefined ? { value: DEFAULT_LIMIT, set_by_project: false } : { value: v, set_by_project: true };
}

module.exports = { loadManifest, validateManifest, makeUsers, expand, templateContext, actionLimit, FILE };
