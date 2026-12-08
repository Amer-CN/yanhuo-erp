import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { enqueue, pendingCount } from '../src/db/outbox';
import { getSyncConfig, syncNow } from '../src/db/sync';
import { makeProduct, resetDb } from './helpers';

// G40 audit only: every fetch uses this in-process fake. No actual HTTP client is called.
// PGRST-shaped replies below characterize source branches; they are not observations of PostgREST.
const CFG = { url: 'https://g40-audit.invalid', anonKey: 'g40-fake-key', ledgerKey: 'g40-local-only' };
const FULL = 'id,record_id,kind,data,updated_at,record_updated_at,deleted';
const LEGACY = 'id,record_id,kind,data,updated_at,deleted';
const V2 = { protocolVersion: 2, conflictTarget: 'ledger,id', ledgerScoped: true, clearRpcEnabled: true,
  clearEpoch: 0, epochHeader: 'x-yh-clear-epoch', epochHeaderRequired: false };
type Payload = Record<string, unknown>[];
type Reply = (rows: Payload, attempt: number) => Response;
type GetReply = (params: URLSearchParams, attempt: number) => Response;
interface Call {
  method: string;
  path: string;
  select?: string;
  payload?: Payload;
  epochHeader?: string | null;
  status?: number;
  response?: string;
  thrown?: string;
}
const store = new Map<string, string>();
let calls: Call[];
let postReply: Reply;
let getReply: GetReply;
let v2: boolean;

const missing = (column: string) => JSON.stringify({ code: 'PGRST204',
  message: `Could not find the '${column}' column of 'yh_records' in the schema cache` });
const fail = (text: string, status = 400) => new Response(text, { status });
const accepted = () => new Response('', { status: 201 });
const page = (rows: unknown[] = []) => Response.json(rows);
const posts = () => calls.filter((call) => call.payload !== undefined);
const gets = () => calls.filter((call) => call.select !== undefined && !call.path.includes('id=eq.'));
const keys = (row: Record<string, unknown>) => Object.keys(row).sort();

beforeEach(async () => {
  await resetDb();
  store.clear();
  store.set('yh-sync-disabled', '1');
  calls = [];
  v2 = false;
  postReply = () => accepted();
  getReply = () => page();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key)
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== CFG.url) throw new Error(`Unexpected non-audit origin: ${url.origin}`);
    const call: Call = { method: init?.method ?? 'GET', path: `${url.pathname}${url.search}` };
    calls.push(call);
    try {
      let response: Response;
      if (url.pathname === '/rest/v1/rpc/yh_sync_capabilities') {
        response = v2 ? Response.json(V2) : Response.json({ code: 'PGRST202' }, { status: 404 });
      } else if (url.pathname === '/rest/v1/yh_records' && url.searchParams.has('on_conflict')) {
        if (call.method !== 'POST') throw new Error(`Unexpected fake push method: ${call.method}`);
        call.payload = JSON.parse(String(init?.body)) as Payload;
        call.epochHeader = new Headers(init?.headers).get('x-yh-clear-epoch');
        response = postReply(call.payload, posts().length);
      } else if (url.pathname === '/rest/v1/yh_records' && call.method === 'GET') {
        call.select = url.searchParams.get('select') ?? '';
        response = url.searchParams.has('id') ? page() : getReply(url.searchParams, gets().length);
      } else throw new Error(`Unplanned fake-only request: ${call.method} ${call.path}`);
      call.status = response.status;
      call.response = await response.clone().text();
      return response;
    } catch (error) {
      call.thrown = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      throw error;
    }
  }));
  expect(getSyncConfig()).toBeNull();
});

afterEach(async () => {
  await resetDb();
  vi.unstubAllGlobals();
});

async function seed(id = 'p1'): Promise<void> {
  await db.products.put(makeProduct(id));
  await enqueue('product', id);
}
async function evidence(id: string, error?: unknown): Promise<void> {
  console.info('G40_TRACE', JSON.stringify({ id, fakeFetchOnly: true, syncDisabled: store.get('yh-sync-disabled'),
    requests: calls.map(({ payload, ...call }) => ({ ...call,
      ...(payload ? { rows: payload.map((row) => ({ keys: keys(row), id: row.id,
        device_id: row.device_id, clear_epoch: row.clear_epoch, record_updated_at: row.record_updated_at,
        schema_version: row.schema_version, data: row.data })) } : {}) })),
    observedError: error instanceof Error ? error.message : error ?? null, pending: await pendingCount(),
    warning: store.get('yh-sync-warn') ?? null, lastPull: store.get('yh-sync-last-pull') ?? null,
    lastSync: store.get('yh-sync-last-sync') ?? null }));
}
async function failure(run: Promise<unknown>): Promise<Error> {
  const outcome = await run.then(() => ({ error: undefined }), (error: unknown) => ({ error }));
  expect(outcome.error).toBeInstanceOf(Error);
  return outcome.error as Error;
}
function expectNoCompletion(): void {
  expect(store.has('yh-sync-last-sync')).toBe(false);
  expect(store.has('yh-sync-last-pull')).toBe(false);
}

// These are passing observations of the unchanged source, not a RED/GREEN fix cycle.
describe('G40 push error response audit', () => {
  it.each(['record_updated_at', 'schema_version'] as const)(
    'named optional column %s is removed only when a fake schema rejects that column', async (column) => {
      await seed();
      postReply = (rows) => rows.some((row) => column in row) ? fail(missing(column)) : accepted();
      const result = await syncNow(CFG);
      expect(result.pushed).toBe(1);
      expect(posts()).toHaveLength(2);
      expect(posts()[0].payload![0]).toHaveProperty(column);
      expect(posts()[1].payload![0]).not.toHaveProperty(column);
      const retained = column === 'record_updated_at' ? 'schema_version' : 'record_updated_at';
      expect(posts()[1].payload![0]).toHaveProperty(retained);
      expect(gets().map((call) => call.select)).toEqual([column === 'record_updated_at' ? LEGACY : FULL]);
      expect(await pendingCount()).toBe(0);
      expect(store.get('yh-sync-warn')).toContain('已降级推送');
      await evidence(`push-named-${column}`);
    }
  );

  it('two separate optional-column failures make three posts before the fake schema accepts', async () => {
    await seed();
    postReply = (rows) => 'record_updated_at' in rows[0] ? fail(missing('record_updated_at')) :
      'schema_version' in rows[0] ? fail(missing('schema_version')) : accepted();
    await syncNow(CFG);
    expect(posts()).toHaveLength(3);
    expect(posts().map((call) => [!!('record_updated_at' in call.payload![0]),
      !!('schema_version' in call.payload![0])])).toEqual([[true, true], [false, true], [false, false]]);
    expect(await pendingCount()).toBe(0);
    await evidence('push-two-optional-columns');
  });

  it.each(['device_id', 'clear_epoch'] as const)(
    'persistent PGRST204 for unknown named column %s remains an error and retains the exact queue', async (column) => {
      v2 = column === 'clear_epoch';
      await seed();
      const queue = await db.outbox.toArray();
      const product = await db.products.get('p1');
      postReply = (rows) => rows.some((row) => column in row) ? fail(missing(column)) : accepted();
      const first = await failure(syncNow(CFG));
      expect(first.message).toBe(`Supabase 400: ${missing(column)}`);
      expect(posts()).toHaveLength(2);
      const [full, retry] = posts().map((call) => call.payload![0]);
      expect(keys(retry)).toEqual(keys(full).filter((key) => !['record_updated_at', 'schema_version'].includes(key)));
      expect(retry).toHaveProperty(column);
      expect(retry.data).toEqual(product);
      if (v2) {
        expect(posts()[1].path).toContain('on_conflict=ledger,id');
        expect(posts()[1].epochHeader).toBe('0');
        expect(retry.clear_epoch).toBe(0);
      }
      expect(await db.outbox.toArray()).toEqual(queue);
      expect(await db.products.get('p1')).toEqual(product);
      expect(gets()).toHaveLength(0);
      expectNoCompletion();
      expect(store.get('yh-sync-warn')).toContain('已降级推送');
      // IDB reopening does not reset tab/module flags. A fresh module/page would initialize them false.
      db.close();
      await db.open();
      const second = await failure(syncNow(CFG));
      expect(second.message).toBe(first.message);
      expect(posts()).toHaveLength(3); // Already latched: one POST, then immediate rethrow.
      expect(posts()[2].payload![0]).toHaveProperty(column);
      expect(posts()[2].payload![0]).not.toHaveProperty('record_updated_at');
      expect(posts()[2].payload![0]).not.toHaveProperty('schema_version');
      expect(await db.outbox.toArray()).toEqual(queue);
      expectNoCompletion();
      await evidence(`push-unknown-${column}-persistent-two-runs`, second);
    }
  );

  it('a PGRST204 response without a named optional column strips both but persistent failure is rethrown', async () => {
    await seed();
    const queue = await db.outbox.toArray();
    const text = JSON.stringify({ code: 'PGRST204', message: 'Column lookup failed' });
    postReply = () => fail(text);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase 400: ${text}`);
    expect(posts()).toHaveLength(2);
    expect(posts()[1].payload![0]).not.toHaveProperty('record_updated_at');
    expect(posts()[1].payload![0]).not.toHaveProperty('schema_version');
    expect(await db.outbox.toArray()).toEqual(queue);
    expectNoCompletion();
    await evidence('push-unnamed-pgrst204-persistent', error);
  });

  it('synthetic one-shot unknown-column response latches both flags while a later 201 actually authorizes ACK', async () => {
    // This fake deliberately accepts device_id on the next POST. It is not evidence of a real schema change.
    await seed();
    const product = await db.products.get('p1');
    postReply = (_rows, attempt) => attempt === 1 ? fail(missing('device_id')) : accepted();
    await syncNow(CFG);
    expect(posts()).toHaveLength(2);
    expect(posts()[1].payload![0]).toHaveProperty('device_id');
    expect(posts()[1].payload![0]).not.toHaveProperty('record_updated_at');
    expect(posts()[1].payload![0]).not.toHaveProperty('schema_version');
    expect(posts()[1].payload![0].data).toEqual(product);
    expect(await pendingCount()).toBe(0);
    expect(gets()[0].select).toBe(LEGACY);
    await seed('p2');
    await syncNow(CFG);
    expect(posts()).toHaveLength(3);
    expect(posts()[2].payload![0]).not.toHaveProperty('record_updated_at');
    expect(posts()[2].payload![0]).not.toHaveProperty('schema_version');
    await evidence('synthetic-only-push-transient-unknown-then-201');
  });

  it('synthetic long error text exposes the 300-character snippet boundary before push matching', async () => {
    await seed();
    const text = JSON.stringify({ code: 'PGRST204', details: 'x'.repeat(350),
      message: 'Could not find the record_updated_at column in the schema cache' });
    postReply = () => fail(text);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase 400: ${text.slice(0, 300)}`);
    expect(posts()).toHaveLength(2);
    expect(posts()[1].payload![0]).not.toHaveProperty('record_updated_at');
    expect(posts()[1].payload![0]).not.toHaveProperty('schema_version');
    expect(await pendingCount()).toBe(1);
    expectNoCompletion();
    await evidence('synthetic-only-push-truncated-column-name', error);
  });

  const unrelated = [
    ['parse-400', 400, JSON.stringify({ code: 'PGRST100', message: 'Could not parse record_updated_at filter' })],
    ['permission-403', 403, JSON.stringify({ code: '42501', message: 'permission denied for record_updated_at' })],
    ['server-500', 500, JSON.stringify({ code: 'XX000', message: 'record_updated_at service unavailable' })],
    ['postgres-42703-push', 400, JSON.stringify({ code: '42703', message: 'column record_updated_at does not exist' })]
  ] as const;
  it.each(unrelated)('%s does not set push or pull fallback flags', async (id, status, text) => {
    await seed();
    const queue = await db.outbox.toArray();
    postReply = () => fail(text, status);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase ${status}: ${text}`);
    expect(posts()).toHaveLength(1);
    expect(await db.outbox.toArray()).toEqual(queue);
    expect(store.has('yh-sync-warn')).toBe(false);
    expectNoCompletion();
    postReply = () => accepted();
    await syncNow(CFG);
    expect(posts()).toHaveLength(2);
    expect(posts()[1].payload![0]).toHaveProperty('record_updated_at');
    expect(posts()[1].payload![0]).toHaveProperty('schema_version');
    expect(gets().map((call) => call.select)).toEqual([FULL]);
    await evidence(`push-unrelated-${id}-then-retry`, error);
  });

  it('network failure does not latch; a failed fallback retry propagates its final permission error', async () => {
    await seed();
    const queue = await db.outbox.toArray();
    postReply = () => { throw new TypeError('Failed to fetch'); };
    const network = await failure(syncNow(CFG));
    expect(network.message).toBe('Failed to fetch');
    expect(posts()).toHaveLength(1);
    expect(store.has('yh-sync-warn')).toBe(false);
    expect(await db.outbox.toArray()).toEqual(queue);
    const denied = JSON.stringify({ code: '42501', message: 'permission denied after compatibility retry' });
    postReply = (_rows, attempt) => attempt === 2 ? fail(missing('record_updated_at')) : fail(denied, 403);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase 403: ${denied}`);
    expect(posts()).toHaveLength(3);
    expect(posts()[1].payload![0]).toHaveProperty('record_updated_at');
    expect(posts()[2].payload![0]).not.toHaveProperty('record_updated_at');
    expect(posts()[2].payload![0]).toHaveProperty('schema_version');
    expect(await db.outbox.toArray()).toEqual(queue);
    expectNoCompletion();
    await evidence('push-network-then-fallback-permission-failure', error);
  });
});

describe('G40 pull error response audit', () => {
  it.each(['PGRST204', '42703'] as const)(
    '%s naming record_updated_at retries the actual response path once and shares the record flag with push', async (code) => {
      const remote = makeProduct('remote-product', { name: 'fake-only downloaded product' });
      const text = JSON.stringify({ code, message: 'column yh_records.record_updated_at does not exist' });
      getReply = (params) => params.get('select')!.split(',').includes('record_updated_at') ? fail(text) :
        page([{ id: 'product:remote-product', record_id: 'remote-product', kind: 'product', data: remote,
          updated_at: 9000, deleted: false }]);
      const result = await syncNow(CFG);
      expect(result.pulled).toBe(1);
      expect(gets().map((call) => call.select)).toEqual([FULL, LEGACY]);
      expect(await db.products.get('remote-product')).toEqual(remote);
      expect(store.get('yh-sync-last-pull')).toBe('9000');
      expect(store.get('yh-sync-warn')).toContain('拉取已降级');
      await seed('next-local');
      getReply = () => page();
      await syncNow(CFG);
      expect(posts()).toHaveLength(1);
      expect(posts()[0].payload![0]).not.toHaveProperty('record_updated_at');
      expect(posts()[0].payload![0]).toHaveProperty('schema_version');
      expect(gets().at(-1)?.select).toBe(LEGACY);
      await evidence(`pull-${code}-then-shared-push-flag`);
    }
  );

  const unrelated = [
    ['unknown-device-column', 400, missing('device_id')],
    ['unknown-schema-column', 400, missing('schema_version')],
    ['unknown-postgres-column', 400, JSON.stringify({ code: '42703', message: 'column device_id does not exist' })],
    ['permission-mentions-record', 403, JSON.stringify({ code: '42501', message: 'permission denied for record_updated_at' })],
    ['parse-mentions-record', 400, JSON.stringify({ code: 'PGRST100', message: 'invalid record_updated_at filter' })],
    ['server-mentions-record', 500, JSON.stringify({ code: 'XX000', message: 'record_updated_at service unavailable' })]
  ] as const;
  it.each(unrelated)('%s is propagated once without changing the next select', async (id, status, text) => {
    getReply = () => fail(text, status);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase ${status}: ${text}`);
    expect(gets().map((call) => call.select)).toEqual([FULL]);
    expect(store.has('yh-sync-warn')).toBe(false);
    expectNoCompletion();
    getReply = () => page();
    await syncNow(CFG);
    expect(gets().map((call) => call.select)).toEqual([FULL, FULL]);
    await evidence(`pull-unrelated-${id}-then-retry`, error);
  });

  it('network failure keeps the full select for the next run', async () => {
    getReply = () => { throw new TypeError('Failed to fetch'); };
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe('Failed to fetch');
    expect(gets()).toHaveLength(1);
    expect(store.has('yh-sync-warn')).toBe(false);
    expectNoCompletion();
    getReply = () => page();
    await syncNow(CFG);
    expect(gets().map((call) => call.select)).toEqual([FULL, FULL]);
    await evidence('pull-network-then-retry', error);
  });

  it('a genuine missing-column-shaped first error does not hide a different retry failure', async () => {
    const denied = JSON.stringify({ code: '42501', message: 'permission denied after pull compatibility retry' });
    getReply = (_params, attempt) => attempt === 1 ? fail(missing('record_updated_at')) : fail(denied, 403);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase 403: ${denied}`);
    expect(gets().map((call) => call.select)).toEqual([FULL, LEGACY]);
    expectNoCompletion();
    expect(await db.products.count()).toBe(0);
    await evidence('pull-fallback-final-permission-error', error);
  });

  it('synthetic transient contrary wording stays latched after a fake 200 despite no ongoing column rejection', async () => {
    const text = JSON.stringify({ code: '42501',
      message: 'Access to record_updated_at denied because role audit_reader does not exist' });
    getReply = (_params, attempt) => attempt === 1 ? fail(text, 403) : page();
    await syncNow(CFG);
    await syncNow(CFG);
    expect(gets().map((call) => call.select)).toEqual([FULL, LEGACY, LEGACY]);
    expect(store.get('yh-sync-warn')).toContain('拉取已降级');
    expect(store.get('yh-sync-last-sync')).toBeTruthy();
    await evidence('synthetic-only-pull-transient-contrary-then-200');
  });

  it('synthetic long error with record column beyond the snippet cannot trigger pull fallback', async () => {
    const text = JSON.stringify({ code: 'PGRST204', details: 'x'.repeat(350),
      message: 'Could not find the record_updated_at column in the schema cache' });
    getReply = () => fail(text);
    const error = await failure(syncNow(CFG));
    expect(error.message).toBe(`Supabase 400: ${text.slice(0, 300)}`);
    expect(gets().map((call) => call.select)).toEqual([FULL]);
    expect(store.has('yh-sync-warn')).toBe(false);
    expectNoCompletion();
    await evidence('synthetic-only-pull-truncated-column-name', error);
  });

  it('synthetic contrary wording can latch the text matcher but its persistent 403 is still propagated', async () => {
    // Deliberately constructed, NOT an observed PostgREST response. This proves only text matching.
    const text = JSON.stringify({ code: '42501',
      message: 'Access to record_updated_at denied because role audit_reader does not exist' });
    getReply = () => fail(text, 403);
    const first = await failure(syncNow(CFG));
    expect(first.message).toBe(`Supabase 403: ${text}`);
    expect(gets().map((call) => call.select)).toEqual([FULL, LEGACY]);
    expect(store.get('yh-sync-warn')).toContain('拉取已降级');
    expectNoCompletion();
    const second = await failure(syncNow(CFG));
    expect(second.message).toBe(first.message);
    expect(gets().map((call) => call.select)).toEqual([FULL, LEGACY, LEGACY]);
    expectNoCompletion();
    await evidence('synthetic-only-pull-contrary-wording-persistent', second);
  });
});
