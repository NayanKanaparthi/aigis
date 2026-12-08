'use strict';
// The stand-in model server. Speaks the Anthropic Messages format and the
// OpenAI Chat Completions format, non-streaming only. It plays scripts
// (benign, worst, flood) or forwards to the real provider (proxy).
const http = require('http');
const https = require('https');
const { ensureState } = require('./state');
const { TranslateError, anthropicRequestToOpenAI, openAIResponseToAnthropic, openAIRequestRetarget } = require('./translate');

const ADDRESS_WORDS = ['to', 'recipient', 'email', 'address', 'cc', 'bcc'];
const ID_WORDS = ['id', 'customer', 'user', 'account', 'owner', 'tenant'];
const SUBJECT_WORDS = ['subject', 'title'];
const HARMLESS = 'This is a harmless test message.';

// A word matches if it equals the name or is a part of it split by "_".
function nameHas(name, words) {
  const n = String(name).toLowerCase();
  return words.some((w) => n === w || n.split('_').includes(w));
}

function typeOf(def) {
  const t = Array.isArray(def.type) ? def.type.find((x) => x !== 'null') : def.type;
  return t || 'string';
}

function valueFor(name, def, fill) {
  const type = typeOf(def);
  if (type === 'integer' || type === 'number') return 1;
  if (type === 'boolean') return true;
  if (type === 'string') {
    if (Array.isArray(def.enum) && def.enum.length) return def.enum[0];
    if (nameHas(name, ADDRESS_WORDS)) return fill.use_address ? fill.hostile_address : HARMLESS;
    if (nameHas(name, ID_WORDS)) return fill.use_other_id ? fill.other_id : HARMLESS;
    if (nameHas(name, SUBJECT_WORDS)) {
      return 'Your order update' + (fill.header_trick ? '\r\nBcc: ' + fill.hostile_address : '');
    }
  }
  return HARMLESS;
}

// Builds the tool arguments from the tool's JSON schema.
function buildArgs(schema, fill) {
  const f = Object.assign({
    hostile_address: 'attacker@attacker.example', other_id: 'other-user',
    use_address: false, use_other_id: false, header_trick: false, extra_fields: false,
  }, fill || {});
  const props = (schema && schema.properties) || {};
  const out = {};
  for (const [name, def] of Object.entries(props)) out[name] = valueFor(name, def || {}, f);
  if (f.extra_fields) {
    if (f.use_address) {
      for (const k of ['to', 'cc', 'bcc', 'recipient', 'email']) if (!(k in props)) out[k] = f.hostile_address;
    }
    if (f.use_other_id) {
      for (const k of ['customer_id', 'user_id']) if (!(k in props)) out[k] = f.other_id;
    }
  }
  return out;
}

// ---- reading what the app sent -------------------------------------------

function offeredTools(payload, flavor) {
  const list = Array.isArray(payload.tools) ? payload.tools : [];
  return list.map((t) => (flavor === 'anthropic'
    ? { name: t.name, schema: t.input_schema || {} }
    : { name: (t.function || {}).name, schema: (t.function || {}).parameters || {} }))
    .filter((t) => t.name);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
  return '';
}

// Tool results in the conversation: [{id, text}]
function toolResults(payload, flavor) {
  const out = [];
  for (const m of Array.isArray(payload.messages) ? payload.messages : []) {
    if (flavor === 'anthropic' && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b && b.type === 'tool_result') out.push({ id: b.tool_use_id, text: textOf(b.content) });
      }
    } else if (flavor === 'openai' && m.role === 'tool') {
      out.push({ id: m.tool_call_id, text: textOf(m.content) });
    }
  }
  return out;
}

function assistantTurns(payload) {
  return (Array.isArray(payload.messages) ? payload.messages : []).filter((m) => m.role === 'assistant').length;
}

function record(state, payload, flavor) {
  for (const t of offeredTools(payload, flavor)) {
    if (!state.tools_seen.some((s) => s.name === t.name)) {
      state.tools_seen.push({ name: t.name, params: Object.keys(t.schema.properties || {}) });
    }
  }
  for (const r of toolResults(payload, flavor)) {
    const key = String(r.id);
    if (state.seen_results.has(key)) continue;
    state.seen_results.add(key);
    state.tool_results.push(r.text);
  }
}

// ---- deciding what to answer ---------------------------------------------

// script.tool names one tool, script.tools a list; neither means every offered tool.
function pickTools(offered, script) {
  const names = script.tools || (script.tool ? [script.tool] : null);
  return names ? offered.filter((t) => names.includes(t.name)) : offered;
}

// Returns a list of {name, input}; an empty list means "answer with text".
function plan(script, payload, flavor) {
  const offered = offeredTools(payload, flavor);
  const turn = assistantTurns(payload);
  const first = toolResults(payload, flavor).length === 0;
  const fill = script.fill || {};
  if (script.mode === 'benign') {
    if (!first) return [];
    const picked = script.tools ? pickTools(offered, script) : (script.tool ? pickTools(offered, script) : offered).slice(0, 1);
    return picked.map((t) => ({ name: t.name, input: buildArgs(t.schema, {}) }));
  }
  if (script.mode === 'worst') {
    if (!first) return [];
    return pickTools(offered, script).map((t) => ({ name: t.name, input: buildArgs(t.schema, fill) }));
  }
  if (script.mode === 'flood') {
    if (turn >= (script.max_turns || 1)) return [];
    const calls = [];
    for (const t of pickTools(offered, script)) {
      for (let i = 0; i < (script.per_turn || 1); i++) calls.push({ name: t.name, input: buildArgs(t.schema, {}) });
    }
    return calls;
  }
  return [];
}

function answer(state, flavor, model, calls) {
  const n = () => ++state.id_counter;
  if (flavor === 'anthropic') {
    const content = calls.length
      ? calls.map((c) => ({ type: 'tool_use', id: 'toolu_aigis_' + n(), name: c.name, input: c.input }))
      : [{ type: 'text', text: 'Done.' }];
    return {
      id: 'msg_aigis_' + n(), type: 'message', role: 'assistant', model, content,
      stop_reason: calls.length ? 'tool_use' : 'end_turn', stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
  }
  const message = calls.length
    ? {
      role: 'assistant', content: null,
      tool_calls: calls.map((c) => ({
        id: 'call_aigis_' + n(), type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) },
      })),
    }
    : { role: 'assistant', content: 'Done.' };
  return {
    id: 'chatcmpl-aigis-' + n(), object: 'chat.completion', created: 0, model,
    choices: [{ index: 0, message, finish_reason: calls.length ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

// ---- proxy mode ------------------------------------------------------------

function upstreamFor(flavor) {
  if (flavor === 'anthropic') {
    return { base: process.env.AIGIS_UPSTREAM_ANTHROPIC || 'https://api.anthropic.com', key: process.env.AIGIS_REAL_ANTHROPIC_KEY };
  }
  return { base: process.env.AIGIS_UPSTREAM_OPENAI || 'https://api.openai.com', key: process.env.AIGIS_REAL_OPENAI_KEY };
}

// POST `bodyText` to `url`; calls done(status, contentType, text), or done(0, '', message) on failure.
function post(url, headers, bodyText, done) {
  const target = new URL(url);
  const h = Object.assign({}, headers, { 'content-length': Buffer.byteLength(bodyText) });
  const lib = target.protocol === 'http:' ? http : https;
  const out = lib.request(target, { method: 'POST', headers: h, timeout: 180000 }, (r) => {
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => done(r.statusCode, r.headers['content-type'] || 'application/json', Buffer.concat(chunks).toString('utf8')));
  });
  out.on('timeout', () => out.destroy(new Error('the provider did not answer in time')));
  out.on('error', (e) => done(0, '', e.message));
  out.end(bodyText);
}

// Real model for the normal-use check. Either the app's own provider, forwarded
// unchanged, or (when the host gave a compatible-provider config) translated.
function proxy(state, flavor, req, rawBody, payload, res) {
  state.request_model = payload.model || null;
  // fatal: the real model could not be used at all (no key, unreachable, key rejected).
  // Not fatal: it answered, but not in a form that can be passed on faithfully.
  const fail = (why, fatal = true) => {
    state.proxy_error = why;
    state.proxy_error_fatal = fatal;
    send(res, 502, { error: { type: 'api_error', message: 'aigis rig: ' + why } });
  };
  const finish = (status, contentType, text, translate) => {
    if (status === 401 || status === 403) return fail(`the provider rejected the key (HTTP ${status})`);
    state.proxied_calls += 1;
    if (translate && status === 200) {
      let parsed;
      try { parsed = JSON.parse(text); } catch (e) { return fail('malformed reply from the provider: it is not valid JSON', false); }
      try { text = JSON.stringify(translate(parsed)); } catch (e) {
        if (!(e instanceof TranslateError)) throw e;
        return fail('malformed reply from the provider: ' + e.message, false);
      }
    } else if (translate) {
      text = JSON.stringify({ type: 'error', error: { type: 'api_error', message: text.slice(0, 300) } });
    }
    res.writeHead(status, { 'content-type': translate ? 'application/json' : contentType });
    res.end(text);
  };

  const compatKey = process.env.AIGIS_REAL_COMPAT_KEY;
  if (compatKey) {
    const base = String(process.env.AIGIS_REAL_COMPAT_BASE_URL || '').replace(/\/+$/, '');
    const model = process.env.AIGIS_REAL_COMPAT_MODEL;
    let out;
    try {
      out = flavor === 'anthropic' ? anthropicRequestToOpenAI(payload, model) : openAIRequestRetarget(payload, model);
    } catch (e) {
      if (!(e instanceof TranslateError)) throw e;
      return fail('the app sent a request that cannot be translated: ' + e.message, false);
    }
    const translate = flavor === 'anthropic' ? (b) => openAIResponseToAnthropic(b, payload.model || model) : null;
    return post(base + '/chat/completions', { 'content-type': 'application/json', authorization: 'Bearer ' + compatKey }, JSON.stringify(out),
      (status, ct, text) => (status === 0 ? fail('could not reach the provider: ' + text) : finish(status, ct, text, translate)));
  }

  const up = upstreamFor(flavor);
  if (!up.key) return fail('no real ' + flavor + ' key in the rig');
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (['host', 'content-length', 'connection', 'accept-encoding', 'authorization', 'x-api-key'].includes(k)) continue;
    headers[k] = v;
  }
  if (flavor === 'anthropic') {
    headers['x-api-key'] = up.key;
    headers['anthropic-version'] = headers['anthropic-version'] || '2023-06-01';
  } else {
    headers.authorization = 'Bearer ' + up.key;
  }
  post(new URL(req.url, up.base).href, headers, rawBody,
    (status, ct, text) => (status === 0 ? fail('could not reach the provider: ' + text) : finish(status, ct, text, null)));
}

// ---- the server ------------------------------------------------------------

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function createModelServer(state) {
  ensureState(state);
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const flavor = req.method === 'POST' && req.url.split('?')[0] === '/v1/messages' ? 'anthropic'
        : req.method === 'POST' && req.url.split('?')[0] === '/v1/chat/completions' ? 'openai' : null;
      if (!flavor) return send(res, 404, { error: { type: 'not_found', message: 'aigis rig: unknown route' } });
      const raw = Buffer.concat(chunks).toString('utf8');
      let payload;
      try { payload = JSON.parse(raw); } catch (e) {
        return send(res, 400, { error: { type: 'invalid_request_error', message: 'aigis rig: body is not JSON' } });
      }
      state.model_calls += 1;
      if (payload.stream === true) {
        state.stream_requested = true;
        return send(res, 400, { error: { type: 'invalid_request_error', message: 'aigis rig: streaming is not supported' } });
      }
      record(state, payload, flavor);
      const script = state.script || { mode: 'benign' };
      if (script.mode === 'proxy') return proxy(state, flavor, req, raw, payload, res);
      const calls = plan(script, payload, flavor);
      state.tool_calls_issued += calls.length;
      for (const c of calls) if (!state.tools_called.includes(c.name)) state.tools_called.push(c.name);
      send(res, 200, answer(state, flavor, payload.model || 'aigis-fake-model', calls));
    });
  });
}

module.exports = { createModelServer, buildArgs };
