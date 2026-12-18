// Capture just the sandbox window. screencapture -l can return a tilted
// Stage Manager thumbnail instead of the WKWebView's actual pixels.
import AppKit
import ScreenCaptureKit

@main struct CheckProxyDialog {
    static func main() async throws {
        alarm(12)
        _ = NSApplication.shared
        guard CGPreflightScreenCaptureAccess() else {
            print("无法验证弹窗像素：当前终端没有屏幕录制权限")
            exit(1)
        }
        let args = CommandLine.arguments
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        guard let win = content.windows.first(where: {
            $0.windowID == UInt32(args[1]) && $0.owningApplication?.processID == Int32(args[2])
        }) else { exit(1) }
        let config = SCStreamConfiguration()
        config.width = 2360
        config.height = 1560
        if args.last == "--srgb-window" { config.colorSpaceName = CGColorSpace.sRGB }
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        let image = try await SCScreenshotManager.captureImage(
            contentFilter: SCContentFilter(desktopIndependentWindow: win), configuration: config)
        let pixels = NSBitmapImageRep(cgImage: image)
        try pixels.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[3]))

        if args.count == 5 && ["--window-only", "--srgb-window"].contains(args[4]) { return }

        // The upper half of the centered sheet covers the black VM preview.
        // Check both sides independently, allowing for text and antialiasing.
        for side in [-1, 1] {
            var light = 0, total = 0
            for dx in stride(from: 4, through: 300, by: 4) {
                for dy in stride(from: 40, through: 160, by: 4) {
                    let color = pixels.colorAt(x: image.width / 2 + side * dx, y: image.height / 2 - dy)
                    if let gray = color?.usingColorSpace(.genericGray), gray.whiteComponent > 0.90 { light += 1 }
                    total += 1
                }
            }
            print("确认框上半区 \(side): 浅色底板像素 \(light)/\(total)")
            guard light * 100 >= total * 80 else { exit(1) }
        }
    }
}
