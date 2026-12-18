import AppKit
import Virtualization

// Run-only target. No registry, pull, provisioning, installation, or telemetry.
enum RuntimeError: Error {
    case VMConfigurationError(String), VMSocketFailed(UInt32, String)
    case PIDLockMissing(String), PIDLockFailed(String), Generic(String)
}
enum CI { static let version = "2.43.0" }
var vm: VM?

@main
struct Runner {
    static func shares(_ args: [String]) throws -> [VZDirectorySharingDeviceConfiguration] {
        var dirs = [String: VZSharedDirectory]()
        for arg in args where arg.hasPrefix("--dir=") {
            let parts = arg.dropFirst(6).split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            guard (parts.count == 2 || (parts.count == 3 && parts[2] == "ro")), !parts[0].isEmpty,
                  !parts[0].contains("/"), parts[1].hasPrefix("/"), dirs[parts[0]] == nil else {
                throw RuntimeError.Generic("挂载格式不支持，请使用官方运行方式")
            }
            dirs[parts[0]] = VZSharedDirectory(url: URL(fileURLWithPath: parts[1]), readOnly: parts.count == 3)
        }
        if dirs.isEmpty { return [] }
        let device = VZVirtioFileSystemDeviceConfiguration(tag: VZVirtioFileSystemDeviceConfiguration.macOSGuestAutomountTag)
        device.share = VZMultipleDirectoryShare(directories: dirs)
        return [device]
    }

    @MainActor static func main() {
        do { try run() } catch {
            FileHandle.standardError.write(Data("Cabin: \(error)\n".utf8))
            exit(1)
        }
    }

    @MainActor static func run() throws {
        let args = Array(CommandLine.arguments.dropFirst())
        let flags = ["--no-audio", "--no-clipboard", "--no-usb-accessories", "--no-graphics", "--cabin-window"]
        guard args.count >= 4, ["run", "validate"].contains(args[0]), let name = args.last,
              name.range(of: #"^cabin-[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$"#, options: .regularExpression) != nil,
              args.contains("--no-usb-accessories"), args.contains("--cabin-window"),
              args.dropFirst().dropLast().allSatisfy({ flags.contains($0) || $0.hasPrefix("--dir=") }) else {
            throw RuntimeError.Generic("运行参数无效")
        }
        signal(SIGPIPE, SIG_IGN)
        signal(SIGHUP, SIG_IGN)
        signal(SIGINT, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        let app = RuntimeApplication.shared
        app.setActivationPolicy(.accessory)
        let home = try Config().tartHomeDir
        let storage = try FileLock(lockURL: home)
        guard try storage.trylock() else { throw RuntimeError.Generic("计算舱存储正忙") }
        let root = home.appendingPathComponent("vms", isDirectory: true)
        let dir = VMDirectory(baseURL: root.appendingPathComponent(name, isDirectory: true))
        let config = try VMConfig(fromURL: dir.configURL)
        guard config.os == .darwin, config.version == 1, config.diskFormat == .raw,
              !dir.isStackedVM, try dir.state() == .Stopped else {
            throw RuntimeError.Generic("需要已停止的独立 macOS 磁盘")
        }
        for url in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) {
            let other = VMDirectory(baseURL: url)
            if try other.running(), try VMConfig(fromURL: other.configURL).macAddress == config.macAddress {
                throw RuntimeError.Generic("其他运行实例正在使用相同的网卡地址")
            }
        }
        let machine = try VM(vmDir: dir, directorySharingDevices: shares(args),
                             audio: !args.contains("--no-audio"), clipboard: !args.contains("--no-clipboard"),
                             noUSBAccessories: true)
        vm = machine
        // POSIX record locks are lost on *any* close of this file in the same process.
        // Never reopen config.json after this point. Tart list/stop use this exact lock.
        let lock = try dir.lock()
        guard try lock.trylock() else { throw RuntimeError.Generic("计算舱已在运行") }
        try storage.unlock()
        let desktop = Desktop(machine)
        if args[0] == "validate" {
            // Exercise the real native view without starting a guest or ordering a window front.
            for _ in 0..<30 {
                try autoreleasepool {
                    let w = desktop.prepare()
                    guard w === desktop.prepare(), !w.isVisible,
                          let view = w.contentView as? VZVirtualMachineView,
                          view.virtualMachine === machine.virtualMachine else {
                        throw RuntimeError.Generic("桌面挂载失败")
                    }
                    w.performClose(nil)
                    guard view.virtualMachine == nil, machine.virtualMachine.state == .stopped else {
                        throw RuntimeError.Generic("桌面未独立关闭")
                    }
                }
            }
            print("Cabin VM configuration valid; no boot; 30 hidden native view cycles")
            return
        }
        app.delegate = desktop
        let socket = try WindowSocket(dir.baseURL.appendingPathComponent("view.sock").path) { desktop.show() }
        let task = Task { @MainActor in
            do {
                try await machine.start(recovery: false, resume: false)
                if #available(macOS 14, *) {
                    let control = try await ControlSocket(dir.controlSocketURL, permissions: 0o600)
                    Task { try await control.run() }
                }
                if !args.contains("--no-graphics") && !Task.isCancelled { _ = desktop.show() }
                try await machine.run()
                exit(0)
            } catch {
                FileHandle.standardError.write(Data("Cabin: \(error)\n".utf8))
                exit(1)
            }
        }
        let signals = [SIGINT, SIGTERM].map { signo in
            let source = DispatchSource.makeSignalSource(signal: signo, queue: .main)
            source.setEventHandler { task.cancel() }
            source.resume()
            return source
        }
        withExtendedLifetime((lock, socket, desktop, signals)) { app.run() }
    }
}
