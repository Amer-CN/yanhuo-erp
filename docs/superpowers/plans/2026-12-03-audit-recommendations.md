# 审计建议实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to execute this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复迁移前快照漏保并退役已验证无消费者的历史实现，不改变生产账本/云端/真机状态。

**Architecture:** 让 `snapshotBeforeOpen()` 用 Dexie native IDB 版本单位判定 schema 是否陈旧，并以实际无 `sessionId` 订单作为迁移判据；保留索引计数快路径。随后移除已被 `RecordDraft`、增量 outbox 和安全清空/恢复流程替代的旧入口，并对齐 README/使用说明/云同步状态措辞。

**Tech Stack:** React 18, TypeScript, Dexie 4, Vitest/fake-indexeddb, Vite, Python unittest.

**Spec:** `docs/superpowers/specs/2026-12-03-audit-recommendations-design.md`

## Global Constraints

- 不改原 `main` 工作树；所有代码仅在 `fix-migration-snapshot-cleanup` worktree。
- 不 push/deploy、不执行 Supabase SQL、不连接或修改真实账本、不操作目标手机。
- `pnpm install --frozen-lockfile` 仅本地离线依赖就绪时运行；不得升级/改锁文件。
- 迁移前快照须在 Dexie 首次打开升级主库前落入独立备份库；快照失败不得阻断开单启动。
- 旧的 v1/v2 备份、旧远端 schema/capability 与迁移兼容不得扩大删除范围。
- 不删 `enqueueAllLocal` 与其 outbox 测试；不删 `checkout-dock`/现役草稿；不删 README/ADR 历史证据。
- 测试环境不得写内置账本；脚本默认禁用同步。

## Review Focus

- Dexie v5 的原生 IDB 版本 50 不得被误判为已达逻辑 schema v8；用真实 Dexie fixture 断言 50→80 升级前保留订单快照。
- `sessionsMigrated='1'` 不能遮蔽后来出现的无 `sessionId` 订单；快照必须包含迁移前的空字段及金额。
- 当前 schema v8 且标记已写、订单均已分场时不得每次启动重复保存快照。
- 删除同步包装层不得移除实际写入、增量 outbox、RPC 清空或测试中的全库重入队能力。
- 发布文案只断言有证据的 Pages deployment；不能从静态站部署推断 Supabase 生产状态或真机验收。

---

### Task 1: 修复迁移前快照判定

**Files:**
- Modify: `tests/backup.test.ts`
- Modify: `src/db/backup.ts`

**Interfaces:**
- Dexie vN 的原生 IndexedDB `idb.version` 使用 `Math.round(N * 10)`；当前 `SCHEMA_VERSION=8` 对应 native version 80。
- `needsSessionMigration(data)` 必须按当前 repo 迁移行为检查是否存在无 `sessionId` 的订单；迁移标记不能覆盖实际待迁移数据。

- [x] **Step 1: 写真实 Dexie v5 与迁移标记回归**
  在 `backup.test.ts` 用 `new Dexie(...).version(5).stores(...)` 创建当前 v5 schema，写 `sessionsMigrated='1'`、一个已有 session 的订单，断言 native version 为 50；关闭旧连接后调用 `snapshotBeforeOpen()`，断言生成的快照保留订单，随后 `db.open()` 升级为 Dexie v8/native 80 且原金额不变。
- [x] **Step 2: 写标记过期订单与快路径对照**
  给当前 v8 DB 设置迁移标记后新增一笔无 `sessionId` 订单；断开连接、调用快照函数，断言快照保留未迁移原单；再打开 DB、运行 `migrateSessions()`，断言原单成功分场。另断言当前 v8、标记存在、所有订单已有场次时不生成重复快照。
- [x] **Step 3: 跑 targeted RED**
  Run: `pnpm exec vitest run tests/backup.test.ts --maxWorkers=1`
  Expected: 新的 Dexie v5 升级快照和已标记旧单快照两例失败；已有 v2 fixture 及已分场快路径对照通过。
- [x] **Step 4: 做最小修复**
  在 `backup.ts` 使用 `Math.round(SCHEMA_VERSION * 10)` 与 `idb.version` 比较；把 `needsSessionMigration()` 改为直接检测缺 `sessionId` 的订单，不因 marker 返回 false；保留 `hasSessionMigrationMark()` + 索引 `count()` 快路径。
- [x] **Step 5: 验证 targeted GREEN 与任务测试**
  Run: `pnpm exec vitest run tests/backup.test.ts tests/session-migrate.test.ts --maxWorkers=1`
  Expected: 全部通过，快照在 Dexie `open()`/订单迁移之前保存。
- [x] **Step 6: 独立提交任务**
  Commit: `fix(backup): compare native Dexie version before migration snapshot`

### Task 2: 清理审计已验证的死代码

**Files:**
- Modify: `src/db/sync.ts`
- Modify: `src/db/repo.ts`
- Delete: `src/ui/sellSession.ts`
- Delete: `src/types/glasskit-droplet.d.ts`
- Delete: `scripts/dock-belt-20261112/backup/AppShell.tsx`
- Delete: `scripts/dock-belt-20261112/backup/styles.css`

**Interfaces:**
- `syncPending()`、`getSession()`、`enqueueAllLocal()` 保持现状。
- 删除只限无现役消费者的 `markAllDirty`、`afterMerge`、`localSummary`、`getLastSession` 和上述历史文件。

- [x] **Step 1: 核对活跃消费者与副本边界**
  Run: `git grep -nE 'afterMerge|markAllDirty|localSummary|getLastSession|loadSell|saveSell|attachDroplets' -- src tests scripts .github`。
  Expected: 除定义/历史注释/设计报告外无应用调用；确认 `enqueueAllLocal` 的专测仍保留；确认两个历史源码副本分别与 `e7e0cc7` 对应源码 blob 相同。
- [x] **Step 2: 删除包装层与旧副本**
  删除旧导出/`loadAll` 无用 import/孤立函数；同步删除 `sync.ts` 中关于 `getLastSession` 的旧解释注释；删明确范围内四个文件，不碰 `record.css` 备份、CSS 支付选择器或旧 Supabase 探针。
- [x] **Step 3: 做静态与 targeted 验证**
  Run: `pnpm exec tsc --noEmit && pnpm exec vitest run tests/outbox.test.ts tests/repo.test.ts tests/data-recovery.test.ts --maxWorkers=2`
  Expected: 无未使用符号或消费者缺失；整库重入队的既有测试仍通过。
- [x] **Step 4: 运行本任务全量测试并提交**
  Run: `pnpm test:cov --maxWorkers=2`
  Expected: 全部原测试通过，不新增 skip。
  Commit: `chore: remove retired cashier and sync wrappers`

### Task 3: 更新现行使用与发布说明

**Files:**
- Modify: `README.md`
- Modify: `docs/02-使用说明.md`
- Modify: `docs/03-云同步设置.md`
- 关联入口：`AGENTS.md`、`docs/08-运维手册.md` 只引用 README 的已发布构建，不改历史验收记录或生产操作权限。

- [x] **Step 1: 更新一键 PWA 更新说明**
  在 FAQ 描述“点过稍后”时从设置进入应用更新，按一次“检查并更新”；有新版本会安装并自动重开，没有新版本显示最新；不再指导两次点击。
- [x] **Step 2: 区分 Pages 与生产同步状态**
  README 与云同步文档使用绝对核验日期，记录当前 GitHub main/Pages 成功运行（2026-11-27 `eac272f`），并明确该证据不证明生产 Supabase prepare/finalize、真实账本或目标设备验收。将“云端主账”改成 local-first/outbox 的云端副本与协议协调措辞；不回写历史 ADR/当日记录。
- [x] **Step 3: 运行文档/质量检查并提交**
  Run: `git diff --check && pnpm lint`
  Expected: diff 无空白错误，lint 无 error、无新增 warning。
  Commit: `docs: distinguish the published frontend from production ledger acceptance`

### Task 4: 整体验证与独立审查

审查补充：冷启动的迁移快照按一个跨表只读事务取数；时钟回拨不影响保护点的保留。迁移错误横幅仅在取得本次快照编号时提供导出；未保存则直接说明，不能下载以前的备份。其他快照仍可在设置中核对后主动导出。回归覆盖并发写入、按本次编号下载，以及快照和迁移同时失败但旧手动备份仍在的情况。

- [x] Run full: `pnpm test:cov --maxWorkers=2`, `python -B -m unittest discover -s tests -p 'test*.py'`, `pnpm exec tsc --noEmit`, `pnpm lint`, `pnpm build`, `git diff --check`。
- [x] 核对构建/门禁输出、工作树差异及无外部/生产操作。
- [x] 对整个 worktree diff 做一轮只读独立代码审查；两项重要发现均已补能失败的回归并修复；不做计划外的 B 类清理。
- [x] 不 push、不部署、不合并；提交仅保留在本地分支。
