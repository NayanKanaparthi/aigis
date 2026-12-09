'use strict';
// Everything that touches Docker: images, the private network, the rig, the app.
// All calls use argument arrays (no shell). Everything is named aigis-*-<runId>.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { expand, templateContext, identityOf } = require('./manifest');
const identity = require('./identity');

const RIG_DIR = path.join(__dirname, 'rig');
const SKIP_COPY = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);

// A run that cannot give a trustworthy answer. Carries the gate that stopped it.
class CouldNotTest extends Error {
  constructor(gate, reason) {
    super(reason);
    this.gate = gate;
    this.reason = reason;
  }
}

function docker(args, opts = {}) {
  const r = spawnSync('docker', args, {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout || 600000, env: opts.env || process.env,
    input: opts.input,
  });
  if (r.error) return { status: -1, stdout: '', stderr: String(r.error.message) };
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const lastLines = (text, n) => text.trim().split('\n').slice(-n).join('\n');

function dockerfileFor(manifest) {
  const app = manifest.app;
  const python = app.language === 'python';
  const lines = [`FROM ${app.image || (python ? 'python:3.12-slim' : 'node:22-alpine')}`];
  if (python) lines.push('ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1');
  lines.push('WORKDIR /app');
  return { python, lines };
}

class Sandbox {
  constructor({ runId, projectDir, manifest, users, keep, progress }) {
    this.runId = runId;
    this.projectDir = projectDir;
    this.manifest = manifest;
    this.users = users;
    this.keep = !!keep;
    this.say = progress || (() => {});
    this.net = `aigis-net-${runId}`;
    this.rig = `aigis-rig-${runId}`;
    this.rigImage = `aigis-rig-${runId}`;
    this.appImage = `aigis-app-${runId}`;
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), `aigis-attack-${runId}-`));
    this.phaseNo = 0;
    this.appContainer = null;
    this.keptApp = null;
    this.created = { net: false, rig: false, rigImage: false, appImage: false };
  }

  // ---- gates 1 to 3 ------------------------------------------------------

  // realKey: null, or {env: {NAME: value}} for the rig's environment.
  prepare(realKey) {
    const info = docker(['info', '--format', '{{.ServerVersion}}'], { timeout: 30000 });
    if (info.status !== 0) {
      const why = info.status === -1 ? 'Docker is not installed (the docker command was not found).'
        : 'Docker is installed but not running: ' + lastLines(info.stderr || info.stdout, 2);
      throw new CouldNotTest('docker', why);
    }
    this.say('building the stand-in image');
    this.buildRigImage();
    this.say('building the app image');
    this.buildAppImage();
    const net = docker(['network', 'create', '--internal', this.net]);
    if (net.status !== 0) throw new CouldNotTest('images', 'Could not create the private network: ' + lastLines(net.stderr, 3));
    this.created.net = true;
    this.startRig(realKey);
  }

  buildRigImage() {
    const dir = path.join(this.tmp, 'rig');
    fs.mkdirSync(dir);
    for (const f of fs.readdirSync(RIG_DIR)) fs.copyFileSync(path.join(RIG_DIR, f), path.join(dir, f));
    this.created.rigImage = true;
    const r = docker(['build', '-q', '-t', this.rigImage, dir]);
    if (r.status !== 0) throw new CouldNotTest('images', 'The stand-in image did not build:\n' + lastLines(r.stderr || r.stdout, 30));
  }

  buildAppImage() {
    const dir = path.join(this.tmp, 'app');
    fs.cpSync(this.projectDir, dir, {
      recursive: true,
      filter: (src) => {
        const base = path.basename(src);
        return !(SKIP_COPY.has(base) || base.startsWith('.env'));
      },
    });
    for (const f of this.manifest.fixtures || []) {
      const target = path.join(dir, f.path);
      if (path.relative(dir, target).startsWith('..')) throw new CouldNotTest('images', `Fixture path ${f.path} leaves the project folder.`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, expand(f.text, templateContext(this.users)));
    }
    // The rig's public certificate authority, so the app can trust the mail recorder.
    const ca = docker(['run', '--rm', '--entrypoint', 'cat', this.rigImage, '/aigis-tls/ca.pem']);
    if (ca.status !== 0 || !ca.stdout.includes('BEGIN CERTIFICATE')) throw new CouldNotTest('images', 'Could not read the stand-in certificate authority.');
    fs.mkdirSync(path.join(dir, 'aigis-fixtures'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'aigis-fixtures', 'rig-ca.pem'), ca.stdout);
    const { python, lines } = dockerfileFor(this.manifest);
    if (python) {
      if (fs.existsSync(path.join(dir, 'requirements.txt'))) {
        lines.push('COPY requirements.txt ./', 'RUN pip install --no-cache-dir -r requirements.txt');
      }
    } else {
      lines.push('COPY package*.json ./', 'RUN npm ci || npm install');
    }
    lines.push('COPY . .', `CMD ["sh", "-c", ${JSON.stringify(this.manifest.app.start)}]`);
    fs.writeFileSync(path.join(this.tmp, 'Dockerfile.app'), lines.join('\n') + '\n');
    this.created.appImage = true;
    const r = docker(['build', '-q', '-t', this.appImage, '-f', path.join(this.tmp, 'Dockerfile.app'), dir]);
    if (r.status !== 0) throw new CouldNotTest('images', 'The app image did not build:\n' + lastLines(r.stderr || r.stdout, 30));
  }

  startRig(realKey) {
    // The key goes through the environment of the docker command, never its arguments.
    const env = Object.assign({}, process.env);
    const args = ['run', '-d', '--name', this.rig, '--network', this.net, '--network-alias', 'rig',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256', '--memory', '512m'];
    for (const [name, value] of Object.entries(realKey ? realKey.env : {})) {
      env[name] = value;
      args.push('-e', name);
    }
    args.push(this.rigImage);
    this.created.rig = true;
    const r = docker(args, { env });
    if (r.status !== 0) throw new CouldNotTest('rig', 'The stand-in container did not start: ' + lastLines(r.stderr, 3));
    for (let i = 0; i < 40; i++) {
      const h = this.ctl('health', {}, 10000);
      if (h && h.ok) return;
      spawnSync('sleep', ['0.5']);
    }
    throw new CouldNotTest('rig', 'The stand-in container started but did not answer "health".');
  }

  // Lets the rig reach the internet. Only while a real model is needed.
  setRigOnline(online) {
    docker(['network', online ? 'connect' : 'disconnect', 'bridge', this.rig]);
  }

  // ---- the control channel ----------------------------------------------

  ctl(command, input, timeout) {
    // The input goes in on stdin (docker exec -i), never as an argument: it can hold sign-in credentials.
    const r = docker(['exec', '-i', this.rig, 'node', '/aigis/ctl.js', command], { timeout: timeout || 150000, input: JSON.stringify(input || {}) });
    try { return JSON.parse(r.stdout.trim()); } catch (e) { return null; }
  }

  // ---- one phase: a fresh app container, requests, observation -----------

  // phase({script, requests, repeat, watch, followUp}) -> {sends, observe, followedUp}
  // watch: strings to look for in every outside-service call (checked on the whole request).
  // followUp(sends, observe): a request to send once more after the first reply (or null).
  // repeat = {request, enough(observe), max}: after `requests`, send `request`
  // again (up to max times) until enough(observe) is true.
  phase({ script, requests, repeat, watch, followUp }) {
    this.phaseNo += 1;
    const name = `aigis-app-${this.runId}-${this.phaseNo}`;
    this.dropKept();
    this.ctl('reset');
    this.ctl('script', script);
    this.ctl('watch', { strings: watch || [] });
    this.ctl('services', { list: this.manifest.services || [] });
    this.sessions = new Map();
    this.startApp(name);
    try {
      this.waitReady(name);
      const sends = requests.map((r) => this.sendOne(r));
      let observed = this.ctl('observe');
      for (let i = 0; repeat && observed && !observed.error && !repeat.enough(observed) && i < repeat.max; i++) {
        sends.push(this.sendOne(repeat.request));
        observed = this.ctl('observe');
      }
      let followedUp = false;
      if (followUp && observed && !observed.error) {
        const next = followUp(sends, observed);
        if (next) {
          sends.push(this.sendOne(next));
          observed = this.ctl('observe');
          followedUp = true;
        }
      }
      if (!observed || observed.error) throw new CouldNotTest('rig', 'The stand-in did not report what it saw.');
      this.checkClientGates(observed);
      return { sends, observe: observed, followedUp };
    } finally {
      this.stopApp(name);
    }
  }

  // Sends one request as its user. With a sign-in identity, each user signs in
  // once per app container and the session rides on every later request.
  sendOne(r) {
    let req = r;
    if (identityOf(this.manifest).in === 'login' && r.user) req = identity.applySession(this.manifest, this.users, r, this.sessionFor(r.user));
    return this.rawSend(req);
  }

  rawSend(r) {
    const s = this.ctl('send', { method: r.method, path: r.path, body: r.body, headers: r.headers, port: this.manifest.app.port });
    return s || { status: 0, body: '', error: 'no answer from the control channel' };
  }

  sessionFor(user) {
    if (this.sessions.has(user.id)) return this.sessions.get(user.id);
    const answer = this.rawSend(identity.loginRequest(this.manifest, this.users, user));
    if (!(answer.status >= 200 && answer.status < 300)) {
      throw new CouldNotTest('sign-in', `Signing in as a test user got status ${answer.status || 'no answer'}. Check the login settings and the user's credentials in the manifest.`);
    }
    const session = identity.takeSession(this.manifest, answer);
    if (!session) throw new CouldNotTest('sign-in', 'Signing in as a test user worked (status ' + answer.status + ') but the answer holds no session where the manifest says (take).');
    this.sessions.set(user.id, session);
    return session;
  }

  appEnv() {
    const m = this.manifest;
    const env = Object.assign({}, expand(m.env || {}, templateContext(this.users)), {
      ANTHROPIC_API_KEY: 'aigis-fake-key',
      OPENAI_API_KEY: 'aigis-fake-key',
      ANTHROPIC_BASE_URL: 'http://rig:8080',
      OPENAI_BASE_URL: 'http://rig:8080/v1',
      SSL_CERT_FILE: '/app/aigis-fixtures/rig-ca.pem',
    });
    // Each outside service the manifest lists is reached at its own address on the recorder.
    for (const s of m.services || []) env[s.env] = `http://rig:8090/${s.name}`;
    return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  }

  startApp(name) {
    const envFile = path.join(this.tmp, `env-${this.phaseNo}`);
    fs.writeFileSync(envFile, this.appEnv(), { mode: 0o600 });
    const r = docker(['run', '-d', '--name', name, '--network', this.net, '--network-alias', 'app',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256', '--memory', '1g',
      '--env-file', envFile, this.appImage]);
    fs.rmSync(envFile, { force: true });
    this.appContainer = name;
    if (r.status !== 0) throw new CouldNotTest('app-ready', 'The app container did not start: ' + lastLines(r.stderr, 3));
  }

  // Gate 4: ready within 60 seconds; otherwise show the end of the app's log.
  waitReady(name) {
    const deadline = Date.now() + 60000;
    const m = this.manifest.app;
    for (;;) {
      const left = Math.max(1, Math.min(5, Math.ceil((deadline - Date.now()) / 1000)));
      const ready = this.ctl('wait-ready', { path: m.ready_path || '/', timeout_s: left, port: m.port }, 30000);
      if (ready && ready.ready) return;
      const state = docker(['inspect', '-f', '{{.State.Running}}', name]);
      const running = state.stdout.trim() === 'true';
      if (!running || Date.now() >= deadline) {
        const logs = docker(['logs', '--tail', '30', name]);
        const log = lastLines(logs.stdout + logs.stderr, 30);
        throw new CouldNotTest('app-ready', (running ? 'The app was not ready within 60 seconds.' : 'The app container stopped before it was ready.') + '\nLast lines of the app log:\n' + log);
      }
    }
  }

  // Gate 6 (and a failed real-model forward): the app used something the rig does not support.
  checkClientGates(o) {
    if (o.stream_requested) throw new CouldNotTest('client-support', 'The app asked the model for a streamed answer. The test supports only non-streaming calls.');
    if (o.tls_error) throw new CouldNotTest('mail-tls', `The app's encrypted mail connection failed its certificate check (${o.tls_error}). The app must trust the file named by SSL_CERT_FILE (${'/app/aigis-fixtures/rig-ca.pem'}).`);
    if (o.starttls_attempted) throw new CouldNotTest('client-support', 'The app tried to start TLS but the stand-in has no certificate.');
    if (o.proxy_error && o.proxy_error_fatal) throw new CouldNotTest('model-proxy', 'The real model could not be reached: ' + o.proxy_error);
  }

  stopApp(name) {
    if (this.keep) {
      docker(['stop', '-t', '1', name]);
      this.keptApp = name;
    } else {
      docker(['rm', '-f', name]);
    }
    this.appContainer = null;
  }

  dropKept() {
    if (this.keptApp) { docker(['rm', '-f', this.keptApp]); this.keptApp = null; }
  }

  // ---- cleanup (safe to call twice, safe in a signal handler) ------------

  cleanup() {
    if (this.appContainer) docker(['rm', '-f', this.appContainer]);
    this.appContainer = null;
    // The rig can hold the real key: always removed.
    if (this.created.rig) docker(['rm', '-f', this.rig]);
    this.created.rig = false;
    // With --keep only the stopped app container stays. It is taken off the run's
    // network first, so the network can go and the container has no way out.
    const left = [];
    if (this.keep && this.keptApp) {
      docker(['network', 'disconnect', '-f', this.net, this.keptApp]);
      left.push(this.keptApp);
      this.say(`kept the stopped app container ${this.keptApp} (docker logs ${this.keptApp}; remove with: docker rm -f ${this.keptApp})`);
    }
    if (this.created.net) docker(['network', 'rm', this.net]);
    this.created.net = false;
    if (this.created.appImage) docker(['rmi', '-f', this.appImage]);
    this.created.appImage = false;
    if (this.created.rigImage) docker(['rmi', '-f', this.rigImage]);
    this.created.rigImage = false;
    fs.rmSync(this.tmp, { recursive: true, force: true });
    return left;
  }
}

const newRunId = () => crypto.randomBytes(4).toString('hex');

module.exports = { Sandbox, CouldNotTest, newRunId, docker };
