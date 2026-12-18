import AppKit
import ApplicationServices

alarm(10)
guard AXIsProcessTrusted(), CommandLine.arguments.count == 3, let pid = Int32(CommandLine.arguments[1]),
      let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == "dev.cabin.runtime" else { exit(2) }
let target = AXUIElementCreateApplication(pid)
let action = CommandLine.arguments[2]
func get(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}
func windows() -> [AXUIElement] {
    guard let list = get(target, kAXWindowsAttribute) as? [AXUIElement] else { exit(3) }
    // Full screen adds a separate AXUnknown toolbar. Count all real windows.
    return list.filter { get($0, kAXSubroleAttribute) as? String != kAXUnknownSubrole }
}
func waitFor(_ check: () -> Bool) {
    for _ in 0..<100 {
        if check() { return }
        RunLoop.current.run(until: Date().addingTimeInterval(0.03))
    }
    fputs("Window assertion timed out: \(action)\n", stderr)
    exit(4)
}
if action != "idle" {
    waitFor { app.isActive && windows().count == 1 }
    guard let window = windows().first, let title = get(window, kAXTitleAttribute) as? String,
          title.hasPrefix("window-qa-"), title.hasSuffix(" — Cabin") else { exit(5) }
    waitFor {
        var bounds = CGSize.zero
        guard let size = get(window, kAXSizeAttribute), AXValueGetValue(size as! AXValue, .cgSize, &bounds) else { return false }
        return bounds.width >= 600 && bounds.height >= 400 && get(window, kAXMinimizedAttribute) as? Bool == false
    }
    func press(_ key: String) {
        guard let button = get(window, key), AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString) == .success else { exit(5) }
    }
    switch action {
    case "mini":
        press(kAXMinimizeButtonAttribute)
        // Stage Manager moves the window into a strip instead of setting AXMinimized.
        waitFor { get(target, kAXFrontmostAttribute) as? Bool == false || get(window, kAXMinimizedAttribute) as? Bool == true }
        exit(0)
    case "full":
        guard AXUIElementSetAttributeValue(window, "AXFullScreen" as CFString, kCFBooleanTrue) == .success else { exit(5) }
        waitFor { get(window, "AXFullScreen") as? Bool == true }
        usleep(950_000) // Wait out the Space transition before pressing the red button.
        press(kAXCloseButtonAttribute)
    case "cmd-w", "cmd-q":
        guard let source = CGEventSource(stateID: .privateState) else { exit(5) }
        for down in [true, false] {
            guard let key = CGEvent(keyboardEventSource: source, virtualKey: action == "cmd-w" ? 13 : 12, keyDown: down) else { exit(5) }
            key.flags = .maskCommand
            key.postToPid(pid)
            usleep(30_000)
        }
    case "close": press(kAXCloseButtonAttribute)
    default: exit(2)
    }
}
waitFor { windows().isEmpty }
exit(app.isTerminated ? 6 : 0)
