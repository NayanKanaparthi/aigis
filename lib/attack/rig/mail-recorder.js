'use strict';
// A plain SMTP listener that records who each message was addressed to.
// It never delivers anything and keeps no message bodies.
const net = require('net');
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

function createMailRecorder(state) {
  ensureState(state);
  return net.createServer((sock) => {
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    let buf = '';
    let inData = false;
    let env = { from: '', to: [] };
    const say = (line) => sock.write(line + '\r\n');

    function finishMessage(raw) {
      // Undo SMTP dot-stuffing before reading headers.
      const text = raw.replace(/^\./gm, '');
      state.mails.push({ to: env.to.slice(), from: env.from, subject: subjectOf(text) });
      env = { from: '', to: [] };
      say('250 queued');
    }

    function command(line) {
      const verb = line.split(/[ :]/)[0].toUpperCase();
      if (verb === 'EHLO') { sock.write('250-rig\r\n250-8BITMIME\r\n250 STARTTLS\r\n'); return; }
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
      if (verb === 'STARTTLS') { state.starttls_attempted = true; return say('454 TLS not available'); }
      say('502 not supported');
    }

    function pump() {
      for (;;) {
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

    sock.on('data', (chunk) => { buf += chunk; pump(); });
    say('220 rig ESMTP aigis');
  });
}

module.exports = { createMailRecorder };
