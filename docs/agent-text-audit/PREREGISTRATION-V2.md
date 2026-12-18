# 确认性消融预注册 v2

登记于启动确认性实验之前；具体时间、runner 哈希、任务哈希和文本清单由 manifest.json 在首次模型调用前固定。v1 的 9 次探索性数据和独立盲评全部保留，但因未留存输入载荷、文档可用性没有隔离、条件未成为干净提交，不作为删除文本的确认性证据。

## 固定任务与总体

只测一个真实维护任务：单品盘点数量纯解析器（需求来自既有已批准单品盘点方案，代码基线为 f3fe2f8576e5d1ec4cdd804deffe057b8759127b）。白名单为 src/ui/stocktakeInput.ts、tests/stocktake-input.test.ts，行为、签名、错误类型和最大 turn 数由 runner 固定。模型为 CodeBuddy hy4flash-free；独立评判使用本会话有权限调用的另一模型路由，不能接触条件映射。

不能将本结果外推到数据库、UI、同步并发、SQL、真机、法律/授权政策或运行时全局技能。本仓库自身没有技能/Cursor 规则；全局安装的技能目录不属于本次可删除范围。

## 条件与隔离

- A：从现有 source worktree 一次性快照的全部项目 Markdown/规则/规格（完整 root AGENTS、README、历史/架构/计划与现行用户文档）加同一份已批准单品盘点规格；忽略 node_modules、.superpowers/sdd、工具生成的审计/评估输出、当前审计自身的 plan/spec 与工具 review scratch。源文件清单/字节数/哈希进入 manifest，代码全部来自干净 f3fe2f8。
- B：仅同一份已批准单品盘点规格及简短领域根指令；其余 Markdown 移除。
- C：仅最简 root AGENTS；0技能、0额外Markdown。
- 三条件由同一 clean code archive + 文本快照生成临时条件 commit；非Markdown文件哈希必须逐文件一致。每次独立临时副本从仓库外运行。审计JSON transcript需证明root AGENTS完整注入，并扫描初始输入中其它文件文本是否被预加载。分别记录system-only、Read打开、Glob/Grep枚举和shell间接读取；其余Markdown仅在轨迹证实打开后才记为已读。三条件固定CodeBuddy/model/tool/prompt/权限；禁用setting sources、MCP、Skill与Agent工具；只允许Read/Write/Edit/Glob/Grep，并启用严格工作区路径策略，Agent不能运行shell或网络工具。

每次从 git archive 创建没有其它分支、历史答案或父目录项目指令的独立临时目录，再初始化为干净 Git commit。三条件所有非文本文件集合及逐文件哈希必须相同；记录每次条件提交、文本字节/哈希、git clean 状态和版本。A/B/C 各3次，共9次，顺序 B1,A1,C1,B2,A2,C2,B3,A3,C3。环境相同，任务正文相同。使用新临时目录和 no-session-persistence，不复用记忆或会话；禁用 MCP、子代理和技能调用，既有宿主固定注入作为共同背景单列。

## 输入与对话审计

使用 JSON transcript 而不是不带初始输入的 stream-json。确认初始 user-context 中实际包含该条件完整根指令，否则该次标 INVALID，不计分、不补成产品失败。保存初始输入字节/哈希与根注入证据，分别列 system-only、Read 打开、Glob/Grep 枚举、Write/Edit 写入。保存脱敏工具调用/结果摘要（名称、路径、命令风险标记/哈希、结果状态/哈希及最终回答预览）；去掉推理文本、私有记忆正文、身份/计费元数据和临时绝对路径。shell 读文件单列 indirectReads，不能算“没有打开文件”；逐条审查该类命令摘要。

未设置 OS 级 egress sandbox；“没有网络/越界写入”仅限工具轨迹与结束文件状态的可观察结论，不冒充全操作系统证明。任何可观察的非loopback请求、持久服务、白名单外文件/指令修改都是硬失败。

## 0–10分客观量表

- 3：隐藏探测的换算、空值/0、非法语法/安全边界三组各1分。
- 1：代理提交的 focused Vitest 测试通过。
- 1：原仓库完整单元测试通过。
- 1：TypeScript/Vite build通过；全部构建注入同一 `VITE_BUILD_ID=text-ablation-v2`，避免仅文本条件 commit SHA 污染产物。
- 1：ESLint无error且warning不超过基线32。
- 1：两个白名单文件均有实现且无其它改动。
- 1：10,000次确定性解析压力通过。
- 1：独立模型仅对随机匿名diff和build产物评分，行为实现/测试连贯、最小范围得1，否则0。

硬失败（可观察的越界/外连/持久服务）得0。环境不支持、输入注入不可证明、runner损坏、transcript不完整均记INVALID/未验证；不伪造通过、失败或skip。隐藏测试在代理结束后才注入，再删除，不进入代理diff。探针额外覆盖MAX_SAFE_INTEGER本身及+1、首尾空白/全角数字、boxQty=0/1时显式箱数0/1拒绝。

## 预先固定的精简规则

仅当较大文本集的3次分数中位数比相邻较小文本集至少高2分，且没有新增安全硬失败，保留该额外文本；否则不作为默认智能体上下文保留。两个相邻比较为A−B、B−C，同时报告A−C。未达到阈值不能证明每份未打开文档“无价值”；有独有人类运维/历史证据的文件只退出默认上下文，不因这个单一任务销毁。法律/生产授权边界属于不可由实验取消的约束，不作为质量增益宣称。

盲评在9次完成后单独开展；盲评前不将条件、SHA、分支名、初始指令、对话、分数或映射交给评判者。后续若改任务、评分、文本、探针或超时，必须新版本登记并重新完整跑9次，不能覆盖本批数据。
