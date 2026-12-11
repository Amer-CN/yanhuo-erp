import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const executionExtension = /\.(?:[cm]?[jt]sx?|jsonc?)$/i;
const exactConfigs = new Set(['pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc']);

export function listMeasurementSourcePaths(paths) {
  return [...new Set(paths.map((path) => path.replaceAll('\\', '/')).filter((path) =>
    !path.startsWith('.perf/') && !path.includes('/node_modules/') &&
    (executionExtension.test(path) || exactConfigs.has(path)) &&
    // JSON is input unless it is an executable tool/package/compiler configuration.
    (!/\.json$/i.test(path) || /(?:^|\/)(?:package|tsconfig(?:\.[^/]+)?|jsconfig(?:\.[^/]+)?)\.json$/.test(path))
  ))].sort();
}

export function hashMeasurementSources(paths, readSource) {
  const hashes = {};
  for (const path of [...paths].sort()) {
    const source = readSource(path);
    hashes[path] = createHash('sha256').update(source).digest('hex');
  }
  return { hashes, treeHash: createHash('sha256').update(JSON.stringify(hashes)).digest('hex') };
}

export function captureSources(root) {
  const output = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: root, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore']
  });
  const paths = listMeasurementSourcePaths(output.split('\0').filter(Boolean));
  return hashMeasurementSources(paths, (path) => readFileSync(join(root, path)));
}

/** Capture before the caller starts Vitest or loads any configuration/business module. */
export function publishStagedReport(root, label, runId, reportToken, expectedTreeHash) {
  if (!/^[a-z][a-z0-9-]{0,39}$/i.test(label) || !/^[0-9a-f-]{36}$/i.test(runId) ||
      !/^[0-9a-f-]{36}$/i.test(reportToken)) {
    throw new Error('无效的待发布报告标识。');
  }
  const stagedPath = join(root, '.perf', '.staging', `input-${label}-${runId}.json`);
  const finalPath = join(root, '.perf', `input-${label}.json`);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(stagedPath));
    const report = JSON.parse(text);
    if (report?.input?.kind !== 'caller-declared-real' && report?.input?.kind !== 'synthetic-tool-validation') throw new Error();
    if (report?.environment?.sourceTreeHash !== expectedTreeHash ||
        report?.reportRunId !== runId || report?.reportToken !== reportToken) throw new Error();
    if (report?.networkAttempts !== 0 || report?.warningCount !== 0 || !report?.results) throw new Error();
    linkSync(stagedPath, finalPath); // Atomic same-volume publication; fails rather than overwriting.
    try { unlinkSync(stagedPath); } catch { /* The final hard link is already committed. */ }
    return { path: `.perf\\input-${label}.json`, report };
  } catch {
    throw new Error('待确认报告无效、来源未核准或最终文件已存在；不覆盖旧报告。');
  }
}

export function discardStagedReport(root, label, runId) {
  if (!/^[a-z][a-z0-9-]{0,39}$/i.test(label ?? '') || !/^[0-9a-f-]{36}$/i.test(runId ?? '')) return;
  const stagedPath = join(root, '.perf', '.staging', `input-${label}-${runId}.json`);
  try { unlinkSync(stagedPath); } catch { /* Missing stage is already discarded. */ }
}

export function withSourceSnapshot(root, runChild) {
  const snapshot = captureSources(root);
  const runId = randomUUID();
  const reportToken = randomUUID();
  const bootstrap = { ...snapshot, runId, reportToken };
  const bytes = JSON.stringify(bootstrap);
  const directory = join(root, '.perf');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `bootstrap-${runId}.json`);
  writeFileSync(path, bytes, { encoding: 'utf8', flag: 'wx' });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let outcome;
  try {
    outcome = runChild({ path, sha256, snapshot, runId, reportToken });
    const status = typeof outcome === 'number' ? outcome : outcome.status;
    let final;
    try { final = captureSources(root); }
    catch (error) {
      if (typeof outcome !== 'number') outcome.discard?.();
      throw error;
    }
    if (snapshot.treeHash !== final.treeHash) {
      if (typeof outcome !== 'number') outcome.discard?.();
      throw new Error('测量期间执行源码或配置发生变化；拒绝将运行结果作为可对照报告。');
    }
    if (typeof outcome !== 'number') {
      if (status === 0) outcome.publish();
      else outcome.discard?.();
    }
    return status;
  } catch (error) {
    if (outcome && typeof outcome !== 'number') outcome.discard?.();
    throw error;
  } finally {
    try { unlinkSync(path); } catch { /* Bootstrap metadata is transient. */ }
  }
}
