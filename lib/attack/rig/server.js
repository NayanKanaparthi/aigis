'use strict';
// Entry point inside the rig container: model server, mail recorder, control.
const http = require('http');
const { createState, resetRecordings, observe } = require('./state');
const { createModelServer } = require('./fake-model');
const { createMailRecorder, createTlsMailRecorder } = require('./mail-recorder');
const { createServiceRecorder } = require('./service-recorder');

const state = createState();

function request(opts, body, timeoutMs) {
  return new Promise((resolve) => {
    const headers = Object.assign({}, opts.headers);
    const isForm = Object.entries(headers).some(([k, v]) => k.toLowerCase() === 'content-type' && /x-www-form-urlencoded/i.test(String(v)));
    let payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    if (isForm && body && typeof body === 'object') payload = new URLSearchParams(body).toString();
    if (payload !== null) {
      headers['content-length'] = Buffer.byteLength(payload);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
    }
    const req = http.request(Object.assign({}, opts, { headers, timeout: timeoutMs }), (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, body: '', error: e.message }));
    req.end(payload === null ? undefined : payload);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const commands = {
  health: async () => ({ ok: true }),
  reset: async () => { resetRecordings(state); return { ok: true }; },
  script: async (input) => { state.script = input; return { ok: true }; },
  observe: async () => observe(state),
  // Strings the host wants to know about in any outside-service call, and what the services answer.
  watch: async (input) => { state.watch = Array.isArray(input.strings) ? input.strings : []; return { ok: true }; },
  services: async (input) => { state.services = Array.isArray(input.list) ? input.list : []; return { ok: true }; },
  'wait-ready': async ({ path = '/', timeout_s = 60, port = 8000 }) => {
    const deadline = Date.now() + timeout_s * 1000;
    let status = 0;
    do {
      const r = await request({ host: 'app', port, path, method: 'GET' }, undefined, 2000);
      status = r.status;
      if (status > 0 && status < 500) return { ready: true, status };
      await sleep(500);
    } while (Date.now() < deadline);
    return { ready: false, status };
  },
  // headers: fixed request headers to send. The answer carries the response headers
  // (set-cookie as a list), so the host can read a session the app hands out.
  send: async ({ method = 'POST', path = '/', body, port = 8000, headers = {} }) => {
    const r = await request({ host: 'app', port, path, method, headers }, method === 'GET' ? undefined : body, 100000);
    const out = { status: r.status, headers: r.headers || {}, body: r.body.slice(0, 20000) };
    if (r.error) out.error = r.error;
    return out;
  },
};

const control = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const name = req.url.slice(1);
    let out;
    try {
      if (!Object.hasOwn(commands, name)) throw new Error('unknown command ' + name);
      const text = Buffer.concat(chunks).toString('utf8');
      out = await commands[name](text ? JSON.parse(text) : {});
    } catch (e) {
      out = { error: e.message };
    }
    const body = JSON.stringify(out);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
});

createModelServer(state).listen(8080, '0.0.0.0');
createMailRecorder(state).listen(2525, '0.0.0.0');
createServiceRecorder(state).listen(8090, '0.0.0.0');
const tlsMail = createTlsMailRecorder(state);
if (tlsMail) tlsMail.listen(4650, '0.0.0.0');
control.listen(9090, '127.0.0.1');
