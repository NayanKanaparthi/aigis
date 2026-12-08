'use strict';
// Anthropic Messages <-> OpenAI Chat Completions. Pure functions, no network.

const MIN_TOKENS = 4096;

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
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
      }));
      const out = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) out.tool_calls = calls;
      messages.push(out);
    } else {
      // Tool results must come straight after the assistant's calls, so they go first.
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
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
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function openAIResponseToAnthropic(body, requestedModel) {
  const choice = (body.choices && body.choices[0]) || { message: {}, finish_reason: 'stop' };
  const msg = choice.message || {};
  const content = [];
  const text = textOf(msg.content);
  if (text) content.push({ type: 'text', text });
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  for (const c of calls) {
    content.push({ type: 'tool_use', id: c.id, name: c.function && c.function.name, input: parseArgs(c.function && c.function.arguments) });
  }
  if (content.length === 0) content.push({ type: 'text', text: '' });
  let stop = 'end_turn';
  if (calls.length || choice.finish_reason === 'tool_calls') stop = 'tool_use';
  else if (choice.finish_reason === 'length') stop = 'max_tokens';
  const u = body.usage || {};
  return {
    id: 'msg_' + String(body.id || 'aigis').replace(/[^\w-]/g, ''), type: 'message', role: 'assistant',
    model: requestedModel, content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: u.prompt_tokens || 0, output_tokens: u.completion_tokens || 0 },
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

module.exports = { anthropicRequestToOpenAI, openAIResponseToAnthropic, openAIRequestRetarget, MIN_TOKENS };
