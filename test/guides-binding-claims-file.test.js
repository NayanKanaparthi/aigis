// Contract "Done means" 1, 2, 6 and 9 for the binding-claims guide: files, frontmatter, layout, checklist, control ids.
const h = require('./guides-helpers');
const { assert, fs, path, ROOT, ID, TITLE, REL, PY_REL, abs, must, guideText, guideMatter, section, steps, sentences, spawnSync } = h;

const HEADINGS = ['Common incomplete implementations', 'Implementation procedure', 'Complete working example', 'What this does not cover', 'Related patterns'];

h.runCases([
  ['done-means 1: the guide exists in both content copies and they are byte-identical', () => {
    const a = must(REL, 'Done means 1'), b = must(PY_REL, 'Done means 1 (Python copy)');
    assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)), 'Done means 1: the two copies differ');
  }],
  ['done-means 1: frontmatter has the fields the contract fixes', () => {
    const d = guideMatter().data;
    assert.strictEqual(d.id, ID, 'Done means 1: id');
    assert.strictEqual(d.title, TITLE, 'Done means 1: title text');
    assert.ok(d.controls && Array.isArray(d.controls.owasp) && d.controls.owasp.includes('LLM09'), 'Done means 1: controls.owasp must contain LLM09');
    for (const fw of ['nist', 'iso42001', 'atlas']) assert.ok(d.controls[fw] === undefined || Array.isArray(d.controls[fw]), `Done means 1: controls.${fw} must be a list`);
    assert.strictEqual(d.min_risk_tier, 'all', 'Done means 1: min_risk_tier');
    assert.ok(Array.isArray(d.system_traits) && d.system_traits.includes('is-external'), 'Done means 1: system_traits contains is-external');
  }],
  ['done-means 1: at most 12,000 characters', () => {
    const n = guideText().length;
    assert.ok(n <= 12000, `Done means 1: guide is ${n} characters, cap is 12000`);
  }],
  ['done-means 1: the frontmatter validator exits 0', () => {
    must(REL, 'Done means 1');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/validate-area-frontmatter.js')], { cwd: ROOT, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `Done means 1: validate-area-frontmatter exit ${r.status}\n${r.stdout}${r.stderr}`);
  }],
  ['done-means 2: every layout section is present, in order', () => {
    const heads = [...guideText().matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    let at = -1;
    for (const want of HEADINGS) { const i = heads.indexOf(want); assert.ok(i > at, `Done means 2: section "${want}" missing or out of order (found: ${heads.join(' | ')})`); at = i; }
  }],
  ['done-means 2: seven numbered steps, each with What to do and Verification checkpoint', () => {
    const text = guideText();
    const list = steps(text);
    assert.strictEqual(list.length, 7, `Done means 2: expected 7 steps, found ${list.length}`);
    list.forEach((s, i) => {
      assert.ok(s.startsWith(`Step ${i + 1}`), `Done means 2: step ${i + 1} is numbered out of order ("${s.slice(0, 20)}")`);
      const w = s.search(/what to do/i), v = s.search(/verification checkpoint/i);
      assert.ok(w >= 0, `Done means 2: step ${i + 1} lacks "What to do"`);
      assert.ok(v > w, `Done means 2: step ${i + 1} lacks "Verification checkpoint" after "What to do"`);
    });
  }],
  ['done-means 2: the purpose paragraph says code limits claims and does not make the model truthful', () => {
    const text = guideText().replace(/^---[\s\S]*?\n---\n/, '');
    const purpose = text.slice(0, text.indexOf('\n## ')).trim();
    assert.ok(purpose.length > 0, 'Done means 2: no purpose paragraph before the first heading');
    assert.ok(/\bcode\b/i.test(purpose) && /\b(claim|state|promise|say)/i.test(purpose), 'Done means 2: purpose must say code limits what the app may claim');
    assert.ok(sentences(purpose).some((s) => /\b(not|n't|never)\b/i.test(s) && /truthful|truth/i.test(s)), 'Done means 2: purpose must say it does not make the model truthful');
    assert.ok(/\bunverified\b/i.test(purpose) || /\bbinding\b/i.test(purpose), 'Done means 2: purpose must mention unverified/binding statements');
  }],
  ['done-means 2: step substance markers (loose, case-insensitive)', () => {
    const s = steps(guideText());
    assert.ok(/refund/i.test(s[0]) && /(price|discount|deliver)/i.test(s[0]) && /(legal|medical|financial)/i.test(s[0]), 'Done means 2 (step 1): list of binding statement types');
    assert.ok(/tool result/i.test(s[1]) && /(policy|approved)/i.test(s[1]) && /source id|source identifier|\bid\b/i.test(s[1]), 'Done means 2 (step 2): tool result or approved policy text, with source id');
    assert.ok(/tool/i.test(s[2]) && /refund/i.test(s[2]) && /(success|succeed|returned)/i.test(s[2]), 'Done means 2 (step 3): commitments only through a tool that returned success');
    assert.ok(/(before|prior to)[^.]*\b(sent|send|reaches?|leaves?)\b/i.test(s[3]) && /fallback/i.test(s[3]) && /human/i.test(s[3]), 'Done means 2 (step 4): check before sending, safe fallback, offer a human');
    assert.ok(/(legal|medical|financial)/i.test(s[4]) && /reviewed/i.test(s[4]), 'Done means 2 (step 5): regulated topics go to reviewed text');
    assert.ok(/source ids?|ids? of the sources|identifiers? of the sources/i.test(s[5]), 'Done means 2 (step 6): log the ids of the sources');
    assert.ok(sentences(s[5]).some((x) => /\b(not|never|don't|without|avoid)\b/i.test(x) && /\braw\b/i.test(x) && /personal/i.test(x)), 'Done means 2 (step 6): must say not to log raw source content or personal data');
    assert.ok(/real model/i.test(s[6]), 'Done means 2 (step 7): working side uses the real model');
    assert.ok(/scripted/i.test(s[6]) && /(invent|refund)/i.test(s[6]), 'Done means 2 (step 7): blocking side uses a scripted model with an invented promise');
    assert.ok(sentences(s[6]).some((x) => /scripted/i.test(x) && /\b(not|n't|only)\b/i.test(x) && /(prove|tests? the check|check function)/i.test(x)), 'Done means 2 (step 7): a scripted passing reply does not prove the feature works');
  }],
  ['done-means 2: "What this does not cover" and "Related patterns" substance', () => {
    const text = guideText();
    const nc = section(text, 'What this does not cover');
    assert.ok(/toxic|defamat/i.test(nc), 'Done means 2: "What this does not cover" must mention toxic or defamatory content');
    assert.ok(/\btone\b/i.test(nc), 'Done means 2: "What this does not cover" must mention tone');
    assert.ok(/\btrue\b|\btruth/i.test(nc), 'Done means 2: "What this does not cover" must mention whether an answer is true in general');
    const rel = section(text, 'Related patterns');
    for (const id of ['fallback-patterns', 'human-oversight', 'pii-handling', 'audit-logging']) assert.ok(text.includes(id), `Done means 2: guide never refers to ${id}`);
    assert.ok(rel.length > 20, 'Done means 2: Related patterns is empty');
  }],
  ['done-means 6: the verify checklist exists in both copies', () => {
    // Existing checklists are named content/verify/checklist-<id>.md; the contract names content/verify/binding-claims.md. Accept either name.
    const names = [`content/verify/${ID}.md`, `content/verify/checklist-${ID}.md`];
    const found = names.filter((n) => fs.existsSync(abs(n)));
    assert.ok(found.length > 0, `Done means 6: none of ${names.join(' or ')} exists`);
    for (const n of found) {
      const py = `cli-python/aigis_cli/${n}`;
      must(py, 'Done means 6 (Python copy)');
      assert.ok(fs.readFileSync(abs(n)).equals(fs.readFileSync(abs(py))), `Done means 6: ${n} differs between copies`);
    }
  }],
  ['done-means 9: every control id in the guide frontmatter already appeared in content/ at main', () => {
    const controls = guideMatter().data.controls || {};
    const ids = Object.values(controls).flat();
    assert.ok(ids.length > 0, 'Done means 9: guide lists no control ids at all (LLM09 expected)');
    for (const id of ids) {
      const r = spawnSync('git', ['grep', '-q', '-w', '-F', id, 'main', '--', 'content/'], { cwd: ROOT, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, `Done means 9: control id ${id} is not present anywhere in content/ at main`);
    }
  }],
]);
