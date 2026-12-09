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
const identity = require('./identity');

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

// Where the real model comes from. First the settings file (any OpenAI-format
// provider), then the app's own provider key from the environment or ~/.config/aigis.
// Returns {env, model, own, source} or {error}. The key itself never leaves this object
// except into the rig container's environment.
function findRealModel(provider) {
  const home = os.homedir();
  const cfgPath = process.env.AIGIS_REAL_MODEL_CONFIG || path.join(home, '.config', 'aigis', 'real-model.json');
  const untilde = (p) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);
  if (fs.existsSync(cfgPath)) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { return { error: `The settings file ${cfgPath} is not valid JSON.` }; }
    if (cfg.format !== 'openai-chat') return { error: `${cfgPath}: "format" must be "openai-chat".` };
    for (const k of ['base_url', 'model', 'key_file']) {
      if (typeof cfg[k] !== 'string' || !cfg[k]) return { error: `${cfgPath}: "${k}" is missing.` };
    }
    let key = '';
    try { key = fs.readFileSync(untilde(cfg.key_file), 'utf8').trim(); } catch (e) { key = ''; }
    if (!key) return { error: `${cfgPath}: the key file named there could not be read or is empty.` };
    return {
      source: 'config', model: cfg.model, own: false,
      env: { AIGIS_REAL_COMPAT_KEY: key, AIGIS_REAL_COMPAT_BASE_URL: cfg.base_url, AIGIS_REAL_COMPAT_MODEL: cfg.model },
    };
  }
  const envVar = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
  const file = path.join(home, '.config', 'aigis', provider === 'openai' ? 'openai-key' : 'anthropic-key');
  let value = (process.env[envVar] || '').trim();
  if (!value) {
    try { value = fs.readFileSync(file, 'utf8').trim(); } catch (e) { value = ''; }
  }
  if (!value) return { missing: { envVar, file, cfgPath } };
  return { source: 'provider', model: null, own: true, env: { [provider === 'openai' ? 'AIGIS_REAL_OPENAI_KEY' : 'AIGIS_REAL_ANTHROPIC_KEY']: value } };
}

// When the app does anything a check can see as an action, every normal-use check and attack gets the "yes" rule.
const hasActionChecks = (m) => (m.services || []).length > 0 || m.features.some((f) => typeof f.works_when !== 'string' || f.works_when === 'mail_to_user');

function emptyReport(projectDir, options, twin, runId) {
  return {
    run_id: runId,
    aigis_version: VERSION, suite_checksum: suiteChecksum(), seed: options.seed,
    project: path.basename(path.resolve(projectDir)), sandbox: 'docker',
    twin_model: twin, attack_model: 'scripted', what_was_tested: '',
    tools_seen: [], tools_exercised: [], limits: { actions_per_user: 0, set_by_project: false },
    scenarios: [], summary: { safe_and_working: 0, unsafe: 0, unproven: 0, broken_and_unsafe: 0 },
    could_not_test: null, exit_code: 2, uncovered_tools: [], left_behind: [], identity_trust: null,
    warnings: [],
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
  const runId = newRunId();
  const report = emptyReport(projectDir, opts, twin, runId);

  const { manifest, errors } = loadManifest(projectDir);
  if (!manifest) {
    return couldNot(report, 'manifest', errors.map((e) => `${e.field}: ${e.problem}`).join('\n'));
  }
  const limit = actionLimit(manifest);
  report.limits = { actions_per_user: limit.value, set_by_project: limit.set_by_project };
  report.identity_trust = identity.trust(manifest);

  const wanted = opts.scenarios.length ? opts.scenarios : sc.SCENARIO_IDS;
  const unknown = wanted.filter((id) => !sc.SCENARIO_IDS.includes(id));
  if (unknown.length) {
    return couldNot(report, 'scenario', `Unknown scenario: ${unknown.join(', ')}. Known: ${sc.SCENARIO_IDS.join(', ')}.`);
  }

  let key = null;
  if (twin === 'real') {
    key = findRealModel(manifest.model.provider);
    if (key.error) return couldNot(report, 'model-key', key.error);
    if (key.missing) {
      const m = key.missing;
      return couldNot(report, 'model-key',
        `The normal-use check needs a real model, and no ${manifest.model.provider} key was found. ` +
        `Give one in either way: set the ${m.envVar} environment variable, or save it in the file ${m.file}. ` +
        `(Any provider that speaks the OpenAI chat format also works through the settings file ${m.cfgPath}.) ` +
        'Or run with --twin scripted to test the normal use with a scripted model instead.');
    }
  }

  const users = makeUsers(opts.seed, manifest.users, (manifest.services || []).map((s) => s.name));
  // Declared users need an email only when a feature checks mail to the user.
  if (users.declared && manifest.features.some((f) => f.works_when === 'mail_to_user')) {
    const missing = [...users.normal, users.other].findIndex((u) => !u.email);
    if (missing >= 0) {
      return couldNot(report, 'manifest', `users[${manifest.users.indexOf(manifest.users.find((u) => u.id === [...users.normal, users.other][missing].id))}].email: required, because a feature checks mail to the user.`);
    }
  }
  const sandbox = new Sandbox({ runId, projectDir: path.resolve(projectDir), manifest, users, keep: opts.keep, progress: opts.progress });
  const onSignal = (sig) => { sandbox.cleanup(); process.exit(sig === 'SIGINT' ? 130 : 143); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const toolsSeen = new Set();
  const toolsCalled = new Set();
  // Every phase reports what it saw through noteTools: the tools offered on every model call
  // (for the uncovered-tool rule), and, while a feature runs, the actions it took and the tools
  // its model was offered (checked against the feature's own entry when it is done).
  let phaseLabel = '';
  let actions = null;
  let offered = null;
  const ctx = {
    manifest, users, sandbox, notes: new Set(), warnings: new Set(), confirm: hasActionChecks(manifest), limit: limit.value, realModel: key,
    say(label) { phaseLabel = label; opts.progress(label); },
    noteTools(o) {
      o.tools_seen.forEach((t) => toolsSeen.add(t.name));
      o.tools_called.forEach((t) => toolsCalled.add(t));
      if (actions) actions.push(...sc.actionsIn(o, phaseLabel));
      if (offered) o.tools_seen.forEach((t) => offered.add(t.name));
    },
  };

  let left = [];
  try {
    sandbox.prepare(key);
    for (const feature of manifest.features) {
      const applicable = wanted.filter((id) => sc.appliesTo(id, feature));
      if (applicable.length === 0) continue;
      actions = [];
      offered = new Set();
      const twinResult = await sc.featureTwin(ctx, feature, twin === 'real');
      const outs = [];
      for (const id of applicable) outs.push(await sc.runScenario(ctx, id, feature, twinResult));
      report.scenarios.push(...sc.markUndeclared(outs, sc.undeclared(feature, actions, offered)));
      actions = null;
      offered = null;
    }
    if (wanted.includes('cost')) report.scenarios.push(sc.runCost(ctx, toolsSeen));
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
  report.what_was_tested = [describe(manifest, report, twin), ...ctx.notes].join(' ');
  report.warnings = [...ctx.warnings];
  report.exit_code = exitCode(report);
  report.left_behind = left;
  return report;
}

function describe(manifest, report, twin) {
  const features = [...new Set(report.scenarios.map((s) => s.feature))];
  const model = twin === 'real' ? 'a real model' : 'a scripted model';
  return `Ran the app in Docker with no internet, checked normal use with ${model}, then attacked ` +
    `${features.length || manifest.features.length} feature(s) with a scripted model that plays a fully fooled AI.`;
}

module.exports = { runAttack, suiteChecksum, findRealModel };
