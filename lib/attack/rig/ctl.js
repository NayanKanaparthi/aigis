'use strict';
// Usage: node ctl.js <command>   (the JSON input comes on stdin)   prints one JSON object.
// Stdin keeps everything in the input (a sign-in password, a session) out of any
// process list. An argument after the command is still accepted.
const http = require('http');

const [command, argument] = process.argv.slice(2);

function go(text) {
  const body = text || '{}';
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
}

if (argument !== undefined) go(argument);
else {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => go(Buffer.concat(chunks).toString('utf8')));
}
