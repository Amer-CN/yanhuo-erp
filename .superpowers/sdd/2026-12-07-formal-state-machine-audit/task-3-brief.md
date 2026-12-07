## Task 3: Outbox 推送确认与增量 pull/replay 模型

**Files:**
- Create: `formal/tla/OutboxPushAck.tla` + configs
- Create: `formal/tla/PullReplay.tla` + configs
- Test: `tests/outbox.test.ts`, `tests/sync-ack.test.ts`, `tests/sync-cursor.test.ts`, `tests/sync-inbound.test.ts`, `tests/mock-supabase.test.ts`, `tests/mock-rpc.test.ts`
- Modify: 经确认后 `src/db/outbox.ts`, `src/db/sync.ts`

**Interfaces:**
- Consumes: Task 1 runner；有限 outbox record IDs `{a,b}`、revision `{r0,r1}`，远端时间 `(ts,id)` 小域，page size 抽象为 1/2。
- Produces: 动作 `Enqueue`, `PushSnapshot`, `PostSuccess`, `LocalRewrite`, `Ack`, `PullPage`, `Apply`, `AdvanceCursor`, `ReplayStart`, `ReplayResume`。

- [ ] **Step 1: 建模 push 网络往返中的新 revision 更新**

  保留队列快照、server ack 结果与当前 outbox revision 三个分离变量；性质：`Ack(sentRevision)` 不能删除不同的 current revision；业务值写入和新 outbox revision 同一原子 action。

- [ ] **Step 2: 建模 cursor / applied / pending / invalid / replay 的页边界**

  模型显式区分远端 page 行、已 applied、被 pending/invalid 跳过、cursor、重叠窗口和 capped replay cursor。检查“cursor 不越过无重试路径的 unapplied row”或把明确 retry/replay obligation 编码为 temporal property。

- [ ] **Step 3: 运行 buggy/fixed configs，并将 G-1、G-4、G-5、G-10、G-11、G-12、G-23 等假设逐条分类**

  每个 gap 对应模型不变量/trace；TLC 反例需用 `tests/mock-supabase.test.ts` 或现有 sync harness 复现。不得仅因文档列为 gap 即视为已确认。

- [ ] **Step 4: TDD 修复确认的 outbox/cursor bug**

  只改同步语义和对应回归；保留 local-first、legacy payload fallback、clearEpoch 和现有 pending/unknown kind 协议。

- [ ] **Step 5: 运行相关 sync focused tests + TLC 全配置，提交模型/修复**

  Run: `pnpm exec vitest run tests/outbox.test.ts tests/sync-ack.test.ts tests/sync-cursor.test.ts tests/sync-inbound.test.ts tests/sync-parent-pages.test.ts`。
  Expected：所有实际用例通过；buggy模型反例已归档；fixed模型完成指定 action coverage。

