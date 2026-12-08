# Follow-up 分支独立只读源码终审

## 审查范围

- 精确基线：`a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5`。
- 审查时 HEAD：`0123acea376ca5fca600be6d817b0ad5d9d56d9c`（短 SHA `0123ace`）。
- 同时纳入工作树未提交内容：C6 的 [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx)，G19 的 [`remote-order-undo.test.ts`](../../../tests/remote-order-undo.test.ts)，以及 G33 的 [`sync-reconnect.test.ts`](../../../tests/sync-reconnect.test.ts)。审查时还读取了新增的 [`sync-error-fallback-audit.test.ts`](../../../tests/sync-error-fallback-audit.test.ts) 作为 G40 测试上下文；它的 fake 响应不作为真实 PostgREST 证据。
- 依据项目的只读审查要求，以基线到当前的 `src/formal/tests` 差异为主，跟读受影响入口的调用方、同步事务边界、现存历史 guard，以及对应的既有独立审查记录。范围包括 G27、G39、C3、G6、C5、C6 runtime 变更，以及 G19/G33 的指定旧操作路径。

## 结论

**在上述范围及实际已检查路径内，未发现 Critical、Important 或 Minor 源码问题。** 这是 bounded source review：不声称证明整个应用、任意并发交错、生产服务或实体设备行为正确。

未修改产品源码或测试，也未提交变更。本次终审没有重跑完整测试、build、TLC、真实网络、SQL 或账本操作。

## 独立 focused 复跑

在当前 HEAD 与工作树状态下，使用 Vitest 逐项运行以下五个聚焦文件：

- [`sync-legacy-parent-tombstone.test.ts`](../../../tests/sync-legacy-parent-tombstone.test.ts)
- [`sync-missing-upsert.test.ts`](../../../tests/sync-missing-upsert.test.ts)
- [`sync-diagnostics-audit.test.ts`](../../../tests/sync-diagnostics-audit.test.ts)
- [`remote-order-undo.test.ts`](../../../tests/remote-order-undo.test.ts)
- [`sync-reconnect.test.ts`](../../../tests/sync-reconnect.test.ts)

观察结果为 **5 files / 50 tests passed**。覆盖到的关键行为包括：

- G27：旧待决墓碑与较新的 live 行交错时，相同内容与不同内容两种分支都保留本地明细、清除旧 pending；最终回推为 live 行。missing-upsert 控制用例仍保留真实本地删除的 tombstone 意图。
- G6：冲突历史保留；本机基线已变化时旧“用云端”操作拒绝，订单、冲突留痕和 outbox 保持原样；基线不变的操作仍可采用。
- G19：后续远端版本已替换撤销能力时，旧 capability 被拒绝，最新账本与 outbox 保持不变。
- G33：resume CAS 失败后旧 preview token 不能重放；重新预览并提交新选择可以恢复流程。

C6 与嵌套 Sheet 的证据来自已存在的集成验收/独立审查记录，本人未重跑：C6 列表 **14/14** 见 [`task-extra-C6-acceptance-green-final-integrated.log`](task-extra-C6-acceptance-green-final-integrated.log)，数量加载 **10/10** 见 [`task-extra-C6-review-count-green-final-integrated.log`](task-extra-C6-review-count-green-final-integrated.log)。C5 的嵌套确认框、Esc/history、busy、原生 IDB abort 路径见既有 [`task-extra-C5-final-review.md`](task-extra-C5-final-review.md)，其全套 acceptance 记录为 21 场景 / 231 检查，另有关闭动画交错补充检查。

## 重点源码路径

- **G27 待决行推进：**[`sync.ts`](../../../src/db/sync.ts#L1710-L1731) 比较远端版本并只推进较旧的待决意图；[`sync.ts`](../../../src/db/sync.ts#L1965-L1968) 先排除旧版本入站行；推进发生在同一页事务排空 pending 之前，[`sync.ts`](../../../src/db/sync.ts#L2055-L2057)。排空与 outbox 入队仍受既有事务保护，[`sync.ts`](../../../src/db/sync.ts#L1734-L1773)。本次关注的是“本地胜出行被旧墓碑排空误删”的实际可达路径，未把模型范围外推成全同步证明。
- **G6 冲突历史与本机 baseline CAS：**[`loadConflicts`](../../../src/db/sync.ts#L2778-L2804) 读取冲突历史并将每条当前本机值映射为可采纳/禁用状态；[`adoptRemoteConflict`](../../../src/db/sync.ts#L2819-L2840) 在写事务内重读冲突行及当前业务行，baseline 不匹配时拒绝写入。该路径与用户要求的“保留 history、旧操作失效”相符。
- **G19 撤销与 C3 Toast replacement：**[`restoreLocalSnapshot`](../../../src/db/sync.ts#L1391-L1442) 在恢复事务内检查版本 key 与当前订单/明细指纹，旧撤销入口不能覆盖已更新账本。用户接受旧 Toast 保留并在点击时明确拒绝；[`ToastHost`](../../../src/ui/AppShell.tsx#L477-L497) 先捕获当前 action、清除旧 Toast，再执行回调，因此 action 创建的替换 Toast 不会被旧 action 的后续清理删除。
- **G39 runtime error 投影：**[`useSync`](../../../src/ui/useSync.ts#L200-L212) 将运行时失败保存在 hook ref，并由 `refresh` 投影；[`catch/finally`](../../../src/ui/useSync.ts#L341-L361) 不把失败当作成功清除，暂停原因仍优先；[`yh-sync-config`](../../../src/ui/useSync.ts#L382-L389) 与成功路径清除错误。结论仅限 hook 生命周期，不声称跨刷新/标签页持久化。
- **C5 shared mutation gate 与 Sheet 关闭恢复：**[`ProductsPage`](../../../src/ui/pages/ProductsPage.tsx#L51-L107) 用同一个同步 admission ref 保护 save/archive/delete；[关闭、新建和编辑入口](../../../src/ui/pages/ProductsPage.tsx#L133-L203) 读取同一忙状态。共享 [`Sheet`](../../../src/ui/kit.tsx#L649-L667) 在 busy 到来时取消待执行退场并恢复 active，定时回调也重新核对最新 `dismissibleRef`。此结论结合既有 C5 独立原生 IDB 审查，不扩展为任意跨标签页 repo 调用保证。
- **C6 设置页 loading/error/empty：**[`conflictResult`](../../../src/ui/pages/SettingsPage.tsx#L379-L390) 与快照 [`refreshSnapshots`](../../../src/ui/pages/SettingsPage.tsx#L393-L406) 将读失败保留为显式 error；快照展示只有成功读取后才进入 empty 分支，[`SettingsPage`](../../../src/ui/pages/SettingsPage.tsx#L479-L489)；冲突计数同样只在成功 count 为零时显示 empty 并提供 retry，[`SettingsPage`](../../../src/ui/pages/SettingsPage.tsx#L533-L558)。已读集成日志与该源码路径对应。
- **G33 重连恢复：**[`confirmReconnect`](../../../src/db/syncReconnect.ts#L358-L369) 在写入配置及 resume 前退休已用 token；[`SyncPanel`](../../../src/ui/SyncPanel.tsx#L153-L172) 将失败转成需重新预览，并允许重新预览而要求新选择。聚焦测试验证旧 token 拒绝及 fresh preview/choices 路径。

## 浏览器探针前置条件失败记录

我额外尝试了一个 C5 嵌套关闭交错的浏览器探针。系统 Python 具备 Playwright，但共享 fixture 在动态导入 `http://127.0.0.1:5181/node_modules/.vite/deps/dexie-react-hooks.js` 时失败；未能完成模块加载，也**没有进入任何产品组件或交互步骤**。随后确认本地 Vite 优化资源受到另一个端口配置触发的重新优化影响。此为 harness/bootstrap 前置条件失败，排除为产品失败或产品通过证据；没有改 Vite 配置或继续重复运行。C5 对应路径已有独立 reviewer 的原生交互及 IDB abort 记录，见上节。

## 适用边界

本结论仅涵盖列出的源代码、调用路径、聚焦测试和引用的既有审查证据。没有在生产 PostgREST/RLS、SQL、多连接并发、真实账本、目标手机或实体 iOS/WebKit 上验证；G40 没有观察到真实的 contrary PostgREST 响应；C4 的 noBlur 轨迹没有设备可达性证据。有限 TLC 模型和本地 fake HTTP/IndexedDB 证据均未被当作 whole-app safety 或外部服务验收。
