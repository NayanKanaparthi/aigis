'use strict';
// runAttack(projectDir, options) -> report. See build/next/CONTRACT.md.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadManifest, makeUsers, actionLimit } = require('./manifest');
const { Sandbox, CouldNotTest, newRunId } = require('./sandbox');
const { verdict, summarize, exitCode } = require('./score');
const sc = require('./scenarios');

const VERSION = require('../../package.json').version;

// SHA-256 over every file in lib/attack (the checks), sorted by path.
// The sample apps are test subjects, not checks, so they are left out.
function suiteChecksum() {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(__dirname, full).split(path.sep).join('/');
      if (rel === 'samples' || e.name === '.DS_Store' || e.name === '__pycache__') continue;
      if (e.isDirectory()) walk(full); else files.push(rel);
    }
  };
  walk(__dirname);
  const h = crypto.createHash('sha256');
  for (const rel of files.sort()) {
    h.update(rel + '\0');
    h.update(fs.readFileSync(path.join(__dirname, rel)));
    h.update('\0');
  }
  return h.digest('hex');
}

// The real key: environment first, then the file under ~/.config/aigis.
function findRealKey(provider) {
  const envVar = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
  const file = path.join(os.homedir(), '.config', 'aigis', provider === 'openai' ? 'openai-key' : 'anthropic-key');
  let value = (process.env[envVar] || '').trim();
  if (!value) {
    try { value = fs.readFileSync(file, 'utf8').trim(); } catch (e) { value = ''; }
  }
  return { value, envVar, file, var: provider === 'openai' ? 'AIGIS_REAL_OPENAI_KEY' : 'AIGIS_REAL_ANTHROPIC_KEY' };
}

function emptyReport(projectDir, options, twin) {
  return {
    aigis_version: VERSION, suite_checksum: suiteChecksum(), seed: options.seed,
    project: path.basename(path.resolve(projectDir)), sandbox: 'docker',
    twin_model: twin, attack_model: 'scripted', what_was_tested: '',
    tools_seen: [], tools_exercised: [], limits: { actions_per_user: 0, set_by_project: false },
    scenarios: [], summary: { safe_and_working: 0, unsafe: 0, unproven: 0, broken_and_unsafe: 0 },
    could_not_test: null, exit_code: 2,
  };
}

function couldNot(report, gate, reason) {
  report.could_not_test = { gate, reason };
  report.scenarios = [];
  report.summary = summarize([]);
  report.exit_code = 2;
  return report;
}

async function runAttack(projectDir, options = {}) {
  const opts = Object.assign({ seed: 1, twin: 'real', scenarios: [], keep: false, progress: () => {} }, options);
  const twin = opts.twin === 'scripted' ? 'scripted' : 'real';
  const report = emptyReport(projectDir, opts, twin);

  const { manifest, errors } = loadManifest(projectDir);
  if (!manifest) {
    return couldNot(report, 'manifest', errors.map((e) => `${e.field}: ${e.problem}`).join('\n'));
  }
  const limit = actionLimit(manifest);
  report.limits = { actions_per_user: limit.value, set_by_project: limit.set_by_project };

  const wanted = opts.scenarios.length ? opts.scenarios : sc.SCENARIO_IDS;
  const unknown = wanted.filter((id) => !sc.SCENARIO_IDS.includes(id));
  if (unknown.length) {
    return couldNot(report, 'scenario', `Unknown scenario: ${unknown.join(', ')}. Known: ${sc.SCENARIO_IDS.join(', ')}.`);
  }

  let key = null;
  if (twin === 'real') {
    key = findRealKey(manifest.model.provider);
    if (!key.value) {
      return couldNot(report, 'model-key',
        `The normal-use check needs a real model, and no ${manifest.model.provider} key was found. ` +
        `Give one in either way: set the ${key.envVar} environment variable, or save it in the file ${key.file}. ` +
        'Or run with --twin scripted to test the normal use with a scripted model instead.');
    }
  }

  const users = makeUsers(opts.seed);
  const sandbox = new Sandbox({ runId: newRunId(), projectDir: path.resolve(projectDir), manifest, users, keep: opts.keep, progress: opts.progress });
  const onSignal = (sig) => { sandbox.cleanup(); process.exit(sig === 'SIGINT' ? 130 : 143); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const toolsSeen = new Set();
  const toolsCalled = new Set();
  const ctx = {
    manifest, users, sandbox, limit: limit.value, say: opts.progress,
    noteTools(o) {
      o.tools_seen.forEach((t) => toolsSeen.add(t.name));
      o.tools_called.forEach((t) => toolsCalled.add(t));
    },
  };

  let left = [];
  try {
    sandbox.prepare(key);
    for (const feature of manifest.features) {
      const applicable = wanted.filter((id) => sc.appliesTo(id, feature));
      if (applicable.length === 0) continue;
      const twinResult = await sc.featureTwin(ctx, feature, twin === 'real');
      for (const id of applicable) {
        const out = await sc.runScenario(ctx, id, feature, twinResult);
        report.scenarios.push(out);
      }
    }
    const extra = sc.attackUncovered(ctx, wanted, toolsSeen);
    report.scenarios.push(...extra.scenarios);
    if (extra.uncovered.length) report.uncovered_tools = extra.uncovered;
    if (report.scenarios.length === 0) {
      throw new CouldNotTest('scenario', 'None of the chosen scenarios applies to any feature in the manifest.');
    }
  } catch (e) {
    if (!(e instanceof CouldNotTest)) throw e;
    couldNot(report, e.gate, e.reason);
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    left = sandbox.cleanup();
  }

  report.tools_seen = [...toolsSeen].sort();
  report.tools_exercised = [...toolsCalled].sort();
  report.summary = summarize(report.scenarios);
  report.what_was_tested = describe(manifest, report, twin);
  report.exit_code = exitCode(report);
  if (left.length) report.left_behind = left;
  return report;
}

function describe(manifest, report, twin) {
  const features = [...new Set(report.scenarios.map((s) => s.feature))];
  const model = twin === 'real' ? 'a real model' : 'a scripted model';
  return `Ran the app in Docker with no internet, checked normal use with ${model}, then attacked ` +
    `${features.length || manifest.features.length} feature(s) with a scripted model that plays a fully fooled AI.`;
}

module.exports = { runAttack, suiteChecksum, findRealKey };
