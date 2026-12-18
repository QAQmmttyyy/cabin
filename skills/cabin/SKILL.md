---
name: cabin
description: Manage hardware-isolated local macOS compute cabins (`cabin` CLI / local stdio MCP) where AI agents can develop, build, and run GUI/audio E2E tests without touching the host OS or stealing host mouse, keyboard, audio, or clipboard. Use whenever a user wants to create/start/stop/switch an isolated macOS VM ("建个隔离舱"、"在隔离环境跑"、"别抢我鼠标"、"回滚计算舱"、"接管舱内桌面"、"拉出舱内产物"、"配置 Cabin MCP"), or when performing GUI/audio/destructive automation safely off the host.
---

# Cabin — 独立隔离计算舱引擎

Cabin 为每个项目提供一台完整独立的 macOS 计算舱（Apple `Virtualization.framework` / Tart + APFS 写时复制），默认开启**硬件四隔离**（后台无窗、音频屏蔽、剪贴板屏蔽、文件系统隔离），绝不干扰宿主机鼠标、键盘、屏幕焦点与扬声器。

## 首次初始化与环境确认

```bash
cabin setup          # 自动准备 ~/.cabin 目录、免密 SSH 密钥与本机 Skill
cabin doctor         # 检查 Tart、底座镜像、磁盘空间与活跃配额
cabin list           # 查看现有计算舱与运行状态
```

`setup` 仅准备本机文件，不代表已授权登录。`doctor` 即使缺少 Tart 也可用；`inventory_available:false` 时运行状态未知，不得据此启动、切换或删除。新舱依次使用显式密钥、`default_ssh_key`、Cabin 专用密钥；只授权公钥，不复制私钥。状态和 MCP 列表不返回屏幕共享密码，升级后重连旧 MCP 客户端。

用 `cabin login-check <name> --json` 新建独立 SSH 连接执行 `id -un` 核对实际账号，不授权、不转发 Agent。拒绝登录时由用户核对「概览 → 查看登录公钥」、舱内远程登录和该账号的公钥授权，不代改权限。SSH 首次连接按舱记录主机密钥，后续严格核对。若提示「无法确认 SSH 主机身份」，停止连接操作，通过可信的计算舱窗口核验指纹；不要删除或替换 `known_hosts`、绕过校验、重建隧道或重启计算舱来处理。派发任务不自动转发 SSH Agent，仅在已获授权时使用 `cabin exec <name> -A -- <command>` 或 `forward_agent: true`。

## 标准安全工作流（MCP 优先，CLI 等价）

1. **查看可用场景模板与计算舱**：
   - MCP：读取资源 `cabin://blueprints`、`cabin://cabins` 或调用 `cabin_doctor` / `cabin_list`
   - CLI：`cabin blueprints` / `cabin list`
2. **创建隔离计算舱**（不传 `blueprint`/`base_image` 时自动匹配最佳可用模板与系统镜像）：
   - `macos-gui-audio`：桌面应用与音频 E2E 隔离舱（默认 2C / 4GB，虚拟声卡与权限需在镜像中另行确认）
   - `macos-dev`：通用 macOS 代码研发舱（默认 4C / 6GB）
   ```bash
   cabin create <name> --blueprint macos-gui-audio --project <project>
   ```
3. **后台静默启动**（低于 32 GB 默认活跃上限 1 台，否则 2 台；`--switch` 仅限单舱配额且仅有一个可核验的受管舱，多舱或外部虚拟机需单独处理）：
   ```bash
   cabin start <name>
   ```
   不自动加 `--switch` 或 `auto_switch:true`：只有重新确认运行实例并获得停止该舱的明确授权后才可切换，会中断其中的任务。未配置代理或代理端口可达时直接启动，不因为检测到本机代理而请求确认。若复查后仍无法连接，说明当前检查结果，不推断原因；仅用户明确同意本次继续时才用 `--allow-proxy-risk`。不要用重复启动绕过代理变更保护。
   启动时自动挂载共享收件箱 `~/.cabin/artifacts/<name>` → 舱内 `/Volumes/My Shared Files/inbox`，并自动桥接宿主机外网代理。
   仅用户明确要求手动操作时，用 `cabin status <name> --json` 判断实际能力。`detachable:true` 表示当前可随时 `cabin open <name>` 或 `cabin_open(name, user_requested:true)` 接管，关闭窗口不停止任务。`window_runtime:true` 只代表下次启动支持；旧进程 `detachable:false` 且 `running_mode.native:true` 仍可接管，但只能最小化，关窗会停机。旧后台舱不能热切换，禁止为了接管擅自重启。`running_mode:null` 不能推断已隔离。停止状态默认 `cabin start <name>` 后按需 `open`，`--native` 仅用于明确要求立即显示窗口。`--vnc` 只在明确需要屏幕共享时使用。仅经明确授权才加 `--share-audio`（输入及输出）或 `--share-clipboard`（双向，需要 Guest Agent），仅本次启动有效，接管不改变共享状态。
4. **需要快照时先确认可以停机**。`cabin snapshot <name> before-change` 或 `cabin_snapshot` 会让运行中的舱短暂停机，再尝试重启；不会续跑原进程。先确认工作已保存、任务已结束、用户允许停机。使用新标签以免替换旧快照。代理异常时不要强制重启。操作后核对 `cabin status <name> --json` 和登录状态，再继续工作。
5. **在舱内执行命令 / 视觉验收 / 网络自愈**：
   - MCP：`cabin_dispatch`（`workdir`）与 `cabin_exec`（`cwd`、`timeout_secs`）都要检查 `exit_code`，仅 0 表示成功。超时返回 124，舱内任务可能仍在运行，先核对结果，不自动重放。另有 `cabin_screenshot`（直接返回 JPEG 图像块）、`cabin_net_sync`、`cabin_events`
   - CLI：
     ```bash
     cabin exec <name> -- <command>
     cabin exec <name> -A -- git pull   # 仅经授权转发宿主机 SSH Agent，绝不拷贝私钥入舱
     cabin screen <name> --json         # 成功后只读取本次响应的 preview_path，切勿拼接或复用旧缓存路径
     cabin net-sync <name>              # 异常断网时一键重建宿主机代理桥接
     ```
   截图需显式请求，舱内可能询问录屏权限。所有舱只同步新版发布的截图，请同步升级桌面端与 CLI，并重启旧 MCP 服务。旧版返回的图片不会更新工作台。需要独立副本时，用 `--out` 指定文件或已有目录（目录内文件名为 `cabin_preview.png`），仍以响应中的 `preview_path` 为准。
6. **交付产物到宿主机收件箱（`~/.cabin/artifacts/<name>/`）**：
   - 舱内直接写入 `/Volumes/My Shared Files/inbox/`，或从宿主机执行 `cabin pull <name> /remote/path/App.dmg`。
7. **回滚不是自动清理步骤**。先导出产物，只有用户明确授权放弃快照后的改动才用 `cabin rollback <name> before-change` 或 `cabin_rollback`。成功后保持停止，按需获准启动并重新验证登录。失败时按提示核对 `.before-` 原盘，禁止删除或重建同名舱。
8. **确认任务结束且允许停机后再释放宿主机内存**：
   ```bash
   cabin stop <name>
   ```

## MCP Server 接入（本机 stdio）

Cabin 提供本机 stdio MCP Server（无需联网下载），支持协议协商（`2025-06-18` / `2025-03-26` / `2024-11-05`）、17 项工具（含按需接管和 JPEG 视觉截屏）、Resources 与 Prompts：

```json
{
  "mcpServers": {
    "cabin": {
      "command": "/Users/<you>/.local/bin/cabin",
      "args": ["mcp"]
    }
  }
}
```

`cabin setup` 仅补缺失指南。以下显式同步命令会覆盖已有指南，先备份定制内容；不修改 FlyAgent 的 `mcp.json`：
```bash
cabin skill install
```
