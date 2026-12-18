# Cabin 架构设计

> **把“虚拟机”重新做成 AI Agent 时代的独立隔离计算舱**：每个项目住进一台拥有独立键鼠、屏幕、音频、剪贴板和系统环境的完整小电脑；宿主机保持绝对干净，只做总控监控、人工随时接管与最终用户视角验收。

## 1. 核心原则

1. **手动原生窗口与自动化分开**：桌面端、CLI 和 MCP 共用 `CabinManager::launch`，不绕过代理保护、配额、收件箱和 USB 隔离。只有本次启动使用显式参数，运行中拒绝改模式。`tart_window` 从进程 argv 匹配唯一目标 VM，运行参数未知时不以注册表代替；对使用[内置接管引擎](../runtime/tart/README.md)的实例，`open` 根据目标 VM 的进程参数、config.json 独占锁、Unix 套接字对端 UID/PID 校验身份，在运行进程内创建或恢复唯一的 `VZVirtualMachineView` 并核对前台。旧版有窗进程只按 PID 激活，`open --vnc` 另行走系统屏幕共享。共享音频包含输入和输出，剪贴板需要 Guest Agent，均非热插拔。
1. **硬件四隔离默认开启**：后台无窗启动（`--no-graphics`）+ 音频屏蔽（`--no-audio`）+ 剪贴板屏蔽（`--no-clipboard`）。舱内做任何 GUI 点击、桌面 E2E、音频播放都不会抢宿主机的鼠标、键盘、焦点和扬声器。
2. **独立于任意 Agent 框架**：不绑定 Pi、不绑定 FlyAgent、不绑定 Claude Code。对外统一暴露 **单二进制 CLI**、**标准 stdio MCP Server（`cabin mcp`）** 与 **Skill**；桌面端直接调用同一核心，提供环境准备、启停、接管、终端、日志与 Agent 配置。
3. **资源守卫与防搞坏护栏**：
   - 宿主机活跃配额守卫（低于 32 GB 的宿主机默认同时活跃 1 台，32 GB+ 默认 2 台），所有运行中的虚拟机均占配额。`--switch` 仅适用于单舱配额下唯一运行且进程与磁盘锁匹配的受管舱，桌面确认绑定名称、实例和 PID，停止失败或未释放配额则不启动目标舱；
   - APFS 写时复制快照：运行中的舱先检查代理，再短暂停机，保存后尝试恢复运行；内存中的任务不会续跑。同名快照先克隆、校验、保存注册表，再清理旧副本。旧记录有多个磁盘归属时拒绝操作；
   - 回滚先校验新副本、保留原盘，再切换并核验。切换失败尝试恢复原名，无法恢复时按报错核对 `.before-` 保留盘。回滚成功后舱保持停止，SSH 主机身份记录保留。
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
             • manager.rs  生命周期、APFS 快照/回滚、派活、产物、显式屏幕共享
             • tart_window.rs  核验运行实例、请求接管、聚焦窗口
             • mcp.rs      标准 JSON-RPC 2.0 stdio MCP Server
                                    ▼
             Apple Virtualization.framework (via Tart) + APFS CoW
```

## 3. 演进里程碑

- **M1（已交付）**：纯 Rust 核心 + 单二进制 CLI (`cabin`) + 内置 stdio MCP (`cabin mcp`) + Agent Skill + 真实隔离 VM 端到端自测闭环。
- **M2（已交付）**：Tauri 2 菜单栏 + 极简总控 UI（直接链接 `cabin-core` crate）：卡片列表、手动单次截图与本地缓存预览（状态同步不触发舱内截图）、一键启停/切换/快照回滚/弹出原生桌面接管/打开产物收件箱。0.2.1 的单个 `.dmg` 内置接管引擎和命令行，已签名、公证；完整 Tart 和 macOS 镜像另备。
- **M3（演进）**：多舱分时任务队列（Time-Sharing Scheduler）、自定义 YAML 配方导入与凭据网关。
