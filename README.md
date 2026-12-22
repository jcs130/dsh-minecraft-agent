# DSH Minecraft Agent

**[0.3.0-rc.42 GitHub 预发布](https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.42)** · [下载一体包](https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.42/jcs130-dsh-minecraft-agent-0.3.0-rc.42.tgz) · [SHA-256](https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.42/jcs130-dsh-minecraft-agent-0.3.0-rc.42.tgz.sha256)

Node.js 24。直连与托管均使用 `agent-mc-world@0.5.7-rc.160-preview.357`，内含 Viewer 和 Web Console。升级前先停止游戏。rc.37 及之后的版本在「版本更新」中检查预发布更新，rc.34 至 rc.36 的入口在「DSH 插件」。遇到 GitHub API 限流时可以[直接安装一体包](README-INSTALL.md)。npm 仍为旧版。参见[模型与 Harness² 配置](docs/harness2.md)和[核心适配和验收范围](docs/release-rc42.md)。

## 开始游戏

以下默认玩法从 rc.38 起生效。rc.37 及更早版本升级后保留现有账号的选择。

1. 在 DSH 选好主模型，打开侧栏 **Minecraft → 连接与目标**，填服务器地址、登录方式和游戏账号。新账号默认选择「自主游玩」，启用完整工具、持续运行和空闲唤醒。
2. 点 **保存并开始游戏**，等到显示 **游戏已连接**，角色会根据现有进度主动行动，无需每轮输入。只想先填资料就点 **仅保存配置**。
3. 暂离时在游戏面板断开连接，回来再连接。要退出，请点 **结束游戏 → 确认结束**。只关页面不会下线。
4. 下次用同一服务器和账号点 **开始游戏**，即可沿用原会话。想从头聊，可勾选 **新建会话**，原角色卡和服务器笔记都保留。

普通服默认自主生存，逐步准备进入末地、击败末影龙并安全返回。千灯纪默认推进 RPG 任务，培养技能，与同伴社交探索。自动识别仅匹配 micro.kangqiang.site 的 25702 端口，别名可手动选资料包。服务器聊天与角色名不会切换玩法。使用「自定义目标」可执行单次任务。「不新建目标」保留已有会话。高级配置可设置 `playStyle` 为 `server` 使用同一预设。安装或仅保存不会自动入服。

换服也能沿用同一张[角色卡](docs/character-cards.md)。卡里保存人设、皮肤和长期记忆，支持导入导出及 SillyTavern V1/V2/V3 角色卡。分享前请检查私人记忆。

**版本更新** 里可随时检查更新。安装前先结束游戏，按提示重启 DSH。详见 [Desktop 操作说明](docs/desktop.md)。

**持续运行需要明确开启。** 新建配置默认使用有限预算。勾选连接页的「持续自主运行」或显式设置 `autonomy.mode` 为 `continuous` 后，原目标可跨 40 轮窗口继续运行。已保存的持续运行设置保留，主人手动暂停或断开仍然有效。见[持续运行说明](docs/continuous-autonomy.md)。

## 历史版本记录

**rc.26** 使用核心 `0.5.7-rc.153` 与可选千灯纪包 `0.5.0-rc.49`，打包已合入主干的原生回执、任务恢复、历史读取取消，以及旅途中的缺粮观察和决策信号。人格、模型、个人记忆和持续目标继续由 DSH 持有；发行不启动或重载现役角色。下方旧候选及 rc.24 验收是历史记录；本次分发状态见[发布记录](docs/registry-release.md)。

**2026-11-01 本地候选更新**：共享核心补齐长途移动中的缺粮观察与有实际位移的旅途决策机会；单独的普通聊天可以在赶路时发出。食物仍通过原执行器安全插入并续程，宿主不复制另一套自动进食或运动循环。候选未发布到 npm。

**2026-10-28 开发更新** 增加了「持续自主运行」，当时的版本默认启用。共享核心 rc.115 候选同步上游并修复第一人称空洞、原版皮肤及护甲预览，当时的正式依赖仍为 rc.99。

[2026-10-28 验收记录](docs/autonomy-viewer-20261028.md)保留当时的安装版本与验证范围。

**[0.3.0-rc.24](https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.24) 历史版本已发布到 [npm](https://www.npmjs.com/package/@jcs130/dsh-minecraft-agent)**，精确依赖核心 **0.5.7-rc.99** 和可选千灯纪 **0.5.0-rc.24**。核心只读查询可与导航并行，批量消息读回、纠错和记忆去重保留原任务及证据语义。

两版未修改官方 DSH **0.2.1-rc.2 / rc.3** 均通过默认 pnpm 公开 registry 安装、主进程／Worker、**38 个 MCP 工具**和真实本地知识库查询；两版各 154 项通过、1 项可选跳过。匿名下载与已验收归档字节一致，见[npm 分发验收](docs/npm-publish-rc24.json)及[本版说明](docs/release-rc24.md)。

没有精确预制材质时仍自动显示兼容画面；普通用户无需手工准备资源。现役角色不因发布重载，原生 Desktop 窗口与真实长期玩法分别验收。旧版 rc.22 及各阶段证据保留，包内候选状态为构建时快照。

新增 [MineDojo 本地知识库配置与检查](docs/minedojo-knowledge.md)：Agent 通过核心 `mc_knowledge` 发现资料源、检索摘要并分页读取，结合当前状态和实际回执决策。先显式准备索引；CPU 词元向量属于词面检索，不冒充神经语义模型。语料、SQLite 和派生向量不随包分发。

包含[配置目标恢复与独立新会话](docs/goal-session-reset.md)、[生存攻略和步骤](docs/survival-decision.md)、[跨版本画面、原版玩家皮肤、公屏与特效开关](docs/viewer-resources-chat.md)。保留游戏旁的 DSH 原生推理／回答／工具会话、指标和实验室。

[角色、皮肤与服务器笔记](docs/character-notebook.md)可配置三个人格预设，矿透默认关闭；用户和 Agent 共用按服务器、账号与维度隔离的轻量笔记与离线检索。安装后复用 DSH 模型，从 Minecraft 侧栏填服务器和角色即可连接；协议默认 auto，普通服务器无需密码。安装本身不连接游戏或启动模型。

见[安装](README-INSTALL.md)和[发布记录](docs/registry-release.md)。npm 与 GitHub 保持原验收归档字节，包内 publication 是构建时快照；当前分发以主干文档及 Release 新增验收附件为准。

## 实时观战

同一个 Agent 的游戏连接可以展示第一人称、第三人称和 3D 观战画面，实时查看移动、战斗和环境变化。画面内可开关信息层、调整观察镜头；DSH 面板还可把游戏与原生推理、回答和工具记录并排展示。

![共享核心实际线上 3D 观战：地下城战斗，简洁模式](docs/screenshots/live-spectator-20261026.jpg)

上图和下图拍摄于 2026-10-26，来自本插件复用的 **Agent MC World 共享核心线上观战**，不是生成图片或 DSH 桌面窗口。这里展示了服务器自定义地下城；技能和角色外观取决于服务器包及外观资源，不代表所有原版服务器都有这些能力。

![实时观战信息层：角色、地图、技能与动作来源](docs/screenshots/live-spectator-hud-20261026.jpg)

![DSH 内嵌游戏画面与原生决策会话](docs/screenshots/game-and-reasoning.png)

第三张是已留证的 DSH Web 集成测试截图：游戏与决策并排，右侧明确标注离线 UI 测试数据，用于展示布局，不冒充真实模型思考或桌面端实测。完整来源见[截图说明](docs/screenshots/README.md)。市场通过根目录 `screenshots.json` 按上述观战优先的顺序读取图片；[市场入口与审核状态](docs/marketplaces.md)单独记录。

## 核心归属

`agent-mc-world` 的唯一源码在 [minecraft-ai-friend/packages/agent-mc-world](https://github.com/jcs130/minecraft-ai-friend/tree/main/packages/agent-mc-world)。本插件直接依赖其版本化安装包；构建无需 Cortico World 源码。核心升级先用候选包通过宿主测试，再独立切换部署。

普通连接使用 Mineflayer。宿主开发者可通过[身体接入与托管验收](docs/body-adapter.md)了解如何注入单个 Numen 或伙伴适配器、提交验收条件，并按原任务 ID 查询回执。

## 当前版本

GitHub 预发布一体包为 **0.3.0-rc.42**，核心为 **0.5.7-rc.160-preview.357**。可选千灯纪包为 **0.5.0-rc.50-preview.110**。普通服务器选择 `none`。本次未更新 npm 和市场索引。

新增可选的 [Harness² 练习接入](docs/harness2.md)，复用 DSH 内置模型路由；默认关闭。显式配置后通过 mc_practice 比较原版、候选及留出场景，结果进入核心的方法库和现有游戏记忆，不自动采用或恢复线上 Agent。

没有 Cortico/N.E.K.O 依赖，不迁入其他角色的人格或记忆。安装本插件不会自动连接。旧 0.1.x 身体只保留在源码及迁移资料，不进入默认构建或发行包。

## 配置

- 使用 Node.js 24。插件沿用 DSH 所选的默认模型，无需另填模型密钥或手写 JSON。
- 协议默认 `auto`，交给 Mineflayer 识别服务器，也可显式指定 1.21.11 等受支持版本；正版首次连接需微软授权。已有登录服账号可在可选设置填 `/login` 密码，插件不自动注册账号。千灯纪邀请身份请沿用[专用接入流程](docs/qiandengji-invitation.md)，不能绕过激活直接建号。
- 首次配置保存在当前 DSH profile 的私有目录。不同服务器和账号分别保存数据与会话。确认结束游戏会停止自主行动并保留目标、会话与记忆，重启 DSH 后仍保持停止。
- 高级部署仍可将 mc-harness 的 configFile 指向私有 JSON，显式设置 enabled、name、dataDir、personaFile、DSH provider/model、contextTokens/maxTokens、minecraft.host/port/username。该路径不受首次配置覆盖。
- `reasoningEffort` 显式传给 DSH 的创建与恢复入口；`off` 表示本轮关闭思考，其他等级以 provider 声明为准。未配置时沿用 DSH 的选择，不暗中降低模型质量。
- [攻略续读与短反思](docs/read-progress.md)：支持新核心时完整正文可分页续读；重复只读证据可触发现有请求的一次短思考，保留日常无思考与原输出预算。
- serverPack 默认 none；千灯纪选择 qiandengji。以当前服务端回执作为事实来源。
- 首次接入自动分配本机端口；高级配置使用 consolePort 和 minecraft.viewerPort。DSH 的 Minecraft 页面组合共享游戏面板和 **DSH 原生会话组件**，可切换游戏 + 决策、只看游戏、只看决策。实际推理默认折叠；模型未返回时不补写。侧栏输入直接进入该身体的原会话，不创建另一个 Agent；会话标签复用宿主已有输入框。/#experiments 可直达共享实验页，/metrics 仍可独立打开。
- 可用 startPaused 设置首次启动暂不连接；之后操作员的连接/断开选择保存在 dataDir/connection-state.json，重启沿用。暂停期间保留会话、目标和记忆，连接后才恢复目标及待投递的操作员指令。
- minecraft.hostDecisions.combat 显式设置 enabled、endpoint、model、mode、timeoutMs、minIntervalMs、maxAgeMs。快决策状态、候选与驱动来自共享核心，可选服务器包仅转出同一契约；默认关闭，不探测地址。模型不可用时保留核心的规则控制。
- 上下文预算：首次配置读取 DSH 所选模型的上下文元数据；不可用时回退 131072。高级配置可显式设 contextTokens。压缩在 `contextTokens × compaction.triggerRatio`（默认 0.55）时触发；旧的 `compaction.thresholdRatio` 若越过预算会在启动时报错。超预算请求先压缩再重试，仍超出则道别并下线。
- 省上下文：`*_script` 默认保留，用于按需发现共享工作/移动脚本和自己的方法库；可用 `tools.exclude` 显式关闭。默认 `tools.profile: "lean"` 隐藏少用工具（蓝图、铁路、摄影、战术等，可用 `tools.include` 单独加回或 `profile: "full"` 全开），工具说明压缩到 `tools.descriptionChars`（默认 300 字），参数细节用 `*_tool_help` 按需查；每步事件快照只保留最近 `context.events`（默认 10）条，回执给模型时截到 `context.receiptChars`（默认 1500 字），完整内容仍在会话日志。`node scripts/measure-context.mjs qiandengji 人设.md` 可测固定提示大小。
- 连续 6 次只走动或张望且停在约 24 格范围内时，宿主提示模型调整方案。纯蹲下、跳跃等控制请求不会自动重置无进展计数。有限模式应用累计 `maxGoalCalls`（默认 80，设 0 关闭）。持续模式到 12 次无进展时先休整，再重新观察并调整，单个回合默认 30 步后在安全边界让出控制并继续同一目标。已完成目标的旧回执不再唤醒，退出道别结果写在 status.json 的 `goodbye`。
- 补给提示：饥饿低于 `survival.foodThreshold`（默认15，设0关闭）时提醒结合现场危险安排进食，不禁止战斗或移动。合成顺序与库存确认继续由核心处理；`mc_do` 入队不是合成完成，宿主不会依据同一份旧背包再设一层合成锁。完成与失败依据原任务身份和原生终态核对。
- 唤醒：默认把普通公屏、私聊、点名、危险和连接变化交给 Agent 判断是否回应；不要求每条聊天都回复。目标进行中另加本身任务回执。自发聊天、系统提示和状态倒计时不因此唤醒。配置面板或 `wake.publicChat:false` 可关闭普通公屏；`wake.on` 可覆盖类别。
- 持续模式下，`*_goal done` 只结束游戏内阶段，DSH 长期目标由主人控制。连续 `noopRoundLimit`（默认 3）轮无动作会短暂休整，随后在安全边界恢复。40 轮是可延长的原生窗口，累计轮数不清零。有限模式下，游戏目标结案也可结束会话目标。选择「不新建目标」时首次连接等待指令。
- 聊天：默认公屏，可写 `@玩家名`；`chat.maxPublicLines` 默认 0（不限制累计总句数），`chat.minIntervalMs` 默认 5000。用户仍可显式设置上限。私聊优先原版 `/tell`，结果未知不自动转公屏。配置 `chat.goodbye` 时保留下线道别及 `status.json` 回执。
- API key 由 DSH provider 环境变量提供，游戏密码按服务器及用户名独立配置；不要写入人格、聊天或仓库。

官方 DeepSeek 云端的显式无思考配置见 [provider 示例](examples/harness/deepseek.patch.yml) 和 [Agent 示例](examples/harness/agent.json)。示例安装时不启用，须先填自己的路径、账号与预算。完整说明见 [迁移指南](docs/harness-migration.md)，旧版说明见 [0.1.x 文档](docs/legacy-0.1.md)。

### 空闲唤醒与输出截断恢复

以下配置适用于包含 `recoverMaxTokens` 的分支构建。快速设置的「自主游玩」开启持续运行和空闲唤醒，「自定义目标」默认使用有限任务。单独开启空闲提示不会授予持续运行权限。**输出截断恢复默认关闭，仅通过高级配置启用。** 在已有的 `mc-harness.configFile` 私有 JSON 顶层合并以下字段，沿用原来的账号、会话、模型和主人授权的目标。示例目标请按实际授权替换。

```json
{
  "enabled": true,
  "goal": "在获准的区域内探索，按实际观察记录地标。",
  "autonomy": { "mode": "continuous" },
  "autonomousWake": true,
  "recoverMaxTokens": true
}
```

保存后让原插件实例正常停止，再用同一 `dataDir` 和 `sessionKey` 重新加载。已持久化的活动目标不会被配置文件中的新文本替换。需要换目标时，先在 DSH 原生目标控制中修改，并核对配置与当前目标一致。手动断开后需显式连接。

- **空闲提示**沿用 DSH 原生目标驱动和 SDK 事件轮询。默认空闲 90 秒后提示一次，再等 180 秒最多重试一次。真实事件和已有工作优先。详见[持续目标与本机服务](docs/local-autonomy.md)。
- **截断恢复**仅处理本次运行中以 `max-tokens` 结束、且由原生驱动解除自动运行的回合。原目标回合和空闲提示回合都支持第一步截断。原目标回合在多次只读查询后输出截断也可恢复，前提是之前每一步只有一个请求，工具提议、调用、核心只读凭据和 DSH 成功回执逐一匹配。核心标记查询结果重复且没有新信息时，插件可提前结束该轮，交还原生目标驱动。
- **恢复窗口**从回合结束计时。冷却 30 秒，超过 60 秒失效。每次挂载最多尝试一次，保存会话失败也会消耗这次机会。可在 `wake.autonomous.maxTokens` 查看状态、尝试次数、已确认只读次数及因重复查询让出的回合数。
- **暂停和在途工作优先。** 插件只在同一独立会话、同一目标及修订、同一身体运行代次、连接就绪且空闲时恢复。人工输入、并行或未确认的工具调用、写入、切换世界后的旧查询、手动暂停、取消和待交付的托管任务都会阻止恢复。重启前的停顿不会触发此机制。恢复只交由 DSH 安排下一轮，不重发原动作。

排查时查看 `status.json` 中的 `lifecycle.lastTurn.reason`、`lifecycle.continuation` 和 `wake.autonomous.maxTokens`。其中 `cooldown` 可查 `nextAt`，`resumed` 表示已恢复原生目标，`ineligible`、`cancelled`、`exhausted` 或 `failed` 需核查会话和原任务 ID 回执。确认游戏进度时查终态与现场证据。若该字段缺失，先核实加载的构建和配置。上下文压缩失败导致的 `context-budget` 下线由独立的上下文保护处理。

## 开发

精确依赖已公开，开发使用 `npm ci`、`npm run build`、`npm test`。锁文件固定核心与可选资料包的 GitHub Release 地址及归档完整性。构建生成薄适配器及 DSH 浏览器入口；通用页面、渲染和控制由核心消费的 mc-visual-console 提供。回归包括真实 DSH Session API、模型请求与取消、回合、动作归因、会话面板绑定、暂停持久化、原始官方 DSH 主进程/Worker 加载，以及旧版修复工具的回滚。`MC_DSH_PROFILE` 可将 stock fixture 指向隔离的真实安装 profile，`DSH_RUNTIME` 用于其他宿主 API 测试的外置安装。

主模型工具动作携带真实 session/turn/step 的 `system2` 归因；不把规则动作或影子建议冒充学习策略采用。状态文件显示实际安装的核心和适配器版本、请求的思考等级；流耗时与首字延迟不等于引擎执行耗时。

MIT。data/transmigrators 中鸣人、桐人是第三方虚构角色的演示人格；不附带第三方 YSM 模型。
