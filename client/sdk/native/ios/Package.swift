// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "MagicChatSDK",
    platforms: [.iOS(.v16)],
    products: [.library(name: "MagicChatSDK", targets: ["MagicChatSDK"])],
    targets: [
        .binaryTarget(name: "MagicChatCore", path: "MagicChatCore.xcframework"),
        .target(name: "MagicChatSDK", dependencies: ["MagicChatCore"], linkerSettings: [
            .linkedLibrary("sqlite3"), .linkedFramework("Security"), .linkedFramework("SystemConfiguration")
        ])
    ]
)
