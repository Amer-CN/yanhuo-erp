## Task 5: UI 草稿身份和提交动作模型

**Files:**
- Create: `formal/tla/DraftLifecycle.tla` + configs
- Create: `formal/tla/UiSubmit.tla` + configs
- Create: `tests/recordDraft.test.ts`（当前没有专用草稿逻辑单测）
- Test: `tests/session.test.ts`; browser-reachable UI states use existing `scripts/e2e-opening-stock.py` patterns or a narrowly scoped `scripts/e2e-state-machine-draft.py` only if no existing script can prove the transition
- Modify: 经确认后 `src/ui/recordDraft.ts`, `src/ui/useRecordDraft.ts`, `src/ui/RecordEditor.tsx`, `src/ui/AppShell.tsx`, `src/App.tsx`, `src/ui/CloseSessionFlow.tsx`, `src/ui/pages/PurchasePage.tsx`, `src/ui/pages/StockPage.tsx`

**Interfaces:**
- Consumes：Task 1 runner 和 repo mutator contract。
- Produces：`mode ∈ {new,edit,patch}`、`targetId`、`draftTargetId`、`dirty`、`valid`、`saving`、`persistedDraft` 的生命周期动作。

- [ ] **Step 1: 建模草稿恢复、目标切换、gift/amount/quantity 与持久化**

  范围包括 new/edit/patch key、session/order identity、load/flush/discard/recovery draft。检查保存不会把 A 场草稿写入 B 场；gift toggle、未完成输入、flush debounce 和卸载交错不丢数据/不改用户确认过的数量金额。

- [ ] **Step 2: 建模双击/多个挂载实例触发的保存**

  两个 submit action 可在 React state rerender 前发生；检查一份用户动作最多创建一条新 order/batch，或明确把“UI 防抖”与“仓库幂等”责任分离并通过测试锁定。

- [ ] **Step 3: 将清单 G-13/G-14/G-16 等候选分别转成 TS/浏览器反例**

  只修复实际可达并违背已确认产品语义的情况。产品允许的跨日 session merge、负库存、价格手改、同步前离线保存必须作为合法转移，不得错误禁用。

- [ ] **Step 4: 运行 draft/UI focused tests + TLC configs；对真机尺寸浏览器 flows 运行 Playwright**

