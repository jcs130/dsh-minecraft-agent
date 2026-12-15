# 在 DSH 委托托管 Minecraft 任务

## 从插件直接启用

使用 Node.js 24。从 [GitHub 预发布页](https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.40)下载一体包和校验文件。[安装指南](../README-INSTALL.md)提供 Desktop、Web 与旧版升级步骤。在下载目录运行以下 PowerShell 命令可安装到独立测试 profile。

    $bundle = (Resolve-Path ./jcs130-dsh-minecraft-agent-0.3.0-rc.40.tgz).Path
    $expected = ((Get-Content -LiteralPath "$bundle.sha256" -Raw).Trim() -split '\s+')[0]
    if ($expected -notmatch '^[0-9a-f]{64}$' -or (Get-FileHash -Algorithm SHA256 -LiteralPath $bundle).Hash -ne $expected) { throw 'SHA-256 mismatch' }
    dsh plugin --profile mc353 add "file:$bundle"

在 DSH 的「Minecraft → 连接与目标」填写服务器和账号，勾选「启用托管任务」，再点「保存并开始游戏」。已有角色先用「结束游戏 → 确认结束」打开同一份设置。安装时由 DSH 获取常规公开依赖。

使用 Minecraft 侧栏的原会话，例如说「把走到附近那棵橡树旁交给托管任务，到了告诉我」。托管任务使用这个角色原来的会话、身体和已选 DSH 模型。插件会初始化随安装包提供的核心，连接仍由现有设置管理。已知动作可继续在同一会话直接编排。仅保存配置不启动游戏或推理。

任务受理后，核心在后台规划并等待原动作回执，DSH 会话可以继续处理交谈。可通过任务原 ID 查询、取消或在重连后复核。默认接入无独立目标验证器，模型完成报告显示为 `reported` 并保留原生动作回执。只有通过配置的事实验证器时才会显示 `completed`。

普通源码安装保留原有直调入口，连接页会显示该安装是否包含托管核心。当前一体包内置固定的核心构建，适用于通用 Java 连接。使用专属服务器包的高级配置应选择对应的托管端点。

维护者优先按[核心更新与隔离验收](release-rc40.md)运行 `npm run release:verified -- ../release-rc40`。也可用 Node.js 24 手动构建同类归档。准备 SHA-256 为 `21a4950bdb364f19f8746969c345084201d8efda5c3e8a9fdbea283de7a67302` 的 `agent-mc-world-0.5.7-rc.160-preview.357.tgz`。托管与直连使用同一份核心成品。 [Core preview.357 发布页](https://github.com/jcs130/minecraft-ai-friend/releases/tag/agent-mc-world-v0.5.7-rc.160-preview.357)

以下命令在新的源码目录中执行。归档来自固定的 GitHub Release。两份输入都核对 SHA-256 和锁文件 SHA-512。省略第三个参数时复用第一份。两份解包目录都检查控制台文件、1.21.1 和 1.21.11 的浏览器与 mesher 摘要、版本和材质。

    $file = 'agent-mc-world-0.5.7-rc.160-preview.357.tgz'
    curl.exe -fL "https://github.com/jcs130/minecraft-ai-friend/releases/download/agent-mc-world-v0.5.7-rc.160-preview.357/$file" -o $file
    if ((Get-FileHash $file).Hash -ne '21a4950bdb364f19f8746969c345084201d8efda5c3e8a9fdbea283de7a67302') { throw 'SHA-256 mismatch' }
    npm ci
    npm run build
    npm test
    npm run pack:managed -- "./$file" ./out "./$file"

源码安装使用锁定的 GitHub URL。一体包把依赖声明转为包内版本号，随附 Zod 4.6.6、vec3 0.2.0 和 agent-mc-qiandengji 0.5.0-rc.50-preview.110。仅显式配置 serverPack 为 qiandengji 才加载该服能力。普通 Java 档案使用 none。每个档案使用独立 dataDir。详见[模型和恢复配置](harness2.md)。

随附的千灯纪包与直连模式共用同一份核心。使用千灯纪协议仍需在设置中选择对应服务器包。安装到独立的 DSH profile 后，从插件源码目录运行 `node scripts/verify-installed-core.mjs <DSH profile 绝对路径> --require-managed-core --require-server-pack`，核对核心、服务器包和两份可视化资源。

## 高级接入独立 MCP 端点

需要由另一个进程或远端持有身体时，仍可在 DSH profile 的 Cordis 配置中添加独立入口。此模式的 Minecraft MCP 端点需要公开 `mc_task_agent` 的 `wait` 动作和 `mc_events`。确认端点实际声明了能力再连接，并使用与游戏端身份绑定的私有路径保存状态。

```yaml
- id: minecraft-managed
  name: '@jcs130/dsh-minecraft-agent/managed'
  config:
    binding: local-java-fixture
    stateFile: D:/minecraft-fixture/dsh-task-delivery.json
    connectBody: true
    transport:
      command: node
      args: [D:/minecraft-fixture/core/bin/minecraft-agent-mcp.mjs, D:/minecraft-fixture/body.json]
      inheritEnv: [MC_TASK_MODEL_URL, MC_TASK_MODEL, MC_TASK_MODEL_KEY, MC_TASK_MODEL_API, MC_TASK_VERIFIER_MODULE]
    directTools: [mc_do, mc_chat]
```

将命令替换为所装核心的 `minecraft-agent-mcp` 入口。对持续运行的端点，也可将 `transport` 设置为 `{url: <streamable HTTP endpoint>}`，此时省略 `connectBody` 或设为 `false`。通过已获授权的测试端配置模型和验收器。为每一份服务器、账号和身体数据使用独立的绑定值与 DSH 状态文件。使用已经运行的同一核心端点时，由该端点协调身体写入。配置本插件的 profile 使用现有直调入口时，在 `directTools` 中显式挂载工具，并确保同一账号只由该端点连接。

向 DSH 输入“去附近那棵树旁，到了告诉我”。`minecraft_task` 将自然语言原文交给核心，受理回包携带任务 ID、身体 run 和状态。等待由独立的 `wait` 请求完成，DSH 可在此期间回复新消息。已知行动仍可直接调用已挂载的 `mc_do`，聊天工具可通过 `directTools` 挂载。实际工具名以该端点的目录为准，有些端点使用不同前缀。

活跃任务期间，普通游戏事件和任务进展进入任务发起者的原生会话上下文，保留 `id`、时间、来源、run 和游标等原始字段。`wait` 返回终态后会唤起该会话，附上核心的结构化结果和可读到的原生终态事件。任务发起者使用返回的 ID 调用 `status` 或 `cancel`。端点支持 `reconcile` 时，可用同一个 ID 核对中断任务的原始回执与当前游戏证据。调用方还可以给 `start` 传稳定 `requestKey`，用于对同一任务重试。适配器遇到提交回包丢失时用已保存的 ID 和 run 查原任务状态。

重新打开原会话后，从原游标续读。事件重复投递按原始事件 ID 去重。启用官方会话持久化时，适配器会先核对已持久化的会话通知，再恢复交付。端点查不到原任务时，会话会收到“待确认”提示，原 ID 保留供查证。更换绑定、状态文件或端点时，请先结束旧任务并保留原状态文件以便审计。由 DSH 启动的 stdio 子进程会随插件卸载而关闭。对于需要在 DSH 停止期间继续执行的场景，使用独立运行的端点和 HTTP 传输。

测试入口为 `node --test test/managed-minecraft.test.mjs`。它使用官方 DSH AgentLoop、独立 MCP 子进程和固定模型输出，检查自然语言委托、继续交流、事件投递和带世界证据的终态。`test/fixtures/managed-dsh.mjs <fixture.json>` 可将同一个 DSH 夹具接到隔离的游戏端点。

2026-12-01 对照了官方默认分支 `master` 的 `841f76d3c51966375ebed9b25512ebce4ac02079`、npm `latest` 对应的 `0.2.2-rc.5` 与本仓锁定的 `0.2.1-rc.2`。原生 AgentLoop、工具执行、完成通知与官方主进程及 Worker 引导均使用发行包验证。旧版插件入口的兼容声明继续采用已发布的范围。 [官方源码](https://github.com/deepseek-ai/deepseek-harness/tree/841f76d3c51966375ebed9b25512ebce4ac02079) · [官方 rc.5 发行版](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5)
