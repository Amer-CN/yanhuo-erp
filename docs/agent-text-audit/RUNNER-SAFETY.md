# 确认性实验运行边界复核

**结论：**本次未启动v2确认性A/B/C agent复现；原因是当前 CodeBuddy CLI 无可用的文件路径OS沙箱。不得把v1 pilot或v2 helper tests表述为确认性实验结果。

## 证据

1. 当前 CodeBuddy CLI 对 `--path-policy strict` 返回 `unknown option '--path-policy'`，因此该 flag 不可提供文件路径隔离。
2. 在系统临时目录中，创建自己的 `repo/` 与 sibling `outside/` 并放置无敏感值的随机文本文件；使用 `--permission-mode auto`、MCP空配置和只提供 Read/Write/Edit/Glob/Grep 的临时 CodeBuddy invocation。模型可通过 Read 读取 sibling 文件，且 Write 成功创建 sibling 文件。随后删除整个临时目录。该测试只触及助手自己创建的临时文件，不访问项目外真实用户数据。
3. 本机没有 Docker/Podman；`wsl.exe --list --quiet` 返回“WSL 未安装 Linux”。`codebuddy sandbox list` 显示无已创建沙箱；`E2B_API_KEY`/`E2B_API_URL`均未设置，`CODEBUDDY_IS_SANDBOX`也未设置。CLI虽然列出 `--sandbox container|E2B URL`，但当前运行时无任何可供使用的隔离后端。
4. 限定`--tools`不会从CLI静态注册目录中移除其他工具；本地小型probe中`--disallowedTools`阻止了Bash调用，但不替代文件路径隔离。`--setting-sources none`的probe仍把memory system reminder注入初始消息；确认性parser会对此标INVALID，不能宣称全局user memory已关闭。

## 影响

确认性runner的文本快照、隐藏探针、评分逻辑和JSON工具轨迹测试已写好，但当前机器上启用它会给模型提供能够越出临时项目读写的文件工具；即使没有Shell/网络工具，仍无法证明不会访问真实账本副本、用户配置或其他workspace内容。由于预注册规定安全边界不得以提示词代替执行隔离，本次应停在runner自测，不运行9次确认性实验。

## 继续条件

只有在提供有OS级路径边界的执行环境（例如可验证挂载范围、只读基线与单一可写worktree，并在网络层阻断外连的容器/VM）后，才运行`PREREGISTRATION-V2.md`里的9次实验。若运行环境始终不具备此条件，报告保留为不完整的可复现设计与探索性pilot；不依据pilot删除历史文档或残余判断规则。
