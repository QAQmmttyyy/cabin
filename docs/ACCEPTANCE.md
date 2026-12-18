# Cabin 生产级验收标准框架（Acceptance Gate Framework）

本文档定义 Cabin 从核心引擎、CLI、MCP 协议到桌面端 UI 的全链路质量红线。所有改动必须在对应层级的门禁全部通过后才能提交、打包或发布，杜绝打补丁式修复。

---

## 一、四级自动化验收体系

| 门禁层级 | 命令 | 耗时 | 适用时机 | 覆盖范围 |
|---------|------|------|---------|---------|
| **Tier 1 · 快速全量门禁** | `./scripts/verify.sh` | 分钟级 | 每次 commit / push（pre-push hook 强制） | 静态红线、Clippy 零警告、Rust 单测、前端逻辑单测、TS/Vite/Storybook 构建、全状态 DOM 几何防裁切审计、CLI 沙箱集成测试、MCP 契约测试、RTM 棘轮门禁 |
| **Tier 2 · 快照真实重启** | `bash scripts/test-snapshot-live.sh /绝对路径/Cabin.app/Contents/Helpers/cabin 测试底座 /已授权密钥 --allow-snapshot-boot` | 分钟级 | 快照、回滚或自动恢复运行变更后 | 仅在无运行舱且已授权时执行。独立 HOME、注册表、Tart 库，同卷复制本机测试底座。真实写入、快照短停重启、改写、回滚，再次启动读取原文并核验主机身份与联网。中断时保留仍在运行的隔离目录，先核验实例再清理。 |
| **Tier 2 · 快照与回滚** | `bash scripts/test-snapshot-storage.sh /绝对路径/cabin /绝对路径/已停止的测试底座目录` | 秒级 | 快照、回滚或磁盘归属变更后 | 独立 HOME、注册表和 Tart 库。只复制测试底座的配置和 NVRAM，使用临时稀疏盘核验真实克隆、改名失败与恢复、旧快照兼容和同名保护。不启动虚拟机。若实际回滚时连恢复改名也失败，按报错中的 `.before-` 名称核对原盘，禁止直接删除或重建同名舱。 |
| **Tier 2 · 新舱冷启动** | `bash scripts/test-cold-start.sh /绝对路径/cabin 测试镜像 /已授权密钥 --allow-cold-boot [--bundled 或本机签名候选引擎绝对路径]` | 分钟级 | 启动、SSH 或网络变更后 | 仅在无运行舱且已授权时执行。要求带 Guest Agent 的本机测试底座和已授权的 admin。临时 HOME 和注册表，共用真实 Tart 库，创建并回收独立克隆，不切舱、不录屏。安装盘验收传入应用内 `Contents/Helpers/cabin` 和 `--bundled`，将应用和同步 CLI 复制到临时 HOME，核对 VM 进程实际使用应用内引擎且没有独立安装目录。此场景需本机有健康代理，注入一次只读端口检查中断，再对临时舱拒绝一次转发，确认不下发设置并实测重新联网。不能替代首次授权或完整镜像下载验收。 |
| **Tier 2 · 免截图连续性** | `python3 scripts/test-mcp-continuity.py "$HOME/.local/bin/cabin" <运行中的舱名>` | ~55s | 调整 SSH、超时、执行与审计后 | 独立 MCP 连接先执行限时 sleep，随后连续 13 次核对返回值、失败记录、实例、网络和预览版本；不启停或切换计算舱，不申请录屏权限。 |
| **Tier 2 · 实机通信门禁** | `./scripts/verify.sh --live [cabin]` | 含 Tier 1 | 改动 SSH / 网络 / MCP 视觉 / 审计流后 | SSH ControlMaster 复用延迟 (<250ms)、命令超时熔断 (exit 124)、外网连通性与代理状态、MCP `cabin_screenshot` JPEG 图像契约、审计事件端到端落盘回读 |
| **Tier 3 · 标准安装盘** | `bash scripts/test-release-dmg.sh /绝对路径/Cabin-0.2.1-macos-arm64.dmg` | 秒级 | 正式发布前和公开下载后 | 默认验证装订、公证和 Gatekeeper；仅本地候选可显式加 `--candidate`，不能作为正式通过。两种模式均只读挂载、验签、比对内置与独立 CLI、检查许可及空目录首装。 |
| **Tier 3 · 首装与升级** | `bash scripts/test-first-run-ui.sh /Applications/Cabin.app /tmp/cabin-ui-verify --check-update --plan-image --exercise-pull --check-expiry` | 分钟级 | 首装、更新、登录、切舱或审计变更后 | 隔离 HOME、签名应用、GitHub 与 GHCR 真实元数据；用受控驱动验下载取消及切舱。不会实际安装 Homebrew 依赖、下载磁盘层、授权或启动新舱。 |
| **Tier 3 · 只读实时画面** | `bash scripts/test-live-view.sh /Applications/Cabin.app /tmp/cabin-ui-verify` | 分钟级 | 实时流、授权、窗口生命周期变更后 | 仅绑定回环 5900，端口被占用时停止。验合成 RFB 图像像素、四种断连和不代授权；不访问真实计算舱画面。 |
| **Tier 3 · 内置接管入口** | `bash scripts/test_ui_smoke.sh --window-only` | 秒级 | 单盘安装或引擎发现规则变更后 | 在与本机安装一致的签名构建目录运行。空白配置、不预装独立引擎，仅使用已停舱的只读元数据，核接管入口、共享设置与代理确认取消。不会启动项目舱。 |
| **Tier 3 · 桌面 UI 冒烟门禁** | `./scripts/verify.sh --ui` | 含 Tier 1 | 改动桌面界面、签名打包安装后 | `codesign --verify --deep --strict`、窗口存活、全视图无障碍树遍历与交互（主工作台/活动日志/快照/体检/终端/Agent与MCP/宿主机环境/新建弹窗）、截图取证 |
| **Tier 4 · 全状态视觉与 RTM 治理** | `docs/ACCEPTANCE-MATRIX.md` + `npm run storybook` | 实时 | 任意需求增改前后 | Story 双视口检查、生产工作台交互与 RTM 逐项追踪。实际数量以 `audit_ui_layout.mjs`、`check_acceptance_ratchet.py` 本轮结果为准；有证据入口不等同于本轮已执行所有实机场景。 |

---

### 生成本地标准候选安装盘（维护者）

最后一次产品修改后，再按新用户顺序对照中英文 README、截图、安装/升级/回退、CLI 帮助、MCP 工具和两个工作流、Skill、桌面提示、架构、依赖、许可、相关项目指南和发布说明。第 8 关 `check_release_guides` 通过实际 CLI 与 MCP 检查版本、双语附件路径、相对链接、示例顺序、工具和资源清单、接入配置与示例计数。界面变化须从当前 Storybook 重截对应示例，核对真实文案和控件。发布后还要匿名回读线上 README、图片与附件，对照发行提交和最终 SHA；离线检查不代表线上已更新。

在独立的 `git archive` 导出目录中，先按 README 用 `--locked` 构建 CLI (`cargo build --locked --release --bin cabin`) 和桌面包。设置 `RUSTFLAGS` 将主目录和导出目录（含真实物理路径）映射到 `/build` 和 `/src`。从相同源码以 `scripts/package-runtime.sh` 制备签名引擎，解压到独立目录后运行 `bash scripts/package-macos.sh /绝对路径/新输出目录 /绝对路径/CabinRuntime.app`。安装盘只交付一份内置引擎，核对嵌套及外层签名、许可、拒绝损坏副本。脚本对两套锁文件读取 macOS 依赖，生成许可及源码链接，使用维护者 Developer ID 依次签名 CLI、应用、安装盘，不改本机安装、不提交 Apple、不上传。依赖工作区缺少正文的例外：objc2 系列用[上游工作区声明](https://github.com/madsmtm/objc2/blob/d7d2fa23ceaa5e6096c923b081040e5d81b3b9df/LICENSE.md)；alloc-stdlib 0.3.0 使用与 [上游许可](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) 相同的同仓库 alloc-no-stdlib 3.0.0 正文。升级依赖时重核。

### 正式封盘（仅获发布授权后）

1. 先公证并装订接管引擎，运行 `bash scripts/check-runtime-bundle.sh /绝对路径/CabinRuntime.app`。将它作为上面 `package-macos.sh` 的输入封签外层应用。此时的 DMG 仍是候选，不要上传为正式附件。
2. 公证并装订外层应用后，运行 `bash scripts/seal-macos-dmg.sh /绝对路径/新目录 /绝对路径/Cabin.app`。正式入口先查引擎和应用票据、签名与命令行公证。只签 DMG，不重签应用；磁盘根目录命令行取自应用内的副本。不要再运行 `sign-macos.sh` 或重建应用。`--candidate` 仅供本地未公证试封。
3. 公证并装订 DMG 后，运行 `bash scripts/test-release-dmg.sh /绝对路径/正式.dmg --release /绝对路径/Cabin.app`。只读挂载后与装订过的源应用逐文件对比，全部通过再计算最终摘要。公开下载后同样复验。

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
