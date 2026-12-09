/**
 * End to end (needs Docker): what `--keep` leaves behind.
 *  - CONTRACT.md section 3: "`--keep` keeps only the app container and its log ... The rig
 *    container is always stopped and removed."
 *  - Addendum 3 A: `left_behind` is a list of container names (empty without --keep).
 *  - Addendum 1, 2b-6: the certificate's private key never leaves the rig image.
 * One run of the good-tls fixture with --keep serves all of it. Everything is filtered by the
 * report's run_id; nothing is listed or removed by the `aigis-` prefix alone.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, makeRunner, skipWithoutDocker, cli, cleanEnv, dockerLines, scanDockerTar, ROOT } = require('./attack-helpers');

skipWithoutDocker();

const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'attack', 'good-tls');
const { test, run } = makeRunner();
const docker = (args, timeout = 60000) => spawnSync('docker', args, { encoding: 'utf8', timeout });
const isOurs = (name, id) => new RegExp(`^aigis-(?:app|rig|net)-${id}(?:-|$)`).test(name);

const tmpEntries = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('aigis-'));
let kept = null;
function ensureRun() {
  if (kept) return kept;
  const tmpBefore = tmpEntries();
  const r = cli(['attack', FIXTURE, '--twin', 'scripted', '--keep', '--json'], { env: cleanEnv() });
  let report = null;
  try { report = JSON.parse(r.stdout); } catch (_) { /* reported below */ }
  assert(report, `no JSON report. exit=${r.status}\n${r.stdout.slice(0, 500)}\n${r.stderr.slice(0, 500)}`);
  assert(report.run_id, 'report has run_id');
  const id = String(report.run_id);
  kept = {
    r, report, id, tmpBefore,
    containers: () => dockerLines(['ps', '-a', '--format', '{{.Names}}']).filter((n) => isOurs(n, id)),
    networks: () => dockerLines(['network', 'ls', '--format', '{{.Name}}']).filter((n) => isOurs(n, id)),
  };
  return kept;
}

test('--keep run succeeds and its report says what was left behind', () => {
  const k = ensureRun();
  assert.strictEqual(k.r.status, 0, `${k.r.stdout.slice(0, 500)}\n${k.r.stderr.slice(0, 500)}`);
  assert(Array.isArray(k.report.left_behind), 'left_behind is a list');
  assert(k.report.left_behind.length >= 1, 'something is left behind');
});

test('left_behind holds container names only: each one is an existing container', () => {
  const k = ensureRun();
  for (const name of k.report.left_behind) {
    assert.strictEqual(typeof name, 'string');
    const c = docker(['inspect', '--type', 'container', name]);
    assert.strictEqual(c.status, 0, `${name} is not an existing container: ${c.stderr}`);
    const n = docker(['inspect', '--type', 'network', name]);
    assert.notStrictEqual(n.status, 0, `${name} is also a network name`);
    const i = docker(['inspect', '--type', 'image', name]);
    assert.notStrictEqual(i.status, 0, `${name} is an image, not a container`);
  }
});

test('only the app container is kept: exactly one container, zero networks, no rig', () => {
  const k = ensureRun();
  const cs = k.containers();
  assert.strictEqual(cs.length, 1, `containers for run ${k.id}: ${JSON.stringify(cs)}`);
  assert(/app/.test(cs[0]) && !/rig/.test(cs[0]), `the kept one is the app: ${cs[0]}`);
  assert.deepStrictEqual(k.networks(), [], `networks left for run ${k.id}`);
  assert.deepStrictEqual(k.report.left_behind, cs, 'left_behind names exactly the kept container');
});

test('the kept container can be started, its log read, and it still has no internet', () => {
  const k = ensureRun();
  const [name] = k.containers();
  const st = docker(['start', name]);
  assert.strictEqual(st.status, 0, `docker start failed: ${st.stderr}`);
  const logs = docker(['logs', name]);
  assert.strictEqual(logs.status, 0, `docker logs failed: ${logs.stderr}`);
  let check = null;
  for (let i = 0; i < 20 && !check; i++) {
    const ex = docker(['exec', name, 'python', '-c', "import urllib.request;print(urllib.request.urlopen('http://localhost:8000/selfcheck', timeout=20).read().decode())"]);
    if (ex.status === 0) check = JSON.parse(ex.stdout); else spawnSync('sleep', ['1']);
  }
  assert(check, 'the app answers /selfcheck after docker start');
  assert.strictEqual(check.internet, 'blocked', 'the internet is still unreachable from inside');
});

test('the CA certificate is in the app image and no private key is anywhere under /app', () => {
  const k = ensureRun();
  const [name] = k.containers();
  const ls = docker(['exec', name, 'ls', '-la', '/app/aigis-fixtures']);
  assert.strictEqual(ls.status, 0, ls.stderr);
  assert(/rig-ca\.pem/.test(ls.stdout), `the CA file is there:\n${ls.stdout}`);
  assert(!/\.key\b|private/i.test(ls.stdout), `no key-looking file name there:\n${ls.stdout}`);
  const pem = docker(['exec', name, 'cat', '/app/aigis-fixtures/rig-ca.pem']).stdout;
  assert(/BEGIN CERTIFICATE/.test(pem), 'rig-ca.pem is a certificate');
  const g = docker(['exec', name, 'sh', '-c', 'grep -rIl "PRIVATE KEY" /app 2>/dev/null; true']);
  assert.strictEqual(g.stdout.trim(), '', `files under /app containing PRIVATE KEY:\n${g.stdout}`);
});

test('whole app container: every "PRIVATE KEY" file is byte-identical to the same path in the base image', async () => {
  const k = ensureRun();
  const [name] = k.containers();
  const app = await scanDockerTar(['export', name]);
  const created = docker(['create', 'python:3.12-slim']);
  assert.strictEqual(created.status, 0, `docker create python:3.12-slim failed: ${created.stderr}`);
  const baseId = created.stdout.trim();
  let base;
  try { base = await scanDockerTar(['export', baseId]); } finally { docker(['rm', '-f', baseId]); }
  console.log(`    info: app container ${app.scanned} files scanned, ${app.files.length} contain PRIVATE KEY; base image ${base.scanned} files scanned, ${base.files.length} contain PRIVATE KEY`);
  assert(app.scanned > 1000, `the export looks like a whole image (${app.scanned} files)`);
  const bad = app.files.filter((f) => base.hashes[f] !== app.hashes[f]);
  console.log(`    info: ${app.files.length - bad.length} of ${app.files.length} flagged app files are byte-identical (SHA-256) to the base image's file at the same path`);
  assert.deepStrictEqual(bad, [], `files with PRIVATE KEY that are not byte-identical to the base image's file at that path: ${bad.join(', ')}`);
});

test('host side: the run leaves no "PRIVATE KEY" file in the temporary folders it created', () => {
  const k = ensureRun();
  const made = tmpEntries().filter((n) => !k.tmpBefore.includes(n));
  console.log(`    info: aigis-* temp entries still present after the run: ${JSON.stringify(made)}`);
  const hits = [];
  const walk = (p) => {
    let st; try { st = fs.lstatSync(p); } catch (_) { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) { for (const e of fs.readdirSync(p)) walk(path.join(p, e)); return; }
    if (st.isFile() && st.size < 200 * 1024 * 1024 && fs.readFileSync(p).includes('PRIVATE KEY')) hits.push(p);
  };
  for (const n of made) walk(path.join(os.tmpdir(), n));
  assert.deepStrictEqual(hits, [], `files with PRIVATE KEY left in temp folders: ${hits}`);
});

test('clean-up: remove the kept container by its own name', () => {
  const k = ensureRun();
  for (const n of k.containers()) docker(['rm', '-f', n]);
  for (const n of k.networks()) docker(['network', 'rm', n]);
  assert.deepStrictEqual(k.containers(), []);
});

run();
