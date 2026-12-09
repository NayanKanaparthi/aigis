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
  // Point 1, when: the model can call tools or read user data.
  assert(/\btools?\b/i.test(text) && /user data/i.test(text), 'says when: tools or user data');
  // Point 2, do: write the manifest and run the attack test.
  assert(/aigis\.attack\.json/.test(text), 'tells the agent to write aigis.attack.json');
  assert(/aigis attack/.test(text), 'tells the agent to run `aigis attack`');
  // Point 3, done only at exit 0; UNSAFE or UNPROVEN means not done.
  assert(/exit(s|ing)?\s*(code\s*)?0\b/i.test(text), 'names exit 0');
  assert(/\bdone\b/i.test(text) && /not done/i.test(text), 'says what is not done');
  assert(/UNSAFE[\s\S]{0,60}UNPROVEN|UNPROVEN[\s\S]{0,60}UNSAFE/.test(text), 'names UNSAFE and UNPROVEN together');
  // Point 4, never change the manifest, its limits or a test to get a pass.
  assert(/(never|do not|don't)\s+change[^.\n]{0,40}manifest[^.\n]{0,60}limits[^.\n]{0,40}test/i.test(text), 'never change the manifest, its limits or a test');

  // The gate block: the numbered step that mentions `aigis attack` is short.
  const block = text.split('\n').filter((l) => /^\s*\d+\.\s/.test(l) && /aigis attack/.test(l));
  assert(block.length >= 1, 'a numbered step mentions `aigis attack`');
  for (const l of block) assert(l.trim().length <= 365, `gate block is ${l.trim().length} characters, cap is 365: ${l.trim()}`);
  for (const l of block) assert(/aigis attack --example/.test(l), `the gate block names \`aigis attack --example\`: ${l.trim()}`);
  const core = fs.readFileSync(path.join(ROOT, 'content', 'skills', 'core.md'), 'utf8');
  assert(core.length <= 5984, `content/skills/core.md is ${core.length} characters, cap is 5984`);
  // The block sits among the workflow steps, ahead of the commands list.
  assert(core.indexOf('aigis attack') < core.indexOf('## Available commands'), 'the gate block comes before the commands list');
});

test('15: aigis init cursor --ci github writes an unguarded `aigis gate --ci` step with a secret comment', () => {
  const { cwd } = init(['cursor', '--ci', 'github']);
  const wf = path.join(cwd, '.github', 'workflows', 'aigis.yml');
  assert(fs.existsSync(wf), 'workflow file written');
  const text = fs.readFileSync(wf, 'utf8');
  assert(/aigis gate --ci/.test(text), 'workflow runs `aigis gate --ci` (which runs the attack test when the scan finds AI tools)');
  const steps = text.split(/\n\s*- (?=name:|uses:|run:|if:)/);
  const step = steps.find((s) => /aigis gate --ci/.test(s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')));
  assert(step, 'a step runs aigis gate --ci');
  // The gate itself decides whether the app has AI tools; a missing manifest must fail the job, so the step is not skipped by a manifest check.
  assert(!/hashFiles\(\s*['"]aigis\.attack\.json/.test(step) && !/\[\s+-[fe]\s+['"]?aigis\.attack\.json|test\s+-[fe]\s+['"]?aigis\.attack\.json/.test(step),
    `the step is not guarded by the manifest existing (a missing manifest must fail CI):\n${step}`);
  assert(!/^\s*if:/m.test(step), `the step has no skip condition:\n${step}`);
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
