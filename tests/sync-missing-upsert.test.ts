// G27 investigation: keep real writers/IDB/sync; intercept only the boundary before best-effort repush.
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { createProduct, deleteProduct } from '../src/db/repo';
import { syncNow } from '../src/db/sync';
import { resetDb, T0 } from './helpers';

const CFG = { url: 'http://127.0.0.1:54321', anonKey: 'g27-local-fixture', ledgerKey: 'g27-local-fixture' };
type Push = { id: string; deleted: boolean; data: { name?: string } };
const store = new Map<string, string>();
let pages: unknown[][];
let bodies: Push[][];

beforeEach(async () => {
  await resetDb();
  store.clear();
  store.set('yh-sync-disabled', '1');
  pages = [];
  bodies = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(T0));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key)
  });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (new URL(String(url)).origin !== CFG.url) throw new Error('External requests forbidden');
    if (String(url).includes('/rpc/yh_sync_capabilities')) {
      return Response.json({ code: 'PGRST202', message: 'missing legacy capability RPC', details: null, hint: null }, { status: 404 });
    }
    if (init?.method === 'POST') {
      bodies.push(JSON.parse(String(init.body)) as Push[]);
      return new Response(null, { status: 201 });
    }
    return Response.json(new URL(String(url)).searchParams.has('id') ? [] : pages.shift() ?? []);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await resetDb();
});

describe('G27 missing-row upsert production reachability', () => {
  it.each([false, true])('late repush after intentional deletion=%s preserves the actual business intent', async (deleted) => {
    const product = await createProduct({ name: '本机较新商品', category: '炮', unitBase: '个', boxQty: 10, priceList: 1000, negotiable: false });
    await syncNow(CFG); // ACK the real creation; no forged or manually cleared queue.
    expect(await db.outbox.count()).toBe(0);
    pages = [[{
      id: `product:${product.id}`, record_id: product.id, kind: 'product', deleted: false,
      updated_at: Date.parse(T0) + 1, record_updated_at: Date.parse(T0) - 60000,
      data: { ...product, name: '云端较旧商品', updatedAt: '2026-11-01T09:59:00.000Z' }
    }]];

    const transaction = db.transaction;
    let inboundCommitted = false;
    let boundaryReached = false;
    let deleteWasQueued = false;
    vi.spyOn(db, 'transaction').mockImplementation(function (...args: unknown[]) {
      const [mode, tables] = args;
      if (mode === 'rw' && Array.isArray(tables) && tables.includes(db.conflicts)) {
        return Reflect.apply(transaction, db, args).then((result: unknown) => {
          inboundCommitted = true;
          return result;
        });
      }
      if (inboundCommitted && !boundaryReached && mode === 'rw' && Array.isArray(tables) &&
        tables.length === 2 && tables.includes(db.outbox) && tables.includes(db.syncMeta)) {
        boundaryReached = true;
        // The prior inbound transaction has committed. A real UI deletion can commit here.
        return Dexie.Promise.resolve((async () => {
          if (deleted) {
            await deleteProduct(product.id);
            deleteWasQueued = (await db.outbox.get(`product:${product.id}`))?.op === 'delete';
          }
        })()).then(() => Reflect.apply(transaction, db, args));
      }
      return Reflect.apply(transaction, db, args);
    } as typeof db.transaction);

    await syncNow(CFG);
    expect(boundaryReached).toBe(true);
    expect(await db.outbox.get(`product:${product.id}`)).toMatchObject({ op: 'upsert' });
    expect(await db.products.get(product.id)).toEqual(deleted ? undefined : product);
    expect(deleteWasQueued).toBe(deleted);
    await syncNow(CFG);
    const pushed = bodies.flat().filter((row) => row.id === `product:${product.id}`);
    expect(pushed).toHaveLength(2);
    expect(pushed[0]).toMatchObject({ deleted: false, data: { name: '本机较新商品' } });
    expect(pushed[1]).toEqual(expect.objectContaining({ deleted, data: deleted ? {} : expect.objectContaining({ name: '本机较新商品' }) }));
    expect(await db.outbox.count()).toBe(0);
    console.log(JSON.stringify({ candidate: 'sync/G27', intentionalDelete: deleted, missingUpsertReachable: deleted, deleteWasQueued, finalDeletedPayload: pushed[1].deleted }));
  });
});
