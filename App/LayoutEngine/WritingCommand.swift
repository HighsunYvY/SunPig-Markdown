import Foundation

/// CodeMirror supplies the syntax tree bounds. All offsets, including the
/// post-edit caret, are UTF-16 positions in the original transaction.
struct WritingCommand: Decodable {
    struct Block: Decodable {
        let name: String
        let from, to, end: Int
        let closed, top, complete: Bool
    }
    struct Plan: Encodable {
        let changes: [MarkdownChange]
        var anchor: Int?
    }
    let action, source: String
    let from, to, insertion: Int
    let blocks: [Block]?
    let path: String?

    private static let examples = [String:String](uniqueKeysWithValues: [
        ("line area", "title: 示例数据\ndata: |\n  轮次,方案 A,方案 B\n  1,12,16\n  2,18,19\n  3,17,23\n  4,25,26\n  5,24,31"),
        ("scatter", "title: 示例数据\ndata: |\n  时长,得分\n  1,12\n  2,19\n  3,14\n  4,22\n  6,26\n  7,20\n  8,32"),
        ("column bar pie donut", "title: 示例数据\ndata: |\n  类别,数量\n  A,42\n  B,26\n  C,21\n  D,11"),
        ("table", "title: 示例数据\ndata: |\n  组别,样本量,均值\n  对照,48,12.8\n  实验,46,14.5"),
        ("interval", "title: 示例数据\ninterval: { low: 最小, high: 最大, kind: range, label: 观测范围 }\ndata: |\n  组别,均值,最小,最大\n  A,24,18,28\n  B,32,30,35\n  C,29,25,32"),
        ("heatmap confusion", "title: 示例数据\ndata: |\n  预测,实际,数量\n  A,A,42\n  B,A,4\n  A,B,7\n  B,B,47"),
        ("histogram", "title: 示例数据\ndata: |\n  左界,右界,频数\n  0,10,3\n  10,20,9\n  20,30,14\n  30,40,7\n  40,50,2"),
        ("box", "title: 示例数据\ndata: |\n  组别,下须,Q1,中位数,Q3,上须\n  A,8,12,17,21,29\n  B,13,15,22,28,31"),
        ("paired", "title: 示例数据\ndata: |\n  样本,前,后\n  A,20,23\n  B,18,25\n  C,26,24\n  D,23,27"),
        ("timeline", "title: 示例数据\ndata: |\n  任务,开始,结束\n  采集,0,3\n  清洗,2,6\n  分析,6,8\n  验证,7,10")
    ].flatMap { keys, text in keys.split(separator:" ").map { (String($0),text) } })
    private static let fence = try! NSRegularExpression(pattern:#"^ {0,3}(?:\x60{3,}|~{3,})\s*(chart\s+\w+|csv|tsv|json)\s*$"#)
    private static let note = try! NSRegularExpression(pattern:#"\[\^([0-9]+)\]"#)
    private static let run = try! NSRegularExpression(pattern:#"(?m)^[ \t]*(\x60{3,})"#)
    private static let tick = "\u{60}"
    func plan() throws -> Plan {
        let text = source as NSString, count = text.length
        guard from >= 0, from <= to, to <= count, (0...count).contains(insertion) else { throw PageSolver.Failure.invalid }
        let body = text.substring(with:NSRange(location:from,length:to-from))
        func mid(_ n:Int) -> Bool { n > 0 && text.character(at:n-1) != 10 }
        let at = from == to ? insertion : from, end = from == to ? insertion : to
        let prefix = mid(at) ? "\n" : ""
        func change(_ value:String, _ offset:Int) -> Plan {
            Plan(changes:[MarkdownChange(at,end,value)],anchor:at+offset)
        }
        switch action {
        case "pageBreak":
            let start = text.lineRange(for:NSRange(location:at,length:0))
            if text.substring(with:start).stripped == "<!-- pagebreak -->" { return Plan(changes:[]) }
            let gap = at > 0 && (at < 2 || text.character(at:at-2) != 10) ? "\n" : ""
            return Plan(changes:[MarkdownChange(at,at,gap+"<!-- pagebreak -->\n\n")])
        case "footnote":
            var used = Set<Int>()
            for match in Self.note.matches(in:source,range:NSRange(location:0,length:count)) {
                if let n = Int(text.substring(with:match.range(at:1))) { used.insert(n) }
            }
            var n = 1
            while used.contains(n) { n += 1 }
            let tag = "[^\(n)]", note = "\n\n"+tag+": "
            let changes = from == count ? [MarkdownChange(from,to,tag+note)] :
                [MarkdownChange(from,to,tag),MarkdownChange(count,count,note+body)]
            return Plan(changes:changes,anchor:count+tag.utf16.count+note.utf16.count)
        case "formula","displayFormula":
            let display = action == "displayFormula" || body.contains("\n")
            let next = end == count ? 0 : text.character(at:end)
            let escaped = (at > 0 && text.character(at:at-1)==36) || next == 36 || (48...57).contains(next)
                || body.hasPattern(#"^\s|\s$|(?<!\\)\$"#)
            let open = display ? prefix+"$$\n" : escaped ? "\\(" : "$"
            let close = display ? "\n$$"+(end < count && next != 10 ? "\n" : "") : escaped ? "\\)" : "$"
            return change(open+body+close,open.utf16.count+body.utf16.count)
        case "mermaid","fenced":
            var length = 3
            for m in Self.run.matches(in:body,range:NSRange(location:0,length:body.utf16.count)) {
                length = max(length,m.range(at:1).length+1)
            }
            let fence = String(repeating:Self.tick,count:length)
            let lang = action == "mermaid" ? "mermaid" : ""
            let content = !lang.isEmpty && body.isEmpty ? "flowchart LR\n  A[输入] --> B[处理] --> C[结果]" : body
            let open = prefix+fence+lang
            return change(open+"\n"+content+(content.hasSuffix("\n") ? "" : "\n")+fence+"\n", open.utf16.count+(lang.isEmpty ? 0 : 1))
        default:
            guard action.hasPrefix("chart."), let example = Self.examples[String(action.dropFirst(6))] else {
                throw LayoutFailure("未知的图表类型。")
            }
            return try chart(String(action.dropFirst(6)),example,text)
        }
    }

    private func chart(_ kind:String, _ example:String, _ text:NSString) throws -> Plan {
        var start = path == nil ? from : to, finish = to
        if let block = blocks?.first {
            guard blocks?.count == 1, block.top, block.complete, block.from >= 0,
                  block.from <= start, block.from <= block.to, block.to <= block.end, block.end <= text.length,
                  finish <= block.to || (finish == block.to+1 && text.character(at:block.to)==10) else {
                throw LayoutFailure("请将光标或选区放在同一张表格或数据代码块内。")
            }
            if block.name == "FencedCode" {
                guard block.closed else { throw LayoutFailure("请先闭合这段代码的围栏。") }
                let first = text.lineRange(for:NSRange(location:block.from,length:0))
                let line = text.substring(with:first)
                if path == nil, let range = Self.fence.firstMatch(in:line,range:NSRange(location:0,length:first.length))?.range(at:1) {
                    let value = "chart "+kind
                    return Plan(changes:[MarkdownChange(first.location+range.location,first.location+NSMaxRange(range),value)],
                                anchor:min(text.length,block.to+1)+value.utf16.count-range.length)
                }
            }
            if block.name == "Table" && path == nil {
                start = block.from
                finish = block.to
                guard text.substring(with:NSRange(location:start,length:finish-start)).components(separatedBy:"\n").allSatisfy({ $0.contains("|") }) else {
                    throw LayoutFailure("请先用空行隔开表格和正文。")
                }
            } else if start != finish {
                throw LayoutFailure("请选择独立的数据行、CSV、TSV 或 JSON 代码块。")
            } else { start = block.end; finish = start }
        }
        if start == finish { start = insertion; finish = insertion }
        var data = text.substring(with:NSRange(location:start,length:finish-start))
        if let path { data = "source: "+(try chartJSON(path)) }
        if data.hasPattern(#"(?m)^ {0,3}\x60{3,}"#) { throw LayoutFailure("请勿跨越代码围栏选择数据。") }
        if data.isEmpty { data = example }
        let marker = String(repeating:Self.tick,count:3)
        let lineEnd = finish < text.length && text.character(at:finish) == 10
        var insert = start > 0 && text.character(at:start-1) != 10 ? "\n" : ""
        insert += marker+"chart "+kind+"\n"+data+(data.hasSuffix("\n") ? "" : "\n")+marker
        if !lineEnd { insert += "\n" }
        return Plan(changes:[MarkdownChange(start,finish,insert)],anchor:start+insert.utf16.count+(lineEnd ? 1 : 0))
    }
}
