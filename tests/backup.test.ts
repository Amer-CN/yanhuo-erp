import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backupDb,
  abandonSnapshot,
  createSnapshot,
  listSnapshots,
  markSnapshotCommitted,
  pruneSnapshots,
  restoreSnapshot,
  snapshotBeforeOpen,
  snapshotForMigrationExport
} from '../src/db/backup';
import { db } from '../src/db/db';
import { migrateSessions } from '../src/db/repo';
import { makeAdjustment, makeBatch, makeLine, makeSession } from './helpers';
import type { BackupFile } from '../src/db/merge';
import {
  EMPTY_DATA,
  SESSIONS_MIGRATED_VALUE,
  SETTING_KEYS,
  type AppData,
  type Product,
  type SalesOrder
} from '../src/db/types';

const T = '2026-11-08T10:00:00.000Z';

function product(id: string, name: string): Product {
  return {
    id,
    name,
    category: '炮',
    unitBase: '个',
    boxQty: 10,
    priceList: 100,
    negotiable: true,
    archived: false,
    sortOrder: 0,
    createdAt: T,
    updatedAt: T
  };
}

function order(id: string, totalFen: number): SalesOrder {
  return {
    id,
    deviceId: 'dev-test',
    operator: '我',
    createdAt: T,
    payMethod: 'cash',
    totalFen
  };
}

function emptyFile(): BackupFile {
  return {
    app: 'yanhuo-erp',
    version: 2,
    exportedAt: T,
    deviceId: 'dev-test',
    data: structuredClone(EMPTY_DATA)
  };
}

/** 手工造一个 v2 主库（没有 sessions 表），模拟老版本设备升级前的数据 */
function createV2Database(nativeVersion = 2): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('yanhuo-erp', nativeVersion);
    req.onupgradeneeded = () => {
      const idb = req.result;
      idb.createObjectStore('products', { keyPath: 'id' });
      idb.createObjectStore('batches', { keyPath: 'id' });
      idb.createObjectStore('orders', { keyPath: 'id' });
      idb.createObjectStore('lines', { keyPath: 'id' });
      idb.createObjectStore('adjustments', { keyPath: 'id' });
      idb.createObjectStore('settings', { keyPath: 'key' });
      idb.createObjectStore('outbox', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const idb = req.result;
      const tx = idb.transaction(['products', 'orders', 'settings'], 'readwrite');
      tx.objectStore('products').put(product('p-v2', '旧货'));
      tx.objectStore('orders').put(order('o-v2', 700));
      tx.objectStore('settings').put({ key: 'deviceId', value: 'dev-v2' });
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

/** v7 schema from db.ts history: Dexie 7 is native70; syncMeta arrives in v8/native80. */
function createNativeDatabase(nativeVersion: number, data: AppData): Promise<void> {
  const stores: Record<string, { keyPath: string; indexes: (string | string[])[]; autoIncrement?: boolean }> = {
    products: { keyPath: 'id', indexes: ['category', 'name', 'archived', 'sortOrder'] },
    batches: { keyPath: 'id', indexes: ['productId', 'receivedAt', 'expiryDate'] },
    orders: { keyPath: 'id', indexes: ['createdAt', 'deviceId', 'payMethod', 'voided', 'sessionId'] },
    lines: { keyPath: 'id', indexes: ['orderId', 'productId'] },
    adjustments: { keyPath: 'id', indexes: ['productId', 'createdAt'] },
    settings: { keyPath: 'key', indexes: [] },
    outbox: { keyPath: 'id', indexes: ['queuedAt'] },
    sessions: { keyPath: 'id', indexes: ['status', 'startedAt', 'closedAt', 'deviceId'] },
    conflicts: { keyPath: 'id', autoIncrement: true, indexes: ['at', 'kind', 'recordId', ['kind', 'recordId']] },
    remotePendingLines: { keyPath: 'id', indexes: ['orderId', 'receivedAt'] },
    remoteOrderUndo: { keyPath: 'orderId', indexes: ['capturedAt'] },
    ...(nativeVersion >= 80 ? { syncMeta: { keyPath: 'key', indexes: [] } } : {})
  };
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('yanhuo-erp', nativeVersion);
    req.onupgradeneeded = () => {
      for (const [name, { keyPath, autoIncrement, indexes }] of Object.entries(stores)) {
        const store = req.result.createObjectStore(name, { keyPath, autoIncrement });
        for (const index of indexes) {
          store.createIndex(Array.isArray(index) ? '[kind+recordId]' : index, index);
        }
      }
    };
    req.onsuccess = () => {
      const idb = req.result;
      const tx = idb.transaction(Object.keys(data), 'readwrite');
      for (const [name, rows] of Object.entries(data)) {
        for (const row of rows) tx.objectStore(name).put(row);
      }
      tx.oncomplete = () => { idb.close(); resolve(); };
      tx.onabort = () => { idb.close(); reject(tx.error); };
    };
    req.onerror = () => reject(req.error);
  });
}

function migratedData(): AppData {
  return {
    products: [product('p-v7', '原始 v7 商品')],
    batches: [makeBatch('b-v7', 'p-v7', 19, 73)],
    orders: [{ ...order('o-v7', 14638), sessionId: 's-v7', note: '原始订单' }],
    lines: [makeLine('l-v7', 'o-v7', 'p-v7', 2, 14638)],
    adjustments: [makeAdjustment('a-v7', 'p-v7', -1)],
    sessions: [makeSession('s-v7', { note: '原始场次' })],
    settings: [{ key: 'deviceId', value: 'dev-v7' }, { key: 'sessionsMigrated', value: '1' }]
  };
}

beforeEach(async () => {
  await db.open();
  await Promise.all([
    db.products.clear(),
    db.batches.clear(),
    db.orders.clear(),
    db.lines.clear(),
    db.adjustments.clear(),
    db.sessions.clear(),
    db.settings.clear(),
    db.outbox.clear()
  ]);
  await backupDb.snapshots.clear();
});

describe('本地备份', () => {
  it('快照 → 清库 → 恢复后订单数/销售额/商品数一致', async () => {
    await db.products.bulkPut([product('p1', '大地红'), product('p2', '二踢脚')]);
    await db.orders.bulkPut([order('o1', 1000), order('o2', 2000)]);

    const snap = await createSnapshot('manual');
    expect(snap.id).toBeTypeOf('number');
    expect(snap.schemaVersion).toBe(db.verno);
    expect(snap.file.data.orders).toHaveLength(2);

    await Promise.all([
      db.products.clear(),
      db.orders.clear(),
      db.lines.clear(),
      db.settings.clear()
    ]);
    expect(await db.orders.count()).toBe(0);
    expect(await db.products.count()).toBe(0);

    await restoreSnapshot(snap.id as number);

    const restoredOrders = await db.orders.toArray();
    expect(restoredOrders).toHaveLength(2);
    expect(restoredOrders.reduce((sum, o) => sum + o.totalFen, 0)).toBe(3000);
    expect(await db.products.count()).toBe(2);
  });

  it('快照记录 reason/deviceId，列表按时间倒序', async () => {
    const first = await createSnapshot('close');
    const second = await createSnapshot('manual');
    expect(first.reason).toBe('close');
    expect(second.reason).toBe('manual');
    expect(second.deviceId).toBe(first.deviceId);

    const list = await listSnapshots();
    expect(list.length).toBeGreaterThanOrEqual(1);
    // 同一天只保留最新一份，倒序列表第一条必须是刚写入的
    expect(list[0].id).toBe(second.id);
  });

  it('设备时间回拨时刚保存的恢复前安全快照不会被日期清理删掉', async () => {
    for (const day of ['2099-01-01', '2099-01-02', '2099-01-03']) {
      await backupDb.snapshots.add({ at: `${day}T10:00:00.000Z`, reason: 'manual',
        schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    }
    const safe = await createSnapshot('pre-recovery', emptyFile());
    expect(await backupDb.snapshots.get(safe.id!)).toBeTruthy();
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(safe.id!)).toBeTruthy();
  });

  it('prune 只保留最近 3 个日期 + 1 份 pre-migrate（≤4 条）', async () => {
    const days = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'];
    for (const day of days) {
      await backupDb.snapshots.add({
        at: `${day}T10:00:00.000Z`,
        reason: 'manual',
        schemaVersion: db.verno,
        deviceId: 'dev-test',
        file: emptyFile()
      });
    }
    await backupDb.snapshots.add({
      at: '2026-10-01T10:00:00.000Z',
      reason: 'pre-migrate',
      schemaVersion: db.verno,
      deviceId: 'dev-test',
      file: emptyFile()
    });

    const removed = await pruneSnapshots();
    const left = await listSnapshots();
    expect(removed).toBe(2);
    expect(left).toHaveLength(4);
    expect(left.map((row) => row.at.slice(0, 10)).sort()).toEqual([
      '2026-10-01',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05'
    ]);
  });

  it('prune retains the newest pre-merge snapshot for persistent undo', async () => {
    for (const day of ['2099-02-01', '2099-02-02', '2099-02-03', '2099-02-04']) {
      await backupDb.snapshots.add({ at: `${day}T10:00:00.000Z`, reason: 'manual',
        schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    }
    const safe = await createSnapshot('pre-merge', emptyFile());
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(safe.id!)).toBeTruthy();
  });

  it('retains the newest pre-merge by save order even when the device clock moves backwards', async () => {
    for (const day of ['2099-03-01', '2099-03-02', '2099-03-03']) {
      await backupDb.snapshots.add({ at: `${day}T10:00:00.000Z`, reason: 'manual',
        schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    }
    const older = await backupDb.snapshots.add({ at: '2099-04-01T10:00:00.000Z', reason: 'pre-merge',
      schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    const newer = await backupDb.snapshots.add({ at: '2026-01-01T10:00:00.000Z', reason: 'pre-merge',
      schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(newer)).toBeTruthy();
    expect(newer).toBeGreaterThan(older);
  });

  it('can create a pre-merge snapshot without pruning the previous undo point', async () => {
    const previous = await createSnapshot('pre-merge', emptyFile());
    for (const day of ['2099-05-01', '2099-05-02', '2099-05-03']) {
      await backupDb.snapshots.add({ at: `${day}T10:00:00.000Z`, reason: 'manual',
        schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    }
    await createSnapshot('pre-merge', emptyFile(), false);
    expect(await backupDb.snapshots.get(previous.id!)).toBeTruthy();
  });

  it('prune retains the snapshot referenced by the local undo pointer', async () => {
    const pointed = await createSnapshot('pre-merge', emptyFile());
    await db.settings.put({ key: 'mergeUndoSnapshotId', value: String(pointed.id) });
    for (const day of ['2099-06-01', '2099-06-02', '2099-06-03']) {
      await backupDb.snapshots.add({ at: `${day}T10:00:00.000Z`, reason: 'manual',
        schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    }
    await createSnapshot('pre-merge', emptyFile(), false);
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(pointed.id!)).toBeTruthy();
  });

  it('prune retains an actively reserved pending snapshot before the merge commits', async () => {
    const pending = await createSnapshot('pre-merge', emptyFile(), false);
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(pending.id!)).toMatchObject({ pending: true });
  });

  it('prune removes a pending snapshot only after it is explicitly abandoned', async () => {
    const pending = await createSnapshot('pre-merge', emptyFile(), false);
    await abandonSnapshot(pending.id!, pending.reservationToken!);
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(pending.id!)).toBeUndefined();
  });

  it('prune removes a pending snapshot after its reservation expires', async () => {
    const pending = await createSnapshot('pre-merge', emptyFile(), false);
    await backupDb.snapshots.update(pending.id!, { reservationExpiresAt: Date.now() - 1 });
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(pending.id!)).toBeUndefined();
  });

  it('prune conservatively retains pending snapshots while the main database is closed', async () => {
    const pending = await createSnapshot('pre-merge', emptyFile(), false);
    await db.close();
    try {
      await pruneSnapshots();
      expect(await backupDb.snapshots.get(pending.id!)).toBeTruthy();
    } finally {
      await db.open();
    }
  });

  it('committing a reserved snapshot clears its pending state and survives pruning', async () => {
    const pending = await createSnapshot('pre-merge', emptyFile(), false);
    await markSnapshotCommitted(pending.id!, pending.reservationToken!);
    await pruneSnapshots();
    expect(await backupDb.snapshots.get(pending.id!)).toMatchObject({ pending: false });
  });

  it('rejects committing or abandoning a reservation owned by another tab', async () => {
    const pending = await createSnapshot('pre-merge', emptyFile(), false);
    await expect(markSnapshotCommitted(pending.id!, 'wrong-token')).rejects.toThrow(/预留|不属于/);
    await expect(abandonSnapshot(pending.id!, 'wrong-token')).rejects.toThrow(/预留|不属于/);
    expect(await backupDb.snapshots.get(pending.id!)).toMatchObject({ pending: true });
  });

  it('restoring a snapshot clears the local merge undo pointer atomically', async () => {
    await db.settings.put({ key: 'mergeUndoSnapshotId', value: '99' });
    const snapshot = await createSnapshot('manual');
    await db.settings.put({ key: 'mergeUndoSnapshotId', value: '100' });
    await restoreSnapshot(snapshot.id as number);
    expect(await db.settings.get('mergeUndoSnapshotId')).toBeUndefined();
  });

  it('Dexie v5 库即使已有迁移标记也会在升级到 v8 前保留整单快照', async () => {
    await db.close();
    await db.delete();
    await backupDb.snapshots.clear();

    const old = new Dexie('yanhuo-erp');
    old.version(5).stores({
      products: 'id, category, name, archived, sortOrder',
      batches: 'id, productId, receivedAt, expiryDate',
      orders: 'id, createdAt, deviceId, payMethod, voided, sessionId',
      lines: 'id, orderId, productId',
      adjustments: 'id, productId, createdAt',
      settings: 'key',
      outbox: 'id, queuedAt',
      sessions: 'id, status, startedAt, closedAt, deviceId',
      conflicts: '++id, at, kind, recordId, [kind+recordId]'
    });
    const original = { ...order('o-v5', 700), sessionId: 's-v5' };
    const line = makeLine('l-v5', original.id, 'p-v5', 2, 700);
    await old.open();
    try {
      expect(old.backendDB().version).toBe(50);
      await old.table('settings').put({ key: SETTING_KEYS.sessionsMigrated, value: SESSIONS_MIGRATED_VALUE });
      await old.table('products').put(product('p-v5', '旧商品'));
      await old.table('sessions').put(makeSession('s-v5', { deviceId: original.deviceId }));
      await old.table('orders').put(original);
      await old.table('lines').put(line);
    } finally {
      old.close();
    }

    const before = await snapshotBeforeOpen();
    expect(before.version).toBe(50);
    expect(before.snapshotId).toBeTypeOf('number');
    const snapshot = await backupDb.snapshots.get(before.snapshotId!);
    expect(snapshot?.reason).toBe('pre-migrate');
    expect(snapshot?.file.data.orders).toEqual([original]);
    expect(snapshot?.file.data.lines).toEqual([line]);

    await db.open();
    expect(db.verno).toBe(8);
    expect(db.backendDB().version).toBe(80);
    expect((await db.orders.get('o-v5'))?.totalFen).toBe(700);
    expect(await db.lines.get('l-v5')).toEqual(line);
  });

  it.each([undefined, ''])('迁移标记不遮蔽旧订单的空场次 %j：先快照，再实际迁移', async (sessionId) => {
    await db.settings.put({ key: SETTING_KEYS.sessionsMigrated, value: SESSIONS_MIGRATED_VALUE });
    const original = order('o-reappeared', 525);
    if (sessionId !== undefined) original.sessionId = sessionId;
    await db.orders.put(original);
    await db.close();

    const before = await snapshotBeforeOpen();
    const snapshot = before.snapshotId === undefined
      ? undefined
      : await backupDb.snapshots.get(before.snapshotId);
    await db.open();
    expect(await migrateSessions()).toBe(1);
    expect((await db.orders.get('o-reappeared'))?.sessionId).toBeTypeOf('string');
    expect(before.snapshotId, 'the sessionless order was migrated without a pre-migrate snapshot').toBeTypeOf('number');
    expect(snapshot?.file.data.orders).toEqual([original]);
  });

  it('设备时钟回拨不会把刚落盘的迁移前快照裁掉', async () => {
    for (const [day, reason] of [
      ['2099-02-01', 'pre-migrate'], ['2099-02-02', 'manual'], ['2099-02-03', 'manual']
    ] as const) {
      await backupDb.snapshots.add({ at: `${day}T00:00:00Z`, reason,
        schemaVersion: db.verno, deviceId: 'dev-test', file: emptyFile() });
    }
    const original = order('o-before-clock-change', 375);
    await db.orders.put(original);
    db.close();
    const before = await snapshotBeforeOpen();
    expect(before.snapshotId).toBeTypeOf('number');
    const saved = await backupDb.snapshots.get(before.snapshotId!);
    expect(saved?.file.data.orders).toEqual([original]);
  });

  it('本次迁移快照写入失败时不会把之前的手动备份当作错误恢复点', async () => {
    const older = await createSnapshot('manual', emptyFile(), false);
    await createSnapshot('pre-merge', emptyFile(), false); // 另一标签页的预留点同样不能替代本次迁移保护
    expect(await snapshotForMigrationExport(undefined)).toBeUndefined();
    expect(await snapshotForMigrationExport(older.id)).toBeUndefined();
    expect(await backupDb.snapshots.get(older.id!)).toMatchObject({ reason: 'manual' });
  });

  it('迁移快照编号失效时仍不冒用其他备份', async () => {
    await createSnapshot('manual', emptyFile(), false);
    expect(await snapshotForMigrationExport(999)).toBeUndefined();
  });

  it('另一连接在读取主单时提交整单，迁移前快照不会混入它的孤立明细', async () => {
    const original = order('old', 350);
    await db.orders.put(original);
    const writer = db.backendDB();
    const incoming = { ...order('new', 725), sessionId: 'already-grouped' };
    const line = makeLine('new-line', incoming.id, 'p1', 1, 725);
    let committed: Promise<void> | undefined;
    const getAll = IDBObjectStore.prototype.getAll;
    const instrument = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = getAll.apply(this, args);
      if (!committed && this.transaction.db.name === db.name && this.name === 'orders') {
        const write = writer.transaction(['orders', 'lines'], 'readwrite');
        write.objectStore('orders').put(incoming);
        write.objectStore('lines').put(line);
        committed = new Promise<void>((resolve, reject) => {
          write.oncomplete = () => resolve();
          write.onabort = () => reject(write.error);
        });
      }
      return request;
    });
    try {
      const { snapshotId } = await snapshotBeforeOpen();
      expect(committed).toBeDefined();
      await committed;
      expect(await db.orders.get(incoming.id)).toEqual(incoming);
      expect(await db.lines.get(line.id)).toEqual(line);
      const saved = await backupDb.snapshots.get(snapshotId!);
      expect(saved?.file.data.orders).toEqual([original]);
      expect(saved?.file.data.lines).toEqual([]);
    } finally {
      instrument.mockRestore();
    }
  });

  it('当前 v8 的迁移标记和完整场次订单走快路径，不重复保存快照', async () => {
    await db.settings.put({ key: SETTING_KEYS.sessionsMigrated, value: SESSIONS_MIGRATED_VALUE });
    await db.sessions.put(makeSession('s-current'));
    await db.orders.put({ ...order('o-current', 700), sessionId: 's-current' });

    const before = await snapshotBeforeOpen();
    expect(before.snapshotId).toBeUndefined();
    expect(await backupDb.snapshots.count()).toBe(0);
  });

  it('native70/Dexie7 已迁移数据在升级前保留完整原始快照与原生版号', async () => {
    await db.delete();
    const data = migratedData();
    await createNativeDatabase(70, data);

    try {
      const before = await snapshotBeforeOpen();
      expect(before).toMatchObject({ created: false, version: 70 });
      expect(before.snapshotId).toBeTypeOf('number');
      const rows = await listSnapshots();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: before.snapshotId, reason: 'pre-migrate', schemaVersion: 70, deviceId: 'dev-v7',
        file: { app: 'yanhuo-erp', version: 2, deviceId: 'dev-v7' }
      });
      expect(rows[0].file.data).toEqual(data);
      expect(rows[0].file.exportedAt).toBe(rows[0].at);
    } finally {
      await db.open();
    }
    expect(db.backendDB().version).toBe(80);
    expect(await db.orders.get('o-v7')).toEqual(data.orders[0]);
  });

  it.each([80, 90])('native%i 已迁移数据库不生成升级快照', async (nativeVersion) => {
    await db.delete();
    await createNativeDatabase(nativeVersion, migratedData());
    try {
      expect(await snapshotBeforeOpen()).toEqual({ created: false, version: nativeVersion });
      expect(await listSnapshots()).toEqual([]);
    } finally {
      await db.open();
    }
  });

  it('native80 仍需绑定场次时保留迁移 fallback 快照', async () => {
    await db.delete();
    const data = migratedData();
    delete data.orders[0].sessionId;
    data.sessions = [];
    data.settings = [{ key: 'deviceId', value: 'dev-v7' }];
    await createNativeDatabase(80, data);
    try {
      const result = await snapshotBeforeOpen();
      expect(result).toMatchObject({ created: false, version: 80 });
      expect(result.snapshotId).toBeTypeOf('number');
      const row = await backupDb.snapshots.get(result.snapshotId!);
      expect(row?.schemaVersion).toBe(80);
      expect(row?.file.data).toEqual(data);
    } finally {
      await db.open();
    }
  });

  it.each([2, 20])('v2 数据（native%i，无 sessions）：首次打开前生成 pre-migrate 快照', async (nativeVersion) => {
    await db.close();
    await db.delete();
    await backupDb.snapshots.clear();
    await createV2Database(nativeVersion);

    const before = await snapshotBeforeOpen();
    expect(before.created).toBe(false);
    expect(before.version).toBe(nativeVersion);
    expect(before.snapshotId).toBeTypeOf('number');

    const pre = (await listSnapshots()).find((s) => s.reason === 'pre-migrate');
    expect(pre).toBeTruthy();
    expect(pre?.schemaVersion).toBe(nativeVersion);
    expect(pre?.file.data.orders).toHaveLength(1);
    expect(pre?.file.data.orders[0].totalFen).toBe(700);
    expect(pre?.file.data.products).toHaveLength(1);
    expect(pre?.file.data.sessions).toEqual([]);

    // 恢复成当前 Dexie 版本，避免影响后续用例。
    await db.open();
  });
});
