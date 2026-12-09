/**
 * extract.js: walks one parsed syntax tree and returns evidence items.
 *
 * Everything here reads tree-sitter nodes (imports, calls, decorators, object
 * keys, identifiers). Comments and string contents are never searched, except
 * where a rule is about a string by design (an import path, a dictionary key,
 * the "bedrock-runtime" service name). There is no line-by-line text search.
 *
 * The names to look for come from rules.js.
 */

'use strict';

const {
  IMPORT_RULES, BEDROCK, TOOLS_RULE, ROUTE_RULE, FIELD_RULES, FIELD_MAX_PER_FILE, FETCH_RULE, PERSON_RECORDS_RULE, LLM_HTTP_RULE, SNIPPET_MAX,
} = require('./rules');
const { matchesAnyTerm, compileTerms } = require('./names');
const { looksLikeSql } = require('./sqlshape');

const COMPILED_FIELD_RULES = FIELD_RULES.map((r) => ({ ...r, compiled: compileTerms(r.terms) }));

const PERSON_TERMS = compileTerms([...PERSON_RECORDS_RULE.people_terms, ...FIELD_RULES.find((r) => r.id === 'personal-data-field').terms]);
const STRING_TYPES = new Set(['string', 'concatenated_string', 'template_string']);

// Literal text of a string node as the language sees it: pieces of a Python
// implicit join are joined, interpolations / substitutions are left out.
function literalText(node) {
  if (node.type === 'concatenated_string') return node.namedChildren.filter((c) => c.type === 'string').map(literalText).join('');
  let out = '';
  for (const c of node.children) {
    if (c.type === 'string_content' || c.type === 'string_fragment' || c.type === 'escape_sequence') out += c.text;
  }
  return out;
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\/:-]/g, '\\$&');
const HOST_RE = new RegExp(`(?<![\\w-])(?:${LLM_HTTP_RULE.hosts.map(escapeRe).join('|')})(?![\\w-])`);
const PATH_RE = new RegExp(LLM_HTTP_RULE.paths.map(escapeRe).join('|'));
const OLLAMA_PATH_RE = new RegExp(LLM_HTTP_RULE.ollama_paths.map(escapeRe).join('|'));
const OLLAMA_MARK_RE = new RegExp(LLM_HTTP_RULE.ollama_markers.map(escapeRe).join('|'), 'i');

function isModelEnvName(name) {
  if (LLM_HTTP_RULE.env_names.includes(name)) return true;
  const up = name.toUpperCase();
  return LLM_HTTP_RULE.env_name_any.some((a) => up.includes(a)) && LLM_HTTP_RULE.env_name_also.some((b) => up.includes(b));
}

const IDENTIFIER_TYPES = new Set([
  'identifier', 'property_identifier', 'shorthand_property_identifier',
  'shorthand_property_identifier_pattern', 'type_identifier', 'private_property_identifier',
]);

function nonComment(nodes) {
  return nodes.filter((n) => n.type !== 'comment');
}

function calleeText(node) {
  return node ? node.text.replace(/\s+/g, '').replace(/\?\./g, '.') : '';
}

function endsWithName(text, name) {
  return text === name || text.endsWith('.' + name);
}

// The value of a plain string literal node, or null when it is not one (or has
// interpolation).
function stringValue(node) {
  if (!node || node.type !== 'string') return null;
  let out = '';
  for (const c of node.children) {
    if (c.type === 'interpolation') return null;
    if (c.type === 'string_content' || c.type === 'string_fragment' || c.type === 'escape_sequence') out += c.text;
  }
  return out;
}

function moduleMatches(mod, entry, sep) {
  if (entry.endsWith('*')) return mod.startsWith(entry.slice(0, -1));
  return mod === entry || mod.startsWith(entry + sep);
}

function extractEvidence(tree, lang, source, relFile) {
  const lines = source.split(/\r?\n/);
  const isPython = lang === 'python';
  const sep = isPython ? '.' : '/';
  const evidence = [];
  const seen = new Set();
  const fieldCounts = new Map();
  const fieldLines = new Set();
  const docstringIds = new Set(); // Python docstrings: documentation, not code
  const routePathStrings = new Set(); // first argument of a route the app itself defines
  let sawOllama = false;

  function snippetFor(row) {
    let s = (lines[row] || '').trim();
    if (s.length > SNIPPET_MAX) s = s.slice(0, SNIPPET_MAX - 3) + '...';
    return s;
  }

  function add(rule, trait, node) {
    const row = node.startPosition.row;
    const key = `${rule}\u0000${row}`;
    if (seen.has(key)) return;
    seen.add(key);
    evidence.push({ rule, trait: trait || null, file: relFile, line: row + 1, snippet: snippetFor(row) });
  }

  function addImportEvidence(modules, node) {
    if (modules.some((m) => OLLAMA_MARK_RE.test(m))) sawOllama = true;
    for (const rule of IMPORT_RULES) {
      const entries = isPython ? rule.python : rule.js;
      if (modules.some((m) => entries.some((e) => moduleMatches(m, e, sep)))) add(rule.id, rule.trait, node);
    }
  }

  // ---- imports ----
  function handlePythonImport(node) {
    const modules = [];
    if (node.type === 'import_statement') {
      for (const c of node.namedChildren) {
        if (c.type === 'dotted_name') modules.push(c.text);
        else if (c.type === 'aliased_import') {
          const n = c.childForFieldName('name');
          if (n) modules.push(n.text);
        }
      }
    } else {
      const m = node.childForFieldName('module_name');
      if (!m || m.type !== 'dotted_name') return; // relative import: local code
      modules.push(m.text);
      for (const c of node.childrenForFieldName('name')) {
        const n = c.type === 'aliased_import' ? c.childForFieldName('name') : c;
        if (n && n.type === 'dotted_name') modules.push(`${m.text}.${n.text}`);
      }
    }
    addImportEvidence(modules, node);
  }

  function handleJsImport(node) {
    let src = node.childForFieldName('source');
    if (!src) {
      const req = node.namedChildren.find((c) => c.type === 'import_require_clause');
      if (req) src = req.childForFieldName('source');
    }
    const v = stringValue(src);
    if (v !== null) addImportEvidence([v], node);
  }

  // ---- calls ----
  function callArgs(node) {
    const a = node.childForFieldName('arguments');
    return a ? nonComment(a.namedChildren) : [];
  }

  function objectKeyName(pair) {
    const k = pair.childForFieldName('key');
    if (!k) return null;
    if (k.type === 'string') return stringValue(k);
    if (k.type === 'property_identifier') return k.text;
    return null;
  }

  function entryKeys(node) {
    // Keys of a Python dictionary or JS object literal: Map key -> pair node (or shorthand node)
    const keys = new Map();
    for (const c of node.namedChildren) {
      if (c.type === 'pair') {
        const name = isPython ? stringValue(c.childForFieldName('key')) : objectKeyName(c);
        if (name !== null && !keys.has(name)) keys.set(name, c);
      } else if (c.type === 'shorthand_property_identifier' && !keys.has(c.text)) {
        keys.set(c.text, c);
      }
    }
    return keys;
  }

  function findToolsArgument(call) {
    for (const arg of callArgs(call)) {
      if (isPython) {
        if (arg.type === 'keyword_argument') {
          const n = arg.childForFieldName('name');
          if (n && n.text === TOOLS_RULE.argument_name) return arg;
        }
      } else if (arg.type === 'object') {
        const hit = entryKeys(arg).get(TOOLS_RULE.argument_name);
        if (hit) return hit;
      }
    }
    return null;
  }

  function handleCall(node) {
    const fn = node.childForFieldName('function');
    if (!fn) return;
    const callee = calleeText(fn);
    if (isPython) checkPythonEnvCall(node, callee);

    // First argument of execute/query/...: a method call, or a bare function
    // call (sqlalchemy text(...)). A bare JS fetch(...) is the HTTP global, not a query call.
    const lastName = callee.split('.').pop();
    const isMember = fn.type === 'attribute' || fn.type === 'member_expression';
    if (PERSON_RECORDS_RULE.call_names.includes(lastName) && (isMember || lastName !== 'fetch' || isPython)) {
      const first = callArgs(node)[0];
      if (first && STRING_TYPES.has(first.type)) {
        checkQueryString(first, true);
        consumedStrings.add(first.id);
      }
    }

    if (TOOLS_RULE.callee_endings.some((e) => endsWithName(callee, e))) {
      const hit = findToolsArgument(node);
      if (hit) add(TOOLS_RULE.id, TOOLS_RULE.trait, hit);
    }

    if (isPython) {
      if (BEDROCK.callee_suffixes.some((s) => endsWithName(callee, s))) {
        const args = callArgs(node);
        const named = args.some((a) => {
          const v = a.type === 'keyword_argument' ? a.childForFieldName('value') : a;
          return stringValue(v) === BEDROCK.service_name;
        });
        if (named) add(BEDROCK.id, BEDROCK.trait, node);
      }
      return;
    }

    // JS / TS
    if (fn.type === 'identifier' && fn.text === 'require' || fn.type === 'import') {
      const first = callArgs(node)[0];
      const v = stringValue(first);
      if (v !== null) addImportEvidence([v], node);
    }
    if (fn.type === 'identifier' && fn.text === 'fetch') add(FETCH_RULE.id, FETCH_RULE.trait, node);
    if (fn.type === 'member_expression') {
      const obj = fn.childForFieldName('object');
      const prop = fn.childForFieldName('property');
      const methods = obj && obj.type === 'identifier' ? ROUTE_RULE.js_objects[obj.text] : null;
      if (methods && prop && methods.includes(prop.text)) {
        const args = callArgs(node);
        const needed = prop.text === 'route' ? 1 : 2;
        if (args.length >= needed && stringValue(args[0]) !== null) {
          add(ROUTE_RULE.id, ROUTE_RULE.trait, node);
          routePathStrings.add(args[0].id);
        }
      }
    }
  }

  // ---- literals that define a tool ----
  function handleLiteral(node) {
    const keys = entryKeys(node);
    for (const set of TOOLS_RULE.schema_key_sets) {
      if (set.every((k) => keys.has(k))) { add(TOOLS_RULE.id, TOOLS_RULE.trait, keys.get(set[0])); return; }
    }
    const ft = TOOLS_RULE.function_type;
    const typeEntry = keys.get(ft.type_key);
    if (typeEntry && keys.has(ft.other_key) && typeEntry.type === 'pair') {
      if (stringValue(typeEntry.childForFieldName('value')) === ft.type_value) add(TOOLS_RULE.id, TOOLS_RULE.trait, typeEntry);
    }
  }

  // ---- decorators ----
  function handleDecorator(node) {
    const expr = nonComment(node.namedChildren)[0];
    if (!expr) return;
    const isCall = expr.type === 'call' || expr.type === 'call_expression';
    const fn = isCall ? expr.childForFieldName('function') : expr;
    const name = calleeText(fn);
    if (TOOLS_RULE.decorator_names.includes(name) || name.endsWith(TOOLS_RULE.decorator_suffix)) {
      add(TOOLS_RULE.id, TOOLS_RULE.trait, node);
      return;
    }
    if (isPython && isCall && fn && fn.type === 'attribute') {
      const attr = fn.childForFieldName('attribute');
      if (attr && ROUTE_RULE.python_methods.includes(attr.text) && callArgs(expr).length > 0) {
        add(ROUTE_RULE.id, ROUTE_RULE.trait, node);
        routePathStrings.add(callArgs(expr)[0].id);
      }
    }
  }

  // ---- field names ----
  function checkFieldName(name, node) {
    if (OLLAMA_MARK_RE.test(name)) sawOllama = true;
    const row = node.startPosition.row;
    for (const rule of COMPILED_FIELD_RULES) {
      const lineKey = `${rule.id}\u0000${row}`;
      if (fieldLines.has(lineKey)) continue;
      if ((fieldCounts.get(rule.id) || 0) >= FIELD_MAX_PER_FILE) continue;
      if (matchesAnyTerm(name, rule.compiled)) {
        fieldLines.add(lineKey);
        fieldCounts.set(rule.id, (fieldCounts.get(rule.id) || 0) + 1);
        add(rule.id, rule.trait, node);
      }
    }
  }

  // ---- person-records-query ----
  const consumedStrings = new Set();
  const personLines = new Set();
  function checkQueryString(node, isCallArgument) {
    const text = literalText(node);
    if (!isCallArgument && !looksLikeSql(text)) return;
    const row = node.startPosition.row;
    if (personLines.has(row) || personLines.size >= PERSON_RECORDS_RULE.max_per_file) return;
    const named = (text.match(/[A-Za-z0-9_]+/g) || []).some((w) => matchesAnyTerm(w, PERSON_TERMS));
    if (!named) return;
    personLines.add(row);
    add(PERSON_RECORDS_RULE.id, PERSON_RECORDS_RULE.trait, node);
  }

  // ---- llm-http-call ----
  const ollamaPathNodes = [];
  // First statement of a module, class or function body, when it is only a string.
  function markDocstring(body) {
    if (body.type === 'block') {
      const p = body.parent;
      if (!p || (p.type !== 'function_definition' && p.type !== 'class_definition')) return;
    }
    const first = nonComment(body.namedChildren)[0];
    if (!first || first.type !== 'expression_statement') return;
    const kids = first.namedChildren;
    if (kids.length === 1 && (kids[0].type === 'string' || kids[0].type === 'concatenated_string')) {
      docstringIds.add(kids[0].id);
      if (kids[0].type === 'concatenated_string') for (const c of kids[0].namedChildren) docstringIds.add(c.id);
    }
  }
  function checkLlmHttpString(node) {
    if (docstringIds.has(node.id)) return;
    const text = literalText(node);
    if (!text) return;
    if (OLLAMA_MARK_RE.test(text)) sawOllama = true;
    // A path the app defines as its own route is not a call to a model; hosts still count.
    const isOwnRoute = routePathStrings.has(node.id);
    if (HOST_RE.test(text) || (!isOwnRoute && PATH_RE.test(text))) add(LLM_HTTP_RULE.id, LLM_HTTP_RULE.trait, node);
    else if (!isOwnRoute && OLLAMA_PATH_RE.test(text)) ollamaPathNodes.push(node);
  }
  function checkEnvName(name, node) {
    if (name !== null && isModelEnvName(name)) add(LLM_HTTP_RULE.id, LLM_HTTP_RULE.trait, node);
  }
  // Python: os.getenv("X"), os.environ.get("X"), os.environ["X"]
  function checkPythonEnvCall(node, callee) {
    if (!LLM_HTTP_RULE.python_env_callees.some((c) => endsWithName(callee, c))) return;
    const first = callArgs(node)[0];
    if (first && first.type === 'string') checkEnvName(stringValue(first), first);
  }
  function checkPythonEnvIndex(node) {
    const obj = node.childForFieldName('value');
    const sub = node.childForFieldName('subscript');
    if (obj && sub && LLM_HTTP_RULE.python_env_objects.some((o) => endsWithName(calleeText(obj), o)) && sub.type === 'string') {
      checkEnvName(stringValue(sub), sub);
    }
  }
  // JS/TS: process.env.X, process.env["X"], const { X } = process.env
  function checkJsEnvMember(node) {
    const obj = node.childForFieldName('object');
    if (!obj || calleeText(obj) !== LLM_HTTP_RULE.js_env_object) return;
    if (node.type === 'member_expression') {
      const prop = node.childForFieldName('property');
      if (prop && prop.type === 'property_identifier') checkEnvName(prop.text, prop);
    } else {
      const idx = node.childForFieldName('index');
      if (idx && idx.type === 'string') checkEnvName(stringValue(idx), idx);
    }
  }
  function checkJsEnvDestructure(node) {
    const value = node.childForFieldName('value');
    const name = node.childForFieldName('name');
    if (!value || !name || name.type !== 'object_pattern' || calleeText(value) !== LLM_HTTP_RULE.js_env_object) return;
    for (const c of name.namedChildren) {
      if (c.type === 'shorthand_property_identifier_pattern') checkEnvName(c.text, c);
      else if (c.type === 'pair_pattern') {
        const k = c.childForFieldName('key');
        if (k) checkEnvName(k.type === 'string' ? stringValue(k) : k.text, k);
      }
    }
  }

  // ---- walk (iterative, preorder, so source order) ----
  const stack = [tree.rootNode];
  while (stack.length) {
    const node = stack.pop();
    const t = node.type;
    let descend = true;
    if ((t === 'integer' || t === 'number') && node.text === '11434') sawOllama = true;

    if (isPython) {
      if (t === 'import_statement' || t === 'import_from_statement' || t === 'future_import_statement') {
        if (t !== 'future_import_statement') handlePythonImport(node);
        descend = false;
      } else if (t === 'call') handleCall(node);
      else if (t === 'dictionary') handleLiteral(node);
      else if (t === 'decorator') handleDecorator(node);
      else if (t === 'module' || t === 'block') markDocstring(node);
      else if (t === 'subscript') checkPythonEnvIndex(node);
      else if (t === 'concatenated_string' || t === 'string') {
        checkLlmHttpString(node);
        if (!consumedStrings.has(node.id)) checkQueryString(node, false);
        if (t === 'concatenated_string') for (const c of node.namedChildren) consumedStrings.add(c.id);
      } else if (t === 'pair') {
        const name = stringValue(node.childForFieldName('key'));
        if (name !== null) checkFieldName(name, node);
      } else if (t === 'identifier') checkFieldName(node.text, node);
    } else {
      if (t === 'import_statement' || (t === 'export_statement' && node.childForFieldName('source'))) {
        handleJsImport(node);
        descend = false;
      } else if (t === 'call_expression') handleCall(node);
      else if (t === 'object') handleLiteral(node);
      else if (t === 'decorator') handleDecorator(node);
      else if (t === 'member_expression' || t === 'subscript_expression') checkJsEnvMember(node);
      else if (t === 'variable_declarator') checkJsEnvDestructure(node);
      else if (t === 'string' || t === 'template_string') {
        checkLlmHttpString(node);
        if (!consumedStrings.has(node.id)) checkQueryString(node, false);
      } else if (t === 'pair') {
        const k = node.childForFieldName('key');
        if (k && k.type === 'string') {
          const name = stringValue(k);
          if (name !== null) checkFieldName(name, node);
        }
      } else if (IDENTIFIER_TYPES.has(t)) checkFieldName(node.text, node);
    }

    if (descend) {
      const kids = node.children;
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
  }

  if (sawOllama) for (const n of ollamaPathNodes) add(LLM_HTTP_RULE.id, LLM_HTTP_RULE.trait, n);
  return evidence;
}

module.exports = { extractEvidence };
