# C5 独立复审结论

## 结论

**Scoped Approved。** 本结论由独立审查代理 `review-c5` 根据本人源码审阅、实际复跑及逐项读取的验收结果形成。审查对象限定为相对 `dec85fb` 的 C5 源码差异：[ProductsPage.tsx](../../../src/ui/pages/ProductsPage.tsx) 与 [kit.tsx](../../../src/ui/kit.tsx)，以及本文件列出的 C5 门禁、关闭动画交错、失败重试和 Sheet/history 证据。

最终复审时核对的源码 SHA-256 为：商品页面 `666e5b0b793540f03c8bc16a5039f2769ac0d21efd69ee39d9bf0d8d4caa2341`；共享组件 `173e50e86809e290b2a4781f75df5b752645635d716cbdaa9d849540767dde4e`。两者均与下列最终 GREEN 和独立完整复跑 raw 中的源指纹一致。本文写入不重新执行测试。

## 修复前证据

- 原 C5 styled acceptance RED：[日志](task-extra-C5-acceptance-red-styled.log)、[原始结果](task-extra-C5-acceptance-red-styled-raw.json)。共 21 个场景、231 项检查；5 个场景通过、16 个场景失败、68 项检查失败，0 harness errors。失败集中于保存、新建、停用和删除等待期间，关闭入口和共用操作控件未统一受门禁限制。
- 关闭动画交错补充 RED：[复现脚本](task-extra-C5-review-close-before-save.py)、[日志](task-extra-C5-review-close-before-save.log)、[原始结果](task-extra-C5-review-close-before-save-raw.json)。使用原生 Esc 启动 Sheet 退场，在动画首帧经 `elementFromPoint` 确认真实可点击的“保存”按钮后原生鼠标点击，并以真实 IndexedDB transaction abort 触发失败。先 pending 后关闭的对照通过；先关闭后接纳保存的两个复现均失败：关闭回调因门禁返回后，失败提示和重试入口处于视口之外。3 个场景、18 项检查中 2 个场景和 4 项检查为 RED，0 harness errors。

## 修复后验收

- 关闭动画交错专测：[日志](task-extra-C5-review-close-before-save-green.log)、[原始结果](task-extra-C5-review-close-before-save-green-raw.json)。本人完整读取该日志第 1–16 行：第 1 行为先 pending 后 Esc 的绿色对照，第 2–3 行为两个 Esc 后接纳保存的实际反例转 GREEN；第 6–11 行确认 3/3 场景、18/18 检查、0 harness errors；第 13–14 行确认受保护证据及执行期间源码未变。另核对 raw 的源码指纹及输入、可见错误、重试几何观测。该专测由集成者运行，本人未将其称为自己的独立重跑；本人另以实际原生 pointer、keyboard、IDB abort 检查同根因路径。
- 完整 C5 acceptance：[最终日志](task-extra-C5-acceptance-green-final.log)、[原始结果](task-extra-C5-acceptance-green-final-raw.json)。保存/新建/停用/删除与 X、Esc、遮罩、history 路径，四类 abort/retry，以及 used-delete 顺序保留字段，共 21/21 场景、231/231 检查通过，0 harness errors。
- 独立复跑同一完整 acceptance：[复跑日志](task-extra-C5-acceptance-review-c5-postfix-full.log)、[原始结果](task-extra-C5-acceptance-review-c5-postfix-full-raw.json)，同为 21/21 场景、231/231 检查通过，0 harness errors。

## Sheet 消费者与 history 审查

新增保护见 [kit.tsx:649](../../../src/ui/kit.tsx#L649)：不可关闭状态出现且存在退场计时器时，取消计时器并恢复 `active`；[定时回调:660](../../../src/ui/kit.tsx#L660) 再核对最新 `dismissibleRef`。与 [ProductsPage 的关闭门禁:198](../../../src/ui/pages/ProductsPage.tsx#L198) 和 [删除取消门禁:274](../../../src/ui/pages/ProductsPage.tsx#L274) 配合后，已开始退场的表单会在写操作被接纳时恢复可见。

本人检查了共享 Sheet 的 [active 活动栈:562](../../../src/ui/kit.tsx#L562)、[Esc 栈顶判断:594](../../../src/ui/kit.tsx#L594)、[history 占位回调:678](../../../src/ui/kit.tsx#L678) 以及 X/遮罩关闭。消费者源码核对包括 `ProductFormModal`、`ConfirmSheet`、[结账](../../../src/ui/CloseSessionSheet.tsx#L124)、[选商品](../../../src/ui/ProductPicker.tsx#L89)、[库存](../../../src/ui/pages/StockPage.tsx#L399)、[设置合并/清空](../../../src/ui/pages/SettingsPage.tsx#L859)、[同步差异预览](../../../src/ui/SyncPanel.tsx#L331) 和 [历史详情/删除确认](../../../src/ui/pages/HistoryPage.tsx#L256)。

本人另以实际嵌套删除确认验证“Esc 开始退场 → 原生点击确认删除 → busy → IndexedDB abort”：两层弹层恢复可见，失败提示和删除重试可见，失败后连续两次 Esc 依次关闭确认框和编辑框。完整 acceptance 独立复跑中的 pending-delete-escape 场景验证 busy 期间 Esc 不关闭弹层。本人还验证 native history-back 启动退场后接纳保存、abort 后弹层及 history 占位仍有效，下一次 native history-back 能关闭弹层。

在上述限定范围内未发现其它消费者或 history/弹层栈的剩余问题。浏览器证据只覆盖本机 loopback 的实际组件、repo、原生 IndexedDB 和 Toast 路径；没有挂载完整 App，也不将此结论扩展为云端、目标真机或整个项目的验收。审查未修改这两个源码文件及保留的原始 RED。
