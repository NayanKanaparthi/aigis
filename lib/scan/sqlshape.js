/**
 * sqlshape.js: does a string have the shape of an SQL statement?
 *
 * Used by the person-records-query rule. A string counts only when it reads as
 * SQL (any letter case, any spacing or line breaks), so prose that happens to
 * start with "Select", "Update", "Delete" or "With" does not:
 *   SELECT <column list> FROM <table>      (list: *, comma/paren expression, or one name with optional AS alias)
 *   INSERT INTO <table> (cols) | VALUES | SELECT | SET
 *   UPDATE <table> SET <column> =
 *   DELETE FROM <table> [;|WHERE|USING|RETURNING|ORDER|LIMIT|end]
 *   WITH <name> AS ( followed by one of the above
 */

'use strict';

const NAME = '[\\w."`\\[\\]]+';

const INSERT = new RegExp(`^\\s*insert\\s+(?:or\\s+\\w+\\s+)?into\\s+${NAME}\\s*(?:\\(|values\\b|select\\b|default\\b|set\\b)`, 'i');
const UPDATE = new RegExp(`^\\s*update\\s+${NAME}\\s+set\\s+${NAME}\\s*=`, 'i');
const DELETE = new RegExp(`^\\s*delete\\s+from\\s+${NAME}\\s*(?:;|$|where\\b|using\\b|returning\\b|order\\b|limit\\b)`, 'i');
const WITH = new RegExp(`^\\s*with\\s+(?:recursive\\s+)?${NAME}\\s*(?:\\([^)]*\\))?\\s+as\\s*(?:not\\s+materialized\\s*|materialized\\s*)?\\(\\s*(?:select|insert|update|delete|with)\\b`, 'i');
const SELECT = /^\s*select\s+([\s\S]*?)\s+from\s+(\S[\s\S]*)$/i;
const SINGLE_ITEM = new RegExp(`^${NAME}(?:\\s+as\\s+\\w+)?$`, 'i');
const TABLE_START = new RegExp(`^(?:${NAME}|\\()`);

function looksLikeSql(text) {
  if (INSERT.test(text) || UPDATE.test(text) || DELETE.test(text) || WITH.test(text)) return true;
  const m = SELECT.exec(text);
  if (!m) return false;
  const list = m[1].replace(/^(?:distinct|all)\s+/i, '').trim();
  const okList = list === '*' || list.includes(',') || list.includes('(') || SINGLE_ITEM.test(list);
  return okList && TABLE_START.test(m[2]);
}

module.exports = { looksLikeSql };
