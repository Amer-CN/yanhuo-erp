# iPhone 同步游标兼容修复

目标：用户的 iPhone 桌面 PWA 可以显示订单和库存，但同步报 `UnknownError: Unable to open cursor`。保留现有本机账本，为匹配的已知 Safari 游标故障提供最小兼容修复。

调查：`lookupMissingParents` 每次拉取页（包括空页）都对 `remotePendingLines.orderId` 调用 `uniqueKeys()`。Dexie 上游问题 https://github.com/dexie/Dexie.js/issues/1052 记录了相同错误及 Safari 的 unique key cursor 问题。尚未读取用户手机堆栈，不能把该路径判定为真机唯一根因。

## 方案

采用 `remotePendingLines.toArray()` 读取对象存储，向现有候选 `Set<string>` 加入各行 `orderId`。后续排序、去重、每轮最多 100 个父单、每请求 50 个、轮转、事务和水位规则均沿用。普通空表查询走 getAll，避开索引 unique key cursor；待决表已有 10000 行容量上限。

仅对错误做重试仍会重复相同游标请求；仅为空表加判断不能覆盖非空表及状态变化；因此选择直接替换这一处只读查询。此方案为维护者实现选择，无新增产品功能。

## 约束与验收

- 不更改 schema，不清库、不清队列、不改同步配置，不吞真实存储错误。
- 测试仅使用 fake-indexeddb 和本机 fake HTTP；默认 `yh-sync-disabled=1`，不得访问真实账本。
- 对待决索引 unique cursor 注入相同 UnknownError，空表同步仍能完成、业务数据保留。
- 非空待决含重复父单且云端父单落在水位之前时，仍按父单补查并原子接回全部明细。
- 普通对象存储读取失败时如实拒绝，不推进本页水位或上次同步时间。
- 本地通过不代表目标 iPhone 已验证。初始只交付本地候选；用户于 2026-12-11 明确授权推送并部署本修复，按原 main 部署门禁发布前端。仍不执行生产 SQL、不写真实账本；线上发布结果与目标 iPhone 验收分别记录。
