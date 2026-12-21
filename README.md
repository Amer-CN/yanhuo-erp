# 烟花进销存

**线上地址（手机装到桌面就是这个）：<https://amer-cn.github.io/yanhuo-erp/>**

自用工具。两个人、两台手机/平板、摊位断网也能开单、联网自动同步。

- 项目路径：`F:\AIXM\烟花爆竹`
- Agent 架构入口：[`docs/09-架构概览.md`](docs/09-架构概览.md)；云同步/恢复合同见 [`docs/03-云同步设置.md`](docs/03-云同步设置.md)
- 出问题先看：[`docs/08-运维手册.md`](docs/08-运维手册.md)（含给摊主的三步恢复卡）
- 上游参考（只读）：`E:\测试\.work\rea-full\` 金蝶 K3Cloud 逆向资产 —— **只借字段语义，不抄代码**

## 状态

**最近一次发布核验（2026-12-22）**：GitHub Pages 已部署 UI/HIG 提交 `bdf655e1309dcbc098faf7c890accb6040df4730`；[`deploy.yml` run 50860297859](https://github.com/Amer-CN/yanhuo-erp/actions/runs/50860297859) 的 e2e/build/deploy 均成功，`github-pages` deployment 指向相同 SHA，公开地址返回 HTTP 200。后续发布应重新核对最新成功 workflow 和 Pages deployment；该记录不代替两台 PWA/真实账本验收。

公开静态前端部署、CI build、本地 mock 或有限模型都不能证明生产 Supabase 已执行迁移、两台安装态 PWA 已更新、真实 PostgREST/RLS/多连接并发已验收或目标设备可用。生产迁移、设备构建、营业日核对、恢复/清空演练按[人工发布检查表](docs/stability-closeout/RELEASE-CHECKLIST.md)逐项留证；环境缺失时标“未验证”。

状态机 follow-up 的历史分类和证据见[总报告](docs/superpowers/reports/2026-12-08-state-machine-followup.md)及[集成报告](docs/superpowers/reports/2026-12-09-state-machine-integration.md)；不得把当时门禁数字或有限 TLC 结果表述为当前发布/全系统安全证明。稳定性修复历史计划与验收记录见[稳定性修复总方案](docs/superpowers/plans/2026-11-13-stability-repair.md)。


以下是原有功能与历史里程碑，不能作为候选发布凭证：

- [x] 交接文档阅读 + 资产核对
- [x] 需求定稿（12 项）
- [x] 技术栈落地（React + TS + Vite + Dexie + PWA）
- [x] M1 骨架 + 商品/进货/库存
- [x] M2 开单 + 日结
- [x] M3 报表
- [x] M4 双设备同步（手动导出/导入 + Supabase 自动云同步，E2E 已验证）
- [x] PWA 离线（E2E 已验证断网刷新 + 断网开单）
- [x] 设计评审（Nielsen 22/40）并完成 P0×2 / P1×3 / P2 十余项修复
- [x] 无障碍回归（标签关联 / 弹层焦点 / Esc / 键盘行 / 44px / 减动效）
- [x] 云同步：业务记录和待上传变更先写本机，联网后与 Supabase 副本同步；默认开启。恢复后需预览差异再重连，账本切换和清云依赖远端能力（见[云同步设置](docs/03-云同步设置.md)）
- [x] 既有版本上线与历史验证（GitHub Pages HTTPS、PWA 安装及历史双设备同步；不代替本次真机复验）
- [ ] 真机摊位上跑一遍（等你俩春节前实际使用）

## 开发

```bash
pnpm install
pnpm dev          # 开发服务器 http://localhost:5173
pnpm build        # 生产构建到 dist/
pnpm preview      # 预览生产构建 http://localhost:4173
pnpm test         # 当前 Vitest 回归套件（CI 工作流以实际运行结果为准）
```

> ⚠️ 不要把 `vite dev` / `preview` 暴露到公网或不可信局域网；launch-editor 相关漏洞可在 dev 进程被利用。默认只监听 `127.0.0.1`；真机联调需要局域网时，临时 `pnpm dev --host` 覆盖，用完即关。

端到端测试（需要 Playwright + Chromium）：

```bash
pip install -r scripts/requirements.txt
python -m playwright install chromium

# 先在两个终端分别启动 loopback dev(5173) 与 build 后的 preview(4173)
pnpm dev --host 127.0.0.1 --port 5173
pnpm preview --host 127.0.0.1 --port 4173

python scripts/check-default-sync.py
python scripts/e2e-smoke.py
python scripts/e2e-sync.py      # 默认本地假 Supabase
python scripts/e2e-offline.py
python scripts/e2e-stability.py --base http://127.0.0.1:4173/
SYNC_RECOVERY_BASE=http://127.0.0.1:4173/ python scripts/e2e-sync-recovery.py
MERGE_BASE=http://127.0.0.1:4173/ python scripts/e2e-merge.py
SHEET_BASE=http://127.0.0.1:4173/ python scripts/e2e-sheet-keyboard.py
PAGE_RECOVERY_BASE=http://127.0.0.1:4173/ python scripts/e2e-page-recovery.py
python scripts/e2e-ui-edge.py --base http://127.0.0.1:4173/
STABILITY_BASE=http://127.0.0.1:4173/ python scripts/e2e-sync-help.py
python scripts/e2e-update.py --dist dist  # 自建 4184 fixture；需要现有 build
python scripts/e2e-hig.py http://127.0.0.1:5173/ # 200% 字号、响应式、主题、Toast、表单关闭保护
python scripts/a11y-check.py
```

以上环境变量写法用于 Bash/CI；PowerShell 写法及证据目录注意事项见[运维手册](docs/08-运维手册.md#12-本轮候选的本地门禁与交付边界)。

PR 与 main 部署共用 [E2E action](.github/actions/e2e/action.yml)：除 build/dev/preview、smoke/sync/offline 外，稳定性、恢复、合并、键盘、页面恢复、UI 边界、SQL 帮助、PWA 更新、结转库存、直接盘点和 HIG 响应式/无障碍回归均为阻塞步骤；`a11y-check.py` 另保留观察期。实际 SQL/RLS、PostgREST HTTP 和多连接并发需要独立环境，按运维手册另行执行；普通 CI 不把缺环境跑成失败或 skip，也不将其记作已验收。

[`docs/screenshots/ui/`](docs/screenshots/ui/) 保存 2026-11-08 的 v1 历史截图（含购物车、结算和找零），不代表当前「记一笔」界面；当前操作以[使用说明](docs/02-使用说明.md)为准。

## 界面

- 设计系统：[GlassKit](https://github.com/JUNGHERZ/GlassKit) v1.40（iOS 26 Liquid Glass，纯 CSS，MIT）
- 图标：[lucide-react](https://github.com/lucide-icons/lucide)
- 烟花橙用于主要操作和金额强调；卡片与列表改用安静的平面中性色。
- 手机使用底部主导航，常规宽度切换为侧栏；编辑页保留显式返回与未保存修改保护。
- 外观支持跟随系统，也可按摊位强光或夜间环境固定深色 / 浅色。

## 红线

1. 不复制金蝶反编译代码 / DLL / 资产进本仓库。
2. 不在 `E:\测试` 里干活（那是并行项目）。
3. 跨盘引用一律绝对路径。
4. 不删 `E:\测试\.work\rea-full` 的 `reports/`、`*.jsonl`、`tools/`。
