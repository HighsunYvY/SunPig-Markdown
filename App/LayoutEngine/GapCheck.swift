import Foundation

struct GapCheck: Decodable {
    struct Page: Decodable { let top, bottom, header, reserve, line: Int; let generated: Bool }
    struct Item: Decodable {
        let top, bottom, line: Int
        let forced, fixed, heading, paragraph: Bool
        let group, kind: String?
        var reason: String?
    }
    struct Issue: Encodable { let line: Int; let message: String; let unused: Double }
    let blocks: [Item], slices: [Page], height: Int
    func issues() -> [Issue] {
        let tips = ["chart":"图表需要保留可读字号，可拆分系列或面板",
                    "diagram":"图解需要整体排放，可简化节点",
                    "here":"图片指定了原位，可改为自动",
                    "figure":"图片和图注需要一起排放，可调小图片宽度",
                    "math":"公式缺少合适的行间断点，可分步书写",
                    "tight":"续表需要表头和完整数据行，可精简单元格",
                    "table":"表格需要保留表头和数据行，可启用紧凑表格",
                    "pre":"代码块需要保留完整行，可在空行处分段"]
        var cursor = 0, notices = [Int:Issue]()
        for i in slices.indices.dropLast() {
            let page = slices[i], next = slices[i+1]
            let limit = page.top + height - page.header - page.reserve
            let unused = Double(limit - page.bottom) / Double(height)
            guard unused > 0.18, !page.generated, !next.generated else { continue }
            while cursor < blocks.count && blocks[cursor].bottom <= next.top { cursor += 1 }
            if cursor > 0 && blocks[cursor-1].fixed { continue }
            for j in cursor..<blocks.count {
                let el = blocks[j]
                if el.top >= next.bottom || el.top > limit || (el.top >= next.top && el.forced) || el.fixed { break }
                // A measured block that fits without its notes can still
                // require the next page. Keep it with its first reference.
                let constrained = el.reason != nil || el.kind == "here" || el.group != nil
                var tip = el.bottom > limit && (constrained || unused > 0.3) ? el.reason ?? tips[el.kind ?? ""] : nil
                if next.reserve > 0 && el.bottom <= limit && el.bottom + next.reserve > limit &&
                    el.top >= next.top && el.bottom == next.bottom {
                    tip = "正文与引用脚注需同页，可精简脚注或改用文末注释"
                }
                if let group = el.group, (j == 0 || blocks[j-1].group != group), el.top >= next.top {
                    var end = j
                    while end+1 < blocks.count && blocks[end+1].group == group { end += 1 }
                    if end > j && blocks[end].bottom > limit && blocks[end].bottom <= next.bottom { tip = "同页段落需要整体移到下一页，可缩小同页范围" }
                }
                if let tip, el.line > 0 {
                    let line = el.top < next.top ? max(next.line, el.line) : el.line
                    if notices[line]?.unused ?? 0 < unused {
                        let mm = Int((Double(limit-page.bottom)*25.4/96).rounded())
                        notices[line] = Issue(line: line, message: "第 \(i+1) 页留白 \(Int((unused*100).rounded()))%（约 \(mm) mm）。"+tip, unused: unused)
                    }
                    break
                }
                if !el.heading && !(el.paragraph && el.bottom-next.top <= 75) { break }
            }
        }
        return notices.values.sorted { $0.unused == $1.unused ? $0.line < $1.line : $0.unused > $1.unused }.prefix(4).map { $0 }
    }
}
