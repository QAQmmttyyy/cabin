<img src="desktop/src/cabin-icon.png" width="52" height="52" alt="Cabin 图标" />

# Cabin

**让 AI 在另一台 Mac 里工作，你继续用自己的桌面。** 简体中文 · [English](README.en.md)

[下载 Cabin 0.2.1 安装盘](https://github.com/QAQmmttyyy/cabin/releases/download/v0.2.1/Cabin-0.2.1-macos-arm64.dmg) · [SHA-256 校验](https://github.com/QAQmmttyyy/cabin/releases/download/v0.2.1/SHA256SUMS.txt) · [发行说明](https://github.com/QAQmmttyyy/cabin/releases/latest)

**Apple Silicon · macOS 13+ · 已通过 Apple 公证**。接管引擎和命令行已内置，只需一个 Cabin 安装盘。运行计算舱还需完整的 [Tart](https://tart.run/) 管理工具和 macOS 镜像，首次使用时可按引导准备。

每个项目使用独立的 macOS 虚拟机。Agent 在舱内构建、操作界面和测试音频，默认不占用宿主机的鼠标、键盘、屏幕、声音或剪贴板。需要人工操作时点「接管」。**支持随时接管的实例关窗后继续运行**，要结束它请点「停止」。

<img src="docs/assets/cabin-workspace.png" alt="工作台示例：接管、最近活动、收件箱与下次启动的共享设置" />

## 从安装到第一条命令

1. 把 `Cabin.app` 拖入「应用程序」并从那里打开。按引导检查环境、准备专用密钥。可用已有 Homebrew 安装 Tart，或从 [Tart 官网](https://tart.run/) 手动安装后重新检测。镜像下载前会显示预计大小和空间余量。安装和下载都需确认，可取消，已安装的依赖和缓存可能保留。
2. 选择不含私人资料的测试镜像，创建计算舱，点「启动计算舱」→「接管」。如果出现启动方式选择，选「打开窗口，手动操作」→「启动并接管」。**不需要打开屏幕共享、麦克风或共享剪贴板。**
3. 首次登录尚未授权时，在舱内「系统设置 → 通用 → 共享」为目标账号开启远程登录。在 Cabin「概览 → 查看登录公钥」取得整行公钥，用纯文本文件经收件箱传入，在舱内 `/Volumes/My Shared Files/inbox` 核对后，**只追加**到该账号的 `~/.ssh/authorized_keys`。不要复制私钥或覆盖已有授权。
4. 回到「概览」点「验证登录」，通过后在「终端」执行 `sw_vers`。验证使用独立 SSH 连接运行 `id -un` 核对账号，不代授权，也不代表外网可用。详见[安装说明](docs/INSTALL.txt)。

## 升级和命令行

- 从 0.2.0 升级：等任务结束，退出旧管理程序，替换应用。保留 `~/.cabin`、镜像和原有计算舱。运行中的旧实例不会自动换引擎。
- 需要 CLI 或 Agent 时，打开「Agent 与 MCP」→「安装命令行」或「同步命令行」。只管理 `~/.local/bin/cabin`，不覆盖符号链接、其他安装路径或未通过验证的文件。不改 shell 配置；找不到命令时执行 `export PATH="$HOME/.local/bin:$PATH"`。
- 「检查版本」比较本机签名和构建标识。同步保留一份旧 CLI（`~/.local/bin/.cabin-previous`），回退不影响应用或虚拟机。**等任务结束后在客户端重连 Cabin MCP**，再检查版本。新握手成功不代表旧进程已更新；只检测从该绝对路径直接启动的 MCP。
- 「宿主机环境 → 检查更新」查询 GitHub 正式版并可打开发布页，不自动下载安装。

## 用命令行工作

先运行 `cabin doctor`。缺少 Tart 也能诊断；`inventory_available: false` 表示状态未知，不等于没有运行中的舱。`cabin setup` 准备本机目录、专用密钥和缺失的指南，不安装依赖、下载镜像或授权登录。新舱按 `--ssh-key`、`default_ssh_key`、Cabin 专用密钥的顺序选择，不自动借用个人默认密钥。

以下示例假设已准备好可登录的测试镜像。将 `my-test-base` 换成实际底座名，已有舱跳过创建，替换示例名称；首次授权见上文。逐步执行，检查每步结果。

```bash
cabin doctor
cabin setup
cabin create my-app-dev --base my-test-base --blueprint macos-gui-audio --cpu 2 --memory 4096
cabin start my-app-dev
cabin login-check my-app-dev --json
cabin exec my-app-dev -- sw_vers
```

- 手动接管：`cabin open my-app-dev`。在停止状态下可用 `cabin start my-app-dev --native` 启动并立即显示窗口。`cabin open my-app-dev --vnc` 是单独的系统屏幕共享选项，不是默认接管方式。
- 派发：舱内已安装并配置 `pi`、目录存在时，执行 `cabin dispatch my-app-dev "运行测试并汇总失败原因" --workdir /Users/admin/project`。默认使用 `pi -p`。
- 交付：将文件放入舱内 `/Volumes/My Shared Files/inbox`，或运行 `cabin pull my-app-dev /Users/admin/project/dist/App.dmg`。宿主机收到的文件在 `~/.cabin/artifacts/my-app-dev/`。路径应换成实际的**舱内绝对路径**，不要让宿主 shell 展开 `~`。

### 快照与回滚会中断任务

创建快照前先保存工作、等任务结束。运行中的舱会短暂停机，随后尝试恢复运行，**不会续跑原进程**。启动前代理检查未通过时不会为快照停舱。同名快照先校验新副本并保存记录，成功后才清理旧副本。

```bash
cabin snapshot my-app-dev before-refactor
cabin status my-app-dev --json
```

**只有确实要放弃快照后的磁盘改动时才执行回滚**，先导出所需文件。回滚会保留快照，成功后计算舱保持停止。若切换失败且提示原盘保留在 `.before-` 名称下，先核对磁盘，不要删除或重建同名舱。

```bash
cabin rollback my-app-dev before-refactor
# 确认回滚成功，需要继续工作时再启动
cabin start my-app-dev
cabin login-check my-app-dev --json
```

### 接管、共享和预览

- `cabin status my-app-dev --json` 中 `detachable: true` 才表示本次可随时接管，红钮、⌘W、⌘Q 只关接管窗口。`window_runtime` 是下次启动能力。旧窗口请最小化，直接关闭可能停舱；旧后台实例不能热切换。`running_mode: null` 表示停止或参数未知，不是隔离证明。
- 「下次从这里启动」自动保存声音和剪贴板设置，不影响本次。保存工作后可「重启并应用」。CLI 启动时与 `--native` 同用的 `--share-audio`（扬声器和麦克风）和 `--share-clipboard`（双向，需 Guest Agent）只影响本次启动。屏幕共享的剪贴板需另行控制。
- 「实时画面」只读，与 `--vnc` 一样需要舱内已启用屏幕共享。Cabin 不代开远程管理。离开工作台、关闭管理窗口或实例变化时断开画面，任务继续。普通状态不返回密码；**`~/.cabin/registry.json` 仍可能包含明文凭据，请勿分享或复用个人密码。**
- 工作台不会自动截图。无图时展示最近活动和收件箱最近三项，不推断任务进度。点「截图一次」、执行 `cabin screen my-app-dev --json` 或调用 `cabin_screenshot` 才采集，舱内可能提示录屏权限。读取返回的 `preview_path`，不要拼接缓存路径。旧客户端写入的图不会更新工作台；升级后手动截一次即可。`--out` 可指定普通文件或已有目录，目录内文件名为 `cabin_preview.png`，不要指向配置、镜像或受管目录。

| 舱内终端：工作目录、耗时与退出码 | Agent 接入：新握手与旧进程提醒 |
| --- | --- |
| <img src="docs/assets/cabin-terminal.png" alt="终端示例：成功命令和失败退出码" /> | <img src="docs/assets/cabin-agent-mcp.png" alt="接入示例：17 个工具、4 个资源（含一个舱的状态）和 2 个工作流" /> |

以上界面使用示例数据。点击图片可查看大图。

### 配额、网络与身份

- 默认同时运行上限：内存低于 32 GB 为 1 台，否则 2 台。所有运行中的虚拟机均计入。只有确认允许中断唯一受管舱，且配额为 1、进程与磁盘锁核验一致时才用 `--switch`。
- 无代理或端口可达时直接启动，失败后复查两次，仍不可达才询问。原有代理变更或中断会暂停新命令和派发，不停舱。端口可达不等于外网可用；隧道未确认连通时不下发新的代理设置。
- SSH 首次信任（TOFU）：先无凭据握手，按舱记录到 `~/.cabin/known_hosts/<舱名>`，之后严格核验。换 IP、停止和回滚不重置身份，删除舱才清除记录。身份不符请先停止连接，经可信窗口用 `ssh-keygen -lf` 比对舱内 `/etc/ssh/ssh_host_*_key.pub` 与本机记录，不要直接删记录或绕过检查。仅明确授权后使用 `cabin exec my-app-dev -A -- git pull` 或 `forward_agent: true`；派发默认不转发 SSH Agent。

## 接入 AI Agent（MCP）

在「Agent 与 MCP」测试连接，可为 Claude Code、Cursor、Claude Desktop、Codex 写入配置，保留其他条目。手动配置时复制页面上的绝对路径，或将下例的 `demo` 换成本机用户名。`cabin skill show` 查看内置指南；`cabin skill install` 会更新已有指南（包括已接入的 FlyAgent），请先备份定制内容，不会改写 FlyAgent 的 `mcp.json`。

```json
{
  "mcpServers": {
    "cabin": { "command": "/Users/demo/.local/bin/cabin", "args": ["mcp"] }
  }
}
```

`cabin_open` 仅在用户要求时传 `user_requested: true`。`cabin_exec`、`cabin_dispatch` 以 `exit_code` 为准，只有 `0` 成功。`cabin_exec` 支持 `cwd` 和等待上限 `timeout_secs`；`cabin_dispatch` 使用 `workdir`。返回 `124` 不代表远端任务已停止，不要自动重放。执行和派发的活动日志不写入命令、提示或输出；读取旧记录时隐藏旧命令与提示，不改写历史文件。

<details>
<summary>17 个 MCP 工具、资源、工作流与 CLI 速查</summary>

| 分类 | MCP 工具 |
| --- | --- |
| 生命周期 | `cabin_doctor`、`cabin_list`、`cabin_create`、`cabin_start`、`cabin_open`、`cabin_stop`、`cabin_delete` |
| 执行与视觉 | `cabin_exec`、`cabin_dispatch`、`cabin_screenshot`（JPEG） |
| 快照与文件 | `cabin_snapshot`、`cabin_rollback`、`cabin_push`、`cabin_pull` |
| 网络、体检与审计 | `cabin_check`、`cabin_net_sync`、`cabin_events` |

- 基础资源：`cabin://cabins`、`cabin://blueprints`、`cabin://events`。每列出一台舱，多一个状态资源。按舱模板：`cabin://cabin/{name}/status`、`cabin://cabin/{name}/health`。
- 工作流：`isolated-dev-workflow`、`gui-e2e-verify`。执行前确认可以停舱，回滚需单独确认。
- CLI：`setup`、`skill`、`doctor`、`blueprints`、`proxy-check`、`list`、`status`、`login-check`、`create`、`start`、`stop`、`delete`、`exec`、`dispatch`、`push`、`pull`、`screen`、`open`、`snapshot`、`rollback`、`check`、`net-sync`、`mcp`。

</details>

## 源码构建与验收

安装发行版无需 Rust 或 Node.js。开发使用 Rust、Node.js 和 Tauri 2。仅构建桌面应用不会自动封入发行版的签名助手；[引擎构建](runtime/tart/README.md)和[正式封盘](docs/ACCEPTANCE.md)有单独步骤。

```bash
cargo install --locked --path crates/cabin-cli
(cd desktop && npm ci && npm run tauri build -- --bundles app -- --locked)
./scripts/verify.sh
```

跨版本验收默认从 `d9a3412` 编译旧 CLI/MCP。浅克隆不含该提交时设置 `CABIN_LEGACY_BIN` 指向旧版可执行文件。参阅[架构](docs/ARCHITECTURE.md)和[验收矩阵](docs/ACCEPTANCE-MATRIX.md)。

## 许可

Cabin 自有代码采用 [MIT](LICENSE)。内置接管引擎中的 Tart 2.43.0 及其衍生部分适用 [FSL-1.1-ALv2](runtime/tart/LICENSE)，不因 Cabin 采用 MIT 而改为 MIT。再分发须保留许可与版权声明，并遵守许可定义的商业竞争用途限制。详见[引擎说明](runtime/tart/README.md)。
