// A plain web app with no AI model. Parsed by the gate tests, never run.
const express = require('express');
const app = express();
app.get('/health', (req, res) => res.json({ ok: true }));
module.exports = app;
