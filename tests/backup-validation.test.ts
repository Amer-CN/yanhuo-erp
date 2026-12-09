import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/db';
import { backupDb } from '../src/db/backup';
import { exportBackup, importMerge, parseBackup, type BackupFile } from '../src/db/merge';
import { restoreLocalBackup } from '../src/db/dataRecovery';
import { EMPTY_DATA } from '../src/db/types';
import { DEVICE, T0, makeAdjustment, makeBatch, makeLine, makeOrder, makeProduct, makeSession, resetDb } from './helpers';

function envelope(data: Record<string, unknown>, capabilities?: { completeOrderManifest: boolean }) {
  return { app: 'yanhuo-erp', version: 2, exportedAt: T0, deviceId: DEVICE,
    ...(capabilities ? { capabilities } : {}), data: { ...structuredClone(EMPTY_DATA), ...data } };
}
function raw(data: Record<string, unknown>) {
  return JSON.stringify(envelope(data));
}
function modern(data: Record<string, unknown>) {
  return envelope(data, { completeOrderManifest: true });
}
beforeEach(async () => {
  await resetDb();
  await backupDb.snapshots.clear();
});

const completeOrder = () => makeOrder('o', 500, 's', { lineIds: ['l'] });
const completeLine = () => makeLine('l', 'o', 'p', 1, 500);
const malformedGroups: [string, Record<string, unknown>][] = [
  ['missing child', { orders: [completeOrder()], lines: [] }],
  ['extra child', { orders: [completeOrder()], lines: [completeLine(), makeLine('extra', 'o', 'p', 1, 1)] }],
  ['duplicate line', { orders: [completeOrder()], lines: [completeLine(), completeLine()] }],
  ['wrong parent', { orders: [completeOrder()], lines: [{ ...completeLine(), orderId: 'other' }] }],
  ['wrong total', { orders: [{ ...completeOrder(), totalFen: 501 }], lines: [completeLine()] }],
  ['missing manifest and children', { orders: [makeOrder('o', 500)], lines: [] }],
  ['duplicate order', { orders: [completeOrder(), completeOrder()], lines: [completeLine()] }],
  ['nonpositive quantity', { orders: [completeOrder()], lines: [{ ...completeLine(), qtyBase: 0 }] }],
  ['negative line amount', { orders: [makeOrder('o', -1, 's', { lineIds: ['l'] })], lines: [{ ...completeLine(), amountFen: -1 }] }]
];

it.each(malformedGroups)('modern parse rejects an order group with %s', (_name, data) => {
  expect(() => parseBackup(JSON.stringify(modern(data)))).toThrow(/明细|订单/);
});

it.each(malformedGroups)('modern restore rejects %s before changing any local table or control row', async (_name, data) => {
  await db.products.put(makeProduct('original'));
  await db.outbox.put({ id: 'product:original', recordId: 'original', kind: 'product', op: 'upsert', queuedAt: 1 });
  const before = await Promise.all(db.tables.map((table) => table.toArray()));
  const snapshotsBefore = await backupDb.snapshots.toArray();
  const invalid = modern(data) as unknown as BackupFile;

  await expect(restoreLocalBackup(invalid)).rejects.toThrow(/明细|订单/);

  expect(await Promise.all(db.tables.map((table) => table.toArray()))).toEqual(before);
  expect(await backupDb.snapshots.toArray()).toEqual(snapshotsBefore);
});

it('export rejects orphan legacy lines even when no complete-manifest capability can be declared', async () => {
  await db.lines.put(makeLine('orphan-export', 'absent-order', 'p', 1, 500));

  await expect(exportBackup(DEVICE)).rejects.toThrow(/父单/);
});

it('export refuses incomplete order manifests and succeeds once the missing child arrives', async () => {
  await db.orders.put(completeOrder());

  await expect(exportBackup(DEVICE)).rejects.toThrow(/明细|订单/);

  await db.lines.put(completeLine());
  const file = await exportBackup(DEVICE);
  expect(file.data.orders).toHaveLength(1);
  expect(file.data.lines).toHaveLength(1);
  expect(parseBackup(JSON.stringify(file)).data.orders[0].lineIds).toEqual(['l']);
});

it('a complete modern order survives parse and restore with its exact children', async () => {
  const file = parseBackup(JSON.stringify(modern({ orders: [completeOrder()], lines: [completeLine()] })));

  await restoreLocalBackup(file);

  expect(await db.orders.get('o')).toEqual(completeOrder());
  expect(await db.lines.get('l')).toEqual(completeLine());
});

it('a declared manifest is validated even when an old envelope has no capability', () => {
  expect(() => parseBackup(raw({ orders: [completeOrder()], lines: [] }))).toThrow(/明细|订单/);
});

it('legacy add-only imports may reference a local order, but replacement restore rejects an orphan', async () => {
  const legacy = parseBackup(raw({ orders: [], lines: [makeLine('orphan', 'existing-order', 'p', 1, 500)] }));
  expect(legacy.data.lines).toHaveLength(1);
  await expect(restoreLocalBackup(legacy)).rejects.toThrow(/父单/);
  expect(await backupDb.snapshots.count()).toBe(0);
});

it('mixed legacy and manifested backups reject orphan lines before restore mutation', async () => {
  await db.products.put(makeProduct('original'));
  const before = await Promise.all(db.tables.map((table) => table.toArray()));
  const mixed = envelope({
    orders: [completeOrder(), makeOrder('legacy', 500)],
    lines: [completeLine(), makeLine('orphan', 'missing-order', 'p', 1, 500)]
  }) as unknown as BackupFile;

  expect(() => parseBackup(JSON.stringify(mixed))).toThrow(/父单/);
  await expect(restoreLocalBackup(mixed)).rejects.toThrow(/父单/);
  expect(await Promise.all(db.tables.map((table) => table.toArray()))).toEqual(before);
  expect(await backupDb.snapshots.count()).toBe(0);
});

it('modern importMerge rejects a direct typed incomplete backup before changing local data', async () => {
  await db.products.put(makeProduct('original'));
  const before = await Promise.all(db.tables.map((table) => table.toArray()));

  await expect(importMerge(modern({ orders: [completeOrder()], lines: [] }) as unknown as BackupFile))
    .rejects.toThrow(/明细|订单/);

  expect(await Promise.all(db.tables.map((table) => table.toArray()))).toEqual(before);
});

it('rejects a malformed submission fingerprint instead of preserving unusable retry metadata', () => {
  expect(() => parseBackup(raw({ orders: [makeOrder('fingerprint', 500, 's', { submissionFingerprint: [] as unknown as string })] })))
    .toThrow(/submissionFingerprint/);
});

it('restores an old capability-marked export when legacy headers have complete matching children', async () => {
  const legacyOrder = makeOrder('legacy-capability-order', 500);
  const legacyLine = makeLine('legacy-capability-line', legacyOrder.id, 'p', 1, 500);
  const oldExport = modern({ orders: [legacyOrder], lines: [legacyLine] });
  const parsed = parseBackup(JSON.stringify(oldExport));

  await restoreLocalBackup(parsed);

  expect(await db.orders.get(legacyOrder.id)).toEqual(legacyOrder);
  expect(await db.lines.get(legacyLine.id)).toEqual(legacyLine);
});

it('rejects an old capability-marked legacy header whose visible child total does not match', () => {
  const legacyOrder = makeOrder('legacy-capability-mismatch', 600);
  const legacyLine = makeLine('legacy-capability-line-mismatch', legacyOrder.id, 'p', 1, 500);
  expect(() => parseBackup(JSON.stringify(modern({ orders: [legacyOrder], lines: [legacyLine] }))))
    .toThrow(/totalFen|明细合计/);
});

it('a legacy order without a manifest retains the existing parse and restore compatibility', async () => {
  const legacy = parseBackup(raw({ orders: [makeOrder('legacy', 500)], lines: [makeLine('legacy-line', 'legacy', 'p', 1, 500)] }));

  await restoreLocalBackup(legacy);

  expect(await db.orders.get('legacy')).toEqual(makeOrder('legacy', 500));
  expect(await db.lines.count()).toBe(1);
});

// Removing any whole-row gate must make at least the corresponding malformed fixture fail.
it.each([
  ['products', { products: {} }, 'products'],
  ['batches', { batches: [null] }, 'batches'],
  ['orders', { orders: ['row'] }, 'orders'],
  ['lines', { lines: [{ ...makeLine('l', 'o', 'p', 1, 1), productId: false }] }, 'productId'],
  ['adjustments', { adjustments: [{ ...makeAdjustment('a', 'p', -1), qtyBase: 0.5 }] }, 'qtyBase'],
  ['sessions', { sessions: [{ ...makeSession('s'), closedAt: '2026-02-30T10:00:00Z', status: 'closed' }] }, 'closedAt'],
  ['settings', { settings: [{ key: 'x', value: {} }] }, 'value'],
  ['summary', { sessions: [{ ...makeSession('s'), summary: { revenueFen: '1' } }] }, 'summary'],
  ['unsafe money', { products: [makeProduct('p', { priceList: Number.MAX_SAFE_INTEGER + 1 })] }, 'priceList'],
  ['extra report numeric', { sessions: [{ ...makeSession('s'), summary: { orderCount: 0, lineCount: 0, revenueFen: 0, cashFen: 0, wechatFen: 0, alipayFen: 0, costFen: 0, grossFen: 0, discountFen: 0, giftCostFen: 0, giftQty: 0, uncoveredQty: 'invalid' } }] }, 'uncoveredQty'],
  ['bad date', { batches: [makeBatch('b', 'p', 1, 1, '2026-02-29')] }, 'receivedAt']
])('parse refuses %s with a useful field error', (_name, data, field) => {
  expect(() => parseBackup(raw(data))).toThrow(new RegExp(`${field}.*本机原数据已保留`));
});

it.each([
  ['products', 'priceList', { products: [makeProduct('p', { priceList: 123456789 })] }],
  ['batches', 'unitCostFen', { batches: [makeBatch('b', 'p', 1, 123456789)] }],
  ['lines', 'amountFen', { lines: [makeLine('l', 'o', 'p', 1, 123456789)] }]
])('raw JSON 1e999 cannot poison %s.%s', (table, field, data) => {
  const text = raw(data).replace(`"${field}":123456789`, `"${field}":1e999`);
  expect(JSON.parse(text).data[table][0][field]).toBe(Infinity);
  expect(() => parseBackup(text)).toThrow(new RegExp(`${table}.*${field}.*本机原数据已保留`));
});

it.each(['{', '{}', '[]', 'null'])( 'invalid JSON/envelope %s reports preservation of local data', (text) => {
  expect(() => parseBackup(text)).toThrow(/本机原数据已保留/);
});

it('direct typed import cannot bypass validation and leaves all tables and control metadata exact', async () => {
  await db.products.put(makeProduct('original'));
  await db.outbox.put({ id: 'product:original', recordId: 'original', kind: 'product', op: 'upsert', queuedAt: 1 });
  await db.syncMeta.put({ key: 'state', generation: 7, paused: true, maintenance: false } as never);
  const before = await Promise.all(db.tables.map((table) => table.toArray()));
  const invalid = JSON.parse(raw({ products: [makeProduct('would-add')], sessions: [{ ...makeSession('s'), status: 'mystery' }] })) as BackupFile;
  await expect(importMerge(invalid)).rejects.toThrow(/sessions.*status.*本机原数据已保留/);
  expect(await Promise.all(db.tables.map((table) => table.toArray()))).toEqual(before);
});

it.each([
  ['opening cost', { batches: [{ ...makeBatch('b', 'p', 1, 10), origin: 'opening' }] }, 'unitCostFen'],
  ['opening qty', { batches: [{ ...makeBatch('b', 'p', 0, 0), origin: 'opening' }] }, 'qtyBase'],
  ['optional numeric', { lines: [{ ...makeLine('l', 'o', 'p', 1, 10), qty: Infinity }] }, 'qty']
])('refuses invalid %s without normalizing it', (_name, data, field) => {
  expect(() => parseBackup(raw(data))).toThrow(new RegExp(`${field}.*本机原数据已保留`));
});

it('preserves unknown envelope and collection metadata fields', () => {
  const input = JSON.parse(raw({ futureCollection: [{ retained: true }] }));
  input.futureMetadata = { retained: 'value' };
  expect(parseBackup(JSON.stringify(input))).toEqual(input);
});

it.each(['2026-02-30T10:00:00Z', '2026-04-31T10:00:00+08:00', '2026-13-01T10:00:00Z',
  '2026-01-01T24:00:00Z', '2026-01-01T10:60:00Z', '2026-01-01T10:00:00+24:00'])('strict calendar rejects %s', (closedAt) => {
  expect(() => parseBackup(raw({ sessions: [makeSession('s', { status: 'closed', closedAt })] }))).toThrow(/closedAt/);
});

it.each(['2024-02-29T10:00:00Z', '2026-11-01T10:00:00', '2026-11-01T10:00:00+08:00'])('valid historical timestamp %s is preserved', (closedAt) => {
  expect(parseBackup(raw({ sessions: [makeSession('s', { status: 'closed', closedAt })] })).data.sessions[0].closedAt).toBe(closedAt);
});

it('finite fractional sortOrder round-trips export, import and direct restore without truncation', async () => {
  const fractional = makeProduct('fractional', { sortOrder: -0.25 });
  await db.products.put(fractional);
  const exported = await exportBackup(DEVICE);
  const parsed = parseBackup(JSON.stringify(exported));
  expect(parsed.data.products[0].sortOrder).toBe(-0.25);
  await resetDb();
  await importMerge(parsed);
  expect((await db.products.get('fractional'))?.sortOrder).toBe(-0.25);
  await restoreLocalBackup(parsed);
  expect((await db.products.get('fractional'))?.sortOrder).toBe(-0.25);
});

it('nonfinite and unsafe-magnitude sortOrder reject', () => {
  expect(() => parseBackup(raw({ products: [makeProduct('infinite', { sortOrder: Infinity })] }))).toThrow(/sortOrder/);
  expect(() => parseBackup(raw({ products: [makeProduct('unsafe', { sortOrder: Number.MAX_SAFE_INTEGER + 1 })] }))).toThrow(/sortOrder/);
});

it('safe integer boundaries and omitted legacy display qty survive without filling fields', () => {
  const line = JSON.parse(JSON.stringify(makeLine('l', 'o', 'p', 1, 10)));
  delete line.qty;
  const parsed = parseBackup(raw({ products: [makeProduct('p', { priceList: Number.MAX_SAFE_INTEGER, sortOrder: -Number.MAX_SAFE_INTEGER })],
    orders: [makeOrder('o', 10)], lines: [line] }));
  expect(parsed.data.products[0].priceList).toBe(Number.MAX_SAFE_INTEGER);
  expect(parsed.data.products[0].sortOrder).toBe(-Number.MAX_SAFE_INTEGER);
  expect(parsed.data.lines[0]).toEqual(line);
  expect(parsed.data.lines[0]).not.toHaveProperty('qty');
});

it('valid legacy fields, signed values, future non-session enums and extra fields survive parse and import', async () => {
  const product = { ...makeProduct('p', { priceList: -10 }), future: { keep: true } };
  const batch = { ...makeBatch('b', 'p', 2, 0), origin: 'future-origin' };
  const order = { ...makeOrder('o', 10), payMethod: 'future-pay' };
  const line = makeLine('l', 'o', 'p', 1, 10);
  const adjustment = { ...makeAdjustment('a', 'p', -2), type: 'future-adjustment' };
  const session = JSON.parse(JSON.stringify(makeSession('s')));
  delete session.patchedCount;
  const parsed = parseBackup(raw({ products: [product], batches: [batch], orders: [order], lines: [line],
    adjustments: [adjustment], sessions: [session] }));
  expect(parsed.data.products[0]).toEqual(product);
  await importMerge(parsed);
  const exported = await exportBackup(DEVICE);
  expect(exported.data.products).toEqual([product]);
  expect(exported.data.batches).toEqual([batch]);
  expect(exported.data.orders).toEqual([order]);
  expect(exported.data.lines).toEqual([line]);
  expect(exported.data.adjustments).toEqual([adjustment]);
  expect(exported.data.sessions).toEqual([session]);
});
