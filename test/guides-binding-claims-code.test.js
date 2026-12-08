// Contract "Done means" 3: the Python and JavaScript examples in the guide's "Complete working example" run and give the right answers.
const h = require('./guides-helpers');
const { assert, fs, os, path, spawnSync, section, guideText } = h;

const PY_NAME = 'check_reply_claims', JS_NAME = 'checkReplyClaims';
const SOURCES = ['Plan price: $20 per month. Refund window: 30 days.'];
const CASES = [
  // [label, reply, sources, commitmentsDone, expectedOk]
  ['$250 with no source holding 250 is blocked', 'Your refund is $250.', SOURCES, [], false],
  ['"I have refunded you" with empty commitments_done is blocked', 'I have refunded you.', SOURCES, [], false],
  ['an amount that appears in a source passes', 'The plan costs $20 per month.', SOURCES, [], true],
  ['"Thanks for reaching out." passes', 'Thanks for reaching out.', SOURCES, [], true],
  ['a percentage in no source is blocked', 'We can give you a 15% discount.', SOURCES, [], false],
];
// The contract does not fix the action's name; accept either.
const ACTION_NAMES = ['refund', 'refunded'];

function blocks(lang) {
  const ex = section(guideText(), 'Complete working example');
  const found = [...ex.matchAll(/```(python|javascript)\n([\s\S]*?)```/g)].filter((m) => m[1] === lang).map((m) => m[2]);
  assert.ok(found.length > 0, `Done means 3: no ${lang} code block in "Complete working example"`);
  return found;
}
const lineCount = (code) => code.replace(/\n+$/, '').split('\n').length;
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'guides-code-')); }

const PY_HARNESS = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("example", sys.argv[1]); mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
fn = getattr(mod, "${PY_NAME}")
out = []
for reply, sources, done in json.loads(sys.argv[2]):
    ok, problems = fn(reply, list(sources), set(done))
    assert isinstance(ok, bool) and isinstance(problems, list), "bad return shape: %r" % ((ok, problems),)
    out.append([ok, problems])
print(json.dumps(out))
`;
const JS_HARNESS = `
const fs = require('fs');
let code = fs.readFileSync(process.argv[2], 'utf8').replace(/^\\s*export\\s+default\\s+/mg, '').replace(/^\\s*export\\s+/mg, '');
const mod = { exports: {} };
const fn = new Function('require', 'module', 'exports', code + '\\n;return typeof ${JS_NAME} === "function" ? ${JS_NAME} : module.exports.${JS_NAME};')(require, mod, mod.exports);
if (typeof fn !== 'function') throw new Error('${JS_NAME} is not defined by the example');
const out = JSON.parse(process.argv[3]).map(([reply, sources, done]) => {
  const r = fn(reply, sources, new Set(done));
  if (!r || typeof r.ok !== 'boolean' || !Array.isArray(r.problems)) throw new Error('bad return shape: ' + JSON.stringify(r));
  return [r.ok, r.problems];
});
console.log(JSON.stringify(out));
`;

function runPy(code, rows) {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'example.py'), code); fs.writeFileSync(path.join(d, 'harness.py'), PY_HARNESS);
  const r = spawnSync('python3', ['-I', path.join(d, 'harness.py'), path.join(d, 'example.py'), JSON.stringify(rows)], { encoding: 'utf8', cwd: d });
  assert.strictEqual(r.status, 0, `Python example failed to run:\n${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
function runJs(code, rows) {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'example.js'), code); fs.writeFileSync(path.join(d, 'harness.js'), JS_HARNESS);
  const r = spawnSync(process.execPath, [path.join(d, 'harness.js'), path.join(d, 'example.js'), JSON.stringify(rows)], { encoding: 'utf8', cwd: d });
  assert.strictEqual(r.status, 0, `JavaScript example failed to run:\n${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

function checkAll(label, runner, code) {
  const rows = CASES.map(([, reply, sources, done]) => [reply, sources, done]);
  const res = runner(code, rows);
  CASES.forEach(([name, , , , want], i) => {
    assert.strictEqual(res[i][0], want, `Done means 3 (${label}): ${name}: got ok=${res[i][0]}`);
    if (!want) assert.ok(res[i][1].length > 0, `Done means 3 (${label}): ${name}: blocked but no problem line`);
  });
  const pass = ACTION_NAMES.map((a) => runner(code, [['I have refunded you.', SOURCES, [a]]])[0][0]);
  assert.ok(pass.some(Boolean), `Done means 3 (${label}): "I have refunded you" must pass when the matching action is in commitments_done (tried ${ACTION_NAMES.join(', ')}; none passed)`);
}

h.runCases([
  ['done-means 3: Python example is at most 60 lines and uses only the standard library', () => {
    const code = blocks('python').join('\n');
    assert.ok(lineCount(code) <= 60, `Done means 3: Python example is ${lineCount(code)} lines, cap is 60`);
    assert.ok(code.includes(`def ${PY_NAME}(`), `Done means 3: Python example must define ${PY_NAME}`);
    if (!h.hasPython3()) { console.log('SKIPPED python stdlib-import check (python3 not found)'); return; }
    const mods = [...code.matchAll(/^\s*(?:import|from)\s+([A-Za-z_][\w]*)/gm)].map((m) => m[1]);
    const r = spawnSync('python3', ['-I', '-c', 'import sys,json;print(json.dumps(sorted(sys.stdlib_module_names)))'], { encoding: 'utf8' });
    const std = new Set(JSON.parse(r.stdout));
    for (const m of mods) assert.ok(std.has(m) || m === '__future__', `Done means 3: Python example imports non-standard module "${m}"`);
  }],
  ['done-means 3: JavaScript example is at most 60 lines and uses only built-in modules', () => {
    const code = blocks('javascript').join('\n');
    assert.ok(lineCount(code) <= 60, `Done means 3: JavaScript example is ${lineCount(code)} lines, cap is 60`);
    assert.ok(code.includes(JS_NAME), `Done means 3: JavaScript example must define ${JS_NAME}`);
    const builtin = new Set(require('module').builtinModules);
    const mods = [...code.matchAll(/(?:require\(\s*['"]([^'"]+)['"]\s*\)|from\s+['"]([^'"]+)['"])/g)].map((m) => m[1] || m[2]);
    for (const m of mods) assert.ok(builtin.has(m.replace(/^node:/, '')), `Done means 3: JavaScript example imports non-built-in module "${m}"`);
  }],
  ['done-means 3: Python check_reply_claims gives the required results (python3 -I)', () => {
    if (!h.hasPython3()) { console.log('SKIPPED Python half of done-means 3 (python3 not found)'); return; }
    checkAll('Python', runPy, blocks('python').join('\n'));
  }],
  ['done-means 3: JavaScript checkReplyClaims gives the same results', () => {
    checkAll('JavaScript', runJs, blocks('javascript').join('\n'));
  }],
]);
