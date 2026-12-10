# Cabin 生产级验收标准框架（Acceptance Gate Framework）

本文档定义 Cabin 从核心引擎、CLI、MCP 协议到桌面端 UI 的全链路质量红线。所有改动必须在对应层级的门禁全部通过后才能提交、打包或发布，杜绝打补丁式修复。

---

## 一、四级自动化验收体系

| 门禁层级 | 命令 | 耗时 | 适用时机 | 覆盖范围 |
|---------|------|------|---------|---------|
| **Tier 1 · 快速全量门禁** | `./scripts/verify.sh` | ~15s | 每次 commit / push（pre-push hook 强制） | 静态红线、Clippy 零警告、Rust 单测、前端逻辑单测、TS/Vite 构建、Storybook 构建、CLI 沙箱集成测试、MCP 全协议契约测试 |
| **Tier 2 · 实机通信门禁** | `./scripts/verify.sh --live [cabin]` | ~5s | 改动 SSH / 网络 / MCP 视觉 / 审计流后 | SSH ControlMaster 复用延迟 (<250ms)、命令超时熔断 (exit 124)、外网连通性与代理状态、MCP `cabin_screenshot` JPEG 图像契约、审计事件端到端落盘回读 |
| **Tier 3 · 桌面 UI 冒烟门禁** | `./scripts/verify.sh --ui` | ~15s | 改动桌面界面、签名打包安装后 | `codesign --verify --deep --strict`、窗口存活、全视图无障碍树遍历与交互（主工作台/活动日志/快照/体检/终端/Agent与MCP/宿主机环境/新建弹窗）、截图取证 |
| **Tier 4 · 全状态视觉评审（Storybook）** | `cd desktop && npm run storybook` | 实时 | 任意 UI / 交互改动前后的全状态核验 | 22 个交互式 Story 完整覆盖正常态、外网降级重连条、顶部通知条滚动不裁切、配额满切换、重名与超长镜像名防溢出、空底座引导、高危操作确认弹窗、全窗接管等全场景 |

---

## 二、核心验收红线（严禁回退）

1. **稳定性红线**
   - 非测试 Rust 代码 **零** `.unwrap()` / `.expect()` / `panic!()`；
   - `cargo clippy --workspace --all-targets -- -D warnings` 及 Desktop Rust 侧均零警告；
   - 桌面前端禁止使用浏览器原生 `window.confirm` / `window.alert`。
2. **文案与信息架构红线**
   - 严禁在用户界面出现开发者内部视角文案（如 `Pi Skill`、原始 markdown 反引号等）；
   - 所有主视图必须保证 `.main-body` 在任意窗口尺寸、顶部叠加通知条或外网降级条时完整可滚动，严禁内容卡片被压缩裁切；
   - 所有弹窗内 `<select>` / `<input>` 严格约束在容器宽度内，禁止超长镜像名撑破布局。
3. **网络与通信契约**
   - 正常联网态静默显示，不设冗余手动同步按钮；仅当外网异常降级时展示清晰提示条与「重新连接外网」操作；
   - SSH ControlMaster 复用后单次命令延迟 `< 250ms`；超时命令必须被强杀并返回 `exit_code = 124`，不得阻塞 MCP stdio；
   - MCP Server 完整支持协议协商（`2025-06-18` / `2025-03-26` / `2024-11-05`）、16 项 Tools（含 `image/jpeg` 视觉截屏）、Resources 与 Prompts，且每次调用自动落盘审计事件。
