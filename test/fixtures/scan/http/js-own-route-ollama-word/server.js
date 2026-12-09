const express = require('express');

const app = express();
const BACKEND = 'ollama';

app.post('/api/chat', (req, res) => {
  res.json({ backend: BACKEND });
});

module.exports = app;
