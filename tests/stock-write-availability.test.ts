import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { createAdjustment, createBatch, createOpeningStock, deleteProduct } from '../src/db/repo';
import { DEVICE, makeAdjustment, makeProduct, resetDb } from './helpers';

beforeEach(resetDb);

describe('active-product legacy stock writes', () => {
  it('keeps delete as a no-op for a missing product that still has stock references', async () => {
    await db.adjustments.put(makeAdjustment('legacy-adjustment', 'missing-product', -1));

    await deleteProduct('missing-product');

    expect(await db.products.get('missing-product')).toBeUndefined();
    expect(await db.adjustments.get('legacy-adjustment')).toBeDefined();
    expect(await db.outbox.get('product:missing-product')).toBeUndefined();
  });

  it.each(['deleted', 'archived'] as const)('rejects stock writes after the product is %s', async (state) => {
    await db.products.put(makeProduct('p1'));
    if (state === 'deleted') await deleteProduct('p1');
    else await db.products.update('p1', { archived: true });

    const before = {
      products: await db.products.toArray(),
      batches: await db.batches.toArray(),
      adjustments: await db.adjustments.toArray(),
      outbox: await db.outbox.toArray()
    };

    await expect(createOpeningStock({ productId: 'p1', qtyBase: 3 }, DEVICE)).rejects.toMatchObject({
      name: 'RecordError',
      code: 'PRODUCT_NOT_FOUND'
    });
    await expect(createAdjustment({ productId: 'p1', qtyBase: -1, type: 'loss' }, DEVICE)).rejects.toMatchObject({
      name: 'RecordError',
      code: 'PRODUCT_NOT_FOUND'
    });
    await expect(createBatch({ productId: 'p1', qtyBase: 3, unitCostFen: 25 }, DEVICE)).rejects.toMatchObject({
      name: 'RecordError',
      code: 'PRODUCT_NOT_FOUND'
    });

    expect(await db.products.toArray()).toEqual(before.products);
    expect(await db.batches.toArray()).toEqual(before.batches);
    expect(await db.adjustments.toArray()).toEqual(before.adjustments);
    expect(await db.outbox.toArray()).toEqual(before.outbox);
  });

  it.each([
    ['purchase', () => createBatch({ productId: 'p1', qtyBase: 3, unitCostFen: 25 }, DEVICE)],
    ['carryover', () => createOpeningStock({ productId: 'p1', qtyBase: 3 }, DEVICE)],
    ['manual adjustment', () => createAdjustment({ productId: 'p1', qtyBase: -1, type: 'loss' }, DEVICE)]
  ])('rejects a %s queued behind an active product delete transaction', async (_label, write) => {
    await db.products.put(makeProduct('p1'));
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    const originalTransaction = db.transaction.bind(db);
    let held = false;
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const [mode, tables, scope] = args;
      const deleteStores =
        Array.isArray(tables) &&
        tables.includes(db.products) &&
        tables.includes(db.batches) &&
        tables.includes(db.lines) &&
        tables.includes(db.adjustments) &&
        tables.includes(db.outbox) &&
        tables.includes(db.syncMeta);
      if (!held && mode === 'rw' && deleteStores) {
        held = true;
        return Reflect.apply(originalTransaction, db, [
          mode,
          tables,
          async () => {
            await db.products.get('p1');
            enteredResolve();
            await Dexie.waitFor(released);
            return (scope as () => Promise<unknown>)();
          }
        ]);
      }
      return Reflect.apply(originalTransaction, db, args);
    }) as typeof db.transaction);

    const deleting = deleteProduct('p1');
    await entered;
    const writing = write();
    void writing.catch(() => {});
    releaseResolve();

    await deleting;
    await expect(writing).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    expect(await db.products.get('p1')).toBeUndefined();
    expect(await db.batches.count()).toBe(0);
    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.toArray()).toEqual([expect.objectContaining({ id: 'product:p1', op: 'delete' })]);
  });

  it('rechecks stock usage after the delete transaction acquisition window', async () => {
    await db.products.put(makeProduct('p1'));
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    const originalTransaction = db.transaction.bind(db);
    let held = false;
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const [mode, tables] = args;
      const deleteScope =
        mode === 'rw' &&
        Array.isArray(tables) &&
        tables.includes(db.products) &&
        tables.includes(db.outbox) &&
        tables.includes(db.syncMeta) &&
        (tables.includes(db.lines) || !tables.includes(db.adjustments));
      if (!held && deleteScope) {
        held = true;
        enteredResolve();
        return released.then(() => Reflect.apply(originalTransaction, db, args));
      }
      return Reflect.apply(originalTransaction, db, args);
    }) as typeof db.transaction);

    const deleting = deleteProduct('p1');
    void deleting.catch(() => {});
    await entered;
    const adjustment = await createAdjustment({ productId: 'p1', qtyBase: -1, type: 'loss' }, DEVICE);
    releaseResolve();

    await deleting;
    expect(await db.products.get('p1')).toMatchObject({ archived: true });
    expect(await db.adjustments.get(adjustment.id)).toMatchObject({ productId: 'p1', qtyBase: -1 });
    expect(await db.outbox.get(`adjustment:${adjustment.id}`)).toMatchObject({ op: 'upsert' });
    expect(await db.outbox.get('product:p1')).toMatchObject({ op: 'upsert' });
  });

  it('archives product when adjustment usage exists before deletion', async () => {
    await db.products.put(makeProduct('p1'));
    const adjustment = await createAdjustment({ productId: 'p1', qtyBase: -1, type: 'loss' }, DEVICE);

    await deleteProduct('p1');

    expect(await db.products.get('p1')).toMatchObject({ archived: true });
    expect(await db.adjustments.get(adjustment.id)).toMatchObject({ productId: 'p1', qtyBase: -1 });
    expect(await db.outbox.get(`adjustment:${adjustment.id}`)).toMatchObject({ op: 'upsert' });
    expect(await db.outbox.get('product:p1')).toMatchObject({ op: 'upsert' });
  });

  it.each([
    ['purchase', () => createBatch({ productId: 'p1', qtyBase: 4, unitCostFen: 25 }, DEVICE)],
    ['carryover', () => createOpeningStock({ productId: 'p1', qtyBase: 4 }, DEVICE)]
  ])(
    'serializes a %s transaction ahead of deletion and archives instead of orphaning its batch',
    async (_label, write) => {
      await db.products.put(makeProduct('p1'));
      let enteredResolve!: () => void;
      const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      });
      let releaseResolve!: () => void;
      const released = new Promise<void>((resolve) => {
        releaseResolve = resolve;
      });
      const originalTransaction = db.transaction.bind(db);
      let held = false;
      vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
        const [mode, tables, scope] = args;
        const stockWriteShape =
          Array.isArray(tables) &&
          tables.includes(db.products) &&
          tables.includes(db.batches) &&
          tables.includes(db.outbox) &&
          tables.includes(db.syncMeta) &&
          !tables.includes(db.lines) &&
          !tables.includes(db.adjustments);
        if (!held && mode === 'rw' && stockWriteShape) {
          held = true;
          return Reflect.apply(originalTransaction, db, [
            mode,
            tables,
            async () => {
              await db.products.get('p1');
              enteredResolve();
              await Dexie.waitFor(released);
              return (scope as () => Promise<unknown>)();
            }
          ]);
        }
        return Reflect.apply(originalTransaction, db, args);
      }) as typeof db.transaction);

      const writing = write();
      await entered;
      const deleting = deleteProduct('p1');
      void deleting.catch(() => {});
      releaseResolve();

      const batch = await writing;
      await deleting;
      expect(await db.products.get('p1')).toMatchObject({ archived: true });
      expect(await db.batches.get(batch.id)).toMatchObject({ productId: 'p1', qtyBase: 4 });
      expect(await db.outbox.get(`batch:${batch.id}`)).toMatchObject({ op: 'upsert' });
      expect(await db.outbox.get('product:p1')).toMatchObject({ op: 'upsert' });
    }
  );

  it('serializes adjustment ahead of deletion and archives instead of orphaning it', async () => {
    await db.products.put(makeProduct('p1'));
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    const originalTransaction = db.transaction.bind(db);
    let held = false;
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const [mode, tables, scope] = args;
      if (
        !held &&
        mode === 'rw' &&
        Array.isArray(tables) &&
        tables.includes(db.products) &&
        tables.includes(db.adjustments)
      ) {
        held = true;
        return Reflect.apply(originalTransaction, db, [
          mode,
          tables,
          async () => {
            await db.products.get('p1');
            enteredResolve();
            await Dexie.waitFor(released);
            return (scope as () => Promise<unknown>)();
          }
        ]);
      }
      return Reflect.apply(originalTransaction, db, args);
    }) as typeof db.transaction);

    const writing = createAdjustment({ productId: 'p1', qtyBase: -1, type: 'loss' }, DEVICE);
    await entered;
    const deleting = deleteProduct('p1');
    void deleting.catch(() => {});
    releaseResolve();

    const adjustment = await writing;
    await deleting;
    expect(await db.products.get('p1')).toMatchObject({ archived: true });
    expect(await db.adjustments.get(adjustment.id)).toMatchObject({ productId: 'p1', qtyBase: -1 });
    expect(await db.outbox.get(`adjustment:${adjustment.id}`)).toMatchObject({ op: 'upsert' });
  });

  it('uses the active-product guarded commands normally', async () => {
    await db.products.put(makeProduct('p1'));

    const opening = await createOpeningStock({ productId: 'p1', qtyBase: 3 }, DEVICE);
    const adjustment = await createAdjustment(
      { productId: 'p1', qtyBase: -1, type: 'loss', reason: '已知损耗' },
      DEVICE
    );

    expect(opening).toMatchObject({ productId: 'p1', qtyBase: 3, origin: 'opening' });
    expect(adjustment).toMatchObject({ productId: 'p1', qtyBase: -1, type: 'loss', reason: '已知损耗' });
    expect(await db.outbox.get(`batch:${opening.id}`)).toMatchObject({ op: 'upsert' });
    expect(await db.outbox.get(`adjustment:${adjustment.id}`)).toMatchObject({ op: 'upsert' });
  });
});
