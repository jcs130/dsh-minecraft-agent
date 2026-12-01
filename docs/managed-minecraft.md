# 在 DSH 委托托管 Minecraft 任务

在隔离 DSH profile 的 Cordis 配置中添加此插件。使用当前原型的 MC 核心成品启动 MCP。该端口需要列出 `mc_task_agent` 的 `wait` 动作和 `mc_events`。使用和游戏端身份绑定的绝对私有路径保存状态。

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
