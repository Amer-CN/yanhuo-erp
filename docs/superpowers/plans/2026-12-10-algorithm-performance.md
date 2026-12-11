# 业务算法性能 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在明确标记的常规/压力生成负载上先测后改，交付无缓存的算法优化及可复跑对照证据。

**Architecture:** 冻结7bc3961当前FIFO与仓储快照消费者作为测试参考。固定负载调用真实接口，交替对照FIFO和业务保存/刷新；用事件扫描与FIFO最小堆/精确累计消除重复扫描，用现有批量报告消除仓储逐场扫描。数据不跨调用复用。

**Tech Stack:** TypeScript、Dexie、Vitest、fake-indexeddb、Node24（现有依赖，不加包）。

**Spec:** [已批准设计](../specs/2026-12-10-algorithm-performance-design.md)

## Global Constraints

- 无机器扩容、无结果缓存、不写真实账本、不push/deploy。
- 数据来源synthetic；常规/压力、FIFO/保存/刷新收益分开，不外推实账/手机。
- 不改FIFO排序、opening严格生效、BigInt均价、五类输出、Map顺序、输入不可变与仓储事务/fence/outbox语义。
- 历史异常输入走旧兼容路径；不重复重构已消除/关闭事项。

## Review Focus

- 多个opening穿插普通批次，销售在相等/之前/之后；不能让未来零成本影响旧单。
- 缺货/赠品/voided、同时间多行按line.id稳定；Map插入顺序与总量一致。
- 加权和溢出但单值安全，精确BigInt half-up不得用浮点替代。
- 非有限/小数/负数/坏时间及重复键保持旧行为，不被新快路径改变。
- 仓储并发reopen与代际变化、summary无变化不写outbox，按完整账本重算。

## Task 1: 固定负载与原版基线

Files: tests/perf/algorithm-reference.ts（由git HEAD冻结当前calc）、tests/perf/workloads.ts、tests/perf/algorithm.perf.ts、tests/perf-workloads.test.ts。
Interfaces: `makeWorkload(kind)`返回AppData/source/seed；冻结参考导出`fifoAllocate`保持calc签名；基准保存全部原始样本和输入hash。
- [x] 写确定性、引用完整性与场景特征断言；RED因缺少workload generator，再实现后GREEN。
- [x] 实现常规、分散缺货、future-opening和集中单商品缺货边界；输入固定seed/hash。
- [x] 未动生产前冻结7bc3961完整calc/repo并采样真实API数据层路径；识别FIFO为压力成本热点。

## Task 2: FIFO事件扫描

Files: src/db/calc.ts（保留旧路径）、src/db/fifoSweep.ts、tests/fifo-performance.test.ts。
Interface: `fifoSweep`供calc使用；仅合格输入进入，旧异常沿原路径。排序源batchOrderKey/销售sort保持不变。
- [x] 写多opening/缺货/相等时点/大数差分与输入不可变测试；为旧入口加入单价字段访问计数，原实现在固定缺货压力下读取约1920万次，守卫必须变红。
- [x] 最小堆按原FIFO序号取batch；按时间推进opening激活和原始数量/成本BigInt累计，需均价时做精确整除。不按订单缓存均价。
- [x] 跑冻结参考逐值差分、现有独立unit-token oracle、calc与1000个固定种子混合账本；订单/批次不规范数据走旧路径。
- [x] FIFO单项初测：stockout 20.46x，future-opening 25.18x；同场保存2.15–2.90x、refresh4.13–5.03x；normal约1x，旧人造基线与重跑漂移明显，最终报告用隔离复测。

## Task 3: 仓储消费者算法

Files: src/db/repo.ts、tests/repo-performance.test.ts、性能基准。
- [x] 写repo测试并观测RED：父订单按商品重复bulkGet，open-only仍loadAll；快照[outbox]冻结参考等价。
- [x] 事务内先筛closed；非空才loadLedger；一次sessionReports。实测anyOf因fake-indexeddb慢被撤回，改成productId index parallel equals +去重父单bulkGet；不读无用批次，不按日期裁剪。
- [x] repo事务/并发/数值/快照回归通过。交替同输入measure保存/刷新，拒绝anyOf退化版本并记录至报告。

## Task 4: 集成验收与报告

- [x] 全套Vitest 45 files/820 cases、算法20项、FIFO53项、build和定向lint；日志列于算法报告。
- [x] 独立全枝审查：无Critical/Important，只有Minor跟踪文档，已按意见修复历史/当前报告标记、plan勾选和final build日志引用。
- [x] 重导完整候选补丁/manifest，记录SHA，并在原始基线执行git apply --check。

用户已批准“直接做完”，root inline执行，独立审查收尾，不再逐项询问，不commit/push/deploy。
