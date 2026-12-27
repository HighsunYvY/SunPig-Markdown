import Foundation

struct MarkdownChange: Encodable {
    let from, to: Int
    let insert: String
    init(_ from:Int, _ to:Int, _ insert:String = "") {
        self.from = from
        self.to = to
        self.insert = insert
    }
}

struct LayoutEdit: Decodable {
    let action: String
    let start, end: Int
    let blocks: [MarkdownPlan.Block]
    let groups: [MarkdownPlan.Range]
    let source: String
    func changes() throws -> [MarkdownChange] {
        let lines = [""] + source.components(separatedBy:"\n")
        let n = lines.count-1
        var offsets = [0], cursor = 0
        for line in lines.dropFirst() {
            offsets.append(cursor)
            cursor += line.utf16.count+1
        }
        func finish(_ i:Int) -> Int { offsets[i]+lines[i].utf16.count }
        let selected = blocks.filter { b in
            (b.first <= end && b.last >= start) || (b.marker.map { $0 >= start && $0 <= end } ?? false)
        }
        let existing = groups.filter { $0.first <= end && $0.last >= start }
        guard selected.allSatisfy({ b in b.first >= 1 && b.first <= b.last && b.last <= n &&
            (b.marker.map { $0 >= 1 && $0 < b.first } ?? true) }),
              existing.allSatisfy({ $0.first >= 1 && $0.last > $0.first && $0.last <= n }) else {
            throw PageSolver.Failure.invalid
        }
        var edits = [MarkdownChange]()
        func remove(_ i:Int) {
            let after = i+1 < n && lines[i+1].isEmpty ? i+2 : i+1
            edits.append(.init(offsets[i],offsets[after]))
        }
        if action == "layout.unkeep" {
            guard !existing.isEmpty else { throw LayoutFailure("光标或选区内没有同页限制。") }
            for g in existing {
                let i = g.first, j = g.last
                if j-i <= 3 && lines[i+1..<j].allSatisfy({ $0.stripped.isEmpty }) {
                    edits.append(.init(offsets[i],finish(j)))
                } else {
                    remove(i)
                    let before = j > 2 && lines[j-1].isEmpty ? j-2 : j-1
                    edits.append(.init(finish(before),finish(j)))
                }
            }
        } else if action == "layout.keep" {
            guard let first = selected.first, let last = selected.last else { throw LayoutFailure("请先选中希望排在同一页的段落。") }
            guard existing.isEmpty else { throw LayoutFailure("选区已有同页限制，请先解除再重新选择。") }
            guard !last.unfinished else { throw LayoutFailure("请先补全选区末尾的代码围栏。") }
            let a = offsets[first.marker ?? first.first], b = finish(last.last)
            edits = [.init(a,a,"<!-- sunpig:keep -->\n\n"),.init(b,b,"\n\n<!-- sunpig:endkeep -->")]
        } else {
            guard action.hasPattern(#"^layout\.figure\.(auto|here|top|bottom)$"#) else { return [] }
            let mode = String(action.dropFirst("layout.figure.".count))
            let figures = selected.filter(\.figure)
            if figures.isEmpty { throw LayoutFailure("请将光标移到独立图片、图表或 Mermaid 图解所在的段落。") }
            let text = "<!-- sunpig:figure "+mode+" -->"
            for b in figures {
                if let i = b.marker {
                    if mode == "auto" { remove(i) }
                    else if lines[i].stripped != text { edits.append(.init(offsets[i],finish(i),text)) }
                } else if mode != "auto" {
                    edits.append(.init(offsets[b.first],offsets[b.first],text+"\n\n"))
                }
            }
        }
        return edits.sorted { $0.from < $1.from }
    }
}

/// CodeMirror supplies protected syntax nodes. Apply marks to the visible
/// contents of each line while keeping a single selection for the next command.
struct StyleTargets: Decodable {
    struct Selection: Decodable {
        let from,to: Int
        let lines: [TextStyle.Line]
    }
    let action: String
    let selections: [Selection]
    private static let prefix = try! NSRegularExpression(pattern:#"^\s*(?:>\s*|#{1,6}\s+|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*"#)

    func ranges() -> [[[Int]]] {
        selections.map { range in
            guard action != "link" && action != "code" else { return [] }
            return range.lines.compactMap { line in
                let bounds = NSRange(location:0,length:line.text.utf16.count)
                let prefix = Self.prefix.firstMatch(in:line.text,range:bounds)?.range.length ?? 0
                let trailing = line.text.unicodeScalars.reversed().prefix { $0.properties.isWhitespace }
                let end = bounds.length-trailing.count
                let start = max(range.from,line.from+prefix), finish = min(range.to,line.from+end)
                return start < finish ? [start,finish] : nil
            }
        }
    }
}

struct TextStyle: Decodable {
    struct Span: Decodable {
        let from, to, left, right: Int
        let target: [Int]?
    }
    struct Selection: Decodable {
        let from, to: Int
        let text: String
        let span: Span?
        let before, after: String?
        let placeholder: String?
    }
    struct Line: Decodable { let from: Int; let text: String }
    struct Edit: Encodable {
        var changes = [MarkdownChange]()
        var range: [Int]?
    }
    let action: String
    let lines: [Line]?
    let selections: [Selection]?
    static let prefixes = ["heading1":"# ","heading2":"## ","heading3":"### ","quote":"> ","bullet":"- ","number":"1. ","task":"- [ ] "]
    static let markers = ["bold":"**","italic":"*","code":"\u{60}","strike":"~~","link":"["]

    func plan() throws -> [Edit] {
        if let lines, let prefix = Self.prefixes[action] {
            let pattern = action == "quote" ? #"^>\s?"# : action.hasPrefix("heading") ?
                #"^#{1,6}(?:[ \t]+|$)"# : #"^(?:[-+*]|[0-9]+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?"#
            let re = try NSRegularExpression(pattern:pattern)
            var values = [(at:Int,old:String,active:Bool)]()
            for line in lines {
                let s = line.text.replacingPattern(#"^\s+"#)
                if lines.count > 1 && s.isEmpty { continue }
                guard (0...Int(Int32.max)).contains(line.from) else { throw PageSolver.Failure.invalid }
                let old = s.captures(re)?[0] ?? ""
                let task = old.hasPattern(#"\[[ xX]\]"#)
                let active:Bool
                switch action {
                case "task": active = task
                case "number": active = !task && old.hasPattern(#"^[0-9]"#)
                case "bullet": active = !task && old.hasPattern(#"^[-+*]"#)
                default: active = old.stripped == prefix.stripped
                }
                values.append((line.from+line.text.utf16.count-s.utf16.count,old,active))
            }
            let clear = values.allSatisfy { $0.active }
            return [Edit(changes:values.enumerated().map { i,item in
                let insert = clear ? "" : action == "number" ? "\(i+1). " : item.active ? item.old : prefix
                return .init(item.at,item.at+item.old.utf16.count,insert)
            })]
        }
        guard let marker = Self.markers[action], let selections else { throw PageSolver.Failure.invalid }
        return try selections.map { r in
            guard r.from >= 0, r.to >= r.from, r.to <= Int(Int32.max) else { throw PageSolver.Failure.invalid }
            var open = marker, close = action == "link" ? "]()" : marker
            if r.from == r.to && r.placeholder == open+close {
                let start = r.from-open.utf16.count
                return Edit(changes:[.init(start,r.to+close.utf16.count)],range:[start,start])
            }
            if let span = r.span {
                guard span.from >= 0, span.from <= span.left, span.left <= span.right,
                      span.right <= span.to, span.to <= Int(Int32.max) else { throw PageSolver.Failure.invalid }
                if let target = span.target { return Edit(range:target) }
                if r.from != r.to && (r.from > span.left || r.to < span.right) {
                    func wrap(_ s:String) -> String {
                        let t = s.stripped
                        if t.isEmpty { return s }
                        return s.replacingOccurrences(of:t,with:marker+t+marker)
                    }
                    let head = wrap(r.before ?? ""), start = span.from+head.utf16.count
                    let insert = head+r.text+wrap(r.after ?? "")
                    return Edit(changes:[.init(span.from,span.to,insert)],range:[start,start+r.to-r.from])
                }
                return Edit(changes:[.init(span.from,span.left),.init(span.right,span.to)],
                            range:[span.from+max(0,r.from-span.left),span.from+min(span.right,r.to)-span.left])
            }
            let text = r.text.stripped
            if !r.text.isEmpty && text.isEmpty { return Edit() }
            let from = r.from+r.text.utf16.count-r.text.replacingPattern(#"^\s+"#).utf16.count
            let to = from+text.utf16.count
            if action == "code" && text.contains(marker) {
                var run = 0, longest = 0
                for c in text.unicodeScalars {
                    run = c.value == 96 ? run+1 : 0
                    longest = max(longest,run)
                }
                let ticks = String(repeating:marker,count:longest+1)
                let space = text.hasPrefix(marker) || text.hasSuffix(marker) ? " " : ""
                open = ticks+space
                close = space+ticks
            }
            let start = from+open.utf16.count, end = start+text.utf16.count
            return Edit(changes:[.init(from,to,open+text+close)],
                        range:action == "link" && !text.isEmpty ? [end+2,end+2] : [start,end])
        }
    }
}
