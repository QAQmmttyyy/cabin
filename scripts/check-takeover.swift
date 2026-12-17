import AppKit
import ApplicationServices

alarm(6)
guard AXIsProcessTrusted(), let pid = Int32(CommandLine.arguments[1]),
      let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == "dev.cabin.runtime" else { exit(2) }
let target = AXUIElementCreateApplication(pid)
func windows() -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(target, kAXWindowsAttribute as CFString, &value) == .success,
          let list = value as? [AXUIElement] else { exit(3) }
    return list
}
func waitFor(_ check: () -> Bool) {
    for _ in 0..<60 {
        if check() { return }
        usleep(30_000)
    }
    exit(4)
}
if CommandLine.arguments[2] == "close" {
    waitFor { app.isActive && windows().count == 1 }
    let window = windows()[0]
    var size: CFTypeRef?, close: CFTypeRef?
    var bounds = CGSize.zero
    guard AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &size) == .success,
          AXValueGetValue(size as! AXValue, .cgSize, &bounds), bounds.width >= 600, bounds.height >= 400,
          AXUIElementCopyAttributeValue(window, kAXCloseButtonAttribute as CFString, &close) == .success,
          AXUIElementPerformAction(close as! AXUIElement, kAXPressAction as CFString) == .success else { exit(5) }
}
waitFor { windows().isEmpty }
exit(app.isTerminated ? 6 : 0)
