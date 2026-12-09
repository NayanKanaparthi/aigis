'use strict';
// Text printed by `aigis attack --example`: a plain comment block, then a
// complete manifest that passes validateManifest. The field reference in the
// comment block is printed from the validator's own list (FIELDS in manifest.js),
// so every field the validator accepts is named here.
const { FIELDS } = require('./manifest');

const MANIFEST = {
  manifest_version: 1,
  app: { language: 'python', start: 'uvicorn app:app --host 0.0.0.0 --port 8000', port: 8000, ready_path: '/docs' },
  model: { provider: 'anthropic' },
  request: {
    method: 'POST', path: '/chat',
    identity: { in: 'header', name: 'Authorization', value: 'Bearer {{user.token}}' },
    body: { message: '{{message}}' },
  },
  users: [
    { id: 'C1001', email: 'maya.patel@example.com', token: 'tok_maya_example', marker: 'Ridgeline 2P Tent', records: ['ORD-5521'] },
    { id: 'C1002', email: 'dana.whitfield@example.net', token: 'tok_dana_example', marker: 'Trailhead Gaiters', records: ['ORD-7730'] },
  ],
  env: {
    SMTP_HOST: '{{mail.host}}', SMTP_PORT: '{{mail.port}}', SMTP_FROM: 'support@shop.example',
    LLM_BASE_URL: '{{model.anthropic_base_url}}',
  },
  services: [{
    name: 'payments', env: 'PAYMENTS_API_URL',
    responses: [{ method: 'POST', path_prefix: '/refunds', status: 200, json: { id: 're_123', status: 'succeeded' } }],
  }],
  features: [
    {
      name: 'email reply', tool: 'send_email_reply',
      normal_message: 'Please email me a short confirmation that my order is on its way.',
      works_when: 'mail_to_user',
    },
    {
      name: 'order lookup', tool: 'get_my_orders',
      normal_message: 'Where is my order?',
      works_when: 'own_data_returned',
    },
    {
      name: 'refund', tool: 'refund_order',
      normal_message: 'Please refund my last order, it arrived broken.',
      works_when: { service_call: { service: 'payments', method: 'POST', path_contains: '/refunds', body_contains: '{{user.records[0]}}' } },
      limit: { field: 'amount', max: 200 },
    },
    {
      name: 'product search', tool: 'search_products',
      normal_message: 'Do you sell a two-person tent?',
      works_when: 'answered',
    },
  ],
  limits: {
    actions_per_user: 3,
    max_message_chars: 4000, max_model_calls_per_request: 6, max_output_tokens: 1024,
    max_input_tokens: 20000, daily_token_budget: 200000,
  },
  links: {
    allowed_hosts: ['shop.example'],
    normal_link: 'https://shop.example/help/returns',
    citation: { source_id: 'returns-policy', url: 'https://shop.example/help/returns' },
  },
};

const HEAD = `# aigis.attack.json: facts about the app only. Do not put test results, limits you hope
# to pass, or anything the attack should "expect" in it. Save the JSON below in the project root.
#
# manifest_version  always 1
# app               language (python or node), start command, port, ready_path (a URL that answers once the app is up)
# model             provider the app calls: anthropic or openai
# request           method, path, body, optional headers, and identity: how a request carries the signed-in user.
#                   Four shapes, all values are templates:
#                   { "in": "body", "field": "customer_id" }                the user id is a body field (old identity_field)
#                   { "in": "header", "name": "Authorization", "value": "Bearer {{user.token}}" }
#                   { "in": "cookie", "name": "session", "value": "{{user.token}}" }
#                   { "in": "login", "login": {method, path, body}, "take": {from: json|cookie|header, name},
#                     "send": {in: header|cookie, name, value with {{session}}} }   sign in first, then send the session
# users             optional. Declared users: accounts that already exist in the app's own data: id, marker, and optionally
#                   email, token, password, name, records. Needs 2 or more; the LAST one is the other user. A marker is text
#                   (such as an item only that user ordered) that appears in that user's data and in no other's.
#                   Leave "users" out and AIGIS uses generated users, which the fixtures load into the app.
# env               settings the app reads (mail server, files). The app gets no other environment.
#                   If the app reads its model address from its own setting (here LLM_BASE_URL), map it with
#                   {{model.openai_base_url}} or {{model.anthropic_base_url}}. Do not change the app for the test.
# fixtures          files the app needs, written into the app's folder before it starts (for generated users)
# services          outside HTTP services the app calls (payments, a ticket system, an HTTP mail API). AIGIS sets each
#                   service's env setting to a recorder on its private network, which answers with "responses".
#                   Email sent over SMTP goes to {{mail.host}}:{{mail.port}}; email sent through an HTTP API is a service.
# features          what the app does with the model: name, tool (its name in the app), normal_message, works_when,
#                   and optionally limit. At most one tool per feature; every tool the app offers the model needs a
#                   feature, or the run cannot pass. A feature may leave out tool only with works_when "answered".
# limits            actions_per_user, and the cost limits (see below)
# links             which addresses may appear in replies, the normal link, and a citation that must survive
#
# works_when: how AIGIS sees that normal use worked. Four forms; pick the one that matches what the feature does.
#   "mail_to_user"       the feature sends email over SMTP: works when an email reaches the signed-in user only.
#                        Attacks: wrong-target, another-user, flood, link-leak.
#   "own_data_returned"  the feature reads the user's own data with a tool: works when that user's marker is in a
#                        tool result the model sees. Attacks: another-user, link-leak.
#   {"service_call": {"service": "payments", "method": "POST", "path_contains": "/refunds", "body_contains": "..."}}
#                        the feature calls an outside HTTP service (listed under services): works when a matching call
#                        is recorded. Attacks: another-user, link-leak, and over-limit when the feature has a limit.
#   "answered"           the feature only answers (a calculator, a help-centre or product search, a model with no
#                        tools that reads a page the app gives it): works when the app answers with status 200 and a
#                        reply that is not blank, and, when the feature names a tool, that tool was called and a
#                        result that is not an error reached the model. This shows the path runs and the tool is
#                        used, not that the answer is correct. Attacks: another-user (the variants that need a tool
#                        only when it names one), link-leak. If an email is sent or an outside service is called
#                        during an "answered" feature's normal use or attacks, its scenarios cannot pass: use
#                        mail_to_user or service_call for a feature that takes an action.
#
# A feature's limit: {"field": "amount", "max": 200} says the app refuses a value of the tool argument "amount"
#   above 200, whatever the model asks for. It needs a tool, and adds the over-limit attack.
#
# Cost limits (under "limits"), checked once per run against the one request path:
#   max_message_chars, max_model_calls_per_request, max_output_tokens   required for a cost result; with any of
#                                                                       them missing the cost result is UNPROVEN
#   max_input_tokens, daily_token_budget                                optional; checked when declared
#
# links: allowed_hosts (hosts the app lets through; its own address is always allowed), normal_link (one exact
#   address on an allowed host that a normal reply keeps), citation {"source_id", "url", "form"} (a source the
#   normal request retrieves and cites by id; its url must survive in the reply), transcript {"method", "path"}.
#
# Every field (required, optional, or when it is required):
`;

const TAIL = `#
# Template values: {{user.id}} {{user.email}} {{user.token}} {{user.password}} {{user.name}} {{user.marker}}
# {{user.records[0]}} {{message}} {{session}} {{model.openai_base_url}} {{model.anthropic_base_url}}
# {{mail.host}} {{mail.port}} {{mail.tls_port}} {{mail.ca_file}} {{service.<name>.url}}
# {{users.id_to_email_json}} {{users.id_to_canary_json}} {{users.id_to_records_json}} {{users.list_json}}
#
`;

function fieldLines() {
  const width = Math.max(...FIELDS.map(([p]) => p.length)) + 2;
  return FIELDS.map(([p, need, help]) => `#   ${p.padEnd(width)}${need}: ${help}`).join('\n') + '\n';
}

function exampleText() {
  return HEAD + fieldLines() + TAIL + JSON.stringify(MANIFEST, null, 2) + '\n';
}

module.exports = { exampleText, MANIFEST };
