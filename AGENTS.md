# 烟花进销存

自用、离线优先的进销存 PWA；两台设备在摊位断网时仍需能开单，网络同步只是副本。

## 先查现行权威资料

- 云同步、恢复、撤销合并、清云与重连：[`docs/03-云同步设置.md`](docs/03-云同步设置.md) 是合同正本；不要从旧计划或审计报告推导协议。
- 架构入口：[`docs/09-架构概览.md`](docs/09-架构概览.md)。故障操作：[`docs/08-运维手册.md`](docs/08-运维手册.md)。发布与外部验收：[`docs/stability-closeout/RELEASE-CHECKLIST.md`](docs/stability-closeout/RELEASE-CHECKLIST.md)。
- UI 设计说明：[`docs/04-设计系统.md`](docs/04-设计系统.md) 顶部的 2026-12-22 当前实现速查；下方 v1 数值表为历史，不覆盖现行 `src/tokens.css` / CSS / JSX。HIG browser 回归入口为 `python scripts/e2e-hig.py http://127.0.0.1:5173/`（测试上下文默认禁同步）。
- 当前命令、依赖、目录以代码和 `package.json` 为准；旧计划、审查、自检和handoff只是有日期的历史证据，不是默认待办或现行规格。

## 不可仅由CI代替的人类判断

- 不复制金蝶等第三方反编译代码/DLL/资产；仅在用户许可范围内参考字段语义。不要在 `E:\测试` 作业，也不要清理该并行项目的资料。
- 未获用户针对该操作的明确授权，不推送、不发布、不执行生产 SQL、不写真实账本、不更改线上密钥。CI绿灯不等同于已部署；静态前端部署不证明Supabase迁移、两台PWA或真机已验收。
- 恢复、清空与撤销合并会影响不可再生本机账本；遵循 `docs/03` 的持久暂停、预览确认和同一 operationId 重试合同。不得靠改本地标记绕过协议保护。
- 新增浏览器/E2E上下文默认在页面加载前设置 `localStorage['yh-sync-disabled']='1'`；若测试启用同步，必须显式限定假后端并验证所有请求不会到真实账本。静态扫描出现 `e2e-sync-unverified` 时按未验证处理，不可凭警告或绿色lint认定安全。
- 外部数据库/HTTP、双设备或目标手机环境缺失时，将该项标为“未验证”；不可记成产品失败、通过或skip，也不能以mock/有限TLC/build替代真实证据。
- 改 TLA runner 时须用目标 `TLA_JAVA`/`TLA_JAR` 执行 `formal/tla/tests/test-runner.ps1`；实际验收只用 `formal/tla/run.ps1` 并要求命名动作覆盖。TLA 是有限抽象：人工审查动作是否保真、是否遗漏业务状态；状态数或穷举成功不证明整个应用无漏洞。
