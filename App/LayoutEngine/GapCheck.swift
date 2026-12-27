import Foundation

struct GapCheck: Decodable {
    struct Page: Decodable { let top, bottom, header, line: Int; let generated: Bool }
    struct Item: Decodable {
        let top, bottom, line: Int
        let forced, fixed, heading, paragraph: Bool
        let group, kind: String?
    }
    struct Issue: Encodable { let line: Int; let message: String; let unused: Double }
    let blocks: [Item], slices: [Page], height: Int
    func issues() -> [Issue] {
        let tips = ["chart":"可拆分下页图表","diagram":"可简化下页图解","here":"可将图片位置设为自动",
                    "figure":"可缩小下页图片","math":"可将下页公式分步书写","tight":"可精简表格内容",
                    "table":"可启用紧凑表格","pre":"可拆分下页代码块"]
        var cursor = 0, notices = [Int:Issue]()
        for i in slices.indices.dropLast() {
            let page = slices[i], next = slices[i+1]
            let limit = page.top + height - page.header
            let unused = Double(limit - page.bottom) / Double(height)
            guard unused > 0.3, !page.generated, !next.generated else { continue }
            while cursor < blocks.count && blocks[cursor].bottom <= next.top { cursor += 1 }
            if cursor > 0 && blocks[cursor-1].fixed { continue }
            for j in cursor..<blocks.count {
                let el = blocks[j]
                if el.top >= next.bottom || el.top > limit || (el.top >= next.top && el.forced) || el.fixed { break }
                var tip = el.bottom > limit ? tips[el.kind ?? ""] : nil
                if let group = el.group, (j == 0 || blocks[j-1].group != group), el.top >= next.top {
                    var end = j
                    while end+1 < blocks.count && blocks[end+1].group == group { end += 1 }
                    if end > j && blocks[end].bottom > limit && blocks[end].bottom <= next.bottom { tip = "可解除同页限制" }
                }
                if let tip, el.line > 0 {
                    if notices[el.line]?.unused ?? 0 < unused {
                        let line = el.top < next.top ? max(next.line, el.line) : el.line
                        notices[el.line] = Issue(line: line, message: "第 \(i+1) 页留白 \(Int((unused*100).rounded()))%，"+tip, unused: unused)
                    }
                    break
                }
                if !el.heading && !(el.paragraph && el.bottom-next.top <= 75) { break }
            }
        }
        return notices.values.sorted { $0.unused == $1.unused ? $0.line < $1.line : $0.unused > $1.unused }.prefix(4).map { $0 }
    }
}
