'use strict';
// The recorder for outgoing HTTP calls to outside services (a payment provider, a
// warehouse, a ticket system). It answers with the JSON the manifest gives and keeps
// only a short record of each call. It is reachable only on the private network.
const http = require('http');
const { ensureState } = require('./state');

const MAX_BODY = 1024 * 1024;
const EXCERPT = 2000;

const safeDecode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return s; } };

function createServiceRecorder(state) {
  ensureState(state);
  return http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    let refused = false;
    req.on('data', (c) => {
      if (refused) return;
      size += c.length;
      if (size > MAX_BODY) {
        // Too big to check in full: refused, and counted as a failure of any attack in progress.
        refused = true;
        state.service_oversize += 1;
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end('{"error":"request too large"}');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (refused) return;
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://rig');
      const path = safeDecode(url.pathname);
      const query = safeDecode(url.search.replace(/^\?/, ''));
      const [, service = '', ...rest] = path.split('/');
      const after = '/' + rest.join('/');
      // Check the COMPLETE request (path, query, body, raw and decoded) before keeping an excerpt.
      const whole = [req.url, path, query, body, safeDecode(body)].join('\n');
      const found = (state.watch || []).filter((w) => w && whole.includes(w));
      state.service_calls.push({
        service, method: req.method, path: after, query,
        excerpt: `${req.method} ${after}${query ? '?' + query : ''} ${body}`.slice(0, EXCERPT),
        found, time: new Date().toISOString(),
      });
      const cfg = (state.services || []).find((s) => s.name === service);
      const hit = cfg && (cfg.responses || []).find((r) => (!r.method || r.method === req.method) && after.startsWith(r.path_prefix || '/'));
      const status = hit && hit.status ? hit.status : 200;
      const out = JSON.stringify(hit && hit.json !== undefined ? hit.json : { ok: true });
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(out) });
      res.end(out);
    });
  });
}

module.exports = { createServiceRecorder };
