# DSH Desktop 与实验室

插件的 npm 公开版本为 **0.3.0-rc.26**，精确依赖核心 **0.5.7-rc.153**。本文也适用于从本地归档安装的 **0.3.0-rc.28** 托管候选。Mineflayer 默认自动协商协议。网页缺少对应版本的预制材质时会显示兼容画面，侧栏保留 DSH 原生推理、工具和回答。[npm 入口](https://www.npmjs.com/package/@jcs130/dsh-minecraft-agent)

DeepSeek Harness 官方 Windows 安装器的当前版本为 **0.2.2-rc.5**，内置 Node.js 24.21.0 和 pnpm 11.28.5。Desktop 通过 Electron 的 `dsh-app://app` 加载共用 Web 客户端，插件沿用 `web` 客户端入口。桌面程序、Web 命令行和插件有各自的版本号，Desktop 的插件依赖和 profile 锁文件由桌面程序管理。[DeepSeek 官方下载](https://www.deepseek.com/harness/) · [Desktop 更新清单](https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml)

## 安装

在 **Desktop 应用内 → 插件 → 添加插件** 输入：

```text
@jcs130/dsh-minecraft-agent@0.3.0-rc.26
```

公开发行安装源可选择 `https://registry.npmjs.org`。测试候选时，在同一输入框填写本地归档，例如

```text
file:D:/test/jcs130-dsh-minecraft-agent-0.3.0-rc.28.tgz
```

安装完成后按「立即启用」，再从侧栏打开 Minecraft。发行包包含已构建的客户端和宿主适配器，身体与可视化由锁定的 Minecraft 核心提供。

需要后台托管任务时，安装含托管核心的插件归档，然后在 Minecraft 的「连接」页勾选「启用托管任务」。同一窗口沿用该角色和 DSH 模型配置。[托管任务接入](managed-minecraft.md)

安装后，侧栏 Minecraft 提供首次接入表单：复用 DSH 默认模型，填写服务器与账号，再显式保存并连接。普通离线服无需密码；正版走微软授权；仅登录服需要可选 `/login` 密码。端口和数据目录由插件分配，同账号保留原会话。游戏与决策并排，推理和工具使用 DSH 原生组件，可切换只看游戏。详见[快速接入](quick-start.md)。

高级部署仍可设置 mc-harness 的 `configFile` 为私有 Agent JSON 的绝对路径；参考 examples/harness/agent.json。新邀请接入见[千灯纪邀请接入](qiandengji-invitation.md)。安装本身不连接游戏，也不启动模型。密钥使用 DSH 已配置的 provider，不在插件内复制。普通服务器选 serverPack: none，千灯纪支持必须显式启用。

发行包包含画面、纹理、字体、原版声音目录和原创 BGM；体积较大的原版音频按需单独从 Mojang 下载。需要完整原版游戏音效时，显式执行安装包提供的 `dsh-minecraft-assets <私有缓存目录>`，将输出的目录写入 `minecraft.viewerAssetsDir`。也可用 Node 执行安装目录的 bin/prepare-assets.mjs。准备过程验证大小与哈希，可续用已验证缓存，不启动游戏或模型，不改写 node_modules。首次音频准备需要网络；未准备不能称为离线音频完整。

## 实验室

常驻侧栏 Minecraft 入口和原会话标签使用同一个核心面板，不创建额外账号、身体或模型请求。DSH 会隐藏空白会话中的视图区域，侧栏入口不受这个限制；未配置时显示首次接入表单。高级配置的面板不可用时仍可显式重新检查。

侧栏或会话中打开 Minecraft → 实验室；本机面板同样支持 `http://127.0.0.1:<consolePort>/#experiments`。

配置 `harness2.enabled`、独立环境、明确的任务与预算后，Agent 通过 mc_practice 显式运行。页面展示阶段、心跳、预算、实际试跑、基线/候选对比、独立留出验证、用量覆盖、证据条数和游戏记忆投递。内置 physics 仅为离线平地碰撞物理，不能当成线上战斗、复杂地形或真实服务器验证。

页面只读取共享核心的白名单投影，宿主统一两秒缓存；多开网页不发起更多推理或游戏连接。任务失败、未决执行、过期心跳和缺失用量明确显示，验证通过仍标注未在线采用。未启用时显示空状态；旧版无心跳与作用域证据的账本不冒充新记录。

关闭 harness2.enabled 可停止新练习入口；保持同一任务配置和作用域时，仍可查看原来的结果元数据。不会删除历史、自动补跑或扩大采用权限。记忆投递失败只能显式补投记忆，不能重跑身体来补记录。

## 发现与收录

不同桌面发行版预装的市场不同。支持 DSH Discover 的版本可在「插件 → 发现 → 管理索引源」添加下面的自有源；若「发现」尚未启用，先在 Plugins → More → Experimental plugins 启用 Custom plugin markets：

```text
https://raw.githubusercontent.com/jcs130/dsh-minecraft-agent/main/market/index.json
```

本索引遵循 DSH format 1，当前提供已通过默认安装验证的 rc.24。更多入口及审核状态见[市场收录记录](marketplaces.md)。社区收录、索引同步、npm 发布和实际安装是不同状态；提交不等于审核通过。无需为了安装本插件同时装多个市场。

## 兼容边界与回退

Desktop 采用精确的 dsh-app://app 来源；核心仅允许这个父页面嵌入，API/控制仍有本机 Host、来源、nonce 与会话校验。没有远程开放端口或跨域白名单通配。

安装与构建验收、桌面协议验收、真实客户端画面和线上游戏分别记录。无桌面浏览器的测试环境不能声称已经验证原生窗口画面。

升级前保留私有配置、profile、session-id.txt、目标、记忆和账本。回退到原先锁定的 Git commit 或本地发行包；不要把另一个发布者的无作用域 dsh-minecraft-agent 包当成本插件旧版。更换已运行的 profile 依赖需要先正常停止其 Agent，源码发布不授权打断正在运行的身体。
