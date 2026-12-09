const express = require('express');

const app = express();

app.post('/api/chat', (req, res) => {
  res.json({ ok: true });
});

module.exports = app;
