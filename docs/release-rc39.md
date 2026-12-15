# rc.39 核心适配与验收

[安装和升级](../README-INSTALL.md) · [连接和托管任务](managed-minecraft.md) · [持续自主运行](continuous-autonomy.md) · [模型设置](harness2.md)

## 用户需要知道的变化

* 直连和托管使用同一版 `agent-mc-world@0.5.7-rc.160-preview.357`，两条路径都校验 Viewer。普通服保留通关末地的默认目标。千灯纪需要选择专用资料包，已有角色保留原目标。
* 切回原会话时先核对同一身份、目标和身体状态。暂停、断线、原动作在途或结果未知时不会另起一个执行者。有原操作 ID 时先查原回执。选择持续运行后，阶段完成可以继续选择下一件事。有限任务仍按原预算停止。
* 千灯纪把本人任务、队伍与试炼状态分别交给模型。聊天、口头邀约和伙伴回应不能证明玩家占位、到台或入场。用户的主线和自主判断始终保留。
* 这套预发布包以 GitHub 为更新来源。先结束游戏并选择「包含预览版」，再检查更新。更新后在连接页核对版本、当前角色、资料包和目标。切换角色前确认记忆归属。

## 哪些能力取决于上游

| 项目 | 本次公开包 | 支持新版接口的联调核心 |
| --- | --- | --- |
| 规划和恢复 | 复用 SDK 暴露的规划、回执和单会话续接接口 | 优先使用 SDK 的自主会话和空闲策略，避免重复决策 |
| 同伴选择 | `preview.357` 缺少 `companionTurn`，不会强制启用 | 有接口且已配置同伴时才消费提示 |
| 正式队伍 | 千灯纪资料包下可读本人邀请和名单，缺少命令准入接口时本适配器不发组队写操作 | 仅在有正式邀请、本人状态和即时核验时呈现可选操作，凭据失效或结果未知不重发 |
| 多身体测试 | 以已装 SDK 的公开导出为准 | 另用支持注入的 SDK 测试三种身体的同 ID 和跨世界回执，不能当成实服同场证明 |

公开包锁定可下载的 SDK。现场联调分支和本机模型配置不会进入一体包。恢复、任务证据、行为选择继续由 MC 核心负责。千灯纪旧版名单读取器取自[上游实现](https://github.com/jcs130/cortico-world-qiandengji/blob/84e1c61a5370953dd9ca43fa1d68a1c0cb47546d/integrations/qiandengji/engine/cooperation.ts)，在有正式 `party.status` 时使用上游查询，保留独立的本人邀请查询。

DSH 模型看到的千灯纪工具为 `mymc_companions`，字段为 `companionId`，人数为 `presentCompanions`。旧资料包由显示层使用[同一套字段转换](https://github.com/jcs130/cortico-world-qiandengji/blob/84e1c61a5370953dd9ca43fa1d68a1c0cb47546d/integrations/qiandengji/engine/companion-view.ts)。既有操作按原请求号查询，不能换入口重发。新版资料包原生提供该工具时沿用原生声明。

## 核心更新与隔离验收

在独立目录检出插件，使用 Node.js 24 和 npm 10。公开 SDK 的 SHA-256 为 `21a4950bdb364f19f8746969c345084201d8efda5c3e8a9fdbea283de7a67302`。

```sh
npm ci --ignore-scripts
npm run core:sync
npm run release:verified -- ../release-rc39
```

第一条更新检查读取[上游清单](https://github.com/jcs130/cortico-world-qiandengji/blob/main/vendor/core-source.json)，只报告变化。构建命令将候选依赖和托管固定版本同步到隔离目录，校验下载来源、版本、两种摘要和 Viewer，执行干净安装、构建、测试、托管打包，再把一体包安装到新的测试 profile。验证插件版本、两套 SDK、资料包使用的核心和两套 Viewer 后，才向空输出目录写出 `.tgz` 和 `.tgz.sha256`。该命令不会更新运行中的角色或发布到 GitHub。

维护者要把验证过的固定版本写回源码时，使用 `npm run core:sync -- --apply`，随后重新安装、构建并检查变更。重现指定提交时，两条命令都可传入 `--source <core-source.json> --archive <SDK.tgz>`。跨版本线、回退、同版不同摘要、依赖或必需接口不兼容时应先检查上游差异。请勿把私有联调包改名充作公开发布包。
