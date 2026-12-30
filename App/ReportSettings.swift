import Foundation

enum PaperSize: String, Codable, CaseIterable {
    case a4 = "A4"
    case a3 = "A3"
    case letter = "Letter"
    var millimeters: CGSize {
        switch self {
        case .a4: CGSize(width: 210, height: 297)
        case .a3: CGSize(width: 297, height: 420)
        case .letter: CGSize(width: 215.9, height: 279.4)
        }
    }
}

enum PageNumber: String, Codable, CaseIterable {
    case automatic, right, center, hidden
    var title: String {
        switch self {
        case .automatic: "跟随样式"
        case .center: "居中"
        case .right: "靠右"
        case .hidden: "隐藏"
        }
    }
}

struct Margins: Codable, Equatable {
    var top, bottom, left, right: Double
    init(_ style: PDFStyle) {
        let margin = style == .academic ? 30.0 : 18.0
        (top, bottom, left, right) = (margin, margin, margin, margin)
    }
    var values: [Double] { [top, bottom, left, right] }
}

// Physical dimensions are always millimetres. Keep the PDF geometry, writing
// column, chart sizing, page guides and WebKit measuring pass on one contract.
struct ReportFormat: Codable, Equatable {
    var style: PDFStyle
    var paper = PaperSize.a4
    var landscape = false
    var margins: Margins
    var pageNumber = PageNumber.automatic
    var hideFirst = false
    var chapterLevel = 0
    var contentsLevel: Int
    var cover: Bool
    var english = "", chinese = ""
    var points: Double
    var leading = 0.0  // 0 preserves the built-in line height
    var headingScale = 1.0
    var paragraphBefore = 0.0
    var paragraphAfter: Double
    var indent: Bool
    var justify: Bool
    var compactTable = false
    // The legacy boolean remains readable by earlier presets.
    var compress = false
    var imagePPI: Int?
    var strategy: LayoutStrategy?
    var minimumLines: Int?
    var paragraphLines: Int {
        get { minimumLines ?? 0 }
        set { minimumLines = newValue == 0 ? nil : newValue }
    }
    var autoLandscape, pageNotes, floatFigures, balancePages: Bool?
    var pagination: LayoutStrategy {
        get { strategy ?? .balanced }
        set { strategy = newValue }
    }
    var horizontalPages: Bool {
        get { autoLandscape ?? true }
        set { autoLandscape = newValue }
    }
    var bottomNotes: Bool {
        get { pageNotes ?? (style == .academic) }
        set { pageNotes = newValue }
    }
    var floating: Bool {
        get { floatFigures ?? true }
        set { floatFigures = newValue }
    }
    var balancing: Bool {
        get { balancePages ?? true }
        set { balancePages = newValue }
    }
    var quality: Int {
        get { compress ? (imagePPI ?? 192) : 0 }
        set {
            compress = newValue > 0
            imagePPI = newValue == 0 || newValue == 192 ? nil : newValue
        }
    }

    init(_ style: PDFStyle) {
        self.style = style
        let academic = style == .academic
        margins = Margins(style)
        points = academic ? 12 : 10.5
        cover = academic
        contentsLevel = academic ? 3 : 0
        paragraphAfter = academic ? 0 : 10.5
        indent = academic
        justify = academic
    }

    var sheet: CGSize {
        let s = paper.millimeters
        return landscape ? CGSize(width: s.height, height: s.width) : s
    }
    var widthMM: CGFloat { sheet.width - margins.left - margins.right }
    var heightMM: CGFloat { sheet.height - margins.top - margins.bottom }
    static let pointsPerMM: CGFloat = 72 / 25.4
    private static let toPoints = CGAffineTransform(scaleX: pointsPerMM, y: pointsPerMM)
    var media: CGRect { CGRect(origin: .zero, size: sheet).applying(Self.toPoints) }
    var body: CGRect {
        CGRect(x: margins.left, y: margins.bottom, width: widthMM, height: heightMM)
            .applying(Self.toPoints)
    }

    var valid: Bool {
        [0, 2, 3].contains(paragraphLines) && [0, 150, 192, 300].contains(quality)
            && margins.values.allSatisfy { (6...60).contains($0) } && widthMM >= 90 && heightMM >= 90
            && (0...2).contains(chapterLevel) && (0...4).contains(contentsLevel) && (8...18).contains(points)
            && (leading == 0 || (1.2...2.5).contains(leading)) && (0.8...1.5).contains(headingScale)
            && (0...32).contains(paragraphBefore) && (0...32).contains(paragraphAfter) && Self.validFont(english)
            && Self.validFont(chinese)
    }

    static func validFont(_ name: String) -> Bool {
        name.utf8.count <= 240 && !name.contains(where: { $0.isNewline })
            && name.rangeOfCharacter(from: .controlCharacters.union(CharacterSet(charactersIn: "\"\\{};<>")))
                == nil
    }

    func number(at index: Int, count: Int, label: String?) -> String {
        if pageNumber == .hidden || (hideFirst && index == 0)
            || (pageNumber == .automatic && style == .original && count == 1)
        {
            return ""
        }
        return label ?? String(index + 1)
    }
    var centeredNumber: Bool { pageNumber == .center || (pageNumber == .automatic && style == .academic) }
}

struct ReportInfo: Codable, Equatable {
    var title = "", author = "", date = "", header = "", footer = ""
    static func clean(_ value: String, max: Int = 120) -> String {
        String(value.filter { !$0.isNewline && $0 != "\0" }.prefix(max))
    }
    mutating func normalize() {
        title = Self.clean(title, max: 240)
        author = Self.clean(author)
        date = Self.clean(date, max: 48)
        header = Self.clean(header)
        footer = Self.clean(footer)
    }
}

struct ReportSettings: Codable, Equatable {
    var style = PDFStyle.preferred
    var original = ReportFormat(.original)
    var academic = ReportFormat(.academic)
    var info = ReportInfo()
    var zoom = 1.0
    var sourceFont = ""
    var hints = false
    var facing = false
    var format: ReportFormat {
        get { style == .academic ? academic : original }
        set {
            style = newValue.style
            if style == .academic { academic = newValue } else { original = newValue }
        }
    }

    var valid: Bool {
        original.style == .original && academic.style == .academic && original.valid && academic.valid
            && (0.75...1.8).contains(zoom) && ReportFormat.validFont(sourceFont)
    }

    func layout(request: Int, compact: Bool) -> [String: Any] {
        let f = format
        var result: [String: Any] = [
            "request": request, "style": style.rawValue, "widthMM": f.widthMM,
            "heightMM": f.heightMM, "compact": compact, "sheetWidth": f.sheet.width, "sheetHeight": f.sheet.height,
            "sourceFont": sourceFont, "zoom": zoom, "hints": hints, "facing": facing,
        ]
        if let bytes = try? JSONEncoder().encode(f) {
            result["format"] = try? JSONSerialization.jsonObject(with: bytes)
        }
        if let bytes = try? JSONEncoder().encode(info) {
            result["info"] = try? JSONSerialization.jsonObject(with: bytes)
        }
        return result
    }

    // A Save As copies preferences to the new file. Only the layout can be
    // shared as a preset. Names, paths, headings and authors stay private.
    private struct Entry: Codable {
        let file: String
        let settings: ReportSettings
        var academicRevision: Int? = 2
    }
    private static let key = "reports.v1"
    private static func history() -> [Entry] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }
    static func forDocument(_ url: URL?) -> Self {
        guard let url, let item = history().first(where: { $0.file == url.standardizedFileURL.path }),
            item.settings.valid
        else { return Self() }
        var settings = item.settings
        // Only upgrade an untouched built-in format. Presets and documents
        // with explicit layout choices keep their saved dimensions and switches.
        if item.academicRevision == nil {
            var previous = ReportFormat(.academic)
            previous.margins.top = 23
            previous.margins.bottom = 22
            previous.points = 11
            previous.cover = false
            previous.contentsLevel = 0
            if settings.academic == previous { settings.academic = ReportFormat(.academic) }
        }
        return settings
    }
    func store(for url: URL?) {
        guard let url, valid else { return }
        let path = url.standardizedFileURL.path
        var history = Self.history()
        if let item = history.first(where: { $0.file == path }),
           item.academicRevision != nil, item.settings == self { return }
        history.removeAll { $0.file == path }
        history.insert(Entry(file: path, settings: self), at: 0)
        if let data = try? JSONEncoder().encode(Array(history.prefix(256))) {
            UserDefaults.standard.set(data, forKey: Self.key)
        }
    }
}

struct LayoutPreset: Codable, Identifiable {
    var id = UUID()
    var name: String
    var format: ReportFormat
    private struct Exchange: Codable {
        let version: Int, name: String, format: ReportFormat
    }
    private static let key = "personalLayouts.v1"
    static func list() -> [LayoutPreset] {
        guard let data = UserDefaults.standard.data(forKey: key),
            let all = try? JSONDecoder().decode([LayoutPreset].self, from: data)
        else { return [] }
        return all.filter { $0.format.valid }
    }
    static func store(_ list: [LayoutPreset]) {
        if let data = try? JSONEncoder().encode(list) { UserDefaults.standard.set(data, forKey: key) }
    }
    func export(to url: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(Exchange(version: 1, name: name, format: format)).write(to: url, options: .atomic)
    }
    static func load(_ url: URL) throws -> LayoutPreset {
        let attributes = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard attributes.isRegularFile == true, let size = attributes.fileSize, size <= 32_768 else {
            throw CocoaError(.fileReadTooLarge)
        }
        let bytes = try Data(contentsOf: url)
        guard let record = try? JSONDecoder().decode(Exchange.self, from: bytes),
            record.version == 1, record.format.valid
        else { throw CocoaError(.fileReadCorruptFile) }
        let name = ReportInfo.clean(record.name, max: 48).trimmingCharacters(in: .whitespaces)
        return LayoutPreset(name: name.isEmpty ? "导入的预设" : name, format: record.format)
    }
}
