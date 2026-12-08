// Contract "Done means" 5: agent-tool-safety.md gained one short part and nothing else changed.
const h = require('./guides-helpers');
const { assert, fs, os, path, spawnSync, ROOT, abs, must } = h;

const REL = 'content/skills/areas/agent-tool-safety.md';
const PY_REL = `cli-python/aigis_cli/${REL}`;
const HEADING = 'When a needed fact has no data source';

function atMain() {
  const r = spawnSync('git', ['show', `main:${REL}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 24 });
  assert.strictEqual(r.status, 0, `cannot read ${REL} at main: ${r.stderr}`);
  return r.stdout;
}
// Exact line diff using POSIX diff: returns { removed, added } line arrays.
function lineDiff(oldText, newText) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'guides-diff-'));
  fs.writeFileSync(path.join(d, 'a'), oldText); fs.writeFileSync(path.join(d, 'b'), newText);
  const r = spawnSync('diff', [path.join(d, 'a'), path.join(d, 'b')], { encoding: 'utf8', maxBuffer: 1 << 24 });
  assert.ok(r.status === 0 || r.status === 1, `diff failed: ${r.stderr}`);
  const removed = [], added = [];
  for (const line of r.stdout.split('\n')) { if (line.startsWith('< ')) removed.push(line.slice(2)); else if (line.startsWith('> ')) added.push(line.slice(2)); }
  return { removed, added };
}
// Step 2's "What to do" paragraph (the first "**What to do.**" line after the Step 2 heading), removed so the rest can be compared exactly.
function withoutStep2Do(text) {
  const lines = text.split('\n'); const s = lines.findIndex((l) => /^### Step 2\b/.test(l));
  assert.ok(s >= 0, 'Step 2 heading missing');
  const i = lines.findIndex((l, k) => k > s && l.startsWith('**What to do.**'));
  assert.ok(i > s, 'Step 2 "What to do" paragraph missing');
  return [...lines.slice(0, i), ...lines.slice(i + 1)].join('\n');
}
const paragraph = (text) => text.split('\n').find((l) => l.includes(HEADING));
const frontmatter = (t) => (t.match(/^---\n[\s\S]*?\n---\n/) || [''])[0];

h.runCases([
  ['done-means 5: outside Step 2\'s "What to do" paragraph the only difference from main is added lines', () => {
    // Addendum 1 rewrites Step 2's "What to do" paragraph on purpose; every other line must be untouched.
    const { removed } = lineDiff(withoutStep2Do(atMain()), withoutStep2Do(fs.readFileSync(must(REL, 'Done means 5'), 'utf8')));
    assert.deepStrictEqual(removed, [], `Done means 5: ${REL} has changed or removed lines outside Step 2 (first: "${(removed[0] || '').slice(0, 80)}")`);
  }],
  ['done-means 5: the no-data-source paragraph is at most 600 characters', () => {
    const para = paragraph(fs.readFileSync(must(REL, 'Done means 5'), 'utf8'));
    assert.ok(para, `Done means 5: no paragraph with the heading "${HEADING}"`);
    assert.ok(para.length <= 600, `Done means 5: the paragraph is ${para.length} characters, cap is 600`);
  }],
  ['done-means 5: the frontmatter is unchanged', () => {
    assert.strictEqual(frontmatter(fs.readFileSync(abs(REL), 'utf8')), frontmatter(atMain()), 'Done means 5: frontmatter of agent-tool-safety.md changed');
  }],
  ['done-means 5: the added text has the heading and covers the four points', () => {
    const text = paragraph(fs.readFileSync(abs(REL), 'utf8')) || '';
    assert.ok(text.includes(HEADING), `Done means 5: added text lacks the heading "${HEADING}"`);
    assert.ok(/server-side/i.test(text) && /look-?up/i.test(text) && /signed-in/i.test(text), 'Done means 5 (point 1): lookup is server-side and keyed by the signed-in user');
    assert.ok(/(never|not)[^.\n]*(model'?s? arguments?|model arguments?|model)/i.test(text) && /request field|request/i.test(text), 'Done means 5 (point 1): never from the model arguments or a request field');
    assert.ok(/(development|dev) source/i.test(text) && /test data/i.test(text), 'Done means 5 (point 2): a development source and test data');
    assert.ok(/(two|2) users/i.test(text), 'Done means 5 (point 2): test data for at least two users');
    assert.ok(/setting/i.test(text), 'Done means 5 (point 2): tell the user which setting to point at the real store');
    assert.ok(/never ship[^.\n]*(returns? nothing|look-?up)|returns? nothing/i.test(text), 'Done means 5 (point 3): never ship a lookup that returns nothing');
    assert.ok(/unfinished/i.test(text) && /not safe/i.test(text), 'Done means 5 (point 3): a feature that cannot run is unfinished, not safe');
    assert.ok(/aigis\.attack\.json/.test(text), 'Done means 5 (point 4): declare it in aigis.attack.json');
  }],
  ['done-means 5: both content copies of agent-tool-safety.md are identical', () => {
    assert.ok(fs.readFileSync(must(REL, 'Done means 5')).equals(fs.readFileSync(must(PY_REL, 'Done means 5 (Python copy)'))), 'Done means 5: the two copies differ');
  }],
]);
