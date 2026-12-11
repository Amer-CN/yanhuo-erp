# iPhone 同步游标兼容修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 避免同步待决父单枚举触发 Safari unique key cursor 故障，并保留完整补查语义。

**Architecture:** 只替换 `lookupMissingParents` 的待决枚举，使用对象存储普通只读查询和已有 Set 去重。不更改接口、schema 或同步协议。

**Tech Stack:** TypeScript、Dexie 4、Vitest、fake-indexeddb。

**Spec:** [兼容修复设计](../specs/2026-12-11-ios-sync-cursor-design.md)

## Global Constraints

初始本地候选已经通过验证；用户于 2026-12-11 明确授权推送并部署本修复，可集成 main 并触发原 deploy.yml 门禁。不执行生产 SQL、不写真实账本。所有测试使用 fake HTTP，`yh-sync-disabled=1`。不清库、不吞存储异常。

## Review Focus

空待决表必须可同步；重复父单不能耗尽配额；旧水位之前的父单仍须补查；读取失败不能标记成功；实际 iPhone 验收仍未完成。

### Task 1: 待决父单枚举兼容

**Files:** 修改 `src/db/sync.ts`；在 `tests/sync-parent-pages.test.ts` 添加回归；在 `docs/08-运维手册.md` 添加同类报错的保数据处理。

**Interfaces:** 沿用私有 `lookupMissingParents(cfg: SyncConfig, rows: RemoteRow[], context: ParentLookupContext): Promise<RemoteRow[]>`；不新增接口。

- [x] 运行完整基线 `pnpm test`（45 files / 820 tests）。
- [x] 添加原生 IDBIndex unique cursor 故障注入，验证空待决、非空重复父单（父单在旧水位前）仍能完成同步。断言真实业务记录、待决清理、补查父单集合和同步完成状态。
- [x] 运行新增用例，确认因 `UnknownError: Unable to open cursor` 失败，再确认修复后通过。
- [x] 将待决读取改为 `toArray()`，逐行把 `orderId` 加入原有候选 Set；保留后续排序与配额。
- [x] 运行定向测试、完整 `pnpm test`（45 files / 822 tests）、`pnpm lint`（0 errors / 32 warnings）、`pnpm build`；审阅最终差异。
- [x] 独立代码审查：无 Critical / Important；两项测试覆盖边界记入 ledger。初次交付时为未发布本地候选。

### Task 2: 用户授权的前端发布（2026-12-11）

- [x] 发布前复验：45 files / 822 tests；lint 0 errors / 32 warnings；build 成功。
- [x] 重新 fetch 核对 origin/main 无新提交；Git TLS 初次失败后，仅该命令禁用代理成功获取，未更改全局配置。
- [ ] 提交本修复并安全集成 main，推送后跟踪 deploy.yml 的 E2E、build、deploy。
- [ ] 核对部署 SHA 与公开静态资源，提供目标手机保数据更新步骤；目标 iPhone 故障是否消失仍由真机确认。
