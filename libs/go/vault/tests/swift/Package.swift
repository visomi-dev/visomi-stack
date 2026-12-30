// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "VaultConformance",
    platforms: [.macOS(.v14)],
    targets: [
        .binaryTarget(name: "VaultMobile", path: "VaultMobile.xcframework"),
        .testTarget(name: "VaultTests", dependencies: ["VaultMobile"])
    ]
)
