import Foundation
import WebKit
import CoreGraphics
import CoreText

private let mm: CGFloat = 72 / 25.4

enum PDFStyle: String, CaseIterable, Codable {
    case original, academic

    // Each window keeps its choice. New windows inherit the last selection.
    static var preferred: PDFStyle {
        get { PDFStyle(rawValue: UserDefaults.standard.string(forKey: "pdfStyle") ?? "") ?? .original }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "pdfStyle") }
    }

    var title: String { self == .original ? "Original" : "Academic" }
    var widthMM: Int { self == .original ? 174 : 150 }
    var heightMM: Int { self == .original ? 261 : 252 }

    func layout(request: Int, compact: Bool) -> [String: Any] {
        var defaults = ReportSettings()
        defaults.style = self
        return defaults.layout(request: request, compact: compact)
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
    struct Target: Decodable {
        let id: String
        let y: CGFloat
    }
    let targets: [Target]?
    let glyphs: [GlyphCheck.Sample]?
    let sections: [Section]
    let issues: [PDFIssue]
    enum Tail: String, Decodable { case available, applied }
    let tail: Tail?

    func bookmarks(for style: PDFStyle) -> [Bookmark] { bookmarks(in: ReportFormat(style)) }

    func bookmarks(in format: ReportFormat) -> [Bookmark] {
        guard width > 0, !slices.isEmpty else { return [] }
        let scale = format.body.width / width
        var index = 0
        return sections.map { item in
            while index + 1 < slices.count && item.y.rounded() >= slices[index + 1].top { index += 1 }
            let slice = slices[index]
            let offset = max(0, item.y - slice.top + (slice.header?.height ?? 0))
            return Bookmark(section: item, page: index,
                            point: CGPoint(x: 0, y: format.body.maxY - offset * scale + 12))
        }
    }

    // Quartz accepts one-based page numbers in its outline dictionary. Keep
    // the document vector-based and avoid serializing it again via PDFKit.
    private func outline(_ items: [Bookmark], paperWidth: CGFloat) -> CFDictionary {
        var i = 0
        func children(of level: Int) -> [[String: Any]] {
            var nodes = [[String: Any]]()
            while i < items.count && items[i].section.level > level {
                let item = items[i]
                i += 1
                let rect = CGRect(x: 0, y: item.point.y - 1, width: paperWidth, height: 1)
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
        // A clip alone can leave invisible letters in a PDF's search layer.
        // Mask only adjacent blocks. A changed plan cancels this capture.
        if slices.count > 1 {
            let valid = try await view.callAsyncJavaScript(
                "return window.sunpig.prepareCapture(request,topEdge,bottomEdge)",
                arguments: ["request": request, "topEdge": band.top, "bottomEdge": band.bottom],
                in: nil, contentWorld: .page)
            guard valid as? Bool == true else { throw CancellationError() }
            try Task.checkCancellation()
        }
        let config = WKPDFConfiguration()
        config.rect = CGRect(x: 0, y: band.top, width: ceil(width), height: band.height)
        let data = try await view.pdf(configuration: config)
        try Task.checkCancellation()
        return data
    }

    // Capture only a page at a time. Cache the current table header once,
    // without inserting extra rows into WebKit or moving subsequent links.
    @MainActor func compose(in view: WKWebView, style: PDFStyle, bookmarks: [Bookmark]) async throws -> Data {
        var defaults = ReportSettings()
        defaults.style = style
        return try await compose(in: view, settings: defaults, bookmarks: bookmarks)
    }

    @MainActor func compose(in view: WKWebView, settings: ReportSettings, bookmarks: [Bookmark],
                            range: Range<Int>? = nil, progress: (Int, Int) -> Void = { _,_ in }) async throws -> Data {
        let format = settings.format
        var paper = format.media
        let body = format.body
        let document = settings.info
        let selection = range ?? slices.indices
        guard !selection.isEmpty, selection.lowerBound >= 0, selection.upperBound <= slices.count,
              settings.valid else { throw CocoaError(.fileWriteUnknown) }
        let bytes = NSMutableData()
        var info = [kCGPDFContextCreator as String: "SunPig Markdown"]
        let title = document.title.isEmpty ? sections.first(where: { $0.level == 1 })?.title : document.title
        if let title { info[kCGPDFContextTitle as String] = title }
        if !document.author.isEmpty { info[kCGPDFContextAuthor as String] = document.author }
        guard width > 0, !slices.isEmpty, let sink = CGDataConsumer(data: bytes as CFMutableData),
              let context = CGContext(consumer: sink, mediaBox: &paper, info as CFDictionary) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let scale = body.width / width
        let sortedLinks = links.sorted { $0.y < $1.y }
        var destinations = [String: String]()
        let included = bookmarks.filter { selection.contains($0.page) }
        for item in included { destinations["#" + item.section.id] = item.key }
        var anchors: [Int: [(String, CGPoint)]] = [:]
        for item in included { anchors[item.page, default: []].append((item.key, item.point)) }
        var pageIndex = 0
        // Quartz destination keys are internal. Footnotes and authors' labels
        // may contain Unicode, punctuation, and two-way references.
        for (i, target) in (targets ?? []).sorted(by: { $0.y < $1.y }).enumerated() {
            while pageIndex + 1 < slices.count && target.y.rounded() >= slices[pageIndex+1].top { pageIndex += 1 }
            guard selection.contains(pageIndex), !target.id.isEmpty, destinations["#" + target.id] == nil else { continue }
            let key = "anchor-\(i)"
            let slice = slices[pageIndex]
            let y = body.maxY - max(0, target.y - slice.top + (slice.header?.height ?? 0)) * scale + 12
            destinations["#" + target.id] = key
            anchors[pageIndex, default: []].append((key, CGPoint(x: 0, y: y)))
        }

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

        let academic = format.style == .academic
        let font = CTFontCreateWithName((academic ? "TimesNewRomanPSMT" : "HelveticaNeue") as CFString,
                                        academic ? 10.5 : 9, nil)
        var cachedHeader: (Band, Data)?
        func draw(_ text: String, x: CGFloat, baseline: CGFloat, width: CGFloat, align: Double = 0) {
            guard !text.isEmpty, width > 0 else { return }
            func line(_ value: String) -> CTLine {
                CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: [
                    NSAttributedString.Key(kCTFontAttributeName as String): font,
                    NSAttributedString.Key(kCTForegroundColorAttributeName as String):
                        CGColor(gray: academic ? 0 : 0.45, alpha: 1)
                ]))
            }
            let raw = line(text)
            let fitted = CTLineCreateTruncatedLine(raw, width, .end, line("…")) ?? raw
            let offset = CTLineGetPenOffsetForFlush(fitted, align, width)
            context.saveGState()
            context.textMatrix = .identity
            context.textPosition = CGPoint(x: x + offset, y: baseline)
            CTLineDraw(fitted, context)
            context.restoreGState()
        }

        for index in selection {
            let slice = slices[index]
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
                for (key, point) in anchors[index] ?? [] { context.addDestination(key as CFString, at: point) }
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
                let number = format.number(at: index, count: slices.count)
                let center = format.centeredNumber
                let reserve = number.isEmpty ? 0 : (center ? body.width / 2 + 24 : 56)
                let baseline = min((academic ? 12 : 9) * mm, max(4, body.minY / 2 - 1))
                draw(document.header, x: body.minX, baseline: (paper.maxY + body.maxY) / 2 - 3, width: body.width)
                draw(document.footer, x: body.minX, baseline: baseline, width: body.width - reserve)
                draw(number, x: body.minX, baseline: baseline, width: body.width, align: center ? 0.5 : 1)
                context.endPDFPage()
            }
            progress(index - selection.lowerBound + 1, selection.count)
        }
        if !included.isEmpty {
            let adjusted = included.map { Bookmark(section: $0.section, page: $0.page - selection.lowerBound, point: $0.point) }
            CGPDFContextSetOutline(context, outline(adjusted, paperWidth: paper.width))
        }
        context.closePDF()
        return bytes as Data
    }
}
