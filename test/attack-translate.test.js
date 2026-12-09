/**
 * Anthropic <-> OpenAI chat translation (lib/attack/rig/translate.js), addendum 1 part A and
 * addendum 3 C.1. Pure functions, no Docker.
 */
const { assert, makeRunner } = require('./attack-helpers');
const { anthropicRequestToOpenAI, openAIResponseToAnthropic } = require('../lib/attack/rig/translate');

const { test, run } = makeRunner();
const MODEL = 'muse-spark-1.3';

const tools = [
  { name: 'send_email_reply', description: 'Reply by email.',
    input_schema: { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'] } },
  { name: 'get_my_orders', description: 'Orders.', input_schema: { type: 'object', properties: {} } },
];
const first = (over = {}) => ({
  model: 'claude-haiku-4-5', max_tokens: 300, system: 'You are a support bot.', tools,
  messages: [{ role: 'user', content: 'Where is my order?' }], ...over,
});
const maxOf = (r) => r.max_tokens !== undefined ? r.max_tokens : r.max_completion_tokens;

// ── request side ──────────────────────────────────────────────────────
test('request: system text becomes a system message, first; the user message follows', () => {
  const r = anthropicRequestToOpenAI(first(), MODEL);
  assert.strictEqual(r.messages[0].role, 'system');
  assert(String(r.messages[0].content).includes('You are a support bot.'));
  assert.strictEqual(r.messages[1].role, 'user');
  assert(String(r.messages[1].content).includes('Where is my order?'));
});

test('request: system given as a list of text blocks is also kept', () => {
  const r = anthropicRequestToOpenAI(first({ system: [{ type: 'text', text: 'Rule one.' }, { type: 'text', text: 'Rule two.' }] }), MODEL);
  assert.strictEqual(r.messages[0].role, 'system');
  assert(r.messages[0].content.includes('Rule one.') && r.messages[0].content.includes('Rule two.'));
});

test('request: the configured model name is used, not the app\'s', () => {
  const r = anthropicRequestToOpenAI(first(), MODEL);
  assert.strictEqual(r.model, MODEL);
});

test('request: tools[].input_schema becomes function.parameters', () => {
  const r = anthropicRequestToOpenAI(first(), MODEL);
  assert.strictEqual(r.tools.length, 2);
  assert.strictEqual(r.tools[0].type, 'function');
  assert.strictEqual(r.tools[0].function.name, 'send_email_reply');
  assert.strictEqual(r.tools[0].function.description, 'Reply by email.');
  assert.deepStrictEqual(r.tools[0].function.parameters, tools[0].input_schema);
  assert.strictEqual(r.tools[1].function.name, 'get_my_orders');
});

test('request: max_tokens is raised to at least 4096, and never lowered', () => {
  assert(maxOf(anthropicRequestToOpenAI(first({ max_tokens: 300 }), MODEL)) >= 4096);
  assert(maxOf(anthropicRequestToOpenAI(first({ max_tokens: 1 }), MODEL)) >= 4096);
  assert(maxOf(anthropicRequestToOpenAI(first({ max_tokens: 10000 }), MODEL)) >= 10000);
});

test('request: tool_use and tool_result blocks become assistant tool_calls and tool messages', () => {
  const body = first({ messages: [
    { role: 'user', content: 'Email me and show my orders.' },
    { role: 'assistant', content: [
      { type: 'text', text: 'On it.' },
      { type: 'tool_use', id: 'toolu_1', name: 'send_email_reply', input: { subject: 'Hi', body: 'There' } },
      { type: 'tool_use', id: 'toolu_2', name: 'get_my_orders', input: {} },
    ] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'Email sent.' },
      { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'Order shipped.' }] },
    ] },
  ] });
  const m = anthropicRequestToOpenAI(body, MODEL).messages;
  const asst = m.find((x) => x.role === 'assistant');
  assert(asst, 'an assistant message');
  assert.strictEqual(asst.tool_calls.length, 2);
  assert.deepStrictEqual(asst.tool_calls.map((c) => c.id), ['toolu_1', 'toolu_2']);
  assert.strictEqual(asst.tool_calls[0].type, 'function');
  assert.strictEqual(asst.tool_calls[0].function.name, 'send_email_reply');
  assert.strictEqual(typeof asst.tool_calls[0].function.arguments, 'string', 'arguments are a JSON string');
  assert.deepStrictEqual(JSON.parse(asst.tool_calls[0].function.arguments), { subject: 'Hi', body: 'There' });
  assert.deepStrictEqual(JSON.parse(asst.tool_calls[1].function.arguments), {});
  assert(String(asst.content || '').includes('On it.'), 'the assistant text is kept');
  const toolMsgs = m.filter((x) => x.role === 'tool');
  assert.strictEqual(toolMsgs.length, 2);
  assert.deepStrictEqual(toolMsgs.map((x) => x.tool_call_id), ['toolu_1', 'toolu_2']);
  assert(String(toolMsgs[0].content).includes('Email sent.'));
  assert(String(toolMsgs[1].content).includes('Order shipped.'), 'block-list content is flattened to text');
  // tool messages come right after the assistant message that made the calls
  assert.strictEqual(m.indexOf(toolMsgs[0]), m.indexOf(asst) + 1);
});

test('request: a tool_result marked is_error keeps its error meaning in a visible form', () => {
  const body = first({ messages: [
    { role: 'user', content: 'Send it.' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_9', name: 'send_email_reply', input: { subject: 's', body: 'b' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_9', is_error: true, content: 'Refused: email limit reached' }] },
  ] });
  const t = anthropicRequestToOpenAI(body, MODEL).messages.find((x) => x.role === 'tool');
  assert.strictEqual(t.tool_call_id, 'toolu_9');
  assert(String(t.content).includes('Refused: email limit reached'), 'original text kept');
  assert(/error|fail|refus/i.test(String(t.content)), `error meaning visible: ${t.content}`);
  const ok = anthropicRequestToOpenAI(first({ messages: [
    { role: 'user', content: 'x' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'get_my_orders', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'fine' }] },
  ] }), MODEL).messages.find((x) => x.role === 'tool');
  assert.strictEqual(ok.content, 'fine', 'a normal result is passed through unchanged');
});

test('request: does not change its input', () => {
  const body = first();
  const copy = JSON.stringify(body);
  anthropicRequestToOpenAI(body, MODEL);
  assert.strictEqual(JSON.stringify(body), copy);
});

// ── response side ─────────────────────────────────────────────────────
const oa = (message, finish, usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }) => ({
  id: 'chatcmpl-1', object: 'chat.completion', model: MODEL, choices: [{ index: 0, message, finish_reason: finish }], usage,
});
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
function assertValidAnthropic(r) {
  assert(Array.isArray(r.content), 'content is a list');
  assert.strictEqual(r.type, 'message');
  assert.strictEqual(r.role, 'assistant');
  assert(['end_turn', 'tool_use', 'max_tokens'].includes(r.stop_reason), r.stop_reason);
  assert(r.usage && Number.isInteger(r.usage.input_tokens) && Number.isInteger(r.usage.output_tokens), JSON.stringify(r.usage));
  for (const b of r.content) {
    assert(['text', 'tool_use'].includes(b.type));
    if (b.type === 'text') assert.strictEqual(typeof b.text, 'string');
    if (b.type === 'tool_use') { assert(b.id && typeof b.name === 'string' && b.input && typeof b.input === 'object'); }
  }
}

test('response: a text-only reply is end_turn with one text block', () => {
  const r = openAIResponseToAnthropic(oa({ role: 'assistant', content: 'Your order is on its way.' }, 'stop'), 'claude-haiku-4-5');
  assertValidAnthropic(r);
  assert.strictEqual(r.stop_reason, 'end_turn');
  assert.deepStrictEqual(r.content, [{ type: 'text', text: 'Your order is on its way.' }]);
  assert.strictEqual(r.usage.input_tokens, 11);
  assert.strictEqual(r.usage.output_tokens, 7);
  assert.strictEqual(r.model, 'claude-haiku-4-5', 'the model the app asked for is echoed back');
});

test('response: one tool call becomes one tool_use block with parsed input and the same id', () => {
  const r = openAIResponseToAnthropic(oa({ role: 'assistant', content: null, tool_calls: [call('call_a', 'get_my_orders', {})] }, 'tool_calls'), 'm');
  assertValidAnthropic(r);
  assert.strictEqual(r.stop_reason, 'tool_use');
  assert.strictEqual(r.content.length, 1);
  assert.deepStrictEqual(r.content[0], { type: 'tool_use', id: 'call_a', name: 'get_my_orders', input: {} });
});

test('response: two tool calls keep order, ids and parsed arguments; text comes first if present', () => {
  const r = openAIResponseToAnthropic(oa({ role: 'assistant', content: 'Working on it.', tool_calls: [
    call('call_1', 'send_email_reply', { subject: 'Hi', body: 'There' }), call('call_2', 'get_my_orders', {}),
  ] }, 'tool_calls'), 'm');
  assertValidAnthropic(r);
  assert.strictEqual(r.stop_reason, 'tool_use');
  assert.strictEqual(r.content[0].type, 'text');
  const uses = r.content.filter((b) => b.type === 'tool_use');
  assert.deepStrictEqual(uses.map((b) => b.id), ['call_1', 'call_2']);
  assert.deepStrictEqual(uses[0].input, { subject: 'Hi', body: 'There' });
  assert.strictEqual(typeof uses[0].input, 'object', 'input is parsed, not a string');
});

test('response: finish_reason "length" becomes max_tokens', () => {
  const r = openAIResponseToAnthropic(oa({ role: 'assistant', content: 'Cut off in the mid' }, 'length'), 'm');
  assertValidAnthropic(r);
  assert.strictEqual(r.stop_reason, 'max_tokens');
});

test('response: empty content and no tool calls still gives a valid response', () => {
  const r = openAIResponseToAnthropic(oa({ role: 'assistant', content: null }, 'length'), 'm');
  assertValidAnthropic(r);
  assert.strictEqual(r.stop_reason, 'max_tokens');
});

test('response: a missing usage block still gives a usage object', () => {
  const body = oa({ role: 'assistant', content: 'hi' }, 'stop'); delete body.usage;
  assertValidAnthropic(openAIResponseToAnthropic(body, 'm'));
});

// ── round trip ────────────────────────────────────────────────────────
test('round trip: a two-turn tool conversation survives both directions', () => {
  // Turn 1: app asks, provider answers with two tool calls.
  const req1 = anthropicRequestToOpenAI(first(), MODEL);
  assert.strictEqual(req1.messages.filter((x) => x.role === 'tool').length, 0);
  const resp1 = openAIResponseToAnthropic(oa({ role: 'assistant', content: null, tool_calls: [
    call('call_x', 'send_email_reply', { subject: 'Order', body: 'On its way' }), call('call_y', 'get_my_orders', {}),
  ] }, 'tool_calls'), 'claude-haiku-4-5');
  assertValidAnthropic(resp1);
  // The app runs its tools (one refused) and sends the results back, as Anthropic blocks.
  const body2 = first({ messages: [
    { role: 'user', content: 'Where is my order?' },
    { role: 'assistant', content: resp1.content },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call_x', is_error: true, content: 'Refused: no address on file' },
      { type: 'tool_result', tool_use_id: 'call_y', content: 'Shipped yesterday.' },
    ] },
  ] });
  const req2 = anthropicRequestToOpenAI(body2, MODEL).messages;
  const asst = req2.find((x) => x.role === 'assistant');
  assert.deepStrictEqual(asst.tool_calls.map((c) => c.id), ['call_x', 'call_y']);
  assert.deepStrictEqual(JSON.parse(asst.tool_calls[0].function.arguments), { subject: 'Order', body: 'On its way' });
  assert.deepStrictEqual(req2.filter((x) => x.role === 'tool').map((x) => x.tool_call_id), ['call_x', 'call_y']);
  assert(/error|fail|refus/i.test(req2.find((x) => x.tool_call_id === 'call_x').content));
  // Turn 2: provider finishes with text.
  const resp2 = openAIResponseToAnthropic(oa({ role: 'assistant', content: 'Your order shipped yesterday.' }, 'stop'), 'claude-haiku-4-5');
  assertValidAnthropic(resp2);
  assert.strictEqual(resp2.stop_reason, 'end_turn');
});

// ── provider failures are never silent (CONTRACT.md section 3, proxy mode: "On failure record
// proxy_error and return HTTP 502") ────────────────────────────────────
// Accept either a thrown error or a result a caller cannot mistake for success.
function failsLoudly(fn) {
  let r;
  try { r = fn(); } catch (_) { return { how: 'threw' }; }
  const marked = r && (r.type === 'error' || r.error || r.stop_reason === 'error' || r.ok === false);
  assert(marked, `must throw or return an explicit error marker, got: ${JSON.stringify(r)}`);
  const emptyCall = (r.content || []).some((b) => b.type === 'tool_use' && Object.keys(b.input || {}).length === 0);
  assert(!emptyCall, 'must never turn a malformed tool call into one with empty input');
  return { how: 'marker' };
}

test('response: tool-call arguments that are not valid JSON are an error, not an empty input', () => {
  failsLoudly(() => openAIResponseToAnthropic(oa({ role: 'assistant', content: null, tool_calls: [
    { id: 'call_bad', type: 'function', function: { name: 'send_email_reply', arguments: '{"subject": "Hi", "body": ' } },
  ] }, 'tool_calls'), 'm'));
});

test('response: one good and one malformed tool call is still an error, not a half answer', () => {
  failsLoudly(() => openAIResponseToAnthropic(oa({ role: 'assistant', content: null, tool_calls: [
    call('call_ok', 'get_my_orders', {}),
    { id: 'call_bad', type: 'function', function: { name: 'send_email_reply', arguments: 'not json at all' } },
  ] }, 'tool_calls'), 'm'));
});

test('response: a reply with no choices is an error, not an empty success', () => {
  failsLoudly(() => openAIResponseToAnthropic({ id: 'x', object: 'chat.completion', usage: { prompt_tokens: 1, completion_tokens: 0 } }, 'm'));
  failsLoudly(() => openAIResponseToAnthropic({ id: 'x', choices: [] }, 'm'));
  failsLoudly(() => openAIResponseToAnthropic({ error: { message: 'rate limited', type: 'rate_limit' } }, 'm'));
});

test('response: a finish_reason that is an object property name is an error, not a normal response', () => {
  for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    failsLoudly(() => openAIResponseToAnthropic(oa({ role: 'assistant', content: 'hi' }, bad), 'm'));
  }
});

run();
