// swift-tools-version: 6.2
import PackageDescription

// Only builds configured with a trusted release key need the updater.
// Ordinary local builds and previews keep their offline Swift build.
let updates = Context.environment["SUNPIG_SPARKLE"] == "1"
let package = Package(
    name: "SunPigMarkdown",
    platforms: [.macOS(.v26)],
    products: [.executable(name: "SunPigMarkdown", targets: ["SunPigMarkdown"])],
    targets: [
        .executableTarget(
            name: "SunPigMarkdown",
            dependencies: updates ? ["Sparkle"] : [],
            path: "App",
            linkerSettings: updates ? [
                .unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])
            ] : []
        )
    ] + (updates ? [
        .binaryTarget(
            name: "Sparkle",
            url: "https://github.com/sparkle-project/Sparkle/releases/download/2.11.1/Sparkle-for-Swift-Package-Manager.zip",
            checksum: "a2117a9371eae8058cee212525e16c0613b553ab068e66e70642e3b0a3ef9628"
        )
    ] : []),
    swiftLanguageModes: [.v5]
)
