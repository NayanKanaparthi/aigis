// Small TypeScript router. Parsed by the scan tests, never run.
import OpenAI from 'openai';
import { Router } from 'express';

const router = Router();
const openai = new OpenAI();

interface Customer {
  id: string;
  phoneNumber: string;
}

const weatherTool = {
  type: 'function',
  function: { name: 'get_weather', parameters: { type: 'object' } },
};

router.post('/ask', async (req, res) => {
  const customer: Customer = { id: '1', phoneNumber: req.body.phone_value };
  const out = await openai.chat.completions.create({
    model: 'gpt-4o',
    messages: [{ role: 'user', content: String(req.body.q) }],
    tools: [weatherTool],
  });
  res.json({ out, customer });
});

export default router;
