import Foundation

struct ChartInput:Encodable {
    let text:String
    let yaml:Bool
    init(_ raw:String) throws {
        guard raw.utf8.count <= 524288 else { throw LayoutFailure("内嵌数据超过 512 KiB，请改用 source 引用本地文件。") }
        text = raw.markdownLines
        yaml = text.hasPattern(#"^\s*(?:[a-zA-Z][a-zA-Z0-9_]*:\s|\{)"#)
    }
}

struct ChartSheet: Decodable {
    struct Record {
        let keys: [String]?
        let values: [String?]
        let nested: [Int]
    }
    struct Result: Encodable {
        var keys: [String]
        var rows: [[String?]]
        var absent = [[Int]]()
        var nested = [[Int]]()
        var invalid = Set<String>(), imprecise = Set<String>()
    }
    let text:String
    let source,path:String?
    let structured:Bool?
    private var format:String? {
        if let source { return (source as NSString).pathExtension.lowercased() }
        return structured == true ? "json" : nil
    }

    private static func check(_ count:Int, _ width:Int) throws {
        if count > 50000 || width > 256 || count * width > 250000 {
            throw LayoutFailure("数据超过 5 万行、256 列或 25 万个单元格，请先选取需要的列或分段绘制。")
        }
    }
    private func cell(_ s:String) -> String? { s.isEmpty ? nil : s }
    private func records(_ input:[Record]) throws -> Result {
        guard let first = input.first else { throw LayoutFailure("需要非空的记录数组。嵌套 JSON 请用 path 指定数组。") }
        let objects = first.keys != nil
        guard input.allSatisfy({ ($0.keys != nil) == objects }) else {
            throw LayoutFailure("请使用对象数组，或以表头开头的二维数组。")
        }
        var keys = [String](), indices = [String:Int]()
        if objects {
            for row in input {
                for key in row.keys ?? [] where indices[key] == nil {
                    indices[key] = keys.count
                    keys.append(key)
                    try Self.check(input.count,keys.count)
                }
            }
        } else {
            guard first.nested.isEmpty else { throw LayoutFailure("单元格只接受文本和数值，请用 path 指定记录数组。") }
            keys = first.values.map { $0 ?? "" }
        }
        try Self.check(input.count-(objects ? 0 : 1),keys.count)
        var result = Result(keys:keys,rows:[])
        for (i,record) in input.dropFirst(objects ? 0 : 1).enumerated() {
            if let names = record.keys {
                guard names.count == record.values.count else { throw PageSolver.Failure.invalid }
                var row = Array<String?>(repeating:nil,count:keys.count)
                var present = Array(repeating:false,count:keys.count)
                let nested = Set(record.nested)
                for (j,key) in names.enumerated() {
                    guard let k = indices[key] else { throw PageSolver.Failure.invalid }
                    row[k] = record.values[j].flatMap(cell)
                    present[k] = true
                    if nested.contains(j) { result.nested.append([i,k]) }
                }
                for k in keys.indices where !present[k] { result.absent.append([i,k]) }
                result.rows.append(row)
            } else {
                result.rows.append(record.values.map { $0.flatMap(cell) })
                for k in record.nested { result.nested.append([i,k]) }
            }
        }
        return result
    }

    private func delimited(_ text:String, _ delimiter:Unicode.Scalar) throws -> Result {
        var rows = [[String?]](), row = [String?](), field = ""
        var quoted = false, closed = false, escaped = false
        for ch in (text+"\n").unicodeScalars {
            if quoted {
                if ch == "\"" { quoted = false; closed = true; escaped = true }
                else { field.unicodeScalars.append(ch) }
            } else if escaped && ch == "\"" {
                quoted = true
                closed = false
                escaped = false
                field.append("\"")
            } else if ch == delimiter || ch == "\n" {
                if ch == "\n" && row.isEmpty && field.stripped.isEmpty && !closed { field = ""; continue }
                row.append(cell(closed ? field : field.stripped))
                try Self.check(rows.count,row.count)
                field = ""
                closed = false
                escaped = false
                if ch == "\n" { rows.append(row); row = [] }
            } else if closed && (ch == " " || ch == "\t") { escaped = false }
            else if ch == "\"" && field.isEmpty && !closed { quoted = true }
            else if closed || ch == "\"" { throw LayoutFailure("第 \(rows.count+1) 条记录的引号格式有误。") }
            else { field.unicodeScalars.append(ch) }
        }
        if quoted { throw LayoutFailure("最后一个引号没有闭合。") }
        return Result(keys:rows.first?.map { $0 ?? "" } ?? [],rows:Array(rows.dropFirst()))
    }

    private func parse(_ text:String) throws -> Result {
        if format == "csv" { return try delimited(text,",") }
        if format == "tsv" { return try delimited(text,"\t") }
        let lines = text.components(separatedBy:"\n")
        guard let first = lines.firstIndex(where:{ !$0.allSatisfy({ $0 == " " }) }),
              let last = lines.lastIndex(where:{ !$0.allSatisfy({ $0 == " " }) }) else {
            throw LayoutFailure("请提供表头和至少一行数据。")
        }
        if last > first, lines[first+1].contains("|"),
           lines[first+1].hasPattern(#"^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$"#) {
            let keys = MarkdownGrid.cells(lines[first])
            guard MarkdownGrid.cells(lines[first+1]).count == keys.count else {
                throw LayoutFailure("表头与 Markdown 对齐行的列数不同。")
            }
            try Self.check(last-first-1,keys.count)
            return Result(keys:keys,rows:lines[first...last].dropFirst(2).map { MarkdownGrid.cells($0).map(cell) })
        }
        return try delimited(text,lines[first].contains("\t") ? "\t" : ",")
    }

    func sheet() throws -> Result {
        let input = text.markdownLines
        let kind = format
        var result:Result
        if kind == "json" || kind == "jsonl" || kind == nil && input.drop(while:\.isWhitespace).first == "[" {
            result = try records(ChartJSON.rows(input,path:path,lines:kind == "jsonl"))
        } else if kind == nil || kind == "csv" || kind == "tsv" {
            result = try parse(input)
        } else { throw LayoutFailure("支持 CSV、TSV、JSON 和 JSONL 文件。") }
        guard !result.rows.isEmpty else { throw LayoutFailure("请在表头下至少提供一行数据。") }
        result.keys = result.keys.map(\.stripped)
        let keys = result.keys
        guard !keys.isEmpty, !keys.contains(""), Set(keys).count == keys.count else { throw LayoutFailure("列名需要非空且各不相同。") }
        try Self.check(result.rows.count,keys.count)
        if let i = result.rows.firstIndex(where:{ $0.count != keys.count }) {
            throw LayoutFailure("第 \(i+1) 行数据有 \(result.rows[i].count) 列，表头有 \(keys.count) 列。")
        }
        // Retain identifiers exactly. Numeric diagnostics are reported only
        // when the user binds a cell to a measured quantity.
        for row in result.rows {
            for case let value? in row where value != "N/A" {
                switch ChartNumber.issue(value) {
                case "precision": result.imprecise.insert(value)
                case "finite":
                    // Non-numeric strings already produce NaN in the plotting API.
                    // Only flag invalid tokens that it may silently coerce to a number.
                    let raw = value.stripped
                    if raw.isEmpty || raw.first == "0" || raw.first == "." || raw.first == "+" || raw.first == "-" || raw.first?.isNumber == true {
                        result.invalid.insert(value)
                    }
                default: break
                }
            }
        }
        return result
    }
}
