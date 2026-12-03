// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Talos",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "Talos",
            path: "Sources/Talos",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
