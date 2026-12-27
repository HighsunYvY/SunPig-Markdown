// Run swift Scripts/Icon.swift to regenerate the macOS and Windows icons.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let iconSet = root.appendingPathComponent(".build/SunPig.iconset", isDirectory: true)
let destination = root.appendingPathComponent("Resources/AppIcon.icns")
let artwork = root.appendingPathComponent("Resources/SunPig-Glass.png")
guard let source = CGImageSourceCreateWithURL(artwork as CFURL, nil),
      let logo = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    throw CocoaError(.fileReadCorruptFile, userInfo: [NSURLErrorKey: artwork])
}
let space = CGColorSpace(name: CGColorSpace.sRGB)!

func rgb(_ hex: Int, alpha: CGFloat = 1) -> CGColor {
    let channels = [16, 8, 0].map { CGFloat((hex >> $0) & 255) / 255 }
    return CGColor(colorSpace: space, components: channels + [alpha])!
}

// In the 16–64 px representations the two glass highlights would merge.
// Open up the snout and align its dark accents to separate pixels.
func drawSmallSnout(_ ctx: CGContext, pixels: Int) {
    let size = CGFloat(pixels)
    let unit = 1024 / size
    ctx.saveGState()
    ctx.scaleBy(x: unit, y: unit)
    let x = floor(0.72 * size) + 0.5
    let y = floor(0.47 * size) + 0.5
    let radius = max(1.85, size * 0.064)
    ctx.setFillColor(rgb(0xFFFFFF))
    ctx.fillEllipse(in: CGRect(x: x - radius, y: y - radius * 0.83, width: radius * 2, height: radius * 1.6))
    let width = max(1.06, size * 0.024)
    ctx.setFillColor(rgb(0x66132B))
    for side: CGFloat in [-1, 1] {
        ctx.saveGState()
        ctx.translateBy(x: x + side * max(1, size * 0.02), y: y)
        ctx.rotate(by: 0.42)
        ctx.fillEllipse(in: CGRect(x: -width / 2, y: -width * 0.63, width: width, height: width * 1.26))
        ctx.restoreGState()
    }
    if pixels >= 32 {
        // Below 32 px the arc would run into the nostrils.
        ctx.setStrokeColor(rgb(0xD43D24))
        ctx.setLineWidth(max(0.72, size * 0.018))
        ctx.move(to: CGPoint(x: x - radius, y: y - radius * 0.18))
        ctx.addQuadCurve(to: CGPoint(x: x + radius * 0.36, y: y - radius),
                         control: CGPoint(x: x - radius * 0.72, y: y - radius * 1.1))
        ctx.strokePath()
    }
    ctx.restoreGState()
}

func icon(pixels: Int) -> CGImage {
    let ctx = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                        bytesPerRow: 0, space: space,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(pixels) / 1024
    ctx.scaleBy(x: scale, y: scale)

    // Continuous corners, on the standard inset macOS icon canvas.
    let page = CGMutablePath()
    page.move(to: CGPoint(x: 390, y: 100))
    for i in 0..<4 {
        let rotation = CGAffineTransform(translationX: 512, y: 512)
            .rotated(by: CGFloat(i) * .pi / 2).translatedBy(x: -512, y: -512)
        page.addLine(to: CGPoint(x: 634, y: 100), transform: rotation)
        page.addCurve(to: CGPoint(x: 924, y: 390),
                      control1: CGPoint(x: 863, y: 100),
                      control2: CGPoint(x: 924, y: 161), transform: rotation)
    }
    page.closeSubpath()
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -15 * scale), blur: 36 * scale,
                  color: rgb(0x1C202A, alpha: 0.26))
    ctx.addPath(page)
    ctx.setFillColor(rgb(0xFFFFFF))
    ctx.fillPath()
    ctx.restoreGState()
    ctx.addPath(page)
    ctx.setStrokeColor(rgb(0x555A60, alpha: 0.14))
    ctx.setLineWidth(2)
    ctx.strokePath()

    // Center the visible glass, allowing less white space at small sizes.
    let side: CGFloat = pixels <= 64 ? 824 : 768
    // The visible center of the source PNG is 8 pixels above and left of center.
    let offset = side * 8 / CGFloat(logo.width)
    let origin = (1024 - side) / 2
    ctx.interpolationQuality = .high
    ctx.draw(logo, in: CGRect(x: origin + offset, y: origin - offset, width: side, height: side))
    if pixels <= 64 { drawSmallSnout(ctx, pixels: pixels) }
    return ctx.makeImage()!
}

// The icon set and ICO share sizes, as do several 1x and 2x files.
private var pngBySize = [Int: Data]()
func png(_ pixels: Int) throws -> Data {
    if let image = pngBySize[pixels] { return image }
    let data = NSMutableData()
    guard let output = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
        throw CocoaError(.fileWriteUnknown)
    }
    CGImageDestinationAddImage(output, icon(pixels: pixels), nil)
    guard CGImageDestinationFinalize(output) else { throw CocoaError(.fileWriteUnknown) }
    let image = data as Data
    pngBySize[pixels] = image
    return image
}

// ICO stores a 6-byte header, a 16-byte entry for each size, then the PNGs.
func writeWindowsIcons(to folder: URL) throws {
    let sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    var directory = Data([0, 0, 1, 0, UInt8(sizes.count), 0])
    var images = Data()
    for pixels in sizes {
        let image = try png(pixels)
        let side = UInt8(truncatingIfNeeded: pixels) // 0 denotes 256 px.
        let offset = 6 + 16 * sizes.count + images.count
        directory.append(contentsOf: [side, side, 0, 0, 1, 0, 32, 0])
        for number in [image.count, offset] {
            withUnsafeBytes(of: UInt32(number).littleEndian) { directory.append(contentsOf: $0) }
        }
        images.append(image)
        if pixels == 256 { try image.write(to: folder.appendingPathComponent("icon.png"), options: .atomic) }
    }
    try (directory + images).write(to: folder.appendingPathComponent("icon.ico"), options: .atomic)
}

try FileManager.default.createDirectory(at: iconSet, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let suffix = scale == 2 ? "@2x" : ""
        let file = iconSet.appendingPathComponent("icon_\(points)x\(points)\(suffix).png")
        try png(points * scale).write(to: file, options: .atomic)
    }
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["-c", "icns", iconSet.path, "-o", destination.path]
try tool.run()
tool.waitUntilExit()
if tool.terminationStatus != 0 { exit(tool.terminationStatus) }

let windows = root.appendingPathComponent("Windows/icons", isDirectory: true)
if FileManager.default.fileExists(atPath: windows.path) { try writeWindowsIcons(to: windows) }
