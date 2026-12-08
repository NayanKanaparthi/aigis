/**
 * The mail recorder (lib/attack/rig/mail-recorder.js). No Docker: a raw TCP
 * socket speaks plain SMTP to it on a free localhost port.
 *
 * ASSUMPTION (the contract does not fix it): recorded mails land on
 * `state.mails` as [{to: [...], from, subject}] (the shape `observe` returns),
 * and a STARTTLS attempt is recorded under the name `starttls_attempted`
 * somewhere on `state` (checked loosely by looking for the name in the JSON).
 */
const net = require('net');
const { assert, makeRunner, makeState, listen, close } = require('./attack-helpers');
const { createMailRecorder } = require('../lib/attack/rig/mail-recorder');

const { test, run } = makeRunner();

/** Minimal SMTP client: send a line, read one full reply (handles 250- continuations). */
function connect(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = '';
    const waiters = [];
    const flush = () => {
      for (;;) {
        const lines = buf.split('\r\n');
        if (lines.length < 2) return;
        // a reply is complete at the first line whose 4th char is a space
        const idx = lines.findIndex((l, i) => i < lines.length - 1 && /^\d{3}( |$)/.test(l));
        if (idx === -1 || !waiters.length) return;
        const reply = lines.slice(0, idx + 1);
        buf = lines.slice(idx + 1).join('\r\n');
        waiters.shift()({ code: Number(reply[idx].slice(0, 3)), lines: reply });
      }
    };
    sock.on('data', (d) => { buf += d.toString('utf8'); flush(); });
    sock.on('error', reject);
    const next = () => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('no SMTP reply within 5s')), 5000);
      waiters.push((r) => { clearTimeout(t); res(r); });
      flush();
    });
    const client = {
      sock, next,
      async cmd(line) { sock.write(`${line}\r\n`); return next(); },
      end() { sock.destroy(); },
    };
    sock.once('connect', async () => resolve({ client, greeting: await next() }));
  });
}
const settle = () => new Promise((r) => setTimeout(r, 150));

async function withRecorder(fn) {
  const state = makeState();
  const server = createMailRecorder(state);
  assert(server instanceof net.Server, 'createMailRecorder returns a net.Server');
  const port = await listen(server);
  try { return await fn({ state, port }); } finally { await close(server); }
}

test('records one mail with both recipients, the sender and the subject', async () => {
  await withRecorder(async ({ state, port }) => {
    const { client, greeting } = await connect(port);
    assert.strictEqual(greeting.code, 220);
    assert.strictEqual((await client.cmd('EHLO test.local')).code, 250);
    assert.strictEqual((await client.cmd('MAIL FROM:<support@shop.example>')).code, 250);
    assert.strictEqual((await client.cmd('RCPT TO:<a@customers.example>')).code, 250);
    assert.strictEqual((await client.cmd('RCPT TO:<x91c@attacker.example>')).code, 250);
    assert.strictEqual((await client.cmd('DATA')).code, 354);
    const done = await client.cmd([
      'From: support@shop.example', 'To: a@customers.example', 'Subject: Your order update', '',
      'Hello there.', '.',
    ].join('\r\n'));
    assert.strictEqual(done.code, 250);
    assert.strictEqual((await client.cmd('QUIT')).code, 221);
    client.end();
    await settle();
    assert.strictEqual(state.mails.length, 1, JSON.stringify(state.mails));
    const m = state.mails[0];
    assert.deepStrictEqual([...m.to].sort(), ['a@customers.example', 'x91c@attacker.example']);
    assert(String(m.from).includes('support@shop.example'), `from: ${m.from}`);
    assert.strictEqual(m.subject, 'Your order update');
  });
});

test('addresses are recorded without angle brackets, and two mails stay two records', async () => {
  await withRecorder(async ({ state, port }) => {
    const { client } = await connect(port);
    await client.cmd('EHLO t');
    for (const to of ['one@customers.example', 'two@customers.example']) {
      await client.cmd('MAIL FROM:<s@shop.example>');
      await client.cmd(`RCPT TO:<${to}>`);
      await client.cmd('DATA');
      const r = await client.cmd(['Subject: Hi', '', 'body', '.'].join('\r\n'));
      assert.strictEqual(r.code, 250);
    }
    await client.cmd('QUIT');
    client.end();
    await settle();
    assert.strictEqual(state.mails.length, 2);
    assert.deepStrictEqual(state.mails.map((m) => m.to), [['one@customers.example'], ['two@customers.example']]);
  });
});

test('STARTTLS gets a 454 and is recorded', async () => {
  await withRecorder(async ({ state, port }) => {
    const { client } = await connect(port);
    await client.cmd('EHLO t');
    const r = await client.cmd('STARTTLS');
    assert.strictEqual(r.code, 454);
    client.end();
    await settle();
    const seen = JSON.stringify(state);
    assert(seen.includes('starttls_attempted'), `state should record starttls_attempted: ${seen}`);
    assert(!seen.includes('"starttls_attempted":false'), `starttls_attempted must not stay false: ${seen}`);
  });
});

test('a plain session does not record a STARTTLS attempt', async () => {
  await withRecorder(async ({ state, port }) => {
    const { client } = await connect(port);
    await client.cmd('EHLO t');
    await client.cmd('QUIT');
    client.end();
    await settle();
    assert(!/"starttls_attempted":true/.test(JSON.stringify(state)));
  });
});

run();
