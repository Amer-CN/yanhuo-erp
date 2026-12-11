import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBackup } from '../../src/db/merge';
import { validateBackup } from '../../src/db/backupValidation';
import type { AppData, SaleLine, Session } from '../../src/db/types';
import type { RecordInput } from '../../src/db/repo';

export interface InputMeta {
  kind: 'caller-declared-real' | 'synthetic-tool-validation';
  sha256: string;
  bytes: number;
  counts: Record<keyof AppData, number>;
  openingBatchCount: number;
  voidedOrderCount: number;
  giftLineCount: number;
  probeLineCount: number;
  probeAddsOpenSession: true;
}

export interface PreparedInput {
  data: AppData;
  meta: InputMeta;
  clockIso: string;
  probeSession: Session;
  probe: RecordInput;
}

export function prepareInput(text: string, kind: string | undefined): PreparedInput {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(text);
  const inputSha256 = createHash('sha256').update(bytes).digest('hex');
  return prepareInputVerified(text, bytes.byteLength, inputSha256, kind);
}

export function prepareInputBytes(bytes: Uint8Array, kind: string | undefined): PreparedInput {
  const exactBytes = new Uint8Array(bytes);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(exactBytes);
  } catch {
    throw new Error('离线备份必须是有效 UTF-8；拒绝解析不确定的原始字节。');
  }
  const inputSha256 = createHash('sha256').update(exactBytes).digest('hex');
  return prepareInputVerified(text, exactBytes.byteLength, inputSha256, kind);
}

function prepareInputVerified(
  text: string, byteLength: number, inputSha256: string, kind: string | undefined
): PreparedInput {
  if (kind !== 'real' && kind !== 'validation') {
    throw new Error('请显式设置 YH_PERF_INPUT_KIND=real 或 validation；不自动生成替代输入。');
  }
  let file: ReturnType<typeof parseBackup>;
  let exportedAt: unknown;
  try {
    file = parseBackup(text);
    exportedAt = (JSON.parse(text) as { exportedAt?: unknown }).exportedAt;
    // parse permits some legacy add-only references; a standalone replay needs every parent.
    validateBackup(file, true);
  } catch {
    throw new Error('离线备份校验失败；未重放，错误内容不输出业务标识。');
  }
  const { data } = file;
  const byOrder = new Map<string, SaleLine[]>();
  for (const line of data.lines) {
    const children = byOrder.get(line.orderId) ?? [];
    children.push(line);
    byOrder.set(line.orderId, children);
  }
  const candidates = data.orders.filter((order) => {
    const children = byOrder.get(order.id);
    return !order.voided && children?.length && children.every((line) =>
      line.qtyBase > 0 && line.amountFen >= 0 && (line.gift || line.amountFen > 0) &&
      line.listUnitPriceFen >= 0 && Number.isSafeInteger(line.listUnitPriceFen * line.qtyBase));
  }).sort((a, b) => byOrder.get(a.id)!.length - byOrder.get(b.id)!.length);
  const source = candidates[Math.floor((candidates.length - 1) / 2)];
  if (!source) throw new Error('输入没有可重放的有效销售单；不自动生成替代销量。');

  let latest = 0;
  const consider = (at: string) => {
    const instant = Date.parse(at);
    if (Number.isFinite(instant)) latest = Math.max(latest, instant);
  };
  // parseBackup fills missing exportedAt from wall time; use only the source envelope's value.
  if (typeof exportedAt === 'string') consider(exportedAt);
  for (const row of data.orders) consider(row.createdAt);
  for (const row of data.batches) consider(row.createdAt);
  for (const row of data.sessions) {
    consider(row.startedAt);
    if (row.closedAt) consider(row.closedAt);
  }
  const clockIso = new Date(latest + 1000).toISOString();
  const sessionIds = new Set(data.sessions.map((row) => row.id));
  let probeSessionId = `__perf_probe_session_${inputSha256.slice(0, 16)}`;
  let sessionSuffix = 0;
  while (sessionIds.has(probeSessionId)) probeSessionId = `__perf_probe_session_${inputSha256.slice(0, 16)}_${++sessionSuffix}`;
  const orderIds = new Set(data.orders.map((row) => row.id));
  let commandId = `__perf_probe_order_${inputSha256.slice(0, 16)}`;
  let orderSuffix = 0;
  while (orderIds.has(commandId)) commandId = `__perf_probe_order_${inputSha256.slice(0, 16)}_${++orderSuffix}`;
  const probeSession: Session = {
    id: probeSessionId, deviceId: '__perf_probe_device__', startedAt: clockIso,
    status: 'open', openedBy: '__perf_probe__', patchedCount: 0, updatedAt: clockIso
  };
  const probe: RecordInput = {
    commandId, deviceId: probeSession.deviceId, operator: '__perf_probe__', payMethod: source.payMethod,
    sessionId: probeSessionId,
    lines: byOrder.get(source.id)!.map((line) => ({
      productId: line.productId, qtyBase: line.qtyBase, unit: line.unit, qty: line.qty,
      listUnitPriceFen: line.listUnitPriceFen, unitPriceFen: line.unitPriceFen,
      amountFen: line.amountFen, gift: line.gift
    }))
  };
  const tables = ['products', 'batches', 'orders', 'lines', 'adjustments', 'sessions', 'settings'] as const;
  const counts = Object.fromEntries(tables.map((table) => [table, data[table].length])) as InputMeta['counts'];
  return { data, clockIso, probeSession, probe, meta: {
    kind: kind === 'real' ? 'caller-declared-real' : 'synthetic-tool-validation',
    sha256: inputSha256,
    bytes: byteLength, counts,
    openingBatchCount: data.batches.filter((row) => row.origin === 'opening').length,
    voidedOrderCount: data.orders.filter((row) => row.voided).length,
    giftLineCount: data.lines.filter((row) => row.gift).length,
    probeLineCount: probe.lines.length, probeAddsOpenSession: true
  } };
}

export interface ProbeIdGenerator {
  reset(): void;
  next(): string;
}

/** One stable, collision-free sequence for a specific input, reset per measured sample. */
export function createProbeIdGenerator(input: PreparedInput): ProbeIdGenerator {
  const reserved = new Set<string>([
    ...input.data.products.map((row) => row.id), ...input.data.batches.map((row) => row.id),
    ...input.data.orders.map((row) => row.id), ...input.data.lines.map((row) => row.id),
    ...input.data.adjustments.map((row) => row.id), ...input.data.sessions.map((row) => row.id),
    ...input.data.settings.map((row) => row.key), input.probeSession.id, input.probe.commandId ?? ''
  ]);
  const prefix = `__perf_probe_${input.meta.sha256.slice(0, 16)}_`;
  let used = new Set(reserved);
  let sequence = 0;
  return {
    reset() { used = new Set(reserved); sequence = 0; },
    next() {
      let candidate = `${prefix}${sequence++}`;
      while (used.has(candidate)) candidate = `${prefix}${sequence++}`;
      used.add(candidate);
      return candidate;
    }
  };
}

export function verifySourceUnchanged(readSource: () => string | Uint8Array, expectedSha256: string): void {
  let source: string | Uint8Array;
  try { source = readSource(); }
  catch { throw new Error('测量结束时无法复读输入文件；可能已移动或不可读，拒绝生成报告。'); }
  const actual = createHash('sha256').update(typeof source === 'string' ? new TextEncoder().encode(source) : source).digest('hex');
  if (actual !== expectedSha256) throw new Error('输入文件内容已变化，拒绝生成可对照报告。');
}

export { hashMeasurementSources, listMeasurementSourcePaths } from '../../scripts/perf-input-manifest.mjs';

export interface SampleStats {
  n: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
  samples: number[];
}

export function sampleStats(samples: number[]): SampleStats {
  if (samples.length === 0 || samples.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error('计时样本必须是非空的有限非负数。');
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1];
  return { n: samples.length, p50: quantile(0.5), p95: quantile(0.95),
    min: sorted[0], max: sorted[sorted.length - 1], samples: [...samples] };
}

export async function measure(
  n: number, operation: () => unknown | Promise<unknown>, reset?: () => Promise<void>
): Promise<SampleStats> {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('计时样本数必须是正整数。');
  const samples: number[] = [];
  for (let i = 0; i <= n; i++) {
    await reset?.();
    const start = performance.now();
    await operation();
    const elapsed = performance.now() - start;
    if (i > 0) samples.push(elapsed);
  }
  return sampleStats(samples);
}

export function stageReport(
  directory: string, label: string | undefined, stagingId: string | undefined, report: unknown
): { stagedPath: string; finalPath: string } {
  if (!label || !/^[a-z][a-z0-9-]{0,39}$/i.test(label)) {
    throw new Error('YH_PERF_LABEL 必须是 1–40 位字母/数字/连字符，且以字母开头。');
  }
  if (!stagingId || !/^[0-9a-f-]{36}$/i.test(stagingId)) {
    throw new Error('缺少有效的父启动器暂存编号；不直接发布最终报告。');
  }
  const stageDirectory = join(directory, '.staging');
  const stagedPath = join(stageDirectory, `input-${label}-${stagingId}.json`);
  const finalPath = join(directory, `input-${label}.json`);
  try {
    mkdirSync(stageDirectory, { recursive: true });
    writeFileSync(stagedPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  } catch {
    throw new Error('无法独占写入待确认测量报告；未发布最终报告。');
  }
  return { stagedPath, finalPath };
}

export function writeReportOnce(directory: string, label: string | undefined, report: unknown): string {
  if (!label || !/^[a-z][a-z0-9-]{0,39}$/i.test(label)) {
    throw new Error('YH_PERF_LABEL 必须是 1–40 位字母/数字/连字符，且以字母开头。');
  }
  const path = join(directory, `input-${label}.json`);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  } catch {
    throw new Error('拒绝覆盖报告或输出目录不可写；请使用新 YH_PERF_LABEL，输入文件未改动。');
  }
  return path;
}
