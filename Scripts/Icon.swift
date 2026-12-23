// Optional macOS artwork generator. From the repository root: swift Scripts/Icon.swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let iconSet = root.appendingPathComponent(".build/SunPig.iconset", isDirectory: true)
let destination = root.appendingPathComponent("Resources/AppIcon.icns")
let space = CGColorSpace(name: CGColorSpace.sRGB)!

func rgb(_ hex: Int, alpha: CGFloat = 1) -> CGColor {
    let channels = [16, 8, 0].map { CGFloat((hex >> $0) & 255) / 255 }
    return CGColor(colorSpace: space, components: channels + [alpha])!
}

func icon(pixels: Int) -> CGImage {
    let ctx = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                        bytesPerRow: 0, space: space,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(pixels) / 1024
    ctx.scaleBy(x: scale, y: scale)
    func gradient(_ path: CGPath, colors: [CGColor], top: CGFloat, bottom: CGFloat) {
        let wash = CGGradient(colorsSpace: space, colors: colors as CFArray, locations: nil)!
        ctx.saveGState()
        ctx.addPath(path)
        ctx.clip()
        ctx.drawLinearGradient(wash, start: CGPoint(x: 512, y: top), end: CGPoint(x: 512, y: bottom),
                               options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        ctx.restoreGState()
    }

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
    gradient(page, colors: [rgb(0xFFFFFF), rgb(0xFCFBF9), rgb(0xECEEF1)], top: 924, bottom: 100)
    ctx.addPath(page)
    ctx.setStrokeColor(rgb(0x555A60, alpha: 0.14))
    ctx.setLineWidth(2)
    ctx.strokePath()

    let sun = CGMutablePath()
    sun.addArc(center: CGPoint(x: 512, y: 526), radius: 244,
               startAngle: 0, endAngle: .pi, clockwise: false)
    sun.closeSubpath()
    gradient(sun, colors: [rgb(0xFFCB59), rgb(0xFF9846), rgb(0xFF6946)], top: 770, bottom: 526)

    // Align the bottoms of the rectangular strokes to whole pixels at every scale.
    let widths: [CGFloat] = [516, 364, 446, 262]
    let weight = max(1, (34 * scale).rounded()) / scale
    ctx.setFillColor(rgb(0x30333A))
    for (index, width) in widths.enumerated() {
        let baseline = ((450 - CGFloat(index) * 72) * scale).rounded() / scale
        ctx.fill(CGRect(x: (254 * scale).rounded() / scale, y: baseline,
                        width: (width * scale).rounded() / scale, height: weight))
    }
    return ctx.makeImage()!
}

try FileManager.default.createDirectory(at: iconSet, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let suffix = scale == 2 ? "@2x" : ""
        let file = iconSet.appendingPathComponent("icon_\(points)x\(points)\(suffix).png")
        let output = CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(output, icon(pixels: points * scale), nil)
        guard CGImageDestinationFinalize(output) else { throw CocoaError(.fileWriteUnknown) }
    }
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["-c", "icns", iconSet.path, "-o", destination.path]
try tool.run()
tool.waitUntilExit()
if tool.terminationStatus != 0 { exit(tool.terminationStatus) }
