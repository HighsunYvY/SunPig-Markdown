import Foundation
import WebKit
import CoreGraphics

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
        let inset = 18 * mm
        let scale = 174 * mm / width
        var paper = CGRect(x: 0, y: 0, width: 210 * mm, height: 297 * mm)
        let bytes = NSMutableData()
        guard width > 0, cuts.count >= 2,
              let sink = CGDataConsumer(data: bytes as CFMutableData),
              let context = CGContext(consumer: sink, mediaBox: &paper, nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let sortedLinks = links.sorted { $0.y < $1.y }
        var nextLink = 0
        for (top,bottom) in zip(cuts,cuts.dropFirst()) {
            try Task.checkCancellation()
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
                context.translateBy(x: inset, y: paper.height - inset - (bottom - top) * scale)
                context.scaleBy(x: scale, y: scale)
                context.drawPDFPage(page)
                context.restoreGState()
                while nextLink < sortedLinks.count, sortedLinks[nextLink].y < bottom {
                    let link = sortedLinks[nextLink]
                    if let url = URL(string: link.href), ["https","http"].contains(url.scheme) {
                        let rect = CGRect(x: inset + link.x * scale,
                                          y: paper.height - inset - (link.y - top + link.height) * scale,
                                          width: link.width * scale, height: link.height * scale)
                        context.setURL(url as CFURL, for: rect)
                    }
                    nextLink += 1
                }
                context.endPDFPage()
            }
        }
        context.closePDF()
        return bytes as Data
    }
}
