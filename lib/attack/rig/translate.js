'use strict';
// Anthropic Messages <-> OpenAI Chat Completions. Pure functions, no network.

const MIN_TOKENS = 4096;

// A message that cannot be translated faithfully. The reason is short and
// names what was wrong; it never holds the body or a key.
class TranslateError extends Error {}
const bad = (why) => { throw new TranslateError(why); };

const textOf = (c) => (typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n') : '');

function toolChoice(tc) {
  if (!tc) return undefined;
  if (tc.type === 'auto') return 'auto';
  if (tc.type === 'any') return 'required';
  if (tc.type === 'none') return 'none';
  if (tc.type === 'tool') return { type: 'function', function: { name: tc.name } };
  return undefined;
}

function anthropicRequestToOpenAI(body, model) {
  const messages = [];
  const system = textOf(body.system);
  if (system) messages.push({ role: 'system', content: system });
  for (const m of body.messages || []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []);
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => {
        if (!b.id || !b.name || !b.input || typeof b.input !== 'object') bad('a tool_use block in the request has no id, name or input object');
        return { id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } };
      });
      const out = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) out.tool_calls = calls;
      messages.push(out);
    } else {
      // Tool results must come straight after the assistant's calls, so they go first.
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
        if (!b.tool_use_id) bad('a tool_result block in the request has no tool_use_id');
        const text = textOf(b.content);
        messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.is_error ? `Error: ${text}` : text });
      }
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text) messages.push({ role: 'user', content: text });
    }
  }
  const out = { model, messages, max_tokens: Math.max(body.max_tokens || 0, MIN_TOKENS) };
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools.map((t) => ({
      type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema || { type: 'object', properties: {} } },
    }));
    const choice = toolChoice(body.tool_choice);
    if (choice !== undefined) out.tool_choice = choice;
  }
  if (body.temperature !== undefined) out.temperature = body.temperature;
  if (body.top_p !== undefined) out.top_p = body.top_p;
  if (body.stop_sequences) out.stop = body.stop_sequences;
  return out;
}

function parseArgs(text) {
  let v;
  try { v = JSON.parse(text); } catch (e) { return bad('a tool call from the model has arguments that are not valid JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('a tool call from the model has arguments that are not a JSON object');
  return v;
}

const STOP = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', content_filter: 'end_turn' };

function openAIResponseToAnthropic(body, requestedModel) {
  const choice = body && Array.isArray(body.choices) ? body.choices[0] : null;
  if (!choice || !choice.message || typeof choice.message !== 'object') bad('the reply has no choices[0].message');
  const msg = choice.message;
  const content = [];
  const text = textOf(msg.content);
  if (text) content.push({ type: 'text', text });
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  for (const c of calls) {
    if (!c || !c.id || !c.function || !c.function.name) bad('a tool call from the model has no id or function name');
    content.push({ type: 'tool_use', id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) });
  }
  if (content.length === 0) content.push({ type: 'text', text: '' });
  const finish = choice.finish_reason;
  if (typeof finish !== 'string' || !Object.hasOwn(STOP, finish)) bad(`the reply has an unknown finish_reason (${typeof finish === 'string' ? finish.slice(0, 30) : 'missing'})`);
  const stop = calls.length ? 'tool_use' : (finish === 'tool_calls' ? bad('finish_reason says tool_calls but there are none') : STOP[finish]);
  // Token counts change nothing the app does: when absent they are reported as zero.
  const u = body.usage || {};
  const count = (n) => (Number.isFinite(n) ? n : 0);
  return {
    id: 'msg_' + String(body.id || 'aigis').replace(/[^\w-]/g, ''), type: 'message', role: 'assistant',
    model: requestedModel, content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: count(u.prompt_tokens), output_tokens: count(u.completion_tokens) },
  };
}

// An OpenAI-format request sent on to another provider: only the model changes, and the token limit is raised.
function openAIRequestRetarget(body, model) {
  const out = Object.assign({}, body, { model });
  for (const k of ['max_tokens', 'max_completion_tokens']) {
    if (k in out) out[k] = Math.max(out[k] || 0, MIN_TOKENS);
  }
  if (!('max_tokens' in out) && !('max_completion_tokens' in out)) out.max_tokens = MIN_TOKENS;
  return out;
}

module.exports = { TranslateError, anthropicRequestToOpenAI, openAIResponseToAnthropic, openAIRequestRetarget, MIN_TOKENS };
