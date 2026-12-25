import Foundation
import WebKit
import CoreGraphics
import CoreText

struct PagePlan: Decodable {
    struct Link: Decodable {
        let href: String
        let x, y, width, height: CGFloat
    }
    let width: CGFloat
    let cuts: [CGFloat]
    let links: [Link]

    // One WebKit vector capture at a time. Never create a full-document bitmap.
    @MainActor func compose(in view: WKWebView) async throws -> Data {
        let mm: CGFloat = 72 / 25.4
        var paper = CGRect(x: 0, y: 0, width: 210 * mm, height: 297 * mm)
        // Quartz measures from the bottom. The WebKit column starts 23 mm below the top.
        let body = CGRect(x: 30 * mm, y: 22 * mm, width: 150 * mm, height: 252 * mm)
        let footerFont = CTFontCreateWithName("TimesNewRomanPSMT" as CFString, 10.5, nil)
        let bytes = NSMutableData()
        guard width > 0, cuts.count >= 2,
              let sink = CGDataConsumer(data: bytes as CFMutableData),
              let context = CGContext(consumer: sink, mediaBox: &paper, nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let scale = body.width / width
        let sortedLinks = links.sorted { $0.y < $1.y }
        var nextLink = 0
        var activeLinks = [Link]()
        for (index, (top, bottom)) in zip(cuts, cuts.dropFirst()).enumerated() {
            try Task.checkCancellation()
            guard top >= 0, bottom > top, bottom - top <= ceil(body.height / scale) else {
                throw CocoaError(.fileWriteUnknown)
            }
            let sliceHeight = min(body.height, (bottom - top) * scale)
            let slice = CGRect(x: body.minX, y: body.maxY - sliceHeight, width: body.width, height: sliceHeight)
            let config = WKPDFConfiguration()
            config.rect = CGRect(x: 0, y: top, width: ceil(width), height: bottom - top)
            let data = try await view.pdf(configuration: config)
            try Task.checkCancellation()
            try autoreleasepool {
                guard let provider = CGDataProvider(data: data as CFData),
                      let input = CGPDFDocument(provider), let page = input.page(at: 1) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                context.beginPDFPage(nil)
                context.saveGState()
                // Anchor the rounded WebKit capture to the same top edge as the links.
                let bounds = page.getBoxRect(.mediaBox)
                context.clip(to: slice)
                context.translateBy(x: body.minX - bounds.minX * scale, y: body.maxY - bounds.maxY * scale)
                context.scaleBy(x: scale, y: scale)
                context.drawPDFPage(page)
                context.restoreGState()
                while nextLink < sortedLinks.count, sortedLinks[nextLink].y < bottom {
                    activeLinks.append(sortedLinks[nextLink])
                    nextLink += 1
                }
                for link in activeLinks {
                    guard let url = URL(string: link.href), ["https","http"].contains(url.scheme) else { continue }
                    let rect = CGRect(x: body.minX + link.x * scale,
                                      y: body.maxY - (link.y - top + link.height) * scale,
                                      width: link.width * scale, height: link.height * scale).intersection(slice)
                    if !rect.isEmpty { context.setURL(url as CFURL, for: rect) }
                }
                activeLinks.removeAll { $0.y + $0.height <= bottom }

                let label = NSAttributedString(string: String(index + 1), attributes: [
                    NSAttributedString.Key(kCTFontAttributeName as String): footerFont,
                    NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)
                ])
                let line = CTLineCreateWithAttributedString(label)
                let advance = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
                context.textMatrix = .identity
                context.textPosition = CGPoint(x: paper.midX - advance / 2, y: 12 * mm)
                CTLineDraw(line, context)
                context.endPDFPage()
            }
        }
        context.closePDF()
        return bytes as Data
    }
}
