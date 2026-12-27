import Foundation

struct BlockText: Decodable {
    let source,prefix:String
    var text:String { prefix.isEmpty ? source : source.replacingOccurrences(of:"\n"+prefix,with:"\n") }
}

struct BlockTransform: Decodable {
    let source, kind, prefix: String
    let body, language: String?
    let adjacent, midLine: Bool?
    struct Code: Encodable { let info: String; let backticks: Bool }
    struct Parts: Encodable { let body: String; var code: Code?; var insert: String? }
    private static let opening = try! NSRegularExpression(pattern:#"^( {0,3})(\x60{3,}|~{3,})([ \t]*)(.*)$"#)
    private static let closing = try! NSRegularExpression(pattern:#"^( {0,3})(\x60{3,}|~{3,})([ \t]*)$"#)
    private static let indent = try! NSRegularExpression(pattern:#"^(?: {4}| {0,3}\t)"#)

    func transform() throws -> Parts {
        let text = BlockText(source:source,prefix:prefix).text
        let isCode = kind == "FencedCode" || kind == "CodeBlock"
        let display = kind == "DisplayMath"
        var result: Parts
        if isCode { result = try code(text,indented:kind == "CodeBlock") }
        else if display || kind == "InlineMath" {
            let slash = text.hasPrefix("\\")
            let n = display || slash ? 2 : 1
            let raw = String(text.dropFirst(n).dropLast(n))
            result = Parts(body:raw.replacingPattern(#"^[ \t]*\n|\n[ \t]*$"#))
            if let body {
                if display {
                    let line = text.isEmpty || text.contains("\n") || body.contains("\n") ? "\n" : ""
                    let before = raw.range(of:#"^[ \t]*\n"#,options:.regularExpression).map { String(raw[$0]) } ?? line
                    let after = raw.range(of:#"\n[ \t]*$"#,options:.regularExpression).map { String(raw[$0]) } ?? line
                    result.insert = (slash ? "\\[" : "$$") + before + body + after + (slash ? "\\]" : "$$")
                } else {
                    let escape = slash || adjacent == true || body.hasPattern(#"^\s|\s$|(?<!\\)\$"#)
                    result.insert = escape ? "\\(" + body + "\\)" : "$" + body + "$"
                }
            }
        } else { result = Parts(body:text) }
        if var insert = result.insert {
            if !prefix.isEmpty { insert = insert.replacingOccurrences(of:"\n",with:"\n"+prefix) }
            if source.isEmpty && (isCode || display) { insert = (midLine == true ? "\n" : "") + insert + "\n" }
            result.insert = insert
        }
        return result
    }

    private func code(_ text:String, indented:Bool) throws -> Parts {
        var lines = text.components(separatedBy:"\n")
        let start = indented ? nil : lines[0].captures(Self.opening)
        let indent = start?[1] ?? "", marker = start?[2] ?? "\u{60}\u{60}\u{60}", info = start?[4] ?? ""
        if start != nil { lines.removeFirst() }
        var end = start == nil ? nil : lines.last?.captures(Self.closing)
        if end?[2].hasPrefix(marker) == true { lines.removeLast() } else { end = nil }
        let prefixes = lines.map { line -> String in
            if indented { return line.captures(Self.indent)?[0] ?? "" }
            return String(line.prefix(indent.count).prefix(while: { $0 == " " }))
        }
        let original = lines.indices.map { String(lines[$0].dropFirst(prefixes[$0].count)) }.joined(separator:"\n")
        let symbol = String(marker.prefix(1))
        var result = Parts(body:original,code:Code(info:info,backticks:symbol == "\u{60}"))
        guard let body else { return result }
        let entries = body.components(separatedBy:"\n"), lang = language ?? info
        if indented && lang.isEmpty {
            result.insert = entries.enumerated().map { i,line in
                let base = i < prefixes.count ? prefixes[i] : ""
                return (base.isEmpty && !line.isEmpty ? "    " : base) + line
            }.joined(separator:"\n")
            return result
        }
        if symbol == "\u{60}" && lang.contains(symbol) { throw LayoutFailure("代码语言中不能包含反引号。") }
        var size = marker.count
        for line in entries {
            if let match = line.captures(Self.closing), match[2].hasPrefix(symbol) { size = max(size,match[2].count+1) }
        }
        let fence = String(repeating:symbol,count:size)
        var gap = start?[3] ?? ""
        if gap.isEmpty && lang.hasPrefix(symbol) { gap = " " }
        let opening = indent + fence + gap + lang
        var closed = indent + fence
        if let end { closed = end[1] + String(repeating:symbol,count:max(size,end[2].count)) + end[3] }
        let listing = indent.isEmpty ? body : entries.enumerated().map { i,line in
            let raw = (i < prefixes.count ? prefixes[i] : indent) + line
            if (i >= lines.count || lines[i] != raw) && line.hasPattern(#"^[ \t]"#) { return indent+line }
            return raw
        }.joined(separator:"\n")
        result.insert = opening + "\n" + listing + "\n" + closed
        return result
    }
}

struct MarkdownGrid: Codable {
    var rows: [[String]]
    let rules: [String]
    static func cells(_ line:String) -> [String] {
        var cells = [String](), field = "", escaped = false
        for ch in line.stripped.unicodeScalars {
            if ch == "|" && !escaped {
                cells.append(field)
                field = ""
            } else { field.unicodeScalars.append(ch) }
            escaped = ch == "\\"
        }
        cells.append(field)
        if cells.first == "" { cells.removeFirst() }
        if cells.last == "" { cells.removeLast() }
        return cells.map { $0.stripped.replacingOccurrences(of:"\\|",with:"|") }
    }
    static func parse(_ source:String) -> MarkdownGrid? {
        let lines = source.components(separatedBy:"\n")
        guard lines.count >= 2, lines.count <= 251, source.utf16.count <= 65536,
              lines.allSatisfy({ $0.hasPattern(#"(?<!\\)\|"#) && !$0.contains("\\\\|") }) else { return nil }
        var rows = lines.map(cells)
        let rules = rows.remove(at:1)
        guard !rules.isEmpty, rules.count == rows[0].count, rows.count * rules.count <= 4096,
              rules.allSatisfy({ $0.hasPattern(#"^:?-+:?$"#) }) else { return nil }
        for i in rows.indices {
            guard rows[i].count <= rules.count else { return nil }
            rows[i] += Array(repeating:"", count:rules.count-rows[i].count)
        }
        return MarkdownGrid(rows:rows,rules:rules)
    }
    func markdown() throws -> String {
        guard !rows.isEmpty, !rules.isEmpty, rows.allSatisfy({ $0.count == rules.count }) else {
            throw LayoutFailure("表格列数不一致，请检查后再保存。")
        }
        var lines = rows
        lines.insert(rules,at:1)
        return lines.map { row in
            let fields = row.map { $0.stripped.replacingOccurrences(of:"|",with:"\\|") }
            return "| " + fields.joined(separator:" | ") + " |"
        }.joined(separator:"\n")
    }
}
