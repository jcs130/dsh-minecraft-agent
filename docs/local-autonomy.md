# DSH 持续目标与本机服务

## 只保留一个目标驱动器

DSH 的 GoalService 和原生 dsh-goal-round-driver 管理同一会话的目标和轮次。首次手动连接前先选择独立角色，确认服务器授权和目标。

rc.38 新账户默认自主游玩并开启持续运行、空闲唤醒。自定义任务默认有限运行。启动 DSH 时自动连接仍默认关闭。已有角色保留已保存的持续运行设置。空闲提示仅在已授权持续运行且目标非空时生效，单独设置 `autonomousWake` 不会解除有限预算。手动断开后，即使开启启动时自动连接，DSH 也会保留 `connection-state.json` 中的暂停状态，直到主人明确连接。

在已有私有配置中合并以下字段。目标须由角色主人设定，且非空。只为已授权的身份设置 enabled。

```json
{
  "enabled": true,
  "goal": "在允许的范围内探索出生点周围的安全地标，按实际观察更新进度。",
  "autonomy": { "mode": "continuous" },
  "autonomousWake": true,
  "managedGoals": false,
  "serverPack": "none",
  "provider": "qwen-local",
  "model": "qwen4-35b-a3b-balanced",
  "reasoningEffort": "none",
  "system1": { "mode": "off" },
  "harness2": { "enabled": false }
}
```

启动首轮由原生目标驱动器负责。后续复用游戏事件轮询，由公共 SDK IdleReadinessWakePolicy 提供空闲信号。仅在原会话、同一世界运行和目标仍有效且空闲时排入一次通知。宿主不创建另一台游戏客户端或定时调用模型。主人暂停、归档、任务仍在执行、写入回执未知、托管任务待交付及会话替换都会限制唤醒。可用 status.json 的 goal.roundsStarted、wake.autonomous、executionState 和原任务回执分别核实轮次、空闲提醒、在途操作和终态。回合数不能证明游戏目标成功。

普通服务器保持 serverPack 为 none。千灯纪需单独安装对应资料包并显式选择 qiandengji。专服模式使用 managedGoals=false。原生命令应仅允许主人已授权的具体命令。收到 client_submitted 后还要查服务端回执和世界快照。身份或世界变化时不得把旧位置证据当成新世界的完成证明。

游戏阶段关闭后，持续模式保留原目标。主模型根据现场和原回执在授权范围里选择下一件事，原生目标驱动器继续安排轮次。阶段关闭可能仅代表宿主判断，不能据此宣称现场验收成功。一次性目标按有限模式收尾，手动暂停、结束或替换目标后，旧阶段的回执不再授权续跑。

DSH 从 SDK 的 `status().facts` 读取身体活动。原生动作待定、队列占用、移动中或忙碌都会阻止空闲提醒。注入式身体还需给出同一范围的有效采样，明确报告 `workPending: false`。未知状态、过期采样、切换身体和读数冲突会使提醒失效。排队前和模型开始前再次核对。空闲提醒不会提交游戏动作，未确认的写入仍只用原 ID 查询。

持续模式也会检查 DSH 工具在进入执行前连续失败的情况。连续 3 次时提醒模型调整方案，连续 6 次时在安全的步骤边界进入已有的无进展休整。主人消息、未决动作和忙碌状态优先。计数仅按本次执行的身份关联，不读取拒绝文字来猜测权限，也不会提交动作或自动重试。

## 本机 Qwen 主模型

在 DSH 已加载 LLM 服务的上下文中显式注册可选 provider。该模块本身不启动模型服务，不读取环境中的密钥或端点，不自动跟随 HTTP 重定向。

```js
import * as qwen from '@jcs130/dsh-minecraft-agent/qwen-local'
await ctx.plugin(qwen, {
  baseURL: 'http://127.0.0.1:8080/v1',
  apiKey: '',
  reuseMinecraftGuidance: true,
  models: [{ id: 'qwen4-35b-a3b-balanced' }]
}).await()
```

`reuseMinecraftGuidance` 默认为关闭。开启后，本机 Qwen 适配器在每次请求的可见历史内比对自主目标、重试证据和计划复查的固定说明。只有同一运行和目标下连续相同的长说明可引用前文，最多连续引用三次。新快照、目标变化、历史压缩或无法辨认的消息都会恢复全文。事实更新、事件、权限、回执、动作编号和原始会话记录保持完整。此设置只减少重复输入，实际 KV 命中量由推理服务报告。

主模型、系统一和 Harness² 分别设置。需要系统一时请在专用快速模型端点上通过 createDecisionPort 接入。没有专用端点时保持关闭。不得把主模型设为系统一或自动回退到主模型训练。

## 可选的本机语音生产者

已有 MOSS Nano 服务时，可以在 DSH 宿主初始化期间启动一个进程内回环桥。示例仅适用于已部署 127.0.0.1:18945/v1/speak 并配置本地音色别名 cormy 的主机。该别名属于合成服务，游戏角色由独立的服务器身份决定。宿主必须在初始化游戏连接前传入下面的配置，并在会话释放时关闭桥。

```js
import { createLocalVoiceProducer } from '@jcs130/dsh-minecraft-agent/local-voice'
const producer = await createLocalVoiceProducer()
ctx.effect(() => () => producer.close())
config.minecraft.proximityVoice = {
  enabled: true, audioProducerUrl: producer.url, outputMode: 'game-only'
}
```

仅在获准使用游戏语音且服务器已启用对应协议时使用。文本最长 90 字，生成 48 kHz 单声道 PCM16 WAV。请求 ID 在当前实例内去重，已使用 ID 改文会被拒绝。没有完整生成证明时保留未知状态。以原请求 ID 核查游戏发送回执，合成文件本身不能证明玩家收到语音。跨进程禁止自动重放未知结果。
