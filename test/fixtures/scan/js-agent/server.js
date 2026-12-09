// Small Express chat app. Parsed by the scan tests, never run.
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();
const client = new Anthropic();

const lookupTool = {
  name: 'lookup_order',
  description: 'Look up an order by id',
  parameters: { type: 'object', properties: { orderId: { type: 'string' } } },
};

app.post('/chat', async (req, res) => {
  const profile = { name: 'Sam', email: req.body.contact };
  const reply = await client.messages.create({
    model: 'claude-sonnet-5-5',
    max_tokens: 512,
    tools: [lookupTool],
    messages: [{ role: 'user', content: req.body.message }],
  });
  res.json({ reply, profile });
});

module.exports = app;
