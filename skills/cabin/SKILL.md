---
name: cabin
description: Manage hardware-isolated local macOS compute cabins (`cabin` CLI / MCP) where AI agents can develop, build, and run GUI/audio E2E tests without ever touching the host OS or stealing host mouse, keyboard, audio, or clipboard. Use whenever a user wants to create/start/stop/switch an isolated project VM ("建个隔离舱"、"在隔离环境跑"、"别抢我鼠标"、"回滚计算舱"、"接管舱内桌面"、"拉出舱内产物"), or when performing destructive/GUI/audio automation safely off the host.
---

# Cabin — 独立隔离计算舱

Cabin 为每个项目提供一台完整独立的 macOS 计算舱（基于 Apple `Virtualization.framework` / Tart + APFS CoW），默认开启**硬件四隔离**（后台无窗、音频屏蔽、剪贴板屏蔽、文件系统隔离），绝不抢宿主机鼠标、键盘、焦点与扬声器。

## 标准安全工作流

1. **先体检底座与活跃配额**：
   ```bash
   cabin doctor
   cabin list
   ```
2. **创建项目计算舱**（按需选 `macos-gui-audio` 或 `macos-dev`）：
   ```bash
   cabin create <name> --blueprint macos-gui-audio --cpu 2 --memory 4096
   ```
3. **后台静默启动**（16GB 宿主机默认活跃上限 1 台，带 `--switch` 自动停旧拉新）：
   ```bash
   cabin start <name> --switch
   ```
4. **高风险改动前先打 APFS 秒级快照**：
   ```bash
   cabin snapshot <name> before-change
   ```
   若舱内改崩，秒级还原：
   ```bash
   cabin rollback <name> before-change
   ```
5. **在舱内干活 / 派活给舱内 Agent**：
   ```bash
   cabin exec <name> -- <command>
   cabin exec -A <name> -- git pull   # -A 转发宿主机 SSH Agent，不裸拷私钥
   cabin dispatch <name> "你的任务指令" --workdir ~/project
   ```
6. **无感查看画面或人类随时接管**：
   ```bash
   cabin screen <name>   # 抓 PNG 到 ~/.cabin/previews/<name>.png，零焦点干扰
   cabin open <name>     # 拉起 macOS 原生屏幕共享窗口供人类接管
   ```
7. **交付产物到宿主机收件箱（`~/.cabin/artifacts/<name>/`）**：
   ```bash
   cabin pull <name> /remote/path/App.dmg
   ```
8. **用完释放宿主机内存**：
   ```bash
   cabin stop <name>
   ```

## MCP 接入

任意支持 MCP 的宿主机 Agent 均可直接运行 `cabin mcp`（stdio JSON-RPC 2.0）获得全部 13 个计算舱控制工具。
