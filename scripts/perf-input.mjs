import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discardStagedReport, publishStagedReport, withSourceSnapshot } from './perf-input-manifest.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const label = process.env.YH_PERF_LABEL;
const validLabel = Boolean(label && /^[a-z][a-z0-9-]{0,39}$/i.test(label));
let runId;
try {
  const result = withSourceSnapshot(root, ({ path, sha256, snapshot, reportToken, runId: bootstrapRunId }) => {
    runId = bootstrapRunId;
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
      'run', '--config', 'vitest.perf.input.config.ts'], {
      cwd: root, stdio: 'inherit', env: { ...process.env,
        YH_PERF_BOOTSTRAP_PATH: path, YH_PERF_BOOTSTRAP_SHA256: sha256,
        YH_PERF_REPORT_RUN_ID: runId, YH_PERF_REPORT_TOKEN: reportToken }
    });
    const status = child.status ?? 1;
    return {
      status,
      publish() {
        if (!validLabel) throw new Error();
        const stagedPath = join(root, '.perf', '.staging', `input-${label}-${runId}.json`);
        const staged = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(stagedPath)));
        if (staged.label !== label || staged.reportRunId !== runId || staged.reportToken !== reportToken ||
            staged.environment?.sourceTreeHash !== snapshot.treeHash) throw new Error();
        const output = publishStagedReport(root, label, runId, reportToken, snapshot.treeHash);
        for (const [name, stats] of Object.entries(staged.results)) {
          console.log(`${name.padEnd(24)} p50=${stats.p50.toFixed(3)}ms p95=${stats.p95.toFixed(3)}ms n=${stats.n}`);
        }
        console.log(JSON.stringify({ kind: staged.input.kind, inputSha256: staged.input.sha256,
          derivedHash: staged.derivedHash, counts: staged.input.counts, output: output.path,
          networkAttempts: staged.networkAttempts, warningCount: staged.warningCount }));
      },
      discard() { discardStagedReport(root, label, runId); }
    };
  });
  process.exitCode = result;
} catch {
  console.error('离线测量启动、源码复核或报告发布失败；未将结果确认为有效测量。');
  process.exitCode = 1;
} finally {
  discardStagedReport(root, label, runId);
}
