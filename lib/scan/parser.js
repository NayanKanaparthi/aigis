/**
 * parser.js: loads tree-sitter (WebAssembly) and the Python, JavaScript,
 * TypeScript and TSX grammars. No compiler, no network: everything comes from
 * the installed npm packages. If anything cannot be loaded, loadParsers() throws
 * a ScanParserError and the caller must stop (never return a partial answer).
 */

'use strict';

const path = require('path');

class ScanParserError extends Error {}

const GRAMMAR_FILES = {
  python: 'tree-sitter-python.wasm',
  javascript: 'tree-sitter-javascript.wasm',
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
};

let cached = null;

async function loadParsers() {
  if (cached) return cached;
  let Parser, Language, wasmDir;
  try {
    ({ Parser, Language } = require('web-tree-sitter'));
    wasmDir = path.dirname(require.resolve('@vscode/tree-sitter-wasm'));
    await Parser.init();
  } catch (e) {
    throw new ScanParserError(`Could not start the code parser (web-tree-sitter): ${e.message}`);
  }
  const parsers = {};
  for (const [lang, file] of Object.entries(GRAMMAR_FILES)) {
    try {
      const language = await Language.load(path.join(wasmDir, file));
      const parser = new Parser();
      parser.setLanguage(language);
      parsers[lang] = parser;
    } catch (e) {
      throw new ScanParserError(`Could not load the ${lang} grammar (${file}): ${e.message}`);
    }
  }
  cached = parsers;
  return cached;
}

module.exports = { loadParsers, ScanParserError };
