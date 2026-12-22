# DSH Minecraft Agent 0.3.0-rc.42

## 安装和升级

使用 Node.js 24。先停止 Minecraft 游戏，在插件设置的「版本更新」中选择「包含预览版」并保存。点「检查更新」，确认版本为 `v0.3.0-rc.42` 后点「立即更新」。按提示重启 DSH。旧版入口及本地安装步骤见[安装指南](../README-INSTALL.md)。手动下载时，请将一体包的 SHA-256 与同一发布页的同名 `.tgz.sha256` 文件核对。

## 连续游玩

- 模型输出截断后，宿主核对原目标、执行代次、暂停状态和在途动作。只在当前目标仍然有效且宿主空闲时才尝试续接。一次性任务不会自动转为持续模式。
- 对模型连接中断的恢复需在连续模式下启用自主唤醒并显式设置 `recoverModelTransport: true`。收到原步行任务的终态后按原目标复核。回执未知时不重发动作。
- 宿主保留未完成的目标与协作意图，区分队伍查询和会改变状态的操作。邀请与到场分别核验。

## 核心兼容范围

直连和托管路径均使用 `agent-mc-world@0.5.7-rc.160-preview.357`，内含 Viewer 和 Web Console。可选千灯纪资料包为 `agent-mc-qiandengji@0.5.0-rc.50-preview.110`。普通服务器选择 `none`。

DSH 按核心提供的接口启用相应功能。当核心提供 `admissionReview` 和 `stationaryArrival` 时，宿主会核对委托凭据和原地到达反馈。复核无需开启随机闲逛。当核心提供 `publishAgentActivity` 时，Viewer 可显示本轮处理、受阻、结束等状态。该通道只传阶段信息，不传提示词、工具参数或模型回答。旧版核心缺少相应接口时跳过。

## 维护者验证

在 Node.js 24 下运行 `npm ci --ignore-scripts`，然后执行 `npm run release:verified -- ../release-rc42`。使用仓库外的空目录。脚本会校验公开核心、构建插件、运行回归，并在空白配置中安装和核对一体包。测试其他 SDK 与资料包的组合时，按[双包验证说明](release-rc41.md)运行 `npm run test:pair`，正式依赖保持原版本。

此版本通过 GitHub 预发布分发，npm 和市场索引保持原版本。
