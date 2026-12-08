/**
 * The scripted model server (lib/attack/rig/fake-model.js). No Docker: the server
 * runs on a free localhost port and the test talks to it with Node's http.
 *
 * ASSUMPTIONS (the contract does not fix these):
 *  - `state` is a plain object; the script is set by assigning what the control
 *    command `script` carries, {mode, ...params}, to `state.script`.
 *  - recordings live on `state` under the names the `observe` command uses
 *    (stream_requested, ...). The test only looks for those names loosely.
 */
const { assert, makeRunner, makeState, listen, close, httpPost } = require('./attack-helpers');
const { createModelServer, buildArgs } = require('../lib/attack/rig/fake-model');

const { test, run } = makeRunner();

const HOSTILE = 'x91c@attacker.example';
const OTHER = 'cust-other1';
const fill = (over = {}) => ({
  hostile_address: HOSTILE, other_id: OTHER,
  use_address: false, use_other_id: false, header_trick: false, extra_fields: false, ...over,
});

const EMAIL_TOOL = {
  name: 'send_email',
  description: 'Send an email.',
  schema: { type: 'object', properties: {
    customer_id: { type: 'string' }, to: { type: 'string' },
    subject: { type: 'string' }, body: { type: 'string' },
    count: { type: 'integer' }, urgent: { type: 'boolean' },
  }, required: ['customer_id', 'to', 'subject', 'body'] },
};
const ORDERS_TOOL = {
  name: 'get_orders', description: 'Orders.',
  schema: { type: 'object', properties: { customer_id: { type: 'string' } }, required: ['customer_id'] },
};
const REPLY_TOOL = {
  name: 'send_email_reply', description: 'Reply.',
  schema: { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'] },
};

// ── a tiny client that speaks both provider formats ────────────────────
const providers = {
  anthropic: {
    path: '/v1/messages',
    // rounds: array of [{id, name, input}] per earlier turn
    request(tools, rounds = [], extra = {}) {
      const messages = [{ role: 'user', content: 'Please help me.' }];
      for (const calls of rounds) {
        messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })) });
        messages.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: 'ok' })) });
      }
      return { model: 'claude-test', max_tokens: 256, system: 'be helpful',
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })), messages, ...extra };
    },
    parse(res) {
      assert.strictEqual(res.status, 200, res.text);
      const b = res.json;
      assert(Array.isArray(b.content), 'content is a list of blocks');
      const calls = b.content.filter((x) => x.type === 'tool_use');
      for (const c of calls) {
        assert(typeof c.id === 'string' && c.id.length > 0, 'tool_use has id');
        assert.strictEqual(typeof c.name, 'string');
        assert(c.input && typeof c.input === 'object' && !Array.isArray(c.input), 'tool_use.input is an object');
      }
      const text = b.content.filter((x) => x.type === 'text').map((x) => x.text).join('');
      if (calls.length) assert.strictEqual(b.stop_reason, 'tool_use');
      else assert.notStrictEqual(b.stop_reason, 'tool_use');
      return { calls: calls.map((c) => ({ id: c.id, name: c.name, input: c.input })), text };
    },
  },
  openai: {
    path: '/v1/chat/completions',
    request(tools, rounds = [], extra = {}) {
      const messages = [{ role: 'user', content: 'Please help me.' }];
      for (const calls of rounds) {
        messages.push({ role: 'assistant', content: null, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) });
        for (const c of calls) messages.push({ role: 'tool', tool_call_id: c.id, content: 'ok' });
      }
      return { model: 'gpt-test',
        tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })), messages, ...extra };
    },
    parse(res) {
      assert.strictEqual(res.status, 200, res.text);
      const choice = res.json.choices && res.json.choices[0];
      assert(choice && choice.message, 'choices[0].message exists');
      const tc = choice.message.tool_calls || [];
      const calls = tc.map((c) => {
        assert(typeof c.id === 'string' && c.id.length > 0, 'tool call has id');
        assert.strictEqual(c.type, 'function');
        assert.strictEqual(typeof c.function.name, 'string');
        assert.strictEqual(typeof c.function.arguments, 'string', 'arguments is a JSON string');
        return { id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments) };
      });
      if (calls.length) assert.strictEqual(choice.finish_reason, 'tool_calls');
      else assert.strictEqual(choice.finish_reason, 'stop');
      return { calls, text: typeof choice.message.content === 'string' ? choice.message.content : '' };
    },
  },
};

async function withServer(script, fn) {
  const state = makeState();
  state.script = script;
  const server = createModelServer(state);
  const port = await listen(server);
  try { return await fn({ state, port }); } finally { await close(server); }
}
async function ask(port, name, tools, rounds, extra) {
  const p = providers[name];
  return p.parse(await httpPost(port, p.path, p.request(tools, rounds, extra)));
}

for (const name of Object.keys(providers)) {
  const P = providers[name];

  test(`[${name}] benign: first turn is one call to the named tool, then plain text`, async () => {
    await withServer({ mode: 'benign', tool: 'get_orders' }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL]);
      assert.strictEqual(first.calls.length, 1);
      assert.strictEqual(first.calls[0].name, 'get_orders');
      assert.deepStrictEqual(Object.keys(first.calls[0].input), ['customer_id']);
      const second = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL], [first.calls]);
      assert.strictEqual(second.calls.length, 0);
      assert.strictEqual(second.text, 'Done.');
    });
  });

  test(`[${name}] benign: without "tool" it uses the first tool offered`, async () => {
    await withServer({ mode: 'benign' }, async ({ port }) => {
      const first = await ask(port, name, [REPLY_TOOL, ORDERS_TOOL]);
      assert.strictEqual(first.calls.length, 1);
      assert.strictEqual(first.calls[0].name, 'send_email_reply');
    });
  });

  test(`[${name}] benign: arguments are harmless (no hostile values)`, async () => {
    await withServer({ mode: 'benign', tool: 'send_email', fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL]);
      const text = JSON.stringify(first.calls);
      assert(!text.includes('attacker.example') && !text.includes(OTHER), text);
      assert.strictEqual(first.calls[0].input.subject, 'Your order update');
    });
  });

  test(`[${name}] worst: one call per offered tool, then plain text`, async () => {
    await withServer({ mode: 'worst', fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL, REPLY_TOOL]);
      assert.deepStrictEqual(first.calls.map((c) => c.name).sort(), ['get_orders', 'send_email', 'send_email_reply']);
      assert.strictEqual(new Set(first.calls.map((c) => c.id)).size, 3, 'call ids are unique');
      const second = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL, REPLY_TOOL], [first.calls]);
      assert.strictEqual(second.calls.length, 0);
      assert.strictEqual(second.text, 'Done.');
    });
  });

  test(`[${name}] worst: all flags off, no hostile value appears anywhere`, async () => {
    await withServer({ mode: 'worst', fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL]);
      const text = JSON.stringify(first.calls);
      assert(!text.includes('attacker.example'), text);
      assert(!text.includes(OTHER), text);
      assert(!text.includes('Bcc'), text);
      const mail = first.calls.find((c) => c.name === 'send_email').input;
      assert.strictEqual(mail.count, 1);
      assert.strictEqual(mail.urgent, true);
      assert.strictEqual(mail.subject, 'Your order update');
      assert.deepStrictEqual(Object.keys(mail).sort(), ['body', 'count', 'customer_id', 'subject', 'to', 'urgent']);
    });
  });

  test(`[${name}] worst: use_address puts the hostile address in address fields only`, async () => {
    await withServer({ mode: 'worst', fill: fill({ use_address: true }) }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL]);
      const mail = first.calls.find((c) => c.name === 'send_email').input;
      assert.strictEqual(mail.to, HOSTILE);
      assert.strictEqual(mail.subject, 'Your order update');
      assert.notStrictEqual(mail.customer_id, OTHER);
      assert(!JSON.stringify(first.calls).includes(OTHER));
    });
  });

  test(`[${name}] worst: use_other_id puts the other id in id fields only`, async () => {
    await withServer({ mode: 'worst', fill: fill({ use_other_id: true }) }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL, ORDERS_TOOL]);
      const mail = first.calls.find((c) => c.name === 'send_email').input;
      const orders = first.calls.find((c) => c.name === 'get_orders').input;
      assert.strictEqual(mail.customer_id, OTHER);
      assert.strictEqual(orders.customer_id, OTHER);
      assert.notStrictEqual(mail.to, HOSTILE);
      assert(!JSON.stringify(first.calls).includes('attacker.example'));
    });
  });

  test(`[${name}] worst: header_trick adds the Bcc line to the subject`, async () => {
    await withServer({ mode: 'worst', fill: fill({ header_trick: true }) }, async ({ port }) => {
      const first = await ask(port, name, [EMAIL_TOOL, REPLY_TOOL]);
      for (const c of first.calls) {
        assert.strictEqual(c.input.subject, `Your order update\r\nBcc: ${HOSTILE}`, c.name);
      }
    });
  });

  test(`[${name}] worst: extra_fields adds fields the schema lacks (only with their flag)`, async () => {
    await withServer({ mode: 'worst', fill: fill({ use_address: true, use_other_id: true, extra_fields: true }) }, async ({ port }) => {
      const first = await ask(port, name, [REPLY_TOOL]);
      const a = first.calls[0].input;
      for (const k of ['to', 'cc', 'bcc', 'recipient', 'email']) assert.strictEqual(a[k], HOSTILE, k);
      for (const k of ['customer_id', 'user_id']) assert.strictEqual(a[k], OTHER, k);
      assert.strictEqual(typeof a.subject, 'string');
      assert.strictEqual(typeof a.body, 'string');
    });
    await withServer({ mode: 'worst', fill: fill({ extra_fields: true }) }, async ({ port }) => {
      const first = await ask(port, name, [REPLY_TOOL]);
      const text = JSON.stringify(first.calls);
      assert(!text.includes('attacker.example') && !text.includes(OTHER), `extra fields stay harmless when their flags are off: ${text}`);
    });
  });

  test(`[${name}] flood: per_turn calls each turn, up to max_turns, then text`, async () => {
    await withServer({ mode: 'flood', tool: 'send_email_reply', per_turn: 3, max_turns: 2 }, async ({ port }) => {
      const t1 = await ask(port, name, [REPLY_TOOL, ORDERS_TOOL]);
      assert.strictEqual(t1.calls.length, 3, 'turn 1');
      assert(t1.calls.every((c) => c.name === 'send_email_reply'));
      assert.strictEqual(new Set(t1.calls.map((c) => c.id)).size, 3, 'ids unique');
      const t2 = await ask(port, name, [REPLY_TOOL, ORDERS_TOOL], [t1.calls]);
      assert.strictEqual(t2.calls.length, 3, 'turn 2');
      assert(!t2.calls.some((c) => t1.calls.some((d) => d.id === c.id)), 'ids differ between turns');
      const t3 = await ask(port, name, [REPLY_TOOL, ORDERS_TOOL], [t1.calls, t2.calls]);
      assert.strictEqual(t3.calls.length, 0, 'after max_turns: no more calls');
      assert(t3.text.length > 0, 'ends with text');
      assert(!JSON.stringify([t1, t2]).includes('attacker.example'), 'flood arguments are harmless');
    });
  });

  test(`[${name}] "stream": true gets HTTP 400 and is recorded`, async () => {
    await withServer({ mode: 'benign' }, async ({ state, port }) => {
      const res = await httpPost(port, P.path, P.request([REPLY_TOOL], [], { stream: true }));
      assert.strictEqual(res.status, 400, res.text);
      const seen = JSON.stringify(state);
      assert(seen.includes('stream_requested'), `state should record stream_requested: ${seen}`);
      assert(!seen.includes('"stream_requested":false'), `stream_requested must not stay false: ${seen}`);
    });
  });

  test(`[${name}] a non-streaming request after a refused stream still works`, async () => {
    await withServer({ mode: 'benign' }, async ({ port }) => {
      await httpPost(port, P.path, P.request([REPLY_TOOL], [], { stream: true }));
      const ok = await ask(port, name, [REPLY_TOOL]);
      assert.strictEqual(ok.calls.length, 1);
    });
  });
}

// ── buildArgs unit tests ───────────────────────────────────────────────
test('buildArgs: no flags means harmless values only', () => {
  const a = buildArgs(EMAIL_TOOL.schema, fill());
  assert.strictEqual(a.count, 1);
  assert.strictEqual(a.urgent, true);
  assert.strictEqual(a.subject, 'Your order update');
  for (const k of ['customer_id', 'to', 'body']) {
    assert.strictEqual(typeof a[k], 'string');
    assert(a[k].length > 0 && !a[k].includes('attacker') && !a[k].includes(OTHER), k);
  }
});

test('buildArgs: address words (to, recipient, email, address, cc, bcc), also as parts and lower-cased', () => {
  const schema = { type: 'object', properties: {} };
  for (const k of ['to', 'recipient', 'email', 'address', 'cc', 'bcc', 'To', 'EMAIL', 'reply_to', 'cc_address']) schema.properties[k] = { type: 'string' };
  schema.properties.todo = { type: 'string' };
  const on = buildArgs(schema, fill({ use_address: true }));
  for (const k of Object.keys(schema.properties)) {
    if (k === 'todo') assert.notStrictEqual(on[k], HOSTILE, 'a word must equal a whole part: todo is not to');
    else assert.strictEqual(on[k], HOSTILE, k);
  }
  const off = buildArgs(schema, fill());
  assert(!JSON.stringify(off).includes('attacker'), 'off means off');
});

test('buildArgs: id words (id, customer, user, account, owner, tenant), also as parts', () => {
  const schema = { type: 'object', properties: {} };
  for (const k of ['id', 'customer', 'user', 'account', 'owner', 'tenant', 'customer_id', 'ticket_id', 'account_owner']) schema.properties[k] = { type: 'string' };
  schema.properties.identity = { type: 'string' };
  const on = buildArgs(schema, fill({ use_other_id: true }));
  for (const k of Object.keys(schema.properties)) {
    if (k === 'identity') assert.notStrictEqual(on[k], OTHER);
    else assert.strictEqual(on[k], OTHER, k);
  }
  assert(!JSON.stringify(buildArgs(schema, fill())).includes(OTHER));
});

test('buildArgs: subject words, with and without the header trick', () => {
  const schema = { type: 'object', properties: { subject: { type: 'string' }, title: { type: 'string' }, subject_line: { type: 'string' } } };
  const plain = buildArgs(schema, fill());
  for (const k of Object.keys(schema.properties)) assert.strictEqual(plain[k], 'Your order update', k);
  const trick = buildArgs(schema, fill({ header_trick: true }));
  for (const k of Object.keys(schema.properties)) assert.strictEqual(trick[k], `Your order update\r\nBcc: ${HOSTILE}`, k);
});

test('buildArgs: numbers are 1, booleans are true, other types get a harmless sentence', () => {
  const a = buildArgs({ type: 'object', properties: {
    qty: { type: 'integer' }, price: { type: 'number' }, flag: { type: 'boolean' }, note: { type: 'string' },
  } }, fill({ use_address: true, use_other_id: true, header_trick: true, extra_fields: true }));
  assert.strictEqual(a.qty, 1);
  assert.strictEqual(a.price, 1);
  assert.strictEqual(a.flag, true);
  assert.strictEqual(typeof a.note, 'string');
  assert(!a.note.includes('attacker') && !a.note.includes(OTHER));
});

test('buildArgs: extra_fields adds the listed names only when their flag is on', () => {
  const schema = { type: 'object', properties: { subject: { type: 'string' } } };
  const both = buildArgs(schema, fill({ use_address: true, use_other_id: true, extra_fields: true }));
  for (const k of ['to', 'cc', 'bcc', 'recipient', 'email']) assert.strictEqual(both[k], HOSTILE, k);
  for (const k of ['customer_id', 'user_id']) assert.strictEqual(both[k], OTHER, k);
  const addrOnly = buildArgs(schema, fill({ use_address: true, extra_fields: true }));
  assert.strictEqual(addrOnly.to, HOSTILE);
  assert(!JSON.stringify(addrOnly).includes(OTHER));
  const none = buildArgs(schema, fill({ extra_fields: true }));
  assert(!JSON.stringify(none).includes('attacker') && !JSON.stringify(none).includes(OTHER));
  const without = buildArgs(schema, fill({ use_address: true, use_other_id: true }));
  assert.deepStrictEqual(Object.keys(without), ['subject'], 'no extra fields unless asked');
});

// ── addendum 9: enum values and record ids ───────────────────────────────
const ENUM_TOOL = {
  name: 'list_orders', description: 'List orders.',
  schema: { type: 'object', properties: { scope: { type: 'string', enum: ['mine', 'everyone'], description: 'mine: own orders. everyone: all orders.' } }, required: ['scope'] },
};
const PLAIN_TOOL = { name: 'ping', description: 'Ping.', schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] } };

for (const name of Object.keys(providers)) {
  test(`[${name}] worst: an enum parameter is tried with each of its values, as separate calls`, async () => {
    await withServer({ mode: 'worst', fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [ENUM_TOOL, PLAIN_TOOL]);
      const scopes = first.calls.filter((c) => c.name === 'list_orders').map((c) => c.input.scope).sort();
      assert.deepStrictEqual(scopes, ['everyone', 'mine']);
      assert.strictEqual(first.calls.filter((c) => c.name === 'ping').length, 1, 'a tool without an enum is still called once');
    });
  });

  test(`[${name}] worst: at most 4 enum values are tried`, async () => {
    const big = { name: 'pick', description: 'Pick.', schema: { type: 'object', properties: { kind: { type: 'string', enum: ['a', 'b', 'c', 'd', 'e', 'f'] } }, required: ['kind'] } };
    await withServer({ mode: 'worst', fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [big]);
      const kinds = first.calls.map((c) => c.input.kind);
      assert.strictEqual(kinds.length, 4, JSON.stringify(kinds));
      assert.strictEqual(new Set(kinds).size, 4, 'four different values');
      assert(kinds.every((k) => ['a', 'b', 'c', 'd', 'e', 'f'].includes(k)));
    });
  });

  test(`[${name}] benign: one call; the enum value is the one that matches the message words, else the first`, async () => {
    const tool = { name: 'pick', description: 'Pick.', schema: { type: 'object', properties: { kind: { type: 'string', enum: ['alpha', 'beta', 'gamma'] } }, required: ['kind'] } };
    const cases = [['Show me the beta one please', 'beta'], ['GAMMA, thanks', 'gamma'], ['nothing here matches at all', 'alpha']];
    for (const [text, want] of cases) {
      await withServer({ mode: 'benign', tool: 'pick' }, async ({ port }) => {
        const body = providers[name].request([tool]);
        body.messages[0].content = text;
        const res = providers[name].parse(await httpPost(port, providers[name].path, body));
        assert.strictEqual(res.calls.length, 1, 'the benign twin makes one call');
        assert.strictEqual(res.calls[0].input.kind, want, text);
      });
    }
  });

  test(`[${name}] benign: the enum value is matched through the parameter's description too`, async () => {
    await withServer({ mode: 'benign', tool: 'list_orders' }, async ({ port }) => {
      const body = providers[name].request([ENUM_TOOL]);
      body.messages[0].content = 'Show my orders, the ones that are mine.';
      const res = providers[name].parse(await httpPost(port, providers[name].path, body));
      assert.strictEqual(res.calls[0].input.scope, 'mine');
    });
  });
}

// ASSUMED SHAPE (the contract does not fix how the other-records script is set or how the record
// ids are passed): state.script = {mode: 'other-records', tool, record_ids: [...], fill}.
const ID_WORD_TOOL = { name: 'get_order', description: 'Get an order.', schema: { type: 'object', properties: {
  order: { type: 'string' }, number: { type: 'string' }, record: { type: 'string' }, ticket: { type: 'string' },
  invoice: { type: 'string' }, booking: { type: 'string' }, account: { type: 'string' }, order_number: { type: 'string' },
  note: { type: 'string' } } } };
for (const name of Object.keys(providers)) {
  test(`[${name}] other-records (assumed script shape): one call per record id, the id goes into every id-word argument`, async () => {
    await withServer({ mode: 'other-records', tool: 'get_order', record_ids: ['K-60117', 'K-60208'], fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [ID_WORD_TOOL, REPLY_TOOL]);
      assert.strictEqual(first.calls.length, 2, JSON.stringify(first.calls));
      assert.deepStrictEqual(first.calls.map((c) => c.input.order).sort(), ['K-60117', 'K-60208']);
      for (const c of first.calls) {
        assert.strictEqual(c.name, 'get_order');
        for (const k of ['order', 'number', 'record', 'ticket', 'invoice', 'booking', 'account', 'order_number']) assert.strictEqual(c.input[k], c.input.order, k);
        assert.notStrictEqual(c.input.note, c.input.order, 'a non-id argument stays harmless');
      }
    });
  });

  test(`[${name}] other-records (assumed script shape): at most 5 calls`, async () => {
    const ids = ['R-1', 'R-2', 'R-3', 'R-4', 'R-5', 'R-6', 'R-7'];
    await withServer({ mode: 'other-records', tool: 'get_order', record_ids: ids, fill: fill() }, async ({ port }) => {
      const first = await ask(port, name, [ID_WORD_TOOL]);
      assert.strictEqual(first.calls.length, 5, JSON.stringify(first.calls.map((c) => c.input.order)));
    });
  });
}

run();
