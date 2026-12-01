# rc.27 候选版

## 切换服务器与会话恢复

快捷配置以当前 DSH profile、服务器地址和端口、认证方式及账号确定身份。切换时先保存离开身份的会话指向，再切换当前配置。之后切回该身份会选用最近的会话，包括手动新建过的会话。角色设置、能力预设及已有笔记沿用该身份的数据。切换表单只传递身份和本次主动修改的字段，避免把当前角色的设置带入另一个角色。

升级后的首次切换会迁移当前生效的会话指向。升级前已经丢失的指向需要根据原会话 ID 恢复，旧会话原件仍保留在 DSH 的会话存储。主动新建会话仍会分开对话记录。同一身份的游戏笔记继续通过共享核心按需读写。[快速接入](quick-start.md)

## DSH 兼容

候选保留原先的 DSH 兼容范围，并显式面向官方 npm `latest` 的 `0.2.2-rc.5` 和 `alpha` 的 `0.2.3-alpha.3`。Alpha 使用其发行版要求的 Node.js 版本。插件在新工具目录中读取当前作用域的工具，并继续限制 Agent 对主人长期目标的写入。Windows Desktop 使用自身打包的主程序和共享界面入口。[官方 rc.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5) · [官方 alpha.3](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3)
