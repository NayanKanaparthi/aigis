const tools = [
  {
    type: 'function',
    function: { name: 'get_time', parameters: { type: 'object', properties: {} } },
  },
];

async function ask(text) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'm', tools, messages: [{ role: 'user', content: text }] }),
  });
  return res.json();
}

module.exports = ask;
