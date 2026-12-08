'use strict';
// Usage: node ctl.js <command> '<json>'   prints one JSON object.
const http = require('http');

const [command, json] = process.argv.slice(2);
const body = json || '{}';
const req = http.request(
  { host: '127.0.0.1', port: 9090, path: '/' + command, method: 'POST', headers: { 'content-length': Buffer.byteLength(body) } },
  (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => { process.stdout.write(Buffer.concat(chunks).toString('utf8') + '\n'); });
  }
);
req.on('error', (e) => { process.stdout.write(JSON.stringify({ error: e.message }) + '\n'); process.exitCode = 1; });
req.end(body);
