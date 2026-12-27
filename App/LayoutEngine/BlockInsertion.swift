import Foundation

struct TableInsertion:Decodable {
    let data:MarkdownGrid
    let before,after,nesting:String
    let row,col,from:Int
    let creating,live:Bool
    struct Plan:Encodable { let table,insert:String; let anchor:Int }
    func plan() throws -> Plan {
        guard data.rows.indices.contains(row),data.rules.indices.contains(col),from >= 0 else { throw PageSolver.Failure.invalid }
        let table = try data.markdown()
        if creating {
            let prefix = before.isEmpty || before == "\n" || before == "\n\n" ? "" : before.hasSuffix("\n") ? "\n" : "\n\n"
            let suffix = after.hasPrefix("\n\n") ? "" : after.isEmpty || after.hasPrefix("\n") ? "\n" : "\n\n"
            return Plan(table:table,insert:prefix+table+suffix,anchor:from+prefix.utf16.count+table.utf16.count+1)
        }
        let insert = table.replacingOccurrences(of:"\n",with:"\n"+nesting)
        let lines = insert.components(separatedBy:"\n"), index = row == 0 ? 0 : row+1
        var anchor = from
        if !live {
            anchor += lines.prefix(index).reduce(0) { $0+$1.utf16.count+1 }
            if index > 0 { anchor += nesting.utf16.count }
            // Use the original cell boundaries. A literal pipe in the cell
            // and a trailing backslash must never shift the selected column.
            anchor += 2 + data.rows[row].prefix(col+1).reduce(0) {
                $0+$1.stripped.replacingOccurrences(of:"|",with:"\\|").utf16.count+3
            }-3
        }
        return Plan(table:table,insert:insert,anchor:anchor)
    }
}

struct FileInsertion:Decodable {
    struct Entry:Decodable { let name,path:String }
    let entries:[Entry]
    let images,leading,trailing,atEnd:Bool
    func text() throws -> String {
        guard !entries.isEmpty else { return "" }
        let allowed = CharacterSet(charactersIn:"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'/")
        let links = try entries.map { item -> String in
            if images {
                let name = item.name.replacingPattern(#"\.[^.]+$"#)
                    .replacingOccurrences(of:#"[\x00-\x1f\\\[\]\x60*_|<>]"#,with:" ",options:.regularExpression).stripped
                return "!["+(name.isEmpty ? "图片" : name)+"]("+item.path+")"
            }
            var name = ""
            for scalar in item.name.unicodeScalars {
                if scalar.value <= 31 { name.append(" "); continue }
                if "\\[]\u{60}*_<>".unicodeScalars.contains(scalar) { name.append("\\") }
                name.unicodeScalars.append(scalar)
            }
            guard let encoded = item.path.addingPercentEncoding(withAllowedCharacters:allowed) else {
                throw LayoutFailure("无法编码附件路径。")
            }
            return "["+name+"]("+encoded+")"
        }
        if images { return leading && trailing ? links.joined(separator:"\n\n")+(atEnd ? "\n" : "") : links.joined(separator:" ") }
        return (leading ? "" : "\n\n")+links.joined(separator:"\n\n")+(trailing ? "\n" : "\n\n")
    }
}

struct ImageEdit:Decodable {
    struct Span:Decodable { let from,to:Int; let insert:String? }
    let range:Span
    let reference:Span?
    let original:String
    let width:Double?
    let align:String?
    func changes() throws -> [MarkdownChange] {
        var label = ""
        if let width {
            label = "|"+String(Int(min(9999,max(1,width.rounded()))))
        } else if let align {
            guard ["left","center","right"].contains(align) else { throw PageSolver.Failure.invalid }
            label = "|"+align
        }
        if label == original { return [] }
        var edits = [MarkdownChange(range.from,range.to,label)]
        if let reference, let insert = reference.insert { edits.append(MarkdownChange(reference.from,reference.to,insert)) }
        return edits
    }
}

/// Keep table operations and the location of the active cell in one plan.
/// A destructive operation returns its proposed table and a confirmation flag.
struct GridCommand:Decodable {
    struct Plan:Encodable {
        let data:MarkdownGrid
        let row,col:Int
        let alignment:[String]
        var confirmation:String?
    }
    let action:String
    let data:MarkdownGrid?
    let source,prefix,before:String?
    let line,row,col:Int?
    func plan() throws -> Plan? {
        var rows:[[String]], rules:[String]
        var r = row ?? 0, c = col ?? 0, confirmation:String?
        switch action {
        case "create":
            rows = Array(repeating:["","",""],count:3)
            rules = ["---","---","---"]
        case "open":
            guard let source, let grid = MarkdownGrid.parse(BlockText(source:source,prefix:prefix ?? "").text) else { return nil }
            rows = grid.rows
            rules = grid.rules
            if row == nil || col == nil || !rows.indices.contains(r) || !rules.indices.contains(c) {
                r = min(rows.count-1,max(1,line ?? 0)-1)
                let part = (before ?? "").replacingPattern(#"^\s*\|?"#)
                let pipes = part.replacingOccurrences(of:"\\|",with:"").unicodeScalars.filter { $0 == "|" }
                c = min(rules.count-1,pipes.count)
            }
        default:
            guard let data, data.rows.indices.contains(r), data.rules.indices.contains(c),
                  data.rows.allSatisfy({ $0.count == data.rules.count }) else { throw PageSolver.Failure.invalid }
            rows = data.rows
            rules = data.rules
            switch action {
            case "addRow","down":
                r += 1
                if action == "addRow" || r == rows.count { rows.insert(Array(repeating:"",count:rules.count),at:r) }
            case "up": r = max(0,r-1)
            case "addColumn":
                c += 1
                rules.insert("---",at:c)
                for i in rows.indices { rows[i].insert("",at:c) }
            case "dropRow":
                guard r > 0 else { return nil }
                if rows[r].contains(where:{ !$0.stripped.isEmpty }) { confirmation = "行" }
                rows.remove(at:r)
                r = min(r,rows.count-1)
            case "dropColumn":
                guard rules.count > 1 else { return nil }
                if rows.contains(where:{ !$0[c].stripped.isEmpty }) { confirmation = "列" }
                rules.remove(at:c)
                for i in rows.indices { rows[i].remove(at:c) }
                c = min(c,rules.count-1)
            case "left": rules[c] = ":---"
            case "center": rules[c] = ":---:"
            case "right": rules[c] = "---:"
            default: throw PageSolver.Failure.invalid
            }
            guard rows.count <= 250, rows.count*rules.count <= 4096 else {
                throw LayoutFailure("可视化编辑最多支持 250 行、4096 个单元格。")
            }
        }
        let alignment = rules.map { !$0.hasSuffix(":") ? "left" : $0.hasPrefix(":") ? "center" : "right" }
        return Plan(data:MarkdownGrid(rows:rows,rules:rules),row:r,col:c,alignment:alignment,confirmation:confirmation)
    }
}
