# C5 商品操作共用门禁

用户已选择：保存/停用/删除共用单次操作门禁，等待时禁止关闭与重复操作，失败原表单和输入保留可重试；used delete仍只归档并保留此前已保存字段。此文记录该已批准选择，不重新要求产品裁定。

- ProductsPage 用同步ref统一接纳save/archive/delete；React busy状态负责可见disabled。New、列表编辑入口和全部mutation入口均受门禁。
- ProductFormModal接受父层busy，连同自身saving决定保存按钮、关闭/遮罩/Escape/history是否可用；字段冻结以保留本次已接受输入。
- Delete confirm的busy保持原有非可关闭，底层编辑表单同时busy；关闭延迟callback也核验门禁，避免过时关闭。
- 失败沿用原有表单inline error/archive error toast/delete inline error，finally释放同一门禁。无排队、后台dismiss、新失败存储或repo业务语义变化。
- 原生IDB锁21场景验收：16门禁+4真实abort/retry+1有流水顺序归档。原始RED有16失败/68失败检查；修复后相同脚本须全部通过。
