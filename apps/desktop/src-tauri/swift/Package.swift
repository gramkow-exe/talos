// swift-tools-version:5.9
// Native macOS pieces of the Talos desktop app, called from Rust through swift-rs.
import PackageDescription

let package = Package(
  name: "TalosNative",
  platforms: [.macOS(.v13)],
  products: [.library(name: "TalosNative", type: .static, targets: ["TalosNative"])],
  targets: [
    .target(name: "TalosNative", path: "Sources/TalosNative")
  ]
)
