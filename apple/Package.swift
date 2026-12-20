// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "PacefoldCore", platforms: [.iOS(.v17), .watchOS(.v10)], products: [.library(name: "PacefoldCore", targets: ["PacefoldCore"])], targets: [
    .target(name: "PacefoldCore", path: "Shared", exclude: ["CompanionLink.swift"], sources: ["Core.swift"]),
    .testTarget(name: "PacefoldCoreTests", dependencies: ["PacefoldCore"], path: "Tests", resources: [.copy("fictional.json")])
])
