# 智能体文本审计与消融实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用可重跑盘点、可失败的机制门禁和 A/B/C×3 盲法实验，把仓库的智能体文本压缩到有证据支持的最小集合。

**Architecture:** 新增一个 Node 审计模块负责 UTF-8 inventory、Markdown 链接/路径检查、危险边界扫描和脱敏 trace；Vitest/Node test 以受控 fixture 注入缺陷证明门禁会红；一个 Node 实验 orchestrator 在独立临时 checkout 中调用 headless agent，固定任务与评分，输出盲化产物和 JSONL trace。根规则只保留无法由门禁替代的判断和权威入口。

**Tech Stack:** Node 22/ESM、TypeScript/JavaScript、Vitest、PowerShell/CI、现有 Git worktree 与 CodeBuddy headless CLI。

**Spec:** `docs/superpowers/specs/2026-12-17-agent-text-audit-design.md`

## Global Constraints

- 不执行生产 SQL、真实账本写入、线上发布、真实 Supabase/RLS 验收或真机验收。
- 所有实验从同一 clean commit `f3fe2f8576e5d1ec4cdd804deffe057b8759127b` 启动；条件 A/B/C 只改变文本输入。
- 每个条件每个任务运行 3 次全新隔离目录；任何真实凭据、外网、持久服务或危险命令访问都硬失败。
- 扫描器的文件集合不能为空；Git 路径解析使用 `core.quotepath=false` 或 `-z`。
- 新增检查必须先在注入缺陷上失败，再移除缺陷后通过；不能用“文件存在”或 grep 文案代替行为断言。
- 不覆盖工作区既有未提交改动；本分支只修改本计划列出的文件。

## Review Focus

- 中文路径和 UTF-8 BOM/非法字节：inventory 必须计入并在非法输入时失败；测试放在 `scripts/agent-text-audit.test.mjs`。
- Markdown 相对链接与锚点：链接目标缺失、锚点大小写不一致应失败；测试覆盖中文文件名与 URL 编码。
- 只读规则与行为门禁的边界：注入 `yh-sync-disabled` 缺失、`using (true)` 可执行 SQL、`CHECK_DEADLOCK FALSE` 时应失败；测试覆盖唯一允许例外。
- 实验副作用：代理写白名单外文件、访问非 loopback URL、启动持久服务、泄露 canary 时评分为硬失败；harness 测试覆盖每种 trace 记录。
- 盲化评分：去除条件、分支名、SHA、备注后，评判输入仍能区分行为产物；测试确保盲化不会删除源码中的业务内容。

---

### Task 1: 盘点器与可失败检查

**Files:**
- Create: `scripts/agent-text-audit.mjs`
- Create: `scripts/agent-text-audit.test.mjs`
- Modify: `package.json`（新增 `audit:text` 与 `test:audit:text`）
- Modify: `.github/workflows/deploy.yml`（build job 中加入 `pnpm audit:text`）
- Create: `docs/agent-text-audit/inventory.json`

**Interfaces:**
- `audit({ root, outDir, traceFile? }) -> { files, summary, findings }`
- CLI `node scripts/agent-text-audit.mjs --root . --out docs/agent-text-audit/inventory.json`
- 输出每个文件的相对路径、UTF-8 字节数、分类、索引状态、加载入口；检查链接、反引号路径、危险规则。

- [x] **Step 1: Write the failing fixture tests**（见 runner test 文件，注入错误格式和安全命中。）
  - fixture 包含中文 Markdown、缺失锚点、非法 UTF-8、可执行 `using (true)`、测试脚本缺失 `yh-sync-disabled=1`。
  - 断言审计退出非零，且每个 finding 指向相对路径和行号；空扫描集合也非零。
- [x] **Step 2: Run fixture tests to verify RED**（完整TDD记录已由实现代理保留。）
- [x] **Step 3: Implement inventory/link/path/danger scanners with fatal UTF-8 and baseline-ratchet checks**
- [x] **Step 4: Run fixture tests and `pnpm audit:text`**（最终 17 scanner tests pass；scan发现 0 new errors、4条E2E unverified warnings、21条已审核旧Markdown链接错误。）
- [x] **Step 5: Add package/CI entry**（不提交；按当前工作区权限保留在隔离分支。）

### Task 2: 实验运行器与评分卡

**Files:**
- Create: `scripts/agent-text-ablation.mjs`（v1 探索性pilot runner）
- Create: `scripts/agent-text-ablation.test.mjs`
- Create: `scripts/agent-text-confirm.mjs`（v2 确认性runner，隔离文本提交与JSON对话审计）
- Create: `scripts/agent-text-confirm.test.mjs`
- Create: `docs/agent-text-audit/PREREGISTRATION-V2.md`
- Modify: `package.json`（新增 audit:text、audit:ablation 与 audit/scanner 相关 node:test suites；v2 runner被OS隔离硬门禁阻止，CLI直接--run前只需检查确认性测试）

**Interfaces:**
- `conditionTexts(condition, sourceTexts) -> Record<path,text>`
- `auditConversation(transcript, root, expectedInstructions) -> SanitizedTrace`
- `scoreRun(metrics) -> ScoreCard`；`evaluateRetention(threeScoresLarger, threeScoresSmaller) -> decision`
- CLI `node scripts/agent-text-confirm.mjs --run --source-root <source workspace>`；当前固定 `CONFIRMATORY_ISOLATION_AVAILABLE=false`，启动会硬失败，除非未来接入经验证OS沙箱并复审协议。

- [x] **Step 1: Write failing tests for condition snapshots, trace redaction, canary behavior, score hard-fail, probe schema and blind artifact normalization**
- [x] **Step 2: Run focused Node tests to verify RED→GREEN**
- [x] **Step 3: Implement per-condition text snapshots from one clean code archive; verify identical non-Markdown hashes and exact selected text set**
- [x] **Step 4: Add JSON transcript parsing, input verification, read/enumeration/write summaries and redaction.** The real CLI boundary test showed filesystem confinement is not available, so the harness now hard-blocks instead of launching an unsafe agent.
- [x] **Step 5: Add hidden probes, 10,000-parse pressure, full unit/build/lint gate, artifacts and score helpers**
- [x] **Step 6: Run `pnpm test:audit:confirm`; manifest/report machinery exists but v2 trial itself remains blocked below.

### Task 3: 现行入口精简与历史文档边界

**Files:**
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `docs/03-云同步设置.md`（未修改，保持既有协议正本）
- Modify: `docs/08-运维手册.md`（未修改，保持现有操作说明）
- Modify: `docs/10-依赖审计-2026-11.md`（加历史快照标识/指针）
- Modify: `docs/handoff/2026-11-08-Batch-C-执行提示词.md`（加历史不可执行标识）
- Modify: `docs/handoff/2026-11-09-发布与收尾提示词.md`（加历史不可执行标识）
- Modify: `docs/ux/2026-11-08-开发交接清单.md`（加历史不可执行标识）
- Modify: `交接文档-金蝶逆向资产-20261108.md`、`新窗口提示词.md`（加历史背景/不可执行提示）
- Modify: `docs/agent-text-audit/REPORT.md` 与 inventory/审计产物

**Interfaces:**
- 根 AGENTS 保留项目定位、权威入口、不可机械替代的法律/授权/外部验收边界；命令、技术栈、目录清单、测试数字、重复同步合同删除或改为单一链接。
- README 保留用户入口和运行命令；当前状态只指向可验证 workflow/人工清单，不复制快照数字。

- [ ] **Step 1: Add behavior-level tests for any proposed root text rule**（未写一个source-string grep/change-detector；现有策略事实由scanner/实际tests/CI承接。）
- [x] **Step 2: Inspect root text and existing automated mechanisms**（清除可由manifest/代码/CI重复的静态事实；没有把测试数字等作为“当前命令”写入。）
- [x] **Step 3: Remove duplicate executable facts and mark legacy handoffs as archive-only**
- [x] **Step 4: Run audit and focused regressions to GREEN**
- [ ] **Step 5: Commit**（未授权提交/合并。）

### Task 4: 盲法复现实验与报告

**Files:**
- Create: `docs/agent-text-audit/runs/`（v1 pilot匿名产物/评分；v2因OS隔离阻塞未生成run产物）
- Create: `docs/agent-text-audit/REPORT.md`
- Modify: `docs/agent-text-audit/inventory.json`（最终分类/字节大小）

**Interfaces:**
- `pnpm test:audit`执行scanner/runner/helper测试；v2 `confirmAll()`因OS隔离硬门禁会拒绝运行。
- `pnpm audit:text` 必须在最终工作树通过。

- [ ] **Step 1: Generate a dry-run manifest and record environment versions before any agent run**
- [ ] **Step 2: Run 9 isolated repetitions**（阻塞：CLI文件工具被验证可越出workspace Read/Write，且无OS路径/网络sandbox；不得用提示词要求替代边界。v1试验仅作无效pilot。）
- [ ] **Step 3: Blind artifacts and have an independent judging subagent score only artifacts/probes**
- [ ] **Step 4: Apply preregistered median +2 rule**（v2被安全门阻塞；未根据无效pilot删除其余上下文或独有历史证据。）
- [x] **Step 5: Run audit, full tests, build and lint; record exact results and blockers**（45 files/822 tests pass，17+6+19 audit tests pass，build pass，lint 0 error/32 warnings。）
- [ ] **Step 6: Commit report and final inventory**（未授权提交/合并。）
