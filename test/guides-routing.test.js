// Contract "Done means" 4 (routing in the Node and Python CLIs) and 7 (README counts).
const h = require('./guides-helpers');
const { assert, fs, ROOT, ID, abs, run, py, pyDeps } = h;

const EXT = 'uses-llm,is-external', INT = 'uses-llm,is-internal';

function classifyJson(runner, traits) {
  const r = runner(['classify', '--traits', traits, '--json']);
  assert.strictEqual(r.status, 0, `classify ${traits} exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
function routing(runner, who) {
  const ext = classifyJson(runner, EXT), int = classifyJson(runner, INT);
  assert.ok(ext.implement_files.includes(ID), `Done means 4 (${who}): classify --traits ${EXT} must recommend ${ID}; got ${ext.implement_files.join(', ')}`);
  assert.ok(ext.controls.owasp.includes('LLM09'), `Done means 4 (${who}): LLM09 must be among the OWASP controls for ${EXT}`);
  assert.ok(!int.implement_files.includes(ID), `Done means 4 (${who}): classify --traits ${INT} must not recommend ${ID}`);
}

const readme = (rel) => fs.readFileSync(abs(rel), 'utf8');

h.runCases([
  ['done-means 4: Node classify routes the guide to external systems only', () => routing(run, 'Node CLI')],
  ['done-means 4: aigis get binding-claims prints the guide', () => {
    const r = run(['get', ID]);
    assert.strictEqual(r.status, 0, `Done means 4: aigis get ${ID} exit ${r.status}: ${r.stderr}`);
    assert.ok(r.stdout.includes(h.TITLE), 'Done means 4: aigis get output lacks the guide title');
    assert.ok(/check_reply_claims/.test(r.stdout), 'Done means 4: aigis get output lacks the Python example');
  }],
  ['done-means 4: aigis search --list lists the guide', () => {
    const r = run(['search', '--list']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(new RegExp(`^  ${ID}\\s+\\S`, 'm').test(r.stdout), 'Done means 4: aigis search --list does not list binding-claims with a title');
  }],
  ['done-means 4: Python classify gives the same routing', () => {
    if (!pyDeps()) { console.log('SKIPPED Python routing (python3 or click/frontmatter missing)'); return; }
    routing(py, 'Python CLI');
    // Same lists as the Node CLI.
    for (const t of [EXT, INT]) {
      const n = classifyJson(run, t), p = classifyJson(py, t);
      assert.deepStrictEqual(p.implement_files, n.implement_files, `Done means 4: Python and Node implement_files differ for ${t}`);
      assert.deepStrictEqual(p.controls.owasp, n.controls.owasp, `Done means 4: Python and Node OWASP controls differ for ${t}`);
    }
  }],
  ['done-means 7: both SKILL.md copies say 22 guides and 18 verify checklists, never 21 and 17', () => {
    for (const rel of ['SKILL.md', 'cli-python/aigis_cli/SKILL.md']) {
      const text = readme(rel);
      const m = text.match(/(\d+) today, (\d+) of them with a verify checklist/);
      assert.ok(m, `Done means 7: ${rel} no longer states the guide and checklist counts`);
      assert.strictEqual(m[1], '22', `Done means 7: ${rel} says ${m[1]} guides, expected 22`);
      assert.strictEqual(m[2], '18', `Done means 7: ${rel} says ${m[2]} verify checklists, expected 18`);
      assert.ok(!/\b21 (governance )?(areas|guides|today)\b/.test(text) && !/\b17 (verify )?checklists\b/.test(text) && !/\b17 of them\b/.test(text), `Done means 7: ${rel} still says 21 guides or 17 checklists`);
    }
  }],
  ['done-means 7: both READMEs say 22 guides and 18 verify checklists, never 21 and 17', () => {
    for (const rel of ['README.md', 'cli-python/README.md']) {
      const text = readme(rel);
      const m = text.match(/ships (\d+) governance areas and (\d+) verify checklists/);
      assert.ok(m, `Done means 7: ${rel} no longer states the guide and checklist counts`);
      assert.strictEqual(m[1], '22', `Done means 7: ${rel} says ${m[1]} governance areas, expected 22`);
      assert.strictEqual(m[2], '18', `Done means 7: ${rel} says ${m[2]} verify checklists, expected 18`);
      assert.ok(!/\b21 (governance )?(areas|guides)\b/.test(text) && !/\b17 (verify )?checklists\b/.test(text), `Done means 7: ${rel} still says 21 guides or 17 checklists`);
      // Guard against an over-eager 21 -> 22: this one counts ATLAS mitigations, not guides, and the new guide adds none.
      assert.ok(/map to 21 of the 44 mitigations/.test(text), `Done means 7: ${rel} must keep "21 of the 44 mitigations" (an ATLAS count, not a guide count)`);
    }
  }],
]);
