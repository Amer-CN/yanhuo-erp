import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';

const SKIP_DIRS = new Set([
  '.git',
  '.opencode',
  'node_modules',
  'dist',
  'dev-dist',
  'coverage',
  '.perf',
  'docs/screenshots',
  '.superpowers/sdd'
]);
const TEXT_EXTENSIONS = new Set(['.md', '.mdc', '.markdown', '.txt', '.py', '.sql', '.ts', '.tsx', '.js', '.mjs']);
const decoder = new TextDecoder('utf-8', { fatal: true });

function normalize(value) {
  return value.split(path.sep).join('/');
}

function lineNumber(text, offset) {
  return text.slice(0, offset).split('\n').length;
}

function githubSlug(value) {
  return value
    .replace(/`/g, '')
    .replace(/\s*\{#([^}]+)\}\s*$/, (_, explicit) => ` ${explicit}`)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\- _]/gu, '')
    .replace(/[ _]+/g, '-')
    .replace(/-+/g, '-');
}

function headingSlugs(text) {
  const slugs = new Set();
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const raw = match[1].replace(/\s+#+\s*$/, '').trim();
    const explicit = /\{#([^}]+)\}/.exec(raw)?.[1];
    const base = explicit ?? githubSlug(raw);
    let slug = base;
    let suffix = 1;
    while (slugs.has(slug)) slug = `${base}-${suffix++}`;
    slugs.add(slug);
  }
  return slugs;
}

async function walk(root, current = root, files = []) {
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = path.join(current, entry.name);
    const relative = normalize(path.relative(root, absolute));
    if (entry.isDirectory()) {
      if (relative === '.agents/worktrees' || relative.startsWith('.agents/worktrees/')) continue;
      if (SKIP_DIRS.has(relative) || [...SKIP_DIRS].some((prefix) => relative.startsWith(`${prefix}/`))) continue;
      await walk(root, absolute, files);
      continue;
    }
    const extension = path.extname(entry.name).toLowerCase();
    if (TEXT_EXTENSIONS.has(extension) || entry.name === 'AGENTS.md' || entry.name === 'CLAUDE.md') files.push({ absolute, path: relative });
  }
  return files;
}

function fileCategory(relative) {
  const lower = relative.toLowerCase();
  if (relative === 'AGENTS.md' || relative === 'CLAUDE.md' || lower === 'skill.md' || lower.endsWith('/skill.md') || lower.startsWith('.cursor/') || lower.includes('/.cursor/')) return 'agent_rules';
  if (lower.includes('/spec') || lower.includes('/adr/') || lower.includes('架构') || lower.includes('需求')) return 'architecture_or_spec';
  if (lower.includes('/plan') || lower.includes('计划')) return 'plan';
  if (lower.includes('/report') || lower.includes('/review') || lower.includes('/selfcheck') || lower.includes('审计') || lower.includes('基线')) return 'evidence_history';
  if (lower.includes('handoff') || lower.includes('提示词') || lower.includes('交接')) return 'handoff';
  if (lower === 'readme.md' || lower.endsWith('/readme.md')) return 'operational_reference';
  return 'documentation';
}

function indexedBy(relative, entryTexts) {
  if (relative === 'README.md' || relative === 'AGENTS.md') return [];
  const candidates = [relative, relative.replaceAll('/', '\\'), `./${relative}`, path.basename(relative)];
  return entryTexts.filter(({ name, text }) => candidates.some((candidate) => text.includes(candidate))).map(({ name }) => name);
}

function statementClasses(text) {
  const result = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('<!--')) continue;
    const isJudgment = /人工|用户|授权|生产|法律|侵权|真机|外部|human|legal|production|deploy/i.test(trimmed);
    const isMechanicallyEnforceable = /必须|不得|禁止|不能|只允许|唯一|应当|must|must not|never|always|required|forbidden|should/i.test(trimmed);
    const isDuplicate = /`(?:pnpm|npm|yarn|python|node|git|tsc|vite|vitest)\b|TypeScript|interface|schema|字段|命令|端口/.test(trimmed);
    if (isJudgment) result.push({ line: index + 1, category: 'judgmental', text: trimmed });
    if (isMechanicallyEnforceable) result.push({ line: index + 1, category: 'mechanically_enforceable', text: trimmed });
    if (isDuplicate) result.push({ line: index + 1, category: 'duplicate_code_or_type', text: trimmed });
  }
  return result;
}

function addFinding(findings, rule, relative, line, message, severity = 'error') {
  findings.push({ rule, path: relative, line, message, severity });
}

async function scanMarkdownLinks(relative, text, root, fileMap, findings) {
  const headingCache = new Map();
  for (const match of text.matchAll(/!?(?:\[[^\]]*\])\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    let target = match[1].replace(/^<|>$/g, '');
    if (/^(?:[a-z][a-z0-9+.-]*:|#|mailto:)/i.test(target)) {
      if (target.startsWith('#')) {
        const slug = decodeURIComponent(target.slice(1));
        const slugs = headingCache.get(relative) ?? headingSlugs(text);
        headingCache.set(relative, slugs);
        if (!slugs.has(slug)) addFinding(findings, 'markdown-link', relative, lineNumber(text, match.index), `missing anchor #${slug}`, 'error');
      }
      continue;
    }
    const [rawPath, rawFragment] = target.split('#', 2);
    const resolved = normalize(path.posix.normalize(path.posix.join(path.posix.dirname(relative), decodeURIComponent(rawPath))));
    const targetAbsolute = path.resolve(root, resolved);
    const targetFile = fileMap.get(resolved);
    if (!existsSync(targetAbsolute)) {
      addFinding(findings, 'markdown-link', relative, lineNumber(text, match.index), `missing local target ${resolved}`, 'error');
      continue;
    }
    if (rawFragment && /^L\d+(?:-L?\d+)?$/i.test(rawFragment)) {
      let sourceText = targetFile?.text;
      if (sourceText === undefined || sourceText === null) sourceText = await readFile(targetAbsolute, 'utf8').catch(() => '');
      const [, first, last] = /^L(\d+)(?:-L?(\d+))?$/i.exec(rawFragment) ?? [];
      const sourceLineCount = sourceText.split(/\r?\n/).length - (/(?:\r?\n)$/.test(sourceText) ? 1 : 0);
      if (first && (Number(first) < 1 || Number(last ?? first) < Number(first) || Number(last ?? first) > sourceLineCount)) addFinding(findings, 'markdown-link', relative, lineNumber(text, match.index), `source line range #${rawFragment} exceeds target`, 'error');
    } else if (rawFragment && targetFile?.text !== null && targetFile?.text !== undefined) {
      const slugs = headingSlugs(targetFile.text);
      if (!slugs.has(decodeURIComponent(rawFragment))) addFinding(findings, 'markdown-link', relative, lineNumber(text, match.index), `missing anchor #${rawFragment}`, 'error');
    }
  }
}

function hasSyncGuardForPages(relative, text) {
  const helperPath = fileURLToPath(new URL('./agent-text-safety.py', import.meta.url));
  const result = spawnSync('python', [helperPath], { input: text, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(`Python AST E2E safety analysis failed for ${relative}: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout.trim();
}

function fakeSyncException(relative, text) {
  if (relative === 'scripts/e2e-sync-help.py') {
    return text.includes('https://sync.test.invalid') &&
      text.includes('"**/rest/v1/**"') &&
      /route\.fulfill\([\s\S]{0,240}?status\s*=\s*200[\s\S]{0,120}?body\s*=\s*["']\[\]["']/.test(text);
  }
  if (relative === 'scripts/e2e-sync-recovery.py') {
    return /class\s+FakeCloud\b/.test(text) && /localStorage\.removeItem\s*\(\s*["']yh-sync-disabled["']\s*\)/.test(text);
  }
  return false;
}

function scanSafety(relative, text, findings) {
  const executablePython = text.replace(/#.*$/gm, '');
  if (relative.startsWith('scripts/e2e-') && relative.endsWith('.py') && /(?:browser\.)?(?:new_context|new_page)\s*\(/.test(executablePython)) {
    if (relative === 'scripts/e2e-sync.py') {
      const guards = [/SYNC_TEST_ONLY/, /validate_sync_run_config/, /SYNC_DEFAULTS/];
      if (guards.some((guard) => !guard.test(executablePython))) {
        addFinding(findings, 'e2e-sync-guard', relative, 1, 'real-sync exception lacks all explicit test-only safeguards');
      }
    } else if (fakeSyncException(relative, text)) {
      addFinding(findings, 'e2e-sync-unverified', relative, 1, 'explicit fake-sync fixture path is statically isolated only; runtime request routing is unverified', 'warning');
    } else {
      const guardResult = hasSyncGuardForPages(relative, text);
      if (guardResult === 'unverified') {
        addFinding(findings, 'e2e-sync-unverified', relative, 1, 'static Python AST could not track a passed-in page/context; review its guarded caller', 'warning');
      } else if (guardResult !== 'true') {
      addFinding(findings, 'e2e-sync-disabled', relative, 1, 'static Python AST found no executable context-bound yh-sync-disabled=1 initialization');
      }
    }
  }
  const executableSql = text.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (relative.startsWith('supabase/')) {
    const policyClause = /\b(?:using|with\s+check)\s*\(/gi;
    for (const match of executableSql.matchAll(policyClause)) {
      const open = executableSql.indexOf('(', match.index);
      let depth = 0;
      let close = -1;
      for (let index = open; index < executableSql.length; index += 1) {
        if (executableSql[index] === '(') depth += 1;
        else if (executableSql[index] === ')' && --depth === 0) { close = index; break; }
      }
      if (close < 0) continue;
      const expression = executableSql.slice(open + 1, close);
      const normalized = expression.replace(/[()\s]/g, '').toLowerCase();
      if (normalized === 'true' || /\bor\s+true\b/i.test(expression)) {
        addFinding(findings, 'sql-open-policy', relative, lineNumber(executableSql, match.index), `permissive ${match[0].trim().replace(/\s*\($/, '')} policy expression`, 'error');
      }
    }
  }
}

export async function auditText(root) {
  const absoluteRoot = path.resolve(root);
  const candidates = await walk(absoluteRoot);
  const findings = [];
  const contents = [];
  for (const candidate of candidates) {
    const bytes = await readFile(candidate.absolute);
    let text = null;
    try {
      text = decoder.decode(bytes);
    } catch {
      addFinding(findings, 'utf8-valid', candidate.path, 1, 'file is not valid UTF-8');
    }
    contents.push({ ...candidate, bytes: bytes.byteLength, text });
  }
  const fileMap = new Map(contents.filter((entry) => entry.text !== null).map((entry) => [entry.path, entry]));
  const entryTexts = contents.filter((entry) => entry.path === 'README.md' || entry.path === 'AGENTS.md').map((entry) => ({ name: entry.path, text: entry.text ?? '' }));
  const inventoryContents = contents.filter((entry) => /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i.test(entry.path) || /\.(?:md|mdc|markdown)$/i.test(entry.path) || /(?:^|\/)SKILL\.md$/i.test(entry.path));
  let classificationCandidateLines = 0;
  let classificationUnclassifiedLines = 0;
  for (const entry of contents) {
    if (entry.text !== null && /\.(?:md|mdc|markdown)$/i.test(entry.path)) await scanMarkdownLinks(entry.path, entry.text, absoluteRoot, fileMap, findings);
    if (entry.text !== null) scanSafety(entry.path, entry.text, findings);
  }
  const files = inventoryContents.map((entry) => {
    const suggestions = entry.text === null ? [] : statementClasses(entry.text);
    const eligibleLines = entry.text === null ? [] : entry.text.split(/\r?\n/)
      .map((line, index) => ({ line: index + 1, text: line.trim() }))
      .filter(({ text }) => text && !/^#{1,6}\s/.test(text) && !/^```/.test(text) && !text.startsWith('<!--'));
    const classifiedLineNumbers = new Set(suggestions.map((item) => item.line));
    const unclassifiedLineNumbers = eligibleLines.filter(({ line }) => !classifiedLineNumbers.has(line)).map(({ line }) => line);
    classificationCandidateLines += eligibleLines.length;
    classificationUnclassifiedLines += unclassifiedLineNumbers.length;
    const statementCounts = Object.fromEntries(['duplicate_code_or_type', 'mechanically_enforceable', 'judgmental']
      .map((category) => [category, suggestions.filter((suggestion) => suggestion.category === category).length]));
    return {
      path: entry.path,
      bytes: entry.bytes,
      category: fileCategory(entry.path),
      indexedBy: indexedBy(entry.path, entryTexts),
      validUtf8: entry.text !== null,
      statementCounts,
      statementClassMethod: 'heuristic-unreviewed',
      statementClassCoverage: {
        totalLines: eligibleLines.length,
        classifiedLines: classifiedLineNumbers.size,
        unclassifiedLines: unclassifiedLineNumbers.length,
        unclassifiedLineNumbers
      },
      statementClasses: suggestions
    };
  }).sort((a, b) => a.path.localeCompare(b.path));
  if (files.length === 0) addFinding(findings, 'scan-nonempty', '.', 1, 'scan set is empty');
  const markdownFiles = files.filter((entry) => entry.path.toLowerCase().endsWith('.md'));
  return {
    generatedAt: new Date().toISOString(),
    root: absoluteRoot,
    safetyAnalysis: {
      e2e: 'Static Python AST heuristic for literal context initialization only; not proof of runtime semantics or sync behavior.',
      sql: 'Conservative lexical policy scan for obvious TRUE / OR TRUE expressions; not a SQL parser or complete RLS proof.'
    },
    files,
    findings,
    errors: findings.filter((finding) => finding.severity === 'error'),
    summary: {
      inventoriedFiles: files.length,
      inventoriedMarkdownFiles: markdownFiles.length,
      inventoriedBytes: files.reduce((sum, entry) => sum + entry.bytes, 0),
      indexedMarkdownFiles: markdownFiles.filter((entry) => entry.indexedBy.length > 0).length,
      checkedSourceTextFiles: contents.length,
      findingCount: findings.length,
      errorCount: findings.filter((finding) => finding.severity === 'error').length,
      statementClassification: {
        method: 'heuristic-unreviewed',
        candidateLines: classificationCandidateLines,
        classifiedLines: classificationCandidateLines - classificationUnclassifiedLines,
        unclassifiedLines: classificationUnclassifiedLines
      }
    }
  };
}

function findingKey(finding) {
  return [finding.rule, finding.path, finding.line, finding.message].join('|');
}

function cliArgs(argv) {
  const args = { root: process.cwd(), out: null, baseline: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root') args.root = argv[++index];
    else if (argv[index] === '--out') args.out = argv[++index];
    else if (argv[index] === '--baseline') args.baseline = argv[++index];
  }
  return args;
}

function validateBaseline(baseline) {
  if (!baseline || typeof baseline !== 'object' || !/^[a-f0-9]{40}$/i.test(baseline.generatedFrom ?? '') || !Array.isArray(baseline.findings)) {
    throw new Error('baseline schema invalid: expected generatedFrom commit and findings array');
  }
  for (const finding of baseline.findings) {
    if (!finding || finding.rule !== 'markdown-link' || typeof finding.path !== 'string' || !Number.isInteger(finding.line) || typeof finding.message !== 'string' || finding.severity !== 'error') {
      throw new Error('baseline schema invalid: only reviewed legacy markdown-link errors may be exempted');
    }
  }
  const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
  const commit = spawnSync('git', ['cat-file', '-e', `${baseline.generatedFrom}^{commit}`], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    windowsHide: true
  });
  if (commit.status !== 0) throw new Error(`baseline generatedFrom commit is unavailable: ${baseline.generatedFrom}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = cliArgs(process.argv.slice(2));
  const result = await auditText(args.root);
  if (args.baseline) {
    const baselinePath = path.resolve(args.baseline);
    const baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
    validateBaseline(baseline);
    const known = new Set(baseline.findings.map(findingKey));
    result.newErrors = result.errors.filter((finding) => !known.has(findingKey(finding)));
    result.summary.newErrorCount = result.newErrors.length;
  } else {
    result.newErrors = result.errors;
    result.summary.newErrorCount = result.errors.length;
  }
  const serialized = JSON.stringify(result, null, 2) + '\n';
  if (args.out) {
    const output = path.resolve(args.out);
    await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, serialized, 'utf8');
  } else {
    process.stdout.write(serialized);
  }
  if (result.newErrors.length > 0) process.exitCode = 1;
}
