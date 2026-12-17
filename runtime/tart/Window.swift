import AppKit
import Virtualization
import NIOCore

// The VM owns the process. The window is just a temporary client of the VM.
@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow?
    private let machine: VM
    private var closingFullScreen = false

    init(_ machine: VM) { self.machine = machine }

    func prepare() -> NSWindow {
        if let window { return window }
        let view = VZVirtualMachineView()
        if #available(macOS 14, *) {
            view.automaticallyReconfiguresDisplay = machine.config.displayRefit ?? true
        }
        view.virtualMachine = machine.virtualMachine
        let display = machine.config.display
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: display.width, height: display.height),
                         styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        w.title = "\(machine.name.dropFirst(6)) — Cabin"
        w.isReleasedWhenClosed = false
        w.isRestorable = false
        w.tabbingMode = .disallowed
        w.collectionBehavior = [.fullScreenPrimary]
        w.delegate = self
        w.contentView = view
        w.center()
        w.setFrameAutosaveName("Cabin-\(machine.name)")
        window = w
        return w
    }

    func show() -> Bool {
        guard machine.virtualMachine.state == .running, !closingFullScreen else { return false }
        let w = prepare()
        if w.isMiniaturized { w.deminiaturize(nil) }
        NSApp.unhide(nil)
        NSApp.activate(ignoringOtherApps: true)
        w.makeKeyAndOrderFront(nil)
        w.makeFirstResponder(w.contentView)
        return w.isVisible && !w.isMiniaturized
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        let root = NSMenuItem()
        menu.addItem(root)
        root.submenu = appMenu
        for key in ["w", "q"] {
            let item = appMenu.addItem(withTitle: key == "w" ? "关闭窗口" : "返回后台，继续运行",
                                       action: #selector(dismiss), keyEquivalent: key)
            item.target = self
        }
        NSApp.mainMenu = menu
        // An accessory app has no visible menu bar. Keep Cmd-W/Q local even
        // when the VM view is first responder; never install a global monitor.
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
               let key = event.charactersIgnoringModifiers, ["w", "q"].contains(key) {
                self?.dismiss()
                return nil
            }
            return event
        }
    }

    @objc private func dismiss() { window?.performClose(nil) }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if sender.styleMask.contains(.fullScreen) {
            if !closingFullScreen {
                closingFullScreen = true
                sender.toggleFullScreen(nil)
            }
            return false
        }
        return true
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        if closingFullScreen { closingFullScreen = false; window?.close() }
    }

    func windowDidFailToExitFullScreen(_ window: NSWindow) { closingFullScreen = false }

    func windowWillClose(_ notification: Notification) {
        (window?.contentView as? VZVirtualMachineView)?.virtualMachine = nil
        window = nil
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

// One local command. No stop, input injection, screen capture or network listener.
// Bind only after acquiring Tart's config PID lock. The client checks LOCAL_PEERPID
// against that lock before sending anything, even after a runner upgrade.
final class WindowSocket {
    private let source: DispatchSourceRead
    private let path: String
    private let inode: ino_t

    init(_ path: String, show: @escaping @MainActor () -> Bool) throws {
        let address = try SocketAddress(unixDomainSocketPath: path)
        var info = stat()
        if lstat(path, &info) == 0 && info.st_mode & S_IFMT == S_IFSOCK && info.st_uid == geteuid() {
            unlink(path)
        }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw POSIXError(.EMFILE) }
        guard fcntl(fd, F_SETFL, O_NONBLOCK) == 0,
              address.withSockAddr({ bind(fd, $0, socklen_t($1)) }) == 0,
              fchmodat(AT_FDCWD, path, 0o600, AT_SYMLINK_NOFOLLOW) == 0,
              lstat(path, &info) == 0, listen(fd, 8) == 0 else {
            let error = NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            close(fd)
            throw error
        }
        self.path = path
        inode = info.st_ino
        source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: DispatchQueue(label: "cabin.desktop"))
        source.setCancelHandler { close(fd) }
        source.setEventHandler {
            let client = accept(fd, nil, nil)
            guard client >= 0 else { return }
            var uid: uid_t = 0, gid: gid_t = 0, command: UInt8 = 0
            var event = pollfd(fd: client, events: Int16(POLLIN), revents: 0)
            guard getpeereid(client, &uid, &gid) == 0, uid == geteuid(), poll(&event, 1, 500) == 1,
                  read(client, &command, 1) == 1, command == 79 else { close(client); return }
            DispatchQueue.main.async {
                defer { close(client) }
                var result: UInt8 = show() ? 1 : 0
                _ = write(client, &result, 1)
            }
        }
        source.resume()
    }

    deinit {
        source.cancel()
        var info = stat()
        if lstat(path, &info) == 0 && info.st_ino == inode { unlink(path) }
    }
}
