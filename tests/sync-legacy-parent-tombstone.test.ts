// G27: legal legacy import + real void during GET + tombstone/live replay; no raw outbox fabrication.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { importMerge, parseBackup } from '../src/db/merge';
import { voidOrder } from '../src/db/repo';
import { syncNow } from '../src/db/sync';
import type { Product, SaleLine, SalesOrder } from '../src/db/types';
import { makeLine, makeOrder, makeProduct, resetDb, T0 } from './helpers';

const CFG = { url: 'http://127.0.0.1:54321', anonKey: 'g27-legacy-fixture', ledgerKey: 'g27-legacy-fixture' };
const ORDER_ID = 'legacy-order';
const LINE_ID = 'legacy-line';
const LOCAL_TIME = Date.parse(T0);
type CloudRow = {
  id: string; record_id: string; ledger: string; kind: string; data: Record<string, unknown>;
  updated_at: number; record_updated_at?: number; device_id: string; deleted: boolean;
};
const store = new Map<string, string>();
const cloud = new Map<string, CloudRow>();
let posted: CloudRow[][];
let voidOnNextDataGet: boolean;
let voidedDuringGet: boolean;

function remote(kind: string, recordId: string, data: Record<string, unknown>, updatedAt: number, deleted = false): CloudRow {
  return { id: `${kind}:${recordId}`, record_id: recordId, ledger: CFG.ledgerKey, kind, data,
    updated_at: updatedAt, record_updated_at: deleted ? undefined : LOCAL_TIME, device_id: 'other-device', deleted };
}

beforeEach(async () => {
  await resetDb();
  store.clear();
  store.set('yh-sync-disabled', '1');
  cloud.clear();
  posted = [];
  voidOnNextDataGet = false;
  voidedDuringGet = false;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(T0));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key)
  });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== CFG.url) throw new Error('External requests forbidden');
    if (url.pathname.endsWith('/rpc/yh_sync_capabilities')) {
      return Response.json({ code: 'PGRST202', message: 'legacy fixture' }, { status: 404 });
    }
    if (init?.method === 'POST') {
      const rows = JSON.parse(String(init.body)) as CloudRow[];
      posted.push(rows);
      for (const row of rows) cloud.set(row.id, row);
      return new Response(null, { status: 201 });
    }
    if (!url.searchParams.has('id') && voidOnNextDataGet) {
      voidOnNextDataGet = false;
      // This is a real product action during the GET wait, not a fabricated queue row.
      await voidOrder(ORDER_ID);
      voidedDuringGet = true;
    }
    let rows = [...cloud.values()].filter((row) => row.ledger === CFG.ledgerKey);
    for (const field of ['ledger', 'id', 'kind', 'record_id'] as const) {
      const filter = url.searchParams.get(field);
      if (!filter) continue;
      if (field === 'record_id' && filter.startsWith('in.(')) {
        const ids = JSON.parse(`[${filter.slice(4, -1)}]`) as string[];
        rows = rows.filter((row) => ids.includes(row.record_id));
      } else {
        if (!filter.startsWith('eq.')) throw new Error(`Unsupported ${field} filter`);
        rows = rows.filter((row) => row[field] === filter.slice(3));
      }
    }
    const timestamp = url.searchParams.get('updated_at');
    if (timestamp) {
      const match = /^(gte|gt)\.(\d+)$/.exec(timestamp);
      if (!match) throw new Error('Invalid timestamp filter');
      rows = rows.filter((row) => match[1] === 'gte' ? row.updated_at >= Number(match[2]) : row.updated_at > Number(match[2]));
    }
    const composite = url.searchParams.get('or');
    if (composite) {
      const match = /^\(updated_at\.gt\.(\d+),and\(updated_at\.eq\.(\d+),id\.gt\.(.*)\)\)$/.exec(composite);
      if (!match) throw new Error('Invalid composite cursor');
      rows = rows.filter((row) => row.updated_at > Number(match[1]) ||
        (row.updated_at === Number(match[2]) && row.id > match[3]));
    }
    return Response.json(rows.sort((a, b) => a.updated_at - b.updated_at || a.id.localeCompare(b.id))
      .slice(0, Number(url.searchParams.get('limit') ?? 1000)));
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await resetDb();
});

describe('sync/G27 legacy parent pending-line tombstone', () => {
  it.each([false, true])('keeps a live line selected by local-wins when draining an older pending tombstone (same content: %s)', async (sameContent) => {
    const product: Product = makeProduct('p1');
    const order: SalesOrder = makeOrder(ORDER_ID, 100, 's1', { updatedAt: T0 });
    // A valid legacy order intentionally omits lineIds; v1 backups need not carry a manifest.
    delete order.lineIds;
    const line: SaleLine = makeLine(LINE_ID, ORDER_ID, product.id, 1, 100, { updatedAt: T0, gift: false });
    const legalV1 = parseBackup(JSON.stringify({ app: 'yanhuo-erp', version: 1, exportedAt: T0, deviceId: 'offline-phone',
      data: { products: [product], orders: [order], lines: [line] } }));
    expect(legalV1.data.sessions).toEqual([]);
    expect(legalV1.data.orders[0].lineIds).toBeUndefined();
    await importMerge(legalV1);
    expect(await db.outbox.get(`order:${ORDER_ID}`)).toMatchObject({ op: 'upsert' });
    expect(await db.outbox.get(`line:${LINE_ID}`)).toMatchObject({ op: 'upsert' });

    // First real sync ACKs every import row and establishes its local replay day.
      await syncNow(CFG);
    expect(await db.outbox.count()).toBe(0);
    expect(cloud.get(`line:${LINE_ID}`)?.deleted).toBe(false);

    // Later remote delete races a real local void between the POST phase and GET apply.
    const tombstoneAt = LOCAL_TIME + 10_000;
    const tombstone = remote('line', LINE_ID, {}, tombstoneAt, true);
    cloud.set(tombstone.id, tombstone);
    voidOnNextDataGet = true;
    await syncNow(CFG);
    expect(voidedDuringGet).toBe(true);
    expect((await db.orders.get(ORDER_ID))?.voided).toBe(true);
    expect(await db.lines.get(LINE_ID)).toEqual(line);
    expect(await db.remotePendingLines.get(LINE_ID)).toMatchObject({
      orderId: ORDER_ID, row: { deleted: true, updated_at: tombstoneAt }
    });
    expect(await db.outbox.get(`order:${ORDER_ID}`)).toMatchObject({ op: 'upsert' });

    // A later live remote line write has a newer transport watermark but the same/older business time.
    // This is locally older by business-time, so the existing resolver selects the local line.
    const liveLater = remote('line', LINE_ID,
      sameContent ? { ...line } : { ...line, amountFen: 200, unitPriceFen: 200 }, tombstoneAt + 1, false);
    cloud.set(liveLater.id, liveLater);
    await syncNow(CFG); // ACKs parent, then applies the live line against the pending tombstone.

    expect(await db.orders.get(ORDER_ID)).toMatchObject({ voided: true });
    const localLineAfterDrain = await db.lines.get(LINE_ID);
    const pendingAfterDrain = await db.remotePendingLines.get(LINE_ID);
    const queueAfterDrain = await db.outbox.get(`line:${LINE_ID}`);

    await syncNow(CFG);
    const sentLine = posted.flat().filter((row) => row.id === `line:${LINE_ID}`).at(-1);
    const remoteLine = cloud.get(`line:${LINE_ID}`);
    console.log(JSON.stringify({ candidate: 'sync/G27', localLinePreserved: Boolean(localLineAfterDrain),
      oldPendingCleared: pendingAfterDrain === undefined, localLineQueue: queueAfterDrain?.op,
      finalPostedLineDeleted: sentLine?.deleted, finalPostedAmountFen: sentLine?.data.amountFen,
      finalRemoteLineDeleted: remoteLine?.deleted, finalRemoteAmountFen: remoteLine?.data.amountFen }));
    expect({ localLineAfterDrain, pendingAfterDrain, queueAfterDrain, sentLine, remoteLine }).toMatchObject({
      localLineAfterDrain: line,
      pendingAfterDrain: undefined,
      queueAfterDrain: sameContent ? undefined : { op: 'upsert' },
      sentLine: { deleted: false, data: { id: LINE_ID, amountFen: 100 } },
      remoteLine: { deleted: false, data: { amountFen: 100 } }
    });
  });
});
