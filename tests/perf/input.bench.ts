// pnpm perf:input — explicit, read-only offline file; database writes use fake-indexeddb only.
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus, platform, arch } from 'node:os';
import * as process from 'node:process';
import { it, vi } from 'vitest';
import { db } from '../../src/db/db';
import { fifoAllocate, inventoryMap, productAvgCostFen, sessionReport, sessionReports } from '../../src/db/calc';
import { loadAll, refreshSessionSummary, saveRecord, updateRecord } from '../../src/db/repo';
import { createProbeIdGenerator, measure, prepareInputBytes, stageReport, verifySourceUnchanged,
  type SampleStats
} from './input';
import { captureSources, type SourceSnapshot } from '../../scripts/perf-input-manifest.mjs';

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

it('measures an explicitly supplied offline backup without accessing live storage or network', async () => {
  const inputPath = process.env.YH_PERF_BACKUP;
  if (!inputPath) throw new Error('缺少 YH_PERF_BACKUP：请指定获准的离线备份副本，不自动生成替代输入。');
  const label = process.env.YH_PERF_LABEL;
  if (!label || !/^[a-z][a-z0-9-]{0,39}$/i.test(label)) {
    throw new Error('请设置唯一 YH_PERF_LABEL（以字母开头的 1–40 位字母/数字/连字符）。');
  }
  const reportRunId = process.env.YH_PERF_REPORT_RUN_ID;
  const reportToken = process.env.YH_PERF_REPORT_TOKEN;
  if (!reportRunId || !/^[0-9a-f-]{36}$/i.test(reportRunId) ||
      !reportToken || !/^[0-9a-f-]{36}$/i.test(reportToken)) {
    throw new Error('缺少有效的父启动器报告票据；不直接发布最终报告。');
  }
  let sourceHashesBefore: SourceSnapshot;
  try {
    const bootstrapPath = process.env.YH_PERF_BOOTSTRAP_PATH;
    const bootstrapHash = process.env.YH_PERF_BOOTSTRAP_SHA256;
    if (!bootstrapPath || !bootstrapHash) throw new Error();
    const raw = readFileSync(bootstrapPath);
    if (createHash('sha256').update(raw).digest('hex') !== bootstrapHash) throw new Error();
    const bootstrap = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as SourceSnapshot & {
      runId?: string; reportToken?: string;
    };
    if (bootstrap.runId !== reportRunId || bootstrap.reportToken !== reportToken) throw new Error();
    sourceHashesBefore = bootstrap;
    if (captureSources('.').treeHash !== sourceHashesBefore.treeHash) throw new Error();
  } catch {
    throw new Error('缺少有效的预加载源码快照或源码已变化；请通过 pnpm perf:input 启动。');
  }
  let bytes: Uint8Array;
  try { bytes = readFileSync(inputPath); }
  catch { throw new Error('无法读取指定离线输入；不输出文件路径或内容。'); }
  const input = prepareInputBytes(bytes, process.env.YH_PERF_INPUT_KIND);
  const n = Number(process.env.YH_PERF_SAMPLES ?? '30');
  const minimum = input.meta.kind === 'caller-declared-real' ? 30 : 3;
  if (!Number.isSafeInteger(n) || n < minimum || n > 100) {
    throw new Error(`YH_PERF_SAMPLES 必须是 ${minimum}–100 的整数。`);
  }
  const startedAt = new Date().toISOString();
  const sourceDataHash = hash(JSON.stringify(input.data));
  const probeIds = createProbeIdGenerator(input);
  let networkAttempts = 0;
  let warnings = 0;
  // No application shell/useSync is mounted; fail if a future dependency attempts fetch anyway.
  vi.stubGlobal('fetch', async () => {
    networkAttempts++;
    throw new Error('离线测量禁止网络请求。');
  });
  vi.spyOn(console, 'warn').mockImplementation(() => { warnings++; });
  vi.setSystemTime(new Date(input.clockIso)); // Date only; performance.now remains monotonic.
  vi.stubGlobal('crypto', { randomUUID: () => probeIds.next() });

  const guarded = async (operation: () => unknown | Promise<unknown>) => {
    try { await operation(); }
    catch { throw new Error('数据层探针执行失败；未输出原始错误或业务标识，未生成成功报告。'); }
    if (warnings > 0 || networkAttempts > 0) {
      throw new Error('数据层探针产生补偿失败警告或网络尝试；拒绝生成成功报告。');
    }
  };
  const reset = async (withProbe = false) => {
    await db.transaction('rw', db.tables, async () => {
      for (const table of db.tables) await table.clear();
      await db.products.bulkPut(input.data.products);
      await db.batches.bulkPut(input.data.batches);
      await db.orders.bulkPut(input.data.orders);
      await db.lines.bulkPut(input.data.lines);
      await db.adjustments.bulkPut(input.data.adjustments);
      await db.sessions.bulkPut(input.data.sessions);
      await db.settings.bulkPut(input.data.settings);
      if (withProbe) await db.sessions.add(input.probeSession);
    });
    probeIds.reset();
  };

  try {
    await reset();
    const data = await loadAll();
    for (const table of ['products', 'batches', 'orders', 'lines', 'adjustments', 'sessions', 'settings'] as const) {
      if (data[table].length !== input.meta.counts[table]) throw new Error('重放记录数与源文件不一致，拒绝测量。');
    }
    const fifo = fifoAllocate(data.batches, data.orders, data.lines);
    const ids = data.sessions.map((row) => row.id);
    const results: Record<string, SampleStats> = {};
    results.loadAll = await measure(n, () => guarded(() => loadAll()));
    results.fifo = await measure(n, () => guarded(() => fifoAllocate(data.batches, data.orders, data.lines)));
    results.inventory = await measure(n, () => guarded(() => inventoryMap(data.batches, data.orders, data.lines, data.adjustments)));
    results.averageCost = await measure(n, () => guarded(() => productAvgCostFen(data.batches)));
    results.reportsIndividually = await measure(n, () => guarded(() => {
      for (const id of ids) sessionReport(id, data.orders, data.lines, fifo);
    }));
    results.reportsBatched = await measure(n, () => guarded(() => sessionReports(ids, data.orders, data.lines, fifo)));
    results.dataRefreshModel = await measure(n, () => guarded(async () => {
      const snapshot = await loadAll();
      const allocated = fifoAllocate(snapshot.batches, snapshot.orders, snapshot.lines);
      inventoryMap(snapshot.batches, snapshot.orders, snapshot.lines, snapshot.adjustments);
      productAvgCostFen(snapshot.batches);
      sessionReports(snapshot.sessions.map((row) => row.id), snapshot.orders, snapshot.lines, allocated);
    }));
    results.saveProbe = await measure(n, () => guarded(() => saveRecord(input.probe)), () => reset(true));
    let savedId = '';
    results.updateProbe = await measure(n, () => guarded(() => updateRecord(savedId, input.probe)), async () => {
      await reset(true);
      await guarded(async () => { savedId = (await saveRecord(input.probe)).id; });
      // Continue this sample's sequence so editing uses fresh IDs, as production does.
    });
    const closed = data.sessions.find((row) => row.status === 'closed');
    if (closed) {
      results.refreshClosedSummary = await measure(n, () => guarded(() => refreshSessionSummary(closed.id)), () => reset());
    }
    if (hash(JSON.stringify(input.data)) !== sourceDataHash) {
      throw new Error('测量期间解析后的输入发生变化，拒绝生成可对照报告。');
    }
    verifySourceUnchanged(() => readFileSync(inputPath), input.meta.sha256);
    const sourceHashesAfter = captureSources('.');
    if (sourceHashesBefore.treeHash !== sourceHashesAfter.treeHash) {
      throw new Error('测量期间执行源码或配置发生变化，拒绝生成可对照报告。');
    }
    const entries = (map: Map<string, number>) => [...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const derivedHash = hash(JSON.stringify({
      lineCost: entries(fifo.lineCost), batchRemaining: entries(fifo.batchRemaining),
      uncoveredQty: fifo.uncoveredQty, uncoveredCostFen: fifo.uncoveredCostFen,
      uncoveredQtyByLine: entries(fifo.uncoveredQtyByLine),
      reports: [...sessionReports(ids, data.orders, data.lines, fifo)].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    }));
    const report = {
      label, reportRunId, reportToken, input: input.meta, derivedHash, startedAt, businessClock: input.clockIso,
      environment: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
        database: 'fake-indexeddb; process memory only',
        gitRevision: execFileSync('git', ['rev-parse', 'HEAD'], {
          encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']
        }).trim(),
        sourceTreeHash: sourceHashesBefore.treeHash, sourceHashes: sourceHashesBefore.hashes },
      method: { warmups: 1, samples: n, percentile: 'nearest-rank', unit: 'milliseconds',
        writeProbe: 'median line-count replayable active order, new open probe session; reset before every sample',
        probeIds: 'command id and UUID sequence are deterministic from input hash and reset for each sample',
        timingGuard: 'async error-scrubbing wrapper is included; very short pure-call samples include harness overhead',
        updatePreparation: 'restore original backup plus probe session; save one probe outside measured update',
        refreshModel: 'loadAll + FIFO + inventory + average cost + all session reports; excludes React/paint',
        refreshClosedSelection: 'first closed session in the supplied backup',
        unmeasured: closed ? ['native IndexedDB', 'UI receipt/paint', 'target phone', 'network']
          : ['closed summary: no closed session', 'native IndexedDB', 'UI receipt/paint', 'target phone', 'network'] },
      networkAttempts, warningCount: warnings, results
    };
    stageReport('.perf', label, reportRunId, report);
    console.log('测量结果已暂存，等待父启动器完成源码复核后发布。');
  } finally {
    await db.delete(); // fake-indexeddb database, never a browser profile.
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
}, 600_000);
