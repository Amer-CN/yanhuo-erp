// Synthetic normal+stress measurements. Every invocation rebuilds all algorithm state; no cache.
import { createHash } from 'node:crypto';
import { cpus } from 'node:os';
import { writeFileSync } from 'node:fs';
import * as process from 'node:process';
import { expect, it, vi } from 'vitest';
import { db } from '../../src/db/db';
import * as calc from '../../src/db/calc';
import * as repo from '../../src/db/repo';
import * as reference from './algorithm-reference';
import * as repoReference from './repo-reference';
import { makeWorkload, type WorkloadKind } from './workloads';
import { sampleStats, type SampleStats } from './input';
import type { AppData } from '../../src/db/types';

async function measure(n: number, operation: () => unknown | Promise<unknown>, reset?: () => Promise<void>) {
  const samples: number[] = [];
  for (let i = -1; i < n; i++) {
    await reset?.();
    const start = performance.now();
    await operation();
    const elapsed = performance.now() - start;
    if (i >= 0) samples.push(elapsed);
  }
  return sampleStats(samples);
}

async function alternating(n: number, oldOperation: () => unknown | Promise<unknown>, newOperation: () => unknown | Promise<unknown>, reset?: () => Promise<void>) {
  const oldSamples: number[] = [];
  const newSamples: number[] = [];
  for (let i = -1; i < n; i++) {
    for (const which of i % 2 === 0 ? ['old', 'new'] : ['new', 'old']) {
      await reset?.();
      const start = performance.now();
      await (which === 'old' ? oldOperation() : newOperation());
      const elapsed = performance.now() - start;
      if (i >= 0) (which === 'old' ? oldSamples : newSamples).push(elapsed);
    }
  }
  const before = sampleStats(oldSamples);
  const after = sampleStats(newSamples);
  return { before, after, speedup: before.p50 / after.p50 };
}

async function seed(data: AppData) {
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) await table.clear();
    await db.products.bulkPut(data.products);
    await db.batches.bulkPut(data.batches);
    await db.orders.bulkPut(data.orders);
    await db.lines.bulkPut(data.lines);
    await db.adjustments.bulkPut(data.adjustments);
    await db.sessions.bulkPut(data.sessions);
    await db.settings.bulkPut(data.settings);
    await db.sessions.put({ id: '__algorithm_probe_session__', deviceId: 'synthetic-probe', openedBy: '生成探针',
      startedAt: '2026-12-01T02:00:00.000Z', status: 'open', patchedCount: 0, updatedAt: '2026-12-01T02:00:00.000Z' });
  });
}

it('alternates frozen/current FIFO and save/refresh APIs on labeled synthetic workloads', async () => {
  const label = process.env.YH_ALGO_LABEL;
  if (!label || !/^[a-z0-9-]+$/.test(label)) throw new Error('Set a unique YH_ALGO_LABEL');
  const results: Record<string, unknown> = {};
  const warnings: string[] = [];
  let networkAttempts = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => { warnings.push('unexpected-compensation-warning'); });
  vi.stubGlobal('fetch', async () => { networkAttempts++; throw new Error('Network forbidden'); });
  vi.setSystemTime(new Date('2026-12-01T02:00:00.000Z'));
  let sequence = 0;
  vi.stubGlobal('crypto', { randomUUID: () => `synthetic-probe-${String(sequence++).padStart(8, '0')}` });
  try {
    for (const kind of ['normal', 'stockout', 'opening', 'single-product-stockout'] as WorkloadKind[]) {
      const workload = makeWorkload(kind);
      const { data } = workload;
      const inputHash = createHash('sha256').update(JSON.stringify(workload), 'utf8').digest('hex');
      const fifoBefore = reference.fifoAllocate(data.batches, data.orders, data.lines);
      const fifoAfter = calc.fifoAllocate(data.batches, data.orders, data.lines);
      expect(fifoAfter).toEqual(fifoBefore);
      for (const field of ['lineCost', 'batchRemaining', 'uncoveredQtyByLine'] as const) {
        expect([...fifoAfter[field]]).toEqual([...fifoBefore[field]]);
      }
      const counts = Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, rows.length]));
      const n = kind === 'normal' ? 15 : 7;
      const fifo = await alternating(n,
        () => reference.fifoAllocate(data.batches, data.orders, data.lines),
        () => calc.fifoAllocate(data.batches, data.orders, data.lines));
      const ids = data.sessions.map((s) => s.id);
      const individualReports = await measure(n, () => { for (const id of ids) reference.sessionReport(id, data.orders, data.lines, fifoBefore); });
      const batchedReports = await measure(n, () => calc.sessionReports(ids, data.orders, data.lines, fifoAfter));
      const prepared = structuredClone(data);
      const reports = reference.sessionReports(ids, data.orders, data.lines, fifoBefore);
      for (const session of prepared.sessions) session.summary = reports.get(session.id)!;
      const reset = async () => { await seed(prepared); sequence = 0; };
      await reset();
      const reads = await measure(7, () => repo.loadAll());
      const probe: repo.RecordInput = { commandId: '__algorithm_probe_order__', deviceId: 'synthetic-probe', operator: '生成探针',
        payMethod: 'cash', sessionId: '__algorithm_probe_session__', lines: [0, 1].map((i) => ({
          productId: data.products[i % data.products.length].id, qtyBase: 2, unit: 'base', listUnitPriceFen: 1000, unitPriceFen: 1000, amountFen: 2000
        })) };
      const readWriteSnapshot = async () => {
        const [orders, lines, sessions, outbox] = await Promise.all([
          db.orders.toArray(), db.lines.toArray(), db.sessions.toArray(), db.outbox.toArray()
        ]);
        return { orders, lines, sessions, outbox };
      };
      await reset();
      sequence = 0;
      const savedBefore = await repoReference.saveRecord(probe);
      const oldSaveState = await readWriteSnapshot();
      await reset();
      sequence = 0;
      const savedAfter = await repo.saveRecord(probe);
      const newSaveState = await readWriteSnapshot();
      expect(savedAfter).toEqual(savedBefore);
      expect(newSaveState).toEqual(oldSaveState);
      const save = await alternating(5, () => repoReference.saveRecord(probe), () => repo.saveRecord(probe), reset);
      const closedId = data.sessions[0].id;
      await reset();
      const oldRefreshResult = await repoReference.refreshSessionSummary(closedId);
      const oldRefreshState = await readWriteSnapshot();
      await reset();
      const newRefreshResult = await repo.refreshSessionSummary(closedId);
      const newRefreshState = await readWriteSnapshot();
      expect(newRefreshResult).toEqual(oldRefreshResult);
      expect(newRefreshState).toEqual(oldRefreshState);
      const refresh = await alternating(5,
        () => repoReference.refreshSessionSummary(closedId), () => repo.refreshSessionSummary(closedId), reset);
      const refreshedOrders = structuredClone(data.orders);
      const refreshedLines = structuredClone(data.lines);
      const reportSweep = await alternating(n,
        () => { for (const id of ids) reference.sessionReport(id, refreshedOrders, refreshedLines, fifoBefore); },
        () => calc.sessionReports(ids, refreshedOrders, refreshedLines, fifoAfter));
      const show = (value: SampleStats) => `p50=${value.p50.toFixed(3)} p95=${value.p95.toFixed(3)}ms`;
      console.log(`${kind} FIFO old ${show(fifo.before)} new ${show(fifo.after)} speedup=${fifo.speedup.toFixed(2)}x`);
      console.log(`${kind} save old ${show(save.before)} new ${show(save.after)} speedup=${save.speedup.toFixed(2)}x`);
      console.log(`${kind} refresh old ${show(refresh.before)} new ${show(refresh.after)} speedup=${refresh.speedup.toFixed(2)}x; loadAll ${show(reads)}`);
      results[kind] = { source: workload.source, seed: workload.seed, inputHash, counts, fifo, individualReports,
        batchedReports, reportSweep, loadAll: reads, save, refresh,
        missingLines: fifoBefore.uncoveredQtyByLine.size, warnings: warnings.length, networkAttempts };
    }
    expect(warnings).toEqual([]);
    expect(networkAttempts).toBe(0);
    const report = { label, source: 'synthetic-fixed-seed-v1', node: process.version, cpu: cpus()[0]?.model,
      database: 'fake-indexeddb in memory; not a native storage lower bound', samples: 'warmup1, alternating old/new, DB restored before each write sample',
      reference: '7bc3961 full current semantics; no cached results', results };
    writeFileSync(`.perf/algorithm-${label}.json`, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  } finally {
    await db.delete();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
}, 600_000);
