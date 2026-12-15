# rc.40 更新和兼容性

[安装与升级](../README-INSTALL.md) · [启动、暂停与结束](managed-minecraft.md) · [角色与模型](harness2.md) · [持续运行](continuous-autonomy.md)

## 玩家怎样升级

先停止游戏，在「版本更新」选择「包含预览版」，保存后点击「检查更新」。确认显示的是 `v0.3.0-rc.40`，选择安装。按面板提示重启 DSH，检查插件版本、服务器资料包、账号、原会话和当前目标，再启动游戏。不要把不同账号的记忆目录合并。

使用 rc.39 或更早版本时，GitHub API 限流可能导致找不到更新。可按[安装说明](../README-INSTALL.md)校验并选择本地一体包。从 rc.40 起，预览通道遇到明确限流、临时网络故障或网关超时时，会再查本仓库的公开发布页。必须有相符的版本、归档和 SHA-256 文件。普通权限错误、稳定通道和其他仓库不使用这个回退。

## 持续运行有什么变化

- 只在原会话、目标和身体仍有效时，允许新鲜的受伤或正式队伍信号提前结束空转休整。暂停、断线、在途、未知回执和已结束的有限任务不会因此恢复。
- DSH 核对当前模型请求实际列出的游戏工具。模型从历史记住了本步未提供的工具时，提交前会被拒绝。身体和服务器的实时检查继续生效。
- 核心给出附近干岸时，宿主可以展示该候选点。上岸需验证原动作、落地和离水。候选坐标本身不代表能到达。
- 千灯纪核对本人邀请、在线队伍和试炼状态。若前一项已明确返回且 SDK 已更新现场，可以在同一轮内读取下一项。缺魔力会显示阻塞原因。旧落点只供定位，参赛需另验。伙伴字段采用 [World 的显示实现](https://github.com/jcs130/cortico-world-qiandengji/blob/c9d792539580fcbbf2ab59cb6b3c6dac932e9e8e/integrations/qiandengji/engine/companion-view.ts)，保留原操作 ID 和对话。

## 能力边界和维护

公开包使用 `agent-mc-world@0.5.7-rc.160-preview.357` 和可选的 `agent-mc-qiandengji@0.5.0-rc.50-preview.110`。普通服选择 `none`。公开核心缺少原生发送前校验时，组队适配器只能读取本人的状态。带完整校验接口的联调核心才会提供一次性出发或加入选项。未启用新版身体和自主接口时，按[兼容性说明](release-rc39.md)使用已安装核心支持的能力。

维护者在单独的 GitHub 检出目录使用 Node.js 24 和 npm 10 运行下列命令。

```sh
npm ci --ignore-scripts
npm run core:sync
npm run release:verified -- ../release-rc40
```

`core:sync` 读取[上游发布清单](https://github.com/jcs130/cortico-world-qiandengji/blob/main/vendor/core-source.json)，默认只报告变化。`release:verified` 在临时目录同步支持的核心版本并验证摘要、两种安装路径、Viewer 和资料包。只有全部通过才输出归档。维护者可用 `npm run core:sync -- --apply` 写回兼容版本，随后检查变更并重建。运行中的角色不会在后台换包。
