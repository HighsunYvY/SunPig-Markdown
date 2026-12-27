import Foundation

extension String {
    var markdownLines:String {
        let input = hasPrefix("\u{FEFF}") ? String(dropFirst()) : self
        return input.utf8.contains(13) ? input.replacingOccurrences(of:"\r\n",with:"\n").replacingOccurrences(of:"\r",with:"\n") : input
    }
    var stripped: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    func hasPattern(_ pattern: String) -> Bool { range(of: pattern, options: .regularExpression) != nil }
    func replacingPattern(_ pattern: String, _ replacement: String = "") -> String {
        replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
    }
    func captures(_ regex: NSRegularExpression) -> [String]? {
        let source = self as NSString
        guard let m = regex.firstMatch(in: self, range: NSRange(location: 0, length: source.length)) else { return nil }
        return (0..<m.numberOfRanges).map {
            let r = m.range(at: $0)
            return r.location == NSNotFound ? "" : source.substring(with: r)
        }
    }
}

struct WordCounts: Encodable {
    var han = 0, words = 0, characters = 0
    private static let hanCharacters = try! NSRegularExpression(pattern: #"\p{script=Han}+"#)
    private static let letters = CharacterSet.letters.union(.decimalDigits)
    init(_ text: String) {
        var active = false, joined = false
        let length = text.utf16.count
        // Match runs once, including ideographs outside the BMP.
        var runs = Self.hanCharacters.matches(in:text,range:NSRange(location:0,length:length)).makeIterator()
        var han = runs.next()?.range
        var offset = 0
        for ch in text.unicodeScalars {
            defer { offset += ch.utf16.count }
            if ch.properties.isWhitespace || ch.value == 0xfeff { active = false; continue }
            characters += 1
            if let range = han, offset >= range.location {
                self.han += 1
                if offset+ch.utf16.count >= range.upperBound { han = runs.next()?.range }
                active = false
            } else if CharacterSet.nonBaseCharacters.contains(ch) {
                continue
            } else if Self.letters.contains(ch) || ch.properties.numericType != nil {
                if !active { words += 1 }
                active = true
                joined = false
            } else if active && !joined && "'’.-".unicodeScalars.contains(ch) {
                joined = true
            } else { active = false }
        }
    }
}

// The tokenizer owns Markdown nesting, escapes and plugin syntax. Send only
// its semantic events, never raw HTML, to the native document planner.
struct MarkdownPlan: Decodable {
    struct Run: Decodable {
        let type: String
        let text: String?
        let auto, nesting: Bool?
    }
    struct Token: Decodable {
        let index, first, last: Int
        let kind: String
        let level: Int?
        let top, item, closed: Bool?
        let content, info: String?
        let runs: [Run]?
    }
    struct Heading: Encodable {
        let id, title: String
        let line, level: Int
        var excerpt = ""
        var end: Int
    }
    struct Range: Codable { let first, last: Int }
    struct Block: Codable {
        let first: Int
        var last: Int
        let figure, unfinished: Bool
        let marker: Int?
    }
    struct Annotation: Encodable {
        let index: Int
        var id, duplicate, placement, task: String?
        var trimEnd, trimStart, group: Int?
    }
    struct Output: Encodable {
        var headings = [Heading](), blocks = [Block](), groups = [Range](), annotations = [Annotation]()
        var stats = WordCounts("")
    }
    let tokens: [Token]
    let lines: Int
    private static let section = try! NSRegularExpression(pattern: #"\s+\{#(sec:[\p{L}\p{N}_.-]{1,112})\}\s*$"#)
    private static let task = try! NSRegularExpression(pattern: #"^\[([ xX])\](?:\s+|$)"#)
    static let figure = try! NSRegularExpression(pattern: #"(?i)^(?:图|fig(?:ure)?\.?)\s*(?:\d+(?:[.-]\d+)*(?:[\s:：.、]|$)|[:：])"#)
    static func caption(_ value: String) -> Bool { value.captures(figure) != nil }

    func plan() -> Output {
        var out = Output(), seen = [String:Int](), stack = [Int](), starts = [Int]()
        var placement: (String,Int)?, caption = false, counted = "", waiting = [Int]()
        for token in tokens {
            let first = token.first, last = token.last
            if token.kind == "page_control" {
                let command = token.content ?? ""
                if command == "pagebreak" { caption = false }
                if command == "sunpig:keep" { starts.append(first) }
                if command == "sunpig:endkeep", let start = starts.popLast() {
                    out.groups.append(Range(first: start, last: first))
                    if starts.isEmpty {
                        for index in waiting { out.annotations.append(Annotation(index: index, group: start)) }
                        waiting.removeAll(keepingCapacity: true)
                    }
                }
                if command.hasPrefix("sunpig:figure ") { placement = (String(command.dropFirst(14)), first) }
                continue
            }
            let runs = token.runs ?? []
            var attrs = Annotation(index: token.index)
            var plain = "", address = false, image: String?, picture = true
            for (i, run) in runs.enumerated() {
                var text = run.text ?? ""
                if i == 0, token.item == true, run.type == "text",
                   let m = text.captures(Self.task), token.content?.captures(Self.task) != nil {
                    attrs.task = m[1]
                    attrs.trimStart = m[0].utf16.count
                    text = (text as NSString).substring(from: m[0].utf16.count)
                    counted += " "
                }
                if token.kind == "heading_open", i == runs.count - 1, run.type == "text",
                   let m = text.captures(Self.section) {
                    attrs.id = m[1]
                    attrs.trimEnd = m[0].utf16.count
                    text = (text as NSString).substring(to: text.utf16.count - m[0].utf16.count)
                }
                switch run.type {
                case "image": if image == nil { image = text }
                case "softbreak", "hardbreak": text = " "
                case "link_open": address = run.auto == true
                case "link_close": address = false
                default: if run.type != "text" || !text.stripped.isEmpty { picture = false }
                }
                if !address && (run.type == "text" || run.type == "code_inline") { counted += text }
                else if run.nesting != true { counted += " " }
                plain += text
            }
            if !runs.isEmpty { counted += " " }
            if token.kind == "heading_open", let level = token.level {
                let title = plain.replacingPattern(#"\s+"#, " ").stripped
                let generated = title.lowercased().replacingPattern(#"[^\p{L}\p{M}\p{N}\s_-]"#).replacingPattern(#"\s+"#, "-")
                let base = attrs.id ?? (generated.isEmpty ? "section" : generated)
                var suffix = seen[base] ?? 0, id = base
                while seen[id] != nil { suffix += 1; id = base + "-" + String(suffix) }
                seen[base] = suffix
                if id != base { seen[id] = 0; attrs.duplicate = attrs.id }
                attrs.id = id
                while let i = stack.last, out.headings[i].level >= level {
                    out.headings[i].end = first - 1
                    stack.removeLast()
                }
                stack.append(out.headings.count)
                out.headings.append(Heading(id:id, title:title, line:first, level:level, end:lines))
            } else if token.kind == "paragraph_open", out.headings.last?.excerpt.isEmpty == true {
                let text = plain.replacingPattern(#"\s+"#, " ").stripped
                if !text.isEmpty {
                    out.headings[out.headings.count - 1].excerpt = text.utf16.count > 120 ?
                        String(text.unicodeScalars.prefix(119)) + "…" : text
                }
            }
            if token.top == true {
                if !starts.isEmpty { waiting.append(token.index) }
                let fence = token.kind == "fence", unfinished = fence && token.closed != true
                let graphic = fence && !unfinished && (token.info ?? "").stripped.hasPattern(#"(?i)^(mermaid|chart(?:\s+(?!table$)[a-z]+)?)$"#)
                let photo = token.kind == "paragraph_open" && image != nil && picture
                let figure = photo || graphic
                if figure { attrs.placement = placement?.0 }
                if caption && token.kind == "paragraph_open" && image == nil && Self.caption(plain.stripped) && !out.blocks.isEmpty {
                    out.blocks[out.blocks.count-1].last = last
                } else {
                    out.blocks.append(Block(first:first, last:last, figure:figure, unfinished:unfinished,
                                            marker:figure ? placement?.1 : nil))
                }
                caption = photo && !Self.caption(image ?? "")
                placement = nil
            }
            if attrs.id != nil || attrs.task != nil || attrs.placement != nil { out.annotations.append(attrs) }
        }
        out.stats = WordCounts(counted)
        return out
    }
}

struct CompletionRequest: Decodable {
    struct Result: Encodable {
        let kind: String
        let count: Int
        var folder: String?
    }
    let before: String
    let explicit: Bool
    func plan() -> Result? {
        for (kind, expression) in [
            ("code", #"^\s*(?:\x60{3,}|~{3,})\s*([\w -]*)$"#),
            ("image", #"!\[[^\]]*\]\(([^()\n]*)$"#),
            ("reference", #"\]\(#([^)\s]*)$"#)
        ] {
            guard let regex = try? NSRegularExpression(pattern: expression), let m = before.captures(regex) else { continue }
            if kind == "image" {
                if m[1].isEmpty && !explicit { return nil }
                let folder = m[1].lastIndex(of: "/").map { String(m[1][...$0]) } ?? ""
                guard let decoded = folder.removingPercentEncoding else { return nil }
                return Result(kind:kind, count:m[1].utf16.count - folder.utf16.count, folder:decoded)
            }
            return Result(kind:kind, count:m[1].utf16.count)
        }
        return explicit ? Result(kind:"insert", count:0) : nil
    }
}

struct CompletionItems:Decodable {
    struct Heading:Decodable { let id,title:String }
    struct Item:Encodable {
        let label,type:String
        var detail,apply:String?
    }
    let kind:String
    let labels:[String]?
    let headings:[Heading]?
    func items() -> [Item] {
        switch kind {
        case "code":
            let blocks = ["mermaid"] + ChartOptions.types.split(separator:" ").map { "chart "+$0 }
            return ((labels ?? [])+blocks).map { Item(label:$0,type:"type") }
        case "image":
            let allowed = CharacterSet(charactersIn:"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'/;,:@&=+$")
            return (labels ?? []).map { Item(label:$0,type:$0.hasSuffix("/") ? "namespace" : "text",
                                             apply:$0.addingPercentEncoding(withAllowedCharacters:allowed)) }
        default:
            return (headings ?? []).map { h in
                var title = ""
                for c in h.title.unicodeScalars {
                    if c == "\\" || c == "[" || c == "]" { title.append("\\") }
                    title.unicodeScalars.append(c)
                }
                return Item(label:h.id,type:"reference",detail:h.title,apply:kind == "reference" ? h.id : "["+title+"](#"+h.id+")")
            }
        }
    }
}

struct FrontMatter: Decodable {
    struct Span:Encodable { let start,end,after,lines:Int }
    static func candidate(_ text:String) -> Span? {
        guard let start = text.range(of:#"^---[ \t]*\n"#,options:.regularExpression)?.upperBound,
              let end = text.range(of:#"(?m)^(?:---|\.\.\.)[ \t]*$"#,options:.regularExpression,range:start..<text.endIndex) else { return nil }
        let lines = text[start..<end.lowerBound].utf8.reduce(1) { $0 + ($1 == 10 ? 1 : 0) }
        return Span(start:start.utf16Offset(in:text),end:end.lowerBound.utf16Offset(in:text),
                    after:end.upperBound.utf16Offset(in:text),lines:lines)
    }
    let valid: Bool
    let keys: [String?]
    let lines: Int
    func hiddenLines() -> Int {
        valid && !keys.isEmpty && keys.allSatisfy { $0?.stripped.isEmpty == false } ? lines : 0
    }
}
