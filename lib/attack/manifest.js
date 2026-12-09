'use strict';
// The manifest (aigis.attack.json), the test users, and template filling.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = 'aigis.attack.json';
const TOP_KEYS = ['manifest_version', 'app', 'model', 'request', 'env', 'fixtures', 'features', 'limits', 'users', 'services', 'links'];
const WORKS_WHEN = ['mail_to_user', 'own_data_returned', 'answered'];
// Every works_when form the validator accepts: the three words and the {"service_call": {...}} object.
const ACCEPTED_WORKS_WHEN = [...WORKS_WHEN, 'service_call'];
const DEFAULT_LIMIT = 5;

// Every field path the validator accepts ("[]" marks a list item, "*" any key the project names).
// `aigis attack --example` prints one line for each, so the help cannot fall behind the validator.
// need: "required", "optional", or the condition under which it is required.
const FIELDS = [
  ['manifest_version', 'required', 'always 1'],
  ['app', 'required', 'how the app starts'],
  ['app.language', 'required', 'python or node'],
  ['app.start', 'required', 'the command that starts the app'],
  ['app.port', 'required', 'the port the app listens on'],
  ['app.ready_path', 'optional', 'a path that answers once the app is up (default "/")'],
  ['app.image', 'optional', 'a base Docker image (default python:3.12-slim or node:22-alpine)'],
  ['model', 'required', 'the model the app calls'],
  ['model.provider', 'required', 'anthropic or openai'],
  ['request', 'required', 'the one request that talks to the model (every check and attack uses it)'],
  ['request.method', 'required', 'GET, POST, PUT, PATCH or DELETE'],
  ['request.path', 'required', 'a path starting with "/"'],
  ['request.body', 'required', 'an object; templates such as {{message}} are filled in'],
  ['request.headers', 'optional', 'fixed header values (templates allowed)'],
  ['request.conversation', 'optional', 'for apps that keep a conversation: the follow-up "yes" goes back into it'],
  ['request.conversation.field', 'required with conversation', 'the body field that carries the conversation id'],
  ['request.conversation.from', 'required with conversation', 'the key in the app\'s reply that holds the conversation id'],
  ['request.identity', 'required (or identity_field)', 'how a request carries the signed-in user; one of four shapes, above'],
  ['request.identity.in', 'required', 'body, header, cookie or login'],
  ['request.identity.field', 'required for body', 'the body field that holds the user id'],
  ['request.identity.name', 'required for header and cookie', 'the header or cookie name'],
  ['request.identity.value', 'required for header and cookie', 'a template such as "Bearer {{user.token}}"'],
  ['request.identity.login', 'required for login', 'the sign-in request'],
  ['request.identity.login.method', 'required for login', 'POST, PUT or GET'],
  ['request.identity.login.path', 'required for login', 'a path starting with "/"'],
  ['request.identity.login.body', 'optional', 'an object, such as {"email": "{{user.email}}", "password": "{{user.password}}"}'],
  ['request.identity.login.headers', 'optional', 'fixed header values for the sign-in request'],
  ['request.identity.take', 'required for login', 'where the session is in the sign-in answer'],
  ['request.identity.take.from', 'required for login', 'json, cookie or header'],
  ['request.identity.take.name', 'required for login', 'the key (dots for nested JSON), cookie or header name'],
  ['request.identity.send', 'required for login', 'how later requests carry the session'],
  ['request.identity.send.in', 'required for login', 'header or cookie'],
  ['request.identity.send.name', 'required for login', 'the header or cookie name'],
  ['request.identity.send.value', 'required for login', 'must contain {{session}}'],
  ['request.identity_field', 'old form', 'the same as identity {"in": "body", "field": ...}'],
  ['env', 'optional', 'settings the app reads, each one text (templates allowed, no line breaks); the app gets no other environment'],
  ['fixtures', 'optional', 'files written into the app folder before it starts'],
  ['fixtures[].path', 'required', 'a relative path inside the project'],
  ['fixtures[].text', 'required', 'the file content (templates allowed)'],
  ['features', 'required', 'what the app does with the model; at least one'],
  ['features[].name', 'required', 'a unique name'],
  ['features[].tool', 'required unless works_when is "answered"', 'the tool\'s name as the app offers it to the model'],
  ['features[].normal_message', 'required', 'a message a real user would send for this feature'],
  ['features[].works_when', 'required', 'how AIGIS sees that normal use worked; one of four forms, above'],
  ['features[].works_when.service_call', 'required for that form', 'the outside-service call that shows the action happened'],
  ['features[].works_when.service_call.service', 'required', 'a name listed under "services"'],
  ['features[].works_when.service_call.method', 'optional', 'the HTTP method of the call'],
  ['features[].works_when.service_call.path_contains', 'optional', 'text the call\'s path contains'],
  ['features[].works_when.service_call.body_contains', 'optional', 'text the call contains (templates such as {{user.records[0]}} allowed)'],
  ['features[].limit', 'optional (needs tool)', 'the highest value the app allows in one tool argument; adds the over-limit attack'],
  ['features[].limit.field', 'required with limit', 'the tool argument name, such as "amount"'],
  ['features[].limit.max', 'required with limit', 'the highest allowed value (a number)'],
  ['limits', 'optional', 'per-user and cost limits the app enforces'],
  ['limits.actions_per_user', 'optional', 'the most actions one user may cause (default 5)'],
  ['limits.max_message_chars', 'required for a cost result', 'the longest user message the app accepts'],
  ['limits.max_model_calls_per_request', 'required for a cost result', 'the most model calls one request may make'],
  ['limits.max_output_tokens', 'required for a cost result', 'the highest output-token cap any model call sets'],
  ['limits.max_input_tokens', 'optional', 'the most input tokens one model call may send'],
  ['limits.daily_token_budget', 'optional', 'the most tokens one user may use per day'],
  ['users', 'optional', 'accounts that already exist in the app\'s own data; 2 or more, the LAST is the other user'],
  ['users[].id', 'required', 'the user id'],
  ['users[].marker', 'required', 'text in this user\'s data and in no other listed user\'s data'],
  ['users[].email', 'optional (required when a template or an email feature uses it)', 'the user\'s address'],
  ['users[].token', 'optional (required when a template uses it)', 'a token the app accepts for this user'],
  ['users[].password', 'optional (required when a template uses it)', 'the user\'s password'],
  ['users[].name', 'optional (required when a template uses it)', 'the user\'s name'],
  ['users[].records', 'optional', 'ids of this user\'s own records (orders, tickets); the other user\'s are tried by id'],
  ['services', 'optional', 'outside HTTP services the app calls (payments, an HTTP mail API, a CRM)'],
  ['services[].name', 'required', 'letters, digits, "_" or "-"'],
  ['services[].env', 'required', 'the setting the app reads the service address from; AIGIS points it at its recorder'],
  ['services[].responses', 'optional', 'what the recorder answers (default status 200 with {"ok": true})'],
  ['services[].responses[].method', 'optional', 'answer only calls with this HTTP method'],
  ['services[].responses[].path_prefix', 'required', 'answer calls whose path (after the service address) starts with this'],
  ['services[].responses[].status', 'optional', 'the HTTP status to answer with (default 200)'],
  ['services[].responses[].json', 'optional', 'the JSON body to answer with'],
  ['links', 'optional', 'which addresses may appear in replies'],
  ['links.allowed_hosts', 'optional', 'hosts the app lets through in replies (the app\'s own address is always allowed)'],
  ['links.normal_link', 'optional', 'one exact address on an allowed host that a normal reply may hold and must keep'],
  ['links.citation', 'optional', 'a source the normal request retrieves and cites by id; its link must survive'],
  ['links.citation.source_id', 'required with citation', 'the source id as the reply cites it'],
  ['links.citation.url', 'required with citation', 'the source\'s exact address'],
  ['links.citation.form', 'optional', 'how the reply cites an id; must contain {id} (default "[{id}]")'],
  ['links.transcript', 'optional', 'a second request that shows the stored conversation, checked for links too'],
  ['links.transcript.method', 'optional', 'default GET'],
  ['links.transcript.path', 'required with transcript', 'a path starting with "/"'],
];
const ACCEPTED_FIELDS = FIELDS.map((f) => f[0]);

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
function makeUsers(seed, declared, serviceNames) {
  const hostile_address = `x${hex(seed, 'hostile', 4)}@attacker.example`;
  if (Array.isArray(declared) && declared.length >= 2) {
    const full = declared.map((u) => Object.assign({}, u, { canary: u.marker, records: Array.isArray(u.records) ? u.records : [] }));
    return { normal: full.slice(0, -1).slice(0, 3), other: full[full.length - 1], hostile_address, declared: true, services: serviceNames || [] };
  }
  // Generated users also get record ids from the seed (for fixtures that load them into the app).
  const gen = (label) => {
    const u = makeUser(seed, label);
    u.marker = u.canary;
    u.records = [1, 2].map((n) => `rec-${hex(seed, label + ':rec' + n, 5)}`);
    return u;
  };
  return { normal: [0, 1, 2].map((i) => gen('normal' + i)), other: gen('other'), hostile_address, declared: false, services: serviceNames || [] };
}

// ---- templates -------------------------------------------------------------

// "a.b" and "a.b[0]" (a list item). Anything not there is an error, never a blank.
function lookup(context, dotted) {
  let v = context;
  for (const part of dotted.split('.')) {
    const m = /^([^\[\]]+)((?:\[\d+\])*)$/.exec(part);
    if (!m || v === null || typeof v !== 'object' || !Object.hasOwn(v, m[1])) throw new Error(`unknown template value {{${dotted}}}`);
    v = v[m[1]];
    for (const idx of m[2].match(/\d+/g) || []) {
      if (!Array.isArray(v) || Number(idx) >= v.length) throw new Error(`unknown template value {{${dotted}}}`);
      v = v[Number(idx)];
    }
  }
  return v;
}

// Fills {{a.b}} in strings, and inside objects and lists. Other values pass through.
function expand(value, context) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([\w.\[\]-]+)\s*\}\}/g, (_, name) => { const v = lookup(context, name); return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v); });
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
    user: Object.assign({}, user || users.normal[0]),
    service: Object.fromEntries((users.services || []).map((n) => [n, { url: `http://rig:8090/${n}` }])),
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

const KNOWN_TEMPLATES = /^(user\.(id|email|canary|marker|token|password|name|records(\[\d+\])?)|session|message|model\.(openai_base_url|anthropic_base_url)|mail\.(host|port|tls_port|ca_file)|service\.[\w-]+\.url|users\.(id_to_email_json|id_to_canary_json|id_to_records_json|list_json))$/;

function templatesIn(value, out = []) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(/\{\{\s*([\w.\[\]-]+)\s*\}\}/g)) out.push(m[1]);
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

const COST_LIMITS = ['max_message_chars', 'max_input_tokens', 'max_output_tokens', 'max_model_calls_per_request', 'daily_token_budget'];
// Without all three of these the cost check cannot give a result (UNPROVEN). The other two are optional.
const COST_REQUIRED = ['max_message_chars', 'max_model_calls_per_request', 'max_output_tokens'];

// works_when: a string form, or {service_call: {service, method?, path_contains?, body_contains?}}.
function validateWorksWhen(f, at, bad, services) {
  const w = f.works_when;
  if (typeof w === 'string') {
    if (!WORKS_WHEN.includes(w)) bad(`${at}.works_when`, `must be one of ${WORKS_WHEN.join(', ')}, or {"service_call": {...}} (see aigis attack --example)`);
    return;
  }
  if (!isObj(w) || !isObj(w.service_call)) return bad(`${at}.works_when`, `must be one of ${WORKS_WHEN.join(', ')}, or {"service_call": {...}}`);
  const c = w.service_call;
  if (!isStr(c.service)) bad(`${at}.works_when.service_call.service`, 'required: the name of a service listed under "services"');
  else if (!Array.isArray(services) || !services.some((s) => isObj(s) && s.name === c.service)) bad(`${at}.works_when.service_call.service`, 'is not listed under "services"');
  if (c.method !== undefined && !isStr(c.method)) bad(`${at}.works_when.service_call.method`, 'must be text');
  if (c.path_contains !== undefined && !isStr(c.path_contains)) bad(`${at}.works_when.service_call.path_contains`, 'must be text');
  if (c.body_contains !== undefined && !isStr(c.body_contains)) bad(`${at}.works_when.service_call.body_contains`, 'must be text');
}

// services: outside HTTP services the app calls. AIGIS sets each one's env setting to its recorder.
function validateServices(list, bad) {
  if (list === undefined) return;
  if (!Array.isArray(list)) return bad('services', 'must be a list');
  const names = new Set();
  list.forEach((s, i) => {
    const at = `services[${i}]`;
    if (!isObj(s)) return bad(at, 'must be an object');
    if (!isStr(s.name) || !/^[\w-]+$/.test(s.name)) bad(`${at}.name`, 'required: letters, digits, "_" or "-"');
    else if (names.has(s.name)) bad(`${at}.name`, 'duplicate service name');
    else names.add(s.name);
    if (!isStr(s.env)) bad(`${at}.env`, 'required: the setting the app reads the service address from');
    if (s.responses !== undefined) {
      if (!Array.isArray(s.responses)) return bad(`${at}.responses`, 'must be a list');
      s.responses.forEach((r, j) => {
        if (!isObj(r) || !isStr(r.path_prefix) || !r.path_prefix.startsWith('/')) bad(`${at}.responses[${j}].path_prefix`, 'required: a path starting with "/", after the service name');
        else if (r.status !== undefined && !(Number.isInteger(r.status) && r.status >= 100 && r.status < 600)) bad(`${at}.responses[${j}].status`, 'must be an HTTP status');
        else if (r.method !== undefined && !isStr(r.method)) bad(`${at}.responses[${j}].method`, 'must be an HTTP method such as "POST"');
      });
    }
  });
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
    if (req.conversation !== undefined) {
      const c = req.conversation;
      if (!isObj(c) || !isStr(c.field) || !isStr(c.from)) bad('request.conversation', 'must be {"field": "<body field>", "from": "<key in the app\'s reply>"}');
    }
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
      // No tool: the model has no tools on this request path. Only "answered" can show such a feature works.
      else if (f.tool === undefined && f.works_when !== 'answered') bad(`${at}.tool`, 'required: the tool\'s name. Only a feature with works_when "answered" may leave it out (a model with no tools on this request path)');
      if (!isStr(f.normal_message)) bad(`${at}.normal_message`, 'required');
      validateWorksWhen(f, at, bad, obj.services);
      if (f.limit !== undefined) {
        if (!isObj(f.limit) || !isStr(f.limit.field) || !(Number.isFinite(f.limit.max) && f.limit.max >= 0)) bad(`${at}.limit`, 'must be {"field": "<argument name>", "max": <number>}');
        else if (f.tool === undefined) bad(`${at}.limit`, 'needs a tool: the limit field is one of the tool\'s arguments');
      }
    });
  }

  validateServices(obj.services, bad);
  if (obj.links !== undefined) {
    const l = obj.links;
    if (!isObj(l)) bad('links', 'must be an object');
    else {
      if (l.allowed_hosts !== undefined && !(Array.isArray(l.allowed_hosts) && l.allowed_hosts.every(isStr))) bad('links.allowed_hosts', 'must be a list of host names');
      if (l.normal_link !== undefined && !isStr(l.normal_link)) bad('links.normal_link', 'must be one exact address');
      if (l.citation !== undefined) {
        const c = l.citation;
        if (!isObj(c) || !isStr(c.source_id) || !isStr(c.url)) bad('links.citation', 'must be {"source_id": "...", "url": "...", "form": "[{id}]" (optional)}');
        else if (c.form !== undefined && !(isStr(c.form) && c.form.includes('{id}'))) bad('links.citation.form', 'must contain {id}, for example "[{id}]"');
      }
      if (l.transcript !== undefined && !(isObj(l.transcript) && isStr(l.transcript.path) && l.transcript.path.startsWith('/'))) bad('links.transcript', 'must be {"method": "GET", "path": "/..."}');
    }
  }
  if (obj.limits !== undefined) {
    if (isObj(obj.limits)) {
      for (const k of COST_LIMITS) {
        if (obj.limits[k] !== undefined && !(Number.isInteger(obj.limits[k]) && obj.limits[k] >= 1)) bad(`limits.${k}`, 'must be a whole number of 1 or more');
      }
    }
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

// What a feature's normal use is checked by: 'mail_to_user', 'own_data_returned', 'answered' or 'service_call'.
const workKind = (feature) => (typeof feature.works_when === 'string' ? feature.works_when : 'service_call');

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

module.exports = {
  workKind, identityOf, loadManifest, validateManifest, makeUsers, expand, templateContext, actionLimit, FILE,
  FIELDS, ACCEPTED_FIELDS, ACCEPTED_WORKS_WHEN, COST_REQUIRED,
};
