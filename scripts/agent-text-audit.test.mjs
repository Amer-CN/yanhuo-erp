import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditText } from './agent-text-audit.mjs';

const roots = [];

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-text-audit-'));
  roots.push(root);
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(root, 'scripts'), { recursive: true });
  await mkdir(path.join(root, 'supabase'), { recursive: true });
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('auditText', () => {
  it('reports UTF-8 byte counts and captures orphan Markdown files', async () => {
    const root = await fixture();
    const content = '# 中文标题\n';
    await writeFile(path.join(root, 'docs', '未索引.md'), content, 'utf8');

    const result = await auditText(root);
    const file = result.files.find((entry) => entry.path === 'docs/未索引.md');

    assert.equal(file.bytes, Buffer.byteLength(content, 'utf8'));
    assert.deepEqual(file.indexedBy, []);
    assert.ok(result.summary.inventoriedMarkdownFiles > 0);
    assert.ok(result.summary.checkedSourceTextFiles >= result.summary.inventoriedFiles);
  });

  it('fails on invalid UTF-8 and broken local links with line references', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'README.md'), '[失效](docs/nope.md#missing)\n', 'utf8');
    await writeFile(path.join(root, 'docs', 'bad.md'), Buffer.from([0x23, 0xff]));

    const result = await auditText(root);

    assert.ok(result.findings.some((finding) => finding.rule === 'utf8-valid' && finding.path === 'docs/bad.md' && finding.line === 1));
    assert.ok(result.findings.some((finding) => finding.rule === 'markdown-link' && finding.path === 'README.md' && finding.line === 1));
    const cli = fileURLToPath(new URL('./agent-text-audit.mjs', import.meta.url));
    assert.equal(spawnSync(process.execPath, [cli, '--root', root], { encoding: 'utf8' }).status, 1);

    const clean = await fixture();
    await writeFile(path.join(clean, 'README.md'), '# Valid local document\n', 'utf8');
    assert.equal(spawnSync(process.execPath, [cli, '--root', clean], { encoding: 'utf8' }).status, 0);
  });

  it('detects disabled-sync omissions, unsafe executable SQL and an empty scan set', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'README.md'), '# test\n', 'utf8');
    await writeFile(path.join(root, 'scripts', 'e2e-demo.py'), 'context = browser.new_context()\n', 'utf8');
    await writeFile(path.join(root, 'supabase', 'schema.sql'), 'create policy unsafe on records using (true);\n', 'utf8');

    const result = await auditText(root);

    assert.ok(result.findings.some((finding) => finding.rule === 'e2e-sync-disabled' && finding.path === 'scripts/e2e-demo.py'));
    assert.ok(result.findings.some((finding) => finding.rule === 'sql-open-policy' && finding.path === 'supabase/schema.sql'));

    const empty = await fixture();
    await rm(path.join(empty, 'docs'), { recursive: true, force: true });
    await rm(path.join(empty, 'scripts'), { recursive: true, force: true });
    await rm(path.join(empty, 'supabase'), { recursive: true, force: true });
    assert.ok((await auditText(empty)).findings.some((finding) => finding.rule === 'scan-nonempty'));
  });

  it('allows the guarded real-sync E2E exception but requires explicit test-only safeguards', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'README.md'), '# test\n', 'utf8');
    await writeFile(path.join(root, 'scripts', 'e2e-sync.py'),
      'SYNC_TEST_ONLY = "1"\nvalidate_sync_run_config()\nSYNC_DEFAULTS = "syncDefaults.ts"\n', 'utf8');

    const result = await auditText(root);

    assert.deepEqual(result.findings.filter((finding) => finding.rule.startsWith('e2e-sync')), []);

    await writeFile(path.join(root, 'scripts', 'e2e-sync.py'), '# SYNC_TEST_ONLY validate_sync_run_config SYNC_DEFAULTS\nbrowser.new_context()\n', 'utf8');
    const commented = await auditText(root);
    assert.ok(commented.findings.some((finding) => finding.rule === 'e2e-sync-guard'));
  });

  it('suggests statement classes instead of assigning one label to every document', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'docs', 'rules.md'), [
      '# Rules',
      '`pnpm build`',
      'New fields must match the TypeScript interface.',
      'Never deploy until a human verifies the production ledger.'
    ].join('\n'), 'utf8');

    const result = await auditText(root);
    const suggestions = result.files.find((entry) => entry.path === 'docs/rules.md').statementClasses;

    assert.ok(suggestions.some((suggestion) => suggestion.category === 'duplicate_code_or_type'));
    assert.ok(suggestions.some((suggestion) => suggestion.category === 'mechanically_enforceable'));
    assert.ok(suggestions.some((suggestion) => suggestion.category === 'judgmental'));
  });

  it('resolves local links to non-text files and directories by filesystem existence', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'README.md'), '[config](settings.yml) [image](pic.png) [folder](docs/)', 'utf8');
    await writeFile(path.join(root, 'settings.yml'), 'ok: true\n', 'utf8');
    await writeFile(path.join(root, 'pic.png'), Buffer.from([0x89, 0x50]));
    const result = await auditText(root);
    assert.deepEqual(result.findings.filter((f) => f.rule === 'markdown-link'), []);
  });

  it('checks source line fragments as line ranges and duplicate heading slugs increment from one', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'README.md'), '[line](docs/source.md#L2-L3) [heading](docs/source.md#repeat-1) [past](docs/source.md#L2-L99) [zero](docs/source.md#L0)', 'utf8');
    await writeFile(path.join(root, 'docs', 'source.md'), '# Repeat\nsecond\nthird\n# Repeat\n', 'utf8');
    const result = await auditText(root);
    assert.deepEqual(result.findings.filter((f) => f.rule === 'markdown-link').map((f) => f.message), [
      'source line range #L2-L99 exceeds target',
      'source line range #L0 exceeds target'
    ]);
  });

  it('scans nested agent skills but excludes generated worktrees and classifies cursor mdc rules', async () => {
    const root = await fixture();
    await mkdir(path.join(root, '.agents', 'skills', 'demo'), { recursive: true });
    await mkdir(path.join(root, '.agents', 'worktrees', 'generated'), { recursive: true });
    await mkdir(path.join(root, '.cursor', 'rules'), { recursive: true });
    await writeFile(path.join(root, '.agents', 'skills', 'demo', 'SKILL.md'), '# Skill\n[local](missing.md)', 'utf8');
    await writeFile(path.join(root, '.agents', 'worktrees', 'generated', 'AGENTS.md'), '# ignored', 'utf8');
    await writeFile(path.join(root, '.cursor', 'rules', 'guard.mdc'), '# Rule\n[local](missing.md)', 'utf8');
    const result = await auditText(root);
    assert.ok(result.files.some((f) => f.path === '.agents/skills/demo/SKILL.md'));
    assert.ok(result.files.some((f) => f.path === '.cursor/rules/guard.mdc' && f.category === 'agent_rules'));
    assert.ok(!result.files.some((f) => f.path.includes('.agents/worktrees')));
    assert.ok(result.findings.some((f) => f.path === '.agents/skills/demo/SKILL.md' && f.rule === 'markdown-link'));
    assert.ok(result.findings.some((f) => f.path === '.cursor/rules/guard.mdc' && f.rule === 'markdown-link'));
  });

  it('detects limited SQL permissive policy forms while ignoring SQL comments', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'supabase', 'schema.sql'), [
      '-- using (true)',
      '/* with check (true) */',
      'create policy a on t using ((TRUE));',
      'create policy b on t with check ( true );',
      'create policy c on t using (x = 1 OR TRUE);'
    ].join('\n'), 'utf8');
    const result = await auditText(root);
    assert.equal(result.findings.filter((f) => f.rule === 'sql-open-policy').length, 3);
  });

  it('requires executable Playwright initialization setting sync-disabled to one', async () => {
    const root = await fixture();
    const samples = {
      'comment.py': 'browser.new_context()\n# localStorage.setItem("yh-sync-disabled", "1")',
      'remove.py': 'context.add_init_script("localStorage.removeItem(\'yh-sync-disabled\')")\nbrowser.new_context()',
      'zero.py': 'context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'0\')")\nbrowser.new_page()',
      'new-page.py': 'browser.new_page()',
      'safe.py': 'ctx = browser.new_context()\nctx.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\npage = ctx.new_page()',
      'wrong-context.py': 'guard = browser.new_context()\nguard.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\npage = browser.new_page()',
      'bare-page.py': 'new_page()',
      'cross-function.py': 'def unsafe(browser):\n    context = browser.new_context()\n    page = context.new_page()\n    page.goto(URL)\ndef guarded(browser):\n    context = browser.new_context()\n    context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\n    page = context.new_page()',
      'late-guard.py': 'context = browser.new_context()\npage = context.new_page()\npage.goto(URL)\ncontext.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")',
      'dead-guard.py': 'context = browser.new_context()\nif False:\n    context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\npage = context.new_page()\npage.goto(URL)',
      'try-safe.py': 'context = None\ntry:\n    context = browser.new_context()\n    context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\n    page = context.new_page()\n    page.goto(URL)\nfinally:\n    if context:\n        context.close()',
      'factory-safe.py': 'def fresh(browser):\n    context = browser.new_context()\n    page = context.new_page()\n    context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\n    page.goto(URL)\n    return context, page\ncontext, page = fresh(browser)\npage.goto(URL)',
      'factory-late-guard.py': 'def fresh(browser):\n    context = browser.new_context()\n    page = context.new_page()\n    page.goto(URL)\n    context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\n    return context, page\ncontext, page = fresh(browser)',
      'async-safe.py': 'async def run(browser):\n    context = await browser.new_context()\n    await context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\n    page = await context.new_page()\n    await page.goto(URL)',
      'helper-safe.py': 'def new_context(browser):\n    context = browser.new_context()\n    context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")\n    return context\ncontext = new_context(browser)\npage = context.new_page()\npage.goto(URL)'
    };
    for (const [name, text] of Object.entries(samples)) await writeFile(path.join(root, 'scripts', `e2e-${name}`), text, 'utf8');
    const result = await auditText(root);
    const unsafe = result.findings.filter((f) => f.rule === 'e2e-sync-disabled').map((f) => path.basename(f.path));
    assert.deepEqual(unsafe.sort(), ['e2e-bare-page.py', 'e2e-comment.py', 'e2e-cross-function.py', 'e2e-dead-guard.py', 'e2e-factory-late-guard.py', 'e2e-late-guard.py', 'e2e-new-page.py', 'e2e-remove.py', 'e2e-wrong-context.py', 'e2e-zero.py'].sort());
    assert.match(result.safetyAnalysis.e2e, /static/i);
    assert.match(result.safetyAnalysis.e2e, /runtime/i);
  });

  it('recognizes stocktake helper pages as children of the guarded page context', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'README.md'), '# test\n', 'utf8');
    const scriptPath = fileURLToPath(new URL('./e2e-stocktake.py', import.meta.url));
    const source = await readFile(scriptPath, 'utf8');
    await writeFile(path.join(root, 'scripts', 'e2e-stocktake.py'), source, 'utf8');

    const result = await auditText(root);

    assert.deepEqual(result.findings.filter((finding) => finding.rule === 'e2e-sync-disabled')
      .map((finding) => finding.path), []);
    assert.ok(result.findings.some((finding) => finding.rule === 'e2e-sync-unverified' &&
      finding.path === 'scripts/e2e-stocktake.py' && finding.severity === 'warning'));
  });

  it('reports explicit fake-sync E2E exceptions as warnings rather than baselineable safety errors', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'scripts', 'e2e-sync-help.py'), [
      'context = browser.new_context()',
      'context.add_init_script("localStorage.setItem(\'yh-sync-url\', \'https://sync.test.invalid\')")',
      'context.route("**/rest/v1/**", lambda route: route.fulfill(status=200, content_type="application/json", body="[]"))',
      'page = context.new_page()',
      'page.goto(BASE)'
    ].join('\n'), 'utf8');
    await writeFile(path.join(root, 'scripts', 'e2e-sync-recovery.py'), [
      'class FakeCloud: pass',
      'context = browser.new_context()',
      'context.route("**/*", FakeCloud.route)',
      'context.add_init_script("localStorage.setItem(\'yh-sync-disabled\', \'1\')")',
      'page = context.new_page()',
      'page.goto(BASE)',
      'page.evaluate("localStorage.removeItem(\'yh-sync-disabled\')")'
    ].join('\n'), 'utf8');
    await writeFile(path.join(root, 'scripts', 'e2e-sync-unmatched.py'), [
      'context = browser.new_context()',
      'context.add_init_script("localStorage.setItem(\'yh-sync-url\', \'https://sync.test.invalid\')")',
      'page = context.new_page()',
      'page.goto(BASE)'
    ].join('\n'), 'utf8');
    const result = await auditText(root);
    assert.deepEqual(result.findings.filter((f) => f.rule === 'e2e-sync-unverified')
      .map((f) => [f.path, f.severity]).sort(), [
      ['scripts/e2e-sync-help.py', 'warning'],
      ['scripts/e2e-sync-recovery.py', 'warning']
    ]);
    assert.deepEqual(result.findings.filter((f) => f.rule === 'e2e-sync-disabled').map((f) => f.path), [
      'scripts/e2e-sync-unmatched.py'
    ]);
  });

  it('marks statement classes heuristic and reports classified coverage denominator', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'docs', 'rules.md'), '# Rules\nPlain sentence.\nNever deploy until a human verifies.\n', 'utf8');
    const result = await auditText(root);
    const file = result.files.find((f) => f.path === 'docs/rules.md');
    assert.equal(file.statementClassMethod, 'heuristic-unreviewed');
    assert.ok(file.statementClassCoverage.totalLines >= 2);
    assert.ok(file.statementClassCoverage.unclassifiedLines >= 1);
    assert.ok(file.statementClassCoverage.unclassifiedLineNumbers.includes(2));
    assert.ok(file.statementClasses.some((item) => item.line === 3 && item.category === 'mechanically_enforceable'));
    assert.ok(file.statementClasses.some((item) => item.line === 3 && item.category === 'judgmental'));
    assert.ok(result.summary.statementClassification.candidateLines >= 2);
    assert.ok(result.summary.statementClassification.unclassifiedLines >= 1);
  });

  it('rejects malformed baseline data rather than treating it as empty', async () => {
    const root = await fixture();
    const baseline = path.join(root, 'baseline.json');
    await writeFile(baseline, '{"findings":[{}]}', 'utf8');
    const cli = fileURLToPath(new URL('./agent-text-audit.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, '--root', root, '--baseline', baseline], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /baseline/i);
  });

  it('rejects baseline attempts to suppress a safety finding', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'scripts', 'e2e-unsafe.py'), 'browser.new_page()\n', 'utf8');
    const baseline = path.join(root, 'baseline.json');
    await writeFile(baseline, JSON.stringify({
      generatedFrom: 'f3fe2f8576e5d1ec4cdd804deffe057b8759127b',
      findings: [{ rule: 'e2e-sync-disabled', path: 'scripts/e2e-unsafe.py', line: 1, message: 'browser E2E context lacks yh-sync-disabled=1 initialization', severity: 'error' }]
    }), 'utf8');
    const cli = fileURLToPath(new URL('./agent-text-audit.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, '--root', root, '--baseline', baseline], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /baseline/i);
  });

  it('rejects a well-formed baseline hash that is not an available commit', async () => {
    const root = await fixture();
    const baseline = path.join(root, 'baseline.json');
    await writeFile(baseline, JSON.stringify({
      generatedFrom: '0000000000000000000000000000000000000000',
      findings: []
    }), 'utf8');
    const cli = fileURLToPath(new URL('./agent-text-audit.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, '--root', root, '--baseline', baseline], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /baseline/i);
  });

  it('does not let a reviewed-link baseline mask new UTF-8 or safety findings', async () => {
    const root = await fixture();
    await writeFile(path.join(root, 'scripts', 'e2e-unsafe.py'), 'browser.new_page()\n', 'utf8');
    await writeFile(path.join(root, 'docs', 'invalid.md'), Buffer.from([0x23, 0xff]));
    const baseline = path.join(root, 'baseline.json');
    await writeFile(baseline, JSON.stringify({
      generatedFrom: 'f3fe2f8576e5d1ec4cdd804deffe057b8759127b',
      findings: [{ rule: 'markdown-link', path: 'legacy.md', line: 1, message: 'missing local target old.md', severity: 'error' }]
    }), 'utf8');
    const cli = fileURLToPath(new URL('./agent-text-audit.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, '--root', root, '--baseline', baseline], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /baseline/i);
    const report = JSON.parse(result.stdout);
    assert.equal(report.summary.newErrorCount, 2);
    assert.ok(report.newErrors.some((finding) => finding.rule === 'utf8-valid'));
    assert.ok(report.newErrors.some((finding) => finding.rule === 'e2e-sync-disabled'));
  });

  it('allows an empty legacy baseline but never masks an empty scan failure', async () => {
    const root = await fixture();
    await rm(path.join(root, 'docs'), { recursive: true, force: true });
    await rm(path.join(root, 'scripts'), { recursive: true, force: true });
    await rm(path.join(root, 'supabase'), { recursive: true, force: true });
    const baseline = path.join(root, 'baseline.json');
    await writeFile(baseline, JSON.stringify({ generatedFrom: 'f3fe2f8576e5d1ec4cdd804deffe057b8759127b', findings: [] }), 'utf8');
    const cli = fileURLToPath(new URL('./agent-text-audit.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, '--root', root, '--baseline', baseline], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /baseline/i);
    const report = JSON.parse(result.stdout);
    assert.equal(report.summary.newErrorCount, 1);
    assert.equal(report.newErrors[0].rule, 'scan-nonempty');
  });
});
