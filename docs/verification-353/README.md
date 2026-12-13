# Minecraft 通用核心与 DSH 独立部署验收

2026-12-13 · Node.js 24.24.0 · npm 11.6.2 · 独立 Windows 环境与 GitHub Actions Ubuntu 24.04

**结论**　指定的 .353 可独立安装，DSH rc.36 托管候选已完成安装、实际进服、事件回执、Viewer 和 Harness² 联调。验收使用新建的 Java 协议 1.21.1 回环服与测试模型。尚未用外部服务器、真实模型和语音服务进行生产验收。未发布 npm 版本、GitHub Release 或改动生产服务。

## 基线与产物

先按[交接文档](https://github.com/jcs130/cortico-world-qiandengji/blob/595a2606bd53644b7e6d674cc18408ec9fad034d/docs/independent-deployment-and-dsh.md)从 GitHub 取源码和项目发布资产，常规依赖按锁文件从包注册表安装。全新目录、配置、缓存、离线角色与世界，无历史记忆或凭据迁入。

| GitHub 仓库 | 基线提交 |
| --- | --- |
| jcs130/minecraft-ai-friend | d9ee112aa5012a6f3a0bdd44f4fc4330ffb32883 |
| jcs130/dsh-minecraft-agent | bcaf5b345dd603992d736e7b6598cd431f8fe7f0 |
| jcs130/cortico-world-qiandengji | 595a2606bd53644b7e6d674cc18408ec9fad034d |
| jcs130/mc-visual-console | 9ad6dad35012773395c6e64496be8df239f19f58 |
| jcs130/Cortico | 05a42585efb6e6478acf1abae1145a5e858879d2 |
| jcs130/dsh-harness2 | e9524b60ac1ffcfe439da6e74e42131cd310ce6f |
| google-research/harness2 | 1cfe254e8d25b15f37048c3730134686abe60335 |
| PrismarineJS/flying-squid | fa022792d30e79f96c8c8dbf659fc61ae4177b4f |

DSH 分支为 [upgrade/mc-preview-353-harness2](https://github.com/jcs130/dsh-minecraft-agent/tree/upgrade/mc-preview-353-harness2)。产物代码为 [c127236](https://github.com/jcs130/dsh-minecraft-agent/commit/c127236d6e777b462e013d5a030805178cd4f1bb)，此后的提交仅改测试、工作流与验收资料。普通包和一体包同名，交付使用 **151232784 字节的一体包**。两者均为本次本地构建。

| 文件或包 | SHA-256 |
| --- | --- |
| [agent-mc-world@0.5.7-rc.160-preview.353](https://github.com/jcs130/minecraft-ai-friend/releases/tag/agent-mc-world-v0.5.7-rc.160-preview.353) | `6edbc8649150eced4c103dc7ac73f5ab2a17be6d2593260fd6eccea1d79d613d` |
| [agent-mc-qiandengji@0.5.0-rc.50-preview.110](https://github.com/jcs130/cortico-world-qiandengji/releases/tag/cortico-world-mc-task-agent-v0.1.0-rc.149) | `9d66bb46cbe59f8965a0a1b243bfebc0eecbd03e5bcef4f848c41438aaa34482` |
| cortico-world-mc-task-agent@0.1.0-rc.149 | `a7a16c5fd3d9b6e9e50b6ae8c9b16cfeee9eedff673c516e8401339d3fcdd92c` |
| [renderer-overlay-9ad6dad3.tgz](https://github.com/jcs130/mc-visual-console/releases/tag/renderer-overlay-9ad6dad3) | `5a7fce719eb3f726518350f0a09699de989b0569302d7ac8615e4b8c077cbd41` |
| verify-external.mjs | `1465a0ed2ea2198d8b246e4afa52b29d972c5e2731d1ba59283a198239292d64` |
| @jcs130/dsh-minecraft-agent@0.3.0-rc.36 普通包 | `68062b1be8de4f9af7aa873f1fcd4393f43b9caa97e4c94b07f1c6e8b1ab123b` |
| jcs130-dsh-minecraft-agent-0.3.0-rc.36.tgz 一体包 | `c9e44ea6192c79bd9fbcb933c29f70575b2cdf83ee8d7585b0f0d76a1b1daa9f` |

## 安装与兼容性

- 独立核心、World 宿主依赖、单独叠加的浏览器 overlay 三次 verify-external 全部通过。托管实测使用 .353 自带 Viewer。Java 1.21.1 和 1.21.11 均核对客户端、材质、网格和版本，游戏画面实测为 1.21.1。
- 源码普通依赖从 rc.153、托管包从 preview.224 升至相同的 .353。构建校验归档 SHA-256、锁文件完整性及 Viewer 资源。单归档复用与显式传入两份相同归档，打包 SHA-256 完全相同。两个输入分别换成错误归档均被拒绝。缺失资源、残缺托管目录和篡改清单有负向测试。
- [普通包](ordinary.json)按 GitHub URL 安装。另用 [npm ci --omit=optional](no-pack.json) 核对未安装千灯纪资料包时插件仍可加载。[一体包](paths.json)用相同的 .353 归档作为 pack:managed 首尾两个输入，实际加载来自 assets/managed-core/package 的 SDK，与 node_modules/agent-mc-world 实例分开。资料包共享普通核心，显式选择时才加载。Zod 4.6.6、vec3 0.2.0，生产无 tsx。
- npm 独立安装和 DSH 0.2.2-rc.5 官方 CLI 的全新 web profile 均通过 [verify-installed-core](dsh-cli-verified.json)，含两个 require 标志。官方 [PluginPackages、Loader 和 Worker](stock-cli.json)实测加载、51 个 MCP 工具、离线 IPC 和游戏记忆。该 pnpm profile 的 DSH peer 由宿主提供，直接绕过宿主用裸 Node 导入会缺少 @deepseek-ai/dsh-llm。宿主文件摘要前后一致。
- [Windows](windows.txt) 插件 341 通过、2 个 Linux Worker 用例跳过。独立 dsh-harness2@0.1.0-rc.1 为 20 通过、1 跳过。[Linux CI](https://github.com/jcs130/dsh-minecraft-agent/actions/runs/49092578670) 在 aefeef93e7274a400e5cef5f188d44988ec944a7 上分别为 343/343 和 21/21。Python 3.12，两个 Worker 均执行 --check。基础游戏不需要 Python。

## 真实游戏与界面

使用 Flying Squid 新建的 Java 协议 1.21.1 平坦地图，端口仅绑定 127.0.0.1。每轮一个独立离线角色和数据目录。两次测试均通过已安装的一体包进入游戏，使用真实 SDK、MCP 双向内存传输及 DSH 托管任务适配器。前台模型用确定性的 DSH 流代替，验收脚本显式注入核心 reach_position 位置核验器。此结果只证明指定任务的控制、执行及验收链路，未验证真实模型的自主规划。

| 证据 | 起点 → 实际终点 | 目标与核验 |
| --- | --- | --- |
| [npm 安装后](managed-game.json) | (20,64,24) → (24.677,64,24.507) | (25,64,24)，核验距离 0.8，半径 2 |
| [DSH CLI 安装与官方加载器](cli-game.json) | (23,64,3) → (27.677,64,3.507) | (28,64,3)，核验距离 0.7，半径 2 |

- [服务端记录](cli-server-excerpt.txt)确认 QA353CLI 登录、出生、收到聊天并断开。mc_script 读取实时坐标并收到同一方法的完成事件。普通服未加载千灯纪。
- 两轮均以原 ID 跟踪托管任务。行走为 `dsh-75e5a8fc34fb2b167f37b311afd9d4e007746e4f`，取消为 `dsh-0b2741026bc35d9d71695d5966dc38674c0dc82f`。两数据目录沿用相同测试请求键，身体运行 ID 各自独立。每轮 sameRun 为 true，进度通知 6 条，终态 2 条。取消经历 running → cancelling → cancelled，没有执行身体步骤。记录事件应同时保留 kind、运行标识和原 ID，任务与脚本的数字序号可重叠。
- CLI 轮次完成 mc_memory 写入及搜索。mc_query 未发现注册查询，mc_query_receipt 对不存在的 ID 返回未知且未重发。未验证外服扩展查询的成功回执。mc_voice、mc_svc 返回未启用，未实测音频收发。
- [浏览器记录](browser.txt)显示面板和四个 Viewer 链接均返回 200。无头 Chromium 使用 WebGL2 软件渲染，主画布 1100×690。已检查[控制台](managed-console.png)与 [3D 观战](managed-view2.png)中的同一角色、坐标、地表、区块和 HUD。浏览器对 /atlas-animations.json 与 /overlay/performance.json 的请求返回 404，基本画面可见，这两项资源仍待确认。未验证原生 Desktop、独显帧率或 1.21.11 实服画面。

## Harness²

[Linux 记录](linux-recovery.txt)与[可重跑脚本](https://github.com/jcs130/dsh-minecraft-agent/blob/aefeef93e7274a400e5cef5f188d44988ec944a7/scripts/test-recovery-server.mjs)使用公开学习接口。MC 核心负责判读事件、离线执行与采纳状态，DSH 注入作用域、独立模型、通知和授权。脚本使用同版本普通核心。Linux Worker 是固定版本的 Google Harness²，模型回复是确定性测试流。

1. 两条不同的目标高度缺支撑终态触发异步训练，经过 4 次测试模型调用和 6 次离线回放产生候选 `recover-c05a7730-c420-465e-8591-3658df0dd528`。当时 wins=0、adopted=false。
2. 前台独立发出水平探路请求。两次移动均有真实位置变化，开启 adoptRecovery 的测试角色在两次核验后采纳。下一次同类事件出现 reused 且再次移动成功。原指定高度仍标为受阻。
3. 在测试世界改变地形后两次水平探路失败，原位置未变，记录两次 negative 和 withdrawn。共 12 条真实任务终态。试验中曾触发区域连续受阻保护，最终测试把各地点拉开，保留了原保护。
4. 另一次显式 mc_practice 通过核心验证并保存脚本，按原 revision 读取，重复启动被拒。独立资源环境用 4 次测试模型调用、6 次试验核对掉落实体与保留的方块场景。两组基线净增 0，候选均净增 1，未自动采纳。取消、重复终态、无变化、世界切换和未授权采纳另有回归用例。

## 系统一与外部验收边界

[三路配置和探测命令](https://github.com/jcs130/dsh-minecraft-agent/blob/aefeef93e7274a400e5cef5f188d44988ec944a7/docs/harness2.md)保持主模型、StartLux / Jev 闭集决策及 Harness² 模型独立。系统一使用 createDecisionPort，默认原生 /v1/systemone，2000 ms，shadow 只记录。未设置专用路由时关闭。自动恢复和采纳分别显式启用。

[本机协议测试](decision-fixture.json)分别以 StartLux-Decision-v1.1-2B-Instant 和 jev-latest 名称请求模拟端点。两次匿名请求返回 401，正确请求各耗时 3 ms，返回候选 inspect_A，置信度 0.9，applied=false。伪造 ID 与越界置信度均遭拒绝。此耗时仅反映本机 HTTP 模拟。没有收到专用端点、授权身份或凭据，未接入真实主模型、StartLux、云端 Jev 或 Harness² 编程模型。云端 Jev 的鉴权、协议、候选、置信度、延时及实际路由仍须独立验收。

未接入外部生产服、千灯纪专服或带语音的授权测试服。Cortico 仅作源码参考。没有验证 Windows WSL 路径，固定上游 Python 环境在 Linux 运行。

## 独立的核心修复

npm 安装原包时提示 ses@2.3.0 需要更新。已在 MC 核心 [fix/mc-world-ses-231](https://github.com/jcs130/minecraft-ai-friend/commit/cfa4f318ef612a0627ee7ead82316a61e4d5da2c) 更新为 2.3.1 并同步锁文件。首次全量运行发现登录后插件尚未注入，另一次发现 Viewer 在移动前多发一条状态。两处测试现分别等待插件就绪和实际分块修复事件，继续断言原有行为。最终 5532 通过、16 条件跳过、0 失败。跳过项涉及可选 Viewer 资源、语音、上游环境和原生组件等。

补丁通过 typecheck、build:engine、540 个公开声明文件及独立安装后的 verify-build --packed。另起回环服验证 mc_script 的 validated 和 completed 终态。补丁以未发布的引擎构建单独验证，没有重签 .353 或替换一体包中的原始依赖。**本次交付的一体包仍含 ses@2.3.0**。当前测试均使用受控脚本。下一版带 Viewer 的官方核心发布后，仍需重新固定摘要、打包并复测。

## 复核

在本目录运行 `node verify-evidence.mjs` 可离线复查任务身份、位置、取消、恢复事件顺序、原木净增、WebGL2 和模拟决策拒绝记录。该命令只检查已保存的证据。复现实验请参考 [CI 工作流](https://github.com/jcs130/dsh-minecraft-agent/blob/aefeef93e7274a400e5cef5f188d44988ec944a7/.github/workflows/mc353-offline.yml)。服务端和角色均为本次测试专用，结束后已断开。
