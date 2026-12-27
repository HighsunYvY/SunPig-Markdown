import Foundation

/// Each omitted key uses its own index. JSON null, "null", absence, and a
/// numeric-looking ID must still be distinguishable after a freeze and reparse.
struct ChartSnapshot:Decodable {
    private static let opening = try! NSRegularExpression(pattern:#"^( {0,3}(?:\x60{3,}|~{3,}))\s*chart(?:\s+([a-z]+))?\s*$"#)
    static func header(_ line:String) throws -> [String] {
        guard let m = line.captures(opening) else { throw LayoutFailure("请将光标放在使用 source 的图表内。") }
        return m
    }
    struct Axis: Decodable { let x:String?; let y:[String]? }
    struct DataSet:Decodable {
        let fields:[String], rows:[[String?]], absent:[[Int]]
        func validate() throws {
            guard fields.count <= 256, rows.count <= 50000, rows.count*fields.count <= 250000,
                  rows.count == absent.count, rows.allSatisfy({ $0.count==fields.count }),
                  absent.allSatisfy({ $0.allSatisfy(fields.indices.contains) }) else { throw PageSolver.Failure.invalid }
        }
        func matches(_ check:DataSet) -> Bool {
            guard rows.count==check.rows.count,fields==check.fields,absent==check.absent else { return false }
            for (a,b) in zip(rows,check.rows) {
                for (left,right) in zip(a,b) {
                    if let l=left, let r=right { if !l.utf8.elementsEqual(r.utf8) { return false } }
                    else if left != right { return false }
                }
            }
            return true
        }
    }
    let spec:String
    let order:[String]
    let data:DataSet
    let panels:[Axis]
    let columns:[String]?
    func text() throws -> String {
        try data.validate()
        guard var settings = try JSONSerialization.jsonObject(with:Data(spec.utf8)) as? [String:Any],
              settings["source"] != nil else { throw LayoutFailure("该图表已使用内嵌数据。") }
        let kind = settings["type"] as? String
        for key in ["source","path","type","data"] { settings.removeValue(forKey:key) }
        let sparse = data.absent.contains { !$0.isEmpty }
        if sparse {
            if kind=="table" {
                if settings["columns"]==nil { settings["columns"] = data.fields }
            } else if var children = settings["panels"] as? [[String:Any]] {
                guard children.count == panels.count else { throw PageSolver.Failure.invalid }
                if settings["columns"]==nil { settings["columns"] = columns }
                for i in panels.indices {
                    children[i]["x"] = panels[i].x
                    children[i]["y"] = panels[i].y
                }
                settings["panels"] = children
            } else {
                if settings["x"]==nil { settings["x"] = panels.first?.x }
                if settings["y"]==nil { settings["y"] = panels.first?.y }
            }
            var missing = Set(data.fields.indices)
            for list in data.absent { missing.formIntersection(list); if missing.isEmpty { break } }
            if let i = missing.min() { throw LayoutFailure("筛选后的所有记录都缺少「\(data.fields[i])」。请移除该列或保留数据引用。") }
        }
        var result = ""
        for key in order+["columns","x","y"] {
            if let value = settings.removeValue(forKey:key) { result += key+": "+(try chartJSON(value))+"\n" }
        }
        result += "data:"
        if !sparse { result += "\n  - "+(try chartJSON(data.fields)) }
        for (i,row) in data.rows.enumerated() {
            if sparse {
                let skipped = Set(data.absent[i])
                var values = [String:Any]()
                for j in row.indices where !skipped.contains(j) { values[data.fields[j]] = row[j].map { $0 as Any } ?? NSNull() }
                result += "\n  - "+(try chartJSON(values))
            } else { result += "\n  - "+(try chartJSON(row)) }
            if result.utf8.count > 524288 { throw LayoutFailure("选定数据超过 512 KiB 内嵌上限。请筛选行列或继续保留本地文件引用。") }
        }
        return result
    }
    struct Verification:Decodable {
        let initial,final:DataSet
        let header:String
        let text,kind:String
        func insert() throws -> String {
            try initial.validate()
            try final.validate()
            guard initial.matches(final) else { throw LayoutFailure("快照回读结果存在差异，已保留原始引用。") }
            let marker = try ChartSnapshot.header(header)[1]
            return marker+"chart "+kind+"\n"+text
        }
    }
}

func chartJSON(_ value:Any) throws -> String {
    let bytes = try JSONSerialization.data(withJSONObject:value,options:[.fragmentsAllowed,.sortedKeys,.withoutEscapingSlashes])
    return String(decoding:bytes,as:UTF8.self).replacingOccurrences(of:"\u{85}",with:"\\u0085")
        .replacingOccurrences(of:"\u{2028}",with:"\\u2028").replacingOccurrences(of:"\u{2029}",with:"\\u2029")
}
