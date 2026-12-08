import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { seedIfEmpty } from '../src/db/seed';
import { __setSyncControlForTest, assertWritable, readSyncControl, runMaintenance } from '../src/db/syncControl';
import type { SyncControlRow } from '../src/db/syncTypes';
import { makeProduct, resetDb } from './helpers';

// Capture every main store (including settings/outbox and control state), not just row counts.
async function allRows() {
  return Object.fromEntries(await Promise.all(db.tables.map(async (table) => [table.name, await table.toArray()])));
}

beforeEach(async () => {
  __setSyncControlForTest(undefined);
  await resetDb();
});
afterEach(() => { __setSyncControlForTest(undefined); });

const SAMPLE_IDS = ['sample-1', 'sample-2', 'sample-3', 'sample-4', 'sample-5', 'sample-6', 'sample-7', 'sample-8'];

async function withMaintenanceAfterPrecheck(
  check: (seeding: Promise<{ value: boolean } | { error: unknown }>) => Promise<void>,
  skipReadHook = false
) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const active = new Promise<void>((resolve) => { entered = resolve; });
  let maintenance: Promise<void> | undefined;
  let cancelTransactionGate!: () => void;
  const cancelled = new Promise<void>((resolve) => { cancelTransactionGate = resolve; });
  let reads = 0;
  let queued = false;
  const interleave = (row: SyncControlRow) => {
    reads += 1;
    // Queue after seed's second external precheck; queuing from its first read can
    // let maintenance acquire before the final pre-transaction check completes.
    if (!queued && !skipReadHook && reads === 2) {
      queued = true;
      maintenance = Dexie.ignoreTransaction(() => runMaintenance('interleaved', async () => {
        entered();
        await held;
      }));
    }
    return row;
  };
  db.syncMeta.hook('reading', interleave);
  const realTransaction = db.transaction.bind(db);
  // Delay only the seed RW transaction until runMaintenance's callback confirms acquisition.
  // SyncCoordinator uses a single-table overload, so its actual control transactions run normally.
  const transactionGate = vi.spyOn(db, 'transaction').mockImplementation((...args: Parameters<typeof db.transaction>) => {
    if (args[0] === 'rw' && Array.isArray(args[1]) && args[1].includes(db.products)) {
      return Dexie.Promise.resolve(Promise.race([active, cancelled])).then(() => realTransaction(...args));
    }
    return realTransaction(...args);
  });
  const seeding = seedIfEmpty().then((value) => ({ value }), (error: unknown) => ({ error }));
  let timeout!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('maintenance acquisition read timed out')), 250);
  });
  try {
    await Promise.race([
      active,
      deadline,
      seeding.then(() => { throw new Error('seed settled before maintenance acquisition'); })
    ]);
    await check(seeding);
  } finally {
    clearTimeout(timeout);
    release();
    cancelTransactionGate();
    db.syncMeta.hook('reading').unsubscribe(interleave);
    transactionGate.mockRestore();
    if (maintenance) await maintenance;
    await seeding;
  }
}

describe('sample seed maintenance boundary', () => {
  it('real maintenance rejects seed with SYNC_MAINTENANCE and leaves all stores unchanged', async () => {
    await db.settings.put({ key: 'deviceId', value: 'seed-device' });
    await db.outbox.put({ id: 'product:existing', kind: 'product', recordId: 'existing', op: 'delete', queuedAt: 1 });
    const before = await allRows();
    await expect(runMaintenance('fixture', async () => {
      expect(await readSyncControl()).toMatchObject({ maintenance: true, paused: true, reason: 'fixture' });
      await expect(assertWritable()).rejects.toMatchObject({ code: 'SYNC_MAINTENANCE' });
      const during = await allRows();
      try {
        await seedIfEmpty();
      } finally {
        expect(await allRows()).toEqual(during);
      }
    })).rejects.toMatchObject({ code: 'SYNC_MAINTENANCE' });
    const after = await allRows();
    expect({ ...after, syncMeta: before.syncMeta }).toEqual(before);
    expect(await readSyncControl()).toMatchObject({ maintenance: false, paused: true, ownerId: null });
    // Maintenance release leaves sync paused, but local seed is writable again.
    expect(await seedIfEmpty()).toBe(true);
    expect((await db.products.toArray()).map((row) => row.id)).toEqual(SAMPLE_IDS);
    expect(await db.outbox.count()).toBe(9);
    const planted = await allRows();
    expect(await seedIfEmpty()).toBe(false);
    expect(await allRows()).toEqual(planted);
  });

  it('maintenance acquired after the precheck still blocks the seed commit transaction', async () => {
    // Persist a real control row, then queue maintenance from the precheck's actual read.
    await runMaintenance('initialize', async () => {});
    const before = await allRows();
    await withMaintenanceAfterPrecheck(async (seeding) => {
      expect(await seeding).toMatchObject({ error: { code: 'SYNC_MAINTENANCE' } });
      expect(await readSyncControl()).toMatchObject({ maintenance: true, reason: 'interleaved' });
      const after = await allRows();
      expect({ ...after, syncMeta: before.syncMeta }).toEqual(before);
    });
  });

  it('interleaving harness exits and cleans up when the acquisition read hook never runs', async () => {
    await runMaintenance('initialize', async () => {});
    const control = await readSyncControl();
    const subscribers = db.syncMeta.hook('reading').subscribers.length;
    await expect(withMaintenanceAfterPrecheck(async () => {
      throw new Error('must not reach checks without maintenance');
    }, true)).rejects.toThrow('maintenance acquisition read timed out');
    expect(db.syncMeta.hook('reading').subscribers).toHaveLength(subscribers);
    expect(await readSyncControl()).toEqual(control);
    // A fresh real maintenance lease succeeds: no owner or heartbeat leaked.
    await runMaintenance('after missing hook', async () => {
      expect(await readSyncControl()).toMatchObject({ maintenance: true, reason: 'after missing hook' });
    });
    expect(await readSyncControl()).toMatchObject({ maintenance: false, ownerId: null });
  }, 500);

  it('normal concurrent StrictMode starts commit fixed products and one outbox row per product once', async () => {
    expect((await Promise.all([seedIfEmpty(), seedIfEmpty()])).sort()).toEqual([false, true]);
    const products = await db.products.toArray();
    expect(products.map((row) => row.id)).toEqual(SAMPLE_IDS);
    expect(products.every((row) => row.sample && row.negotiable && !row.archived)).toBe(true);
    expect(await db.settings.toArray()).toEqual([{ key: 'seeded', value: 'yes' }]);
    const outbox = await db.outbox.toArray();
    expect(outbox.map((row) => ({ id: row.id, kind: row.kind, recordId: row.recordId, op: row.op })))
      .toEqual(SAMPLE_IDS.map((id) => ({ id: `product:${id}`, kind: 'product', recordId: id, op: 'upsert' })));
    const before = await allRows();
    expect(await seedIfEmpty()).toBe(false);
    expect(await allRows()).toEqual(before);
  });

  it('already seeded empty database stays empty without changing any store', async () => {
    await db.settings.put({ key: 'seeded', value: 'yes' });
    const before = await allRows();
    expect(await seedIfEmpty()).toBe(false);
    expect(await allRows()).toEqual(before);
  });

  it('nonempty products only mark seeded and preserve existing products and outbox', async () => {
    const existing = makeProduct('own-product');
    await db.products.put(existing);
    expect(await seedIfEmpty()).toBe(false);
    expect(await db.products.toArray()).toEqual([existing]);
    expect(await db.settings.toArray()).toEqual([{ key: 'seeded', value: 'yes' }]);
    expect(await db.outbox.toArray()).toEqual([]);
    const before = await allRows();
    expect(await seedIfEmpty()).toBe(false);
    expect(await allRows()).toEqual(before);
  });

  it('outbox write failure rolls back sample products and seeded marker together', async () => {
    await db.settings.put({ key: 'deviceId', value: 'seed-device' });
    const before = await allRows();
    const fail = () => { throw new Error('seed outbox quota failure'); };
    db.outbox.hook('creating', fail);
    try {
      await expect(seedIfEmpty()).rejects.toThrow('seed outbox quota failure');
    } finally {
      db.outbox.hook('creating').unsubscribe(fail);
    }
    expect(await allRows()).toEqual(before);
    expect(await seedIfEmpty()).toBe(true);
    expect(await db.products.count()).toBe(8);
    expect(await db.outbox.count()).toBe(8);
  });
});
