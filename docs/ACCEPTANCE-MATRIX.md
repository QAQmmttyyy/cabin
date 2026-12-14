# Cabin 业务验收矩阵（RTM · Requirements Traceability Matrix）

> **工程理论依据**：基于 **RTM（需求可追溯矩阵）** + **ISO/IEC 29119 风险驱动分层测试** + **质量棘轮（Quality Ratchet）** 构建。
> 每一条核心业务需求（`REQ-xxx`）必须 1:1 绑定「实现代码路径 + 真实可执行测试证据」，由 `scripts/check_acceptance_ratchet.py` 在每次 `./scripts/verify.sh` 中自动校验——**禁止假勾选、禁止覆盖率回退、禁止 UI 裁切与内部术语泄露**。

## 覆盖率棘轮基线

- **基线下限（Ratchet Floor）**：`26` 条 `covered`（只升不降）
- **允许未覆盖缺口（Allowed Gaps）**：`0`

---

## 全量业务验收追踪矩阵

| Req ID | 业务域 | 验收标准（用户可见 / 契约行为） | 代码入口 | 自动验收证据（文件::标识） | 层级 | 状态 |
|---|---|---|---|---|---|---|
| REQ-001 | 生命周期 | 计算舱命名严格校验（首字符字母数字、≤48 字符、防重名） | `crates/cabin-core/src/config.rs` | `crates/cabin-core/src/config.rs::validates_names_strictly` | unit | covered |
| REQ-002 | 生命周期 | 注册表原子落盘与损坏防护（写临时文件再 rename） | `crates/cabin-core/src/config.rs` | `crates/cabin-core/src/config.rs::registry_roundtrip_atomic` | unit | covered |
| REQ-003 | 生命周期 | 系统底座镜像按场景优先级自动匹配，非法显式底座报错拦截 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/src/manager.rs::resolves_preferred_base_image` | unit | covered |
| REQ-004 | 生命周期 | CLI 沙箱端到端闭环（blueprints / list / doctor / start / snapshot / rollback） | `crates/cabin-cli/src/main.rs` | `scripts/verify.sh::CLI 沙箱端到端集成测试` | integration | covered |
| REQ-005 | 生命周期 | 磁盘占用与配额格式化（精确展示已用/配额 GB，防 0/空值错显） | `desktop/src/utils.ts` | `desktop/tests/ui.test.mjs::formatDiskUsage` | unit | covered |
| REQ-006 | 代理安全 | 宿主机活跃本地代理（如 FlClash:7890）默认阻止高风险冷启动 | `crates/cabin-core/src/proxy_guard.rs` | `crates/cabin-core/src/proxy_guard.rs::active_local_proxy_blocks_cold_start_by_default` | unit | covered |
| REQ-007 | 代理安全 | 运行中计算舱复用不被代理守卫误拦；无代理直连环境零干扰 | `crates/cabin-core/src/proxy_guard.rs` | `crates/cabin-core/src/proxy_guard.rs::existing_running_cabin_is_not_blocked_even_with_local_proxy` | unit | covered |
| REQ-008 | 代理安全 | 桌面端点击启动命中代理保护时，先预检并弹出人话确认框一键「仍要启动」（不泄漏 CLI/MCP 参数） | `desktop/src/App.tsx` | `desktop/tests/ui.test.mjs::代理风险确认交互` | unit | covered |
| REQ-009 | 代理安全 | 后端预检 `assess_start_proxy_risk` 停止态返回拦截、运行态返回放行 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::assess_start_proxy_risk` | integration | covered |
| REQ-010 | 代理安全 | 运行期代理漂移/中断立即熔断 exec/dispatch，保留体检并支持基线刷新脱困 | `crates/cabin-core/src/proxy_guard.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::runtime_proxy_drift_blocks_exec_keeps_check_available_and_supports_recovery` | integration | covered |
| REQ-011 | 代理安全 | 活跃本地代理下创建快照保持计算舱运行态不中断；回滚清理代理基线 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::snapshot_running_cabin_preserves_running_state_under_active_loopback_proxy` | integration | covered |
| REQ-012 | 手动接管 | 移除废弃内嵌直接接管，主操作语义统一为「接管桌面」（调用 macOS 原生屏幕共享） | `desktop/src/components/CabinWorkspace.tsx` | `desktop/tests/ui.test.mjs::产品收口与跨进程实时同步契约` | unit | covered |
| REQ-013 | 手动接管 | 概览页暴露系统屏幕共享账号与掩码密码（支持显隐与显式复制，不静默污染宿主剪贴板） | `crates/cabin-core/src/manager.rs` | `desktop/tests/ui.test.mjs::Rust↔TypeScript Schema 契约` | unit | covered |
| REQ-014 | 手动接管 | 「使用指南 → 手动接管」独立 Tab 清晰呈现凭据登录、共享类型选「标准」、原生快捷键操控 | `desktop/src/components/ClipboardGuideCard.tsx` | `desktop/tests/ui.test.mjs::共享类型选「标准」` | unit | covered |
| REQ-015 | 剪贴板隔离 | Cabin「后台剪贴板隔离」与 macOS 屏幕共享窗口开关明确拆清独立不联动 | `desktop/src/components/ClipboardGuideCard.tsx` | `desktop/tests/ui.test.mjs::两处开关相互独立（不同步）` | unit | covered |
| REQ-016 | 剪贴板隔离 | 「使用指南 → 剪贴板」在隔离态与共享态下真实渲染严格自洽（零文案错位） | `desktop/src/components/ClipboardGuideCard.tsx` | `desktop/tests/ui.test.mjs::ClipboardGuideCard 真实渲染一致性` | unit | covered |
| REQ-017 | MCP 与同步 | MCP 全协议契约完整（多版本协商、16 Tools、3 Resources、2 Prompts、标准错误码） | `crates/cabin-core/src/mcp.rs` | `scripts/test_mcp_contract.py::tools/list` | integration | covered |
| REQ-018 | MCP 与同步 | 跨进程文件指纹监听（registry + events）在 MCP/CLI 操作后实时推送 `cabin:state-changed` 刷新窗口 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::read_last_event_extracts_latest_mcp_record` | unit | covered |
| REQ-019 | MCP 与同步 | 外部 AI 客户端（Codex / Claude / Cursor 等）MCP 配置写入幂等且保留用户原有配置 | `crates/cabin-core/src/clients.rs` | `crates/cabin-core/src/clients.rs::json_mcp_upsert_preserves_other_servers` | unit | covered |
| REQ-020 | 网络与通信 | 宿主机 scutil / 环境变量多形态代理精准解析 | `crates/cabin-core/src/net.rs` | `crates/cabin-core/src/net.rs::parses_scutil_proxy_output` | unit | covered |
| REQ-021 | 网络与通信 | SSH 参数安全转义防命令注入；ControlMaster 复用与超时熔断（exit 124） | `crates/cabin-core/src/ssh.rs` | `crates/cabin-core/src/ssh.rs::shell_quote_handles_special_chars` | unit | covered |
| REQ-022 | 环境体检 | 宿主机依赖检查采用两层 `.check-row` 防裁切布局，宿主机代理保护项不向桌面端泄漏 CLI 参数 | `desktop/src/components/HostEnvView.tsx` | `desktop/tests/ui.test.mjs::HostEnvView 真实渲染` | unit | covered |
| REQ-023 | 视觉红线 | 全仓 `.css` 与 `.tsx` 零未定义 CSS 变量引用（阻断 inline style 拼错变量名） | `desktop/src/styles.css` | `desktop/tests/ui.test.mjs::样式变量完整性` | unit | covered |
| REQ-024 | 视觉红线 | 禁止在 WKWebView 组件中使用原生 `<select>` 与浏览器原生 `window.confirm/alert` | `desktop/src/components/CabinSelect.tsx` | `desktop/tests/ui.test.mjs::WKWebView 视觉红线` | unit | covered |
| REQ-025 | 视觉红线 | 全状态 Storybook（26 Story × 宽/窄双视口）真实浏览器 DOM 几何硬审计：零水平溢出、零右侧状态挤飞、零文本横裁、零 CLI 术语泄露 | `scripts/audit_ui_layout.mjs` | `scripts/audit_ui_layout.mjs::AUDIT_EXPR` | dom-layout | covered |
| REQ-026 | 真机交付 | 签名打包后的 `/Applications/Cabin.app` 真机 WKWebView 启动存活、无障碍树全视图遍历与截图取证 | `scripts/test_ui_smoke.sh` | `scripts/test_ui_smoke.sh::WKWebView 无障碍树存活` | live-ui | covered |
