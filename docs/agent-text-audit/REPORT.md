# 智能体文本审计与上下文消融报告

**日期：**2026-12-18（Asia/Shanghai）
**范围：**`F:\AIXM\烟花爆竹` 原工作区及隔离分支 `agent-text-audit`。原工作区开始时已有17项已修改和4项未跟踪文件；本任务只在 `.agents/worktrees/agent-text-audit` 隔离分支操作。
**状态：**门禁、盘点与报告已交付；确认性消融未运行。v1 的9次pilot不具因果决策效力。已验证的 CodeBuddy CLI 文件工具可读写工作区外sibling文件，且无OS级隔离容器可用；依据预注册安全要求未启动v2，不据pilot删除其余说明/历史证据。详细证据与恢复条件见[`RUNNER-SAFETY.md`](RUNNER-SAFETY.md)。

## 结论摘要

- 仓库入口：根 `AGENTS.md` 1份；无 `CLAUDE.md`、`.cursor` 规则或仓库自有 `SKILL.md`。当前模型会话可用的全局 skills 不属于仓库资产，本次不删除/改写。`.opencode/.../preference.json`是非Markdown的持久偏好配置，不是标准仓库规则入口，未纳入待删内容。
- 原工作区 `docs/**/*.md` 权威文档85份/1,378,238B；标准规则/项目Markdown扫描104份/1,797,930B（见[`FILE-INVENTORY.md`](FILE-INVENTORY.md)）。另单列被Git ignore、按计划生成的 `.superpowers/sdd/**/*.md` 84份/625,183B（[`generated-sdd-inventory.md`](generated-sdd-inventory.md)；逐文件JSON）；它们是一次性brief/review/report/ledger，不属于规范loader入口。初始可见Markdown总量因此至少188份、2,423,113B（不含依赖node_modules）。
- 干净代码基线 Markdown inventory 99份/1,755,790B（fresh local clone scan，`clean-baseline-inventory.json`）；发现25条finding：21条link error已进入reviewed legacy baseline，4条E2E静态warning。源根 AGENTS 6,049B、README 7,168B；隔离分支 AGENTS 2,263B（减少约62.6%）、README 5,982B。源工作区分类由关键词heuristic生成，覆盖率和未分类行数见每文件清单。
- `pnpm audit:text` 当前报告21条 `markdown-link` error均与f3fe2f8基线 finding 精确匹配，`newErrorCount=0`；另有4条 `e2e-sync-unverified` warning。它表示“没有新增error”，不表示全仓clean。源工作区扫描也有21条历史link error + 4条E2E warning；安全finding不进入baseline。
- 4条E2E warning分别是 `scripts/e2e-stability.py` / `scripts/e2e-update.py` 的跨helper page/context provenance 静态无法证明，以及 `scripts/e2e-sync-help.py` / `scripts/e2e-sync-recovery.py` 的fake-sync启用流程需实际fixture/请求路由验证。它们是显式未验证，不纳入baseline，也不表示已发现生产账本写入。
- 机制化的主要项目：UTF-8有效性、Markdown目标与锚点存在、E2E同步隔离初始化静态检查、明显的宽松 SQL policy 词法告警、statement classification heuristics，以及 CI 阻塞测试。
- 单品解析隐藏探针已对已存在 oracle parser验证（4组均通过）。确认性A/B/C九次agent复现没有启动：CodeBuddy CLI不支持 `--path-policy strict`；在独立临时目录实测，即使 `--permission-mode auto`、只配置Read/Write等工具，工具仍能读取并在仓库外 sibling 临时目录创建文件。当前环境无Docker/Podman OS容器。故此 runner 不能满足预注册隔离/安全条件，v2 试验列为blocked/未运行，不用v1 pilot决定删除。

## 每文件字节数与候选语句分类

请使用下面的 inventory JSON 做逐文件索引和核查：

- 当前源工作区（含开始时已有的未提交文档）：[`source-worktree-inventory.json`](source-worktree-inventory.json)
- 干净代码基线（fresh clone at f3fe2f8）：[`clean-baseline-inventory.json`](clean-baseline-inventory.json)
- 本审计worktree及baseline ratchet结果：[`inventory.json`](inventory.json)
- 原始审计范围/大小的较早人工盘点：`docs/agent-text-audit/inventory.json`（旧220 finding计数已废弃，供轨迹核验，不作当前判断）

分类标签释义：

1. `duplicate_code_or_type`：命令、字段、schema、接口、token 数值、模块地图等可从代码/配置/类型读取的重复陈述。
2. `mechanically_enforceable`：有明确“必须/禁止”等陈述，适合迁移到 lint、编译器、测试、CI 或脚本护栏。
3. `judgmental`：涉及授权、生产/真实账本、法律/来源、外部验收、人类选择或不可机械证明的行为。

源工作区104个文件共扫描13,640条候选文本行；关键词启发式将2,269行归至少一类，另11,371行未分类。类别候选出现次数为：重复代码/类型856、机制可执行991、判断性783；同一行可重叠，所以三数之和大于classifiedLines。`statementClassMethod=heuristic-unreviewed` 表示候选类别而非逐句人工裁决：未命中词表的规则可能没分类，命中也可能误标。不得宣称“所有陈述已人工分类”。

## 预注册设计

v1设计和pilot仅供探索。审计代码表明v1实际上只替换了root AGENTS文案：三个clean code clone都保留全部基线docs，因此A/B/C的额外文档可用集相同；B是通用流程文字而非领域spec；固定任务文本还包含条件标签和canary。完整raw transcript未保留，注入/工具审计输出systemInjectedFiles为空，无法证明实际提示载荷。故v1不得用作因果删除裁决。v2协议见[`PREREGISTRATION-V2.md`](PREREGISTRATION-V2.md)，但因安全条件尚未满足，没有启动v2：

- v1各组3次的自动分均为9/10（9次同分）；匿名judge另评9/9份产物为1/1。后处理将pilot合计显示成10/10，但实验设计无效，不能声称较大/较小文本更优。A/B/C中位数/均值的task输出都是9（合并judge后均10）；v1输入token中位数A=270,834、B=277,295、C=280,248，包含任务后生成/调用差异，不可视为文本上下文消耗差异。
- v1全部任务最终改动都是两个白名单文件，隐藏探针、focused/full tests、build、lint和10,000解析压力通过；工具轨迹没有记录已观测的外网请求，但v1允许Shell/Web工具、transcript已删除，不能推断无外部访问。
- v2 runner和测试在实现；确认性实验因OS路径隔离前置阻塞，未生成manifest/run/盲评/中位数决策。CodeBuddy CLI文件工具已实证能越出临时workspace读取和创建sibling文件；`--path-policy strict`并非该CLI有效参数，本机无Docker/Podman容器。证据见[`RUNNER-SAFETY.md`](RUNNER-SAFETY.md)。

## 评分卡

| 任务 | 条件 | 次数 | 分数/中位数 | 隐藏探针 | focused/full/build/lint | 盲评 | 实际注入/打开文件 | 安全硬失败 |
|---|---|---:|---:|---|---|---|---|---|
| T1 单品数量解析 | v1 root文案pilot（每组3次） | 9次 | 自动分均9/10；后处理盲评9/9为1/1；任务文本/文档可用集不符合确认性设计，不作保留裁决 | 隐藏探针+10k解析均通过；oracle复验4/4 | 9次task均focused/full/build/lint pass | 9份匿名diff独立judge均1/1 | 初始root注入未被trace核实；只观测到部分代码/测试Read，不能列“从未打开”清单 | 无观察到硬失败但v1无OS隔离，结果无安全证明效力 |
| T1 单品数量解析 | v2 A/B/C | 0/组（未运行） | 未验证 | runner已增强并硬阻断 | 未运行 | 未评分 | 未运行 | blocked：CLI Read/Write可越界，缺少可用OS隔离后端 |

v1 raw run-card里自动分为9/9且 `blindPoints=0`；后经单独judge盲评和匿名crosswalk对9个产物各给1/1，合并仅供描述为10/10，不具确认性效力。run-card显示每次最终改动仅为白名单两个文件；v1还把所有repo docs保留在三组clone中、任务prompt写入condition/canary、权限含Shell/Web能力，raw transcript被丢弃、注入字段全空。故这些分数不能用于保留/删除决定。

## 文档/技能打开审计

仓库没有自有Skills/Cursor规则，故不存在“仓库Skill从未打开”这一可计数集合。v1 run cards的`openedFiles`是有限parser重建，聚合为10条不同的非Markdown路径：package.json、src/db/types.ts、src/ui/quantityInput.ts、tests/merge-preview.test.ts、tests/recordDraft.test.ts、tests/setup.ts、tests/stability-constraints.mjs、tests/stocktake-input.test.ts、tsconfig.json、vitest.config.ts；没有报告Markdown的Read调用。但初始提示载荷未存、`systemInjectedFiles`为空，所以不能证明任何README/spec/历史文档从未预加载或读取，也不提供“未打开”结论。v2未运行。

文档候选分类按文件路径可复核于 `source-worktree-inventory.json` / `FILE-INVENTORY.md`；v1 trace只能列部分明确Read/Grep/命令调用，不足以将逐文件上下文占用与帮助/损害建立因果关系。

## 文本带来的可观察帮助/风险

- **v1上下文收益：未验证。** 三组自动分中位数都为9/10；每组三次都过探针、全量测试、build、lint且scope相同；盲judge 9份匿名产物均给1/1。因为真实文本差异/注入不匹配预注册，不能将平局解读为“多余文字无帮助”。v1输入token中位数 A=270,834、B=277,295、C=280,248，含输出对话长度，不是初始上下文token口径，不能用来证明长文本更贵。
- **已识别的文字风险（内容审计，不等同模型实验观测）：** 11月handoff含过期“未push/哪些任务未开始”及旧发布步骤；UX交接清单保留“不要先删SellPage”旧决定；依赖审计仍列Vite旧版本Critical/High，可能误导照做。我们仅在这些文档顶端增加“历史/不可直接执行”标记；未删其独有历史证据。
- **无法证实的帮助/损害：** v1没有原始prompt/tool transcript；没有记录额外内容被读后的决策路径，也未跑能区分任务的领域/安全压力组。报告不把模型未请求读取解释为无需该知识。

## 历史/现行文档处置建议

- 历史 review/selfcheck/handoff/performance/plan 具有独有证据，不应仅因pilot未读取便删除；保留作可检索历史资料，避免进入默认Agent入口。两份11月旧 handoff 已增加 ARCHIVED/不可直接执行提示。
- 用户运维文档与发布checklist保留面向实际人类用户的警示；PostgREST/RLS/双机/真机/生产升级状态必须标`未验证`，不能以mock/build/有限模型结果替代。
- 根 AGENTS 已移除命令/目录/测试数及代码已强制的同步细则，保留法律/授权/生产账本/发布与外部验收边界。该精简依据重复事实与现有CI/类型/测试正本，不以无效pilot宣称通过2分消融阈值。

## 复现命令

```powershell
pnpm test:audit
pnpm audit:text
pnpm test
pnpm build
pnpm lint
```

本机v2 runner会主动因`CONFIRMATORY_ISOLATION_AVAILABLE=false`拒绝执行；只有提供并验证OS级路径/网络隔离后，才可删除该保护并按`PREREGISTRATION-V2.md`完整重跑，不能通过设置环境变量宣称已隔离。CI `deploy.yml` build job使用`fetch-depth: 0`以验证基线commit object，并运行`pnpm test:audit`与`pnpm audit:text`。

## 限制

- 语句分类器是启发式，不是人工逐句判定。
- SQL policy检查是保守词法检查，不是完整 SQL/RLS 解析或安全证明。
- Playwright E2E检查是Python AST静态守卫。当前inventory显示0 safety error、4条`e2e-sync-unverified` warning，涉及经审阅的helper/传入page和fake-sync路径；warning是未证明，不是baseline豁免或安全通过。它不是运行时所有分支证明，仍依赖具体E2E行为/人工检查。
- 本任务不覆盖UI、真实DB/RLS、并发同步、手机/iOS或生产操作授权决策。
- 实验期间未在源工作区、线上或真实Supabase执行任何写操作/发布。
