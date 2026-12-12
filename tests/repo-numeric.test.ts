import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { addPatchedRecord, closeSession, createAdjustment, createBatch, createProduct, loadAll, saveRecord, undoPatchedRecord, updateProduct, updateRecord, type ProductInput, type RecordInput, type RecordLineInput } from '../src/db/repo';
import { DEVICE, makeProduct, resetDb } from './helpers';

const MAX = Number.MAX_SAFE_INTEGER;
const product: ProductInput = { name: '炮', category: '炮', unitBase: '个', boxQty: 10, priceList: 100, negotiable: true };
const line = (patch: Partial<RecordLineInput> = {}): RecordLineInput => ({ productId: 'p1', qtyBase: 1, qty: 1, unit: 'base', listUnitPriceFen: 100, unitPriceFen: 100, amountFen: 100, ...patch });
const input = (lines: RecordLineInput[]): RecordInput => ({ deviceId: DEVICE, operator: '我', payMethod: 'cash', lines });
const state = async () => ({ data: await loadAll(), outbox: await db.outbox.toArray() });
beforeEach(async () => {
  await resetDb();
  await db.products.put(makeProduct('p1'));
});

describe('public numeric writer boundaries', () => {
  for (const field of ['boxQty', 'priceList', 'sortOrder'] as const) {
    it.each([NaN, Infinity, -Infinity, MAX + 1])(`createProduct rejects invalid ${field}=%s without rows or queue`, async (value) => {
      const before = await state();
      await expect(createProduct({ ...product, [field]: value })).rejects.toMatchObject({ code: field === 'priceList' ? 'INVALID_AMOUNT' : 'INVALID_QTY' });
      expect(await state()).toEqual(before);
    });
    it.each([NaN, Infinity, -Infinity, MAX + 1])(`updateProduct retains exact data and queue for invalid ${field}=%s`, async (value) => {
      const p = await createProduct(product);
      const before = await state();
      await expect(updateProduct(p.id, { [field]: value })).rejects.toHaveProperty('code');
      expect(await state()).toEqual(before);
    });
  }
  it.each(['qtyBase', 'unitCostFen'] as const)('createBatch rejects finite unsafe %s', async (field) => {
    const before = await state();
    await expect(createBatch({ productId: 'p1', qtyBase: 1, unitCostFen: 1, [field]: MAX + 1 }, DEVICE)).rejects.toMatchObject({ code: field === 'qtyBase' ? 'INVALID_QTY' : 'INVALID_AMOUNT' });
    expect(await state()).toEqual(before);
  });
  it('createBatch rejects a safe qty × cost product that overflows before writing', async () => {
    const before = await state();
    await expect(createBatch({ productId: 'p1', qtyBase: 2, unitCostFen: MAX }, DEVICE)).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
    expect(await state()).toEqual(before);
  });

  const invalidLines: [string, Partial<RecordLineInput>, string][] = [
    ['unsafe qtyBase', { qtyBase: MAX + 1 }, 'INVALID_QTY'],
    ['unsafe amount', { amountFen: MAX + 1 }, 'INVALID_AMOUNT'],
    ['missing list price', { listUnitPriceFen: undefined }, 'INVALID_AMOUNT'],
    ['NaN list price', { listUnitPriceFen: NaN }, 'INVALID_AMOUNT'],
    ['infinite list price', { listUnitPriceFen: Infinity }, 'INVALID_AMOUNT'],
    ['unsafe list price', { listUnitPriceFen: MAX + 1 }, 'INVALID_AMOUNT'],
    ['overflow list product', { listUnitPriceFen: MAX, qtyBase: 2 }, 'INVALID_AMOUNT'],
    ['NaN display qty', { qty: NaN }, 'INVALID_QTY'],
    ['infinite display qty', { qty: Infinity }, 'INVALID_QTY'],
    ['unsafe display qty', { qty: MAX + 1 }, 'INVALID_QTY']
  ];
  for (const mode of ['save', 'update', 'patch'] as const) {
    it.each(invalidLines)(`${mode} rejects %s and preserves all rows/outbox`, async (_name, patch, code) => {
      let target: string | undefined;
      if (mode !== 'save') {
        const order = await saveRecord(input([line()]));
        target = mode === 'update' ? order.id : order.sessionId;
        if (mode === 'patch') await closeSession(target!, '我');
      }
      const before = await state();
      const args = input([line(patch)]);
      const action = mode === 'save' ? saveRecord(args) : mode === 'update' ? updateRecord(target!, args) : addPatchedRecord({ ...args, sessionId: target! });
      await expect(action).rejects.toMatchObject({ code });
      expect(await state()).toEqual(before);
    });
    it(`${mode} rejects safe line amounts whose total exceeds safe range`, async () => {
      const original = mode === 'save' ? undefined : await saveRecord(input([line()]));
      if (mode === 'patch') await closeSession(original!.sessionId!, '我');
      const before = await state();
      const args = input([line({ amountFen: MAX, listUnitPriceFen: 0 }), line({ amountFen: 1, listUnitPriceFen: 0 })]);
      await expect(mode === 'save' ? saveRecord(args) : mode === 'update' ? updateRecord(original!.id, args) : addPatchedRecord({ ...args, sessionId: original!.sessionId! })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
      expect(await state()).toEqual(before);
    });
  }

  it('close rejects repeated safe orders overflowing persisted revenue and rolls back', async () => {
    const first = await saveRecord(input([line({ amountFen: MAX, listUnitPriceFen: 0 })]));
    await saveRecord(input([line({ amountFen: 1, listUnitPriceFen: 0 })]));
    const before = await state();
    await expect(closeSession(first.sessionId!, '我')).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
    expect(await state()).toEqual(before);
  });
  it('uses exact weighted FIFO fallback when source cost sum exceeds safe integer range', async () => {
    const M = MAX;
    await createBatch({ productId: 'p1', qtyBase: 1, unitCostFen: M, receivedAt: '2026-01-01' }, DEVICE);
    await createBatch({ productId: 'p1', qtyBase: 1, unitCostFen: M - 1, receivedAt: '2026-01-02' }, DEVICE);
    for (let i = 0; i < 3; i += 1) {
      const order = await saveRecord(input([line({ qtyBase: 1, amountFen: M, listUnitPriceFen: 0 })]));
      await closeSession(order.sessionId!, '我');
      if (i === 2) expect((await db.sessions.get(order.sessionId!))?.summary?.costFen).toBe(M);
    }
  });
  it('close rejects unsafe FIFO cost derived from safe batch and sale fields', async () => {
    await createBatch({ productId: 'p1', qtyBase: 1, unitCostFen: MAX }, DEVICE);
    const order = await saveRecord(input([line({ qtyBase: 2 })]));
    const before = await state();
    await expect(closeSession(order.sessionId!, '我')).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
    expect(await state()).toEqual(before);
  });
  it('patch rejects overflowing lifetime count before changing ledger or outbox', async () => {
    const order = await saveRecord(input([line()]));
    await closeSession(order.sessionId!, '我');
    await db.sessions.update(order.sessionId!, { patchedCount: MAX });
    const before = await state();
    await expect(addPatchedRecord({ ...input([line()]), sessionId: order.sessionId! })).rejects.toMatchObject({ code: 'INVALID_QTY' });
    expect(await state()).toEqual(before);
  });
  it('patch summary sum overflow aborts order/lines/count/queue together', async () => {
    const order = await saveRecord(input([line({ amountFen: MAX, listUnitPriceFen: 0 })]));
    await closeSession(order.sessionId!, '我');
    const before = await state();
    await expect(addPatchedRecord({ ...input([line({ amountFen: 1, listUnitPriceFen: 0 })]), sessionId: order.sessionId! })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
    expect(await state()).toEqual(before);
  });
  it('preserves finite rounding/clamping, fractional sort positions, omitted qty, zero gift and signed adjustment', async () => {
    const p = await createProduct({ ...product, boxQty: 2.9, priceList: 100.6, sortOrder: 0.5 });
    expect(p).toMatchObject({ boxQty: 2, priceList: 101, sortOrder: 0.5 });
    await updateProduct(p.id, { boxQty: -1.2, priceList: -3.4, sortOrder: -0.25 });
    expect(await db.products.get(p.id)).toMatchObject({ boxQty: 0, priceList: 0, sortOrder: -0.25 });
    expect(await createBatch({ productId: p.id, qtyBase: 2.9, unitCostFen: 100.6 }, DEVICE)).toMatchObject({ qtyBase: 2, unitCostFen: 101 });
    const order = await saveRecord(input([line({ qtyBase: 1.6, qty: undefined, amountFen: 100.6, listUnitPriceFen: 60.4 }), line({ amountFen: 0, gift: true })]));
    const rows = await db.lines.where('orderId').equals(order.id).toArray();
    expect(rows.find((row) => !row.gift)).toMatchObject({ qtyBase: 2, qty: 2, amountFen: 101, unitPriceFen: 51, listUnitPriceFen: 60, discountFen: 19 });
    expect(rows.find((row) => row.gift)).toMatchObject({ amountFen: 0, discountFen: 0, unitPriceFen: 0 });
    for (const [qtyBase, want] of [[-2.5, -2], [0, 0], [2.4, 2], [MAX + 1, MAX + 1]]) {
      expect((await createAdjustment({ productId: p.id, qtyBase, type: 'return' }, DEVICE)).qtyBase).toBe(want);
    }
  });
  it('outbox failure rolls back a valid numeric update exactly', async () => {
    const order = await saveRecord(input([line()]));
    const before = await state();
    const spy = vi.spyOn(db.outbox, 'bulkPut').mockRejectedValueOnce(new Error('queue failure'));
    try { await expect(updateRecord(order.id, input([line({ amountFen: 230 })]))).rejects.toThrow('queue failure'); }
    finally { spy.mockRestore(); }
    expect(await state()).toEqual(before);
  });
  it('legacy missing patch count defaults to zero on add and undo', async () => {
    const order = await saveRecord(input([line()]));
    await closeSession(order.sessionId!, '我');
    const session = (await db.sessions.get(order.sessionId!))!;
    const legacy = JSON.parse(JSON.stringify(session));
    delete legacy.patchedCount;
    await db.sessions.put(legacy);
    const patch = await addPatchedRecord({ ...input([line()]), sessionId: session.id });
    expect((await db.sessions.get(session.id))?.patchedCount).toBe(1);
    await db.sessions.put(legacy);
    await undoPatchedRecord(patch.id);
    expect((await db.sessions.get(session.id))?.patchedCount).toBe(0);
  });
});
