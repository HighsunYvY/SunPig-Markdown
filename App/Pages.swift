import Foundation
import WebKit
import CoreGraphics
import CoreText

enum PDFStyle: String, CaseIterable, Codable {
    case original, academic

    // Each window keeps its choice. New windows inherit the last selection.
    static var preferred: PDFStyle {
        get { PDFStyle(rawValue: UserDefaults.standard.string(forKey: "pdfStyle") ?? "") ?? .original }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "pdfStyle") }
    }

    var title: String { self == .original ? "Original" : "Academic" }
}

struct PagePlan: Decodable {
    struct Link: Decodable {
        let href: String
        let x, y, width, height: CGFloat
    }
    struct Band: Decodable, Equatable {
        let top, bottom: CGFloat
        var continuation: String? = nil
        var height: CGFloat { bottom - top }
        var reserved: CGFloat { height + (continuation == nil ? 0 : 24) }
    }
    struct Slice: Decodable {
        enum Kind: String, Decodable { case cover, abstract, contents, body }
        let top, bottom: CGFloat
        let line: Int
        let header: Band?
        let footer, limit, reserve: CGFloat?
        let notes: [Band]?
        let kind: Kind?
        let label: String?
    }
    struct SourceAnchor: Decodable {
        let line, page: Int
        let offset: CGFloat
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
    }

    struct Quality: Decodable {
        let bodyPages, utilization, widePages, footnotes: Int
    }
    let quality: Quality
    let request: Int
    let width: CGFloat
    let documentTitle, documentAuthor: String?
    let slices: [Slice]
    let anchors: [SourceAnchor]
    let links: [Link]
    struct Target: Decodable {
        let offset: CGFloat?
        let id: String
        let y: CGFloat
    }
    let targets: [Target]?
    let glyphs: [GlyphCheck.Sample]?
    let sections: [Section]
    let issues: [PDFIssue]
    enum Tail: String, Decodable { case available, applied }
    let tail: Tail?

    // Headings and inline targets arrive in vertical order. Repeated table
    // headers shift both kinds of destination by the same amount.
    private func destination(at y: CGFloat, in format: ReportFormat, page: inout Int, explicit: CGFloat? = nil) -> CGPoint {
        while page + 1 < slices.count && y.rounded() >= slices[page + 1].top { page += 1 }
        let slice = slices[page]
        var sheet = format
        if slice.limit != nil { sheet.landscape = true }
        let offset = explicit ?? max(0, y - slice.top + (slice.header?.reserved ?? 0))
        return CGPoint(x: 0, y: sheet.body.maxY - offset * (format.body.width / width) + 12)
    }

    func bookmarks(in format: ReportFormat) -> [Bookmark] {
        guard width > 0, !slices.isEmpty else { return [] }
        var page = 0
        return sections.map { section in
            let point = destination(at: section.y, in: format, page: &page)
            return Bookmark(section: section, page: page, point: point)
        }
    }

    // Quartz accepts one-based page numbers in its outline dictionary. Keep
    // the document vector-based and avoid serializing it again via PDFKit.
    private func outline(_ items: [Bookmark], firstPage: Int, paperWidth: CGFloat) -> CFDictionary {
        var i = 0
        func children(of level: Int) -> [[String: Any]] {
            var nodes = [[String: Any]]()
            while i < items.count && items[i].section.level > level {
                let item = items[i]
                i += 1
                let rect = CGRect(x: 0, y: item.point.y - 1, width: paperWidth, height: 1)
                var node: [String: Any] = [
                    kCGPDFOutlineTitle as String: item.section.title,
                    kCGPDFOutlineDestination as String: item.page - firstPage + 1,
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

    @MainActor private func capture(_ band: Band, width: CGFloat, in view: WKWebView) async throws -> Data {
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
    @MainActor func compose(in view: WKWebView, settings: ReportSettings, bookmarks: [Bookmark],
                            range: Range<Int>? = nil, progress: (Int, Int) -> Void) async throws -> Data {
        let format = settings.format
        var paper = format.media
        var body = format.body
        let document = settings.info
        let selection = range ?? slices.indices
        guard !selection.isEmpty, selection.lowerBound >= 0, selection.upperBound <= slices.count,
              settings.valid else { throw CocoaError(.fileWriteUnknown) }
        let bytes = NSMutableData()
        var info = [kCGPDFContextCreator as String: "SunPig Markdown"]
        let title = document.title.isEmpty ? documentTitle ?? sections.first(where: { $0.level == 1 })?.title : document.title
        let author = document.author.isEmpty ? documentAuthor : document.author
        if let title, !title.isEmpty { info[kCGPDFContextTitle as String] = title }
        if let author, !author.isEmpty { info[kCGPDFContextAuthor as String] = author }
        guard width > 0, let sink = CGDataConsumer(data: bytes as CFMutableData),
              let context = CGContext(consumer: sink, mediaBox: &paper, info as CFDictionary) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let scale = body.width / width
        let sortedLinks = links.sorted { $0.y < $1.y }
        var destinations = [String: String]()
        let included = bookmarks.filter { selection.contains($0.page) }
        var pageTargets: [Int: [(String, CGPoint)]] = [:]
        // Generated headings can share a source line with the actual title.
        for (index, item) in included.enumerated() where !item.section.id.isEmpty {
            let key = "section-\(index)"
            destinations["#" + item.section.id] = key
            pageTargets[item.page, default: []].append((key, item.point))
        }
        var pageIndex = 0
        // Quartz destination keys are internal. Footnotes and authors' labels
        // may contain Unicode, punctuation, and two-way references.
        for (i, target) in (targets ?? []).sorted(by: { $0.y < $1.y }).enumerated() {
            let point = destination(at: target.y, in: format, page: &pageIndex, explicit: target.offset)
            guard selection.contains(pageIndex), !target.id.isEmpty, destinations["#" + target.id] == nil else { continue }
            let key = "anchor-\(i)"
            destinations["#" + target.id] = key
            pageTargets[pageIndex, default: []].append((key, point))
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
        let pageHeader = document.header.trimmingCharacters(in: .whitespacesAndNewlines)
        let font: CTFont
        if academic {
            let song = CTFontDescriptorCreateWithNameAndSize("STSongti-SC-Regular" as CFString, 10.5)
            let descriptor = CTFontDescriptorCreateWithAttributes([
                kCTFontNameAttribute as String: "TimesNewRomanPSMT",
                kCTFontCascadeListAttribute as String: [song],
            ] as CFDictionary)
            font = CTFontCreateWithFontDescriptor(descriptor, 10.5, nil)
        } else {
            font = CTFontCreateWithName("HelveticaNeue" as CFString, 9, nil)
        }
        let folio = academic ? CTFontCreateCopyWithAttributes(font, 11, nil, nil) : font
        var cachedHeader: (Band, Data)?
        func draw(_ text: String, x: CGFloat, baseline: CGFloat, width: CGFloat, align: Double = 0,
                  face: CTFont? = nil) {
            guard !text.isEmpty, width > 0 else { return }
            func line(_ value: String) -> CTLine {
                CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: [
                    NSAttributedString.Key(kCTFontAttributeName as String): face ?? font,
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

        func drawMargins(_ slice: Slice, index: Int) {
            if academic && slice.kind == .cover { return }
            let mm = ReportFormat.pointsPerMM
            if !academic {
                draw(document.header, x: body.minX, baseline: (paper.maxY + body.maxY) / 2 - 3, width: body.width)
            } else if !pageHeader.isEmpty {
                let rule = body.maxY + min(8 * mm, max(1, paper.maxY - body.maxY - 16))
                context.setFillColor(gray: 0, alpha: 1)
                context.fill(CGRect(x: body.minX, y: rule, width: body.width, height: 0.5))
                draw(pageHeader, x: body.minX, baseline: rule + 5, width: body.width, align: 0.5)
            }
            let number = format.number(at: index, count: slices.count, label: slice.label)
            let center = format.centeredNumber
            let reserve = number.isEmpty ? 0 : (center ? body.width / 2 + 24 : 56)
            let baseline = academic ? min(16 * mm, body.minY * 16 / 30, body.minY - 11)
                                    : min(9 * mm, max(4, body.minY / 2 - 1))
            draw(document.footer, x: body.minX, baseline: baseline, width: body.width - reserve)
            draw(number, x: body.minX, baseline: baseline, width: body.width, align: center ? 0.5 : 1, face: folio)
        }

        for index in selection {
            let slice = slices[index]
            var sheet = format
            if slice.limit != nil { sheet.landscape = true }
            paper = sheet.media
            body = sheet.body
            let captureWidth = body.width / scale
            let band = Band(top: slice.top, bottom: slice.bottom)
            let head = slice.header
            let height = band.height + (head?.reserved ?? 0)
            guard band.top >= 0, band.height > 0, height + (slice.footer ?? 0) + (slice.reserve ?? 0) <= ceil(body.height / scale) else {
                throw CocoaError(.fileWriteUnknown)
            }
            if let head, cachedHeader?.0 != head {
                cachedHeader = (head, try await capture(head, width: captureWidth, in: view))
            }
            let data = try await capture(band, width: captureWidth, in: view)
            var notes = [(Band,Data)]()
            for note in slice.notes ?? [] {
                notes.append((note,try await capture(note, width: captureWidth, in: view)))
            }
            try autoreleasepool {
                let box = Data(bytes: &paper, count: MemoryLayout<CGRect>.size)
                context.beginPDFPage([kCGPDFContextMediaBox as String:box] as CFDictionary)
                for (key, point) in pageTargets[index] ?? [] { context.addDestination(key as CFString, at: point) }
                var top = body.maxY
                if let head, let header = cachedHeader?.1 {
                    if let title = head.continuation {
                        draw(title, x: body.minX, baseline: top - 16 * scale, width: body.width, align: 0.5)
                        top -= 24 * scale
                    }
                    try paint(header, head, at: top)
                    top -= head.height * scale
                }
                try paint(data, band, at: top)
                if slice.footer != nil {
                    context.setFillColor(gray: 0.08, alpha: 1)
                    context.fill(CGRect(x: body.minX, y: body.maxY - height * scale,
                                        width: body.width, height: 0.8))
                    draw("续下页", x: body.minX, baseline: body.maxY - (height + 16) * scale,
                         width: body.width, align: 1)
                }
                if let reserve = slice.reserve {
                    var edge = body.minY + reserve * scale
                    let rule = CGRect(x:body.minX,y:edge-3,width:body.width*0.23,height:0.5)
                    for (note, bytes) in notes {
                        try paint(bytes,note,at:edge)
                        edge -= note.height * scale
                    }
                    context.setFillColor(gray: 0.25, alpha: 1)
                    context.fill(rule)
                }
                drawMargins(slice, index: index)
                context.endPDFPage()
            }
            progress(index - selection.lowerBound + 1, selection.count)
        }
        if !included.isEmpty {
            CGPDFContextSetOutline(context, outline(included, firstPage: selection.lowerBound, paperWidth: format.media.width))
        }
        context.closePDF()
        return bytes as Data
    }
}
