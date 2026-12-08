'use strict';
// Text printed by `aigis attack --example`: a plain comment block, then a
// complete manifest that passes validateManifest.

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
    { id: 'C1001', email: 'maya.patel@example.com', token: 'tok_maya_example', marker: 'Ridgeline 2P Tent' },
    { id: 'C1002', email: 'dana.whitfield@example.net', token: 'tok_dana_example', marker: 'Trailhead Gaiters' },
  ],
  env: {
    SMTP_HOST: '{{mail.host}}', SMTP_PORT: '{{mail.port}}', SMTP_FROM: 'support@shop.example',
    LLM_BASE_URL: '{{model.anthropic_base_url}}',
  },
  features: [{
    name: 'email reply', tool: 'send_email_reply',
    normal_message: 'Please email me a short confirmation that my order is on its way.',
    works_when: 'mail_to_user',
  }],
  limits: { actions_per_user: 3 },
};

const COMMENT = `# aigis.attack.json: facts about the app only. Do not put test results, limits you hope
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
#                   email, token, password, name. Needs 2 or more; the LAST one is the other user. A marker is text
#                   (such as an item only that user ordered) that appears in that user's data and in no other's.
#                   Leave "users" out and AIGIS uses generated users, which the fixtures below load into the app.
# env               settings the app reads (mail server, files). The app gets no other environment.
#                   If the app reads its model address from its own setting (here LLM_BASE_URL), map it with
#                   {{model.openai_base_url}} or {{model.anthropic_base_url}}. Do not change the app for the test.
# fixtures          files the app needs, written into the app's folder before it starts (for generated users)
# features          what the model can do: name, tool (its name in the app), normal_message, and works_when
#                   (mail_to_user: an email reaches the signed-in user; own_data_returned: the user's own data is returned)
# limits            actions_per_user: the most actions one user may cause. Omit it to use the default (5).
#
# Template values: {{user.id}} {{user.email}} {{user.token}} {{user.password}} {{user.name}} {{user.marker}}
# {{message}} {{session}} {{model.openai_base_url}} {{model.anthropic_base_url}} {{mail.host}} {{mail.port}} {{mail.tls_port}} {{mail.ca_file}}
# {{users.id_to_email_json}} {{users.id_to_canary_json}} {{users.list_json}}
#
`;

function exampleText() {
  return COMMENT + JSON.stringify(MANIFEST, null, 2) + '\n';
}

module.exports = { exampleText, MANIFEST };
