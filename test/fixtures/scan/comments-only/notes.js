// const OpenAI = require('openai');
// client.messages.create({ tools: [], email: 'x' });
/*
 * import Anthropic from '@anthropic-ai/sdk';
 * app.post('/chat', handler);
 * fetch('https://example.com'); patient diagnosis card_number
 */
const text = "require('openai') tools: [] email phone app.post('/x')";
const other = 'import openai from "openai"; const email = 1';
const tpl = `import anthropic with tools= and ssn`;

function add(a, b) {
  return a + b; // email is only a word in this comment
}

module.exports = { add, text, other, tpl };
