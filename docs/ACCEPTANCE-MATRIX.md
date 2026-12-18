# Cabin 业务验收矩阵（RTM · Requirements Traceability Matrix）

> **工程理论依据**：基于 **RTM（需求可追溯矩阵）** + **ISO/IEC 29119 风险驱动分层测试** + **质量棘轮（Quality Ratchet）** 构建。
> 每一条核心业务需求（`REQ-xxx`）必须 1:1 绑定「实现代码路径 + 真实可执行测试证据」，由 `scripts/check_acceptance_ratchet.py` 在每次 `./scripts/verify.sh` 中自动校验——**禁止假勾选、禁止覆盖率回退、禁止 UI 裁切与内部术语泄露**。

## 覆盖率棘轮基线

- **基线下限（Ratchet Floor）**：`152` 条 `covered`（只升不降）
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
| REQ-006 | 代理安全 | 可达本地代理与远端同为低风险，冷启动默认放行并保留连续性检查 | `crates/cabin-core/src/proxy_guard.rs` | `crates/cabin-core/src/proxy_guard.rs::active_local_proxy_allows_cold_start_by_default` | unit | covered |
| REQ-007 | 代理安全 | 运行中计算舱复用不被代理守卫误拦；无代理直连环境零干扰 | `crates/cabin-core/src/proxy_guard.rs` | `crates/cabin-core/src/proxy_guard.rs::existing_running_cabin_is_not_blocked_even_with_local_proxy` | unit | covered |
| REQ-008 | 代理安全 | 桌面端点击启动命中代理保护时，先预检并弹出人话确认框一键「仍要启动」（不泄漏 CLI/MCP 参数） | `desktop/src/App.tsx` | `desktop/tests/ui.test.mjs::代理风险确认交互` | unit | covered |
| REQ-009 | 代理安全 | 后端预检 `assess_start_proxy_risk` 只在代理持续不可达时拦截冷启动，代理恢复后无需授权 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::assess_start_proxy_risk` | integration | covered |
| REQ-010 | 代理安全 | 运行期代理漂移/中断立即熔断 exec/dispatch，保留体检并支持基线刷新脱困 | `crates/cabin-core/src/proxy_guard.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::runtime_proxy_drift_blocks_exec_keeps_check_available_and_supports_recovery` | integration | covered |
| REQ-011 | 代理安全 | 活跃本地代理下创建快照短停后恢复计算舱运行；回滚清理代理基线 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::snapshot_running_cabin_preserves_running_state_under_active_loopback_proxy` | integration | covered |
| REQ-012 | 手动接管 | 移除废弃内嵌直接接管，主操作语义统一为「接管桌面」（调用 macOS 原生屏幕共享） | `desktop/src/components/CabinWorkspace.tsx` | `desktop/tests/ui.test.mjs::产品收口与跨进程实时同步契约` | unit | covered |
| REQ-013 | 手动接管 | 概览页暴露系统屏幕共享账号与掩码密码（支持显隐与显式复制，不静默污染宿主剪贴板） | `crates/cabin-core/src/manager.rs` | `desktop/tests/ui.test.mjs::Rust↔TypeScript Schema 契约` | unit | covered |
| REQ-014 | 手动接管 | 「使用指南 → 手动接管」独立 Tab 清晰呈现凭据登录、共享类型选「标准」、原生快捷键操控 | `desktop/src/components/ClipboardGuideCard.tsx` | `desktop/tests/ui.test.mjs::共享类型选「标准」` | unit | covered |
| REQ-015 | 剪贴板隔离 | Cabin「后台剪贴板隔离」与 macOS 屏幕共享窗口开关明确拆清独立不联动 | `desktop/src/components/ClipboardGuideCard.tsx` | `desktop/tests/ui.test.mjs::两处开关相互独立（不同步）` | unit | covered |
| REQ-016 | 剪贴板隔离 | 「使用指南 → 剪贴板」在隔离态与共享态下真实渲染严格自洽（零文案错位） | `desktop/src/components/ClipboardGuideCard.tsx` | `desktop/tests/ui.test.mjs::ClipboardGuideCard 真实渲染一致性` | unit | covered |
| REQ-017 | MCP 与同步 | MCP 全协议契约完整（多版本协商、17 Tools、3 Resources、2 Prompts、标准错误码） | `crates/cabin-core/src/mcp.rs` | `scripts/test_mcp_contract.py::tools/list` | integration | covered |
| REQ-018 | MCP 与同步 | 跨进程文件指纹监听（registry + events）在 MCP/CLI 操作后实时推送 `cabin:state-changed` 刷新窗口 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::read_last_event_extracts_latest_mcp_record` | unit | covered |
| REQ-019 | MCP 与同步 | 外部 AI 客户端（Codex / Claude / Cursor 等）MCP 配置写入幂等且保留用户原有配置 | `crates/cabin-core/src/clients.rs` | `crates/cabin-core/src/clients.rs::json_mcp_upsert_preserves_other_servers` | unit | covered |
| REQ-020 | 网络与通信 | 宿主机 scutil / 环境变量多形态代理精准解析 | `crates/cabin-core/src/net.rs` | `crates/cabin-core/src/net.rs::parses_scutil_proxy_output` | unit | covered |
| REQ-021 | 网络与通信 | SSH 参数安全转义防命令注入；ControlMaster 复用与超时熔断（exit 124） | `crates/cabin-core/src/ssh.rs` | `crates/cabin-core/src/ssh.rs::shell_quote_handles_special_chars` | unit | covered |
| REQ-022 | 环境体检 | 宿主机依赖检查采用两层 `.check-row` 防裁切布局，宿主机代理保护项不向桌面端泄漏 CLI 参数 | `desktop/src/components/HostEnvView.tsx` | `desktop/tests/ui.test.mjs::HostEnvView 真实渲染` | unit | covered |
| REQ-023 | 视觉红线 | 全仓 `.css` 与 `.tsx` 零未定义 CSS 变量引用（阻断 inline style 拼错变量名） | `desktop/src/styles.css` | `desktop/tests/ui.test.mjs::样式变量完整性` | unit | covered |
| REQ-024 | 视觉红线 | 禁止在 WKWebView 组件中使用原生 `<select>` 与浏览器原生 `window.confirm/alert` | `desktop/src/components/CabinSelect.tsx` | `desktop/tests/ui.test.mjs::WKWebView 视觉红线` | unit | covered |
| REQ-025 | 视觉红线 | 全状态 Storybook（26 Story × 宽/窄双视口）真实浏览器 DOM 几何硬审计：零水平溢出、零右侧状态挤飞、零文本横裁、零 CLI 术语泄露 | `scripts/audit_ui_layout.mjs` | `scripts/audit_ui_layout.mjs::AUDIT_EXPR` | dom-layout | covered |
| REQ-026 | 真机交付 | 签名打包后的 `/Applications/Cabin.app` 真机 WKWebView 启动存活、无障碍树全视图遍历与截图取证 | `scripts/test_ui_smoke.sh` | `scripts/test_ui_smoke.sh::WKWebView 无障碍树存活` | live-ui | covered |
| REQ-027 | 桌面隐私 | 启动、聚焦、CLI 同步、接管及空闲不请求舱内截图；点击截图一次才调用截图接口 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::auditManualPreview` | dom-layout | covered |
| REQ-028 | 桌面隐私 | 签名候选包在运行舱启动及空闲超过原轮询周期，零截图尝试、缓存未改写，手动失败对照一次 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/test_ui_smoke.sh::check_manual_preview` | live-ui | covered |
| REQ-029 | 桌面隐私 | 同名重建不继承已删除计算舱的 JPEG/PNG 缓存，截图写入与删除互斥 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::recreate_never_reuses_capture` | integration | covered |
| REQ-030 | 桌面隐私 | 截图同步只确认已解码的对应版本，读取失败可本地重读，读取挂起不阻塞停舱与删除 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::auditManualPreview` | dom-layout | covered |
| REQ-031 | 桌面隐私 | 并发写入与日志轮转期间每次截图发布仅通知一次 | `crates/cabin-core/src/events.rs` | `desktop/src-tauri/src/lib.rs::concurrent_publications_survive_rotation_once` | integration | covered |
| REQ-032 | 真机交付 | 旧缓存超限时只影响预览；恢复文件后无需额外录屏即可重新显示 | `desktop/src-tauri/src/lib.rs` | `scripts/test_ui_smoke.sh::check_manual_preview` | live-ui | covered |
| REQ-033 | 桌面隐私 | 真实旧版在首次升级前、后分别删除并重建，迟到的旧图不改变工作台；缺少旧版禁止通过 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::freeze_before_delete` | integration | covered |
| REQ-034 | 真机交付 | 桌面安装与完整规范一致，两种接入提示拒绝旧固定路径 Skill | `desktop/src/utils.ts` | `scripts/test_ui_smoke.sh::buildSkillSetupPrompt` | live-ui | covered |
| REQ-035 | 桌面隐私 | 目录导出返回可读的 PNG，非法目录式路径不得覆盖普通文件 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::cabin_preview.png` | integration | covered |
| REQ-036 | 桌面隐私 | 跨舱创建、快照、删除期间恢复预览身份不改写注册表，截图版本与事件一致 | `crates/cabin-core/src/config.rs` | `scripts/verify.sh::before_registry` | integration | covered |
| REQ-037 | 桌面隐私 | 旧版创建记录缺损、日志轮转或曾删除时，不以同秒时间戳推断迟到的旧图属于新舱 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::late_legacy_images_after_first_upgrade_are_not_adopted` | integration | covered |
| REQ-038 | 桌面隐私 | 升级时旧 CLI 无删除事件且创建记录缺失，同秒重建和迁移期间替换注册文件均不得接收旧图 | `crates/cabin-core/src/config.rs` | `scripts/verify.sh::cli-race` | integration | covered |
| REQ-039 | 桌面隐私 | 旧 CLI/MCP 删舱、清空收件箱、同名重建且创建历史缺失，迟到图片仍不参与预览 | `crates/cabin-core/src/config.rs` | `scripts/verify.sh::cli-clean` | integration | covered |
| REQ-040 | 桌面隐私 | PNG 与 JPEG 双向发布后只修改旧文件时间，不得更换画面、路径或版本 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::touch_older` | integration | covered |
| REQ-041 | 桌面隐私 | 旧版删除未能移除日志时，新实例也不能继承受管预览 | `crates/cabin-core/src/config.rs` | `scripts/verify.sh::prior_inode` | integration | covered |
| REQ-042 | 桌面隐私 | 旧版导出、拉取或原地替换为另一张有效图片均拒绝展示，恢复原图即可重读 | `crates/cabin-core/src/manager.rs` | `scripts/test_ui_smoke.sh::in_place` | live-ui | covered |
| REQ-043 | 真机交付 | 使用协议而非二进制相等判别新旧客户端 | `scripts/test_ui_smoke.sh` | `scripts/test_ui_smoke.sh::choose_clients` | live-ui | covered |
| REQ-044 | 桌面隐私 | 后端真实文件读取挂起时概览仍反映停舱、另一舱启动和删除 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/src/manager.rs::desktop_lifecycle_does_not_wait_for_pixel_reads` | integration | covered |
| REQ-045 | 桌面隐私 | 同批或跨批旧 MCP 无版本事件不能覆盖新版发布来源 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::confirmedCLI` | dom-layout | covered |
| REQ-046 | 真机交付 | 超限、摘要不符均可关闭提示，不截图，新版本再次失败可重读 | `desktop/src/App.tsx` | `scripts/test_ui_smoke.sh::dismiss_failure` | live-ui | covered |
| REQ-047 | 桌面隐私 | 在读取挂起时点击停止、再启动，按钮解除忙碌且迟到结果无效 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::lifecycleButton` | dom-layout | covered |
| REQ-048 | 真机交付 | 元数据不可读无版本时关闭提示，经多次刷新不再弹出，恢复后新错误可提示 | `desktop/src/App.tsx` | `scripts/test_ui_smoke.sh::metadata_failure` | live-ui | covered |
| REQ-049 | 桌面隐私 | macOS Base64 末尾换行不挤占合法 PNG、JPEG 字节预算，超限不覆盖 | `crates/cabin-core/src/ssh.rs` | `scripts/verify.sh::check_preview_boundary` | integration | covered |
| REQ-050 | 真机交付 | 身份文件不可访问可关闭重读，真正缺失仍隔离旧图，恢复权限不截图 | `crates/cabin-core/src/config.rs` | `scripts/test_ui_smoke.sh::identity_failure` | live-ui | covered |
| REQ-051 | 桌面隐私 | 外部停舱、删除、同名重建后概览首次失败，无需新事件或聚焦即可恢复，旧读取失效 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::recoverLifecycle` | dom-layout | covered |
| REQ-052 | 真机交付 | 真实 CLI/MCP 发布时元数据暂不可读，仅恢复同版本后确认原始来源，不重复截图 | `desktop/src/App.tsx` | `scripts/test_ui_smoke.sh::recover_publication` | live-ui | covered |
| REQ-053 | 桌面隐私 | 在途概览和像素都失效，连续两次失败期间不重新显示旧图 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::overviewFailures` | dom-layout | covered |
| REQ-054 | 桌面隐私 | 运行态采样失败后首个正常样本触发刷新，元数据恢复无需额外事件 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::runtime_recovery_after_missing_sample` | integration | covered |
| REQ-055 | 桌面隐私 | 稳定展示时外部启停、删除与重建立即撤销旧图，连续失败期间不得复现 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::stableLifecycle` | dom-layout | covered |
| REQ-056 | 桌面隐私 | 每 350ms 普通 MCP 事件不打断 550ms 概览及图像确认 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::ordinaryAudit` | dom-layout | covered |
| REQ-057 | 桌面隐私 | 已确认截图后同舱 MCP 再次失败立即清成功提示，保留像素且不重拍 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::failedMcpNotice` | dom-layout | covered |
| REQ-058 | 桌面隐私 | 有轮转历史时启动缺少活动日志、消费后单独清理均不重放历史发布 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::cursor_does_not_replay_retained_segments` | integration | covered |
| REQ-059 | 桌面隐私 | 事件日志原地截断后等长、增长和缩短回填均不漏发、重放 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::cursor_handles_in_place_refill` | integration | covered |
| REQ-060 | 桌面隐私 | 发布后日志写入失败返回已提交图像及警告，工作台自然恢复，无额外截图 | `crates/cabin-core/src/manager.rs` | `scripts/test_ui_smoke.sh::post_commit_failure` | integration | covered |
| REQ-061 | 桌面隐私 | 原地回填保留或重排部分历史记录时仅交付新增发布 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::cursor_preserves_consumed_publications` | integration | covered |
| REQ-062 | 桌面隐私 | 等长替换、扩展或删除日志尾部不重报已展示截图，新版仍正确提示来源 | `desktop/src/App.tsx` | `scripts/test_ui_smoke.sh::retained_publication` | integration | covered |
| REQ-063 | 桌面隐私 | 日志跨空快照、原子替换及启动前历史发布均按版本去重，新版只通知一次 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::publication_identity_survives_empty_poll_and_replacement` | integration | covered |
| REQ-064 | 桌面隐私 | 失败后成功的历史回填不得撤销成功提示，新失败必须生效 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::failure_history_does_not_cancel_success` | integration | covered |
| REQ-065 | 桌面隐私 | CLI/MCP 先展示或先收到发布时，普通尾事件只刷新活动，不覆盖截图确认 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::mixedPublication` | dom-layout | covered |
| REQ-066 | 桌面隐私 | 同名旧 OpenSSH 主连接仍活跃时 CLI、MCP、桌面均直连当前目标，不复用旧画面（测试端点需 Go 1.26+） | `crates/cabin-core/src/ssh.rs` | `scripts/test_ui_smoke.sh::stale_master` | integration | covered |
| REQ-067 | 桌面隐私 | 默认 CLI 截图失败恰好记录一次独立尝试，不更改旧画面，导出失败不得冒充预览尝试 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::check_cli_failures` | integration | covered |
| REQ-068 | 桌面隐私 | 截图忽略 HostName 目标改写，当前目标不可用时三入口不得回退旧实例 | `crates/cabin-core/src/ssh.rs` | `scripts/test_ui_smoke.sh::redirected_host` | integration | covered |
| REQ-069 | 桌面隐私 | 导出禁止覆盖配置、注册表、实例锚点、审计和跨舱锁文件，含目录别名 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::protected_exports` | integration | covered |
| REQ-070 | 桌面隐私 | 非法导出在恢复锚点及截图前拒绝，保护受管符号链接目标并复核传输中重定向 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::export_preflight` | integration | covered |
| REQ-071 | 桌面隐私 | 失败记录等待可恢复的日志锁竞争且只写一次，不可写时 CLI/MCP 明确报告 | `crates/cabin-core/src/events.rs` | `scripts/verify.sh::contended_failure` | integration | covered |
| REQ-072 | 桌面隐私 | 悬空锁链接目标不能被当成导出文件或上级目录，含别名 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::dangling_locks` | integration | covered |
| REQ-073 | 桌面隐私 | 导出保护当前舱、其他舱、默认配置和内建 SSH 身份路径及其别名 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::protected_keys` | integration | covered |
| REQ-074 | 桌面隐私 | 导出在传输后重读默认密钥配置，新增身份、配置损坏或丢失均不得覆盖 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::reconfigured_export` | integration | covered |
| REQ-075 | 窗口模式 | 按目标 VM 识别本次真实启动参数，原生/后台与声音、剪贴板三者独立 | `crates/cabin-core/src/tart_window.rs` | `crates/cabin-core/src/tart_window.rs::native_flags_are_independent_and_vm_specific` | unit | covered |
| REQ-076 | 窗口模式 | 原生启动复用配额与代理保护、本次共享不污染下次后台启动，运行时拒绝伪热切换 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::check_native_launch` | integration | covered |
| REQ-077 | 窗口模式 | 桌面启动选项默认隔离，实时状态显示来自运行实例，不能将未知状态报为已隔离 | `desktop/src/components/CabinWorkspace.tsx` | `desktop/tests/ui.test.mjs::LaunchSheet` | ui | covered |
| REQ-078 | 窗口模式 | 桌面设置持久化，不影响自动启动或打断当前任务；拒绝过期实例、未授权代理风险与错误进程 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::desktop_mode_is_persistent_and_never_restarts_on_save` | integration | covered |
| REQ-079 | 窗口模式 | 无预览时单入口、有预览时两处接管和指南按真实状态展示；切换保存、重启取消、撤销与失败恢复 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/audit_ui_layout.mjs::toggleSetting` | ui | covered |
| REQ-080 | 窗口模式 | 黑色预览上确认框须有不透明底板，文字对比度 ≥4.5:1，标题、风险与操作在面板内可见，取消不放行 | `desktop/src/components/ConfirmSheet.tsx` | `scripts/audit_ui_layout.mjs::auditModalSurface` | ui | covered |
| REQ-081 | 窗口模式 | 签名应用真实代理拦截，隔离注册表、只读虚拟机操作，检查风险、左右两侧底板实际像素与取消（`--proxy-only`） | `desktop/src/utils.ts` | `scripts/test_ui_smoke.sh::check_proxy_dialog` | ui | covered |
| REQ-082 | 窗口模式 | 独立接管先验证 Unix 对端 UID、PID 和配置独占锁，拒绝无锁、错进程与未就绪响应 | `crates/cabin-core/src/tart_window.rs` | `crates/cabin-core/src/tart_window.rs::window_socket_requires_same_peer_and_vm_lock` | unit | covered |
| REQ-083 | 窗口模式 | 新引擎静默启动、两个接管入口不重启不走屏幕共享；旧进程不误报，停止前确认及取消 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/audit_ui_layout.mjs::detachableWindow` | ui | covered |
| REQ-084 | 窗口模式 | 签名引擎验证真实配置、30 轮隐藏视图挂载和释放，不启动客体；堆叠及挂起磁盘不得误用 | `runtime/tart/Runner.swift` | `scripts/test-runtime.sh::30 hidden native view cycles` | integration | covered |
| REQ-085 | 窗口模式 | 仅用户请求可通过 MCP 接管，默认启动不打开窗口 | `crates/cabin-core/src/mcp.rs` | `scripts/test_mcp_contract.py::user_requested` | integration | covered |
| REQ-086 | 窗口模式 | 真机 30 次红钮关窗、⌘W/⌘Q、最小化恢复与全屏关窗，SSH 任务、PID、IP、隔离不变（需独立测试舱及前台许可） | `runtime/tart/Window.swift` | `scripts/test-takeover-live.sh::cmd-w cmd-q mini close full` | live | covered |
| REQ-087 | 窗口模式 | 桌面或 MCP 长期运行时回收已退出的虚拟机与代理子进程，不阻塞父进程退出 | `crates/cabin-core/src/lib.rs` | `crates/cabin-core/src/lib.rs::detached_child_is_reaped` | unit | covered |
| REQ-088 | 代理安全 | 启动前与启动中短暂不可达会复查，恢复后不误报；重复启动不能覆盖已变更的基线 | `crates/cabin-core/src/manager.rs` | `crates/cabin-core/tests/proxy_guard_integration.rs::startup_rechecks_transient_proxy_without_overwriting_baseline` | integration | covered |
| REQ-089 | 代理安全 | 签名桌面端遇可达本地代理不弹窗，直接到达只读驱动的 run 边界，持续不可达且取消则零启动（--proxy-only） | `desktop/src/App.tsx` | `scripts/test_ui_smoke.sh::本机真实可达代理` | live | covered |
| REQ-090 | 桌面隐私 | 普通状态、列表、MCP 工具和资源不含登录密码，已有凭据保留 | `crates/cabin-core/src/manager.rs` | `scripts/test_mcp_contract.py::credential-test-only` | integration | covered |
| REQ-091 | 桌面隐私 | 仅显式请求显示或复制密码，失焦隐藏，复制不回显 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::screenPasswordOnDemand` | integration | covered |
| REQ-092 | 初次使用 | 缺少运行环境时诊断可用，显式密钥优先，否则只用专用密钥，重试不覆盖 | `crates/cabin-core/src/config.rs` | `scripts/test-first-run.sh::firstRun` | integration | covered |
| REQ-093 | 初次使用 | 签名窗口缺运行程序不白屏，修复后重检、初始化、安装指南不等于已连接，密码显隐 | `desktop/src/components/OnboardingView.tsx` | `scripts/test-first-run-ui.sh::signedFirstRun` | live | covered |
| REQ-094 | 代理安全 | 单站失败走备用站点，DNS 或 SSH 失败不误重建代理隧道 | `crates/cabin-core/src/net.rs` | `scripts/test_mcp_contract.py::multiSiteContinuity` | integration | covered |
| REQ-095 | 桌面隐私 | 登录凭据经标准输入而非命令行参数传递，注册表新写入仅所有者可读写 | `crates/cabin-core/src/ssh.rs` | `scripts/verify.sh::credential-pipe` | integration | covered |
| REQ-096 | 初次使用 | 已授权运行舱实际执行 CLI/MCP 首条命令，状态无密码，运行实例不变 | `crates/cabin-core/src/mcp.rs` | `scripts/test-connection-live.sh::liveConnection` | live | covered |
| REQ-097 | 生命周期 | MCP 未显式授权切换时，启动另一台计算舱不能中断占用配额的原实例 | `crates/cabin-core/src/mcp.rs` | `scripts/test_mcp_contract.py::defaultNoSwitch` | integration | covered |
| REQ-098 | 初次使用 | Skill 更新已有 FlyAgent 指南但保留 MCP 配置，帮助和无效目录参数不触发全量安装 | `crates/cabin-core/src/clients.rs` | `scripts/test-first-run.sh::skillUpgrade` | integration | covered |
| REQ-099 | 工作台 | 无画面时紧凑状态栏，最近活动不回显命令，预览就绪后保留画面内接管 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/audit_ui_layout.mjs::compactWorkspace` | ui | covered |
| REQ-100 | 工作台 | 收件箱只读根目录最近三项元数据，跳过隐藏文件和符号链接 | `desktop/src-tauri/src/lib.rs` | `desktop/src-tauri/src/lib.rs::inbox_metadata_only` | unit | covered |
| REQ-101 | 工作台 | 签名实窗显示本舱活动和交付文件、体积、日志跳转，概览不显示命令内容 | `desktop/src/App.tsx` | `scripts/test-first-run-ui.sh::signedDigest` | live | covered |
| REQ-102 | 网络与通信 | 真实 OpenSSH 按舱固定身份、换址可用、换钥时阻止 CLI/MCP、SCP 和隧道重建，派发不转发 Agent | `crates/cabin-core/src/ssh.rs` | `scripts/test-ssh-trust.sh::changedHost` | integration | covered |
| REQ-103 | 网络与通信 | 系统终端严格校验主机身份、只用指定登录密钥，不复用旧连接 | `desktop/src-tauri/src/lib.rs` | `crates/cabin-core/src/ssh.rs::terminal_uses_strict_host_and_explicit_key` | unit | covered |
| REQ-104 | 网络与通信 | 签名工作台在 SSH 身份异常时提示核验，恢复后可重检，原身份及隧道不变 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/test_ui_smoke.sh::signedHostIdentity` | live | covered |
| REQ-105 | 网络与通信 | 已装 Guest Agent 的运行舱通过独立通道核对主机指纹，再实际执行 CLI/MCP | `crates/cabin-core/src/manager.rs` | `scripts/test-connection-live.sh::guestHostKey` | live | covered |
| REQ-106 | 安装与升级 | 初始化只补缺失指南，保留已有通用和 Pi 定制内容 | `crates/cabin-core/src/clients.rs` | `scripts/test-first-run.sh::preserveGuides` | CLI | covered |
| REQ-107 | 安装与升级 | 同版不同构建可同步，宽窄窗口确认、取消不写入、回退风险提示与常驻进程提醒 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::cliDelivery` | DOM | covered |
| REQ-108 | 安装与升级 | 签名应用首装、真实握手、旧版同步及回退、常驻进程不中断、拒绝未知文件及过期操作 | `desktop/src-tauri/src/cli_delivery.rs` | `scripts/test-cli-delivery.sh::signedDelivery` | live | covered |
| REQ-109 | 安装与升级 | 新 MCP 握手反馈真实服务版本；入口在检查后被替换不沿用旧信任或旧握手 | `desktop/src-tauri/src/cli_delivery.rs` | `scripts/test-cli-delivery.sh::staleProbe` | live | covered |
| REQ-110 | 安装与升级 | 仅官方仓库稳定版标签可用于比较，不打开旧版或外部 URL | `desktop/src-tauri/src/release.rs` | `desktop/src-tauri/src/release.rs::official_stable_only` | unit | covered |
| REQ-111 | 安装与升级 | 签名桌面点击检查更新，对照 GitHub 正式版，不触发自动安装 | `desktop/src/components/HostEnvView.tsx` | `scripts/test-first-run-ui.sh::liveUpdate` | live | covered |
| REQ-112 | 初次使用 | 真实 GHCR 清单和目标卷空间，确认前不下载磁盘层 | `desktop/src-tauri/src/preparation.rs` | `scripts/test-first-run-ui.sh::realImagePlan` | live | covered |
| REQ-113 | 初次使用 | 展开容量向上取整并预留 10 GiB，磁盘阈值两侧 | `desktop/src-tauri/src/preparation.rs` | `desktop/src-tauri/src/preparation.rs::image_headroom` | unit | covered |
| REQ-114 | 初次使用 | 安装和下载均先确认，宽窄窗口可读，取消不执行 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::preparationDialogs` | DOM | covered |
| REQ-115 | 初次使用 | 签名 UI 与受控驱动进度、取消回收整个进程组、错误脱敏、空成功拒绝、重试 | `desktop/src-tauri/src/preparation.rs` | `scripts/test-first-run-ui.sh::signedPreparation` | live | covered |
| REQ-116 | 生命周期 | 显式切换也不批停、多停、停止外部虚拟机或身份不明的进程 | `crates/cabin-core/src/manager.rs` | `scripts/test_mcp_contract.py::scopedSwitch` | integration | covered |
| REQ-117 | 生命周期 | 签名应用绑定唯一受管实例与进程锁，拒绝过期确认、停止失败与未释放配额 | `desktop/src/App.tsx` | `scripts/test-first-run-ui.sh::signedSwitch` | live | covered |
| REQ-118 | 初次使用 | 显式派生实际登录公钥，不回显被替换的公钥文件或私钥 | `crates/cabin-core/src/manager.rs` | `scripts/test-first-run-ui.sh::signedLoginKey` | live | covered |
| REQ-119 | 初次使用 | 独立 SSH 连接执行 id -un 并核对真实账号；不改变授权和运行实例 | `crates/cabin-core/src/ssh.rs` | `scripts/test-connection-live.sh::freshLogin` | live | covered |
| REQ-120 | 初次使用 | 不接受错账号和已更换实例的迟到验证结果 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/audit_ui_layout.mjs::loginOwnership` | DOM | covered |
| REQ-121 | 执行与审计 | 长连接继续持有写端时按截止时间停止等待，保留已到达输出 | `crates/cabin-core/src/ssh.rs` | `crates/cabin-core/src/ssh.rs::retained_writer_cannot_extend_deadline` | unit | covered |
| REQ-122 | 执行与审计 | 实机超时 124 不标成功，同 MCP 连接继续 13 次无错序、跨过守护周期，实例与预览不变 | `crates/cabin-core/src/mcp.rs` | `scripts/test-mcp-continuity.py::timeoutRecovery` | live | covered |
| REQ-123 | 执行与审计 | CLI 与 MCP 记执行结果，不落命令、派发提示或输出，活动日志权限 0600 | `crates/cabin-core/src/manager.rs` | `scripts/test-ssh-trust.sh::executionPrivacy` | integration | covered |
| REQ-124 | 执行与审计 | 读取旧版命令和派发记录时去除正文，包括截断记录，保留可判定的退出码 | `crates/cabin-core/src/events.rs` | `crates/cabin-core/src/events.rs::legacyExecutionPrivacy` | unit | covered |
| REQ-125 | 执行与审计 | 签名工作台活动详情展示旧命令的退出码，不泄露命令正文 | `desktop/src-tauri/src/lib.rs` | `scripts/test-first-run-ui.sh::signedExecutionPrivacy` | live | covered |
| REQ-126 | 执行与审计 | 轮转旧段不改写正文，权限收紧；拒绝从链接与管道读取，当前段仍可用 | `crates/cabin-core/src/events.rs` | `scripts/test-ssh-trust.sh::privateRotation` | integration | covered |
| REQ-127 | MCP | 真实握手完整验证，拒绝重复回包、非零退出与超大输出，关闭管道后进程不退出仍限时回收 | `crates/cabin-core/src/clients.rs` | `crates/cabin-cli/tests/mcp_probe.rs::bounded_handshake` | integration | covered |
| REQ-128 | MCP | 签名桌面拒绝部分握手，测连子进程独占管道时限时回收、同窗可重试 | `desktop/src-tauri/src/cli_delivery.rs` | `scripts/test-cli-delivery.sh::boundedProbe` | live | covered |
| REQ-129 | 桌面隐私 | 读取期间失焦再返回，迟到的密码不得显示或写入剪贴板 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::lateCredential` | DOM | covered |
| REQ-130 | 桌面隐私 | 签名实窗显示测试密码，30 秒后自动隐藏，无需手动操作 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/test-first-run-ui.sh::signedCredentialExpiry` | live | covered |
| REQ-131 | 桌面隐私 | 请求画面不代开远程管理、不发送提权命令，不可达时不启动客户端 | `crates/cabin-core/src/manager.rs` | `scripts/test-live-view.sh::noImplicitGrant` | live | covered |
| REQ-132 | 桌面隐私 | 本地画面桥接限定一次连接，拒绝无凭证连接，退出时回收已建立的客体连接 | `desktop/src-tauri/src/vnc_proxy.rs` | `desktop/src-tauri/src/vnc_proxy.rs::close_active_stream` | integration | covered |
| REQ-133 | 桌面隐私 | 隐藏后拒绝迟到的实时会话，不再加载旧画面 | `desktop/src/App.tsx` | `scripts/audit_ui_layout.mjs::lateView` | DOM | covered |
| REQ-134 | 桌面隐私 | 签名应用实测合成 RFB 画面，同名重建、退出画面、导航和关窗断开 | `desktop/src-tauri/src/lib.rs` | `scripts/test-live-view.sh::signedLiveView` | live | covered |
| REQ-135 | 版本交付 | Apple Silicon 标准盘只读挂载，核签名、版本、命令行副本一致、许可和空目录首装；正式模式另验 Apple 票据 | `scripts/package-macos.sh` | `scripts/test-release-dmg.sh::signedDiskImage` | live | covered |
| REQ-136 | 版本交付 | 可选引擎独立封装、解压后验证开发者身份、权限、版本、来源声明和本机路径；默认另验装订与 Gatekeeper | `scripts/package-runtime.sh` | `scripts/check-runtime-bundle.sh::checkedRuntime` | live | covered |
| REQ-137 | 版本交付 | 默认拒绝自签和未装订候选；临时目录实测切换、回退、目录链接和破坏签名不污染原选择 | `scripts/install-runtime.sh` | `scripts/test-runtime-delivery.sh::runtimeRollback` | integration | covered |
| REQ-138 | 代理安全 | 冷启动时首次登录后 SSH 探测暂时中断，在原等待预算内再次核验，恢复正常不得重建隧道 | `crates/cabin-core/src/manager.rs` | `scripts/test_mcp_contract.py::coldPortRecovery` | integration | covered |
| REQ-139 | 初次使用 | 隔离 HOME、新建真实测试舱、首次执行与 MCP；可选签名引擎下模拟首个端口检查中断并验证恢复 | `crates/cabin-core/src/manager.rs` | `scripts/test-cold-start.sh::signedColdStart` | live | covered |
| REQ-140 | 代理安全 | 转发子进程退出或连接检查失败，即使输出含 OK 也不发送设置凭据、不发布失效 PID | `crates/cabin-core/src/net.rs` | `scripts/verify.sh::tunnelBeforeSetup` | integration | covered |
| REQ-141 | 代理安全 | 签名 CLI 真实测试舱拒绝转发时不下发代理配置，重试后同实例恢复 CLI、MCP 和外网 | `crates/cabin-core/src/net.rs` | `scripts/test-cold-start.sh::deniedTunnel` | live | covered |
| REQ-142 | 版本交付 | 单盘内置引擎：全新目录中内置和同步的命令行及 MCP 无需独立安装；不支持的磁盘保留原路径，签名篡改拒启 | `crates/cabin-core/src/manager.rs` | `scripts/test-bundled-runtime.sh::bundledRuntime` | integration | covered |
| REQ-143 | 初次使用 | 从签名安装盘应用同步的 CLI 在新建真实计算舱上启动内置接管引擎，核对运行文件、隔离及联网恢复 | `scripts/package-macos.sh` | `scripts/test-cold-start.sh::bundledBoot` | live | covered |
| REQ-144 | 版本交付 | 从已签名的应用重封安装盘，仅签磁盘；挂载后与源应用、内置引擎和两份命令行逐文件比对，正式封盘拒绝未装订应用 | `scripts/seal-macos-dmg.sh` | `scripts/test-release-dmg.sh::sealedPayload` | live | covered |
| REQ-145 | 窗口模式 | 签名应用在没有独立引擎的临时配置中直接提供接管，不再要求选择启动方式；取消风险确认不会启动计算舱 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/test_ui_smoke.sh::bundledDesktop` | live | covered |
| REQ-146 | 生命周期 | 真实 Tart 隔离磁盘：同名不同舱、旧记录冲突、快照替换失败、空校验、注册表写入失败、回滚改名失败或假成功均保护原盘，重试与清理可核验 | `crates/cabin-core/src/manager.rs` | `scripts/test-snapshot-storage.sh::snapshotStorage` | live | covered |
| REQ-147 | 生命周期 | 运行中快照替换失败仍恢复原舱并保留原快照；代理中断不短停、不覆盖基线 | `crates/cabin-core/src/manager.rs` | `scripts/verify.sh::snapshotFailureRecovery` | integration | covered |
| REQ-148 | 代理安全 | MCP 显式允许一次风险启动不等同于授权快照重启；无基线且仍不可达时不停止、不存档，恢复后可正常快照 | `crates/cabin-core/src/manager.rs` | `scripts/test_mcp_contract.py::snapshotPreflight` | integration | covered |
| REQ-149 | 生命周期 | 签名版临时 macOS 客体写入、运行中快照、改写、回滚、开机核验旧内容，核对 SSH 身份和 MCP 联网并清理 | `crates/cabin-core/src/manager.rs` | `scripts/test-snapshot-live.sh::snapshotBoot` | live | covered |
| REQ-150 | 真机交付 | 双语 README 的下载、校验、链接、示例运行顺序、CLI、MCP 配置与清单、安装说明和截图示例数据对齐当前构建 | `README.md` | `scripts/test_mcp_contract.py::check_release_guides` | integration | covered |
| REQ-151 | 生命周期 | 真实 CLI 帮助、编译内置 Skill、MCP 工具说明和两条工作流警示快照停机、回滚状态与授权 | `crates/cabin-core/src/mcp.rs` | `scripts/test_mcp_contract.py::check_snapshot_guidance` | integration | covered |
| REQ-152 | 生命周期 | 生产工作台快照页警示短停与替换，宽窄窗口实际回滚确认提示停舱，取消不修改 | `desktop/src/components/CabinWorkspace.tsx` | `scripts/audit_ui_layout.mjs::snapshotGuidance` | dom-layout | covered |
