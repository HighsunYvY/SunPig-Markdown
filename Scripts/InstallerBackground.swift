// Render the disk image's 1x and 2x backgrounds without opening Finder.
import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let canvas = NSRect(x: 0, y: 0, width: 640, height: 388)

func color(_ rgb: Int) -> NSColor {
    let c = [16, 8, 0].map { CGFloat((rgb >> $0) & 255) / 255 }
    return NSColor(srgbRed: c[0], green: c[1], blue: c[2], alpha: 1)
}

func center(_ text: String, top: CGFloat, size: CGFloat, weight: NSFont.Weight, ink: Int) {
    let style: [NSAttributedString.Key:Any] = [
        .font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color(ink)
    ]
    let extent = text.size(withAttributes: style)
    text.draw(at: CGPoint(x: (canvas.width - extent.width) / 2, y: canvas.height - top - extent.height),
              withAttributes: style)
}

for scale in [1, 2] {
    let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 640 * scale, pixelsHigh: 388 * scale,
                                 bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                 colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let graphics = NSGraphicsContext(bitmapImageRep: image)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = graphics
    let cg = graphics.cgContext
    cg.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    NSGradient(colors: [color(0xffe3ca), color(0xfff7f4), color(0xfffafa), color(0xebe9fb)])!
        .draw(in: canvas, angle: -26)
    // Two rising arcs echo the warm and cool edges of the application icon.
    for (offset, ink) in [(0.0, 0xe15535), (14.0, 0x9f496f)] {
        let path = NSBezierPath()
        path.move(to: CGPoint(x: -20, y: 46 + offset))
        path.curve(to: CGPoint(x: 670, y: 71 - offset),
                   controlPoint1: CGPoint(x: 265, y: -36 - offset),
                   controlPoint2: CGPoint(x: 500, y: -29 + offset))
        color(ink).withAlphaComponent(0.22).setStroke()
        path.stroke()
    }
    center("SunPig Markdown", top: 37, size: 29, weight: .semibold, ink: 0x261d24)
    center("让想法升起。", top: 82, size: 15, weight: .regular, ink: 0x73565a)
    let arrow = NSBezierPath()
    arrow.lineWidth = 3
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    arrow.move(to: CGPoint(x: 293, y: 204))
    arrow.line(to: CGPoint(x: 347, y: 204))
    arrow.move(to: CGPoint(x: 336, y: 215))
    arrow.line(to: CGPoint(x: 347, y: 204))
    arrow.line(to: CGPoint(x: 336, y: 193))
    color(0xb74428).setStroke()
    arrow.stroke()
    center("将左侧图标拖入「应用程序」即可安装", top: 308, size: 15, weight: .medium, ink: 0x47353b)
    graphics.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    image.size = canvas.size
    let filename = scale == 1 ? "Install.png" : "Install@2x.png"
    try image.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(filename))
}
