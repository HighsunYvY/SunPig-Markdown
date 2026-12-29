import Foundation

struct ImageLabel: Encodable {
    let label: String
    var width, align: String?
    init(_ alt:String) {
        let text = alt as NSString
        let w = text.range(of:#"\|[1-9][0-9]{0,3}$"#,options:.regularExpression)
        let name = text.substring(to:text.length-w.length) as NSString
        if w.length > 0 { width = text.substring(from:w.location+1) }
        let a = name.range(of:#"\|(left|center|right)$"#,options:.regularExpression)
        if a.length > 0 { align = name.substring(from:a.location+1) }
        label = name.substring(to:name.length-a.length)
    }
}

struct DocumentAssets: Decodable {
    let images, charts, links, problems: [String]
    let offline: Bool
    struct Plan: Encodable {
        var images = [String](), charts = [String](), links = [String](), problems = [String]()
        var slots = [Int?](), destinations = [String?]()
    }
    static func normalize(_ path:String) -> String {
        path.components(separatedBy:"/").filter { $0 != "." }.joined(separator:"/").precomposedStringWithCanonicalMapping
    }
    static func decode(_ path:String) -> String {
        let name = String(path.prefix { $0 != "?" && $0 != "#" })
        return normalize(name.removingPercentEncoding ?? "")
    }
    static func image(_ url:String) -> String {
        let prefix = "sunpig-asset://local/"
        return url.hasPrefix(prefix) ? decode(String(url.dropFirst(prefix.count))) : ""
    }
    func plan() throws -> Plan {
        var result = Plan(problems:problems)
        var seen = Set<String>()
        if offline && !problems.isEmpty { throw LayoutFailure("有图片路径不可用，请先检查文稿中的图片。") }
        for url in images {
            let path = Self.image(url)
            if offline { result.slots.append(path.isEmpty ? nil : result.images.count) }
            if !path.isEmpty && (offline || seen.insert(path).inserted) { result.images.append(path) }
        }
        seen.removeAll()
        for path in charts.map(Self.normalize) where seen.insert(path).inserted { result.charts.append(path) }
        seen.removeAll()
        for link in links {
            if offline {
                let valid = link.hasPattern(#"(?i)^(?!/|\\|[a-z][a-z0-9+.-]*:)[^\x00-\x1f]+$"#)
                result.destinations.append(valid ? link : nil)
            } else {
                let path = Self.decode(link)
                if !path.isEmpty && seen.insert(path).inserted { result.links.append(path) }
            }
        }
        return result
    }
}

struct ReplacementImage: Decodable {
    // Only URL nodes from the Markdown parser can be replaced. A reference
    // image keeps its slot but has no inline destination.
    struct Destination: Decodable { let start: Int; let text: String }
    let url: String
    let index: Int
    let destinations: [Destination?]
    struct Target: Encodable { let start, length: Int }
    func find() throws -> Target? {
        let path = DocumentAssets.image(url)
        if path.isEmpty { return nil }
        guard destinations.indices.contains(index), let selected = destinations[index],
              selected.start >= 0, selected.start <= Int.max - selected.text.utf16.count,
              DocumentAssets.decode(selected.text) == path,
              !destinations.enumerated().contains(where: { i, other in
                  i != index && other.map { DocumentAssets.decode($0.text) == path } == true
              }) else {
            throw LayoutFailure("此图片使用了引用式或重复路径，或图片路径已变化，请在源码中修改对应的路径。")
        }
        return Target(start:selected.start,length:selected.text.utf16.count)
    }
}
