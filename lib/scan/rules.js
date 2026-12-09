/**
 * rules.js: every name the trait scan looks for, in one place.
 *
 * This file is data only. The code in extract.js reads it. To teach the scan a
 * new library or field name, add it here.
 *
 * Import lists: a plain entry matches the module itself and anything under it
 * ("openai" matches "openai" and "openai.types" in Python, "openai" and
 * "openai/resources" in JS). An entry ending in "*" matches any module that
 * starts with the text before the star ("langchain*" matches "langchain_openai";
 * "@ai-sdk/*" matches "@ai-sdk/openai").
 *
 * Every rule has an id, a trait it adds (or null for "informational", shown but
 * adds nothing) and `says`, the plain-words phrase used in the text report.
 */

'use strict';

const IMPORT_RULES = [
  {
    id: 'llm-sdk-import',
    trait: 'uses-llm',
    says: 'imports an AI model library',
    python: [
      'anthropic', 'openai', 'google.generativeai', 'google.genai', 'langchain*', 'langgraph',
      'llama_index', 'litellm', 'cohere', 'mistralai', 'groq', 'ollama',
    ],
    js: [
      '@anthropic-ai/sdk', 'openai', '@google/generative-ai', '@google/genai', 'ai', '@ai-sdk/*',
      '@langchain/*', 'langchain', 'llamaindex', 'cohere-ai', '@mistralai/*', 'groq-sdk', 'ollama',
      '@aws-sdk/client-bedrock-runtime',
    ],
  },
  {
    id: 'vector-store-import',
    trait: 'uses-rag',
    says: 'imports a vector store library',
    python: ['chromadb', 'pinecone', 'weaviate', 'qdrant_client', 'faiss', 'pgvector', 'lancedb'],
    js: ['@pinecone-database/pinecone', 'chromadb', 'weaviate-ts-client', '@qdrant/js-client-rest'],
  },
  {
    id: 'database-driver',
    trait: null,
    says: 'imports a database driver',
    python: ['psycopg', 'psycopg2', 'asyncpg', 'sqlalchemy', 'sqlite3', 'pymongo', 'redis', 'mysql.connector', 'pymysql'],
    js: ['pg', 'mysql2', 'mongoose', 'mongodb', '@prisma/client', 'knex', 'sequelize', 'better-sqlite3', 'redis', 'ioredis'],
  },
  {
    id: 'outgoing-call',
    trait: null,
    says: 'imports an HTTP or messaging client',
    python: ['requests', 'httpx', 'aiohttp', 'urllib.request', 'smtplib', 'sendgrid', 'twilio'],
    js: ['axios', 'node-fetch', 'undici', 'nodemailer', '@sendgrid/mail', 'twilio'],
  },
];

// Python: boto3.client("bedrock-runtime") counts as an AI model library use.
const BEDROCK = {
  id: 'llm-sdk-import',
  trait: 'uses-llm',
  says: 'creates an AWS Bedrock model client',
  callee_suffixes: ['client', 'resource'],
  service_name: 'bedrock-runtime',
};

const TOOLS_RULE = {
  id: 'tools-given-to-model',
  trait: 'is-agentic',
  says_call: 'gives tools to the model',
  says_schema: 'defines a tool the model can call',
  says_decorator: 'declares a function as a model tool',
  // A call whose callee text ends with one of these, and that has a `tools` argument or property.
  callee_endings: [
    'messages.create', 'chat.completions.create', 'responses.create',
    'generateText', 'streamText', 'generate_content',
  ],
  argument_name: 'tools',
  // A dictionary / object literal holding all of these keys is a tool definition.
  schema_key_sets: [['name', 'input_schema']],
  // ...or { type: "function", function: ... }
  function_type: { type_key: 'type', type_value: 'function', other_key: 'function' },
  // Decorators: exact names, or names ending with the suffix.
  decorator_names: ['tool', 'function_tool'],
  decorator_suffix: '.tool',
};

const ROUTE_RULE = {
  id: 'web-route',
  trait: 'accepts-user-input',
  says: 'defines a web route that takes requests',
  // Python: decorator `@<something>.<method>(...)` with at least one argument.
  python_methods: ['get', 'post', 'put', 'patch', 'delete', 'route'],
  // JS/TS: `<object>.<method>("/path", ...)` (a path string plus a handler).
  js_objects: {
    app: ['get', 'post', 'put', 'patch', 'delete'],
    router: ['get', 'post', 'put', 'patch', 'delete', 'all', 'route', 'use'],
  },
};

// A name matches when it equals a term, or contains it as a whole part when
// split on "_" and on capital letters ("userEmail" -> user, email). A term with
// an underscore ("first_name") must match that run of parts in order.
const FIELD_RULES = [
  {
    id: 'personal-data-field',
    trait: 'processes-pii',
    says: 'handles a personal data field',
    terms: ['email', 'phone', 'ssn', 'dob', 'birthdate', 'passport', 'address', 'first_name', 'last_name', 'full_name', 'date_of_birth'],
  },
  {
    id: 'financial-field',
    trait: 'handles-financial',
    says: 'handles a financial field',
    terms: ['card_number', 'credit_card', 'iban', 'account_number', 'routing_number', 'payment', 'refund', 'invoice'],
  },
  {
    id: 'health-field',
    trait: 'handles-health',
    says: 'handles a health field',
    terms: ['diagnosis', 'patient', 'medical', 'prescription', 'health_record'],
  },
];
const FIELD_MAX_PER_FILE = 5;

// A string that is a database query and names a column or table about people.
// "Is a query": it has the shape of SQL (see sqlshape.js), or it is the first
// argument of a call whose method name is in `call_names`. "Names people": a
// word of the query (split on non-letters/digits and "_") matches one of
// `people_terms` or any term of the personal-data-field rule.
const PERSON_RECORDS_RULE = {
  id: 'person-records-query',
  trait: 'processes-pii',
  says: 'runs a database query about people',
  call_names: ['execute', 'executemany', 'query', 'raw', 'fetch', 'fetchrow', 'fetchval', 'text'],
  people_terms: [
    'customer', 'customers', 'user', 'users', 'patient', 'patients', 'member', 'members',
    'client', 'clients', 'employee', 'employees',
  ],
  max_per_file: 5,
};

// A model reached over plain HTTP, with no AI library import. Strings in code
// (never comments) naming a model host or path, or the name of an environment
// setting that holds a model address or key (only as the argument of an
// environment read).
const LLM_HTTP_RULE = {
  id: 'llm-http-call',
  trait: 'uses-llm',
  says: 'calls a model over HTTP',
  says_env: 'reads a model address or key from the environment',
  hosts: [
    'api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'api.mistral.ai',
    'api.cohere.ai', 'api.cohere.com', 'api.groq.com', 'api.together.xyz', 'openrouter.ai',
    'api.deepseek.com', 'api.x.ai', 'bedrock-runtime', 'openai.azure.com',
  ],
  paths: ['/v1/messages', '/v1/chat/completions', '/chat/completions', '/v1/responses', ':generateContent'],
  // Count only when the same file also has an "ollama" word or the port 11434.
  ollama_paths: ['/api/chat', '/api/generate'],
  ollama_markers: ['ollama', '11434'],
  env_names: ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'],
  // ...or a name containing one of `env_name_any` together with one of `env_name_also`.
  env_name_any: ['LLM', 'MODEL'],
  env_name_also: ['URL', 'BASE', 'ENDPOINT', 'KEY'],
  // Python: first argument of a call whose callee ends with one of these, or an
  // index on a value ending with `environ`. JS/TS: process.env.NAME / process.env["NAME"] / destructuring.
  python_env_callees: ['os.getenv', 'os.environ.get', 'environ.get', 'getenv'],
  python_env_objects: ['os.environ', 'environ'],
  js_env_object: 'process.env',
};

const FETCH_RULE = {
  id: 'outgoing-call',
  trait: null,
  says: 'calls fetch to reach another service',
};

// File extension -> grammar.
const LANGUAGES = {
  '.py': 'python',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'tsx',
};

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SNIPPET_MAX = 160;

module.exports = {
  IMPORT_RULES, BEDROCK, TOOLS_RULE, ROUTE_RULE, FIELD_RULES, FIELD_MAX_PER_FILE, FETCH_RULE, PERSON_RECORDS_RULE, LLM_HTTP_RULE,
  LANGUAGES, MAX_FILE_BYTES, SNIPPET_MAX,
};
