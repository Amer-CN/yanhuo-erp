## Task 2: 本地业务账本与 FIFO 模型

**Files:**
- Create: `formal/tla/InventoryFifo.tla` + configs
- Test: `tests/repo.test.ts`, `tests/calc.test.ts`, `tests/session.test.ts`, `tests/merge.test.ts`
- Modify: 经确认后对应 `src/db/repo.ts`, `src/db/calc.ts`, `src/db/sessionLogic.ts`, `src/db/merge.ts`

**Interfaces:**
- Consumes: Task 1 runner。有限常量：2 devices、≤2 sessions、≤2 products、≤2 batches、≤2 orders、qty ∈ `0..2`；分别配置 UTC 同时刻/先后次序与 opening/purchase origin。
- Produces: FIFO 的 `remainingByBatch`, `costByOrder`, `uncoveredByOrder` 抽象状态；操作 `AddOpening`, `AddPurchase`, `Sell`, `Void`, `DeleteBatch`, `Close`, `Reopen`, `Patch`, `UndoPatch`。

- [ ] **Step 1: 以清单中的真实守卫写最小业务模型**

  FIFO 每条线按 order instant 排序；opening 只在 `orderInstant > createdInstant` 可见；批次 key 保持 `receivedAt → normalized createdAt → id`；调整只影响 inventoryMap 不影响 FIFO。

- [ ] **Step 2: 检查 opening/FIFO/库存不变量和边界配置**

  Invariants：`0 ≤ remaining ≤ qty`；删除条件必须等价于剩余全量；voided 不消耗 FIFO；opening 不能改变生效前/equal sales cost；opening 后优先于后续采购；总库存派生式与 signed adjustment 一致。
  Config 包括正/负 timezone offset 的等时、早于、晚于；配置实际让 FIFO 对至少一个订单和批次执行分配。

- [ ] **Step 3: 对清单候选 G8/G17 等写真实代码复现测试**

  按 `.superpowers/formal/state-machines-repo.md` 的 G1–G24 清单逐项登记 `confirmed / artifact / accepted / unverified / open`，先对高影响候选写实际 repository/sync/UI 回归：`patchedCount` reopen/undo、并发 ensure-open、close/save guard、summary freshness、undoPatched identity、adjustment finite/sign、limbo session、batch-delete race。由 merge 测试核查 summary consistency 与 incoming void 状态；UI 子项目核查 cross-device reopen scope、new-draft target identity 和 double submit。另测 opening 的严格 UTC instant 与 remote origin transition。仅确认可达且违反已批准性质者登记为 Confirmed bug；TLC 模型 artifact 不改产品代码。

- [ ] **Step 4: 逐个修复确认的 business defects 并回归**

  每一个 bug 独立 RED/GREEN；修复需保证业务记录 + outbox 原子，outbox 入队失败时业务事务回滚。调整符号与 type 允许域须按 UI/remote schema 现状精确确认，不能从模型推断新增业务规则。

- [ ] **Step 5: 运行 business focused tests + InventoryFifo 所有 TLC configs，提交**

  Run: `pnpm exec vitest run tests/repo.test.ts tests/calc.test.ts tests/session.test.ts` + TLC runner；Expected 全部 PASS（buggy configs 仍报告归档的预期反例，fixed configs 全绿且覆盖非空）。

