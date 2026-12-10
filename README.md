# Cabin

**给 AI Agent 的独立隔离计算舱**——把键鼠、屏幕、音频、剪贴板与开发环境完整复制一份隔离给每个项目，绝不打扰宿主机面前正在工作的你。

- 纯 Rust 单二进制（无 Node 运行时依赖），内置标准 **MCP Server**（`cabin mcp`），任意宿主 Agent（Pi / FlyAgent / Claude Code）零改造接入。
- 默认**硬件四隔离**：后台静默运行，不抢鼠标、不抢键盘、不响宿主机扬声器、不污染宿主机剪贴板。
- 需要人工介入时，一条命令 `cabin open <name>` 拉起 macOS 原生屏幕共享随时接管，关窗即交回后台。

## 快速开始

```bash
# 1. 环境体检
cabin doctor

# 2. 为项目创建一个隔离计算舱（基于本机黄金底座秒级 APFS 克隆）
cabin create chatfly-dev --blueprint macos-gui-audio --cpu 2 --memory 4096

# 3. 后台静默启动（零鼠键/声音打扰）
cabin start chatfly-dev --switch

# 4. 在舱内执行命令 / 给舱内 Agent 派活
cabin exec chatfly-dev -- uname -a
cabin dispatch chatfly-dev "运行全量测试并总结结果" --workdir ~/chatfly

# 5. 高风险改动前秒级快照，玩崩一键回滚
cabin snapshot chatfly-dev before-refactor
cabin rollback chatfly-dev before-refactor

# 6. 无感抓一张桌面预览图，或一键人工接管桌面
cabin screen chatfly-dev
cabin open chatfly-dev

# 7. 把舱内打包好的 .dmg 拉到宿主机收件箱验收
cabin pull chatfly-dev ~/chatfly/dist/Chatfly.dmg
```

## 接入任意 Agent（MCP）

在支持 MCP 的客户端（FlyAgent / Claude Code / Cursor 等）配置一条命令即可：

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
