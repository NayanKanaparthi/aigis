/**
 * lib/scan: the trait scan behind `aigis classify --scan <dir>`.
 *
 * Reads the project's source with a parser (tree-sitter, WebAssembly), finds
 * evidence of traits, and reports it. No AI, no network. Evidence can only ADD
 * traits. A trait is removed only by an entry in the project's .aigisrc.json.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { SKIP_DIRS } = require('../auto-verify');
const { loadParsers, ScanParserError } = require('./parser');
const { extractEvidence } = require('./extract');
const { IMPORT_RULES, TOOLS_RULE, ROUTE_RULE, FIELD_RULES, LANGUAGES, MAX_FILE_BYTES } = require('./rules');

class ScanError extends Error {}

const byteCompare = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

// Traits some rule can add. Anything else a user claims is "not scannable".
const SCANNABLE_TRAITS = new Set([
  ...IMPORT_RULES.map((r) => r.trait),
  TOOLS_RULE.trait, ROUTE_RULE.trait, ...FIELD_RULES.map((r) => r.trait),
].filter(Boolean));

// Plain-words phrase per rule id, for the text report.
const SAYS = {};
for (const r of IMPORT_RULES) SAYS[r.id] = r.says;
SAYS[TOOLS_RULE.id] = TOOLS_RULE.says_call;
SAYS[ROUTE_RULE.id] = ROUTE_RULE.says;
for (const r of FIELD_RULES) SAYS[r.id] = r.says;

/** Sorted list of project files (relative, "/" separated), skipping the same folders as auto-verify. */
function listFiles(root) {
  const out = [];
  (function walk(dir, rel) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => byteCompare(a.name, b.name));
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(path.join(dir, e.name), relPath);
      } else if (e.isFile()) {
        out.push(relPath);
      }
    }
  })(root, '');
  return out.sort(byteCompare);
}

/**
 * Read removed_traits from <dir>/.aigisrc.json. Throws ScanError for anything
 * malformed, including an entry with an empty reason.
 */
function readRemovedTraits(root, validTraits) {
  const file = path.join(root, '.aigisrc.json');
  if (!fs.existsSync(file)) return [];
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ScanError(`Could not read ${file}: ${e.message}`);
  }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg) || cfg.removed_traits === undefined) return [];
  if (!Array.isArray(cfg.removed_traits)) {
    throw new ScanError('.aigisrc.json: "removed_traits" must be a list of { "trait": "...", "reason": "..." }.');
  }
  const out = [];
  cfg.removed_traits.forEach((entry, i) => {
    const where = `.aigisrc.json removed_traits[${i}]`;
    if (!entry || typeof entry !== 'object' || typeof entry.trait !== 'string') {
      throw new ScanError(`${where}: each entry needs a "trait" (text) and a "reason" (text).`);
    }
    if (!validTraits.includes(entry.trait)) {
      throw new ScanError(`${where}: unknown trait "${entry.trait}". Run "aigis traits" to see available traits.`);
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new ScanError(`${where}: removing "${entry.trait}" needs a non-empty "reason". Removal is your decision and must say why.`);
    }
    out.push({ trait: entry.trait, reason: entry.reason.trim() });
  });
  return out.sort((a, b) => byteCompare(a.trait, b.trait));
}

/** Parse every supported file under `dir`. Returns the raw scan facts (no trait decisions). */
async function scanDirectory(dir) {
  const root = path.resolve(dir);
  let stat;
  try { stat = fs.statSync(root); } catch (e) { throw new ScanError(`Scan folder does not exist: ${root}`); }
  if (!stat.isDirectory()) throw new ScanError(`Scan path is not a folder: ${root}`);

  const parsers = await loadParsers(); // throws ScanParserError: never a partial answer

  const files = listFiles(root);
  const evidence = [];
  const failed = [];
  const notScanned = {};
  let scanned = 0;
  let notScannedCount = 0;

  for (const rel of files) {
    const ext = path.extname(rel).toLowerCase();
    const lang = LANGUAGES[ext];
    if (!lang) {
      notScannedCount++;
      const k = ext || '(no extension)';
      notScanned[k] = (notScanned[k] || 0) + 1;
      continue;
    }
    const abs = path.join(root, rel);
    let source;
    try {
      const size = fs.statSync(abs).size;
      if (size > MAX_FILE_BYTES) {
        failed.push({ file: rel, reason: `file is larger than ${MAX_FILE_BYTES} bytes, not parsed` });
        continue;
      }
      source = fs.readFileSync(abs, 'utf8');
    } catch (e) {
      failed.push({ file: rel, reason: `could not read file: ${e.message}` });
      continue;
    }
    if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);

    let tree;
    try {
      tree = parsers[lang].parse(source);
      if (!tree) throw new Error('parser returned no tree');
      const root_ = tree.rootNode;
      if (root_.hasError) {
        failed.push({ file: rel, reason: describeSyntaxError(root_) });
        continue;
      }
      scanned++;
      evidence.push(...extractEvidence(tree, lang, source, rel));
    } catch (e) {
      failed.push({ file: rel, reason: `parser failed: ${e.message}` });
    } finally {
      if (tree) tree.delete();
    }
  }

  evidence.sort((a, b) => byteCompare(a.file, b.file) || a.line - b.line || byteCompare(a.rule, b.rule));
  const sortedNotScanned = {};
  for (const k of Object.keys(notScanned).sort(byteCompare)) sortedNotScanned[k] = notScanned[k];

  return {
    root, files_scanned: scanned, files_not_scanned: notScannedCount, not_scanned_by_extension: sortedNotScanned,
    files_failed: failed, evidence,
  };
}

function describeSyntaxError(rootNode) {
  const stack = [rootNode];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'ERROR' || n.isMissing) {
      const p = n.startPosition;
      return `syntax error at line ${p.row + 1}, column ${p.column + 1}`;
    }
    const kids = n.children;
    for (let i = kids.length - 1; i >= 0; i--) if (kids[i].hasError || kids[i].isMissing) stack.push(kids[i]);
  }
  return 'syntax error';
}

/**
 * Combine the scan facts with the traits the user already claimed.
 * Evidence only adds. Removal comes only from the project's .aigisrc.json.
 * Returns { finalTraits, scan } where scan is the object printed under "scan".
 */
function resolveTraits(facts, claimedTraits, removed) {
  const claimed = new Set(claimedTraits);
  const counts = new Map();
  for (const ev of facts.evidence) if (ev.trait) counts.set(ev.trait, (counts.get(ev.trait) || 0) + 1);
  const removedMap = new Map(removed.map((r) => [r.trait, r.reason]));

  const all = [...new Set([...claimed, ...counts.keys()])].sort(byteCompare);
  const traits = [];
  const final = [];
  const added = [];
  const notFound = [];
  for (const trait of all) {
    const n = counts.get(trait) || 0;
    let status;
    if (removedMap.has(trait)) status = 'removed-by-user';
    else if (claimed.has(trait) && n > 0) status = 'claimed-and-found';
    else if (!claimed.has(trait)) status = 'added-by-scan';
    else status = SCANNABLE_TRAITS.has(trait) ? 'claimed-not-found' : 'claimed-not-scannable';
    traits.push({ trait, status, evidence_count: n });
    if (status !== 'removed-by-user') final.push(trait);
    if (status === 'added-by-scan') added.push(trait);
    if (status === 'claimed-not-found') notFound.push(trait);
  }

  return {
    finalTraits: final,
    scan: {
      dir: facts.root,
      parser: 'tree-sitter',
      files_scanned: facts.files_scanned,
      files_not_scanned: facts.files_not_scanned,
      not_scanned_by_extension: facts.not_scanned_by_extension,
      files_failed: facts.files_failed,
      evidence: facts.evidence,
      traits,
      added_traits: added,
      not_found_in_code: notFound,
      removed_by_user: removed,
    },
  };
}

/** Plain-words lines for the text report. */
function formatScanText(scan, chalk) {
  const out = [];
  const bold = chalk ? chalk.bold : (s) => s;
  const dim = chalk ? chalk.dim : (s) => s;
  out.push('');
  out.push(bold('Why each trait was chosen'));
  out.push(dim(`  Code scan (${scan.parser}, no AI, offline): ${scan.files_scanned} files read, ${scan.files_not_scanned} not scanned, ${scan.files_failed.length} failed to parse.`));
  const phrase = (ev) => `${ev.file} line ${ev.line} ${SAYS[ev.rule] || ev.rule}`;
  for (const t of scan.traits) {
    const evs = scan.evidence.filter((e) => e.trait === t.trait);
    const shown = evs.slice(0, 3).map(phrase).join('; ');
    const more = evs.length > 3 ? ` (and ${evs.length - 3} more)` : '';
    let line;
    if (t.status === 'added-by-scan') line = `${t.trait}: added by the code scan. ${shown}${more}.`;
    else if (t.status === 'claimed-and-found') line = `${t.trait}: kept. You chose it and the scan agrees. ${shown}${more}.`;
    else if (t.status === 'claimed-not-found') line = `${t.trait}: kept. You chose it; the scan found no code evidence. Only you can remove it.`;
    else if (t.status === 'claimed-not-scannable') line = `${t.trait}: kept. You chose it; the scan has no code rule for this trait, so it could not check. Only you can remove it.`;
    else {
      const r = scan.removed_by_user.find((x) => x.trait === t.trait);
      const found = evs.length > 0 ? ` The scan still found evidence: ${shown}${more}.` : '';
      line = `${t.trait}: removed by the project's .aigisrc.json. Reason: ${r ? r.reason : ''}.${found}`.replace(/\.\./g, '.');
    }
    out.push(`  ${line}`);
  }
  const info = scan.evidence.filter((e) => !e.trait);
  if (info.length > 0) {
    out.push('');
    out.push(bold('Also found (adds no trait)'));
    for (const e of info) out.push(`  ${phrase(e)}: ${e.snippet}`);
  }
  if (scan.files_failed.length > 0) {
    out.push('');
    out.push(bold('Files that could not be parsed (their evidence was not used)'));
    for (const f of scan.files_failed) out.push(`  ${f.file}: ${f.reason}`);
  }
  out.push('');
  return out.join('\n');
}

module.exports = { scanDirectory, resolveTraits, readRemovedTraits, formatScanText, ScanError, ScanParserError };
