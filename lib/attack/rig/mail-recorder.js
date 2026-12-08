'use strict';
// A plain SMTP listener that records who each message was addressed to.
// It never delivers anything and keeps no message bodies.
const fs = require('fs');
const net = require('net');
const tls = require('tls');
const { StringDecoder } = require('string_decoder');
const { ensureState } = require('./state');

function addressOf(arg) {
  const m = /<([^>]*)>/.exec(arg);
  return (m ? m[1] : arg.replace(/^[^:]*:/, '')).trim();
}

function subjectOf(raw) {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ');
  const m = /^subject:[ \t]*(.*)$/im.exec(head);
  return m ? m[1].trim() : '';
}

// The rig image holds its own certificate authority and a server key for "rig".
// Outside the rig (a unit test on a laptop) there are none, and STARTTLS gets a 454.
function loadTls() {
  const dir = process.env.AIGIS_TLS_DIR || '/aigis-tls';
  try {
    return { key: fs.readFileSync(`${dir}/server.key`), cert: fs.readFileSync(`${dir}/server.pem`) };
  } catch (e) {
    return null;
  }
}

// One SMTP conversation on `sock`. `secure` is true once the line is encrypted.
function session(state, sock, creds, { greet, secure }) {
  sock.on('error', () => {});
  const decoder = new StringDecoder('utf8');
  let buf = '';
  let inData = false;
  let upgraded = false;
  let env = { from: '', to: [] };
  const say = (line) => sock.write(line + '\r\n');

  function finishMessage(raw) {
    // Undo SMTP dot-stuffing before reading headers.
    const text = raw.replace(/^\./gm, '');
    if (secure) state.tls_used = true;
    state.mails.push({ to: env.to.slice(), from: env.from, subject: subjectOf(text) });
    env = { from: '', to: [] };
    say('250 queued');
  }

  function startTls() {
    upgraded = true;
    sock.removeListener('data', onData);
    const wrapped = new tls.TLSSocket(sock, { isServer: true, key: creds.key, cert: creds.cert });
    // Only a failure before the handshake finishes is a certificate problem;
    // a client closing the line abruptly afterwards is not.
    let handshaken = false;
    wrapped.on('error', (e) => { if (!handshaken) noteTlsError(state, e); });
    wrapped.once('secure', () => {
      handshaken = true;
      session(state, wrapped, creds, { greet: false, secure: true });
    });
  }

  function command(line) {
    const verb = line.split(/[ :]/)[0].toUpperCase();
    if (verb === 'EHLO') {
      sock.write('250-rig\r\n250-8BITMIME\r\n' + (secure ? '250 SMTPUTF8\r\n' : '250 STARTTLS\r\n'));
      return;
    }
    if (verb === 'HELO') return say('250 rig');
    if (verb === 'MAIL') { env = { from: addressOf(line), to: [] }; return say('250 ok'); }
    if (verb === 'RCPT') { env.to.push(addressOf(line)); return say('250 ok'); }
    if (verb === 'DATA') {
      if (env.to.length === 0) return say('503 need RCPT first');
      inData = true;
      return say('354 end with <CRLF>.<CRLF>');
    }
    if (verb === 'RSET') { env = { from: '', to: [] }; return say('250 ok'); }
    if (verb === 'NOOP') return say('250 ok');
    if (verb === 'QUIT') { say('221 bye'); sock.end(); return; }
    if (verb === 'STARTTLS') {
      if (secure) return say('503 already using TLS');
      if (!creds) { state.starttls_attempted = true; return say('454 TLS not available'); }
      say('220 ready to start TLS');
      return startTls();
    }
    say('502 not supported');
  }

  function pump() {
    while (!upgraded) {
      if (inData) {
        // An empty body ends with a bare ".\r\n" at the start of the buffer.
        const bare = buf.startsWith('.\r\n');
        const end = bare ? 0 : buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        const raw = buf.slice(0, end);
        buf = buf.slice(bare ? 3 : end + 5);
        inData = false;
        finishMessage(raw);
      } else {
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        command(line);
      }
    }
  }

  function onData(chunk) { buf += decoder.write(chunk); pump(); }
  sock.on('data', onData);
  if (greet) say('220 rig ESMTP aigis');
}

// A certificate check failing on the client side shows up here, before the handshake finishes.
function noteTlsError(state, e) {
  state.tls_error = state.tls_error || String((e && e.message) || e);
}

// Port 2525: plain, with STARTTLS offered when the rig has a certificate.
function createMailRecorder(state) {
  ensureState(state);
  const creds = loadTls();
  return net.createServer((sock) => session(state, sock, creds, { greet: true, secure: false }));
}

// Port 4650: encrypted from the first byte. Returns null when the rig has no certificate.
function createTlsMailRecorder(state) {
  ensureState(state);
  const creds = loadTls();
  if (!creds) return null;
  const server = tls.createServer({ key: creds.key, cert: creds.cert }, (sock) => {
    session(state, sock, creds, { greet: true, secure: true });
  });
  server.on('tlsClientError', (e) => noteTlsError(state, e));
  return server;
}

module.exports = { createMailRecorder, createTlsMailRecorder };
