# Cabin 架构设计

> **把“虚拟机”重新做成 AI Agent 时代的独立隔离计算舱**：每个项目住进一台拥有独立键鼠、屏幕、音频、剪贴板和系统环境的完整小电脑；宿主机保持绝对干净，只做总控监控、人工随时接管与最终用户视角验收。

## 1. 核心原则

1. **手动原生窗口与自动化分开**：桌面启动选项与 CLI `--native` 共用 `start_with_mode`，不绕过代理保护、配额、收件箱和 USB 隔离。只有本次启动使用显式参数，运行中拒绝改模式。`tart_window` 从进程 argv 匹配唯一目标 VM，运行参数未知时不以注册表代替；安装[独立运行引擎](../runtime/tart/README.md)后，`open` 根据目标 VM 的进程参数、config.json 独占锁、Unix 套接字对端 UID/PID 校验身份，在运行进程内创建或恢复唯一的 `VZVirtualMachineView` 并核对前台。旧版有窗进程只按 PID 激活，`open --vnc` 另行走系统屏幕共享。共享音频包含输入和输出，剪贴板需要 Guest Agent，均非热插拔。
1. **硬件四隔离默认开启**：后台无窗启动（`--no-graphics`）+ 音频屏蔽（`--no-audio`）+ 剪贴板屏蔽（`--no-clipboard`）。舱内做任何 GUI 点击、桌面 E2E、音频播放都不会抢宿主机的鼠标、键盘、焦点和扬声器。
2. **独立于任意 Agent 框架**：不绑定 Pi、不绑定 FlyAgent、不绑定 Claude Code。对外统一暴露 **单二进制 CLI**、**标准 stdio MCP Server（`cabin mcp`）** 与 **Skill**；UI（M2）只做极简状态监控与一键人工接管。
3. **资源守卫与防搞坏护栏**：
   - 宿主机活跃配额守卫（16 GB 宿主机默认同时活跃 1 台，32 GB+ 默认 2 台），所有运行中的虚拟机均占配额。`--switch` 仅适用于唯一运行且进程与磁盘锁匹配的受管舱，桌面确认绑定名称、实例和 PID，停止失败或未释放配额则不启动目标舱；
   - 秒级 APFS CoW 快照与回滚（高风险改动前先快照，玩崩 3 秒还原）。
4. **凭据与产物边界清晰**：
   - 宿主机私钥不裸拷进舱，通过 SSH Agent 转发按需授权；
   - 构建产物（`.dmg` / 报告 / 截图）通过 `cabin pull` 投递到 `~/.cabin/artifacts/<name>/` 收件箱。

## 2. 分层结构

```text
  [宿主 Agent: Pi / FlyAgent / Claude Code]      [人类: 极简监控 & 随时接管]
                     │                                      │
          CLI / `cabin mcp` / Skill                 M2 Tauri 2 Cockpit UI
                     └──────────────┬───────────────────────┘
                                    ▼
                        crates/cabin-core (Rust)
             • config.rs   ~/.cabin 注册表、配方、宿主机资源守卫
             • tart.rs     Tart / Virtualization.framework 适配层
             • ssh.rs      SSH 执行、Agent 转发、SCP、零打扰截屏
             • manager.rs  生命周期、APFS 快照/回滚、派活、拉取产物、VNC 接管
             • mcp.rs      标准 JSON-RPC 2.0 stdio MCP Server
                                    ▼
             Apple Virtualization.framework (via Tart) + APFS CoW
```

## 3. 演进里程碑

- **M1（当前）**：纯 Rust 核心 + 单二进制 CLI (`cabin`) + 内置 stdio MCP (`cabin mcp`) + Agent Skill + 真实隔离 VM 端到端自测闭环。
- **M2（下一阶段）**：Tauri 2 菜单栏 + 极简总控 UI（直接链接 `cabin-core` crate）：卡片列表、手动单次截图与本地缓存预览（状态同步不触发舱内截图）、一键启停/切换/快照回滚/弹出原生桌面接管/打开产物收件箱，并打成轻量 Developer ID 签名 `.dmg`。
- **M3（演进）**：多舱分时任务队列（Time-Sharing Scheduler）、自定义 YAML 配方导入与凭据网关。
