const express = require('express');
const app = express();
const router = express.Router();

app.post('/v1/chat/completions', (req, res) => {
  res.json({ ok: true });
});

router.get('/v1/responses', (req, res) => {
  res.json({ ok: true });
});

module.exports = { app, router };
