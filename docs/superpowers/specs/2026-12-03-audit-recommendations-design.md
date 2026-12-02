# 历史审计建议实施设计（2026-12-03）

## 意图与成功标准

把审计中用户明确要求执行的建议落成一个本地分支：修复 IndexedDB/Dexie 版本号混比导致的迁移前快照漏保；删除有静态引用证据、且已在隔离副本试删通过的历史死代码；更新三处已核实的使用/发布说明。

成功标准：真实 Dexie v5 库升级到 v8 前有包含原单据的快照；迁移标记不会遮蔽仍待迁移的订单；现有业务/同步/恢复合同保持不变；删去的死代码不影响测试、类型检查、构建和运行产物；文档区分 Pages 发布、生产数据库状态与真机状态。

## 方案与取舍

1. **采用：修复快照前置判定，再做窄范围清理。** 裸 IndexedDB 版本与 Dexie 逻辑版本统一为同一口径；迁移标记只用于已迁移的快路径，不作为没有待迁移订单的证明。已证明无消费者的模块/包装层和精确重复源码副本在独立分支删除。优点是保留启动快路径与数据保护，只退役解决已不存在流程的代码。
2. **每次启动都全表快照和全表扫描。** 容易绕开口径问题，但会撤销 11-18 已测量的启动快路径，增加每次启动 I/O；不采用。
3. **删迁移快照或只保留原始版本比较。** 既不满足迁移前可恢复要求，也无法通过真实 Dexie v5→v8 情形；排除。

## 范围

- 快照：用 Dexie v5/v8 真实 native IDB 版本与带迁移标记的无场次订单写回归；固定 `snapshotBeforeOpen()` 必须先于 `db.open()`/`migrateSessions()` 保存原单据。
- 死代码：删除 `src/ui/sellSession.ts`、未引用的 `src/types/glasskit-droplet.d.ts`、`src/db/sync.ts` 中未调用的 `afterMerge`/`markAllDirty`/`localSummary`、`src/db/repo.ts:getLastSession`，以及两份与 Git 旧版本完全重复的 `scripts/dock-belt-20261112/backup/{AppShell.tsx,styles.css}`。保留 `enqueueAllLocal` 及其测试、现役 `saveRecord`/`checkout-dock`、`recordDraft`、GlassKit 与协议兼容路径。
- 文档：使用说明改为现行一键更新说明；README 和云同步文档只把已查证的 GitHub Pages 发布写作已发布，不推断 Supabase 生产迁移/真实账本/目标手机已经验收；云端写入描述与 local-first/outbox 一致。

## 非目标与约束

- 不升级依赖、不改业务记账模型、不删除 Dexie 版本链/旧备份/缺列或旧协议兼容。
- 不清理 `artFamily` 等真实用户/旧备份数据，不重写历史 ADR、异味基线或 11-15 的当日记录。
- 不碰原 `main` 工作树和其预存未跟踪资料；不 push、deploy、执行生产 SQL、访问/写入/清空真实账本或操作目标手机。
- 没有直接消费者证据的 CSS、截图器、探针和设计令牌不随第一批死代码一起删除。
