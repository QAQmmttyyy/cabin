<p align="left">
  <img src="desktop/src/cabin-icon.png" width="52" height="52" alt="Cabin 图标" />
</p>

# Cabin

**面向 AI Agent 的独立隔离 macOS 计算舱。**

简体中文 · [English](README.en.md)

`Apple Silicon` · `macOS 13+` · `Apple Virtualization.framework (via Tart)` · `Rust + Tauri v2`

Cabin 为每个项目分配一台后台运行的独立 macOS 虚拟机——屏幕、键鼠、音频、剪贴板默认与宿主机隔离。Agent 可以在舱内构建应用、跑桌面端与音频 E2E 测试、截取真实桌面画面，全程不干扰宿主机当前工作。

<p>
  <img src="docs/assets/cabin-workspace.png" alt="Cabin 桌面总控台：实时视口预览、硬件隔离策略与屏幕共享凭据" />
</p>

## 核心机制与人机边界

- **默认硬件四隔离**：计算舱以 `--no-graphics --no-audio --no-clipboard` 启动。舱内任何 GUI 点击、窗口聚焦或音频播放，都不会抢占宿主机光标、焦点和扬声器。
- **Agent 执行，人类监督**：Agent 通过 `cabin` CLI、标准 stdio MCP（`cabin mcp`）或 `SKILL.md` 调度计算舱；`Cabin.app` 桌面端负责实时画面监控、操作审计、随时接管计算舱桌面（屏幕共享为备选），以及从共享收件箱 `~/.cabin/artifacts/<name>/`（舱内挂载为 `/Volumes/My Shared Files/inbox`）提取产物。
- **APFS 秒级快照与配额守卫**：高风险操作前随时创建写时复制快照并秒级回滚（`cabin snapshot` / `cabin rollback`）。宿主机默认活跃上限为 16 GB 内存 1 台、32 GB+ 内存 2 台，仅在单舱配额、唯一运行舱归 Cabin 管理且进程与磁盘锁一致时才允许 `--switch`。多舱或外部虚拟机需自行确认和停止。
- **代理连接检查**：未配置代理或代理端口可达时直接启动，不因使用本地代理弹窗。连接失败会在后台复查两次，仍不可达才询问是否继续。启动前可用的代理若在运行中变更或不可达，会暂停新的命令和派发，保留计算舱。端口可达不等于外网可用，舱内联网单独检查。

## 桌面端总控台

| 内置 SSH 终端（保留 `cd` 目录、耗时与退出码） | Agent、MCP 与 Skill 接入（实时 stdio 握手） |
| --- | --- |
| <img src="docs/assets/cabin-terminal.png" alt="Cabin 桌面端内置交互式终端" /> | <img src="docs/assets/cabin-agent-mcp.png" alt="Cabin Agent、MCP 握手探测与客户端一键配置界面" /> |

- **工作区标签页**：概览、活动日志（统一聚合 `MCP / CLI / 总控台 / 守护` 事件流）、快照、环境体检（`cabin check`）与终端。
- **Agent 与 MCP**：内置端到端 stdio 握手验证（`2025-03-26`），可原子写入 Claude Code、Cursor、Claude Desktop、Codex 配置且保留原有条目，同时支持 `SKILL.md` 一键安装与引导 Prompt 复制。
- **宿主机环境**：集中查看 `cabin doctor` 体检项、内存与磁盘余量，以及宿主机代理保护状态。

## 下载安装

[下载 macOS 安装盘（Apple Silicon）](https://github.com/QAQmmttyyy/cabin/releases/latest)。将 `Cabin.app` 拖入「应用程序」。对于内置签名命令行的安装包，打开「Agent 与 MCP → 安装命令行」。升级应用后在同一页面检查版本、同步或回退命令行。只管理 `~/.local/bin/cabin`，不需要管理员权限，不改 shell 配置。终端找不到 `cabin` 时，请把 `~/.local/bin` 加入 `PATH`。

同步前会核验签名、版本和构建标识，保留一份上次使用的命令行（`~/.local/bin/.cabin-previous`）。回退只切换命令行，不回退桌面端或计算舱。符号链接、其他安装路径和未通过验证的文件不会被覆盖。此处检查本机版本，不查询线上更新；只识别由该绝对路径直接启动的 `cabin mcp`。请在任务结束后重连客户端，再检查版本。测试通信会新建连接，不能证明旧进程已更新。

使用不含内置命令行的旧安装盘（如 0.2.0）时，可在挂载后手动安装：

```bash
mkdir -p "$HOME/.local/bin"
install -m 755 /Volumes/Cabin/cabin "$HOME/.local/bin/cabin"
export PATH="$HOME/.local/bin:$PATH"
cabin --version
```

仍需单独安装 [Tart](https://tart.run/) 并准备支持 SSH 登录的 macOS 基础镜像。安装盘不包含虚拟机或[可选独立窗口引擎](runtime/tart/README.md)。使用官方启动方式时，若需临时离开接管窗口，请最小化，不要直接关闭。升级时请同步替换桌面端和 CLI，再重新连接 MCP。`cabin setup` 只补缺失的指南。显式执行 `cabin skill install` 会更新各客户端的 Cabin 操作指南（包括已有的 FlyAgent 接入），不会改写 `mcp.json`；如手动定制过指南，请先备份。

## 环境要求与构建

前置依赖：Apple Silicon Mac（macOS 13+）、[Tart](https://tart.run/)（`brew install cirruslabs/cli/tart`）、Rust 工具链，以及本地准备好的 macOS 基础镜像；构建 `Cabin.app` 另需 Node.js 20+。

```bash
# 安装 Rust CLI（cabin）
cargo install --locked --path crates/cabin-cli

# 可选：构建 macOS 桌面应用（Cabin.app）
cd desktop && npm ci && npm run tauri build -- --bundles app -- --locked
```

## 开源许可

Cabin 自有代码采用 [MIT 许可](LICENSE)。第三方代码按各自许可提供。标准安装盘不含 Tart、增强引擎或 macOS 镜像。可选引擎使用的 Tart 2.43.0 及其衍生部分适用 [FSL-1.1-ALv2](runtime/tart/LICENSE)，不因 Cabin 采用 MIT 而改为 MIT。该许可允许非商业再分发，须附许可文本或链接并保留版权声明；限制的是许可中定义的商业竞争用途。详见[引擎说明](runtime/tart/README.md)。

## 快速开始

0.2.1 起，首次打开桌面应用可按提示使用本机 Homebrew 安装 Tart，再查看 Cirrus Labs 镜像预计下载量与可用空间。确认后才安装或下载，可取消；已安装的依赖和缓存可能保留。下载不自动清理已有镜像，不启动计算舱，也不会授权登录。「宿主机环境 → 检查更新」仅查询 GitHub 正式版，有新版时可打开官方发布页，不自动安装。

命令行首次使用先运行 `cabin doctor`。即使未安装 Tart，仍能查看独立的检查项。`inventory_available: false` 表示暂时无法确认运行状态，不代表没有计算舱。`cabin setup` 只准备本机，不安装 Tart、下载镜像或授权登录。新舱使用创建时指定的 `--ssh-key`、配置的 `default_ssh_key` 或 Cabin 专用密钥（按此顺序），不再主动选择其他项目的私钥。已有计算舱保留原设置。

在「概览 → 查看登录公钥」核对该舱实际使用的公钥。启动后点「验证登录」或执行 `cabin login-check <name> --json`，通过独立 SSH 连接运行 `id -un` 核实登录账号。不会自动授权，也不代表外网可用。

镜像须开启远程登录，且允许所选账号（默认 `admin`）使用相应公钥。使用专用密钥时，只将 `~/.cabin/id_ed25519.pub` 的内容添加到镜像中该账号的 `~/.ssh/authorized_keys`，不要复制私钥或覆盖已有授权。列表、状态和 MCP 普通响应不包含屏幕共享密码；如需使用，在概览中主动显示或复制。更新后请重新连接已有 MCP 服务。

**SSH 主机身份**：初次连接采用首次信任（TOFU），先通过不带凭据的握手记录公钥，再严格验证。每舱单独保存在 `~/.cabin/known_hosts/<舱名>`，不写入个人 SSH 配置。IP 变化不会重置身份，停止或回滚也不会；删除计算舱会清除对应记录。只有 `exec -A` 或 `cabin_exec` 的 `forward_agent: true` 才转发 SSH Agent，派发任务默认不转发。未指定登录密钥的旧记录使用配置或 Cabin 专用密钥，不再尝试个人默认密钥。

若身份不符，先通过可信的计算舱窗口核对 `/etc/ssh/ssh_host_*_key.pub`，用 `ssh-keygen -lf` 查看公钥和本机记录的指纹。确认是预期的系统重装或换钥后，可将已独立核验的公钥按 `cabin <密钥类型> <公钥正文>` 格式替换对应记录（权限 `600`），再点「重新检查」。不要直接删除记录，也不要用旧连接返回的密钥作为唯一依据。

```bash
# 1. 初始化 ~/.cabin、免密 Ed25519 SSH 密钥并安装 Cabin Skill
cabin setup

# 2. 检查 Tart、活跃配额、磁盘空间与可用底座镜像
cabin doctor

# 3. 基于 APFS 克隆创建隔离计算舱（内置场景：macos-gui-audio | macos-dev）
cabin create my-app-dev --blueprint macos-gui-audio --cpu 2 --memory 4096

# 4. 后台静默启动（只有确认可停止其他计算舱后才加 --switch）
cabin start my-app-dev

# 5. 在舱内执行命令或向舱内 Agent 派发任务
cabin exec my-app-dev -- uname -a
cabin dispatch my-app-dev "运行测试并汇总失败原因" --workdir ~/project

# 6. 高风险改动前创建快照，出问题秒级回滚
cabin snapshot my-app-dev before-refactor
cabin rollback my-app-dev before-refactor

# 7. 主动截图。后台舱需要远程接管时可显式选屏幕共享
cabin screen my-app-dev
cabin open my-app-dev --vnc

# 8. 拉取舱内产物到 ~/.cabin/artifacts/<name>/
cabin pull my-app-dev ~/project/dist/App.dmg
```

### 桌面预览与升级

### 如何接管计算舱

安装[独立窗口引擎](runtime/tart/README.md)后，点「启动计算舱」静默运行，随时点「接管」或执行 `cabin open my-app-dev`。红色关闭按钮、⌘W 和 ⌘Q 仅关闭接管窗口；要结束任务请在 Cabin 点「停止」。`cabin start my-app-dev --native` 仍可在启动时立即显示窗口。`--vnc` 是独立的屏幕共享连接，不是自动回退。

`cabin status my-app-dev --json` 中 `detachable` 表示本次可随时接管，`window_runtime` 表示下次启动支持。升级不重启运行中的舱。旧窗口只能最小化，关闭会停止；旧后台舱本次仍使用屏幕共享。声音和剪贴板仍需下次启动才生效。

在概览的「下次从这里启动」中可随时修改声音和剪贴板。开关自动保存，不会打断当前任务；当前状态有差异时会单独标明，保存工作后可选「重启并应用」，也可等下次手动启动。共享声音同时接入扬声器和麦克风；剪贴板双向同步需要舱内同步工具。屏幕共享的剪贴板由 macOS 单独控制，若要隔离请同时关闭。

「实时画面」只读查看，和 `cabin open <name> --vnc` 一样，要求舱内已开启屏幕共享。Cabin 不会为此开启远程管理或授予权限。离开该计算舱的工作台、关闭窗口或切换实例会断开实时画面，返回后需手动重新打开；计算舱内的任务继续运行。

命令行接管不会改变本次启动的声音和剪贴板设置。仅在本次启动添加 `--share-audio`（同时配置输入及输出）或 `--share-clipboard`（需 Guest Agent，可能双向同步敏感内容）。两者均需停舱再启动才能改变，不会修改 CLI/MCP 后台默认值。`cabin status <name> --json` 的 `running_mode` 表示本次参数，空值表示停止或无法确认；它不是设备权限或同步成功的证明。

没有画面时，工作台优先展示最近活动与收件箱，不推断任务进度。概览只展示操作类型、来源、时间与调用失败标记；进入日志才能查看操作详情。收件箱列出顶层最近修改的三项（不含隐藏项或符号链接），不打开文件。桌面预览只读取本地缓存，不会在后台申请录屏。需要新图时点击「截图一次」或使用 `cabin screen` / MCP `cabin_screenshot`。首次使用时，舱内 macOS 可能询问录屏权限。截图直接连接 Tart 返回的地址，不沿用 SSH 配置中的主机重定向或已有连接。`screen --out` 请选普通文件或目录，不要指向配置、注册表、日志、锁、虚拟机或预览管理目录。

请同步升级桌面端与 CLI，并在接入的客户端中重启 Cabin MCP。所有舱只展示新版发布、可确认属于当前实例的截图。旧客户端仍可取回自己的图片，但其写入不会更新工作台。升级或更换启动日志后，点「截图一次」生成新预览即可，无需重启计算舱。JPEG 与 PNG 按发布顺序显示，手动修改文件时间不会切换画面。

用 `cabin screen <name> --json` 返回的 `preview_path` 读取本次 PNG，不要拼接缓存路径。`--out` 可指定文件或已有目录；目录内的文件名为 `cabin_preview.png`。以 `/` 结尾的目标必须是已有目录。

## 接入 AI Agent（MCP）

`cabin_exec` 和 `cabin_dispatch` 返回执行结果，请检查 `exit_code`，只有 `0` 表示成功。`timeout_secs` 限制命令等待时间；超时返回 `124`，不保证远端任务已退出，重试前先核对执行结果。新版活动日志只记录命令和派发的来源、目标、耗时及结果，不写正文和输出。查看旧记录时隐藏原命令及提示词，不改写历史日志文件。

`cabin mcp` 内置标准 JSON-RPC 2.0 stdio MCP Server（17 个工具、`cabin://` 实时资源与 2 个工作流模板）。可在 `Cabin.app` 的 **Agent 与 MCP** 页一键写入，或手动加入客户端配置：

```json
{
  "mcpServers": {
    "cabin": {
      "command": "cabin",
      "args": ["mcp"]
    }
  }
}
```

<details>
<summary>MCP 工具、资源、工作流与 CLI 子命令速查</summary>

### MCP 工具（17 个）

| 分类 | 工具 |
| --- | --- |
| 生命周期 | `cabin_doctor`、`cabin_list`、`cabin_create`、`cabin_start`、`cabin_open`（仅用户要求）、`cabin_stop`、`cabin_delete` |
| 执行与视觉 | `cabin_exec`、`cabin_dispatch`、`cabin_screenshot`（返回 `image/jpeg` base64） |
| 快照与文件 | `cabin_snapshot`、`cabin_rollback`、`cabin_push`、`cabin_pull` |
| 网络、体检与审计 | `cabin_check`、`cabin_net_sync`、`cabin_events` |

### MCP 资源与工作流

- **Resources**：`cabin://cabins`、`cabin://blueprints`、`cabin://events`、`cabin://cabin/{name}/status`、`cabin://cabin/{name}/health`
- **Prompts**：`isolated-dev-workflow`、`gui-e2e-verify`

### CLI 子命令（`cabin [--json] <子命令>`）

- **初始化与宿主机**：`setup`、`skill <show|install>`、`doctor`、`blueprints`、`proxy-check`
- **计算舱管理**：`list`、`status`、`create`、`start`、`stop`、`delete`
- **执行与文件**：`exec`、`dispatch`、`push`、`pull`、`screen`、`open`
- **快照、网络与 MCP**：`snapshot`、`rollback`、`check`、`net-sync`、`mcp`

</details>

## 开发与验收

```bash
# 运行 Tier 1 门禁（Clippy、Rust 单测/集成测试、前端单测、Storybook DOM 几何审计、CLI 与 MCP 契约测试）
./scripts/verify.sh
```

跨版本验收默认从 `d9a3412` 编译升级前的 CLI/MCP。浅克隆若不含该提交，需用 `CABIN_LEGACY_BIN` 指向保留的旧版可执行文件，否则门禁会报告 REQ-033 未执行并失败。

内部架构与验收矩阵见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与 [docs/ACCEPTANCE-MATRIX.md](docs/ACCEPTANCE-MATRIX.md)。
