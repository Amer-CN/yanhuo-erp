## Task 1: TLC runner 与非空模型门禁

**Files:**
- Create: `formal/tla/README.md`
- Create: `formal/tla/run.ps1`
- Create: `formal/tla/tests/test-runner.ps1` 及最小 TLC 正/负 fixture；验证 verifier 不吞解析失败、错误 invariant、缺失 action coverage。
- Create/replace: `formal/tla/SessionClose.tla`, `SessionClose_buggy.cfg`, `SessionClose_fixed.cfg`
- Create/replace: `formal/tla/BatchDelete.tla`, `BatchDelete_buggy.cfg`, `BatchDelete_fixed.cfg`
- Optionally create: `formal/tla/SessionCreate.tla` + configs if Task 2 confirms the existing ensure-open-session race has a user-visible reachable trace.

**Interfaces:**
- Consumes: Java 21 executable path, `tla2tools.jar` path, one model/config pair.
- Produces: runner parameters `-Model`, `-Config`, `-Java`, `-TlaJar`, `-OutDir`, optional `-ExpectViolation <invariantName>`; unexpected TLC invariant failure, wrong/missing expected violation, parser/config/runtime error each exit nonzero; only the explicitly named expected invariant violation returns the configured expected-counterexample status; logs include tool version, raw TLC exit code and state counts.

- [ ] **Step 1: 修正结账模型并让 buggy 配置真实可达结账读阶段**

  模型需记录 `phase ∈ {idle, closing, patching}` 和 `snapshot`。`Atomic=FALSE` 时 `CloseRead` 必须可达；`AddOrder` 可在 `phase=closing` 发生；`CloseCommit` 写读阶段的 `snapshot`。`Atomic=TRUE` 时以原子 `CloseAtomic` 代替两个阶段动作（不是禁用 CloseRead 后仍沿用原 Spec）。`Next` 必须明确包含对应配置选用的动作，且 fixed config 中以可达的 `PatchAtomic` 替换 `PatchRead/PatchCommit`，不得只禁用 `PatchRead` 而令 patch action 全部不可达。Buggy 与 fixed config 都须证明订单增加路径、结账路径、补记路径至少各有一个成功状态，而不是靠禁用整类业务转移过 invariant。使用有限订单/补记 ID 或 `MaxPatches` 常量限制计数；不能保留无界补记循环。buggy 检查提前遇到反例时，可另设仅移除预期失败 invariant 的 coverage-only 配置跑完成功路径，不把该覆盖运行称为不变量证明。fixed 模型此时仅是待 Task 2 实现的候选原子设计，不能宣称现有产品已被修复。

- [ ] **Step 2: 增加模型门禁，证明 buggy 有反例、fixed 核心路径可达**

  Run: `formal/tla/run.ps1 -Model SessionClose -Config SessionClose_buggy.cfg ...`
  Expected: 返回 invariant violation，轨迹为 `CloseRead → AddOrder(o1) → CloseCommit`。

  Run fixed config；要求 `InvSummaryCoversOrders` 通过，TLC `-coverage 1` 输出对 `CloseAtomic`、`PatchAtomic`、`AddOrder` 各至少 1 次转移覆盖，且状态数 > 初态、`summaryOrders` 至少有一条非空可达状态。不能只用固定 seed 或关闭 deadlock/错误处理来制造绿灯。

- [ ] **Step 3: 修正批次删除模型并验证检查/删除竞态**

  buggy config 保留 `DeleteCheck` 与 `DeleteCommit` 中间可 `Sell`，TLC 反例为先检查满量、再卖出、再删除。
  fixed config 将校验与删除表示为一个原子 `DeleteAtomic`；`InvDeletedNeverSold` 通过并且 TLC 证明 `DeleteAtomic` 与 `Sell` 成功路径均实际可达。固定配置需包含 non-deleted/consumed 与 delete-success 的覆盖，以证明 guard 两侧都进入过，而不是仅从初态一直停留。

- [ ] **Step 4: 编写通用 runner 并自测故意失败配置**

  Runner 每次写到独立输出目录；传入错误路径/缺文件时清楚失败；buggy 配置预期 TLC violation 应能由 `-ExpectViolation` 显式标成“预期反例”，但不能掩盖 parse/runtime error。输出保存 TLC 版本、cfg 名、原始日志、exit code 与状态计数。

- [ ] **Step 5: 运行 A 子项目所有 configs，记录状态数并提交模型框架**

  Run: `formal/tla/run.ps1 -Model SessionClose -Config ...` 与 `BatchDelete` 所有 configs。
  Expected: buggy configs 各有预定反例；fixed configs 无 violation 且 coverage 非空。形成 `formal/tla/results/` 初始 machine-readable 摘要。

