import Foundation

struct PrintReview: Decodable {
    struct Box: Decodable {
        let line: Int
        let errors: [String]
        let duplicate, id, page, toc, reference: String?
        let missing, graphic: Bool?
        let width, height, left, right, overflow, natural, requested, scale: Double?
        let row: [[Double]]?
        let top, bottom, heading, next: Double?
    }
    struct Issue: Codable { let line: Int; let message: String }
    let width, height: Double
    let boxes: [Box]
    let starts, ends: [Double]
    let gaps: [Issue]
    func issues() -> [Issue] {
        var seen = Set<String>(), results = [Issue]()
        func report(_ line:Int, _ message:String) {
            guard results.count < 20, line > 0, seen.insert("\(line):\(message)").inserted else { return }
            results.append(.init(line:line,message:message))
        }
        var boundary = 0
        for el in boxes {
            if results.count >= 20 { break }
            func warn(_ message: String) { report(el.line,message) }
            for error in el.errors {
                switch error {
                case "image": warn("图片以文字替代，请检查路径")
                case "smallChart": warn("图表文字小于 8 磅，建议拆分图表或减少标签")
                case "chart": warn("图表未生成，此处仅保留占位提示")
                case "diagram": warn("图解将以源码显示，请检查 Mermaid 语法")
                case "formula": warn("公式将以源码显示")
                default: warn(error)
                }
            }
            if let duplicate = el.duplicate { warn("重复的章节标签 " + duplicate) }
            if let id = el.id {
                guard let page = el.page, el.missing != true else {
                    warn("找不到引用目标 " + String(id.prefix(40)))
                    continue
                }
                if let toc = el.toc, toc != page { warn("目录页码和正文不一致") }
                else if let ref = el.reference, ref != (page.isEmpty ? "封面" : "第 " + page + " 页") {
                    warn("页码引用与正文不一致")
                }
                continue
            }
            if let row = el.row, let top = el.top, let bottom = el.bottom {
                if starts.contains(where: { cut in
                    cut >= top+0.5 && cut < bottom-0.5 &&
                        row.contains { $0.count == 2 && $0[0] < cut-0.6 && $0[1] > cut+0.6 }
                }) { warn("此行过高，分页线可能穿过文字，请拆分单元格") }
                continue
            }
            if let end = el.heading, let next = el.next {
                while boundary < ends.count && ends[boundary] <= end - 1 { boundary += 1 }
                if boundary < ends.count - 1, abs(ends[boundary]-end) < 1, next >= ends[boundary]-0.5 {
                    warn("页尾只有标题，建议与下一段一起分页")
                }
                continue
            }
            let w = el.width ?? 0
            if let pixels = el.natural {
                if pixels <= 0 { warn("图片加载失败，请检查文件") }
                else if w > 0, pixels/w*96 < 149.5, pixels < 1e12 {
                    warn("图片约 \(Int((pixels/w*96).rounded())) dpi，建议宽度不超过 \(max(1,Int(pixels*25.4/150))) mm")
                }
                if let requested = el.requested, requested > w+1 { warn("指定图片宽度超出版面，已按可用空间缩小") }
            }
            if let scale = el.scale, scale < 0.75 { warn("公式缩小较多，建议拆分") }
            guard w > 0, let h = el.height, h > 0 else { continue }
            if (el.left ?? 0) < -1 || (el.right ?? 0) > width+1 || (el.overflow ?? 0) > 2 {
                warn("内容超出 PDF 正文边界")
            }
            if el.graphic == true && h > height+1 { warn("图形或封面过高，请调整纸张或减少内容") }
        }
        for gap in gaps { report(gap.line,gap.message) }
        return results
    }
}
