# 烟花进销存（F:\AIXM\烟花爆竹）

自用烟花摊进销存 PWA：两个人、两台手机，摊位断网也能开单，联网自动同步。

## 线上

- 应用：<https://amer-cn.github.io/yanhuo-erp/>
- 仓库：<https://github.com/Amer-CN/yanhuo-erp>（push 到 main 自动测试 + 部署）
- 云同步：Supabase（publishable key + 内置同步码，默认开启，见[云同步设置](docs/03-云同步设置.md)）；恢复后暂停，重连需预览确认。
- 本轮稳定性修复只交付本地候选；未经另行授权不 push、不 deploy、不执行生产 SQL、不写真实账本。

## 命令

```bash
pnpm install
pnpm dev      # http://localhost:5173
pnpm build    # tsc --noEmit && vite build
pnpm test     # 最终用例数与覆盖率见稳定性修复总方案的最终验收记录
```

端到端需要 Playwright + Chromium；[README](README.md#开发)列出 Bash 命令，[运维手册](docs/08-运维手册.md#12-本轮候选的本地门禁与交付边界)列出 PowerShell、端口与独立 SQL/HTTP 验证前置条件。共用 [E2E action](.github/actions/e2e/action.yml)保留 dev 5173 / preview 4173、原有回归和 a11y 观察期，新增八项稳定性回归为阻塞步骤。缺少独立数据库/HTTP 环境时应记“未验证”，不能把环境缺失记成产品失败、通过或 skip。

## 技术栈

React 18 + TypeScript + Vite；Dexie（IndexedDB）；GlassKit 1.40 + lucide-react；vite-plugin-pwa；Supabase（PostgREST + RLS）。

## 目录

- `src/db/`：types / db / repo / calc / merge / outbox / sync / syncDefaults
- `src/ui/pages/`：7 个页面；`src/ui/kit.tsx` 组件；`src/ui/useRecordDraft.ts` 开单草稿 hook；`src/tokens.css` 设计令牌；`src/styles.css` 应用层样式
- `supabase/schema.sql`：云端建表；`docs/`：需求、使用说明、云同步、设计系统
- `scripts/`：E2E 与诊断脚本
- **`docs/代码异味基线-20261110.md`：重构基线（36 条 → 遗留 5 条，均 Minor）。动结构前先读**；文中 M1–M6 是重构批次编号，与下文产品里程碑 M6（真机试用）无关

## 约定 / 红线

1. 本地优先：写入先落 IndexedDB + outbox，联网再同步；断网不得阻断开单。
2. 不复制金蝶反编译代码 / DLL（只借字段语义）。
3. 不在 `E:\测试` 干活；不删 `E:\测试\.work\rea-full` 的 `reports/`、`*.jsonl`、`tools/`。
4. 跨盘引用写绝对路径。
5. 测试脚本默认 `localStorage['yh-sync-disabled']='1'`，别让测试数据写真实账本。
6. 重构/改结构前先读[异味基线](docs/代码异味基线-20261110.md)的「已消除」「已关闭」两节——**不得重复报告或重复重构**；基线回写由本轮集成者负责，遵守各代理文件白名单。
7. 恢复/撤销合并只恢复本机、清旧队列并持久暂停；重连先只读预览、逐订单组选择，不清整个云账本，不整库标脏。云端缺少所需 RPC 能力时拒绝危险操作并保留本机数据；清云结果未知必须重试同一 operationId。
8. 形式化验收只通过 `formal/tla/run.ps1` 并要求实际成功/失败动作覆盖；交付 runner 改动须运行 `formal/tla/tests/test-runner.ps1`。曾有 `CHECK_DEADLOCK FALSE` 令未完成补记流程只探索两状态即报 exhaustive success，以及 `ACTION_CONSTRAINT FALSE` 禁用全部动作；runner 现对这些配置预检拒绝。状态数、恒定 FALSE 的错误标记和单独绿色日志不能代替模型保真审查。

## 当前状态

**稳定性修复主批次**仍记录在 [`docs/superpowers/plans/2026-11-13-stability-repair.md`](docs/superpowers/plans/2026-11-13-stability-repair.md)。本 `state-machine-followup` 隔离分支从正式审计候选 `a2a38c4` 建立，完成 12 个剩余本地候选处置：G27/G39/G6/C3/C5/C6 有 bounded runtime fixes；G19/G33 的指定 unsafe-data 轨迹被源码保护拒绝；G28/G32 按用户明确策略接受；C4 与 G40 保持 named unverified local candidates。唯一分类、75 行计数、命令/日志/哈希与外部边界见 [`docs/superpowers/reports/2026-12-08-state-machine-followup.md`](docs/superpowers/reports/2026-12-08-state-machine-followup.md)。

本 worktree 的完整 Vitest 39 files/674 tests、build 和 C6 native acceptance 已通过；形式矩阵 50/50 是有限模型/反例分类，不代表 50 个全是 safety proof。分支仍未合入或部署；未执行真实 PostgREST/RLS/HTTP、多连接 SQL 并发或目标手机/iOS验收；4 external候选和C4/G40局部边界仍未验证。不得用本地 mock、有限 TLC 或 build 代替。禁止 push/deploy/生产 SQL/真实账本，除非另行授权。
