export interface ValidatedBackupShape {
  app: 'yanhuo-erp';
  data: {
    products: unknown[];
    orders: unknown[];
    batches?: unknown[];
    lines?: unknown[];
    adjustments?: unknown[];
    sessions?: unknown[];
    settings?: unknown[];
    [extraField: string]: unknown;
  };
  [extraField: string]: unknown;
}

const TABLES = ['products', 'batches', 'orders', 'lines', 'adjustments', 'sessions', 'settings'] as const;
type TableName = (typeof TABLES)[number];
type Row = Record<string, unknown>;

function fail(table: string, id: unknown, field: string, reason: string): never {
  const identity = typeof id === 'string' && id ? ` ${id}` : '';
  throw new Error(`备份数据无效：${table}${identity}.${field} ${reason}；未导入或替换任何数据，本机原数据已保留。请核对完整备份后重试。`);
}

function objectRow(value: unknown, table: string, index: number): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(table, index, 'row', '必须是对象');
  return value as Row;
}

function calendarDate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function timestamp(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!match || !calendarDate(match[1])) return false;
  if (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) return false;
  const zone = match[5];
  if (zone && zone !== 'Z') {
    const [hours, minutes] = zone.slice(1).split(':').map(Number);
    if (hours > 23 || minutes > 59) return false;
  }
  // Historical timezone-less timestamps are accepted without rewriting them.
  return Number.isFinite(Date.parse(value));
}

function validateRows(data: Row, table: TableName): void {
  const rows = data[table];
  if (rows === undefined) return;
  if (!Array.isArray(rows)) fail(table, '', 'collection', '必须是数组');
  rows.forEach((value, index) => {
    const row = objectRow(value, table, index);
    const key = table === 'settings' ? 'key' : 'id';
    const id = row[key];
    if (typeof id !== 'string' || id === '') fail(table, index, key, '必须是非空字符串');
    const str = (field: string, optional = false) => {
      if (optional && row[field] === undefined) return;
      if (typeof row[field] !== 'string') fail(table, id, field, '必须是字符串');
    };
    const bool = (field: string, optional = false) => {
      if (optional && row[field] === undefined) return;
      if (typeof row[field] !== 'boolean') fail(table, id, field, '必须是布尔值');
    };
    // Persisted fen, base-unit quantities and counters are signed safe integers.
    // Sign business rules are deliberately retained, except the established opening invariant.
    const ints = (fields: string[], optional: string[] = []) => {
      for (const field of fields) {
        if (optional.includes(field) && row[field] === undefined) continue;
        if (typeof row[field] !== 'number' || !Number.isSafeInteger(row[field])) {
          fail(table, id, field, '必须是有限安全整数');
        }
      }
    };
    const date = (field: string, optional = false, dateOnly = false) => {
      if (optional && row[field] === undefined) return;
      if (!(dateOnly ? calendarDate(row[field]) : timestamp(row[field]))) {
        fail(table, id, field, '不是有效日历日期/时间');
      }
    };
    switch (table) {
      case 'products':
        str('name'); str('category'); str('unitBase');
        ints(['boxQty', 'priceList']);
        if (typeof row.sortOrder !== 'number' || !Number.isFinite(row.sortOrder) || Math.abs(row.sortOrder) > Number.MAX_SAFE_INTEGER) {
          fail(table, id, 'sortOrder', '必须是有限且范围安全的数字');
        }
        bool('negotiable'); bool('archived'); bool('sample', true);
        date('createdAt'); date('updatedAt');
        break;
      case 'batches':
        str('productId'); str('deviceId'); str('origin', true);
        str('batchNo', true); str('supplier', true);
        ints(['qtyBase', 'unitCostFen']);
        date('receivedAt', false, true); date('createdAt'); date('updatedAt', true);
        date('produceDate', true, true); date('expiryDate', true, true);
        if (row.origin === 'opening') {
          if ((row.qtyBase as number) <= 0) fail(table, id, 'qtyBase', '结转数量必须为正安全整数');
          if (row.unitCostFen !== 0) fail(table, id, 'unitCostFen', '结转成本必须为零');
        }
        break;
      case 'orders':
        str('deviceId'); str('operator'); str('sessionId', true); str('note', true); str('payMethod'); str('submissionFingerprint', true);
        bool('voided', true); ints(['totalFen']);
        date('createdAt'); date('updatedAt', true);
        if (row.lineIds !== undefined && (!Array.isArray(row.lineIds) || row.lineIds.some((x) => typeof x !== 'string'))) {
          fail(table, id, 'lineIds', '必须是字符串数组');
        }
        break;
      case 'lines':
        str('orderId'); str('productId'); str('unit'); bool('gift', true);
        ints(['qtyBase', 'qty', 'listUnitPriceFen', 'unitPriceFen', 'amountFen', 'discountFen'], ['qty']);
        date('updatedAt', true);
        break;
      case 'adjustments':
        str('productId'); str('deviceId'); str('type'); str('reason', true);
        ints(['qtyBase']); date('createdAt'); date('updatedAt', true);
        break;
      case 'sessions':
        str('deviceId'); str('openedBy'); str('closedBy', true); str('note', true);
        ints(['patchedCount'], ['patchedCount']);
        date('startedAt'); date('updatedAt'); date('closedAt', true);
        if (row.status !== 'open' && row.status !== 'closed') fail(table, id, 'status', '必须是已知值 open 或 closed');
        if (row.status === 'closed' && !timestamp(row.closedAt)) fail(table, id, 'closedAt', 'closed 场次必须有有效关闭时间');
        if (row.summary !== undefined) {
          if (!row.summary || typeof row.summary !== 'object' || Array.isArray(row.summary)) {
            fail(table, id, 'summary', '必须是对象');
          }
          const summary = row.summary as Row;
          const required = ['orderCount', 'lineCount', 'revenueFen', 'cashFen', 'wechatFen', 'alipayFen',
            'costFen', 'grossFen', 'discountFen', 'giftCostFen', 'giftQty'];
          const optional = ['voidedCount', 'voidedFen', 'uncoveredQty'];
          for (const field of [...required, ...optional]) {
            if (optional.includes(field) && summary[field] === undefined) continue;
            if (typeof summary[field] !== 'number' || !Number.isSafeInteger(summary[field])) {
              fail(table, id, `summary.${field}`, '必须是有限安全整数');
            }
          }
        }
        break;
      case 'settings':
        str('value');
        break;
    }
  });
}

/** Row checks above establish the field types; this gate checks relationships without rewriting legacy rows. */
function validateOrderGroups(data: Row, requireManifest: boolean, requireKnownParents: boolean): void {
  const orders = data.orders as Row[];
  const lines = (data.lines ?? []) as Row[];
  // Old add-only import files can contain lines whose parents are already local.
  // A declared manifest or full replacement operation makes parent references checkable.
  const hasManifest = orders.some((order) => order.lineIds !== undefined);
  const checkParents = requireKnownParents || requireManifest || hasManifest;
  const byId = new Map<string, Row>();
  for (const order of orders) {
    const id = order.id as string;
    if (byId.has(id)) fail('orders', id, 'id', '包含重复订单');
    byId.set(id, order);
  }
  const lineIds = new Set<string>();
  const byOrder = new Map<string, Row[]>();
  for (const line of lines) {
    const id = line.id as string;
    if (lineIds.has(id)) fail('lines', id, 'id', '包含重复明细');
    lineIds.add(id);
    const parent = line.orderId as string;
    if (checkParents && !byId.has(parent)) fail('lines', id, 'orderId', '明细找不到父单订单');
    const group = byOrder.get(parent) ?? [];
    group.push(line);
    byOrder.set(parent, group);
  }
  for (const order of orders) {
    const manifest = order.lineIds as string[] | undefined;
    const id = order.id as string;
    const children = byOrder.get(id) ?? [];
    if ((order.totalFen as number) < 0) fail('orders', id, 'totalFen', '订单金额不能为负数');
    if (manifest === undefined) {
      if (!requireManifest) continue;
      // Old exports set the capability before every historical order had a manifest.
      // Reconcile the visible group by parent + total; identity completeness cannot be
      // proven for this legacy shape, but a missing nonempty group or mismatched total is rejected.
      if (children.length === 0) fail('orders', id, 'lineIds', '旧订单缺少可核对的明细');
      let legacyTotal = 0;
      for (const line of children) {
        const lineId = line.id as string;
        const displayQty = line.qty as number | undefined;
        if ((line.qtyBase as number) <= 0 || (displayQty !== undefined && displayQty <= 0)) {
          fail('lines', lineId, 'qtyBase/qty', '订单明细数量必须为正数');
        }
        if ((line.amountFen as number) < 0) fail('lines', lineId, 'amountFen', '订单明细金额不能为负数');
        legacyTotal += line.amountFen as number;
        if (!Number.isSafeInteger(legacyTotal)) fail('orders', id, 'totalFen', '订单的明细合计超出安全整数范围');
      }
      if (legacyTotal !== order.totalFen) fail('orders', id, 'totalFen', '旧订单的金额与现有明细合计不一致');
      continue;
    }
    if (!manifest || manifest.length === 0 || manifest.some((lineId) => !lineId) ||
      new Set(manifest).size !== manifest.length) {
      fail('orders', id, 'lineIds', '订单的完整明细清单不能为空或包含重复编号');
    }
    const expected = new Set(manifest);
    if (children.length !== expected.size || children.some((line) => !expected.has(line.id as string))) {
      fail('orders', id, 'lineIds', '订单的明细清单与备份明细不一致');
    }
    let total = 0;
    for (const line of children) {
      const lineId = line.id as string;
      const displayQty = line.qty as number | undefined;
      if ((line.qtyBase as number) <= 0 || (displayQty !== undefined && displayQty <= 0)) {
        fail('lines', lineId, 'qtyBase/qty', '订单明细数量必须为正数');
      }
      if ((line.amountFen as number) < 0) fail('lines', lineId, 'amountFen', '订单明细金额不能为负数');
      total += line.amountFen as number;
      if (!Number.isSafeInteger(total)) fail('orders', id, 'totalFen', '订单的明细合计超出安全整数范围');
    }
    if (total !== order.totalFen) fail('orders', id, 'totalFen', '订单的金额与明细合计不一致');
  }
}

/** Pure whole-file gate: validate every included collection, preserving the original rows and extra fields. */
export function validateBackup(input: unknown, requireKnownParents = false): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('backup', '', 'root', '必须是对象');
  const backup = input as Row;
  if (backup.app !== 'yanhuo-erp') fail('backup', '', 'app', '不受支持');
  const data = backup.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('backup', '', 'data', '必须是对象');
  if (!Array.isArray((data as Row).products) || !Array.isArray((data as Row).orders)) {
    fail('backup', '', 'products/orders', '备份文件结构不完整');
  }
  for (const table of TABLES) validateRows(data as Row, table);
  const capabilities = backup.capabilities;
  const requireManifest = !!capabilities && typeof capabilities === 'object' &&
    (capabilities as Row).completeOrderManifest === true;
  validateOrderGroups(data as Row, requireManifest, requireKnownParents);
}
