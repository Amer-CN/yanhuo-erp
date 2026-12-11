# 真实账本性能测量 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 准备离线真实输入的可复跑测量入口，取得真实输入后才决定和验证业务算法优化。

**Architecture:** 独立 Vitest 配置显式读取备份，先用现役解析与父单校验，再只在 Node/fake-indexeddb 内恢复和运行数据层。每个写样本重置输入，报告输入指纹和原始样本；不改业务代码。

**Tech Stack:** TypeScript、Vitest 3.2.7、Dexie 4.4.7、fake-indexeddb 6.2.7、Node 24。

**Spec:** [测量设计](../specs/2026-12-10-ledger-performance-design.md)

## Global Constraints

- 禁加机器、禁加缓存；不写真实账本、不 push、不部署。
- 未取得真实输入前不实施业务算法优化、不声称达到 100 倍。
- fake-indexeddb 不作为原生存储或手机物理下限证据。
- 真实输入、输出记录内容和凭证不入库，日志仅含必要规模和指纹。

## Review Focus

- 缺失来源声明或文件不能退回合成数据；专用命令必须非零退出。
- 损坏 JSON、孤儿旧明细和不完整新订单必须在重放前拒绝，错误不能泄露内容。
- 每个写样本恢复相同输入；保存/编辑探针条件显式报告。
- 报告保留原始精度、原始样本与输入哈希；旧报告不得被覆盖。
- 不在正常测试/原合成基准中意外触发离线输入任务。

---

### Task 1: 离线输入工具与测量入口

**Files:**
- Create: [输入工具](../../../tests/perf/input.ts)、[工具测试](../../../tests/perf-input.test.ts)
- Create: [离线测量](../../../tests/perf/input.bench.ts)、[独立配置](../../../vitest.perf.input.config.ts)
- Create: [启动器](../../../scripts/perf-input.mjs)、[预加载快照](../../../scripts/perf-input-manifest.mjs)、[快照测试](../../../scripts/perf-input-launcher.test.mjs)、[快照类型](../../../scripts/perf-input-manifest.d.mts)、[Node工具类型](../../../tests/perf-node.d.ts)
- Modify: [命令配置](../../../package.json)

**Interfaces:**
- `prepareInputBytes(bytes: Uint8Array, kind: string | undefined)` 对原始字节哈希并严格解码；返回已校验的数据、指纹/规模元数据以及确定性可重放写探针。`prepareInput(text, kind)` 仅作字符串单测入口。
- `withSourceSnapshot(root, runChild)` 在加载 Vitest 前建立快照，以 `{ path, sha256, snapshot, runId, reportToken }` 传入子进程；子进程只能写暂存结果，父进程复核源码且 child exit0 后才原子发布最终报告。
- `createProbeIdGenerator(input)` 返回 `reset(): void` / `next(): string`，每样本同一输入 ID 序列相同且避开所有原始表键。
- `verifySourceUnchanged(readSource, expectedSha256)` 隐藏末次读取异常并拒绝文件变更。
- `listMeasurementSourcePaths(paths)` 过滤完整执行源码/配置清单；`hashMeasurementSources(paths, readSource)` 返回单文件散列和工作树内容散列。
- `sampleStats(samples: number[])` 保留原样本并输出 nearest-rank p50/p95/min/max。
- `measure(n, operation, reset?)` 在样本计时前恢复状态，预热一次；恢复耗时不计入 operation。计时包含异步隐私错误包装开销，短纯函数数值需据此解释。

- [x] 写输入来源、隐私拒绝、父单完整性与统计的行为测试，运行并观察失败。
- [x] 实现输入工具、独立配置、每样本恢复和测量入口；业务模块保持原样。
- [x] 用 validation 小样本验证：命令通过、保留原始样本、输入不变、重复标签拒绝覆盖；不提供输入必须失败。
- [x] 测量审查：写 TDD 用例证明重复重放使用确定性且不冲突的探针订单/明细 ID；真实 `saveRecord` 连跑并重置后 ID/FIFO 派生值一致。
- [x] 测量审查：写 TDD 用例证明末次输入复读时文件系统异常不会带出原始路径，且检测字节变化仍拒绝成功报告。
- [x] 测量审查：写 TDD 用例证明源码清单覆盖 parser/validator、db 运行链、工具配置、package/lock/setup 和未提交/新文件，工作树源码变动改变指纹。
- [x] 实现上述三项，业务算法保持不变；计时器保护包装开销列为已知限制，不在本轮改计时方式。
- [x] 复审修复 I1：只在数据库整体恢复时复位 ID，保存→编辑使用不相交明细 ID，测试断言旧行删除与新行 upsert 各两条，重复样本输出一致。
- [x] 复审修复 I2：按原始字节哈希/计长度并严格 UTF-8 解码，非法 0x80/0x81 同解码碰撞输入拒绝，字节变化拒绝。
- [x] 复审修复 I3/I4：预加载 Node 快照纳入可执行扩展/配置 helper；测试确认快照在子进程配置加载前存在，以及子进程变更/新增源码会拒绝；命令必须经启动器。
- [x] 修复父核验晚于JSON发布：TDD覆盖parent verification失败、child nonzero、duplicate label 时无最终报告/不覆盖旧文件；公共launcher模拟Vitest验证只暂存、父通过才发布。
- [x] 跑更新后的启动器测试9项、42文件/800用例、构建、定向 lint；运行公共launcher生成样本，确认最终 JSON 父核验后发布、一次性票据匹配、staging 清理、旧文件不覆盖。
- [x] 更新本地补丁及SHA，并在原始 `7bc3961` 上再次执行 `git apply --check`。
- [x] 记录本地候选、两轮生成样本基线、已验证范围与真实输入缺口，不提交或发布。

**执行方式：** 用户明确要求在本会话继续，按本计划由 root inline 执行；整枝后交一名全新只读审查者。

### Task 2: 真实输入后的算法处置（待真实业务数据产生）

用户最终确认目前尚无真实业务账本。已授权的浏览器只读目录/标签检查未找到正式站点数据；没有读取数据库内容。到此冻结测量工具范围，真实输入实测、算法优化和100倍验收保持未完成；不要继续扩大搜索、追加框架或以生成夹具代替实账。

- [ ] 取得用户指定的离线备份或指定只读本地来源；核实是真实业务分布。
- [ ] 保留输入哈希，测量完整业务链及分段，按贡献确定唯一首要热点。
- [ ] 为实测热点写语义/复杂度护栏，再实施最小数据结构或算法替换。
- [ ] 同机同输入、交替对照、无缓存复测；审查全部 FIFO/汇总字段及事务边界。
- [ ] 原生浏览器/手机验证另列；若未达100倍，用实测剩余耗时说明瓶颈，不能把有限收益称物理下限。
