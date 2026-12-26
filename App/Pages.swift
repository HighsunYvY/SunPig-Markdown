import Foundation
import WebKit
import CoreGraphics
import CoreText

private let mm: CGFloat = 72 / 25.4

enum PDFStyle: String, CaseIterable {
    case original, academic

    // Each window keeps its choice. New windows inherit the last selection.
    static var preferred: PDFStyle {
        get { PDFStyle(rawValue: UserDefaults.standard.string(forKey: "pdfStyle") ?? "") ?? .original }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "pdfStyle") }
    }

    var title: String { self == .original ? "Original" : "Academic" }
    var widthMM: Int { self == .original ? 174 : 150 }
    var heightMM: Int { self == .original ? 261 : 252 }

    // Quartz measures up from the bottom. Use the same dimensions for
    // paper-width writing, WebKit line measurement and the PDF transform.
    fileprivate var body: CGRect {
        CGRect(x: (210 - CGFloat(widthMM)) * mm / 2, y: (self == .original ? 18 : 22) * mm,
               width: CGFloat(widthMM) * mm, height: CGFloat(heightMM) * mm)
    }

    func layout(request: Int, compact: Bool) -> [String: Any] {
        ["request": request, "style": rawValue, "widthMM": widthMM, "heightMM": heightMM, "compact": compact]
    }
}

struct PagePlan: Decodable {
    struct Link: Decodable {
        let href: String
        let x, y, width, height: CGFloat
    }
    struct Band: Decodable, Equatable {
        let top, bottom: CGFloat
        var height: CGFloat { bottom - top }
    }
    struct Slice: Decodable {
        let top, bottom: CGFloat
        let line: Int
        let header: Band?
    }
    struct Section: Decodable {
        let id, title: String
        let level, line: Int
        let y: CGFloat
    }
    struct Bookmark {
        let section: Section
        let page: Int
        let point: CGPoint
        var key: String { "section-\(section.line)" }
    }

    let request: Int
    let width: CGFloat
    let slices: [Slice]
    let links: [Link]
    let sections: [Section]
    let issues: [PDFIssue]
    enum Tail: String, Decodable { case available, applied }
    let tail: Tail?

    func bookmarks(for style: PDFStyle) -> [Bookmark] {
        guard width > 0, !slices.isEmpty else { return [] }
        let scale = style.body.width / width
        var index = 0
        return sections.map { item in
            while index + 1 < slices.count && item.y.rounded() >= slices[index + 1].top { index += 1 }
            let slice = slices[index]
            let offset = max(0, item.y - slice.top + (slice.header?.height ?? 0))
            return Bookmark(section: item, page: index,
                            point: CGPoint(x: 0, y: style.body.maxY - offset * scale + 12))
        }
    }

    // Quartz accepts one-based page numbers in its outline dictionary. Keep
    // the document vector-based and avoid serializing it again via PDFKit.
    private func outline(_ items: [Bookmark]) -> CFDictionary {
        var i = 0
        func children(of level: Int) -> [[String: Any]] {
            var nodes = [[String: Any]]()
            while i < items.count && items[i].section.level > level {
                let item = items[i]
                i += 1
                let rect = CGRect(x: 0, y: item.point.y - 1, width: 210 * mm, height: 1)
                var node: [String: Any] = [
                    kCGPDFOutlineTitle as String: item.section.title,
                    kCGPDFOutlineDestination as String: item.page + 1,
                    kCGPDFOutlineDestinationRect as String: rect.dictionaryRepresentation
                ]
                let nested = children(of: item.section.level)
                if !nested.isEmpty { node[kCGPDFOutlineChildren as String] = nested }
                nodes.append(node)
            }
            return nodes
        }
        return [kCGPDFOutlineChildren as String: children(of: 0)] as CFDictionary
    }

    @MainActor private func capture(_ band: Band, in view: WKWebView) async throws -> Data {
        try Task.checkCancellation()
        let config = WKPDFConfiguration()
        config.rect = CGRect(x: 0, y: band.top, width: ceil(width), height: band.height)
        let data = try await view.pdf(configuration: config)
        try Task.checkCancellation()
        return data
    }

    // Capture only a page at a time. Cache the current table header once,
    // without inserting extra rows into WebKit or moving subsequent links.
    @MainActor func compose(in view: WKWebView, style: PDFStyle, bookmarks: [Bookmark]) async throws -> Data {
        var paper = CGRect(x: 0, y: 0, width: 210 * mm, height: 297 * mm)
        let body = style.body
        let bytes = NSMutableData()
        var info = [kCGPDFContextCreator as String: "SunPig Markdown"]
        if let title = sections.first(where: { $0.level == 1 })?.title {
            info[kCGPDFContextTitle as String] = title
        }
        guard width > 0, !slices.isEmpty, let sink = CGDataConsumer(data: bytes as CFMutableData),
              let context = CGContext(consumer: sink, mediaBox: &paper, info as CFDictionary) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let scale = body.width / width
        let sortedLinks = links.sorted { $0.y < $1.y }
        var destinations = [String: String]()
        for item in bookmarks { destinations["#" + item.section.id] = item.key }

        func paint(_ data: Data, _ band: Band, at top: CGFloat) throws {
            guard let provider = CGDataProvider(data: data as CFData),
                  let input = CGPDFDocument(provider), let page = input.page(at: 1) else { throw CocoaError(.fileReadCorruptFile) }
            let clip = CGRect(x: body.minX, y: top - band.height * scale,
                              width: body.width, height: band.height * scale)
            let bounds = page.getBoxRect(.mediaBox)
            context.saveGState()
            context.clip(to: clip)
            context.translateBy(x: body.minX - bounds.minX * scale, y: top - bounds.maxY * scale)
            context.scaleBy(x: scale, y: scale)
            context.drawPDFPage(page)
            context.restoreGState()

            // Find the links in this band. A header can be painted many times.
            var lo = 0, hi = sortedLinks.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if sortedLinks[mid].y < band.top - 1 { lo = mid + 1 } else { hi = mid }
            }
            for link in sortedLinks[lo...] {
                if link.y >= band.bottom { break }
                let rect = CGRect(x: body.minX + link.x * scale,
                                  y: top - (link.y - band.top + link.height) * scale,
                                  width: link.width * scale, height: link.height * scale).intersection(clip)
                guard !rect.isEmpty else { continue }
                if let name = destinations[link.href] {
                    context.setDestination(name as CFString, for: rect)
                } else if let url = URL(string: link.href), ["https", "http"].contains(url.scheme) {
                    context.setURL(url as CFURL, for: rect)
                }
            }
        }

        let academic = style == .academic
        let font = CTFontCreateWithName((academic ? "TimesNewRomanPSMT" : "HelveticaNeue") as CFString,
                                        academic ? 10.5 : 9, nil)
        var cachedHeader: (Band, Data)?
        var nextSection = 0
        for (index, slice) in slices.enumerated() {
            let band = Band(top: slice.top, bottom: slice.bottom)
            let head = slice.header
            let height = band.height + (head?.height ?? 0)
            guard band.top >= 0, band.height > 0, height <= ceil(body.height / scale) else {
                throw CocoaError(.fileWriteUnknown)
            }
            if let head, cachedHeader?.0 != head {
                cachedHeader = (head, try await capture(head, in: view))
            }
            let data = try await capture(band, in: view)
            try autoreleasepool {
                context.beginPDFPage(nil)
                while nextSection < bookmarks.count && bookmarks[nextSection].page == index {
                    let item = bookmarks[nextSection]
                    context.addDestination(item.key as CFString, at: item.point)
                    nextSection += 1
                }
                var top = body.maxY
                if let head, let header = cachedHeader?.1 {
                    try paint(header, head, at: top)
                    top -= head.height * scale
                }
                try paint(data, band, at: top)
                if academic && index + 1 < slices.count && slices[index + 1].header != nil {
                    context.setFillColor(gray: 0.08, alpha: 1)
                    context.fill(CGRect(x: body.minX, y: body.maxY - height * scale,
                                        width: body.width, height: 0.8))
                }
                if academic || slices.count > 1 {
                    let label = NSAttributedString(string: String(index + 1), attributes: [
                        NSAttributedString.Key(kCTFontAttributeName as String): font,
                        NSAttributedString.Key(kCTForegroundColorAttributeName as String):
                            CGColor(gray: academic ? 0 : 0.45, alpha: 1)
                    ])
                    let line = CTLineCreateWithAttributedString(label)
                    let advance = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
                    context.textMatrix = .identity
                    context.textPosition = CGPoint(x: academic ? paper.midX - advance / 2 : body.maxX - advance,
                                                   y: (academic ? 12 : 9) * mm)
                    CTLineDraw(line, context)
                }
                context.endPDFPage()
            }
        }
        if !bookmarks.isEmpty { CGPDFContextSetOutline(context, outline(bookmarks)) }
        context.closePDF()
        return bytes as Data
    }
}
