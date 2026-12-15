# 安装 DSH Minecraft Agent

## 从 GitHub 安装或升级到 rc.41

使用 Node.js 24。先停止游戏。打开 Minecraft 设置，rc.37 及之后的版本进入「版本更新」，rc.34 至 rc.36 进入「DSH 插件」。选「包含预览版」并保存，然后点「检查更新」。核对版本为 `v0.3.0-rc.41` 后点「立即更新」。如果 DSH 提示重启，请完全退出再启动。升级后可在「版本更新」中检查后续版本。旧版本遇到 GitHub API 限流或超时，或新版仍无法取得完整发布信息时，请直接下载 [GitHub 一体包](https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.41/jcs130-dsh-minecraft-agent-0.3.0-rc.41.tgz) 与 [SHA-256 文件](https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.41/jcs130-dsh-minecraft-agent-0.3.0-rc.41.tgz.sha256)。[发布页](https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.41)列出本次变更和验收范围。npm 仍是旧版本。

本次一体包的 SHA-256 为 `1cff200985626e1b324dd8dd3353b76c72b62d16e58866f96836aa6934553ccd`。

**Desktop** 在下载目录核对归档 SHA-256 后，从「插件 → 添加插件」选择本地一体包，或输入 `file:` 加上归档绝对路径。若提示重启，请重启 DSH。

**Web / CLI** 使用 Node.js 24。在下载目录执行以下 PowerShell 命令，可校验文件并安装到 web profile。

```powershell
$bundle = (Resolve-Path ./jcs130-dsh-minecraft-agent-0.3.0-rc.41.tgz).Path
$expected = ((Get-Content -LiteralPath "$bundle.sha256" -Raw).Trim() -split '\s+')[0]
if ($expected -notmatch '^[0-9a-f]{64}$' -or (Get-FileHash -Algorithm SHA256 -LiteralPath $bundle).Hash -ne $expected) { throw 'SHA-256 mismatch' }
dsh plugin --profile web add "file:$bundle"
```

也可以让 DSH 直接下载 GitHub 归档

```sh
dsh plugin --profile web add https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.41/jcs130-dsh-minecraft-agent-0.3.0-rc.41.tgz
```

在加载后的 Minecraft 面板确认插件为 `0.3.0-rc.41`，核心为 `0.5.7-rc.160-preview.357`。在「连接与目标」检查服务器资料包和目标。普通服务器选择 `none`。新账号默认自主游玩，普通服以通关末地为目标，千灯纪以 RPG、社交和探索为主。已有账号沿用原选择。如需待命，请确认没有正在运行的目标并选「不新建目标」。

下载时请将一体包和同名 `.sha256` 文件放在同一个目录。核对结果应与 GitHub 发布页的 SHA-256 一致。

### 从源码构建

在 [rc.41 对应的提交](https://github.com/jcs130/dsh-minecraft-agent/tree/v0.3.0-rc.41)运行 `npm ci` 和 `npm run build` 可构建直连适配器。构建内含两份核心与 Viewer 的一体包时，请按[打包说明](docs/managed-minecraft.md)操作。

## 从 npm 安装旧版直连插件

已发布的 npm 直连版 **0.3.0-rc.26** 精确依赖核心 **0.5.7-rc.153**，可选千灯纪包为 **0.5.0-rc.49**。缺少精确预制材质时自动使用兼容画面。

**Desktop 用户**在应用内「插件 → 添加插件」输入 `@jcs130/dsh-minecraft-agent@0.3.0-rc.26`，registry 选择 `https://registry.npmjs.org`。桌面 profile 由应用管理。 [市场入口](docs/marketplaces.md)

**Web / CLI 用户**：在目标 DSH profile 安装：

```sh
dsh plugin --profile web add @jcs130/dsh-minecraft-agent@0.3.0-rc.26 --registry=https://registry.npmjs.org
```

Web 和 CLI 需要 Node.js 24。可选的 MineDojo 语料和索引需另行准备。 [资料准备](docs/minedojo-knowledge.md) · [历史 rc.24 npm 验收](docs/npm-publish-rc24.json)

安装后复用 DSH 模型，侧栏打开 Minecraft 填服务器与角色。协议默认 auto，已验证 1.21.11 原版服，普通服务器无需密码；安装本身不连接游戏或调用模型。见[角色与笔记](docs/character-notebook.md)、[快速接入](docs/quick-start.md)、[登录说明](docs/authme-login.md)及[发布记录](docs/registry-release.md)。原生 Desktop 窗口与长期模型表现仍单独验收。

如果镜像源报 `ERR_PNPM_NO_MATCHING_VERSION`，先确认其是否同步了插件锁定的核心及可选服务器包。镜像尚未同步时，显式使用上面的官方 registry；这不会改写全局 registry、放宽 pnpm 安全配置或更换依赖版本。不要通过降级核心、关闭安装保护或混用现役 profile 来绕过镜像未同步。

源码开发：

```sh
git clone https://github.com/jcs130/dsh-minecraft-agent
cd dsh-minecraft-agent
npm ci
npm run build
npm test
```

插件同步初始化 Node 原生流依赖后，正常导入共享核心；不改写 DSH/依赖文件或解析器，不保留临时环境变量。安装本身不开游戏或模型。Desktop 使用其自身的插件管理和 profile，不混用其他 CLI 的 node_modules。此前手工使用过 doctor 的用户可按兼容指南自行检查或回滚备份，升级不要求再次修复框架。详见[桌面与实验室指南](docs/desktop.md)。

国内网络可以只在本机使用镜像，不要提交 `.npmrc`，也不要用镜像重新生成锁文件：

```sh
npm ci --registry=https://registry.npmmirror.com
# 或写入用户级 ~/.npmrc：registry=https://registry.npmmirror.com
```

### 无模型试跑（不需要 API key）

```sh
npm run dry-run                     # 离线：构建真实身体与 MCP 桥，列出工具、读取工具说明，不联网
MC_HOST=... MC_PORT=... MC_USERNAME=... npm run dry-run -- --connect
                                    # 连接服务器，读取背包/声音/风险快照后断开，不发聊天、不调用模型
```

`--connect` 还读取 `MC_VERSION`（默认 `auto`，自动识别服务器协议）和可选的 `MC_LOGIN_CONFIG`，参见 `.env.example`。

### 无头运行

`dsh web` 默认会打开浏览器，并把带访问令牌的地址打印到终端。服务器/CLI 场景请加 `--no-open`，并且不要把含 `token=` 的输出原样存日志，例如：

```sh
dsh web --no-open --profile <profile> 2>&1 | sed -E 's/(token=)[^&[:space:]]+/\1***/g' >> run.log
```

插件自己写的 status.json 和日志不包含令牌。

### 可选：本地候选 tgz

验证其他尚未发布的核心/服务器候选时，把归档放到被忽略的 `vendor/`（`*.tgz` 已在 .gitignore），在部署目录或临时检出中安装，不要提交额外改动的 `package.json`/锁文件：

```sh
npm install ./vendor/agent-mc-world-<版本>.tgz ./vendor/agent-mc-qiandengji-<版本>.tgz
```

`candidate-sources.json` 记录核心与服务器包的来源及完整性校验。Harness² 使用与回退见 [harness2.md](docs/harness2.md)，默认不启用。

只有需要千灯纪服务器协议时才配置 `serverPack: qiandengji`。普通服务器使用 `none`，不启用服务器专用规则。核心和适配器不需要 Cortico 主项目。

rc.19 的普通接入：先在 DSH 选好默认模型，打开侧栏 Minecraft，填地址、角色名和登录方式，点击保存并连接。一般离线服不需要密码；仅明确要求 `/login` 的已有账号填写可选密码。首次任务可留空，进服后通过右侧原会话输入指令。不需要手写 JSON、选择端口或另填模型密钥。

高级部署仍按 DSH bundle 流程加载本包，并将 `mc-harness.config.configFile` 设为私有 Agent JSON 绝对路径。参考 [Agent JSON](examples/harness/agent.json) 和 [DeepSeek provider](examples/harness/deepseek.patch.yml)，将路径、账号、主机、环境变量改成自己的。示例默认 `enabled: false`，填写完成再启用。已有 configFile 不受首次配置覆盖。

DeepSeek 官方云端的密钥只放本机环境变量，Agent JSON 使用 `reasoningEffort: off` 显式关闭思考。不要把凭据放进提示词、聊天或仓库。服务器登录密码也应使用该服务器/账号专属的私有配置。

游戏协议通常保留 `auto`，也可明确填写服务器的实际版本。内置 viewer 优先使用对应版本材质，缺少精确资源时自动兼容，只让缺失的新素材局部占位；游戏协议和方块状态仍使用实际服务器版本。确认账号与 viewer 的世界绑定一致后，再开启自主目标。安装、编译成功均不等于在线登录或目标达成，需分别核验连接就绪、工具终态和实际进展。

升级前备份私有配置、profile、原会话目录与游戏数据。继续使用原 `session-id.txt`，不要覆盖目标、记忆或账本；保持一个账号只有一个身体。回滚时停止本次部署，恢复旧依赖和配置，然后从原会话恢复。详细生命周期见 [迁移指南](docs/harness-migration.md)。

## 包名变更（0.3.0-rc.6 起）

npm 上的 `dsh-minecraft-agent` 属于其他发布者，本插件改用 `@jcs130/dsh-minecraft-agent`。DSH 按 npm 包名加载插件模块和浏览器入口，profile 中的行 id（`mc-frontend`、`mc-harness`）不变，但 `name` 需改为带作用域的路径：

```yaml
- id: mc-frontend
  name: '@jcs130/dsh-minecraft-agent'
- id: mc-harness
  name: '@jcs130/dsh-minecraft-agent/lib/plugins/mc-harness.mjs'
```

已有部署升级时先卸载旧包名（`npm uninstall dsh-minecraft-agent`），再安装新包名，并把 profile 里旧的 `name` 改掉；否则会残留旧包或加载失败。
