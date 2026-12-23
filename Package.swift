// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "SunPigMarkdown",
    platforms: [.macOS(.v26)],
    products: [.executable(name: "SunPigMarkdown", targets: ["SunPigMarkdown"])],
    targets: [.executableTarget(name: "SunPigMarkdown", path: "App")],
    swiftLanguageModes: [.v5]
)
