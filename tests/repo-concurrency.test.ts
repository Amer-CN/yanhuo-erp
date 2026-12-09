import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { restoreLocalBackup } from '../src/db/dataRecovery';
import { EMPTY_DATA } from '../src/db/types';
import {
  addPatchedRecord, closeSession, deleteBatch, deleteRecord, ensureOpenSession,
  saveRecord, undoPatchedRecord, updateRecord, type RecordInput
} from '../src/db/repo';
import { DEVICE, makeBatch, makeSession, resetDb } from './helpers';

function input(sessionId?: string, amountFen = 100): RecordInput {
  return { deviceId: DEVICE, operator: '我', payMethod: 'cash', sessionId,
    lines: [{ productId: 'p1', qtyBase: 1, unit: 'base', qty: 1,
      listUnitPriceFen: amountFen, unitPriceFen: amountFen, amountFen }] };
}

// Pause only BEFORE native transaction creation. All reads/writes still use real
// fake-indexeddb; the rival completes before the intercepted rw transaction starts.
// Never insert a rival between requests of an already-created production transaction.
function beforeNextTransaction(rival: () => Promise<unknown>): void {
  const original = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementationOnce((...args) =>
    Dexie.Promise.resolve(rival()).then(() => Reflect.apply(original, db, args)));
}

beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('repository transaction boundaries', () => {
  it('concurrent ensure-open calls return the same session for one device', async () => {
    let rivalId = '';
    beforeNextTransaction(async () => { rivalId = (await ensureOpenSession(DEVICE, '乙')).id; });
    const first = await ensureOpenSession(DEVICE, '甲');
    expect(first.id).toBe(rivalId);
    expect(await db.sessions.where('deviceId').equals(DEVICE).count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
    expect((await ensureOpenSession('other-device', '乙')).id).not.toBe(first.id);
  });

  it('does not report an existing retry as saved if recovery wins during its preflight read', async () => {
    const command = { ...input(), commandId: 'preflight-recovery-command' };
    const original = await saveRecord(command);
    const values = new Map<string, string>([['yh-sync-disabled', '1']]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); }
    });
    const readOrder = db.orders.get.bind(db.orders);
    vi.spyOn(db.orders, 'get').mockImplementationOnce((key) =>
      Dexie.Promise.resolve(readOrder(key)).then(async (existing) => {
        await restoreLocalBackup({ app: 'yanhuo-erp', version: 2, exportedAt: '2026-12-09T10:00:00.000Z',
          deviceId: DEVICE, data: structuredClone(EMPTY_DATA) });
        return existing;
      })
    );

    await expect(saveRecord(command)).rejects.toMatchObject({ code: 'SYNC_GENERATION_MISMATCH' });

    expect(await db.orders.get(original.id)).toBeUndefined();
    expect(await db.lines.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('fences a sale when recovery completes after open-session creation but before order commit', async () => {
    const values = new Map<string, string>([['yh-sync-disabled', '1']]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); }
    });
    const original = db.transaction.bind(db);
    let injected = false;
    vi.spyOn(db, 'transaction').mockImplementation((...args) => {
      const [mode, tables] = args;
      if (!injected && mode === 'rw' && Array.isArray(tables) &&
        tables.includes(db.orders) && tables.includes(db.lines)) {
        injected = true;
        const replacement = {
          app: 'yanhuo-erp' as const,
          version: 2 as const,
          exportedAt: new Date().toISOString(),
          deviceId: DEVICE,
          data: structuredClone(EMPTY_DATA)
        };
        return Dexie.Promise.resolve(restoreLocalBackup(replacement))
          .then(() => Reflect.apply(original, db, args));
      }
      return Reflect.apply(original, db, args);
    });

    await expect(saveRecord(input())).rejects.toMatchObject({ code: 'SYNC_GENERATION_MISMATCH' });

    expect(injected).toBe(true);
    expect(await db.sessions.count()).toBe(0);
    expect(await db.orders.count()).toBe(0);
    expect(await db.lines.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('concurrent first sales share one reachable open session', async () => {
    let rivalSession: string | undefined;
    beforeNextTransaction(async () => { rivalSession = (await saveRecord(input())).sessionId; });
    const first = await saveRecord(input());
    expect(first.sessionId).toBe(rivalSession);
    expect(await db.sessions.count()).toBe(1);
    expect(await db.orders.where('sessionId').equals(first.sessionId!).count()).toBe(2);
    expect(await db.lines.count()).toBe(2);
  });

  it('close includes a sale committed before its write transaction', async () => {
    await db.sessions.put(makeSession('s1'));
    beforeNextTransaction(() => saveRecord(input('s1')));
    const closed = await closeSession('s1', '我');
    expect(closed.summary).toMatchObject({ orderCount: 1, revenueFen: 100, lineCount: 1 });
    expect(await db.orders.count()).toBe(1);
  });

  it.each(['save', 'update', 'delete'] as const)('%s rechecks open state after a competing close', async (operation) => {
    const order = await saveRecord(input());
    const sessionId = order.sessionId!;
    let atClose: unknown;
    beforeNextTransaction(async () => {
      await closeSession(sessionId, '我');
      atClose = { orders: await db.orders.toArray(), lines: await db.lines.toArray(), outbox: await db.outbox.toArray() };
    });
    const write = operation === 'save' ? saveRecord(input(sessionId, 200))
      : operation === 'update' ? updateRecord(order.id, input(sessionId, 200)) : deleteRecord(order.id);
    await expect(write).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    expect({ orders: await db.orders.toArray(), lines: await db.lines.toArray(), outbox: await db.outbox.toArray() }).toEqual(atClose);
    expect((await db.sessions.get(sessionId))?.summary).toMatchObject({ orderCount: 1, revenueFen: 100 });
  });

  it('two independent patch actors retain both orders, increments and summary contributions', async () => {
    const original = await saveRecord(input());
    const sessionId = original.sessionId!;
    await closeSession(sessionId, '我');
    beforeNextTransaction(() => addPatchedRecord({ ...input(sessionId, 200), sessionId }));
    await addPatchedRecord({ ...input(sessionId, 300), sessionId });
    expect(await db.orders.where('sessionId').equals(sessionId).count()).toBe(3);
    expect(await db.lines.count()).toBe(3);
    expect(await db.sessions.get(sessionId)).toMatchObject({ patchedCount: 2,
      summary: { orderCount: 3, lineCount: 3, revenueFen: 600 } });
  });

  it('undoPatchedRecord applies its legacy behavior to a closed-session ordinary order', async () => {
    const original = await saveRecord(input());
    await closeSession(original.sessionId!, '我');
    await undoPatchedRecord(original.id);
    expect(await db.orders.get(original.id)).toBeUndefined();
    expect(await db.sessions.get(original.sessionId!)).toMatchObject({ patchedCount: 0, summary: { orderCount: 0, revenueFen: 0 } });
  });


  it('batch deletion rejects consumption committed before its write transaction', async () => {
    await db.sessions.put(makeSession('s1'));
    await db.batches.put(makeBatch('b1', 'p1', 10, 20));
    beforeNextTransaction(() => saveRecord(input('s1')));
    await expect(deleteBatch('b1')).rejects.toMatchObject({ code: 'BATCH_IN_USE' });
    expect(await db.batches.get('b1')).toBeDefined();
    expect(await db.outbox.get('batch:b1')).toBeUndefined();
    expect(await db.orders.count()).toBe(1);
  });

  it('close session outbox failure rolls back status and summary', async () => {
    await db.sessions.put(makeSession('s1'));
    const before = await db.sessions.get('s1');
    const failEnqueue = () => { throw new Error('session enqueue failed'); };
    db.outbox.hook('creating', failEnqueue);
    try {
      await expect(closeSession('s1', '我')).rejects.toThrow('session enqueue failed');
    } finally {
      db.outbox.hook('creating').unsubscribe(failEnqueue);
    }
    expect(await db.sessions.get('s1')).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });

  it('atomic first-session creation rolls back session when outbox enqueue fails', async () => {
    const failEnqueue = () => { throw new Error('session enqueue failed'); };
    db.outbox.hook('creating', failEnqueue);
    try {
      await expect(ensureOpenSession(DEVICE, '我')).rejects.toThrow('session enqueue failed');
    } finally {
      db.outbox.hook('creating').unsubscribe(failEnqueue);
    }
    expect(await db.sessions.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each(['save', 'update', 'delete', 'patch', 'batch-delete'] as const)(
    '%s transaction restores business state when outbox creation fails', async (operation) => {
      const order = await saveRecord(input());
      const sessionId = order.sessionId!;
      if (operation === 'patch') await closeSession(sessionId, '我');
      await db.batches.put(makeBatch('unused', 'p2', 10, 20));
      await db.outbox.clear();
      const snapshot = async () => ({ sessions: await db.sessions.toArray(),
        orders: await db.orders.toArray(), lines: await db.lines.toArray(), batches: await db.batches.toArray() });
      const before = await snapshot();
      const failEnqueue = () => { throw new Error('injected outbox failure'); };
      db.outbox.hook('creating', failEnqueue);
      try {
        const action = operation === 'save' ? saveRecord(input(sessionId))
          : operation === 'update' ? updateRecord(order.id, input(sessionId, 200))
          : operation === 'delete' ? deleteRecord(order.id)
          : operation === 'patch' ? addPatchedRecord({ ...input(sessionId, 200), sessionId })
          : deleteBatch('unused');
        await expect(action).rejects.toThrow('injected outbox failure');
      } finally {
        db.outbox.hook('creating').unsubscribe(failEnqueue);
      }
      expect(await snapshot()).toEqual(before);
      expect(await db.outbox.count()).toBe(0);
    }
  );

  it('a deletion that commits first permits a later oversold sale (existing policy)', async () => {
    await db.batches.put(makeBatch('b1', 'p1', 10, 20));
    await deleteBatch('b1');
    await saveRecord(input());
    expect(await db.batches.get('b1')).toBeUndefined();
    expect(await db.orders.count()).toBe(1);
  });
});
