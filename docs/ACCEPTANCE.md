# Cabin 生产级验收标准框架（Acceptance Gate Framework）

本文档定义 Cabin 从核心引擎、CLI、MCP 协议到桌面端 UI 的全链路质量红线。所有改动必须在对应层级的门禁全部通过后才能提交、打包或发布，杜绝打补丁式修复。

---

## 一、四级自动化验收体系

| 门禁层级 | 命令 | 耗时 | 适用时机 | 覆盖范围 |
|---------|------|------|---------|---------|
| **Tier 1 · 快速全量门禁** | `./scripts/verify.sh` | 分钟级 | 每次 commit / push（pre-push hook 强制） | 静态红线、Clippy 零警告、Rust 单测、前端逻辑单测、TS/Vite/Storybook 构建、全状态 DOM 几何防裁切审计、CLI 沙箱集成测试、MCP 契约测试、RTM 棘轮门禁 |
| **Tier 2 · 免截图连续性** | `python3 scripts/test-mcp-continuity.py "$HOME/.local/bin/cabin" <运行中的舱名>` | ~55s | 调整 SSH、超时、执行与审计后 | 独立 MCP 连接先执行限时 sleep，随后连续 13 次核对返回值、失败记录、实例、网络和预览版本；不启停或切换计算舱，不申请录屏权限。 |
| **Tier 2 · 实机通信门禁** | `./scripts/verify.sh --live [cabin]` | 含 Tier 1 | 改动 SSH / 网络 / MCP 视觉 / 审计流后 | SSH ControlMaster 复用延迟 (<250ms)、命令超时熔断 (exit 124)、外网连通性与代理状态、MCP `cabin_screenshot` JPEG 图像契约、审计事件端到端落盘回读 |
| **Tier 3 · 首装与升级** | `bash scripts/test-first-run-ui.sh /Applications/Cabin.app /tmp/cabin-ui-verify --check-update --plan-image --exercise-pull --check-expiry` | 分钟级 | 首装、更新、登录、切舱或审计变更后 | 隔离 HOME、签名应用、GitHub 与 GHCR 真实元数据；用受控驱动验下载取消及切舱。不会实际安装 Homebrew 依赖、下载磁盘层、授权或启动新舱。 |
| **Tier 3 · 只读实时画面** | `bash scripts/test-live-view.sh /Applications/Cabin.app /tmp/cabin-ui-verify` | 分钟级 | 实时流、授权、窗口生命周期变更后 | 仅绑定回环 5900，端口被占用时停止。验合成 RFB 图像像素、四种断连和不代授权；不访问真实计算舱画面。 |
| **Tier 3 · 桌面 UI 冒烟门禁** | `./scripts/verify.sh --ui` | 含 Tier 1 | 改动桌面界面、签名打包安装后 | `codesign --verify --deep --strict`、窗口存活、全视图无障碍树遍历与交互（主工作台/活动日志/快照/体检/终端/Agent与MCP/宿主机环境/新建弹窗）、截图取证 |
| **Tier 4 · 全状态视觉与 RTM 治理** | `docs/ACCEPTANCE-MATRIX.md` + `npm run storybook` | 实时 | 任意需求增改前后 | Story 双视口检查、生产工作台交互与 RTM 逐项追踪。实际数量以 `audit_ui_layout.mjs`、`check_acceptance_ratchet.py` 本轮结果为准；有证据入口不等同于本轮已执行所有实机场景。 |

---

## 二、核心验收红线（严禁回退）

1. **稳定性红线**
   - 非测试 Rust 代码 **零** `.unwrap()` / `.expect()` / `panic!()`；
   - `cargo clippy --workspace --all-targets -- -D warnings` 及 Desktop Rust 侧均零警告；
   - 桌面前端禁止使用浏览器原生 `window.confirm` / `window.alert`。
2. **文案、信息架构与可读性红线**
   - 严禁在桌面 GUI 暴露开发者内部文案或 CLI/MCP 放行参数（如 `Pi Skill`、`--allow-proxy-risk`、`CABIN_ALLOW_PROXY_RISK`）；
   - 全仓 `.css` 与 `.tsx` 零未定义 CSS 变量引用；
   - 所有主视图、卡片列表行（`.group-row` / `.check-row`）在宽/窄双视口下必须保证零横向溢出、零右侧状态挤飞、零长提示横裁（由 `scripts/audit_ui_layout.mjs` 程序化硬断言守护）；
   - 所有新增核心业务需求必须同步登记到 `docs/ACCEPTANCE-MATRIX.md` 并绑定真实测试证据，受 `scripts/check_acceptance_ratchet.py` 棘轮门禁约束。
3. **网络与通信契约**
   - 正常联网态静默显示；只有确认舱内代理端口不通才重建隧道。身份不符需核对密钥，其他探测异常可重新检查；
   - SSH ControlMaster 复用后单次命令延迟 `< 250ms`；达到等待上限时必须终止本次 SSH 客户端并返回 `exit_code = 124`，不得因共享通道持有管道而阻塞 MCP stdio。不可据此推断远程任务已退出，禁止自动重放；
   - MCP Server 完整支持协议协商（`2025-06-18` / `2025-03-26` / `2024-11-05`）、17 项 Tools（含 `image/jpeg` 视觉截屏）、Resources 与 Prompts。命令及派发按实际退出码记录成功或失败，不在活动日志保存命令、提示词或输出。
