import Foundation

/// Preserve the original order of fields and the spelling of each number.
/// A dictionary decoder loses field order, and a Double can round a long ID
/// before the caller even knows whether it is a label or a measurement.
struct ChartJSON {
    private enum Value {
        case scalar(String?)
        case collection([String]?,[Value])

        func record() throws -> ChartSheet.Record {
            guard case let .collection(keys,items) = self else {
                throw LayoutFailure("请使用对象数组，或以表头开头的二维数组。")
            }
            var nested = [Int]()
            let values = items.enumerated().map { i,item -> String? in
                if case let .scalar(s) = item { return s }
                nested.append(i)
                return nil
            }
            return ChartSheet.Record(keys:keys,values:values,nested:nested)
        }
    }

    private let bytes:[UInt8]
    private var pos = 0
    private var count = 0
    private var error = LayoutFailure("JSON 格式有误。")
    private static let number = try! NSRegularExpression(pattern:#"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?\z"#)
    init(_ input:String) { bytes = Array(input.utf8) }
    private var next:UInt8? { pos < bytes.count ? bytes[pos] : nil }
    private mutating func consume(_ byte:UInt8) -> Bool {
        guard next == byte else { return false }
        pos += 1
        return true
    }
    private mutating func spaces() {
        while let c = next, c == 32 || c == 10 || c == 13 || c == 9 { pos += 1 }
    }
    private mutating func string() throws -> String {
        let start = pos
        guard consume(34) else { throw error }
        var escaped = false
        while let c = next, c >= 32 {
            pos += 1
            if c == 34 {
                if !escaped { return String(decoding:bytes[(start+1)..<(pos-1)],as:UTF8.self) }
                guard let s = try? JSONDecoder().decode(String.self,from:Data(bytes[start..<pos])) else { throw error }
                return s
            }
            if c == 92 {
                guard pos < bytes.count else { throw error }
                pos += 1
                escaped = true
            }
        }
        throw error
    }
    private mutating func value(_ depth:Int = 0) throws -> Value {
        count += 1
        guard depth <= 96, count <= 600000 else { throw LayoutFailure("JSON 嵌套过深或数据量过大，请先筛选。") }
        spaces()
        guard let c = next else { throw error }
        if c == 34 { return .scalar(try string()) }
        if c == 123 || c == 91 {
            pos += 1
            let object = c == 123, end:UInt8 = object ? 125 : 93
            var keys = [String](), seen = Set<String>(), items = [Value]()
            spaces()
            if !consume(end) {
                repeat {
                    if object {
                        spaces()
                        let key = try string()
                        guard seen.insert(key).inserted else { throw LayoutFailure("JSON 包含重复字段「\(key.prefix(48))」。") }
                        keys.append(key)
                        spaces()
                        guard consume(58) else { throw error }
                    }
                    items.append(try value(depth+1))
                    spaces()
                } while consume(44)
                guard consume(end) else { throw error }
            }
            return .collection(object ? keys : nil,items)
        }
        let start = pos
        while let byte = next, byte > 32 && byte != 44 && byte != 93 && byte != 125 { pos += 1 }
        let s = String(decoding:bytes[start..<pos],as:UTF8.self)
        if s == "null" { return .scalar(nil) }
        guard s == "true" || s == "false" ||
            Self.number.firstMatch(in:s,range:NSRange(location:0,length:s.utf16.count)) != nil else { throw error }
        return .scalar(s)
    }
    private mutating func root() throws -> Value {
        let result = try value()
        spaces()
        guard pos == bytes.count else { throw error }
        return result
    }
    static func rows(_ text:String, path:String?, lines:Bool) throws -> [ChartSheet.Record] {
        if lines {
            var rows = [ChartSheet.Record]()
            for (i,line) in text.split(separator:"\n",omittingEmptySubsequences:false).enumerated() where !line.allSatisfy(\.isWhitespace) {
                var parser = ChartJSON(String(line))
                parser.error = LayoutFailure("JSONL 第 \(i+1) 行格式有误。")
                rows.append(try parser.root().record())
                if rows.count > 50001 { throw LayoutFailure("数据超过 5 万行，请先筛选。") }
            }
            return rows
        }
        var parser = ChartJSON(text)
        var node = try parser.root()
        if let path {
            for key in path.components(separatedBy:".") {
                guard case let .collection(keys?,items) = node, let i = keys.firstIndex(of:key) else {
                    throw LayoutFailure("找不到数据路径「\(path)」。")
                }
                node = items[i]
            }
        }
        guard case let .collection(nil,items) = node else { throw LayoutFailure("需要非空的记录数组。嵌套 JSON 请用 path 指定数组。") }
        return try items.map { try $0.record() }
    }
}
