import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { EMPTY_DATA } from '../src/db/types';
import { makeBatch, makeLine, makeOrder, makeProduct, makeSession, T0 } from './helpers';
import { measure, prepareInput, sampleStats, writeReportOnce,
  createProbeIdGenerator, hashMeasurementSources, listMeasurementSourcePaths,
  prepareInputBytes, verifySourceUnchanged
} from './perf/input';
import { fifoAllocate } from '../src/db/calc';
import { db } from '../src/db/db';
import { loadAll, saveRecord, updateRecord } from '../src/db/repo';
import { resetDb } from './helpers';

function backup() {
  const line = makeLine('private-line', 'private-order', 'private-product', 2, 500);
  return {
    app: 'yanhuo-erp', version: 2, exportedAt: '2026-11-02T10:00:00.000Z', deviceId: 'private-device',
    data: {
      ...structuredClone(EMPTY_DATA), products: [makeProduct('private-product')],
      batches: [makeBatch('private-batch', 'private-product', 1, 100)],
      orders: [makeOrder('private-order', 500, 'private-session', { lineIds: [line.id] })],
      lines: [line], sessions: [makeSession('private-session', { status: 'closed', closedAt: T0 })],
      settings: [{ key: 'syncKey', value: 'private-secret' }]
    }
  };
}

it.each([undefined, '', 'generated', 'REAL'])('requires explicit offline input provenance: %s', (kind) => {
  expect(() => prepareInput(JSON.stringify(backup()), kind)).toThrow(/YH_PERF_INPUT_KIND/);
});

it('keeps source fields intact, fingerprints exact bytes and exposes only aggregate metadata', () => {
  const file = backup();
  const text = JSON.stringify(file);
  const input = prepareInput(text, 'real');
  expect(input.data).toEqual(file.data);
  expect(input.meta.kind).toBe('caller-declared-real');
  expect(input.meta.counts).toEqual({ products: 1, batches: 1, orders: 1, lines: 1, adjustments: 0, sessions: 1, settings: 1 });
  expect(input.meta.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(prepareInput(`${text} `, 'real').meta.sha256).not.toBe(input.meta.sha256);
  expect(input.probe.commandId).toBe(prepareInput(text, 'real').probe.commandId);
  expect(input.probe.commandId).not.toBe(file.data.orders[0].id);
  expect(JSON.stringify(input.meta)).not.toMatch(/private-/);
  expect(input.clockIso).toBe('2026-11-02T10:00:01.000Z');
  expect(input.probe.lines).toEqual([{ productId: 'private-product', qtyBase: 2, unit: 'base', qty: 2, listUnitPriceFen: 250, unitPriceFen: 250, amountFen: 500, gift: undefined }]);
  expect(input.probeSession.status).toBe('open');
  expect(input.data.sessions).toHaveLength(1);
});

it('fingerprints original bytes and rejects invalid UTF-8 before parsing any backup fields', () => {
  const bytes = new TextEncoder().encode(JSON.stringify(backup()));
  const input = prepareInputBytes(bytes, 'validation');
  expect(input.meta.bytes).toBe(bytes.byteLength);
  expect(input.meta.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  for (const invalidByte of [0x80, 0x81]) {
    const invalid = new Uint8Array(bytes);
    const marker = new TextDecoder().decode(bytes).indexOf('private-product');
    invalid[marker] = invalidByte;
    expect(() => prepareInputBytes(invalid, 'validation')).toThrow(/UTF-8/);
  }
  const first = new Uint8Array([0x80]);
  const second = new Uint8Array([0x81]);
  expect(() => verifySourceUnchanged(() => second, createHash('sha256').update(first).digest('hex'))).toThrow(/内容已变化/);
});

it('does not include unknown private extension keys in report counts', () => {
  const file = backup();
  const data = { ...file.data, 'private-extension': ['private-secret'] };
  const input = prepareInput(JSON.stringify({ ...file, data }), 'validation');
  expect(Object.keys(input.meta.counts).sort()).toEqual(['adjustments', 'batches', 'lines', 'orders', 'products', 'sessions', 'settings']);
  expect(JSON.stringify(input.meta)).not.toMatch(/private-/);
});

it('keeps the replay clock reproducible when a legacy envelope omits exportedAt', () => {
  const file = backup();
  const legacy = { app: file.app, version: file.version, deviceId: file.deviceId, data: file.data };
  expect(prepareInput(JSON.stringify(legacy), 'validation').clockIso).toBe('2026-11-01T10:00:01.000Z');
});

it('marks generated tool validation explicitly, without presenting it as a real backup measurement', () => {
  expect(prepareInput(JSON.stringify(backup()), 'validation').meta.kind).toBe('synthetic-tool-validation');
});

it('rejects malformed or incomplete data without exposing business identifiers or contents', () => {
  const orphan = backup();
  orphan.data.lines[0].orderId = 'private-missing-parent';
  const incomplete = backup();
  incomplete.data.lines = [];
  for (const text of ['{"private-secret":', JSON.stringify(orphan), JSON.stringify(incomplete)]) {
    let message = '';
    try { prepareInput(text, 'real'); } catch (error) { message = (error as Error).message; }
    expect(message).toMatch(/离线备份校验失败/);
    expect(message).not.toMatch(/private-/);
  }
});

it('does not invent sales when the supplied input has no replayable active order', () => {
  const file = backup();
  file.data.orders[0].voided = true;
  expect(() => prepareInput(JSON.stringify(file), 'real')).toThrow(/没有可重放的有效销售单/);
});

it('chooses the median line-count active order as the write probe, retaining complete original lines', () => {
  const file = backup();
  file.data.orders = [];
  file.data.lines = [];
  for (let n = 1; n <= 3; n++) {
    const children = Array.from({ length: n }, (_, k) => makeLine(`l${n}-${k}`, `o${n}`, 'private-product', 1, 100));
    file.data.orders.push(makeOrder(`o${n}`, n * 100, 'private-session', { lineIds: children.map((row) => row.id) }));
    file.data.lines.push(...children);
  }
  const input = prepareInput(JSON.stringify(file), 'validation');
  expect(input.probe.lines).toHaveLength(2);
  expect(input.meta.probeLineCount).toBe(2);
  expect(input.meta.probeAddsOpenSession).toBe(true);
});

it('generates unique probe UUIDs reproducibly and avoids every input-table id', () => {
  const input = prepareInput(JSON.stringify(backup()), 'validation');
  const generate = createProbeIdGenerator(input);
  const first = [generate.next(), generate.next(), generate.next()];
  generate.reset();
  expect([generate.next(), generate.next(), generate.next()]).toEqual(first);
  expect(new Set(first).size).toBe(first.length);
  const existing = new Set([
    ...input.data.products.map((row) => row.id), ...input.data.batches.map((row) => row.id),
    ...input.data.orders.map((row) => row.id), ...input.data.lines.map((row) => row.id),
    ...input.data.sessions.map((row) => row.id), input.probeSession.id, input.probe.commandId
  ]);
  expect(first.some((id) => existing.has(id))).toBe(false);
});

it('refuses unreadable or changed source at the final read without exposing its path', () => {
  const privatePath = 'F:\\\\private-ledger\\\\backup.json';
  let error = '';
  try { verifySourceUnchanged(() => { throw new Error(privatePath); }, '0'.repeat(64)); }
  catch (cause) { error = (cause as Error).message; }
  expect(error).toMatch(/测量结束时无法复读输入/);
  expect(error).not.toContain(privatePath);
  expect(() => verifySourceUnchanged(() => 'changed bytes', '0'.repeat(64))).toThrow(/输入文件内容已变化/);
  const matchingHash = createHash('sha256').update('same bytes', 'utf8').digest('hex');
  expect(() => verifySourceUnchanged(() => 'same bytes', matchingHash)).not.toThrow();
});

it('hashes every tracked or untracked file in the measurement execution manifest', () => {
  const paths = listMeasurementSourcePaths([
    'src/db/merge.ts', 'src/db/backupValidation.ts', 'src/db/repo.ts', 'src/db/generated.mjs',
    'src/ui/generated.tsx', 'scripts/perf-input-manifest.mjs', 'tests/setup.ts',
    'tests/perf/input.ts', 'tests/perf/input.bench.ts', 'tests/perf-node.d.ts',
    'tests/perf-input.test.ts', 'vitest.perf.input.config.ts', 'vitest.perf.config.ts',
    'vitest.config.ts', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json',
    '.perf/input-real.json', 'scripts/secret.json'
  ]);
  expect(paths).toEqual([
    'package.json', 'pnpm-lock.yaml', 'scripts/perf-input-manifest.mjs',
    'src/db/backupValidation.ts', 'src/db/generated.mjs', 'src/db/merge.ts', 'src/db/repo.ts',
    'src/ui/generated.tsx', 'tests/perf-input.test.ts', 'tests/perf-node.d.ts',
    'tests/perf/input.bench.ts', 'tests/perf/input.ts', 'tests/setup.ts',
    'tsconfig.json', 'vitest.config.ts', 'vitest.perf.config.ts', 'vitest.perf.input.config.ts'
  ]);
  const read = (path: string) => `source for ${path}`;
  const before = hashMeasurementSources(paths, read);
  const after = hashMeasurementSources(paths, (path) => path === 'src/db/merge.ts' ? 'changed parser' : read(path));
  expect(before.hashes['src/db/merge.ts']).not.toBe(after.hashes['src/db/merge.ts']);
  expect(before.treeHash).not.toBe(after.treeHash);
});

it('uses identical save/update probe IDs and FIFO results after resetting the exact same database', async () => {
  const file = backup();
  const firstLine = makeLine('parent-line-a', 'private-order', 'private-product', 1, 250,
    { listUnitPriceFen: 250, unitPriceFen: 250 });
  const secondLine = makeLine('parent-line-b', 'private-order', 'private-product', 2, 500,
    { listUnitPriceFen: 250, unitPriceFen: 250 });
  file.data.lines = [firstLine, secondLine];
  file.data.orders = [makeOrder('private-order', 750, 'private-session', {
    lineIds: [firstLine.id, secondLine.id]
  })];
  const input = prepareInput(JSON.stringify(file), 'validation');
  const ids = createProbeIdGenerator(input);
  const run = async () => {
    await resetDb();
    await db.transaction('rw', db.tables, async () => {
      await db.products.bulkPut(input.data.products);
      await db.batches.bulkPut(input.data.batches);
      await db.orders.bulkPut(input.data.orders);
      await db.lines.bulkPut(input.data.lines);
      await db.adjustments.bulkPut(input.data.adjustments);
      await db.sessions.bulkPut([...input.data.sessions, input.probeSession]);
      await db.settings.bulkPut(input.data.settings);
    });
    ids.reset();
    const saved = await saveRecord(input.probe);
    const savedId = saved.id;
    const savedLines = await db.lines.where('orderId').equals(savedId).toArray();
    await updateRecord(savedId, input.probe);
    const updatedLines = await db.lines.where('orderId').equals(savedId).toArray();
    const oldIds = new Set(savedLines.map((row) => row.id));
    expect(updatedLines.some((row) => oldIds.has(row.id))).toBe(false);
    const queuedLines = await db.outbox.where('id').anyOf([
      ...savedLines, ...updatedLines
    ].map((line) => `line:${line.id}`)).toArray();
    expect(queuedLines.filter((row) => row.op === 'delete')).toHaveLength(2);
    expect(queuedLines.filter((row) => row.op === 'upsert')).toHaveLength(2);
    const data = await loadAll();
    const fifo = fifoAllocate(data.batches, data.orders, data.lines);
    return {
      orderId: savedId,
      savedIds: savedLines.map((row) => row.id),
      updatedIds: updatedLines.map((row) => row.id),
      lineCosts: [...fifo.lineCost].sort(([a], [b]) => a.localeCompare(b)),
      batchRemaining: [...fifo.batchRemaining].sort(([a], [b]) => a.localeCompare(b))
    };
  };
  vi.stubGlobal('crypto', { randomUUID: () => ids.next() });
  vi.setSystemTime(new Date(input.clockIso));
  try {
    const first = await run();
    const second = await run();
    expect(second).toEqual(first);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await resetDb();
  }
});

it('reports nearest-rank percentiles and preserves all unrounded samples in their original order', () => {
  const samples = [9.123456, 1.000001, 5, 3];
  const stats = sampleStats(samples);
  expect(stats).toEqual({ n: 4, p50: 3, p95: 9.123456, min: 1.000001, max: 9.123456, samples: [9.123456, 1.000001, 5, 3] });
  expect(samples).toEqual([9.123456, 1.000001, 5, 3]);
  expect(() => sampleStats([])).toThrow(/样本/);
});

it('restores the same state before warmup and every measured operation', async () => {
  let state = 99;
  const events: string[] = [];
  const stats = await measure(3, async () => {
    expect(state).toBe(0);
    state++;
    events.push('operation');
  }, async () => {
    state = 0;
    events.push('reset');
  });
  expect(events).toEqual(['reset', 'operation', 'reset', 'operation', 'reset', 'operation', 'reset', 'operation']);
  expect(stats.n).toBe(3);
  expect(stats.samples.every((value: number) => Number.isFinite(value) && value >= 0)).toBe(true);
});

it('refuses report overwrite or path traversal, preserving a supplied source file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'yh-perf-input-'));
  try {
    const source = join(directory, 'input-before.json');
    writeFileSync(source, 'private-source', 'utf8');
    expect(() => writeReportOnce(directory, 'before', { results: [] })).toThrow(/覆盖/);
    expect(readFileSync(source, 'utf8')).toBe('private-source');
    expect(() => writeReportOnce(directory, '../escape', {})).toThrow(/YH_PERF_LABEL/);
    expect(() => writeReportOnce(directory, undefined, {})).toThrow(/YH_PERF_LABEL/);
    const path = writeReportOnce(directory, 'candidate-1', { results: [1] });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ results: [1] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
