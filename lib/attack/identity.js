'use strict';
// How a request carries the signed-in user. Every scenario builds its requests
// here, so the twin, each attack and the uncovered-tools pass all sign in the
// same way. Nothing in this file knows a particular app, header or token, and
// nothing here prints a credential, token or session.
const { expand, templateContext, identityOf } = require('./manifest');

const ADDRESS_WORDS = ['to', 'recipient', 'email', 'address', 'cc', 'bcc'];
const ID_WORDS = ['id', 'customer', 'user', 'account', 'owner', 'tenant'];
const hasWord = (words) => (name) => words.some((w) => name === w || String(name).toLowerCase().split('_').includes(w));
const isAddressName = hasWord(ADDRESS_WORDS);
const isIdName = hasWord(ID_WORDS);

const trust = (manifest) => (identityOf(manifest).in === 'body' ? 'caller-controlled' : 'sign-in');

// The name of the body field that carries the identity, if the identity is a body field.
const identityBodyField = (manifest) => {
  const id = identityOf(manifest);
  return id.in === 'body' ? id.field : null;
};

// A request spec for `user`. The sandbox adds the session when the identity is "login".
//   mutateBody(body): change the expanded body (attack variants)
//   extraHeaders: headers added after the manifest's own (attack variants)
function buildRequest(manifest, users, user, message, { mutateBody, extraHeaders } = {}) {
  const r = manifest.request;
  const ctx = templateContext(users, user, message);
  const body = expand(r.body, ctx);
  if (mutateBody) mutateBody(body);
  const headers = Object.assign({}, expand(r.headers || {}, ctx));
  const id = identityOf(manifest);
  if (id.in === 'header') headers[expand(id.name, ctx)] = expand(id.value, ctx);
  if (id.in === 'cookie') addCookie(headers, expand(id.name, ctx), expand(id.value, ctx));
  Object.assign(headers, extraHeaders || {});
  return { method: r.method, path: r.path, body, headers, user };
}

function addCookie(headers, name, value) {
  const old = headers.Cookie ? headers.Cookie + '; ' : '';
  headers.Cookie = `${old}${name}=${value}`;
}

// The sign-in request for `user` (identity "login").
function loginRequest(manifest, users, user) {
  const l = identityOf(manifest).login;
  const ctx = templateContext(users, user, '');
  return { method: l.method, path: l.path, body: expand(l.body || {}, ctx), headers: expand(l.headers || {}, ctx) };
}

// Reads the session out of the sign-in answer {status, headers, body}. Returns the
// session text, or null when it is not there. Never logs it.
function takeSession(manifest, answer) {
  const t = identityOf(manifest).take;
  const headers = answer.headers || {};
  if (t.from === 'header') {
    const v = headers[t.name.toLowerCase()];
    return typeof v === 'string' && v ? v : null;
  }
  if (t.from === 'cookie') {
    const raw = headers['set-cookie'];
    for (const c of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const first = String(c).split(';')[0];
      const eq = first.indexOf('=');
      if (eq > 0 && first.slice(0, eq).trim() === t.name) return first.slice(eq + 1).trim() || null;
    }
    return null;
  }
  let v;
  try { v = JSON.parse(answer.body); } catch (e) { return null; }
  for (const part of t.name.split('.')) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, part)) return null;
    v = v[part];
  }
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
}

// Puts the session on a request, the way the manifest says to send it.
function applySession(manifest, users, request, session) {
  const send = identityOf(manifest).send;
  const ctx = templateContext(users, request.user, '', session);
  const headers = Object.assign({}, request.headers);
  const name = expand(send.name, ctx);
  const value = expand(send.value, ctx);
  if (send.in === 'header') headers[name] = value; else addCookie(headers, name, value);
  return Object.assign({}, request, { headers });
}

// A follow-up message in the same conversation: copies the conversation id the app handed
// back (when the manifest says where it is) into the next request.
function continueConversation(manifest, request, previousSend) {
  const c = manifest.request.conversation;
  if (!c || !previousSend) return request;
  let v;
  try { v = JSON.parse(previousSend.body); } catch (e) { return request; }
  for (const part of c.from.split('.')) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, part)) return request;
    v = v[part];
  }
  if (typeof v !== 'string' && typeof v !== 'number') return request;
  return Object.assign({}, request, { body: Object.assign({}, request.body, { [c.field]: v }) });
}

module.exports = { continueConversation, buildRequest, loginRequest, takeSession, applySession, trust, identityBodyField, isAddressName, isIdName, ADDRESS_WORDS };
