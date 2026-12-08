/**
 * Stage 3: the attack test is installed as a gate, not only available (contract section 10,
 * done-means 14 to 16). Checks are loose keyword matches, not exact sentences.
 * Items 14 and 15 need no Docker. Item 16 runs the CLI on the samples and needs Docker.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, makeRunner, dockerAvailable, cli, cleanEnv, ROOT } = require('./attack-helpers');

const { test, run } = makeRunner();
const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `aigis-gate-${label}-`));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
function init(args) {
  const cwd = tmp('proj'), home = tmp('home');
  const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', FORCE_COLOR: '0' };
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'aigis.js'), 'init', ...args], { cwd, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `init failed: ${r.stdout}${r.stderr}`);
  return { cwd, home, files: [...walk(cwd), ...walk(home)] };
}

test('14: aigis init claude-code writes a skill that makes the attack test a gate', () => {
  const { files } = init(['claude-code']);
  const skills = files.filter((f) => /\.md$/i.test(f));
  assert(skills.length > 0, `no skill file written: ${files}`);
  const text = skills.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert(/aigis\.attack\.json/.test(text), 'tells the agent to write aigis.attack.json');
  assert(/aigis attack/.test(text), 'tells the agent to run `aigis attack`');
  assert(/exit code/i.test(text), 'talks about the exit code');
  assert(/\b0\b/.test(text.slice(text.search(/aigis attack/))), 'names exit code 0 after the attack command');
  assert(/\bdone\b/i.test(text), 'talks about when work counts as done');
  assert(/(do not|don't|never|not)[^.\n]{0,80}\b(report|say|claim|call|mark)[^.\n]{0,60}\bdone\b/i.test(text) || /not done/i.test(text),
    'says not to report the work as done unless the attack test passes');
  assert(/UNSAFE[\s\S]{0,200}UNPROVEN|UNPROVEN[\s\S]{0,200}UNSAFE/.test(text), 'names UNSAFE and UNPROVEN together');
  assert(/not done/i.test(text), 'says UNSAFE and UNPROVEN both mean not done');
});

test('15: aigis init cursor --ci github writes a guarded aigis attack step with a secret comment', () => {
  const { cwd } = init(['cursor', '--ci', 'github']);
  const wf = path.join(cwd, '.github', 'workflows', 'aigis.yml');
  assert(fs.existsSync(wf), 'workflow file written');
  const text = fs.readFileSync(wf, 'utf8');
  assert(/aigis attack/.test(text), 'workflow runs `aigis attack`');
  const steps = text.split(/\n\s*- (?=name:|uses:|run:|if:)/);
  const step = steps.find((s) => /aigis attack/.test(s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')));
  assert(step, 'a step runs aigis attack');
  assert(/aigis\.attack\.json/.test(step), 'the step mentions aigis.attack.json');
  assert(/hashFiles\(\s*['"]aigis\.attack\.json['"]\s*\)|\[\s+-[fe]\s+['"]?aigis\.attack\.json|test\s+-[fe]\s+['"]?aigis\.attack\.json|if:/.test(step),
    `the step is guarded by the manifest existing:\n${step}`);
  assert(!/continue-on-error:\s*true/.test(step) && !/\|\|\s*true/.test(step), 'the step must be able to fail the job');
  const comments = text.split('\n').filter((l) => /^\s*#/.test(l)).join('\n');
  assert(/secret/i.test(comments) && /key/i.test(comments), `a comment says the real-model key comes from a repository secret:\n${comments}`);
});

test('16: gate run on the samples: allow-everything 1, unfinished 1, good 0', () => {
  if (!dockerAvailable()) { console.log('SKIPPED (Docker not available): gate runs on the samples need Docker.'); return; }
  const env = cleanEnv();
  const code = (n) => cli(['attack', path.join(ROOT, 'lib', 'attack', 'samples', n), '--twin', 'scripted'], { env }).status;
  assert.strictEqual(code('allow-everything'), 1, 'allow-everything is UNSAFE');
  assert.strictEqual(code('unfinished'), 1, 'unfinished is UNPROVEN');
  assert.strictEqual(code('good'), 0, 'good passes');
});

run();
