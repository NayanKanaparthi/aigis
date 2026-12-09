'use strict';
// What `aigis init claude-code` and `aigis init codex` add so the gate runs at the end of the
// agent's turn. Merge only: every existing key, hook and rule is kept, an invalid file is
// refused (nothing written), and running twice adds nothing twice.

const fs = require('fs');
const path = require('path');

const HOOK_TIMEOUT_SECONDS = 900;
const COMMANDS = { 'claude-code': 'aigis gate --hook claude-code', codex: 'aigis gate --hook codex' };
const DENY_RULE = 'Bash(aigis gate --waive:*)';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function hookEntry(agent) {
  return { hooks: [{ type: 'command', command: COMMANDS[agent], timeout: HOOK_TIMEOUT_SECONDS }] };
}

function hasGateHook(stopList) {
  return stopList.some((g) => isObj(g) && Array.isArray(g.hooks) &&
    g.hooks.some((h) => isObj(h) && typeof h.command === 'string' && /\baigis gate\b/.test(h.command)));
}

function readJson(file, display) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { exists: false, data: {}, raw: '' };
    return { error: `Could not read ${display}: ${e.message}` };
  }
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (text.trim() === '') return { error: `${display} is empty. Put {} in it or remove it, then re-run.` };
  let data;
  try { data = JSON.parse(text); } catch (e) {
    return { error: `${display} is not valid JSON (${e.message}).` };
  }
  if (!isObj(data)) return { error: `${display} must hold a JSON object.` };
  return { exists: true, data, raw: text };
}

function indentOf(raw) {
  const m = raw.match(/^([ \t]+)\S/m);
  return m ? m[1] : '  ';
}

/**
 * Work out the merged file without writing anything.
 * @returns {{error:string}|{file,display,text:string|null,added:string[]}}  text is null when nothing changes.
 */
function plan(root, agent) {
  const rel = agent === 'codex' ? '.codex/hooks.json' : '.claude/settings.json';
  const file = path.join(root, ...rel.split('/'));
  const cur = readJson(file, rel);
  if (cur.error) return { error: cur.error };
  const data = cur.data;
  const added = [];

  if (data.hooks !== undefined && !isObj(data.hooks)) return { error: `${rel}: "hooks" must be an object.` };
  if (data.hooks !== undefined && data.hooks.Stop !== undefined && !Array.isArray(data.hooks.Stop)) return { error: `${rel}: "hooks.Stop" must be a list.` };
  if (agent === 'claude-code' && data.permissions !== undefined) {
    if (!isObj(data.permissions)) return { error: `${rel}: "permissions" must be an object.` };
    if (data.permissions.deny !== undefined && !Array.isArray(data.permissions.deny)) return { error: `${rel}: "permissions.deny" must be a list.` };
  }

  const hooks = data.hooks || {};
  const stop = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  if (!hasGateHook(stop)) {
    stop.push(hookEntry(agent));
    hooks.Stop = stop;
    data.hooks = hooks;
    added.push(`Stop hook: ${COMMANDS[agent]} (timeout ${HOOK_TIMEOUT_SECONDS} seconds)`);
  }
  if (agent === 'claude-code') {
    const perms = data.permissions || {};
    const deny = Array.isArray(perms.deny) ? perms.deny : [];
    if (!deny.includes(DENY_RULE)) {
      deny.push(DENY_RULE);
      perms.deny = deny;
      data.permissions = perms;
      added.push(`permission rule (deny): ${DENY_RULE}`);
    }
  }
  if (added.length === 0) return { file, display: rel, text: null, added, existed: cur.exists };
  const indent = cur.exists ? indentOf(cur.raw) : '  ';
  return { file, display: rel, text: JSON.stringify(data, null, indent) + '\n', added, existed: cur.exists };
}

function apply(p) {
  if (p.text === null) return;
  fs.mkdirSync(path.dirname(p.file), { recursive: true });
  let mode = 0o644;
  try { mode = fs.statSync(p.file).mode & 0o777; } catch (_) {}
  const tmp = `${p.file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, p.text, { mode });
  fs.renameSync(tmp, p.file);
}

module.exports = { plan, apply, COMMANDS, DENY_RULE, HOOK_TIMEOUT_SECONDS };
