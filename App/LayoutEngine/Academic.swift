import Foundation

private extension String {
    func matches(_ pattern: String) -> Bool { range(of: pattern, options: [.regularExpression,.caseInsensitive]) != nil }
}

struct Academic: Decodable {
    struct Element: Decodable {
        let tag,text:String
        let marker,plain,tail:String?
        let emph,isBreak:Bool
        var rank: Int? { tag.first == "h" ? Int(tag.dropFirst()) : nil }
    }
    struct Section: Encodable {
        let index, level: Int
        let number: String?
        let contents, chapter: Bool
    }
    struct Mark: Encodable {
        let index: Int
        let abstract, english: Bool
        let name:String
        let remove:Int
    }
    struct Plan: Encodable {
        var title, subtitle, credit: Int?
        var documentTitle = "", documentAuthor = "", date = ""
        var english = false, cover = false
        var front = [Int](), marks = [Mark](), sections = [Section](), equations = [Int?]()
        var leading, headingScale: Double?
    }

    let blocks: [Element]
    let title, author, date, sample: String
    let cover: Bool
    let depth, chapter: Int
    let manual: [String]
    let numbered: [Bool]
    let leading, points, headingScale: Double?

    private static let label = try! NSRegularExpression(pattern:#"^([^：:\n]{1,32}?)\s*[：:]\s*"#)
    private static let separator = try! NSRegularExpression(pattern:#"^\s*[：:]?\s*"#)

    private static func title(_ blocks:[Element], into result:inout Plan) {
        if let first = blocks.firstIndex(where: { !$0.isBreak }), blocks[first].rank == 1,
           blocks.filter({ $0.rank == 1 }).count == 1 {
            result.title = first
            var i = first+1
            if i < blocks.count && blocks[i].tag == "p" && blocks[i].emph {
                result.subtitle = i
                i += 1
            }
            if i < blocks.count && blocks[i].tag == "p" && blocks[i].text.utf16.count < 90 &&
                blocks[i].text.matches(#"^(?:作者[：:]|by\s)|[·•|]\s*\d{4}"#) { result.credit = i }
        }
    }
    static func original(_ blocks:[Element]) -> Plan {
        var result = Plan()
        title(blocks,into:&result)
        return result
    }

    func plan() -> Plan {
        var result = Plan()
        if let points {
            let lineHeight = leading ?? 0
            result.leading = (lineHeight == 0 ? 20.0 / 12 : lineHeight) * points
            result.headingScale = (headingScale ?? 1) * points / 12
        }
        Self.title(blocks,into:&result)
        let byline = result.credit.map { blocks[$0].text } ?? ""
        let separator = byline.range(of: #"\s*[·•|]\s*(?=\d{4})"#, options: .regularExpression)
        let name = separator.map { String(byline[..<$0.lowerBound]) } ?? byline
        result.documentAuthor = author.stripped.isEmpty ?
            name.replacingOccurrences(of: #"^(作者[：:]|by\s)\s*"#, with: "", options: [.regularExpression,.caseInsensitive]) : author.stripped
        result.date = date.stripped.isEmpty ? separator.map { String(byline[$0.upperBound...]) } ?? "" : date.stripped
        result.documentTitle = title.stripped.isEmpty ? result.title.map { blocks[$0].text.stripped } ?? "" : title.stripped
        result.english = !(result.documentTitle.isEmpty ? sample : result.documentTitle).matches(#"\p{Han}"#)
        result.cover = cover && !result.documentTitle.isEmpty
        var continuation = false
        for (i, block) in blocks.enumerated() {
            if block.isBreak && result.marks.isEmpty { continue }
            if i == result.title || i == result.subtitle || i == result.credit { result.front.append(i); continue }
            let match = block.plain?.captures(Self.label)
            let name = (match?[1] ?? block.marker ?? (block.rank == nil ? "" : block.text)).stripped
            let key = name.replacingPattern("[：:]$")
            let abstract = key.matches("^(摘要|abstract)$")
            if abstract || key.matches(#"^(关键词|关键字|key\s*words?)$"#) {
                if !abstract && result.marks.isEmpty { break }
                let remove = (match?[0] ?? block.tail?.captures(Self.separator)?[0] ?? "").utf16.count
                result.marks.append(.init(index:i,abstract:abstract,english:key.matches("^[a-z]"),name:name,remove:remove))
                continuation = block.rank != nil || block.text.utf16.count <= remove + (block.marker?.utf16.count ?? 0)
            } else if !continuation || block.tag != "p" { break }
            result.front.append(i)
        }
        if result.marks.isEmpty { result.front.removeAll() }
        let excluded = Set(result.front)
        let headings = blocks.indices.filter { $0 != result.title && !excluded.contains($0) && blocks[$0].rank != nil }
        let base = headings.compactMap { blocks[$0].rank }.min() ?? 6
        let explicit = headings.contains {
            blocks[$0].text.matches(#"^(?:\d+(?:[.．、\s]|$)|第\s*(?:\d+(?:[.．]\d+)*|[零〇一二三四五六七八九十百千万两]+)\s*[节章篇]|[一二三四五六七八九十]+、)"#)
        }
        var counters = [Int]()
        for i in headings {
            let rank = blocks[i].rank!, level = min(rank-base, counters.count)
            var number: String?
            if !blocks[i].text.stripped.matches("^(参考文献|参考资料|references|bibliography)$") {
                let n = level < counters.count ? counters[level]+1 : 1
                counters = Array(counters.prefix(level)) + [n]
                if !explicit { number = counters.map(String.init).joined(separator: ".") }
            }
            result.sections.append(.init(index: i, level: level+1, number: number,
                                         contents: rank <= depth, chapter: rank <= min(chapter,2)))
        }
        let reserved = Set(manual.compactMap { Int($0.trimmingCharacters(in: CharacterSet(charactersIn: "()"))) })
        var next = 0
        result.equations = numbered.map { assigned in
            if assigned { return nil }
            repeat { next += 1 } while reserved.contains(next)
            return next
        }
        return result
    }

    static func folios(_ pages: inout [PageMeasurements.Slice], _ blocks: [PageMeasurements.Block]) {
        var index = 0, roman = 0, body = 0
        let fronts = blocks.prefix { ["cover","abstract","contents"].contains($0.front ?? "") }
        for i in pages.indices {
            while index < fronts.count && fronts[index].band.bottom <= pages[i].top { index += 1 }
            let kind = index < fronts.count ? fronts[index].front : "body"
            pages[i].kind = kind
            switch kind {
            case "body": body += 1; pages[i].label = String(body)
            case "cover": pages[i].label = ""
            default:
                if kind == "contents" { pages[i].generated = true }
                roman += 1
                var value = roman, label = ""
                for (n, glyph) in [(1000,"M"),(900,"CM"),(500,"D"),(400,"CD"),(100,"C"),(90,"XC"),
                                   (50,"L"),(40,"XL"),(10,"X"),(9,"IX"),(5,"V"),(4,"IV"),(1,"I")] {
                    label += String(repeating: glyph, count: value/n)
                    value %= n
                }
                pages[i].label = label
            }
        }
    }
}

struct References {
    struct Label { let kind, manual, name, id: String }
    struct Result { let tag: String; var error: String? }
    struct Output { let labels: [Result]; let links: [String?] }
    let labels: [Label]
    let headings: [String:String]
    let equations, links: [String]
    let pdf: Bool
    func plan() -> Output {
        var targets = headings, ids = Set<String>(), used = Set(equations.map { "eq:"+$0 })
        var next = [String:Int]()
        for item in labels where !item.manual.isEmpty { used.insert(item.kind+":"+item.manual) }
        let results = labels.map { item -> Result in
            let prefix = item.kind+":"
            var number = item.manual
            if number.isEmpty {
                var n = next[prefix] ?? 1
                while used.contains(prefix+String(n)) { n += 1 }
                number = String(n)
                next[prefix] = n+1
            }
            let tag = item.kind == "eq" ? "("+number+")" : item.name+" "+number
            var result = Result(tag: tag)
            if !item.id.isEmpty {
                if targets[item.id] != nil { result.error = "重复的引用标签 “"+item.id+"”" }
                else { targets[item.id] = item.kind == "eq" ? "式 "+tag : tag }
            }
            if !ids.insert(prefix+number).inserted { result.error = "重复编号 "+tag }
            return result
        }
        return Output(labels: results, links: links.map { id in
            let page = id.hasPrefix("page:")
            guard let text = targets[page ? String(id.dropFirst(5)) : id] else { return nil }
            return page ? (pdf ? "第 0 页" : "见"+text) : text
        })
    }
}
