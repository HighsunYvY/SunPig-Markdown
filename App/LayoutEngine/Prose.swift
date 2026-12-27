import Foundation

struct Prose: Decodable {
    struct Photo: Decodable { let alt, after: String }
    struct Table: Decodable {
        let rows: [[String]]
        let header: Int
        let title: String?
        let data: Bool

        struct Format: Encodable {
            var compact = false
            var caption: Bool
            var widths: [Double]?
        }
        private static let number = try! NSRegularExpression(pattern: #"(?i)^(?:[a-z0-9_.-]{0,5}[0-9]|[−+<>≈~±]?\s*[0-9]|—|N/A)"#)
        func format() -> Format {
            var result = Format(caption:(title ?? "").stripped.hasPattern(#"(?i)^(?:表|table)\s*(?:\d+(?:[.-]\d+)*(?:[\s:：.、]|$)|[:：])"#))
            guard let n = rows.first?.count, (1...14).contains(n) else { return result }
            var widths = Array(repeating:1.0,count:n), numeric = Array(repeating:true,count:n)
            for (i,row) in rows.enumerated() {
                guard row.count == n else { return result }
                for (j,cell) in row.enumerated() {
                    let text = cell.stripped
                    let units = text.unicodeScalars.prefix(100).reduce(0.0) { $0 + ($1.value > 255 ? 1 : 0.58) }
                    widths[j] = max(widths[j],units)
                    if i >= header && !text.isEmpty && text.captures(Self.number) == nil { numeric[j] = false }
                }
            }
            if n <= 6 && widths.reduce(0,+) <= 38 { result.compact = true }
            else if !data {
                let weights = widths.enumerated().map { i,w in min(23,max(3,w * (numeric[i] ? 1.05 : 0.9))) + 1.45 }
                let total = weights.reduce(0,+)
                result.widths = weights.map { 100 * $0 / total }
            }
            return result
        }
    }
    let photos: [Photo]
    let tables: [Table]
    let titles, marks: [String]
    struct Output: Encodable {
        let captions: [String]
        let tables: [Table.Format]
        let bibliography, marks: [Int]
    }
    func plan() -> Output {
        Output(captions:photos.map {
            MarkdownPlan.caption($0.alt) ? "alt" : MarkdownPlan.caption($0.after.stripped) ? "after" : ""
        }, tables:tables.map { $0.format() }, bibliography:titles.indices.filter {
            ["参考文献","参考资料","references","bibliography"].contains(titles[$0].stripped.lowercased())
        },marks:marks.indices.filter { !marks[$0].isEmpty && "。，、；：？！）】》”’".contains(marks[$0]) })
    }
}

struct CaptionScan: Decodable {
    struct Item: Decodable {
        let kind, text, id: String
        let number, prefix: String?
    }
    struct Entry: Encodable {
        let index: Int
        let kind, manual: String
        var tag: String
        var id, error, prefix: String?
        var trim: Int?
    }
    struct Output: Encodable { let entries: [Entry]; let links: [String?] }
    let items: [Item]
    let links: [String]
    let pdf: Bool
    private static let caption = try! NSRegularExpression(pattern: #"(?i)^(图|表|figure|fig\.?|table)\s*(?:([0-9]+(?:[.-][0-9]+)*)(?![a-z0-9_])|[:：]\s*)"#)
    private static let label = try! NSRegularExpression(pattern: #"\s*\{#((?:fig|tbl):[\p{L}\p{N}_.-]{1,112})\}\s*$"#)
    func plan() -> Output {
        var headings = [String:String](), equations = [String](), labels = [References.Label]()
        var entries = [Entry]()
        for (i,item) in items.enumerated() {
            var id = item.id, kind = item.kind, manual = "", name = "式", prefix: String?, trim: Int?
            if kind == "heading" {
                let title = item.text.isEmpty ? id : item.text
                headings[id] = item.number.flatMap { $0.isEmpty ? nil : "第 " + $0 + " 节" } ?? title
                continue
            }
            if kind == "eq" {
                manual = item.text.stripped.replacingPattern(#"^\((.+)\)$"#,"$1")
                if !manual.isEmpty { equations.append(manual) }
                if id.isEmpty { continue }
            } else {
                guard let m = (item.prefix ?? item.text).captures(Self.caption) else { continue }
                name = m[1]
                kind = ["表","table"].contains(name.lowercased()) ? "tbl" : "fig"
                manual = m[2]
                if item.prefix == nil {
                    prefix = m[0]
                    if let key = item.text.captures(Self.label), key[1].hasPrefix(kind + ":") {
                        id = key[1]
                        trim = key[0].utf16.count
                    }
                }
            }
            labels.append(.init(kind:kind,manual:manual,name:name,id:id))
            entries.append(.init(index:i,kind:kind,manual:manual,tag:"",id:id,error:nil,prefix:prefix,trim:trim))
        }
        let output = References(labels:labels, headings:headings, equations:equations, links:links, pdf:pdf).plan()
        for (i,result) in output.labels.enumerated() {
            entries[i].tag = result.tag
            entries[i].error = result.error
        }
        return Output(entries:entries,links:output.links)
    }
}

struct ContentsPlan: Decodable {
    let level: Int
    let academic: Bool
    let levels: [Int]
    struct Entry: Encodable { let index: Int; let indent: Double }
    func entries() -> [Entry] {
        levels.enumerated().compactMap { i, depth in
            guard academic || depth <= level else { return nil }
            return Entry(index:i,indent:(Double(depth)-1) * (academic ? 2 : 1.1))
        }
    }
}
