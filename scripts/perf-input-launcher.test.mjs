import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { captureSources, discardStagedReport, publishStagedReport, withSourceSnapshot } from './perf-input-manifest.mjs';

function stagedOutcome(root, status, runId, reportToken, snapshot, onPublish = () => {}) {
  const label = 'staged-test';
  const directory = join(root, '.perf', '.staging');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `input-${label}-${runId}.json`), JSON.stringify({
    reportRunId: runId, reportToken,
    input: { kind: 'synthetic-tool-validation', sha256: 'a'.repeat(64) },
    environment: { sourceTreeHash: snapshot.treeHash }, networkAttempts: 0, warningCount: 0,
    results: { fifo: { p50: 1, p95: 1, samples: [1] } }
  }), { flag: 'wx' });
  return {
    status,
    publish() {
      const published = publishStagedReport(root, label, runId, reportToken, snapshot.treeHash);
      onPublish(published.path);
    },
    discard() { discardStagedReport(root, label, runId); }
  };
}

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'yh-perf-code-'));
  execFileSync('git', ['init', '--quiet', root]);
  mkdirSync(join(root, 'src/db'), { recursive: true });
  writeFileSync(join(root, 'src/db/calc.ts'), 'export const version = 1;\n');
  writeFileSync(join(root, '.gitignore'), '.perf/\nnode_modules/\n');
  return root;
}

function fixturePublicLauncher() {
  const root = repository();
  const scripts = join(root, 'scripts');
  const vitest = join(root, 'node_modules', 'vitest');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(vitest, { recursive: true });
  for (const file of ['perf-input.mjs', 'perf-input-manifest.mjs']) {
    const source = fileURLToPath(new URL(`./${file}`, import.meta.url));
    writeFileSync(join(scripts, file), readFileSync(source));
  }
  const packageFile = join(root, 'package.json');
  writeFileSync(packageFile, '{"type":"module"}');
  writeFileSync(join(scripts, 'perf-input-manifest.d.mts'), 'export {};\\n');
  const mockVitest = `import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const bootstrap = readFileSync(process.env.YH_PERF_BOOTSTRAP_PATH);
if (createHash('sha256').update(bootstrap).digest('hex') !== process.env.YH_PERF_BOOTSTRAP_SHA256) process.exit(21);
const snapshot = JSON.parse(bootstrap);
const label = process.env.YH_PERF_LABEL;
const runId = process.env.YH_PERF_REPORT_RUN_ID;
const reportToken = process.env.YH_PERF_REPORT_TOKEN;
if (!runId || !reportToken || snapshot.runId !== runId || snapshot.reportToken !== reportToken) process.exit(22);
const stageDir = join('.perf', '.staging');
mkdirSync(stageDir, {recursive:true});
const report = {label, reportRunId:runId, reportToken, input:{kind:'synthetic-tool-validation',sha256:'a'.repeat(64)}, environment:{sourceTreeHash:snapshot.treeHash}, networkAttempts:0, warningCount:0, results:{fifo:{p50:1,p95:1,samples:[1]}}};
writeFileSync(join(stageDir, 'input-' + label + '-' + runId + '.json'), JSON.stringify(report), {flag:'wx'});
if (process.env.TEST_MUTATE_SOURCE === '1') writeFileSync('src/db/calc.ts', 'export const version = 2;\\n');
process.exitCode = Number(process.env.TEST_CHILD_EXIT ?? 0);`;
  writeFileSync(join(vitest, 'vitest.mjs'), mockVitest);
  return root;
}

function runPublicLauncher(root, extraEnv = {}) {
  return spawnSync(process.execPath, ['scripts/perf-input.mjs'], {
    cwd: root, encoding: 'utf8', stdio: 'ignore', env: {
      ...process.env, YH_PERF_LABEL: 'public-run', YH_PERF_REPORT_RUN_ID: 'seed-is-set-by-parent',
      ...extraEnv
    }
  });
}

function remove(root) {
  assert.ok(resolve(root).startsWith(resolve(tmpdir())));
  assert.ok(root.includes('yh-perf-code-'));
  rmSync(root, { recursive: true, force: true });
}

test('manifest includes untracked executable extensions and configuration helper paths', () => {
  const root = repository();
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'src/db/calc.mjs'), 'export const version = 2;');
    writeFileSync(join(root, 'config/helper.cjs'), 'module.exports = 1;');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    const first = captureSources(root);
    assert.deepEqual(Object.keys(first.hashes), [
      'config/helper.cjs', 'package.json', 'src/db/calc.mjs', 'src/db/calc.ts'
    ]);
    writeFileSync(join(root, 'src/db/calc.mjs'), 'export const version = 3;');
    assert.notEqual(captureSources(root).treeHash, first.treeHash);
  } finally { remove(root); }
});

test('source snapshot exists before a child can load configuration or parse input', () => {
  const root = repository();
  try {
    const result = withSourceSnapshot(root, ({ path, sha256 }) => {
      const code = `import { readFileSync } from 'node:fs';
        import { createHash } from 'node:crypto';
        const bytes = readFileSync(process.argv[1]);
        if (createHash('sha256').update(bytes).digest('hex') !== process.argv[2]) process.exit(3);
        const snapshot = JSON.parse(bytes);
        if (!snapshot.hashes['src/db/calc.ts']) process.exit(4);`;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', code, path, sha256], {
        cwd: root, stdio: 'ignore'
      });
      return child.status ?? 1;
    });
    assert.equal(result, 0);
  } finally { remove(root); }
});

test('rejects source changes made by a child before configuration loading finishes', () => {
  const root = repository();
  try {
    assert.throws(() => withSourceSnapshot(root, ({ path }) => {
      const snapshot = JSON.parse(readFileSync(path, 'utf8'));
      assert.ok(snapshot.hashes['src/db/calc.ts']);
      const child = spawnSync(process.execPath, ['--input-type=module', '-e',
        "import {writeFileSync} from 'node:fs'; writeFileSync('src/db/calc.ts', 'export const version = 99;');"],
      { cwd: root, stdio: 'ignore' });
      return child.status ?? 1;
    }), /源码或配置发生变化/);
  } finally { remove(root); }
});

test('does not publish a staged report when the parent source verification fails', () => {
  const root = repository();
  const finalPath = join(root, '.perf', 'input-staged-test.json');
  const stagePath = join(root, '.perf', '.staging', 'input-staged-test-00000000-0000-4000-8000-000000000001.json');
  try {
    assert.throws(() => withSourceSnapshot(root, ({ runId, reportToken, snapshot }) => {
      const outcome = stagedOutcome(root, 0, runId, reportToken, snapshot);
      writeFileSync(join(root, 'src/db/calc.ts'), 'export const version = 2;\\n');
      return outcome;
    }), /源码或配置发生变化/);
    assert.throws(() => readFileSync(finalPath, 'utf8'));
    assert.throws(() => readFileSync(stagePath));
  } finally { remove(root); }
});

test('publishes a staged report only after parent verification and successful child exit', () => {
  const root = repository();
  const finalPath = join(root, '.perf', 'input-staged-test.json');
  const published = [];
  try {
    const success = withSourceSnapshot(root, ({ runId, reportToken, snapshot }) =>
      stagedOutcome(root, 0, runId, reportToken, snapshot, (path) => published.push(path)));
    const failed = withSourceSnapshot(root, ({ runId, reportToken, snapshot }) =>
      stagedOutcome(root, 1, runId, reportToken, snapshot, (path) => published.push(path)));
    assert.equal(success, 0);
    assert.equal(failed, 1);
    assert.deepEqual(published, ['.perf\\input-staged-test.json']);
    const report = JSON.parse(readFileSync(finalPath, 'utf8'));
    assert.equal(report.input.kind, 'synthetic-tool-validation');
    assert.equal(report.networkAttempts, 0);
    assert.throws(() => readFileSync(join(root, '.perf', '.staging', 'input-staged-test-00000000-0000-4000-8000-000000000001.json')));
  } finally { remove(root); }
});

test('the public launcher publishes the final report only after successful source verification', () => {
  const root = fixturePublicLauncher();
  const finalPath = join(root, '.perf', 'input-public-run.json');
  try {
    const result = runPublicLauncher(root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(finalPath, 'utf8')).label, 'public-run');
    assert.equal(existsSync(join(root, '.perf', '.staging')), true);
    assert.deepEqual(readdirSync(join(root, '.perf')).filter((name) => name.startsWith('bootstrap-')), []);
    assert.equal(existsSync(join(root, '.perf', '.staging', 'input-public-run-seed-is-set-by-parent.json')), false);
  } finally { remove(root); }
});

test('the public launcher leaves no final or staged report if parent verification fails', () => {
  const root = fixturePublicLauncher();
  const finalPath = join(root, '.perf', 'input-public-run.json');
  try {
    const result = runPublicLauncher(root, { TEST_MUTATE_SOURCE: '1' });
    assert.equal(result.status, 1);
    assert.equal(existsSync(finalPath), false);
    assert.deepEqual(readdirSync(join(root, '.perf', '.staging')), []);
    assert.deepEqual(readdirSync(join(root, '.perf')).filter((name) => name.startsWith('bootstrap-')), []);
  } finally { remove(root); }
});

test('the public launcher does not publish a child failure or overwrite an existing report', () => {
  const root = fixturePublicLauncher();
  const finalPath = join(root, '.perf', 'input-public-run.json');
  try {
    const failure = runPublicLauncher(root, { TEST_CHILD_EXIT: '17' });
    assert.equal(failure.status, 17);
    assert.equal(existsSync(finalPath), false);
    writeFileSync(finalPath, 'previous report');
    const duplicate = runPublicLauncher(root);
    assert.equal(duplicate.status, 1);
    assert.equal(readFileSync(finalPath, 'utf8'), 'previous report');
    assert.deepEqual(readdirSync(join(root, '.perf', '.staging')), []);
  } finally { remove(root); }
});

test('refuses an execution-only untracked module added after the bootstrap snapshot', () => {
  const root = repository();
  try {
    assert.throws(() => withSourceSnapshot(root, () => {
      writeFileSync(join(root, 'src/db/calc.mjs'), 'export const version = 99;');
      return 0;
    }), /源码或配置发生变化/);
  } finally { remove(root); }
});
