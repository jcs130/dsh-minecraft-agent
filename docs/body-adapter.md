# 身体接入与托管验收

## 由宿主绑定一个身体

普通服务器沿用插件的 Mineflayer 连接。已有可信的 `agent-mc-body/v1` 适配器时，可以在 DSH 插件代码中使用下面的入口。将它作为该配置的唯一启动入口，不要同时启用默认连接或快捷配置。宿主需要先取得对应服务器与角色的控制授权。

```js
import { applyWithBody, inject } from '@jcs130/dsh-minecraft-agent'

export function mountCompanion(ctx, { configFile, serverId, bodyId }, adapter) {
  return ctx.plugin({
    name: 'minecraft-companion',
    inject,
    apply: scoped => applyWithBody(scoped, { configFile, serverId, bodyId }, adapter),
  })
}
```

调用方提供已实现的 Numen 或车万女仆桥接对象，保留返回的插件句柄，启动时等待 `handle.await()`，停止时等待 `handle.dispose()`。核心负责调用 `spawn`、校验协议与身份、订阅事件和释放控制。桥接失败时没有第二次 Mineflayer 登录。各身体可用的操作取决于适配器声明和实际授权，不能从 Mineflayer 的脚本、语音或 Viewer 能力推断其他身体也支持它们。

私有配置文件仍需设置 `enabled: true`、`dataDir`、`personaFile`、`name`、DSH 模型路由和 Minecraft 连接资料。使用通用服务器配置 `serverPack: "none"`。JSON 不加载适配器代码。宿主提供的 `serverId` 和 `bodyId` 必须精确匹配绑定的服务器和身体。插件将数据写入 `dataDir/adapters/<SHA-256>`，以身体类型、服务器 ID 和身体 ID 区分会话、交付游标及游戏记忆。每个配置目录同时只允许一个运行实例。

使用 `mc_body` 的 `op: "catalog"` 核对能力，`observe` 读取现场，`act` 提交经授权的动作。结果不明确时用 `op: "result"` 和原 `requestId` 查询。停止请求与原动作终态分开核对。DSH 保留授权、会话和调度，核心提供活动规划、空转恢复及唤醒建议。建议随原会话传递，不会授权新的操作。主模型、快速决策模型和 Harness² 继续按[各自的配置](harness2.md)接入。

## 给托管任务添加可验证条件

启用 `managedGoals` 后，在 `minecraft_task` 的开始请求中提供完整目标和可直接核对的条件。例如，收集两块橡木原木时可提交下面的请求。

```json
{
  "action": "start",
  "goal": "确认背包内至少有两块橡木原木",
  "requestKey": "owner-logs-01",
  "doneChecks": [{ "kind": "inventory_at_least", "item": "oak_log", "count": 2 }]
}
```

只有底层 MCP 工具和 SDK 都支持严格校验时才公开 `doneChecks`。核心支持物品数量、位置、蓝图完工及蓝图进度，最多八项。条件必须覆盖完整目标。模型报告或动作受理本身不能证实目标。缺少条件的正常结束显示为 `reported`，旧版内置核心也不会据此认定完成。

在原 DSH 会话内，使用开始时返回的 `id` 请求 `status`、`cancel` 或端点支持的 `reconcile`。重复的 `requestKey` 只查询原任务，不能借此变更目标或条件。重查沿用原身体运行 ID 和回执，不重发动作。

运行 `node --test test/body-convergence.test.mjs` 可用内存 MCP 检查三类身体的模拟接入、验收及回执。此测试不连接实体服务器，也不检验线上模型或第三方桥接插件。

## 用独立 SDK 制品联调

在 DSH 仓库根目录运行下列命令。使用 Node.js 24、npm、待测核心的 tgz 和制品发布方给出的版本及 SHA-256。无需克隆核心、World 或 Paper。记录制品对应的 Git SHA 以便回溯，不能仅凭版本号推断源码提交。

```sh
node scripts/test-packed-sdk.mjs --tgz <core.tgz> --sha256 <sha256> --version <version> --strict-world
```

脚本校验归档摘要，在临时目录复制 DSH 消费端，将副本中的普通依赖及托管版本校验值对齐至实际安装的候选包。npm 使用空缓存安装，检查锁文件完整性及 SDK 公开导出。仓库中的正式依赖、锁文件和发布包都保持不变。仅测试接口时可省略 `--strict-world`，含 Viewer 的制品可另加 `--require-viewer`。排查失败时用 `--keep` 保留副本。此流程不会生成正式一体包。

同一次 DSH 调用重试时必须保留原 `callId`。动作回执不明时，使用返回的原请求 ID 发起只读查询，查询本身使用新的调用 ID。DSH 只保留待核对提示，按当前运行、代际、执行类别、执行 ID 和请求 ID 核对终态。暂停、无关查询或同号的其他类别事件都不能确认原动作。动作结果、任务验收与模型报告各自独立。

在已对齐候选版本的副本中也可以单独运行 `node test/fixtures/body-world-evidence.mjs --strict`。该命令输出 JSON，记录每项的起止世界身份、委托通知、原 ID 查询和重新验收。去掉 `--strict` 可采集旧版本的失败基线，此时要以 JSON 中的 `summary.failed` 为准。位置验收必须有可信且一致的起止世界键，不能用维度类型代替。DSH 透传条件和核心回执，验收判定由 SDK 提供。矩阵使用模拟身体和模型，不能证明服务器插件已提供正确的世界身份。
