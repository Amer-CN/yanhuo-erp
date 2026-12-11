// 云同步：本地优先 + 发件箱推送 + 增量拉取。
// 后端：Supabase（PostgREST）。配置只存 localStorage，不写进会被同步的设置表。

import { db } from './db';
import { refreshClosedSessionSummaryAfterRemoteUndo, refreshClosedSummariesAfterOpeningStock } from './repo';
import {
  SKIP_SETTINGS,
  UNKNOWN_KINDS_KEY,
  enqueueInTx,
  pendingCount,
  syncWanted
} from './outbox';
import { DEFAULT_SYNC } from './syncDefaults';
import { mergeSessionPair } from './sessionLogic';
import { businessTime, resolveRemote } from './syncResolve';
import { canonicalJson } from './canonical';
import { assertLeaseCurrent, assertWritable, assertWriteGeneration, pauseSync, readSyncControl, resumeSync, runMaintenance, runSyncExclusive } from './syncControl';
import { clearLedgerRpc, finishClearOperation, pendingClear, protocolScope, readProtocol, storeProtocol, type ClearReceipt, type SyncProtocol } from './syncProtocol';
import { clearLocalSafely, completeRecoveryCleanup } from './dataRecovery';
import { pushReconnectBaseline } from './syncReconcile';
import type { SyncLease } from './syncTypes';
import { fenToStr, isoToLocalDate, isoToTime, localDate } from './util';
import type { OutboxRow, RemotePendingLine, SyncConflictRow } from './db';
import type { Table } from 'dexie';
import type { Batch, SaleLine, SalesOrder, Session } from './types';
import {
  compareLineSetAndTotal,
  nextUndoUpdatedAt,
  orderLineFingerprint,
  remoteOrderVersionKey,
  type RemoteOrderUndoRow
} from './remoteOrderUndo';

export type { SyncConfig } from './syncTypes';
import type { SyncConfig } from './syncTypes';

export interface SyncStatus {
  configured: boolean;
  online: boolean;
  syncing: boolean;
  pending: number;
  lastSyncAt: number | null;
  error: string | null;
}

/**
 * H3：本轮「被远端改变」的一条记录。
 *
 * **为什么只收三种**（其余一律不报）：
 * 1. `overwritten`：本地**本来就有**、且内容真的不同，被远端覆盖（典型：对方改了商品标价）；
 * 2. `removed`：本地本来就有，被远端墓碑删除；
 * 3. `restored`：本地是删除态 / 曾经见过但已不存在，远端却是一条活行（典型：对方撤销了删除、
 *    或清空后对方把旧数据带回来）。
 *
 * 不报：本地本来就没有的远端新记录（对方正常开单，不是「改你的账」）、初次全量拉取、
 * 以及内容完全相同的重复应用（canonicalJson 已消除假差异）。否则每次同步都会刷屏，
 * 真正需要人看一眼的那一条反而会被淹没。
 */
export type RemoteChangeType = 'overwritten' | 'removed' | 'restored';

export interface RemoteChange {
  type: RemoteChangeType;
  kind: Kind;
  recordId: string;
  /** 产生这条撤销意图时的数据代际；恢复/清空后必须拒绝旧意图。 */
  dataGeneration?: number;
  /** 远端应用后、用户再次修改前的本机记录指纹；订单完整组另用 afterFingerprint。 */
  currentFingerprint?: string;
  /** 人能看懂的名字（商品名 / 订单时间+金额 / 场次时间）；取不到退回类型名 */
  label: string;
  /** 覆盖 / 删除前的本地快照（撤销用） */
  local?: Record<string, unknown>;
  /** 远端带来的新快照（复活时用于判方向） */
  remote?: Record<string, unknown>;
  /** 被删订单的明细快照：撤销删除时一并还原，否则单回来了、钱却没了 */
  children?: Record<string, unknown>[];
  /** 完整订单撤销能力；旧订单/不完整明细只允许查看。 */
  canUndo?: boolean;
  undoDisabledReason?: string;
  undoVersionKey?: string;
  afterFingerprint?: string;
}

/** 一轮同步里三类「对方改动」的集合 */
export interface RemoteImpact {
  overwritten: RemoteChange[];
  removed: RemoteChange[];
  restored: RemoteChange[];
}

export function emptyRemoteImpact(): RemoteImpact {
  return { overwritten: [], removed: [], restored: [] };
}

/** 把一页/一轮的 impact 合并进累计结果（顺序：删除 → 覆盖 → 复活） */
export function mergeRemoteImpact(target: RemoteImpact, from: RemoteImpact): RemoteImpact {
  target.overwritten.push(...from.overwritten);
  target.removed.push(...from.removed);
  target.restored.push(...from.restored);
  return target;
}

/** 把三类合成一条时间序列表（Toast / 角标只关心「一共几条」） */
export function remoteChangeList(impact: RemoteImpact): RemoteChange[] {
  return [...impact.removed, ...impact.overwritten, ...impact.restored];
}

const LS = {
  url: 'yh-sync-url',
  anonKey: 'yh-sync-anon',
  ledger: 'yh-sync-ledger',
  lastPull: 'yh-sync-last-pull',
  /** 复合游标的第二列：与 lastPull 一起定位「拉到哪里了」 */
  lastPullId: 'yh-sync-last-pull-id',
  /** 已处理过的「清空账本」标记值；标记换了新值就整库重放一次 */
  clearedAt: 'yh-sync-cleared-at',
  /** 上次「每日首次全量重放」的**本地日期**（yyyy-mm-dd，见 `localDate()`） */
  lastReplay: 'yh-sync-last-replay',
  /**
   * 每日重放的**续扫游标**（JSON `{ts,id}`）。
   *
   * 账本超过 `MAX_PAGES × PAGE_SIZE` 行时一轮重放扫不完。没有这个游标就只能每轮从 0 重来：
   * 前 1 万行每轮白扫一遍，第 1 万行之后的旧数据永远轮不到（见 H-1）。有它就能跨轮续扫。
   */
  lastReplayCursor: 'yh-sync-last-replay-cursor',
  /** 缺父补查轮转点：长期缺失的前 100 个父单不能饿死后续待决。 */
  parentLookupAfter: 'yh-sync-parent-lookup-after',
  /** 首次下载跨页配额/待决时保持未完成，重启也不能用 lastSync 冒充完成。 */
  initialPending: 'yh-sync-initial-pending',
  lastSync: 'yh-sync-last-sync',
  error: 'yh-sync-error',
  warn: 'yh-sync-warn',
  disabled: 'yh-sync-disabled'
};

/**
 * 「清空账本」标记行 id 的前缀。
 * 清空是绝对操作，不能只靠 updated_at 水位传播：另一台设备时钟偏快时，
 * 它的水位会高于 tombstone 的 updated_at，那些行永远落在水位以下（且不会自愈）。
 * 所以清空后额外写一条固定 id 的标记行，其它设备看到标记值变化就整库重放一次。
 */
const CLEAR_MARKER_PREFIX = '__ledger_cleared__';

// 设备身份 / 本机操作人 / 设备级诊断不参与云同步：名单见 `outbox.SKIP_SETTINGS`。
// 放在 outbox 是为了让入队处也能用同一份名单（L-2：不该同步的键连发件箱都不进）。

/** 一次推送的发件箱批量上限 */
const OUTBOX_BATCH = 300;
/** 单次同步的重试次数 */
const MAX_ATTEMPTS = 4;
/** 拉取分页的最大页数 */
const MAX_PAGES = 20;
/** 拉取分页的页大小 */
const PAGE_SIZE = 500;
/** 一轮（含每日重放）最多补查这些不同父单，每个请求最多 50 个。 */
const PARENT_LOOKUP_MAX = 100;
const PARENT_LOOKUP_BATCH = 50;
/** 待决容量只保护存储，不允许超限静默丢行。 */
const PENDING_LINES_MAX = 10_000;
/** 错误响应文本的截断长度 */
const ERROR_SNIPPET_LEN = 300;
/** 单次 HTTP 请求的超时（毫秒）：弱网下避免连接挂住、把 busy 锁死在「同步中」 */
const REQUEST_TIMEOUT_MS = 15_000;
/** 未知 kind 最多保留的 id 数（只表示条数，不表方向） */
const UNKNOWN_KIND_KEEP = 20;
/** 非法远端行诊断最多保留的条数 */
const INVALID_REMOTE_KEEP = 20;

/**
 * 拉取重叠窗口（毫秒）。
 *
 * 云端 `updated_at` 由**推送端**的 `Date.now()` 生成，而本地水位同样来自这些客户端时间戳
 * （包含本机自己推上去的行）。设 B 的时钟比 A 快 Δ：B 推送后水位 ≈「未来时间」，
 * A 在 Δ 内推送的行时间戳低于水位，**永远不会被 B 拉到**，且水位只会上涨、不会自愈。
 *
 * 本机不是推送侧、无法改服务端时间（不改 `supabase/schema.sql`），所以采用过渡方案：
 * 每轮拉取的**起点**回退 `OVERLAP_MS` 重放一小段，用重叠窗口吸收设备时钟偏斜；
 * 重复应用由 `applyRemoteBatch` 的幂等写（bulkPut / delete）吸收，代价只是多扫几行。
 *
 * 注意：重叠只作用于「本轮第一个请求的起点」。持久化游标仍按真实行尾推进
 * （见 `nextCursor` / `setLastPullCursor`），绝不能把回退后的起点写回游标，
 * 否则每轮都会重复拉同一段、永远推进不了。
 */
const OVERLAP_MS = 5 * 60 * 1000;

/**
 * 回推节流（毫秒）：同一记录在该时间内最多回推一次。
 * 两台设备互判「本地较新」时若每轮都回推，会变成无限对推（互相喂数据、互相触发同步）。
 */
const REPUSH_THROTTLE_MS = 30_000;
/** 回推节流表的清理阈值：超过后清掉已过期的键，避免长期运行后 Map 无界增长 */
const REPUSH_PRUNE_AT = 500;
/**
 * 单轮回推上限。
 *
 * 重放轮现在也会回推（M-1），第一次全量重放可能一次命中大量 `keep-local`；
 * 每轮只推这么多，剩下的下一轮继续推（节流表只在成功入队后才记，未选中的下一轮立刻就能推），
 * 避免一次把发件箱灌进上千行、把推送队列堵住。
 */
const REPUSH_MAX_PER_PASS = 200;

export function getSyncConfig(): SyncConfig | null {
  try {
    if (localStorage.getItem(LS.disabled) === '1') return null;
    return getStoredSyncConfig();
  } catch { return null; }
}

export function getStoredSyncConfig(): SyncConfig | null {
  try {
    const url = localStorage.getItem(LS.url)?.trim().replace(/\/+$/, '');
    const anonKey = localStorage.getItem(LS.anonKey)?.trim();
    const ledgerKey = localStorage.getItem(LS.ledger)?.trim();
    if (url && anonKey && ledgerKey) return { url, anonKey, ledgerKey };

    // 没手动配置就用内置配置：打开即同步，零设置
    if (DEFAULT_SYNC.url && DEFAULT_SYNC.anonKey && DEFAULT_SYNC.ledgerKey) {
      return {
        url: DEFAULT_SYNC.url,
        anonKey: DEFAULT_SYNC.anonKey,
        ledgerKey: DEFAULT_SYNC.ledgerKey
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function isDefaultSyncConfig(): boolean {
  const cfg = getSyncConfig();
  return Boolean(
    cfg &&
      cfg.url === DEFAULT_SYNC.url &&
      cfg.anonKey === DEFAULT_SYNC.anonKey &&
      cfg.ledgerKey === DEFAULT_SYNC.ledgerKey
  );
}

export async function saveSyncConfig(cfg: SyncConfig): Promise<void> {
  const current = getStoredSyncConfig();
  const control = await readSyncControl();
  const cap = await readProtocol(cfg);
  if (current && protocolScope(current) !== protocolScope(cfg) && !cap.ledgerScoped) {
    throw new Error('云端账本隔离迁移尚未完成，暂不能切换账本');
  }
  const paused = await db.transaction('rw', db.syncMeta, async () => {
    const latest = await readSyncControl();
    if (latest.generation !== control.generation || latest.maintenance || (latest.paused && latest.reason !== 'user')) {
      throw new Error('同步暂停状态已改变，请先预览并确认重新连接的数据差异');
    }
    return pauseSync('user');
  });
  localStorage.setItem(LS.url, cfg.url.trim().replace(/\/+$/, ''));
  localStorage.setItem(LS.anonKey, cfg.anonKey.trim());
  localStorage.setItem(LS.ledger, cfg.ledgerKey.trim());
  localStorage.removeItem(LS.disabled);
  await resumeSync(paused.generation);
}

export async function clearSyncConfig(): Promise<void> {
  await db.transaction('rw', db.syncMeta, async () => {
    if (!(await readSyncControl()).paused) await pauseSync('user');
  });
  localStorage.removeItem(LS.lastPull);
  localStorage.removeItem(LS.lastPullId);
  localStorage.removeItem(LS.clearedAt);
  localStorage.removeItem(LS.lastReplay);
  localStorage.removeItem(LS.lastReplayCursor);
  localStorage.removeItem(LS.parentLookupAfter);
  localStorage.removeItem(LS.initialPending);
  localStorage.removeItem(LS.lastSync);
  localStorage.removeItem(LS.error);
  localStorage.setItem(LS.disabled, '1');
}

export function makeLedgerKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function lastPullAt(): number {
  return Number(localStorage.getItem(LS.lastPull) ?? 0) || 0;
}

function lastPullId(): string {
  return localStorage.getItem(LS.lastPullId) ?? '';
}

/** 持久化复合游标：时间水位沿用旧键，id 存新键（老版本只读旧键，不受影响） */
function setLastPullCursor(cursor: PullCursor): void {
  localStorage.setItem(LS.lastPull, String(cursor.ts));
  localStorage.setItem(LS.lastPullId, cursor.id);
}

function clearedMark(): number {
  return Number(localStorage.getItem(LS.clearedAt) ?? 0) || 0;
}

/** 上次「每日首次全量重放」的本地日期；没做过返回 null */
function lastReplayDate(): string | null {
  return localStorage.getItem(LS.lastReplay);
}

/** 落「今天已重放」标记；隐私模式（localStorage 抛错）忽略，最多是下次多扫一轮 */
function setLastReplayDate(value: string): void {
  try {
    localStorage.setItem(LS.lastReplay, value);
  } catch {
    /* 隐私模式忽略 */
  }
}

/**
 * 重放的续扫游标：上一轮因页数配额用满而中断时，从扫到的位置接着扫。
 * 读不到 / 坏值一律当作「从 0 开始」——重放本身幂等，多扫一轮不会写坏数据。
 */
function lastReplayCursor(): PullCursor {
  try {
    const raw = localStorage.getItem(LS.lastReplayCursor);
    if (!raw) return { ts: 0, id: '' };
    const parsed = JSON.parse(raw) as { ts?: unknown; id?: unknown };
    return {
      ts: Number(parsed?.ts) || 0,
      id: typeof parsed?.id === 'string' ? parsed.id : ''
    };
  } catch {
    return { ts: 0, id: '' };
  }
}

function setLastReplayCursor(cursor: PullCursor): void {
  try {
    localStorage.setItem(LS.lastReplayCursor, JSON.stringify(cursor));
  } catch {
    /* 隐私模式忽略：退化成下次从 0 重扫，只多花请求，不写坏数据 */
  }
}

function clearLastReplayCursor(): void {
  try {
    localStorage.removeItem(LS.lastReplayCursor);
  } catch {
    /* 隐私模式忽略 */
  }
}

function setClearedMark(value: number): void {
  localStorage.setItem(LS.clearedAt, String(value));
}

/** 标记行 id 带上账本码：id 是远端主键，多个账本共用一张表时不能互相覆盖 */
function clearMarkerId(ledgerKey: string): string {
  return `${CLEAR_MARKER_PREFIX}:${ledgerKey}`;
}

/** 标记行只用于「通知其它设备重放」，绝不写业务表 */
function isClearMarkerRow(row: { id?: string }): boolean {
  return typeof row.id === 'string' && row.id.startsWith(`${CLEAR_MARKER_PREFIX}:`);
}

/** 取标记行里「这次清空」的值；data.clearedAt 缺失（旧格式）时退回 updated_at */
function clearMarkValue(row: { updated_at?: number; data?: unknown }): number {
  const data = row.data as { clearedAt?: unknown } | null | undefined;
  const fromData = Number(data?.clearedAt);
  if (Number.isFinite(fromData) && fromData > 0) return fromData;
  return Number(row.updated_at) || 0;
}

/** 降级提示写一次诊断键；隐私模式（localStorage 抛错）忽略 */
function warnDegraded(text: string): void {
  try {
    localStorage.setItem(LS.warn, text);
  } catch {
    /* 隐私模式忽略 */
  }
}

/**
 * 非法远端行诊断：与 `warnDegraded` 共用 `yh-sync-warn` 键，按行累计、**最多保留 20 条**。
 * 每条都带 `kind:recordId`，设置页把该键原样展示，发现脏数据时能直接在控制台定位行。
 * 诊断本身绝不影响同步（写不进去就静默跳过）。
 */
function warnInvalidRemote(kind: string, recordId: string): void {
  appendWarn(`拉取到非法数据已跳过：${kind}:${recordId}`);
}

/** 追加一条诊断（按行去重、最多 20 条）；隐私模式忽略 */
function appendWarn(line: string): void {
  try {
    const prev = localStorage.getItem(LS.warn) ?? '';
    const items = prev ? prev.split('\n') : [];
    if (items.includes(line)) return;
    items.push(line);
    localStorage.setItem(LS.warn, items.slice(-INVALID_REMOTE_KEEP).join('\n'));
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 同一类提示只保留最新一条：每轮同步都会写，整表追加会把真正要看的非法行挤掉 */
function replaceWarnByPrefix(prefix: string, line: string): void {
  try {
    const prev = localStorage.getItem(LS.warn) ?? '';
    const items = prev ? prev.split('\n').filter((l) => !l.startsWith(prefix)) : [];
    items.push(line);
    localStorage.setItem(LS.warn, items.slice(-INVALID_REMOTE_KEEP).join('\n'));
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 删掉某一类提示（条件已不成立时用，避免设置页挂着过期告警） */
function clearWarnByPrefix(prefix: string): void {
  try {
    const prev = localStorage.getItem(LS.warn) ?? '';
    if (!prev) return;
    const items = prev.split('\n').filter((l) => !l.startsWith(prefix));
    if (items.length === 0) localStorage.removeItem(LS.warn);
    else localStorage.setItem(LS.warn, items.join('\n'));
  } catch {
    /* 隐私模式忽略 */
  }
}

const WARN_SKIPPED_PREFIX = '本轮拉取有 ';
const WARN_REPLAY_PREFIX = '全量校对本轮未完成';

/**
 * 拉取侧「没落到业务表」的行数诊断（L-4）。
 *
 * `pulled` 以前按「读到的行数」累加，pending（本地待推送）与非法行都被算进去，
 * 排查「为什么没看到这条」时会被日志误导。现在两者单独计数写在这里。
 * 归零时把旧提示删掉，避免设置页一直挂着过期的告警。
 */
function warnSkippedRows(skippedPending: number, skippedInvalid: number): void {
  const total = skippedPending + skippedInvalid;
  if (total === 0) {
    clearWarnByPrefix(WARN_SKIPPED_PREFIX);
    return;
  }
  replaceWarnByPrefix(
    WARN_SKIPPED_PREFIX,
    `${WARN_SKIPPED_PREFIX}${total} 行未应用（本地待推送 ${skippedPending} 行 / 非法 ${skippedInvalid} 行）`
  );
}

/** 账本超过一页配额、本轮全量校对没扫完：写一条可见诊断，别让它静默（H-1） */
function warnReplayIncomplete(scannedAt: number): void {
  replaceWarnByPrefix(
    WARN_REPLAY_PREFIX,
    `${WARN_REPLAY_PREFIX}：数据量大，已扫至 ${scannedAt}，下次同步继续`
  );
}

export function lastSyncAt(): number | null {
  const v = Number(localStorage.getItem(LS.lastSync) ?? 0);
  return v || null;
}

export function lastSyncError(): string | null {
  return localStorage.getItem(LS.error);
}

/* ------------------------------------------------------------------ REST */

const runLeases = new WeakMap<SyncConfig, SyncLease>();
const runProtocols = new WeakMap<SyncConfig, SyncProtocol>();
interface SyncBinding { key: 'sync-binding'; scope: string; clearEpoch: number }
const bindings = db.table<SyncBinding, string>('syncMeta');
interface ClearReplayObligation {
  key: string;
  kind: 'clear-replay';
  scope: string;
  clearEpoch: number;
  clearedAt: number;
  cursor: PullCursor;
}
const clearReplays = db.table<ClearReplayObligation, string>('syncMeta');
const clearReplayKey = (cfg: SyncConfig): string => `clear-replay:${protocolScope(cfg)}`;
interface PullScanResume { key: string; clearEpoch: number; cursor: PullCursor }
const pullScans = db.table<PullScanResume, string>('syncMeta');
const pullScanKey = (cfg: SyncConfig): string => `pull-scan:${protocolScope(cfg)}`;

async function clearReplayObligation(cfg: SyncConfig): Promise<ClearReplayObligation | undefined> {
  const row = await clearReplays.get(clearReplayKey(cfg));
  if (row && (row.scope !== protocolScope(cfg) || row.clearEpoch !== (runProtocols.get(cfg)?.clearEpoch ?? 0))) {
    throw new Error('清空重放的账本或代际已变化，请先核对并重新连接');
  }
  return row;
}

async function negotiateProtocol(cfg: SyncConfig, lease: SyncLease): Promise<void> {
  const cap = await readProtocol(cfg, lease.signal);
  await assertLeaseCurrent(lease);
  const scope = protocolScope(cfg);
  const stale = await db.transaction('rw', [db.outbox, db.syncMeta], async () => {
    await assertLeaseCurrent(lease);
    const binding = await bindings.get('sync-binding');
    const queued = await db.outbox.toArray();
    if ((binding && binding.scope !== scope) || queued.some((row) =>
      (row.clearEpoch ?? 0) !== cap.clearEpoch || (row.scope !== undefined && row.scope !== scope))) return true;
    await bindings.put({ key: 'sync-binding', scope, clearEpoch: cap.clearEpoch });
    await storeProtocol(cfg, cap);
    return false;
  });
  if (stale) {
    await pauseSync('云端账本或清空代际已变化，请先核对并重新连接');
    localStorage.setItem(LS.disabled, '1');
    throw new Error('云端清空代际或账本已变化，本地待推送记录已保留，请先核对');
  }
  runProtocols.set(cfg, cap);
}

async function assertLease(lease?: SyncLease): Promise<void> {
  if (lease) await assertLeaseCurrent(lease);
}

/** Synchronous browser markers share the control read lock with the final lease check. */
async function writeRunMarkers(lease: SyncLease | undefined, write: () => void): Promise<void> {
  await db.transaction('r', db.syncMeta, async () => {
    await assertLease(lease);
    write();
  });
}

async function rest<T = unknown>(
  cfg: SyncConfig,
  path: string,
  init?: RequestInit,
  lease: SyncLease | undefined = runLeases.get(cfg)
): Promise<T> {
  await assertLease(lease);
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(lease?.signal.reason);
  if (lease?.signal.aborted) forwardAbort();
  else lease?.signal.addEventListener('abort', forwardAbort, { once: true });
  const timer: ReturnType<typeof setTimeout> = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS
  );
  try {
    const res = await fetch(`${cfg.url}/rest/v1/${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        apikey: cfg.anonKey,
        // 旧版 anon key 是 JWT（eyJ...），新 publishable key 不是 JWT，
        // 后者只放在 apikey 头里，避免被 PostgREST 当成坏 token。
        ...(cfg.anonKey.startsWith('eyJ') ? { Authorization: `Bearer ${cfg.anonKey}` } : {}),
        'Content-Type': 'application/json',
        'x-ledger-key': cfg.ledgerKey,
        ...(init?.headers ?? {})
      }
    });
    if (!res.ok) {
      const text = (await res.text()).slice(0, ERROR_SNIPPET_LEN);
      throw new Error(`Supabase ${res.status}: ${text}`);
    }
    const text = await res.text();
    await assertLease(lease);
    return (text ? JSON.parse(text) : null) as T;
  } catch (e) {
    await assertLease(lease);
    // 超时统一转成可读文案：调用方（useSync）会按退避重试，不会静默挂住
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error('云端无响应（超时），稍后自动重试');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    lease?.signal.removeEventListener('abort', forwardAbort);
  }
}

/* ------------------------------------------------------------------ 记录映射 */

export type Kind = 'product' | 'batch' | 'order' | 'line' | 'adjustment' | 'session' | 'setting';

/** 记录类型 → 本地表；同步的读写按类型批量合并，避免逐条往返。 */
const TABLE_BY_KIND: Record<Kind, Table<any, any>> = {
  product: db.products,
  batch: db.batches,
  order: db.orders,
  line: db.lines,
  adjustment: db.adjustments,
  session: db.sessions,
  setting: db.settings
};

const KNOWN_KINDS = new Set<Kind>(Object.keys(TABLE_BY_KIND) as Kind[]);

const RECORD_TABLES = [
  db.products,
  db.batches,
  db.orders,
  db.lines,
  db.adjustments,
  db.sessions,
  db.settings,
  db.syncMeta
];

/** 在调用方的事务内按类型批量读取本地记录；缺失的 id 不放进结果。 */
async function getLocalMany(
  rows: { kind: Kind; recordId: string }[]
): Promise<Map<string, unknown>> {
  const idsByKind = new Map<Kind, string[]>();
  for (const row of rows) {
    if (row.kind === 'setting' && SKIP_SETTINGS.has(row.recordId)) continue;
    const ids = idsByKind.get(row.kind) ?? [];
    ids.push(row.recordId);
    idsByKind.set(row.kind, ids);
  }

  const found = new Map<string, unknown>();
  for (const [kind, ids] of idsByKind) {
    const locals = await TABLE_BY_KIND[kind].bulkGet(ids);
    ids.forEach((id, i) => {
      if (locals[i] !== undefined) found.set(`${kind}:${id}`, locals[i]);
    });
  }
  return found;
}

interface RemoteRow {
  id: string;
  record_id: string;
  kind: Kind;
  data: unknown;
  updated_at: number;
  /** 业务修改时间（毫秒）；远端没加该列时拉取会降级为不含该列的列清单，此处缺省 */
  record_updated_at?: number;
  deleted: boolean;
}

interface PushRow {
  id: string;
  record_id: string;
  ledger: string;
  kind: Kind;
  data: unknown;
  updated_at: number;
  record_updated_at?: number;
  schema_version?: number;
  clear_epoch?: number;
  device_id: string;
  deleted: boolean;
}

/** record_updated_at / schema_version 列在当前远端缺失时降级为旧格式（只提示一次） */
let recordColumnMissing = false;
let schemaColumnMissing = false;

/** PGRST204 表示列不存在；按错误文本判断缺的是哪一列 */
function missingColumns(e: unknown): 'record' | 'schema' | 'both' | null {
  const msg = e instanceof Error ? e.message : String(e);
  if (!msg.includes('PGRST204')) return null;
  const record = msg.includes('record_updated_at');
  const schema = msg.includes('schema_version');
  if (record && schema) return 'both';
  if (record) return 'record';
  if (schema) return 'schema';
  return 'both';
}

function stripMissingColumns(rows: PushRow[]): PushRow[] {
  return rows.map((row) => {
    const copy = { ...row };
    if (recordColumnMissing) delete copy.record_updated_at;
    if (schemaColumnMissing) delete copy.schema_version;
    return copy;
  });
}

async function postPayload(cfg: SyncConfig, rows: PushRow[], lease?: SyncLease): Promise<void> {
  const protocol = runProtocols.get(cfg);
  await rest(cfg, `yh_records?on_conflict=${protocol?.conflictTarget ?? 'id'}`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal',
      ...(protocol?.protocolVersion === 2 ? { 'x-yh-clear-epoch': String(protocol.clearEpoch) } : {}) },
    body: JSON.stringify(rows)
  }, lease);
}

/** 按发件箱行组装推送 payload；本地缺失/删除的统一标 deleted */
function buildPushPayload(
  rows: OutboxRow[],
  locals: Map<string, unknown>,
  cfg: SyncConfig,
  deviceId: string
): PushRow[] {
  const payload: PushRow[] = [];

  for (const row of rows) {
    if (row.kind === 'setting' && SKIP_SETTINGS.has(row.recordId)) continue;
    const local = row.op === 'delete' ? undefined : locals.get(`${row.kind}:${row.recordId}`);
    const payloadRow: PushRow = {
      id: `${row.kind}:${row.recordId}`,
      record_id: row.recordId,
      ledger: cfg.ledgerKey,
      kind: row.kind,
      data: local ?? {},
      // 推送时刻只做增量水位；业务时间单独放 record_updated_at
      updated_at: Date.now(),
      device_id: deviceId,
      deleted: row.op === 'delete' || !local
    };
    // 已确认远端缺列后，后续批次直接从 payload 里省掉，避免每次都先撞一次 400
    if (!recordColumnMissing) {
      payloadRow.record_updated_at = local ? businessTime(local) : 0;
    }
    if (!schemaColumnMissing) payloadRow.schema_version = 2;
    if (runProtocols.get(cfg)?.protocolVersion === 2) payloadRow.clear_epoch = row.clearEpoch ?? 0;
    payload.push(payloadRow);
  }
  return payload;
}

/** 推送 payload：缺列时降级重试；重试次数与缺列标志位的语义保持不变 */
async function postWithSchemaFallback(cfg: SyncConfig, payload: PushRow[], lease?: SyncLease): Promise<void> {
  if (payload.length === 0) return;
  let rowsToSend = payload;
  let attempts = 0;
  while (attempts < MAX_ATTEMPTS) {
    attempts++;
    try {
      await postPayload(cfg, rowsToSend, lease);
      break;
    } catch (e) {
      await assertLease(lease);
      const missing = missingColumns(e);
      if (!missing) throw e;

      const before = `${recordColumnMissing}/${schemaColumnMissing}`;
      if (missing === 'record' || missing === 'both') recordColumnMissing = true;
      if (missing === 'schema' || missing === 'both') schemaColumnMissing = true;
      if (`${recordColumnMissing}/${schemaColumnMissing}` === before) throw e;

      warnDegraded('远端缺少 record_updated_at 或 schema_version 列，已降级推送');
      rowsToSend = stripMissingColumns(payload);
      if (attempts >= MAX_ATTEMPTS) throw e;
    }
  }
}

async function pushOutbox(cfg: SyncConfig, deviceId: string, lease = runLeases.get(cfg)): Promise<number> {
  // 队列版本与业务快照必须一起读：两次独立事务会把旧 op 与新业务值拼成错误 payload。
  const { rows, locals } = await db.transaction('r', [db.outbox, ...RECORD_TABLES], async () => {
    await assertLease(lease);
    const rows = await db.outbox.orderBy('queuedAt').limit(OUTBOX_BATCH).toArray();
    const protocol = runProtocols.get(cfg);
    if (rows.some((row) => (row.scope !== undefined && row.scope !== protocolScope(cfg)) ||
      (row.clearEpoch ?? 0) !== (protocol?.clearEpoch ?? 0))) throw new Error('待推送账本或清空代际已变化，请重新核对');
    const locals = await getLocalMany(rows.filter((row) => row.op !== 'delete'));
    return { rows, locals };
  });
  if (rows.length === 0) return 0;

  // HTTP 在事务外等待；期间本地仍可修改并以同一 id 登记新 revision。
  const payload = buildPushPayload(rows, locals, cfg, deviceId);
  await postWithSchemaFallback(cfg, payload, lease);
  await db.transaction('rw', [db.outbox, db.syncMeta], async () => {
    await assertLease(lease);
    const current = await db.outbox.bulkGet(rows.map((row) => row.id));
    const acknowledged = rows.filter((sent, i) => {
      const row = current[i];
      if (!row) return false;
      if (sent.revision !== undefined) return row.revision === sent.revision;
      // legacy 行无版本：仅清掉仍是同一 queuedAt/op 的 legacy 行，新 revision 绝不受影响。
      return row.revision === undefined && row.queuedAt === sent.queuedAt && row.op === sent.op;
    });
    await db.outbox.bulkDelete(acknowledged.map((row) => row.id));
  });
  return payload.length;
}

/**
 * 记录本机遇到的未知 kind（新版本客户端写入的记录），最多保留 20 条 id。
 * 不写入业务表、不删除远端行；水位仍按 updated_at 推进。
 */
async function mergeUnknownKinds(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const prev = (await db.settings.get(UNKNOWN_KINDS_KEY))?.value;
  let arr: string[] = [];
  if (prev) {
    try {
      const parsed = JSON.parse(prev) as unknown;
      if (Array.isArray(parsed)) arr = parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      /* 坏值按空数组处理 */
    }
  }
  const merged = [...new Set([...arr, ...ids])].slice(-UNKNOWN_KIND_KEEP);
  await db.settings.put({ key: UNKNOWN_KINDS_KEY, value: JSON.stringify(merged) });
}

/* ------------------------------------------------------ 远端 data 校验层 */

/**
 * 字段类型：`num` 有限数字 / `str` 字符串 / `bool` 布尔 / `obj` 普通对象。
 * 远端 `data` 是 `jsonb`（`supabase/schema.sql` 无任何约束），所以入站必须自己校验：
 * 一条 `amountFen: "abc"` 或 `qtyBase: -1e9` 的脏行会让整场报表变 `NaN`，
 * 而 `keep-local` 语义又让它不会被正确版本覆盖回**来自愈**。
 */
type FieldType = 'num' | 'str' | 'bool' | 'obj' | 'array';

interface KindSchema {
  /** 必填字段：缺失或类型不符即判非法 */
  required: Record<string, FieldType>;
  /** 选填字段：缺失/`null` 放过（旧版本可能没写），存在则必须类型正确 */
  optional: Record<string, FieldType>;
}

/**
 * 各 kind 的最小可接受结构。只校验「身份 + 金额 + 数量」这些会被计算链路消费的字段，
 * 不做「字段全集」校验：新版本客户端可能加字段，多出来的字段原样保留（不丢数据）。
 */
const REMOTE_SCHEMAS: Record<Kind, KindSchema> = {
  order: {
    required: { deviceId: 'str', operator: 'str', createdAt: 'str', payMethod: 'str', totalFen: 'num' },
    optional: { sessionId: 'str', note: 'str', updatedAt: 'str', voided: 'bool', lineIds: 'array', submissionFingerprint: 'str' }
  },
  line: {
    required: { orderId: 'str', productId: 'str', qtyBase: 'num', amountFen: 'num' },
    optional: {
      unit: 'str',
      qty: 'num',
      listUnitPriceFen: 'num',
      unitPriceFen: 'num',
      discountFen: 'num',
      gift: 'bool',
      updatedAt: 'str'
    }
  },
  batch: {
    required: { productId: 'str', qtyBase: 'num', unitCostFen: 'num' },
    optional: {
      origin: 'str',
      batchNo: 'str',
      produceDate: 'str',
      expiryDate: 'str',
      supplier: 'str',
      receivedAt: 'str',
      deviceId: 'str',
      createdAt: 'str',
      updatedAt: 'str'
    }
  },
  adjustment: {
    required: { productId: 'str', qtyBase: 'num', type: 'str' },
    optional: { reason: 'str', createdAt: 'str', deviceId: 'str', updatedAt: 'str' }
  },
  product: {
    required: { name: 'str', unitBase: 'str', priceList: 'num' },
    optional: {
      category: 'str',
      boxQty: 'num',
      negotiable: 'bool',
      sample: 'bool',
      archived: 'bool',
      sortOrder: 'num',
      createdAt: 'str',
      updatedAt: 'str'
    }
  },
  session: {
    required: { deviceId: 'str', startedAt: 'str', status: 'str', updatedAt: 'str' },
    optional: {
      closedAt: 'str',
      closedBy: 'str',
      openedBy: 'str',
      patchedCount: 'num',
      note: 'str',
      summary: 'obj'
    }
  },
  setting: {
    required: { key: 'str', value: 'str' },
    optional: {}
  }
};

/** 枚举字段：值域外的字符串同样按非法处理（避免把 'Cash' 这类脏值写进报表分支） */
const ENUM_FIELDS: Partial<Record<Kind, Record<string, readonly string[]>>> = {
  order: { payMethod: ['cash', 'wechat', 'alipay'] },
  line: { unit: ['box', 'base'] },
  session: { status: ['open', 'closed'] },
  adjustment: { type: ['return', 'loss', 'correction'] },
  product: { category: ['炮', '烟花', '儿童', '组合'] }
};

function matchFieldType(value: unknown, type: FieldType): boolean {
  switch (type) {
    case 'num':
      // NaN / Infinity 会让金额链路整条变 NaN，必须挡在入库之前
      return typeof value === 'number' && Number.isFinite(value);
    case 'str':
      return typeof value === 'string';
    case 'bool':
      return typeof value === 'boolean';
    case 'obj':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value) && value.every((item) => typeof item === 'string');
    default:
      return false;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 数量/金额的业务合理性下限（不是精度校验，只挡掉明显会毁掉报表的取值）：
 * - 明细数量必须 > 0（`buildLines` 的写入侧门槛，入站保持同口径）；
 * - 金额、进货数量、单价、标价不得为负（调整量的符号由 `adjustment` 自己表达，不在这里限制）。
 */
function withinBounds(kind: Kind, obj: Record<string, unknown>): boolean {
  const num = (field: string) => obj[field] as number;
  switch (kind) {
    case 'line':
      return num('qtyBase') > 0 && num('amountFen') >= 0;
    case 'order':
      return num('totalFen') >= 0;
    case 'batch':
      if (num('qtyBase') < 0 || num('unitCostFen') < 0) return false;
      if (obj.origin !== 'opening') return true;
      // opening 的来源决定 FIFO 生效语义，必须是零成本且有明确、可解析的 ISO 时点。
      return num('unitCostFen') === 0 && typeof obj.createdAt === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(obj.createdAt) &&
        Number.isFinite(Date.parse(obj.createdAt));
    case 'product':
      return num('priceList') >= 0 && (obj.boxQty === undefined || num('boxQty') >= 0);
    default:
      return true;
  }
}

/**
 * 校验远端 `data` 并按 kind 返回可写入业务表的对象；非法返回 `null`（调用方跳过该行）。
 *
 * 规则：
 * - `data` 必须是**普通对象**：`null` / 数组 / 字符串 / 数字一律判非法（原先整体展开后 `bulkPut`
 *   会把数组下标当字段、把字符串拆成字符，落库即成脏行）；
 * - 必填字段缺失或类型不符 → 非法；选填字段存在但类型不符 → 非法；
 * - 数值字段必须 `typeof === 'number' && Number.isFinite`，字符串必须是 `string`；
 * - 枚举字段只校验**类型**：值域外的字符串会保留（新版本可能新增取值，见
 *   `warnUnknownEnumRemote`），只有非字符串才判非法；batch.origin 影响成本生效语义，
 *   仅接受缺省 / purchase / opening，不沿用其它枚举的未知值兼容。
 *
 * 墓碑（`deleted=true`）不走这里：墓碑只有 id 语义，没有 data。
 */
export function parseRemoteRecord(kind: Kind, data: unknown): Record<string, unknown> | null {
  if (!isPlainObject(data)) return null;
  const schema = REMOTE_SCHEMAS[kind];
  if (!schema) return null;

  for (const [field, type] of Object.entries(schema.required)) {
    if (!matchFieldType(data[field], type)) return null;
  }
  for (const [field, type] of Object.entries(schema.optional)) {
    const value = data[field];
    if (value === undefined || value === null) continue;
    if (!matchFieldType(value, type)) return null;
  }

  const enums = ENUM_FIELDS[kind];
  if (enums) {
    for (const field of Object.keys(enums)) {
      const value = data[field];
      if (value === undefined || value === null) continue;
      // 值域外不拒绝：只挡类型错（数字/对象冒充枚举）
      if (typeof value !== 'string') return null;
    }
  }

  if (kind === 'batch' && data.origin !== undefined &&
    data.origin !== 'purchase' && data.origin !== 'opening') return null;
  if (!withinBounds(kind, data)) return null;
  if (kind !== 'line') return data;

  // 旧明细仍有数量/金额，缺省的展示字段只按已知基本单位语义派生。
  // box 的展示数量缺失时没有箱规来源，保留缺失，不能把 qtyBase 冒充箱数。
  const line = { ...data, discountFen: data.discountFen ?? 0, gift: data.gift ?? false };
  const unit = data.unit ?? 'base';
  const unitPrice = data.unitPriceFen ?? Math.round((data.amountFen as number) / (data.qtyBase as number));
  const normalized: Record<string, unknown> = {
    ...line,
    unit,
    ...(data.qty == null && unit === 'base' ? { qty: data.qtyBase } : {}),
    unitPriceFen: unitPrice,
    listUnitPriceFen: data.listUnitPriceFen ?? unitPrice
  };
  // 有限输入做除法仍可能溢出；规范化后的声明数值也必须有限。
  for (const [field, type] of Object.entries({ ...schema.required, ...schema.optional })) {
    const value = normalized[field];
    if (type === 'num' && value != null && !Number.isFinite(value)) return null;
  }
  return normalized;
}

/**
 * 枚举字段取值不在已知值域内：**只记诊断、不拒绝整行**（M-3）。
 *
 * 为什么降级：值域外的字符串有两种来源 —— ①新版本客户端新增的分类/支付方式/调整类型
 * （合法数据，旧客户端必须认识）；②控制台手改的脏值。整行拒绝会让旧客户端**永久丢这条
 * 记录**（每次拉取都跳过、不自愈），代价远大于多一个未知标签；而入库后至少还能被本机
 * 正确版本覆盖回来（`keep-local` + 回推）。
 *
 * 边界：`num` / `bool` 的类型错误与数值越界**仍然硬拒绝**（`matchFieldType` / `withinBounds`），
 * 那类值会把报表整条算成 NaN 且不会自愈。
 */
function warnUnknownEnumRemote(
  kind: Kind,
  recordId: string,
  data: Record<string, unknown>
): void {
  const enums = ENUM_FIELDS[kind];
  if (!enums) return;
  const bad: string[] = [];
  for (const [field, allowed] of Object.entries(enums)) {
    const value = data[field];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && allowed.includes(value)) continue;
    bad.push(`${field}=${String(value)}`);
  }
  if (bad.length > 0) {
    appendWarn(`拉取到未知取值，已保留原值：${kind}:${recordId}（${bad.join(',')}）`);
  }
}

/**
 * 入站字段白名单投影（L-5）：只保留该 kind 在 `REMOTE_SCHEMAS` 里声明过的字段。
 *
 * 远端 `data` 是 jsonb、表上没有任何约束，`{ ...data }` 展开会把任意多余键写进业务表；
 * 本机之后编辑该记录时又会把这些键原样推回云端，脏字段就跨设备传播。投影后多余键在
 * 入库前即被丢弃。`id` 不在白名单里，由调用方按 `record_id` 统一补齐。
 */
function projectDeclaredFields(
  kind: Kind,
  data: Record<string, unknown>
): Record<string, unknown> {
  const schema = REMOTE_SCHEMAS[kind];
  if (!schema) return {};
  const out: Record<string, unknown> = {};
  for (const field of Object.keys(schema.required)) {
    if (field in data) out[field] = data[field];
  }
  for (const field of Object.keys(schema.optional)) {
    if (field in data) out[field] = data[field];
  }
  return out;
}

interface RemotePlan {
  /** kind → id → 待写入的值 */
  puts: Map<Kind, Map<string, unknown>>;
  /** kind → 待删除的 id */
  deletes: Map<Kind, Set<string>>;
  /** line put 的远端版本，缺父时原样持久化，避免重放旧待决覆盖新版。 */
  lineRows: Map<string, RemotePendingLine['row']>;
  conflicts: SyncConflictRow[];
  unknownIds: string[];
  /** 需要把本地版本回推到云端的记录（`keep-local` / `conflict` 判定出来的） */
  repush: { kind: Kind; id: string }[];
  /** 被入站校验判非法、整行丢弃的条数（诊断用，见 L-4） */
  invalid: number;
  /**
   * H3：本轮相对本地真正改变了哪些记录（覆盖 / 删除 / 复活）。
   * 只用于同步结束后的提示与顶栏角标，不参与落库决策。
   */
  impact: RemoteImpact;
}

/** 回推节流表：`${kind}:${id}` → 上次回推时间（模块级，进程内有效即可） */
const lastRepushAt = new Map<string, number>();

/**
 * 仅供测试使用：复位模块级可变同步状态，避免用例之间互相污染。
 *
 * 复位对象（都是「一旦置位就长期生效」的模块级状态，单测里跨用例共享同一模块实例）：
 * - `recordColumnMissing`：推送/拉取侧的「远端缺 record_updated_at 列」降级标志；
 * - `schemaColumnMissing`：推送侧的「远端缺 schema_version 列」降级标志；
 * - `lastRepushAt`：回推节流表（不清空会让下一条用例在 30s 内被判为「已回推」）。
 *
 * **生产代码路径不得调用**；命名带 `__` 前缀即表示这是测试专用入口。
 * 用法：测试的 `afterEach` 里调用一次。
 */
export function __resetSyncFlagsForTest(): void {
  recordColumnMissing = false;
  schemaColumnMissing = false;
  lastRepushAt.clear();
}

/**
 * 远端 data 与本地记录内容是否相同（远端主键在 `record_id` 里，不在 data 里）。
 * 比较口径与冲突决策共用 `canonicalJson`：两处若分叉，会一边判冲突、一边判无需回推，
 * 结果云端不收敛、冲突每轮重记（见 H2.1）。
 */
function sameContentAsRemote(cur: unknown, remote: unknown, id: string): boolean {
  if (!isPlainObject(remote)) return false;
  return canonicalJson({ ...remote, id }) === canonicalJson(cur);
}

function remoteOrderRowData(row: RemoteRow | undefined): SalesOrder | undefined {
  if (!row || row.deleted || row.kind !== 'order') return undefined;
  const parsed = parseRemoteRecord('order', row.data);
  return parsed ? ({ ...parsed, id: row.record_id } as unknown as SalesOrder) : undefined;
}

function undoChangeFromRow(change: RemoteChange, row: RemoteOrderUndoRow): void {
  change.canUndo = row.canUndo;
  change.undoDisabledReason = row.disabledReason;
  change.undoVersionKey = row.remoteVersionKey;
  change.afterFingerprint = row.afterFingerprint;
}

async function pruneRemoteOrderUndo(): Promise<void> {
  const rows = await db.remoteOrderUndo.orderBy('capturedAt').toArray();
  const complete = rows.filter((row) => row.canUndo);
  const incomplete = rows.filter((row) => !row.canUndo);
  await db.remoteOrderUndo.bulkDelete([
    ...complete.slice(0, Math.max(0, complete.length - 20)),
    ...incomplete.slice(0, Math.max(0, incomplete.length - 100))
  ].map((row) => row.orderId));
}

/** 在远端订单/明细组落库前保存一次本地订单及全量明细。 */
async function captureRemoteOrderUndo(
  orderId: string,
  orderRow: RemoteRow | undefined
): Promise<RemoteOrderUndoRow | undefined> {
  const beforeOrder = await db.orders.get(orderId);
  if (!beforeOrder) return undefined;
  const beforeLines = await db.lines.where('orderId').equals(orderId).toArray();
  const key = orderRow ? remoteOrderVersionKey(orderRow) : `${orderId}:pending`;
  const existing = (await db.remoteOrderUndo.where('orderId').equals(orderId).toArray())
    .sort((a, b) => b.capturedAt - a.capturedAt)[0];
  if (existing && (existing.remoteVersionKey === key || existing.remoteVersionKey === `${orderId}:pending` ||
    (!orderRow && !existing.canUndo))) {
    if (orderRow && existing.remoteVersionKey !== key) {
      const remote = remoteOrderRowData(orderRow);
      const updated = {
        ...existing,
        remoteVersionKey: key,
        remoteOrderLineIds: remote?.lineIds,
        remoteOrderTotalFen: remote?.totalFen
      };
      await db.remoteOrderUndo.put(updated);
      return updated;
    }
    return existing;
  }
  const capturedAt = Math.max(Date.now(), existing?.capturedAt ? existing.capturedAt + 1 : 0);
  const remote = remoteOrderRowData(orderRow);
  const row: RemoteOrderUndoRow = {
    orderId,
    capturedAt,
    beforeOrder: JSON.parse(JSON.stringify(beforeOrder)) as SalesOrder,
    beforeLines: JSON.parse(JSON.stringify(beforeLines)) as SaleLine[],
    beforeFingerprint: orderLineFingerprint(beforeOrder, beforeLines),
    beforeComplete: compareLineSetAndTotal(beforeOrder, beforeLines, beforeOrder.lineIds, beforeOrder.totalFen),
    remoteVersionKey: key,
    remoteOrderLineIds: remote?.lineIds ? [...remote.lineIds] : undefined,
    remoteOrderTotalFen: remote?.totalFen,
    afterFingerprint: '',
    canUndo: false,
    disabledReason: remote ? undefined : '远端订单清单缺失，无法完整撤销'
  };
  await db.remoteOrderUndo.put(row);
  return row;
}

async function finalizeRemoteOrderUndo(
  orderIds: Iterable<string>,
  impact?: RemoteImpact
): Promise<void> {
  for (const orderId of new Set(orderIds)) {
    const rows = (await db.remoteOrderUndo.where('orderId').equals(orderId).toArray())
      .sort((a, b) => b.capturedAt - a.capturedAt);
    const row = rows[0];
    if (!row) {
      for (const change of impact ? remoteChangeList(impact) : []) {
        if (change.kind === 'order' && change.recordId === orderId) {
          change.canUndo = false;
          change.undoDisabledReason = '撤销快照已超过保留范围，请到销售记录核对';
        }
      }
      continue;
    }
    // 完整组定稿后冻结 after：旧远端重放不能把用户后来编辑重新授权给旧撤销。
    if (row.canUndo && row.afterFingerprint) {
      for (const change of impact ? remoteChangeList(impact) : []) {
        if (change.kind === 'order' && change.recordId === orderId) undoChangeFromRow(change, row);
      }
      continue;
    }
    const order = await db.orders.get(orderId);
    const lines = await db.lines.where('orderId').equals(orderId).toArray();
    const pending = await db.remotePendingLines.where('orderId').equals(orderId).count();
    row.afterFingerprint = order ? orderLineFingerprint(order, lines) : '';
    const complete = compareLineSetAndTotal(
      order,
      lines,
      row.remoteOrderLineIds,
      row.remoteOrderTotalFen
    );
    row.canUndo = Boolean(row.beforeComplete && order && complete && pending === 0);
    row.disabledReason = row.canUndo
      ? undefined
      : !row.beforeComplete
        ? '本地旧单明细不完整，无法整单撤销'
        : !row.remoteOrderLineIds
        ? '远端订单缺少完整明细清单，无法整单撤销'
        : pending > 0
          ? '明细仍在等待主单同步，暂不能撤销'
          : !order
            ? '远端订单已删除，无法整单撤销'
            : '远端明细尚未完整到齐，无法整单撤销';
    await db.remoteOrderUndo.put(row);
    if (impact) {
      for (const change of remoteChangeList(impact)) {
        if (change.kind === 'order' && change.recordId === orderId) undoChangeFromRow(change, row);
      }
    }
  }
}

/* ---------------------------------------------------- H3：对方改动的识别与撤销 */

/**
 * 「本机见过的记录 id」集合（localStorage，`kind:id`）。
 *
 * 为什么需要它：本地删除是**硬删除**（业务表里没有墓碑表），所以「远端来了一条活行、
 * 本地却没有」这一个条件分不清两件事：
 * - 对方正常新记了一单 → 不该提示；
 * - 我删掉的那单被对方撤销了 → 必须提示。
 * 记住见过的 id 就能区分：见过的又回来了 = 复活；没见过的 = 对方新建。
 *
 * 上限只保留最近 `KNOWN_IDS_MAX` 条：它是「最近见过的账本」，不是审计日志；
 * 被挤出窗口的老记录即使复活也不会提示（账本规模远小于上限，实际不会发生）。
 */
const KNOWN_IDS_KEY = 'yh-sync-known-ids';
const KNOWN_IDS_MAX = 4000;

function loadKnownIds(): Set<string> {
  try {
    const raw = localStorage.getItem(KNOWN_IDS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {
    // 存不下/解析失败只影响「复活」识别，绝不能阻断同步
    return new Set();
  }
}

function saveKnownIds(ids: Set<string>): void {
  try {
    // Set 保持插入顺序，slice(-MAX) 就是「保留最近见到的」
    localStorage.setItem(KNOWN_IDS_KEY, JSON.stringify([...ids].slice(-KNOWN_IDS_MAX)));
  } catch {
    /* 同上：识别能力降级，但不影响数据 */
  }
}

/** 快照只用于展示/撤销；必须是脱离 Dexie 对象的普通对象（避免引用被后续写入改掉） */
function toSnapshot(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined;
  try {
    return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  } catch {
    return { ...value };
  }
}

/** 本地订单的「删除态」：整单作废。其它类型没有本地删除标记（删除即硬删） */
function isDeletedState(kind: Kind, value: Record<string, unknown> | undefined): boolean {
  return kind === 'order' && value?.voided === true;
}

/**
 * 示例商品（`sample === true`）不算用户的账。
 *
 * 为什么必须单独排除：两台手机第一次打开时各自 seed 了同一批固定 id 的示例商品，
 * 但 `createdAt/updatedAt` 是本机此刻生成的，于是「同一条记录内容不同」必然成立。
 * 不排除的话，每台新设备首屏都会弹「另一台手机改了 8 条记录」，把真正的提示淹没。
 * 用户改过任意字段后 `sample` 会被清掉（见 repo.updateProduct），所以真实的改价照报。
 */
function isSample(kind: Kind, value: Record<string, unknown> | undefined): boolean {
  return kind === 'product' && value?.sample === true;
}

/**
 * Toast / 角标里那个人能看懂的名字。
 * 订单是「16:35 那单 ¥25.00」，商品是「大地红」，场次是「11/12 16:35 那场」；
 * 取不到就退回类型名（例如「设置」），绝不给用户看 UUID。
 */
function changeLabel(kind: Kind, value: unknown): string {
  const kindLabel = CONFLICT_KIND_LABEL[kind] ?? kind;
  if (kind === 'product') {
    const name = pickStr(value, 'name');
    if (name) return `「${name}」`;
  }
  if (kind === 'order') {
    const total = pickNum(value, 'totalFen');
    const at = pickStr(value, 'createdAt');
    if (at && total !== null) return `${isoToTime(at)} 那单 ¥${fenToStr(total)}`;
    if (at) return `${isoToTime(at)} 那单`;
    if (total !== null) return `¥${fenToStr(total)} 那单`;
  }
  if (kind === 'session') {
    const at = pickStr(value, 'startedAt');
    if (at) return `${isoToLocalDate(at)} ${isoToTime(at)} 那场`;
  }
  return kindLabel;
}

function recordFingerprint(kind: Kind, value: unknown): string {
  if (kind === 'setting') return canonicalJson(value ?? null);
  return canonicalJson(value && typeof value === 'object' ? { ...value, id: (value as { id?: string }).id } : value ?? null);
}

/**
 * 判定一次 `take-remote` 是否要告诉用户。调用点已经确认「本地没有待推送改动」
 * （pending 行在 applyRemoteBatch 之前就被跳过了），所以这里看到的就是「对方赢」。
 */
function collectTakeRemote(
  impact: RemoteImpact,
  kind: Kind,
  recordId: string,
  prev: unknown,
  next: unknown,
  knownIds: Set<string>
): void {
  // 明细跟着单走：单独报一条「改了明细」既看不懂又会和订单重复计数
  if (kind === 'line') return;
  if (kind === 'setting' && SKIP_SETTINGS.has(recordId)) return;

  const local = toSnapshot(prev);
  const remote = toSnapshot(next);
  // 示例商品是两端各自 seed 的同一批固定 id，更新时间天然不同：不是「对方改了我的账」
  if (isSample(kind, local) || isSample(kind, remote)) return;
  const label = changeLabel(kind, remote ?? local);

  if (!local) {
    // 本地没有：只有「以前见过」才算复活，否则就是对方正常新记的单/初次拉取
    if (!knownIds.has(`${kind}:${recordId}`)) return;
    impact.restored.push({ type: 'restored', kind, recordId, label, remote,
      currentFingerprint: recordFingerprint(kind, remote) });
    return;
  }
  // 本地是作废态、远端是活行 = 对方撤销了作废/删除
  if (isDeletedState(kind, local) && !isDeletedState(kind, remote)) {
    impact.restored.push({ type: 'restored', kind, recordId, label, local, remote,
      currentFingerprint: recordFingerprint(kind, remote) });
    return;
  }
  // 内容相同：重叠窗口/重放把同一行重复应用了一遍，不是「对方改了」
  // （settings 的主键是 key 而不是 id，不能套 `sameContentAsRemote` 的 id 归一化）
  const same =
    kind === 'setting'
      ? local.value === remote?.value
      : sameContentAsRemote(local, remote, recordId);
  if (same) return;
  impact.overwritten.push({ type: 'overwritten', kind, recordId, label, local, remote,
    currentFingerprint: recordFingerprint(kind, remote) });
}

/** 判定一次远端墓碑是否要告诉用户：只有「本地原本有」才算被对方删掉 */
function collectRemoved(
  impact: RemoteImpact,
  kind: Kind,
  recordId: string,
  prev: unknown
): void {
  if (kind === 'line') return;
  if (kind === 'setting' && SKIP_SETTINGS.has(recordId)) return;
  const local = toSnapshot(prev);
  if (!local || isSample(kind, local)) return;
  impact.removed.push({
    type: 'removed',
    kind,
    recordId,
    label: changeLabel(kind, local),
    local,
    currentFingerprint: recordFingerprint(kind, null)
  });
}

/**
 * 撤销「被对方覆盖 / 被对方删除」：把本地旧快照写回业务表，并入队让云端收敛回本地版本。
 *
 * 为什么直接写快照而不是复用 `updateProduct/updateRecord`：
 * - 被删的订单在本地已经不存在，`restoreOrder` 找不到行；只有快照能把它重建回来；
 * - 覆盖可能发生在已结账的单/场次上，`updateRecord` 有「本场 open 才能改」的业务限制。
 * 撤销是**用户主动行为**（不是自动回滚），写库 + 入队仍在同一事务里，本地优先不破。
 */
export async function restoreLocalSnapshot(change: RemoteChange): Promise<{ sessionSummaryUpdated?: boolean }> {
  const snapshot = toSnapshot(change.local);
  if (!snapshot) throw new Error('这条改动没有留下本地旧值，无法撤销');

  if (change.kind === 'order' && change.type !== 'removed') {
    const restoreSessionId = typeof snapshot.sessionId === 'string' ? snapshot.sessionId : undefined;
    await db.transaction('rw', [db.orders, db.lines, db.outbox, db.remoteOrderUndo, db.remotePendingLines, db.syncMeta], async () => {
    await assertWritable();
    if (change.dataGeneration !== undefined) await assertWriteGeneration(change.dataGeneration);
    if (change.canUndo !== true || !change.undoVersionKey) {
      throw new Error(change.undoDisabledReason ?? '订单缺少完整明细清单，无法整单撤销');
    }
    const undoRows = (await db.remoteOrderUndo.where('orderId').equals(change.recordId).toArray())
      .filter((row) => row.remoteVersionKey === change.undoVersionKey)
      .sort((a, b) => b.capturedAt - a.capturedAt);
    const undo = undoRows[0];
    if (!undo || !undo.canUndo || !undo.afterFingerprint) {
      throw new Error('订单缺少完整明细清单，无法整单撤销');
    }
    const currentOrder = await db.orders.get(change.recordId);
    const currentLines = await db.lines.where('orderId').equals(change.recordId).toArray();
    if (!currentOrder || orderLineFingerprint(currentOrder, currentLines) !== undo.afterFingerprint) {
      throw new Error('订单在收到远端改动后又被再次修改，已拒绝撤销');
    }
    const beforeOrder = { ...undo.beforeOrder } as SalesOrder;
    const beforeLines = undo.beforeLines.map((line) => ({ ...line })) as SaleLine[];
    const updatedAt = nextUndoUpdatedAt(
      currentOrder.updatedAt,
      ...currentLines.map((line) => line.updatedAt),
      beforeOrder.updatedAt,
      ...beforeLines.map((line) => line.updatedAt),
      change.remote?.updatedAt as string | undefined
    );
    const restoredOrder: SalesOrder = {
      ...beforeOrder,
      id: change.recordId,
      updatedAt,
      lineIds: beforeLines.map((line) => line.id)
    };
    const oldIds = new Set(currentLines.map((line) => line.id));
    const restoredLines = beforeLines.map((line) => ({ ...line, updatedAt }));
    const restoredIds = new Set(restoredLines.map((line) => line.id));
    const extraIds = [...oldIds].filter((id) => !restoredIds.has(id));
    await db.lines.bulkDelete(extraIds);
    await db.orders.put(restoredOrder);
    await db.lines.bulkPut(restoredLines);
    await enqueueInTx([
      { kind: 'order', recordId: change.recordId },
      ...restoredLines.map((line) => ({ kind: 'line' as const, recordId: line.id, op: 'upsert' as const })),
      ...extraIds.map((id) => ({ kind: 'line' as const, recordId: id, op: 'delete' as const }))
    ]);
    await db.remoteOrderUndo.delete(change.recordId);
    });
    syncWanted();
    const sessionSummaryUpdated = restoreSessionId
      ? await refreshClosedSessionSummaryAfterRemoteUndo(restoreSessionId)
      : undefined;
    return { sessionSummaryUpdated };
  }

  const row: Record<string, unknown> =
    change.kind === 'setting'
      ? { key: change.recordId, value: snapshot.value }
      : { ...snapshot, id: change.recordId };
  const lines = change.kind === 'order'
    ? (change.children ?? []).map((line) => toSnapshot(line)).filter((line): line is Record<string, unknown> => Boolean(line))
    : [];
  const tables: Table<any, any>[] = [TABLE_BY_KIND[change.kind]];
  if (change.kind === 'order' && lines.length > 0) tables.push(db.lines);
  await db.transaction('rw', [...tables, db.outbox, db.syncMeta], async () => {
    await assertWritable();
    if (change.dataGeneration !== undefined) await assertWriteGeneration(change.dataGeneration);
    if (change.currentFingerprint !== undefined) {
      const current = await TABLE_BY_KIND[change.kind].get(change.recordId);
      if (recordFingerprint(change.kind, current ?? null) !== change.currentFingerprint) {
        throw new Error('本机记录在撤销前已修改，请重新核对');
      }
    }
    await TABLE_BY_KIND[change.kind].put(row);
    if (change.kind === 'order' && lines.length > 0) await db.lines.bulkPut(lines as unknown as SaleLine[]);
    await enqueueInTx([
      { kind: change.kind, recordId: change.recordId },
      ...(change.kind === 'order' ? lines.map((line) => ({ kind: 'line' as const, recordId: String(line.id), op: 'upsert' as const })) : [])
    ]);
  });
  syncWanted();
  return {};
}

/** 撤销「被对方复活」时，把本地重新删掉（其它类型用；订单走 `voidOrder`，见 useSync） */
export async function dropLocalRecord(kind: Kind, recordId: string, dataGeneration?: number, currentFingerprint?: string): Promise<void> {
  const table = TABLE_BY_KIND[kind];
  await db.transaction('rw', [table, db.outbox, db.syncMeta], async () => {
    await assertWritable();
    if (dataGeneration !== undefined) await assertWriteGeneration(dataGeneration);
    if (currentFingerprint !== undefined) {
      const current = await table.get(recordId);
      if (recordFingerprint(kind, current ?? null) !== currentFingerprint) {
        throw new Error('本机记录在撤销前已修改，请重新核对');
      }
    }
    await table.delete(recordId);
    await enqueueInTx([{ kind, recordId, op: 'delete' }]);
  });
  syncWanted();
}

/** 节流表只在变大时清理过期键，避免长期运行后无界增长 */
function pruneRepushThrottle(now: number): void {
  if (lastRepushAt.size < REPUSH_PRUNE_AT) return;
  for (const [key, at] of lastRepushAt) {
    if (now - at >= REPUSH_THROTTLE_MS) lastRepushAt.delete(key);
  }
}

/**
 * 把「本地较新」的记录重新入队，让云端向本地收敛（M-2）。
 *
 * 为什么需要：远端那一行已被对方用更旧的版本 upsert（最后推送者赢），而 `keep-local`
 * 原先只 `continue`，云端就永久停在旧版本；一旦换手机 / 重装从云端恢复，已作废的单会复活、
 * 补记会丢失。回推让云端追到本地版本。
 *
 * 两道约束：
 * - **节流**：同一记录 `REPUSH_THROTTLE_MS` 内最多回推一次，避免两台设备互判「本地较新」时
 *   互为对方的远端、无限对推；
 * - **best-effort**：入队失败只影响收敛速度，不能把本轮同步报成失败（否则会触发整轮重试）。
 */
async function repushLocalVersions(candidates: RemotePlan['repush'], lease?: SyncLease): Promise<void> {
  if (candidates.length === 0) return;
  const now = Date.now();
  const rows: { kind: Kind; recordId: string }[] = [];
  for (const c of candidates) {
    // 设备级设置永不出现在云端（put 分支也跳过），这里同样不推
    if (c.kind === 'setting' && SKIP_SETTINGS.has(c.id)) continue;
    const key = `${c.kind}:${c.id}`;
    if (now - (lastRepushAt.get(key) ?? 0) < REPUSH_THROTTLE_MS) continue;
    // 单轮上限：剩下的下一轮再推（没进这里就没有记节流，下一轮立刻可推）
    if (rows.length >= REPUSH_MAX_PER_PASS) break;
    rows.push({ kind: c.kind, recordId: c.id });
  }
  pruneRepushThrottle(now);
  if (rows.length === 0) return;
  try {
    await db.transaction('rw', [db.outbox, db.syncMeta], async () => {
      await assertLease(lease);
      await enqueueInTx(rows);
    });
    syncWanted();
    // 只有**入队成功**才记节流（L-3）：先记后入队的话，一次配额/事务失败会把这条记录
    // 静默冻结 30 秒，而下一轮同步本来可以立刻重试。
    for (const r of rows) lastRepushAt.set(`${r.kind}:${r.recordId}`, now);
  } catch (e) {
    await assertLease(lease);
    console.warn('[sync] 回推本地较新版本失败，下一轮同步会重新判定', e);
  }
}

/**
 * 决策：把一页远端行算成「待写 / 待删 / 冲突」三张清单，纯内存，不落库。
 * 决策顺序与逐条应用完全一致。
 */
function planRemoteChanges(
  knownRows: RemoteRow[],
  current: Map<string, unknown>,
  knownIds: Set<string>
): RemotePlan {
  const plan: RemotePlan = {
    puts: new Map(),
    deletes: new Map(),
    lineRows: new Map(),
    conflicts: [],
    unknownIds: [],
    repush: [],
    invalid: 0,
    impact: emptyRemoteImpact()
  };
  const { puts, deletes, conflicts: conflictRows } = plan;

  const putRow = (kind: Kind, id: string, value: unknown) => {
    let map = puts.get(kind);
    if (!map) {
      map = new Map();
      puts.set(kind, map);
    }
    map.set(id, value);
    deletes.get(kind)?.delete(id);
    current.set(`${kind}:${id}`, value);
  };

  const deleteRow = (kind: Kind, id: string) => {
    puts.get(kind)?.delete(id);
    let set = deletes.get(kind);
    if (!set) {
      set = new Set();
      deletes.set(kind, set);
    }
    set.add(id);
    current.set(`${kind}:${id}`, undefined);
  };

  /** 删单一并删明细；此刻之后出现的明细行仍会重新写入（与逐条顺序一致） */
  const dropLinesOfOrder = (orderId: string) => {
    const queuedLines = puts.get('line');
    if (queuedLines) {
      for (const [id, line] of queuedLines) {
        if ((line as SaleLine).orderId === orderId) queuedLines.delete(id);
      }
    }
    for (const [key, value] of current) {
      if (key.startsWith('line:') && value && (value as SaleLine).orderId === orderId) {
        current.set(key, undefined);
      }
    }
  };

  for (const row of knownRows) {
    if (row.deleted) {
      // 设备级设置永不同步删除：远端墓碑（旧版本 bug / 控制台误操作 / 持码者写入）
      // 删掉本机 deviceId 会让 ensureDeviceId 重新生成 UUID，正在进行中的场次立刻「找不到」。
      // deviceName / sync-unknown-kinds 同理只属于本机。
      if (row.kind === 'setting' && SKIP_SETTINGS.has(row.record_id)) continue;
      // H3：先取本地旧值再删 —— 只有「本地原本有」才算「对方删掉了我的数据」
      const prev = current.get(`${row.kind}:${row.record_id}`);
      collectRemoved(plan.impact, row.kind, row.record_id, prev);
      if (row.kind === 'order') dropLinesOfOrder(row.record_id);
      if (row.kind === 'line') plan.lineRows.set(row.record_id, {
        ...row, kind: 'line', data: isPlainObject(row.data) ? row.data : {}
      });
      deleteRow(row.kind, row.record_id);
      continue;
    }

    const cur = current.get(`${row.kind}:${row.record_id}`);
    // 旧 line 先补兼容默认值，比较也使用投影后的值，避免仅默认字段缺失触发回声回推。
    const normalizedLine = row.kind === 'line' ? parseRemoteRecord('line', row.data) : null;
    if (row.kind === 'line' && !normalizedLine) {
      plan.invalid += 1;
      warnInvalidRemote('line', row.record_id);
      continue;
    }
    const remoteData = normalizedLine ? projectDeclaredFields('line', normalizedLine) : row.data;
    const decision = resolveRemote(
      row.kind,
      cur,
      remoteData,
      Number(row.record_updated_at) || 0
    );

    if (decision === 'keep-local' || decision === 'conflict') {
      if (decision === 'conflict') {
        conflictRows.push({
          at: new Date().toISOString(),
          kind: row.kind,
          recordId: row.record_id,
          local: JSON.stringify(cur ?? null),
          remote: JSON.stringify(row.data ?? null)
        });
      }
      // 本地版本更权威（远端被对方用旧版本覆盖过）：重新入队让云端向本地收敛。
      // 但**只有内容真的不同才回推**：远端如果只是本机自己刚推上去的那一版（时间相同、
      // 内容相同），回推就变成无意义的写放大，还会让两台设备互相喂数据。
      // 真正入队放到事务外（见 applyRemoteBatch），这里只登记候选。
      if (!sameContentAsRemote(cur, remoteData, row.record_id)) {
        plan.repush.push({ kind: row.kind, id: row.record_id });
      }
      continue;
    }

    switch (row.kind) {
      case 'session': {
        const parsedSession = parseRemoteRecord('session', row.data);
        if (!parsedSession) {
          plan.invalid += 1;
          warnInvalidRemote(row.kind, row.record_id);
          break;
        }
        warnUnknownEnumRemote('session', row.record_id, parsedSession);
        // 只保留声明过的字段：远端 data 里的多余键不能落库、更不能随下次编辑再推给别人
        const remote = projectDeclaredFields('session', parsedSession) as unknown as Session;
        const merged = cur
          ? mergeSessionPair(cur as Session, { ...remote, id: row.record_id })
          : { ...remote, id: row.record_id };
        putRow('session', row.record_id, merged);
        collectTakeRemote(plan.impact, 'session', row.record_id, cur, merged, knownIds);
        break;
      }
      case 'setting': {
        if (SKIP_SETTINGS.has(row.record_id)) break;
        const parsedSetting = parseRemoteRecord('setting', row.data);
        if (!parsedSetting) {
          plan.invalid += 1;
          warnInvalidRemote(row.kind, row.record_id);
          break;
        }
        // 设置只认 key/value 两个字段，其余字段一律不落库
        const nextSetting = { key: row.record_id, value: parsedSetting.value };
        putRow('setting', row.record_id, nextSetting);
        collectTakeRemote(plan.impact, 'setting', row.record_id, cur, nextSetting, knownIds);
        break;
      }
      default: {
        // 未知 kind 已按 KNOWN_KINDS 过滤；这里处理 order/batch/line/adjustment/product
        const parsed = parseRemoteRecord(row.kind, row.data);
        if (!parsed) {
          // 脏行绝不能 bulkPut：一条 amountFen:"abc" 会让整场报表变 NaN，且不会自愈
          plan.invalid += 1;
          warnInvalidRemote(row.kind, row.record_id);
          break;
        }
        warnUnknownEnumRemote(row.kind, row.record_id, parsed);
        const next = {
          ...projectDeclaredFields(row.kind, parsed),
          id: row.record_id
        };
        putRow(row.kind, row.record_id, next);
        if (row.kind === 'line') {
          plan.lineRows.set(row.record_id, { ...row, kind: 'line', data: projectDeclaredFields('line', parsed) });
        }
        collectTakeRemote(plan.impact, row.kind, row.record_id, cur, next, knownIds);
      }
    }
  }
  return plan;
}

/** 先比业务版本，再比远端写入水位；旧页重放不能替换较新的待决内容。 */
function compareRemoteLineVersion(a: RemoteRow, b: RemoteRow): number {
  // 墓碑没有业务时间，顺序由远端水位证明；不能拿 0 与活行的业务日期比较。
  if (a.deleted || b.deleted) return Number(a.updated_at) - Number(b.updated_at);
  const business = (Number(a.record_updated_at) || businessTime(a.data)) -
    (Number(b.record_updated_at) || businessTime(b.data));
  return business || Number(a.updated_at) - Number(b.updated_at);
}

/** A newer live row selected to keep the local line must supersede older deferred intent before draining it. */
async function advancePendingLineForLocalWinner(
  plan: RemotePlan,
  rows: RemoteRow[],
  current: Map<string, unknown>
): Promise<void> {
  const plannedLinePuts = plan.puts.get('line');
  const plannedLineDeletes = plan.deletes.get('line');
  for (const row of rows) {
    if (row.kind !== 'line' || row.deleted || plannedLinePuts?.has(row.record_id) ||
      plannedLineDeletes?.has(row.record_id) || !current.get(`line:${row.record_id}`)) continue;
    const pending = await db.remotePendingLines.get(row.record_id);
    if (!pending || compareRemoteLineVersion(row, pending.row) <= 0) continue;
    const parsed = parseRemoteRecord('line', row.data);
    if (!parsed) continue;
    await db.remotePendingLines.put({
      ...pending,
      row: { ...row, kind: 'line', data: projectDeclaredFields('line', parsed) },
      receivedAt: Date.now()
    });
  }
}

/** 父已落库时在同一事务排空待决；本机待推版本始终受 outbox 保护。 */
async function drainPendingLines(parentIds?: string[]): Promise<number> {
  const waiting = parentIds
    ? parentIds.length > 0 ? await db.remotePendingLines.where('orderId').anyOf(parentIds).toArray() : []
    : await db.remotePendingLines.toArray();
  if (waiting.length === 0) return 0;
  const ids = [...new Set(waiting.map((line) => line.orderId))];
  const parents = await db.orders.bulkGet(ids);
  const parentQueues = await db.outbox.bulkGet(ids.map((id) => `order:${id}`));
  const parentById = new Map(ids.map((id, i) => [id, parents[i]]));
  const alive = new Set(ids.filter((_, i) => parents[i] && parentQueues[i]?.op !== 'delete' && parentQueues[i]?.op !== 'upsert'));
  const locals = await db.lines.bulkGet(waiting.map((line) => line.id));
  const queued = await db.outbox.bulkGet(waiting.map((line) => `line:${line.id}`));
  const put: SaleLine[] = [];
  const done: string[] = [];
  const repush: { kind: 'line'; recordId: string }[] = [];
  const deleteIds: string[] = [];
  waiting.forEach((pending, i) => {
    if (!alive.has(pending.orderId) || queued[i]) return;
    const parent = parentById.get(pending.orderId);
    if (pending.row.deleted) {
      if (parent?.lineIds?.includes(pending.id)) return;
      if (locals[i]) deleteIds.push(pending.id);
      done.push(pending.id);
      return;
    }
    if (parent?.lineIds && !parent.lineIds.includes(pending.id)) return;
    const decision = resolveRemote('line', locals[i], pending.row.data, Number(pending.row.record_updated_at) || 0);
    if (decision === 'take-remote') {
      put.push({ ...pending.row.data, id: pending.id } as unknown as SaleLine);
    } else if (locals[i] && !sameContentAsRemote(locals[i], pending.row.data, pending.id)) {
      repush.push({ kind: 'line', recordId: pending.id });
    }
    // 先在本事务中安排本机胜出版本的重推，再清待决，避免本机值悬空。
    done.push(pending.id);
  });
  if (put.length > 0) await db.lines.bulkPut(put);
  if (deleteIds.length > 0) await db.lines.bulkDelete(deleteIds);
  if (repush.length > 0) await enqueueInTx(repush);
  if (done.length > 0) await db.remotePendingLines.bulkDelete(done);
  return put.length;
}

/** 业务表、待决区与 outbox 都由调用方的同一个 rw 事务保护。 */
async function applyPlannedChanges(
  plan: RemotePlan,
  parentTombstones: Set<string>,
  drainAll = false
): Promise<number> {
  let applied = 0;
  const orderIds = [...(plan.deletes.get('order') ?? [])];
  if (orderIds.length > 0) {
    await db.orders.bulkDelete(orderIds);
    const removedLines = await db.lines.where('orderId').anyOf(orderIds).delete();
    await db.remotePendingLines.where('orderId').anyOf(orderIds).delete();
    applied += orderIds.length + removedLines;
    plan.deletes.delete('order');
  }
  for (const [kind, set] of plan.deletes) {
    if (set.size === 0) continue;
    if (kind !== 'line') {
      await TABLE_BY_KIND[kind].bulkDelete([...set]);
      applied += set.size;
      continue;
    }
    const ids = [...set];
    const currentLines = await db.lines.bulkGet(ids);
    const parentIds = [...new Set(currentLines.filter((line): line is SaleLine => Boolean(line)).map((line) => line.orderId))];
    const parentQueues = await db.outbox.bulkGet(parentIds.map((id) => `order:${id}`));
    const queueById = new Map(parentIds.map((id, i) => [id, parentQueues[i]]));
    const deferred: RemotePendingLine[] = [];
    const deletable: string[] = [];
    ids.forEach((id, i) => {
      const line = currentLines[i];
      if (line && queueById.get(line.orderId)?.op === 'upsert') {
        const row = plan.lineRows.get(id);
        if (row) deferred.push({ id, orderId: line.orderId, row, receivedAt: Date.now() });
      } else {
        deletable.push(id);
      }
    });
    if (deletable.length > 0) {
      await db.lines.bulkDelete(deletable);
      await db.remotePendingLines.bulkDelete(deletable);
      applied += deletable.length;
    }
    if (deferred.length > 0) {
      await db.remotePendingLines.bulkPut(deferred);
      for (const item of deferred) set.delete(item.id);
    }
  }

  const linePuts = plan.puts.get('line');
  if (linePuts && linePuts.size > 0) {
    const plannedOrders = plan.puts.get('order');
    const createdOrders = new Set(plannedOrders?.keys() ?? []);
    const parentIds = [...new Set([...linePuts.values()].map((line) => (line as SaleLine).orderId))];
    const parents = await db.orders.bulkGet(parentIds);
    const parentQueues = await db.outbox.bulkGet(parentIds.map((id) => `order:${id}`));
    const alive = new Set(parentIds.filter((id, i) =>
      (createdOrders.has(id) || parents[i]) && parentQueues[i]?.op !== 'delete'));
    const currentLines = await db.lines.bulkGet([...linePuts.keys()]);
    const currentLineById = new Map([...linePuts.keys()].map((id, i) => [id, currentLines[i]]));
    const parentById = new Map(parentIds.map((id, i) => [id, parents[i]]));
    const parentQueueById = new Map(parentIds.map((id, i) => [id, parentQueues[i]]));
    const pending: RemotePendingLine[] = [];
    const resolved: string[] = [];
    for (const [id, value] of linePuts) {
      const line = value as SaleLine;
      const parent = (plannedOrders?.get(line.orderId) as SalesOrder | undefined) ?? parentById.get(line.orderId);
      const parentQueue = parentQueueById.get(line.orderId);
      const existingLine = currentLineById.get(id);
      const protectedByManifestOrQueue = Boolean(parent) && (
        (Array.isArray(parent?.lineIds) && !parent.lineIds.includes(id)) ||
        (!createdOrders.has(line.orderId) && parentQueue?.op === 'upsert' &&
          (!Array.isArray(parent?.lineIds) || !parent.lineIds.includes(id) ||
            !existingLine || canonicalJson(existingLine) !== canonicalJson(line)))
      );
      if (alive.has(line.orderId) && !protectedByManifestOrQueue) {
        resolved.push(id);
        continue;
      }
      if (protectedByManifestOrQueue) {
        linePuts.delete(id);
        pending.push({ id, orderId: line.orderId, row: plan.lineRows.get(id)!, receivedAt: Date.now() });
        continue;
      }
      linePuts.delete(id);
      if (parentTombstones.has(line.orderId)) {
        resolved.push(id);
        continue;
      }
      pending.push({ id, orderId: line.orderId, row: plan.lineRows.get(id)!, receivedAt: Date.now() });
    }
    if (resolved.length > 0) await db.remotePendingLines.bulkDelete(resolved);
    if (pending.length > 0) await db.remotePendingLines.bulkPut(pending);
  }

  for (const [kind, map] of plan.puts) {
    if (map.size > 0) {
      await TABLE_BY_KIND[kind].bulkPut([...map.values()]);
      applied += map.size;
    }
  }
  applied += await drainPendingLines(drainAll ? undefined : [...(plan.puts.get('order')?.keys() ?? [])]);
  if (await db.remotePendingLines.count() > PENDING_LINES_MAX) {
    appendWarn(`待决明细达到 ${PENDING_LINES_MAX} 条上限，本页未保存，请重试同步`);
    throw new Error(`待决明细超过 ${PENDING_LINES_MAX} 条上限，本页已回滚`);
  }
  if (plan.conflicts.length > 0) await saveConflicts(plan.conflicts);
  await mergeUnknownKinds(plan.unknownIds);
  return applied + plan.unknownIds.length;
}

/**
 * 冲突留痕按 `(kind, recordId)` 去重（H2.2，v5 复合索引）。
 *
 * 为什么不能 `bulkAdd`：同一条记录只要两端内容仍不同，每一轮同步都会再判一次冲突；
 * 原来每轮新增一行，设置页「待核对 N 条」只增不减，真正的冲突也被噪音淹没。
 * 这里复用已有行的自增主键原地更新 `at/local/remote`，一条记录永远只占一行。
 */
async function saveConflicts(rows: SyncConflictRow[]): Promise<void> {
  if (rows.length === 0) return;
  /*
   * 一页最多 PAGE_SIZE 条，原实现逐条 `where().first()` + `put()/add()`，每条 2 次 IDB 往返，
   * 一页冲突多时就是 2N 次串行请求。改为**一次事务 + 一次复合索引查询 + 一次 bulkPut**：
   * - 用 `[kind+recordId]` 复合索引批量取已有行（v5 起才有，见 db.ts）；
   * - 批内重复键先合并（后者覆盖前者，与原「先 add 再 first 查到再 put」的结果一致），
   *   否则同键两行会各自 add 出一条，破坏「一条记录只占一行」的去重口径。
   */
  await db.transaction('rw', db.conflicts, async () => {
    const keys = rows.map((r) => [r.kind, r.recordId] as [string, string]);
    const existing = await db.conflicts.where('[kind+recordId]').anyOf(keys).toArray();
    const queued = await db.outbox.bulkGet(rows.map((row) => `${row.kind}:${row.recordId}`));
    const idOf = new Map<string, number>();
    for (const row of existing) {
      if (typeof row.id === 'number') idOf.set(`${row.kind}:${row.recordId}`, row.id);
    }

    const byKey = new Map<string, SyncConflictRow>();
    for (const [index, row] of rows.entries()) {
      const key = `${row.kind}:${row.recordId}`;
      const id = idOf.get(key);
      byKey.set(key, id === undefined ? { ...row, localRevision: queued[index]?.revision ?? null }
        : { ...row, id, localRevision: queued[index]?.revision ?? null });
    }
    await db.conflicts.bulkPut([...byKey.values()]);
  });
}

/** 一页应用结果（诊断口径，见 L-4） */
interface ApplyResult {
  /** 真正写入/删除的业务行数（未知 kind 记入诊断键也算已处理） */
  applied: number;
  /**
   * 本页新写入的**订单**行数。
   * 只在「新设备首次接入」提示里用（文案是「已下载 N 单」），
   * 不能拿 `applied` 冒充单数 —— 那一轮还包含商品/批次/明细/场次行。
   */
  orders: number;
  /** 被「本地还有待推送改动」跳过的行数（不是错误，只是本轮不覆盖本地） */
  pending: number;
  /** 被入站校验判非法而跳过的行数 */
  invalid: number;
  /** H3：本页相对本地真正改变了哪些记录（供同步结束后的提示/角标使用） */
  impact: RemoteImpact;
}

/**
 * 应用一页远端行：一次事务内按类型批量读、再批量写。
 * 决策（planRemoteChanges）与落库（applyPlannedChanges）分开，事务边界不变。
 *
 * `opts.replay`：本轮是「每日全量重放」的补读轮（见 `dailyReplay`）。
 * 重放会把**已经应用过的行再走一遍**，所以这一轮只跳过**冲突留痕**：
 * 同一条冲突每天重记一遍会让 `conflicts` 无界增长，真正的冲突在增量轮已经记过。
 *
 * 回推（`plan.repush`）在重放轮**照常执行**（M-1）：重放是唯一能看到「5 分钟重叠窗口之外
 * 被对方旧版本覆盖」的路径，整轮禁推会让这些记录永远停在云端旧值。量级由两道闸门控制：
 * ① 只有内容真的不同（`sameContentAsRemote`）才进候选；② `repushLocalVersions` 里的 30s 节流
 * 与单轮上限。落库本身幂等（bulkPut / delete），重复走一遍不会写坏数据。
 */
async function applyRemoteBatch(
  rows: RemoteRow[],
  opts: { replay?: boolean; suppressRemoved?: boolean; parentTombstones?: Set<string>; drainAll?: boolean; lease?: SyncLease } = {}
): Promise<ApplyResult> {
  const empty = (): ApplyResult => ({
    applied: 0,
    orders: 0,
    pending: 0,
    invalid: 0,
    impact: emptyRemoteImpact()
  });
  if (rows.length === 0 && !opts.drainAll) return empty();
  const parentTombstones = new Set(opts.parentTombstones);

  // H3：先取「本机见过的 id」快照，用来区分「对方新记的单」和「我删掉又被对方复活的单」
  const knownIds = loadKnownIds();
  const { plan, applied, newOrders, knownRows, pending, openingBatches, originTransitionProducts } = await db.transaction(
    'rw',
    [...RECORD_TABLES, db.conflicts, db.outbox, db.remotePendingLines, db.remoteOrderUndo, db.syncMeta],
    async () => {
      await assertLease(opts.lease);
      // pending 检查与读业务/决策/落库共用事务，本地写入不能插进检查与应用之间。
      const queued = await db.outbox.bulkGet(rows.map((r) => `${r.kind}:${r.record_id}`));
      const pendingIds = new Set(queued.filter((r): r is OutboxRow => Boolean(r)).map((r) => r.id));
      let active = rows.filter((r) => !pendingIds.has(`${r.kind}:${r.record_id}`));
      const pending = rows.length - active.length;
      const pendingLines = await db.remotePendingLines.bulkGet(active.map((r) => r.record_id));
      active = active.filter((row, i) => row.kind !== 'line' || !pendingLines[i] ||
        compareRemoteLineVersion(row, pendingLines[i]!.row) >= 0);
      const knownRows = active.filter((r) => KNOWN_KINDS.has(r.kind));
      for (const row of knownRows) {
        if (row.kind !== 'order') continue;
        if (row.deleted) parentTombstones.add(row.record_id);
        else if (parseRemoteRecord('order', row.data)) parentTombstones.delete(row.record_id);
      }
      if (active.length === 0 && !opts.drainAll) {
        return { plan: null, applied: 0, newOrders: 0, knownRows, pending, openingBatches: [], originTransitionProducts: [] };
      }
      const unknownIds = active
        .filter((r) => !KNOWN_KINDS.has(r.kind))
        .map((r) => `${String(r.kind)}:${r.record_id}`);

      // 批量读当前状态，后续判断都在内存里完成
      const current = new Map<string, unknown>();
      const idsByKind = new Map<Kind, string[]>();
      for (const row of knownRows) {
        const ids = idsByKind.get(row.kind) ?? [];
        ids.push(row.record_id);
        idsByKind.set(row.kind, ids);
      }
      for (const [kind, ids] of idsByKind) {
        const locals = await TABLE_BY_KIND[kind].bulkGet(ids);
        ids.forEach((id, i) => current.set(`${kind}:${id}`, locals[i]));
      }

      const orderRows = new Map<string, RemoteRow | undefined>();
      for (const row of knownRows) {
        if (row.kind === 'order') orderRows.set(row.record_id, row);
        else if (row.kind === 'line') {
          const localLine = current.get(`line:${row.record_id}`) as SaleLine | undefined;
          const parsed = row.deleted ? undefined : parseRemoteRecord('line', row.data);
          const parentId = localLine?.orderId ?? parsed?.orderId;
          if (typeof parentId === 'string' && !orderRows.has(parentId)) orderRows.set(parentId, undefined);
        }
      }
      const original = new Map(current);
      const planned = planRemoteChanges(knownRows, current, knownIds);
      const control = await readSyncControl();
      for (const change of remoteChangeList(planned.impact)) change.dataGeneration = control.dataGeneration;
      for (const conflict of planned.conflicts) conflict.dataGeneration = control.dataGeneration;

      // 只收最终实际改变的批次；删除与更新必须保留旧 opening 的生效时点/商品。
      const openingBatches: Batch[] = [];
      const originTransitionProducts = new Set<string>();
      const batchIds = new Set([
        ...(planned.puts.get('batch')?.keys() ?? []),
        ...(planned.deletes.get('batch') ?? [])
      ]);
      for (const id of batchIds) {
        const before = original.get(`batch:${id}`) as Batch | undefined;
        const after = planned.puts.get('batch')?.get(id) as Batch | undefined;
        if (canonicalJson(before) === canonicalJson(after)) continue;
        if (before?.origin === 'opening') openingBatches.push(before);
        if (after?.origin === 'opening') openingBatches.push(after);
        // 来源转换（缺省 origin 也是 purchase）会改变早期销售的覆盖，不能只按 opening 时点筛选。
        // 同时改商品时，新旧商品都需要不设时间门槛地重放比较；普通 opening 增删仍保留时窗。
        if (before && after && (before.origin === 'opening') !== (after.origin === 'opening')) {
          originTransitionProducts.add(before.productId);
          originTransitionProducts.add(after.productId);
        }
      }
      const changedOrders = new Set<string>();
      for (const [id, value] of planned.puts.get('order') ?? []) {
        if (canonicalJson(original.get(`order:${id}`)) !== canonicalJson(value)) changedOrders.add(id);
      }
      for (const id of planned.deletes.get('order') ?? []) {
        if (original.get(`order:${id}`)) changedOrders.add(id);
      }
      for (const [id, value] of planned.puts.get('line') ?? []) {
        if (canonicalJson(original.get(`line:${id}`)) !== canonicalJson(value)) changedOrders.add((value as SaleLine).orderId);
      }
      for (const id of planned.deletes.get('line') ?? []) {
        const line = original.get(`line:${id}`) as SaleLine | undefined;
        if (line) changedOrders.add(line.orderId);
      }
      for (const orderId of changedOrders) await captureRemoteOrderUndo(orderId, orderRows.get(orderId));
      planned.unknownIds = unknownIds;
      // 重放轮：冲突留痕不重记（同一条冲突增量轮已经记过，天天重记会让 conflicts 无界增长）
      if (opts.replay) planned.conflicts = [];
      /*
       * H3：撤销「被对方删除」需要把订单明细一起还回来。
       * 明细会在 applyPlannedChanges 里被级联删掉，所以必须**先**读快照，再落库。
       */
      for (const change of planned.impact.removed) {
        if (change.kind !== 'order') continue;
        const children = await db.lines.where('orderId').equals(change.recordId).toArray();
        change.children = children
          .map((line) => toSnapshot(line))
          .filter((line): line is Record<string, unknown> => Boolean(line));
      }
      // Reconcile a newer live line against deferred intent before drainPendingLines can apply an older tombstone.
      await advancePendingLineForLocalWinner(planned, knownRows, current);
      const appliedCount = await applyPlannedChanges(planned, parentTombstones, opts.drainAll);
      await finalizeRemoteOrderUndo(orderRows.keys(), planned.impact);
      await pruneRemoteOrderUndo();
      /*
       * 首次接入的「已下载 N 单」要的是**本机原本没见过**的订单数：
       * `plan.puts` 里同样可能是对已有订单的覆盖，直接数 puts 会把改价也算成新单。
       * 判据用 `knownIds`（每次应用远端行后落盘的「本机见过的 id」）：
       * 它在本次 apply 之前取快照，新设备首轮为空 → 全部算新单；
       * 之后的增量轮里，老订单早已在集合里 → 不会每轮重复报数。
       */
      let added = 0;
      for (const id of planned.puts.get('order')?.keys() ?? []) {
        if (!knownIds.has(`order:${id}`)) added += 1;
      }
      return { plan: planned, applied: appliedCount, newOrders: added, knownRows, pending, openingBatches,
        originTransitionProducts: [...originTransitionProducts] };
    }
  );
  if (!plan) return { ...empty(), pending };
  if (openingBatches.length > 0) {
    // 主事务提交后才读完整账本重放，不能在入站事务里嵌套仓库的快照/outbox 事务。
    await assertLease(opts.lease);
    await refreshClosedSummariesAfterOpeningStock(openingBatches, originTransitionProducts);
  }
  if (opts.parentTombstones) {
    opts.parentTombstones.clear();
    parentTombstones.forEach((id) => opts.parentTombstones!.add(id));
  }

  /*
   * 清空账本触发的全量重放：那些墓碑是「清空」本身，不是「对方悄悄删你的单」。
   * 如果照样报「删掉了 N 条」，一次清空就会把真正需要看的提示顶掉；而且给「撤销」
   * 等于让用户一键回滚自己刚做的绝对操作。所以清空轮只收「覆盖 / 复活」。
   */
  if (opts.suppressRemoved) plan.impact.removed = [];

  // 记住见过的 id：下次「本地没有 + 远端活行」才能判成复活（行内不记 line，明细不单独提示）
  let added = 0;
  for (const row of knownRows) {
    if (row.kind === 'line') continue;
    const key = `${row.kind}:${row.record_id}`;
    if (!knownIds.has(key)) {
      knownIds.add(key);
      added += 1;
    }
  }
  if (added > 0) await writeRunMarkers(opts.lease, () => saveKnownIds(knownIds));

  // 回推仍放在事务提交之后：入队是 best-effort，失败不能让已应用的远端行回滚。
  // outbox 虽已纳入 pending 检查的事务范围，回推本身不属于入站落库。
  await repushLocalVersions(plan.repush, opts.lease);
  return { applied, orders: newOrders, pending, invalid: plan.invalid, impact: plan.impact };
}

/** 拉取游标：(updated_at, id) 复合水位，避免同毫秒记录在翻页时被永久跳过 */
export interface PullCursor {
  ts: number;
  id: string;
}

/**
 * 显式列（对应检视 I-001）：只取应用用得到的字段，
 * 不再把 ledger / device_id / schema_version 拉回本地。
 */
const PULL_COLUMNS = 'id,record_id,kind,data,updated_at,record_updated_at,deleted';

/**
 * 旧远端（没重跑 schema.sql，缺 record_updated_at 列）的降级列清单。
 * 推送侧本来就有缺列降级（recordColumnMissing），拉取侧必须对称，
 * 否则以前靠 select=* 能自愈的旧库会被一个 400 彻底打挂整条同步链。
 */
const PULL_COLUMNS_LEGACY = 'id,record_id,kind,data,updated_at,deleted';

/**
 * 拉取侧列缺失判断：GET 的 select 里带未知列时，PostgREST 可能返回 PGRST204
 * （schema cache 找不到列），也可能透传 Postgres 的 42703（column does not exist）。
 * 只有错误文本明确指向 record_updated_at 才降级，避免把网络错误当成缺列。
 */
function pullRecordColumnMissing(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  if (!msg.includes('record_updated_at')) return false;
  return (
    msg.includes('PGRST204') ||
    msg.includes('42703') ||
    /does not exist/i.test(msg) ||
    /schema cache/i.test(msg)
  );
}

/**
 * 构造拉取参数（纯函数，便于单测）。游标语义：
 * - `ts = 0`：首次全量，不加游标条件；
 * - `ts > 0 且 id = ''`：从旧版本升级上来的水位，用 `gte` 重放该毫秒的记录（重复应用幂等）；
 * - 否则：`(updated_at, id)` 严格大于游标。
 */
export function buildPullParams(
  cursor: PullCursor,
  ledgerKey: string,
  limit: number = PAGE_SIZE
): URLSearchParams {
  const params = new URLSearchParams({
    ledger: `eq.${ledgerKey}`,
    order: 'updated_at.asc,id.asc',
    limit: String(limit),
    select: PULL_COLUMNS
  });
  if (cursor.ts <= 0) return params;
  if (!cursor.id) {
    params.set('updated_at', `gte.${cursor.ts}`);
    return params;
  }
  params.set(
    'or',
    `(updated_at.gt.${cursor.ts},and(updated_at.eq.${cursor.ts},id.gt.${cursor.id}))`
  );
  return params;
}

/**
 * 本轮拉取的**请求起点**：把真实游标回退 `OVERLAP_MS` 吸收设备时钟偏斜（见 `OVERLAP_MS`）。
 *
 * - `ts = 0`（首次 / 清空后全量重放）原样返回，起点仍是 0，不会变成负数；
 * - id 置空：退化成 `updated_at >= 起点`，把边界那一毫秒整段重放一遍（幂等），
 *   避免复刻 `(ts,id)` 严格比较时刚好漏掉边界毫秒里 id 更小的行。
 *
 * 只用于**本轮第一页**：`buildPullParams` 与 `nextCursor` 的游标语义保持不变，
 * 持久化游标始终按真实行尾推进；否则每页都会回到同一段、永远推进不了。
 */
export function pullStartCursor(cursor: PullCursor): PullCursor {
  if (cursor.ts <= 0) return cursor;
  return { ts: Math.max(0, cursor.ts - OVERLAP_MS), id: '' };
}

/** 本页最后一条就是新游标；空页保持原游标，服务端乱序导致的回退不采纳 */
export function nextCursor(
  rows: { updated_at: number; id: string }[],
  fallback: PullCursor
): PullCursor {
  if (rows.length === 0) return fallback;
  const tail = rows[rows.length - 1];
  const ts = Number(tail.updated_at) || 0;
  const id = tail.id ?? '';
  // 时间回退，或同一毫秒内 id 比游标更小（服务端乱序）：都不采纳，否则会重复拉同一页
  if (ts < fallback.ts) return fallback;
  if (ts === fallback.ts && id < fallback.id) return fallback;
  return { ts, id };
}

/**
 * 拉取一页。旧远端缺 record_updated_at 列时，用不含该列的列清单重试一次，
 * 并复用推送侧的 recordColumnMissing 标志位做长期缓存（与推送侧策略对称）。
 */
async function fetchRemotePage(
  cfg: SyncConfig,
  cursor: PullCursor,
  limit: number = PAGE_SIZE
): Promise<RemoteRow[]> {
  return fetchRemoteRows(cfg, buildPullParams(cursor, cfg.ledgerKey, limit));
}

/** 分页和缺父补查共用同一套列降级与 cfg 头部。 */
async function fetchRemoteRows(cfg: SyncConfig, params: URLSearchParams): Promise<RemoteRow[]> {
  const request = async (): Promise<RemoteRow[]> => {
    if (recordColumnMissing) params.set('select', PULL_COLUMNS_LEGACY);
    const rows = await rest<RemoteRow[]>(cfg, `yh_records?${params.toString()}`);
    return Array.isArray(rows) ? rows : [];
  };

  try {
    return await request();
  } catch (e) {
    // 已经降级过还报缺列：说明不是这一列的问题，按真实错误往上抛
    if (recordColumnMissing || !pullRecordColumnMissing(e)) throw e;
    recordColumnMissing = true;
    warnDegraded('远端缺少 record_updated_at 列，拉取已降级；升级请先执行新版 supabase/schema.sql');
    return await request();
  }
}

interface ParentLookupContext {
  attempted: Set<string>;
  tombstones: Set<string>;
}

/** PostgREST 保留字符必须在 in 字面值内部转义，再交 URLSearchParams 编码。 */
function quotedFilterValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** 网络在业务事务之前；空结果只代表尚未知晓，不能当父墓碑。 */
async function lookupMissingParents(
  cfg: SyncConfig,
  rows: RemoteRow[],
  context: ParentLookupContext
): Promise<RemoteRow[]> {
  if (context.attempted.size >= PARENT_LOOKUP_MAX) return [];
  const candidates = new Set<string>();
  const pageParents = new Set(rows.filter((row) => row.kind === 'order' &&
    (row.deleted || parseRemoteRecord('order', row.data))).map((row) => row.record_id));
  for (const row of rows) {
    if (row.kind !== 'line' || row.deleted) continue;
    const line = parseRemoteRecord('line', row.data);
    if (line) candidates.add(line.orderId as string);
  }
  // Safari/WebKit may reject unique index key cursors (including on an empty table).
  // The pending table is capped at 10,000 rows, so read values without an index cursor
  // and deduplicate parent ids in memory.
  const waiting = await db.remotePendingLines.toArray();
  waiting.forEach(({ orderId }) => candidates.add(orderId));
  const ids = [...candidates].filter((id) => !pageParents.has(id) &&
    !context.tombstones.has(id) && !context.attempted.has(id)).sort();
  if (ids.length === 0) return [];
  const parents = await db.orders.bulkGet(ids);
  const missing = ids.filter((_, i) => !parents[i]);
  // 轮转遍历不同 parent，避免最前 100 个长时间缺失时其余永远轮不到。
  const after = localStorage.getItem(LS.parentLookupAfter) ?? '';
  const ordered = [...missing.filter((id) => id > after), ...missing.filter((id) => id <= after)];
  const selected = ordered.slice(0, PARENT_LOOKUP_MAX - context.attempted.size);
  const found: RemoteRow[] = [];
  for (let i = 0; i < selected.length; i += PARENT_LOOKUP_BATCH) {
    const batch = selected.slice(i, i + PARENT_LOOKUP_BATCH);
    batch.forEach((id) => context.attempted.add(id));
    const params = new URLSearchParams({
      ledger: `eq.${cfg.ledgerKey}`,
      kind: 'eq.order',
      record_id: `in.(${batch.map(quotedFilterValue).join(',')})`,
      select: PULL_COLUMNS,
      order: 'updated_at.asc,id.asc',
      limit: String(PARENT_LOOKUP_BATCH)
    });
    const response = await fetchRemoteRows(cfg, params);
    found.push(...response.filter((row) => row.kind === 'order' && batch.includes(row.record_id)));
  }
  if (selected.length > 0) await writeRunMarkers(runLeases.get(cfg),
    () => localStorage.setItem(LS.parentLookupAfter, selected[selected.length - 1]));
  return found;
}

/**
 * 读「清空账本」标记行。返回 0 表示读不到（旧库 / 无权限 / 网络问题）：
 * 标记只是自愈兜底，读不到就按普通增量继续，绝不阻断同步，更不能阻断开单。
 */
async function readClearMark(cfg: SyncConfig): Promise<number> {
  try {
    const markerId = clearMarkerId(cfg.ledgerKey);
    const rows = await rest<{ id?: string; updated_at?: number; data?: unknown }[]>(
      cfg,
      `yh_records?id=eq.${encodeURIComponent(markerId)}&select=id,updated_at,data&limit=1`
    );
    const row = Array.isArray(rows) ? rows[0] : undefined;
    // id 对不上说明拿到的不是标记行（旧库 select 差异等），一律当作没有标记
    if (!row || row.id !== markerId) return 0;
    return clearMarkValue(row);
  } catch {
    await assertLease(runLeases.get(cfg));
    return 0;
  }
}

/**
 * 起始游标：先看「清空账本」标记有没有换新值。
 * 换了值就把游标重置为 0 做一次全量重放（重放幂等，代价只是多拉一轮），
 * 这样「清空」不再依赖两台设备的时钟水位：即使对方时钟偏快、
 * 或者 tombstone 与本地水位落在同一毫秒，也能完整清掉并自愈。
 *
 * H1：标记变新时**先丢弃清空前的待推送改动**（`queuedAt < clearedAt`）。
 * 清空是绝对操作：对方断网期间改过的单如果还留在发件箱，会先被 push 落云
 * （syncNow 以前是 push 先于 pull），随后清空标记触发的全量重放又把它当活行保留，
 * 「已清空」就被悄悄撤销了。这里在 push 之前丢掉这些旧改动；
 * 清空**之后**产生的新改动 `queuedAt >= clearedAt` 不受影响，照常推送（本地优先不破）。
 *
 * 游标为 0 且发件箱为空、又没有持久重放义务时才跳过探针；若仍有本机待推送行，必须先检查远端清空标记。
 * syncNow 会把返回值直接交给 `pull`，一轮同步只探一次。
 */
async function resolvePullStart(
  cfg: SyncConfig
): Promise<{ cursor: PullCursor; cleared: boolean }> {
  const local: PullCursor = { ts: lastPullAt(), id: lastPullId() };
  let obligation = await clearReplayObligation(cfg);
  // Reconnect owns its queue until confirmation; never consume an unrelated clear obligation.
  if (await bindings.get(`reconnect-baseline:${protocolScope(cfg)}`)) {
    if (obligation) throw new Error('清空重放尚未完成，请先核对重新连接状态');
    return { cursor: local, cleared: false };
  }
  // A durable obligation is checked before the zero-cursor shortcut: localStorage may be half-published.
  if (local.ts <= 0 && !obligation && await db.outbox.count() === 0) return { cursor: local, cleared: false };
  const mark = await readClearMark(cfg);
  if (mark > 0 && (obligation ? mark > obligation.clearedAt : mark !== clearedMark())) {
    const dropped = await dropOutboxQueuedBefore(cfg, mark, runLeases.get(cfg));
    if (dropped > 0) appendWarn(`清空账本：丢弃 ${dropped} 条清空前的待推送改动（它们属于被清掉的旧账本）`);
    obligation = await clearReplayObligation(cfg);
  }
  if (!obligation) return { cursor: local, cleared: false };
  // IDB is authoritative until scan completion. Every partial localStorage publication is retryable.
  await writeRunMarkers(runLeases.get(cfg), () => {
    setLastPullCursor(obligation!.cursor);
    localStorage.removeItem(LS.lastReplayCursor);
    setClearedMark(obligation!.clearedAt);
  });
  return { cursor: obligation.cursor, cleared: true };
}

/**
 * 丢弃 `queuedAt < clearedAt` 的待推送条目，返回条数。
 *
 * 边界必须严格小于：清空与改动可能落在同一毫秒，`>= clearedAt` 一律视为
 * 「清空之后的新改动」保留下来 —— 宁可多推一条，也不能把用户清空后新记的单吞掉。
 * 只删发件箱、不碰业务表：真正删除本地旧记录仍由远端墓碑（全量重放）完成，
 * 这样即使丢弃后拉取失败，本机账本也还在，不会变成「数据凭空消失」。
 */
async function dropOutboxQueuedBefore(cfg: SyncConfig, clearedAt: number, lease?: SyncLease): Promise<number> {
  return db.transaction('rw', [db.outbox, db.syncMeta], async () => {
    await assertLease(lease);
    const stale = await db.outbox.where('queuedAt').below(clearedAt).primaryKeys();
    await db.outbox.bulkDelete(stale);
    await pullScans.delete(pullScanKey(cfg));
    await clearReplays.put({ key: clearReplayKey(cfg), kind: 'clear-replay', scope: protocolScope(cfg),
      clearEpoch: runProtocols.get(cfg)?.clearEpoch ?? 0, clearedAt, cursor: { ts: 0, id: '' } });
    return stale.length;
  });
}

/** 一轮拉取循环的结果 */
interface PullPassResult {
  /** 本轮实际应用（写入/删除/记为未知类型）的远端行数 */
  pulled: number;
  /** 本轮**新增**的订单数（B3：新设备首屏「已下载 N 单」，与 pulled 行数不是一个口径） */
  pulledOrders: number;
  /** 页数配额用光，且**确认后面还有数据**（探测页非空） */
  capped: boolean;
  /** 本轮扫到的最后一个位置：capped 时据此续扫，避免下一轮从 0 重来 */
  cursor: PullCursor;
  /** 本轮真正扫描到的页尾；可能小于单调持久化水位，用于 capped 续扫。 */
  scanCursor: PullCursor;
  /** 被「本地还有待推送改动」跳过的行数（不是错误，只用于诊断） */
  skippedPending: number;
  /** 被入站校验判非法而跳过的行数 */
  skippedInvalid: number;
  /** H3：本轮被远端覆盖 / 删除 / 复活的记录 */
  impact: RemoteImpact;
}

/**
 * 跑一轮拉取循环（分页 + 幂等应用）。
 *
 * - `start`：本轮起点。第一页的请求起点由 `pullStartCursor` 叠加重叠窗口，后续页跟着真实游标走；
 * - `opts.persistCursor`：是否推进持久化水位。增量轮为 true；重放轮为 false
 *   （水位由增量轮维护，重放只补数据，绝不能把 0 写回水位）；
 * - `opts.replay`：重放轮标记（不记冲突留痕，见 `applyRemoteBatch`）。
 *
 * `capped = true` 表示「页数配额用满，**并且探测页证明后面还有数据**」。
 * 只凭「第 20 页是整页」判断不够：账本恰好 `MAX_PAGES × PAGE_SIZE` 行时最后一页也是整页，
 * 会永远判 capped → 每天（实际是每轮同步）都白跑一次全量。所以满页时补一次 `limit=1`
 * 探测，只有探测有行才算 capped。
 */
async function pullOnce(
  cfg: SyncConfig,
  start: PullCursor,
  replayAll: boolean,
  opts: {
    persistCursor: boolean;
    replay: boolean;
    parents: ParentLookupContext;
    suppressRemoved?: boolean;
    /** Durable capped incremental scan tail, separate from the monotone watermark. */
    requestStart?: PullCursor;
    /**
     * B3 进度回调：每应用完一页就报一次「本轮累计已拉行数」。
     * 只用于新设备首次接入的「正在下载历史…（已拉 N 条）」提示，
     * 不参与任何落库判断（回调抛错也不会中断同步）。
     */
    onPull?: (pulled: number) => void;
  }
): Promise<PullPassResult> {
  // 持久化游标：只按真实行尾推进（绝不写入回退后的起点）
  let cursor = start;
  // 请求扫描游标与持久水位分离：overlap 首页可能完全早于 watermark；后续页仍须从
  // 已扫描页尾继续，不能用单调水位作为请求起点而跳过未读的 overlap 行。
  let requestCursor = opts.requestStart ?? (opts.replay ? start : pullStartCursor(start));
  let pulled = 0;
  let pulledOrders = 0;
  let capped = false;
  let skippedPending = 0;
  let skippedInvalid = 0;
  const impact = emptyRemoteImpact();
  // 清空账本触发的重放：本轮的墓碑属于「清空」本身，不是「对方删你的单」（见 applyRemoteBatch）
  let suppressRemoved = opts.suppressRemoved === true;

  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await fetchRemotePage(cfg, requestCursor);
    const parentRows = await lookupMissingParents(cfg, rows, opts.parents);
    if (rows.length === 0) {
      const applied = await applyRemoteBatch(parentRows, {
        replay: opts.replay, suppressRemoved, parentTombstones: opts.parents.tombstones, drainAll: true, lease: runLeases.get(cfg)
      });
      pulled += applied.applied;
      pulledOrders += applied.orders;
      skippedPending += applied.pending;
      skippedInvalid += applied.invalid;
      mergeRemoteImpact(impact, applied.impact);
      break;
    }

    if (replayAll) {
      const mark = rows
        .filter(isClearMarkerRow)
        .reduce((max, row) => Math.max(max, clearMarkValue(row)), 0);
      if (mark > 0 && mark !== clearedMark()) {
        await writeRunMarkers(runLeases.get(cfg), () => setClearedMark(mark));
        // 本轮之后的行都跟着这次清空走：即使水位检查时没探到标记，这里也能兜住
        suppressRemoved = true;
      }
    }

    // 标记行只用来对齐「清空」状态：既不写业务表，也不进未知 kind 诊断
    const dataRows = [...rows.filter((row) => !isClearMarkerRow(row)), ...parentRows]
      .sort((a, b) => Number(a.updated_at) - Number(b.updated_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (dataRows.length > 0) {
      const applied = await applyRemoteBatch(dataRows, {
        replay: opts.replay,
        suppressRemoved,
        parentTombstones: opts.parents.tombstones,
        drainAll: page === 0,
        lease: runLeases.get(cfg)
      });
      pulled += applied.applied;
      pulledOrders += applied.orders;
      skippedPending += applied.pending;
      skippedInvalid += applied.invalid;
      mergeRemoteImpact(impact, applied.impact);
      // B3：进度只影响提示文案，回调异常绝不能打断同步（同步语义不变）
      try {
        opts.onPull?.(pulled);
      } catch {
        /* 忽略：进度提示失败不影响数据落库 */
      }
    }
    // 先落库、核租约，再推进游标：暂停后的迟到响应不得移动新账本水位。
    cursor = nextCursor(rows, cursor);
    await writeRunMarkers(runLeases.get(cfg), () => { if (opts.persistCursor) setLastPullCursor(cursor); });
    // 水位单调性只约束持久化，不约束扫描进度；后续请求按该页真实尾部继续。
    requestCursor = nextCursor(rows, requestCursor);
    if (rows.length < PAGE_SIZE) break;
    if (page < MAX_PAGES - 1) continue;

    // 页数配额用满且最后一页是整页：补一次 limit=1 的探测，确认后面到底还有没有数据。
    // 探测为空 → 本轮已经扫到尾，不算 capped（否则账本恰好 1 万行时永远判 capped，
    // 每轮同步都从 0 重放一遍）；探测有行 → 确实还有后续，交给调用方续扫。
    const probe = await fetchRemotePage(cfg, requestCursor, 1);
    capped = probe.length > 0;
  }
  // 后页补齐明细后，刷新先前页累计的订单变更能力；读取和完成性判定共用短事务。
  const affectedOrders = remoteChangeList(impact).filter((change) => change.kind === 'order').map((change) => change.recordId);
  if (affectedOrders.length) {
    await db.transaction('rw', [db.orders, db.lines, db.remoteOrderUndo, db.remotePendingLines, db.syncMeta], async () => {
      await assertLease(runLeases.get(cfg));
      await finalizeRemoteOrderUndo(affectedOrders, impact);
    });
  }
  return { pulled, pulledOrders, capped, cursor, scanCursor: requestCursor, skippedPending, skippedInvalid, impact };
}

/**
 * 「每日首次全量重放」的低频兜底轮。
 *
 * 为什么需要：`OVERLAP_MS`（5 分钟重叠窗口）只能吸收**分钟级**时钟偏斜。某台设备被手改系统时间、
 * 或 RTC 无电导致时钟偏了小时/天级时，它推上去的 `updated_at` 会落在本机水位之下很久，
 * 5 分钟窗口完全盖不住，于是本机长期漏拉且**完全静默**（没有任何报错、报表也看不出少）。
 * 所以再加一层低频兜底：每天第一次同步额外做一次从 0 开始的全量重放，把水位以下的行补回来。
 *
 * 关键取舍：
 * - **幂等**：重放是把已应用过的行再走一遍，`applyRemoteBatch` 的 bulkPut / delete 本身幂等，
 *   所以不需要额外去重；但重放轮**不回推、不记冲突**（见 `applyRemoteBatch`），
 *   否则每天都会把发件箱和 conflicts 表灌一遍；
 * - **不动水位**：重放轮 `persistCursor = false`，水位仍由增量轮按真实行尾维护；
 * - **失败不落标记**：抛错（网络 / 5xx）时不写 `lastReplay`，下次同步自动重试；
 * - **触到页数上限也不落标记**：说明可能还没扫到尾，先不认「今天补过了」，下次同步会再从 0 补一遍
 *   （重放幂等，重复扫只是多花几次请求，不会写坏数据）。本摊账本远小于
 *   `MAX_PAGES × PAGE_SIZE`（1 万行），所以正常规模下一轮就能扫完。
 */
async function dailyReplay(cfg: SyncConfig, parents: ParentLookupContext): Promise<PullPassResult> {
  // 上一轮若因页数配额中断，从续扫游标接着扫；否则从 0 开始（见 LS.lastReplayCursor）
  const resume = lastReplayCursor();
  console.info(resume.ts > 0 ? '[sync] 今日全量重放（续扫）' : '[sync] 今日首次同步做全量重放');
  const pass = await pullOnce(cfg, resume.ts > 0 ? resume : { ts: 0, id: '' }, true, {
    persistCursor: false,
    replay: true,
    parents
  });
  warnSkippedRows(pass.skippedPending, pass.skippedInvalid);
  if (pass.capped) {
    // 探测页证明后面还有数据：把扫到的位置落盘，下一轮从这里续扫。
    // 只「不落标记」是不够的 —— 那样下一轮又从 0 重来，第 N 万行之后永远扫不到（H-1）。
    await writeRunMarkers(runLeases.get(cfg), () => setLastReplayCursor(pass.cursor));
    console.warn(`[sync] 全量重放未扫完（已扫至 ${pass.cursor.ts}），下次同步继续补`);
    warnReplayIncomplete(pass.cursor.ts);
    return pass;
  }
  await writeRunMarkers(runLeases.get(cfg), () => {
    clearLastReplayCursor();
    clearWarnByPrefix(WARN_REPLAY_PREFIX);
    setLastReplayDate(localDate());
  });
  console.info(`[sync] 全量重放完成，已应用 ${pass.pulled} 行`);
  return pass;
}

/** 一轮 pull 的结果：行数（诊断）+ H3 的「对方改动」 */
interface PullOutcome {
  pulled: number;
  hasMore: boolean;
  /** 本轮新增订单数（B3 首次接入提示「已下载 N 单」用） */
  pulledOrders: number;
  impact: RemoteImpact;
}

async function pull(
  cfg: SyncConfig,
  start?: PullCursor,
  cleared = false,
  onPull?: (pulled: number) => void
): Promise<PullOutcome> {
  // syncNow 在 push 之前已经做过清空标记检查（H1）；这里复用那次的起点，
  // 避免一轮同步为同一条标记打两次探针。
  let from: PullCursor;
  let clearedThisRound = cleared;
  if (start) {
    from = start;
  } else {
    const resolved = await resolvePullStart(cfg);
    from = resolved.cursor;
    clearedThisRound = resolved.cleared;
  }
  const obligation = await clearReplayObligation(cfg);
  if (obligation) {
    // Clear replay has its own durable tail, independent of today's replay flag and overlap watermark.
    const parents: ParentLookupContext = { attempted: new Set(), tombstones: new Set() };
    const pass = await pullOnce(cfg, obligation.cursor, true, {
      persistCursor: true, replay: true, parents, suppressRemoved: true, onPull
    });
    warnSkippedRows(pass.skippedPending, pass.skippedInvalid);
    await db.transaction('rw', db.syncMeta, async () => {
      await assertLease(runLeases.get(cfg));
      const current = await clearReplayObligation(cfg);
      if (!current || current.clearedAt !== obligation.clearedAt) return;
      if (pass.capped) await clearReplays.put({ ...current, cursor: pass.cursor });
      else {
        // Publish completion before deleting the obligation: a storage failure leaves retryable work.
        setLastPullCursor(pass.cursor);
        localStorage.removeItem(LS.lastReplayCursor);
        setClearedMark(current.clearedAt);
        setLastReplayDate(localDate());
        await clearReplays.delete(current.key);
      }
    });
    if (pass.capped) warnReplayIncomplete(pass.cursor.ts);
    else clearWarnByPrefix(WARN_REPLAY_PREFIX);
    return { pulled: pass.pulled, pulledOrders: pass.pulledOrders, impact: pass.impact, hasMore: pass.capped };
  }
  // 本轮是否从 0 全量重放（首次 / 清空账本后）：全量时看到标记行即可直接对齐，不必多打探针
  const replayAll = from.ts <= 0;
  const impact = emptyRemoteImpact();
  const parents: ParentLookupContext = { attempted: new Set(), tombstones: new Set() };

  // 增量轮：起点叠加重叠窗口，持久化水位按真实行尾推进
  const scanKey = pullScanKey(cfg);
  const epoch = runProtocols.get(cfg)?.clearEpoch ?? 0;
  const savedScan = await pullScans.get(scanKey);
  const requestStart = savedScan && savedScan.clearEpoch === epoch ? savedScan.cursor : undefined;
  const incremental = await pullOnce(cfg, from, replayAll, {
    persistCursor: true,
    replay: false,
    parents,
    suppressRemoved: clearedThisRound,
    requestStart,
    onPull
  });
  // Preserve the actual page tail across capped rounds, without moving the monotone watermark.
  // Network/apply errors throw before this point, so retries repeat the prior safe scan position.
  await db.transaction('rw', db.syncMeta, async () => {
    await assertLease(runLeases.get(cfg));
    if (incremental.capped) await pullScans.put({ key: scanKey, clearEpoch: epoch, cursor: incremental.scanCursor });
    else await pullScans.delete(scanKey);
  });
  const pulled = incremental.pulled;
  const pulledOrders = incremental.pulledOrders;
  mergeRemoteImpact(impact, incremental.impact);
  warnSkippedRows(incremental.skippedPending, incremental.skippedInvalid);

  if (incremental.capped) warnReplayIncomplete(incremental.cursor.ts);
  if (lastReplayDate() === localDate()) return { pulled, pulledOrders, impact, hasMore: incremental.capped };

  // 水位本来就是 0：增量轮已经是一次完整全量，不必再叠一层，补落标记即可
  if (replayAll) {
    // 被页数配额截断时记下续扫点：下一轮的每日重放从那里接着扫，而不是再从 0 开始
    await writeRunMarkers(runLeases.get(cfg), () => {
      if (incremental.capped) setLastReplayCursor(incremental.cursor);
      else {
        clearLastReplayCursor();
        setLastReplayDate(localDate());
      }
    });
    return { pulled, pulledOrders, impact, hasMore: incremental.capped };
  }

  const replay = await dailyReplay(cfg, parents);
  mergeRemoteImpact(impact, replay.impact);
  // 续扫已经到尾时，增量 overlap 的页数上限不再使本轮假装仍未完成。
  const hasMore = replay.capped || (incremental.capped && replay.cursor.ts < incremental.cursor.ts);
  return { pulled, pulledOrders: pulledOrders + replay.pulledOrders, impact, hasMore };
}

/* ------------------------------------------------- 冲突查看与「用云端」 */

/** 设置页「同步冲突」列表的一条（已格式化，UI 只管渲染） */
export interface ConflictView {
  id: number;
  at: string;
  kind: string;
  recordId: string;
  /** 单号/商品名等一眼能认出的标题 */
  title: string;
  /** 本地值摘要（金额、支付方式、时间等关键字段） */
  localText: string;
  /** 云端值摘要 */
  remoteText: string;
  /** The local baseline captured by this conflict still matches the current row. */
  canAdopt: boolean;
  disabledReason?: string;
}

const CONFLICT_KIND_LABEL: Record<string, string> = {
  order: '订单',
  line: '明细',
  product: '商品',
  batch: '进货',
  adjustment: '库存调整',
  session: '场次',
  setting: '设置'
};

const PAY_LABEL: Record<string, string> = {
  cash: '现金',
  wechat: '微信',
  alipay: '支付宝'
};

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

function pickStr(obj: unknown, key: string): string | null {
  if (!isPlainObject(obj)) return null;
  const v = obj[key];
  return typeof v === 'string' && v ? v : null;
}

function pickNum(obj: unknown, key: string): number | null {
  if (!isPlainObject(obj)) return null;
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 列表标题：订单用时间、商品用名称，其余退回 `类型 id` */
function conflictTitle(kind: string, recordId: string, local: unknown, remote: unknown): string {
  const label = CONFLICT_KIND_LABEL[kind] ?? kind;
  if (kind === 'order') {
    const at = pickStr(local, 'createdAt') ?? pickStr(remote, 'createdAt');
    if (at) return `${label} ${isoToLocalDate(at)} ${isoToTime(at)}`;
  }
  if (kind === 'product') {
    const name = pickStr(local, 'name') ?? pickStr(remote, 'name');
    if (name) return `${label} ${name}`;
  }
  return `${label} ${recordId}`;
}

/** 本地值 / 云端值的摘要：只展示会被摊主感知的字段 */
function conflictValueText(kind: string, raw: unknown): string {
  if (!isPlainObject(raw)) return '（空）';
  const parts: string[] = [];
  switch (kind) {
    case 'order': {
      const total = pickNum(raw, 'totalFen');
      if (total !== null) parts.push(`¥${fenToStr(total)}`);
      const pay = pickStr(raw, 'payMethod');
      if (pay) parts.push(PAY_LABEL[pay] ?? pay);
      if (raw.voided === true) parts.push('已作废');
      const at = pickStr(raw, 'createdAt') ?? pickStr(raw, 'updatedAt');
      if (at) parts.push(`${isoToLocalDate(at)} ${isoToTime(at)}`);
      break;
    }
    case 'product': {
      const name = pickStr(raw, 'name');
      if (name) parts.push(name);
      const price = pickNum(raw, 'priceList');
      if (price !== null) parts.push(`标价 ¥${fenToStr(price)}`);
      const unit = pickStr(raw, 'unitBase');
      if (unit) parts.push(`单位 ${unit}`);
      break;
    }
    case 'line': {
      const qty = pickNum(raw, 'qtyBase');
      if (qty !== null) parts.push(`数量 ${qty}`);
      const amount = pickNum(raw, 'amountFen');
      if (amount !== null) parts.push(`¥${fenToStr(amount)}`);
      break;
    }
    default: {
      const text = JSON.stringify(raw);
      return text.length > 80 ? `${text.slice(0, 77)}…` : text;
    }
  }
  return parts.length > 0 ? parts.join(' · ') : '（无关键字段）';
}

/**
 * 读取冲突列表（设置页「查看」用）。
 * 只读本机冲突与当前记录，不触发网络请求；历史按时间倒序，当前基线变化时旧操作失效。
 */
export async function loadConflicts(): Promise<ConflictView[]> {
  const rows = await db.conflicts.orderBy('at').reverse().toArray();
  return Promise.all(rows.map(async (row) => {
    const local = safeParse(row.local);
    const remote = safeParse(row.remote);
    const kind = KNOWN_KINDS.has(row.kind as Kind) ? row.kind as Kind : null;
    const current = kind && row.kind !== 'setting'
      ? await TABLE_BY_KIND[kind].get(row.recordId)
      : kind === 'setting' ? await db.settings.get(row.recordId) : undefined;
    const baselineStillCurrent = kind === 'setting'
      ? isPlainObject(local) && isPlainObject(current) && typeof local.value === 'string' && current.value === local.value
      : current !== undefined && canonicalJson(current) === canonicalJson(isPlainObject(local)
        ? { ...local, id: row.recordId }
        : local);
    const canAdopt = Boolean(baselineStillCurrent);
    return {
      id: row.id ?? 0,
      at: row.at,
      kind: row.kind,
      recordId: row.recordId,
      title: conflictTitle(row.kind, row.recordId, local, remote),
      localText: conflictValueText(row.kind, local),
      remoteText: conflictValueText(row.kind, remote),
      canAdopt,
      disabledReason: canAdopt ? undefined : '本机记录已更新：此冲突仅供核对，用云端操作已失效'
    };
  }));
}

/**
 * 采用云端版本（设置页「用云端」）：把冲突行里的 `remote` 快照写回本地，然后删掉这条冲突。
 *
 * 冲突行只保存该记录快照，订单没有子行快照，因此采用前必须核对本机明细清单/金额。
 * 为什么直接写库而不是复用 pull：单条重放要重造
 * 分页/游标/校验一整套上下文；这里走与入站落库**同一套**校验（parseRemoteRecord）
 * 和字段投影，既简单又不会把脏字段写进业务表。
 *
 * 只采用已保存的云端快照：本机基线变化时拒绝，不把历史快照当作当前云端的新读取结果。
 * 沿用不额外入队的采纳规则；未观察到的远端后续变化仍由正常同步负责。
 * 写入放在事务里，冲突删除与业务写入同生共死 —— 中途失败时冲突行仍在，用户可以重试。
 */
export async function adoptRemoteConflict(id: number): Promise<void> {
  const row = await db.conflicts.get(id);
  if (!row) return;
  if (!KNOWN_KINDS.has(row.kind as Kind)) throw new Error(`未知记录类型：${row.kind}`);
  const kind = row.kind as Kind;

  const remote = safeParse(row.remote);
  if (!isPlainObject(remote)) throw new Error('云端快照是空的，没有采用');
  const parsed = parseRemoteRecord(kind, remote);
  if (!parsed) throw new Error('云端快照没通过校验，没有采用');

  await db.transaction('rw', [TABLE_BY_KIND[kind], db.lines, db.outbox, db.conflicts, db.syncMeta], async () => {
    await assertWritable();
    await assertWriteGeneration(row.dataGeneration ?? 0);
    if (canonicalJson(await db.conflicts.get(id)) !== canonicalJson(row)) throw new Error('冲突快照已变化，请重新核对');
    const currentLocal = await TABLE_BY_KIND[kind].get(row.recordId);
    const localBaseline = safeParse(row.local);
    const baselineStillCurrent = kind === 'setting'
      ? isPlainObject(localBaseline) && isPlainObject(currentLocal) && typeof localBaseline.value === 'string' && currentLocal.value === localBaseline.value
      : currentLocal !== undefined && canonicalJson(currentLocal) === canonicalJson(isPlainObject(localBaseline)
        ? { ...localBaseline, id: row.recordId }
        : localBaseline);
    if (!baselineStillCurrent) throw new Error('本机记录已更新：此冲突仅供核对，用云端操作已失效');
    if (kind === 'order' && isPlainObject(localBaseline) && Array.isArray(localBaseline.lineIds)) {
      const currentLines = await db.lines.where('orderId').equals(row.recordId).toArray();
      if (!compareLineSetAndTotal(currentLocal as SalesOrder | undefined, currentLines,
        localBaseline.lineIds as string[], typeof localBaseline.totalFen === 'number' ? localBaseline.totalFen : undefined)) {
        throw new Error('本机订单明细在冲突后已修改，请重新核对');
      }
    }
    const queued = await db.outbox.get(`${kind}:${row.recordId}`);
    if ((queued?.revision ?? null) !== (row.localRevision ?? null)) {
      throw new Error('本机记录在冲突后已有新修改，请重新核对');
    }
    if (kind === 'order') {
      const remoteOrder = { ...projectDeclaredFields('order', parsed), id: row.recordId } as SalesOrder;
      const localLines = await db.lines.where('orderId').equals(row.recordId).toArray();
      if (remoteOrder.lineIds !== undefined) {
        if (!compareLineSetAndTotal(remoteOrder, localLines, remoteOrder.lineIds, remoteOrder.totalFen)) {
          throw new Error('云端订单明细清单与本机明细不一致；请先同步完整明细后重试采用');
        }
      } else if (!Number.isFinite(remoteOrder.totalFen) ||
        localLines.some((line) => line.orderId !== row.recordId || !Number.isFinite(line.qtyBase) || line.qtyBase <= 0 ||
          !Number.isFinite(line.amountFen) || line.amountFen < 0) ||
        localLines.reduce((sum, line) => sum + line.amountFen, 0) !== remoteOrder.totalFen) {
        throw new Error('云端旧版订单总额与本机明细不一致；请先核对明细后重试采用');
      }
    }
    if (kind === 'setting') {
      const value = parsed.value;
      if (typeof value !== 'string') throw new Error('云端设置值不合法，没有采用');
      await db.settings.put({ key: row.recordId, value });
    } else if (kind === 'session') {
      // 场次沿用既有合并口径：采用云端不等于无条件覆盖本机补记
      const remoteSession = projectDeclaredFields('session', parsed) as unknown as Session;
      const cur = await db.sessions.get(row.recordId);
      const merged = cur
        ? mergeSessionPair(cur, { ...remoteSession, id: row.recordId })
        : { ...remoteSession, id: row.recordId };
      await db.sessions.put(merged);
    } else {
      await TABLE_BY_KIND[kind].put({
        ...projectDeclaredFields(kind, parsed),
        id: row.recordId
      });
    }
    await db.conflicts.delete(id);
  });
}

/* ------------------------------------------------------------------ 对外 */

export interface SyncResult {
  pushed: number;
  pulled: number;
  /** 本机仍等待主单的明细数，不计入业务账本。 */
  deferredLines: number;
  /** 分页未扫完或待决未解决，界面不能报告完整同步。 */
  hasMore: boolean;
  /** B3：本轮**新增**的订单数（新设备首次接入时提示「已下载 N 单」） */
  pulledOrders: number;
  /** H3：本轮被远端覆盖 / 删除 / 复活的记录（供 useSync 合成一条可撤销 Toast） */
  impact: RemoteImpact;
}

/**
 * @param onPull B3 进度回调：每应用完一页报一次累计行数。
 *   只是给「正在下载历史…（已拉 N 条）」用的旁路信号，不改变 push/pull 顺序与落库语义。
 */
/** 首次下载未完整时跨重启保持；扫描完但有待决仍需继续下载。 */
export function initialSyncPending(): boolean {
  return !lastSyncAt() || localStorage.getItem(LS.initialPending) === '1' || Boolean(localStorage.getItem(LS.lastReplayCursor));
}

async function countIncompleteManifestOrders(): Promise<number> {
  const orders = await db.orders.toArray();
  const manifested = orders.filter((order) => Array.isArray(order.lineIds));
  if (manifested.length === 0) return 0;
  const lines = await db.lines.where('orderId').anyOf(manifested.map((order) => order.id)).toArray();
  const byOrder = new Map<string, SaleLine[]>();
  for (const line of lines) {
    if (!line) continue;
    const group = byOrder.get(line.orderId) ?? [];
    group.push(line);
    byOrder.set(line.orderId, group);
  }
  return manifested.filter((order) =>
    !compareLineSetAndTotal(order, byOrder.get(order.id) ?? [], order.lineIds, order.totalFen)).length;
}

export async function syncNow(
  cfg: SyncConfig,
  onPull?: (pulled: number) => void
): Promise<SyncResult> {
  return runSyncExclusive(async (lease) => {
  cfg = { ...cfg };
  runLeases.set(cfg, lease);
  try {
  if (!navigator.onLine) throw new Error('当前离线');
  await completeRecoveryCleanup();
  if (await pendingClear(cfg)) throw new Error('清空操作结果待确认，请先在设置中查询或重试同一操作');
  await negotiateProtocol(cfg, lease);
  const deviceId = (await db.settings.get('deviceId'))?.value ?? '';
  // H1：清空标记检查必须在 push 之前。否则本机（B）断网期间的旧改动会先落云，
  // 清空标记触发的全量重放随后又把这些「复活」的行当成正常数据保留下来。
  // resolvePullStart 在标记变新时会丢弃 `queuedAt < clearedAt` 的发件箱条目；
  // 清空之后的新改动不受影响，会在下面的 pushOutbox 里正常补发。
  const start = await resolvePullStart(cfg);
  const reconciled = await pushReconnectBaseline(cfg, lease);
  const pushed = reconciled ?? await pushOutbox(cfg, deviceId);
  const { pulled, pulledOrders, impact, hasMore: capped } = await pull(cfg, start.cursor, start.cleared, onPull);
  const deferredLines = await db.remotePendingLines.count();
  const incompleteOrders = await countIncompleteManifestOrders();
  const hasMore = capped || deferredLines > 0 || incompleteOrders > 0;
  const waitingPrefix = '明细等待主单同步';
  if (deferredLines > 0) replaceWarnByPrefix(waitingPrefix, `${waitingPrefix}：${deferredLines} 条；父单可能未到，或与本机待推订单/清单冲突，后续同步重试并需核对`);
  else clearWarnByPrefix(waitingPrefix);
  const incompletePrefix = '订单明细不完整';
  if (incompleteOrders > 0) replaceWarnByPrefix(incompletePrefix, `${incompletePrefix}：${incompleteOrders} 单的清单/金额与本机明细不符；首次同步保持未完成，请检查云端分页或该订单`);
  else clearWarnByPrefix(incompletePrefix);
  await writeRunMarkers(lease, () => {
    if (initialSyncPending()) {
      if (hasMore) localStorage.setItem(LS.initialPending, '1');
      else localStorage.removeItem(LS.initialPending);
    }
    localStorage.setItem(LS.lastSync, String(Date.now()));
    localStorage.removeItem(LS.error);
  });
  return { pushed, pulled, pulledOrders, impact, deferredLines, hasMore };
  } finally {
    runLeases.delete(cfg);
  }
  });
}

export async function testSyncConfig(cfg: SyncConfig): Promise<void> {
  await rest(cfg, 'yh_records?select=id&limit=1');
}

/** 清云只有单个幂等 RPC；未知结果保留操作号，同一操作重试不会删除后来新单。 */
export function clearCloud(cfg: SyncConfig): Promise<ClearReceipt> {
  return runMaintenance('clear-cloud', async (lease) => {
    const receipt = await clearLedgerRpc(cfg, lease.signal);
    await assertLeaseCurrent(lease);
    return receipt;
  });
}

/** 提交期间保持同一维护租约；云端确认之前绝不清本机。 */
export function clearCloudAndLocal(cfg: SyncConfig): Promise<ClearReceipt> {
  return runMaintenance('clear-cloud', async (lease) => {
    const receipt = await clearLedgerRpc(cfg, lease.signal);
    await assertLeaseCurrent(lease);
    const completionKey = `clear-local-complete:${protocolScope(cfg)}`;
    const completions = db.table<{ key: string; operationId: string }, string>('syncMeta');
    const completed = await completions.get(completionKey);
    if (completed?.operationId !== receipt.operationId) {
      await clearLocalSafely(lease, { key: completionKey, operationId: receipt.operationId });
    } else await completeRecoveryCleanup();
    await db.transaction('rw', db.syncMeta, async () => {
      await assertLeaseCurrent(lease);
      await bindings.put({ key: 'sync-binding', scope: protocolScope(cfg), clearEpoch: receipt.clearEpoch });
      await finishClearOperation(cfg, receipt.operationId);
      await completions.delete(completionKey);
    });
    return receipt;
  });
}

export async function syncPending(): Promise<number> {
  return pendingCount();
}
