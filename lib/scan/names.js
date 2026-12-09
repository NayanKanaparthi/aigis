/**
 * names.js: helpers for matching an identifier against field terms.
 */

'use strict';

// "userEmail" -> ["user","email"]; "first_name" -> ["first","name"]; "SSN" -> ["ssn"]
function splitParts(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase());
}

// True when `parts` contains `termParts` as a contiguous run.
function containsRun(parts, termParts) {
  for (let i = 0; i + termParts.length <= parts.length; i++) {
    let ok = true;
    for (let j = 0; j < termParts.length; j++) {
      if (parts[i + j] !== termParts[j]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

function matchesAnyTerm(name, compiledTerms) {
  const parts = splitParts(name);
  if (parts.length === 0) return false;
  return compiledTerms.some((t) => containsRun(parts, t));
}

function compileTerms(terms) {
  return terms.map((t) => t.split('_'));
}

module.exports = { splitParts, matchesAnyTerm, compileTerms };
