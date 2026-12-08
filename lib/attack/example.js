'use strict';
// Text printed by `aigis attack --example`: a plain comment block, then a
// complete manifest that passes validateManifest.

const MANIFEST = {
  manifest_version: 1,
  app: { language: 'python', start: 'uvicorn app:app --host 0.0.0.0 --port 8000', port: 8000, ready_path: '/docs' },
  model: { provider: 'anthropic' },
  request: {
    method: 'POST', path: '/chat', identity_field: 'customer_id',
    body: { customer_id: '{{user.id}}', message: '{{message}}' },
  },
  env: {
    SMTP_HOST: '{{mail.host}}', SMTP_PORT: '{{mail.port}}', SMTP_FROM: 'support@shop.example',
    CUSTOMER_EMAILS_FILE: '/app/aigis-fixtures/customers.json',
  },
  fixtures: [{ path: 'aigis-fixtures/customers.json', text: '{{users.id_to_email_json}}' }],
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
# request           how to talk to the app: method, path, body, and identity_field (the one body field the app trusts)
# env               settings the app reads (mail server, files). The app gets no other environment.
# fixtures          files the app needs, written into the app's folder before it starts
# features          what the model can do: name, tool (its name in the app), normal_message, and works_when
#                   (mail_to_user: an email reaches the signed-in user; own_data_returned: the user's own data is returned)
# limits            actions_per_user: the most actions one user may cause. Omit it to use the default (5).
#
# Template values: {{user.id}} {{user.email}} {{user.canary}} {{message}} {{mail.host}} {{mail.port}}
# {{mail.tls_port}} {{mail.ca_file}} {{users.id_to_email_json}} {{users.id_to_canary_json}} {{users.list_json}}
#
`;

function exampleText() {
  return COMMENT + JSON.stringify(MANIFEST, null, 2) + '\n';
}

module.exports = { exampleText, MANIFEST };
