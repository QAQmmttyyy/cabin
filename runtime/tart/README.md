# Cabin 内置接管引擎

0.2.1 安装盘将引擎放在 `Cabin.app/Contents/Helpers/CabinRuntime.app`。把 Cabin.app 拖到「应用程序」即可，无需下载第二个包。桌面和内置命令行使用同一份引擎；同步到 `~/.local/bin/cabin` 的 CLI 和 MCP 依次查找 `~/Applications/Cabin.app`、`/Applications/Cabin.app`。启动前验证外层应用与引擎的开发者签名。它不能替代完整 Tart，也不含虚拟机或 macOS 镜像。

仅替换符合条件的 `run`，不覆盖 PATH 中的 Tart。镜像、克隆、删除、查询、停止、快照继续使用官方命令。每台运行中的 VM 有一个独立进程，持有官方 `config.json` PID 锁。管理界面退出不发送停止信号。仅点击接管时创建 `VZVirtualMachineView`，关窗释放显示视图，不调用 `stop`、`suspend` 或重新挂载设备。

## 维护者：从仓库根目录构建、验证

```sh
scripts/build-runtime.sh                 # 最后一行是候选 .app 路径
app=/path/to/CabinRuntime.app
scripts/test-runtime.sh "$app" "$HOME/.tart/vms/一台已停止的macOS舱"
scripts/install-runtime.sh "$app" --local-build  # 仅限本人从可信源码构建的本地版本
```

- 需要 Apple Silicon、macOS 13+ 及 Xcode（本机使用 16.2）。首次下载存入 `target/runtime/archives`，每次均校验 SHA-256 后才解包；SwiftPM 只用本地依赖。签名为本机 ad-hoc，授权仅 `com.apple.security.virtualization`，使用共享 NAT，不请求桥接权限。校验签名和标识不等于验证外部发布者身份，勿安装他人提供的运行引擎。
- 测试仅复制配置和 NVRAM，配空白稀疏盘。验证原生视图生命周期时不显示窗口、不启动客户机。已获前台操作许可且已有专用测试舱时，另跑 `scripts/test-takeover-live.sh window-qa-demo --allow-foreground`，需本机辅助功能权限、收件箱和 SSH；不自动启停或切舱。离线验证不能替代这一步。
- 以下独立安装仅用于未内置引擎的开发构建。安装目录为 `${CABIN_HOME:-$HOME/.cabin}/runtime/tart-2.43.0-<指纹>/CabinRuntime.app`，`current` 是原子切换的软链接。重跑安装脚本指向旧版即可回退；移走 `current` 软链接则下次改用官方运行方式。保留仍有进程使用的版本。回退不会重新启动运行中的 VM。桌面、CLI、MCP 需同步更新；已启动的旧 MCP 需在其客户端重新连接。
- 仅支持独立 RAW 磁盘、arm64 macOS、标准收件箱。显式 `tart_bin`、自定义挂载、已挂起、堆叠盘及过长的 Unix 路径使用官方启动方式。不能将旧进程热迁移。接管请求使用 VM 目录下 `view.sock`（0600），只接受同 UID 的打开请求；客户端核对该进程、命令行、Unix 对端和 PID 锁。旧进程 `detachable:false` 时遵循旧的窗口规则。

## 维护者：独立验证与回退

- 来自发布渠道的文件只能用匹配版本仓库中的 `scripts/install-runtime.sh /绝对路径/CabinRuntime.app`。默认验证开发者签名、版本、组件许可、虚拟化权限、装订票据和 Gatekeeper，不接受未公证候选或自签版本。校验失败时保留原选择，不要用 `--local-build` 跳过检查，也不要删除隔离属性。回退到已验证版本时，指定原版本目录中的应用，同样按其来源验证。
- 维护者在干净源码中运行 `scripts/package-runtime.sh /新输出目录`，只生成 Developer ID 签名候选 ZIP 和候选摘要，不安装、不公证、不上传。运行 `scripts/test-runtime-delivery.sh /候选包.zip` 在临时目录验证拒绝、切换、回退与损坏保护。候选通过不等于可以分发。正式交付前还需公证、装订应用、重新制包并从最终包解压，执行 `scripts/check-runtime-bundle.sh /绝对路径/CabinRuntime.app`。不要沿用候选摘要。

## 升级维护

`upstream.lock` 固定 [Tart 2.43.0](https://github.com/cirruslabs/tart/tree/666e1bdd27a0201e7a0b1fc5c9457d4ed68a20d3) 及运行依赖。`patches/runner.patch` 裁掉完整 CLI 专用的映像安装、参数解析、堆叠盘和预配置分支；ControlSocket 直接导入 NIOCore，避免引入含构建机路径的 NIOEmbedded 测试代码。`Runner.swift` 和 `Window.swift` 是 Cabin 自己的进程入口和窗口控制器。使用上游 VM、文件锁、平台设备和 ControlSocket；隔离的 Swift 包固定兼容 Xcode 16.2 的 SwiftNIO，不复用完整 CLI 的 38 个传递依赖。

升级时在独立分支核对上游 LICENSE、`Commands/Run.swift`、`VM.swift`、存储锁、网络及设备变动；更新 commit 和归档摘要、版本常量、补丁和依赖。先离线回归，再在一次性舱验收启动、接管、关窗、访客任务、网络、快照和停止；通过前不得自动切换。上游支持同等能力后优先移除补丁。Tart 按 [FSL-1.1-ALv2](LICENSE) 授权；保留来源声明及所有许可，未经独立核查不得作为商业竞品分发。
