// swift-tools-version: 5.10
import PackageDescription

// Only the VM runner. Official Tart still manages storage, CLI and guest RPCs.
let package = Package(
    name: "CabinRuntime", platforms: [.macOS(.v13)],
    dependencies: [.package(path: "Semaphore"), .package(path: "swift-nio")],
    targets: [.executableTarget(name: "CabinRuntime", dependencies: [
        "Semaphore", .product(name: "NIOCore", package: "swift-nio"),
        .product(name: "NIOPosix", package: "swift-nio"),
    ], path: "Sources")])
