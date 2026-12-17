// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "DianbaoSDK",
    platforms: [.iOS(.v16)],
    products: [.library(name: "DianbaoSDK", targets: ["DianbaoSDK"])],
    targets: [
        .binaryTarget(name: "DianbaoCore", path: "DianbaoCore.xcframework"),
        .target(name: "DianbaoSDK", dependencies: ["DianbaoCore"], linkerSettings: [
            .linkedLibrary("sqlite3"), .linkedFramework("Security"), .linkedFramework("SystemConfiguration")
        ])
    ]
)
