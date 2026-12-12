import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { inventoryMap } from '../src/db/calc';
import { pauseSync, runMaintenance } from '../src/db/syncControl';
import { readStocktakeSnapshot, saveStocktake } from '../src/db/stocktake';
import { DEVICE, makeAdjustment, makeBatch, makeLine, makeOrder, makeProduct, resetDb } from './helpers';

beforeEach(resetDb);

async function seed(qtyBase = 24, productOverrides: Partial<ReturnType<typeof makeProduct>> = {}) {
  await db.products.put(makeProduct('p1', productOverrides));
  await db.batches.put(makeBatch('b1', 'p1', qtyBase, 125));
}

async function expectStocktakeError(task: Promise<unknown>, code: string) {
  await expect(task).rejects.toMatchObject({ code });
}

describe('single-product stocktake command', () => {
  it('saves shortage as one loss and one outbox row', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');

    const result = await saveStocktake({ expected, actualQtyBase: 23 }, DEVICE);

    expect(result).toMatchObject({
      status: 'saved',
      qtyBase: 24,
      adjustment: { productId: 'p1', qtyBase: -1, type: 'loss', reason: '盘点：账面 24，实物 23' }
    });
    expect(await db.adjustments.count()).toBe(1);
    const adjustment = (await db.adjustments.toArray())[0];
    expect(await db.outbox.get(`adjustment:${adjustment.id}`)).toMatchObject({
      kind: 'adjustment',
      recordId: adjustment.id,
      op: 'upsert'
    });
    const stock = inventoryMap(
      await db.batches.toArray(),
      await db.orders.toArray(),
      await db.lines.toArray(),
      await db.adjustments.toArray()
    );
    expect(stock.get('p1')).toBe(23);
  });

  it('saves surplus as one positive correction', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');

    const result = await saveStocktake({ expected, actualQtyBase: 27 }, DEVICE);

    expect(result).toMatchObject({ status: 'saved', qtyBase: 24, adjustment: { qtyBase: 3, type: 'correction' } });
    expect((await db.batches.get('b1'))?.qtyBase).toBe(24);
  });

  it('allows counting actual zero', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');

    const result = await saveStocktake({ expected, actualQtyBase: 0 }, DEVICE);

    expect(result).toMatchObject({ status: 'saved', adjustment: { qtyBase: -24, type: 'loss' } });
  });

  it('can reconcile a negative book stock to zero', async () => {
    await seed(1);
    await db.adjustments.put(makeAdjustment('a1', 'p1', -4));
    const expected = await readStocktakeSnapshot('p1');
    expect(expected.qtyBase).toBe(-3);

    const result = await saveStocktake({ expected, actualQtyBase: 0 }, DEVICE);

    expect(result).toMatchObject({ status: 'saved', qtyBase: -3, adjustment: { qtyBase: 3, type: 'correction' } });
  });

  it('does not write a zero adjustment or outbox row when counts match', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');

    const result = await saveStocktake({ expected, actualQtyBase: 24 }, DEVICE);

    expect(result).toEqual({ status: 'unchanged', qtyBase: 24 });
    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects a stale baseline after a new batch', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    await db.batches.put(makeBatch('b2', 'p1', 1, 130));

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 25 }, DEVICE), 'STOCK_CHANGED');
    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects a stale baseline after a sale', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    const order = makeOrder('o1', 100, 's1');
    await db.orders.put(order);
    await db.lines.put(makeLine('l1', order.id, 'p1', 1, 100));

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 23 }, DEVICE), 'STOCK_CHANGED');
    expect(await db.adjustments.count()).toBe(0);
  });

  it('rejects a stale baseline after an adjustment', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    await db.adjustments.put(makeAdjustment('a1', 'p1', -1));

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 23 }, DEVICE), 'STOCK_CHANGED');
  });

  it('rejects stale baselines across order void and restore even when net stock returns', async () => {
    await seed();
    const order = makeOrder('o1', 100, 's1');
    await db.orders.put(order);
    await db.lines.put(makeLine('l1', order.id, 'p1', 1, 100));
    const expected = await readStocktakeSnapshot('p1');

    const { voidOrder, restoreOrder } = await import('../src/db/repo');
    const timestamps = vi
      .spyOn(Date.prototype, 'toISOString')
      .mockReturnValueOnce('2026-11-02T10:00:00.000Z')
      .mockReturnValueOnce('2026-11-02T10:01:00.000Z');
    await voidOrder(order.id);
    await restoreOrder(order.id);
    timestamps.mockRestore();

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 23 }, DEVICE), 'STOCK_CHANGED');
  });

  it('rejects changed movements even if their net stock is unchanged', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    await db.adjustments.bulkPut([
      makeAdjustment('a-loss', 'p1', -1),
      makeAdjustment('a-more', 'p1', 1, { type: 'correction' })
    ]);
    expect((await readStocktakeSnapshot('p1')).qtyBase).toBe(24);

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 24 }, DEVICE), 'STOCK_CHANGED');
  });

  it('ignores inventory movements for another product', async () => {
    await seed();
    await db.products.put(makeProduct('p2'));
    const expected = await readStocktakeSnapshot('p1');
    await db.batches.put(makeBatch('b2', 'p2', 8, 500));

    const result = await saveStocktake({ expected, actualQtyBase: 24 }, DEVICE);

    expect(result).toEqual({ status: 'unchanged', qtyBase: 24 });
  });

  it('rejects a missing product and an archived product', async () => {
    await seed();

    await expectStocktakeError(readStocktakeSnapshot('missing'), 'PRODUCT_UNAVAILABLE');
    await db.products.update('p1', { archived: true });
    await expectStocktakeError(readStocktakeSnapshot('p1'), 'PRODUCT_UNAVAILABLE');
  });

  it('rejects a box-size or base-unit change from the opened baseline', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    await db.products.update('p1', { boxQty: 20, unitBase: '把' });

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 24 }, DEVICE), 'STOCK_CHANGED');
    expect(await db.adjustments.count()).toBe(0);
  });

  it('rejects malformed product units and box sizes while reading a baseline', async () => {
    await seed(24, { boxQty: -1 });
    await expectStocktakeError(readStocktakeSnapshot('p1'), 'INVALID_QTY');
    await db.products.update('p1', { boxQty: 10, unitBase: '   ' });
    await expectStocktakeError(readStocktakeSnapshot('p1'), 'INVALID_QTY');
  });

  it('rejects invalid actual quantities without writing', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');

    for (const actualQtyBase of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await expectStocktakeError(saveStocktake({ expected, actualQtyBase }, DEVICE), 'INVALID_QTY');
    }
    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects unsafe total contributions even when the net is representable', async () => {
    await seed(Number.MAX_SAFE_INTEGER);
    await db.adjustments.put(makeAdjustment('a1', 'p1', -1));

    await expectStocktakeError(readStocktakeSnapshot('p1'), 'INVALID_QTY');
  });

  it('rejects a physical count when its adjustment would overflow the future stock ledger', async () => {
    await seed();
    await db.batches.put(makeBatch('b-positive-cancelled', 'p1', 2, 125));
    await db.adjustments.put(makeAdjustment('a-cancel-positive', 'p1', -2));
    const expected = await readStocktakeSnapshot('p1');
    expect(expected.qtyBase).toBe(24);
    expect(expected.fingerprint).toContain('b-positive-cancelled');
    const before = inventoryMap(
      await db.batches.toArray(),
      await db.orders.toArray(),
      await db.lines.toArray(),
      await db.adjustments.toArray()
    );
    expect(before.get('p1')).toBe(24);

    await expectStocktakeError(
      saveStocktake({ expected, actualQtyBase: Number.MAX_SAFE_INTEGER }, DEVICE),
      'INVALID_QTY'
    );

    const after = inventoryMap(
      await db.batches.toArray(),
      await db.orders.toArray(),
      await db.lines.toArray(),
      await db.adjustments.toArray()
    );
    expect(after.get('p1')).toBe(24);
    expect(await db.adjustments.count()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
    const rows = await db.adjustments.toArray();
    expect(rows[0].id).toBe('a-cancel-positive');
  });

  it('allows the exact safe-integer contribution boundary', async () => {
    const qtyBase = Number.MAX_SAFE_INTEGER - 24;
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', qtyBase, 125));
    const expected = await readStocktakeSnapshot('p1');
    expect(expected.qtyBase).toBe(qtyBase);

    const result = await saveStocktake({ expected, actualQtyBase: Number.MAX_SAFE_INTEGER }, DEVICE);

    expect(result).toMatchObject({ status: 'saved', adjustment: { qtyBase: 24, type: 'correction' } });
    const stock = inventoryMap(
      await db.batches.toArray(),
      await db.orders.toArray(),
      await db.lines.toArray(),
      await db.adjustments.toArray()
    );
    expect(stock.get('p1')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects a negative adjustment that would overflow total contribution magnitude', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', Number.MAX_SAFE_INTEGER, 125));
    const expected = await readStocktakeSnapshot('p1');
    expect(expected.qtyBase).toBe(Number.MAX_SAFE_INTEGER);

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 0 }, DEVICE), 'INVALID_QTY');

    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(
      (
        await inventoryMap(
          await db.batches.toArray(),
          await db.orders.toArray(),
          await db.lines.toArray(),
          await db.adjustments.toArray()
        )
      ).get('p1')
    ).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects a baseline after restore increments the data generation', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    await runMaintenance('test-restore-generation', async () => {});

    await expectStocktakeError(saveStocktake({ expected, actualQtyBase: 23 }, DEVICE), 'SYNC_GENERATION_MISMATCH');
    expect(await db.adjustments.count()).toBe(0);
  });

  it('allows offline stocktake while ordinary sync is paused', async () => {
    await seed();
    await pauseSync('offline');
    const expected = await readStocktakeSnapshot('p1');

    const result = await saveStocktake({ expected, actualQtyBase: 23 }, DEVICE);

    expect(result).toMatchObject({ status: 'saved', adjustment: { qtyBase: -1 } });
  });

  it('serializes concurrent saves using the same baseline', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');

    const results = await Promise.allSettled([
      saveStocktake({ expected, actualQtyBase: 23 }, DEVICE),
      saveStocktake({ expected, actualQtyBase: 23 }, DEVICE)
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'STOCK_CHANGED' });
    expect(await db.adjustments.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });

  it('rolls back the adjustment when outbox insertion fails', async () => {
    await seed();
    const expected = await readStocktakeSnapshot('p1');
    vi.spyOn(db.outbox, 'bulkPut').mockRejectedValue(new Error('outbox unavailable'));

    await expect(saveStocktake({ expected, actualQtyBase: 23 }, DEVICE)).rejects.toThrow('outbox unavailable');

    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});
