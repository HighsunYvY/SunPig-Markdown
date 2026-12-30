import Foundation

// Failsafe YAML supplies text scalars. Convert only typed settings. Data is
// sent separately so field order and original decimal notation survive.
enum ChartValue: Codable {
    case text(String), number(Double), flag(Bool), list([ChartValue]), map([String:ChartValue]), null
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let s = try? c.decode(String.self) { self = .text(s) }
        else if let a = try? c.decode([ChartValue].self) { self = .list(a) }
        else if let d = try? c.decode([String:ChartValue].self) { self = .map(d) }
        else { throw LayoutFailure("图表配置需要文本、列表或键值对。") }
    }
    func encode(to encoder:Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .text(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .flag(let b): try c.encode(b)
        case .map(let m): try c.encode(m)
        case .list(let a): try c.encode(a)
        }
    }
    var string: String? { if case .text(let s) = self { return s }; return nil }
    func text(_ key:String, _ limit:Int = 256) throws -> String {
        guard let s = string, !s.stripped.isEmpty, s.utf16.count <= limit else {
            throw LayoutFailure("\(key) 需要 1 至 \(limit) 个字符的文本。")
        }
        return s
    }
    func choice(_ key:String, _ allowed:String) throws -> String {
        let choices = allowed.components(separatedBy:" ")
        guard let s = string, choices.contains(s) else { throw LayoutFailure(key+" 可选 "+choices.joined(separator:"、")+"。") }
        return s
    }
    func fields(_ key:String) throws -> ChartValue {
        let fields: [String]
        if case .list(let a) = self { fields = try a.map { try $0.text(key) } }
        else { fields = [try text(key)] }
        guard !fields.isEmpty, Set(fields).count == fields.count else { throw LayoutFailure("请检查 \(key) 的列名是否为空或重复。") }
        return .list(fields.map(ChartValue.text))
    }
    func entries(_ key:String, _ allowed:String? = nil) throws -> [String:ChartValue] {
        guard case .map(let dict) = self, !dict.isEmpty else { throw LayoutFailure("\(key) 需要非空键值对。") }
        for k in dict.keys {
            _ = try ChartValue.text(k).text(key)
            if let allowed, !allowed.components(separatedBy:" ").contains(k) { throw LayoutFailure("未知选项 \(key).\(k)。") }
        }
        return dict
    }
    func digits() throws -> ChartValue {
        let s = try text("digits")
        guard s.hasPattern("^[0-9]$"), let n = Double(s) else { throw LayoutFailure("digits 需要 0 至 9 的整数。") }
        return .number(n)
    }
    func value(_ key:String) throws -> Double {
        guard let s = string?.stripped else { throw LayoutFailure("\(key)需要有限数值。") }
        let issue = ChartNumber.issue(s)
        if issue == "precision" {
            throw LayoutFailure("\(key)的「\(s.prefix(48))」转为绘图数值会丢失精度。请调整单位，或将编号用作分类标签。")
        }
        guard issue == nil, let n = Double(s) else { throw LayoutFailure("\(key)需要有限数值，收到「\(s.prefix(48))」。") }
        return n
    }
}

struct ChartOptions: Decodable {
    typealias V = ChartValue
    typealias Map = [String:V]
    let kind: String
    let options: Map
    let hasData, structured: Bool
    static let types = "line column bar scatter table heatmap area interval pie donut box timeline confusion histogram paired"
    private static let format = "number percent pp fraction"
    private func column(_ v:V) throws -> V {
        var dict = try v.entries("formats","unit digits format best numerator denominator undefinedWhenZero")
        for (k,x) in dict {
            switch k {
            case "format": _ = try x.choice(k,Self.format)
            case "digits": dict[k] = try x.digits()
            case "best": _ = try x.choice(k,"min max")
            default: _ = try x.text(k)
            }
        }
        let a = dict["numerator"]?.string, b = dict["denominator"]?.string
        if (a == nil) != (b == nil) || (a == nil && dict["format"]?.string == "fraction") || (a != nil && a == b) {
            throw LayoutFailure("分数需要两个不同的 numerator、denominator 字段。")
        }
        return .map(dict)
    }
    private func interval(_ v:V) throws -> V {
        let d = try v.entries("interval","low high kind unit label style")
        let low = try (d["low"] ?? .null).text("interval.low"), high = try (d["high"] ?? .null).text("interval.high")
        guard low != high else { throw LayoutFailure("上下界需分别指定 low 和 high 列。") }
        _ = try (d["kind"] ?? .null).choice("interval.kind","ci sd range bounds se")
        _ = try d["style"]?.choice("interval.style","bars band")
        for k in ["label","unit"] { _ = try d[k]?.text("interval."+k) }
        return v
    }
    private func spans(_ v:V, _ key:String) throws -> V {
        let phase = key == "phases"
        guard case .list(let a) = v, (1...12).contains(a.count) else {
            throw LayoutFailure(phase ? "phases 需要 1 至 12 个阶段。" : "markers 需要 1 至 12 条参考线。")
        }
        var last = -Double.infinity
        return .list(try a.map { item in
            var d = try item.entries(key,phase ? "from to label" : "x y label")
            _ = try d["label"]?.text(key+".label",80)
            if phase {
                let start = try (d["from"] ?? .null).value("阶段起点"), end = try (d["to"] ?? .null).value("阶段终点")
                guard start < end else { throw LayoutFailure("每个阶段的起点须早于终点。") }
                guard start >= last else { throw LayoutFailure("请按时间顺序提供阶段，阶段之间不能重叠。") }
                last = end
                d["from"] = .number(start)
                d["to"] = .number(end)
            } else {
                guard (d["x"] == nil) != (d["y"] == nil) else { throw LayoutFailure("每条标记线只指定 x 或 y。") }
                let k = d["x"] == nil ? "y" : "x"
                d[k] = .number(try (d[k] ?? .null).value(k))
            }
            return .map(d)
        })
    }
    func validate() throws -> Map {
        guard kind.isEmpty || options["type"] == nil else { throw LayoutFailure("请只在围栏或 type 中指定一次图表类型。") }
        return try validate(options,fallback:kind,panel:false)
    }
    private func checkBindings(_ out:Map) throws {
        let type = out["type"]?.string ?? ""
        if !["line","area","scatter"].contains(type) {
            if out["xFormat"] != nil || out["xDigits"] != nil || out["xRange"] != nil {
                throw LayoutFailure("xRange、xDigits 和 xFormat 只能应用于折线、散点或面积图的数值横轴。")
            }
            if out["phases"] != nil { throw LayoutFailure("phases 适用于折线、面积和散点图的数值横轴。") }
        }
        if out["size"] != nil && type != "scatter" { throw LayoutFailure("size 适用于散点图。") }
    }
    private func validate(_ spec:Map, fallback:String, panel:Bool) throws -> Map {
        var out = spec
        let type = try (spec["type"] ?? .text(fallback)).choice("图表类型",Self.types)
        out["type"] = .text(type)
        for (k,v) in spec {
            switch k {
            case "type": break
            case "source":
                let path = try v.text(k,1024)
                let parts = path.components(separatedBy:"/")
                guard path.hasPattern(#"(?i)\.(csv|tsv|json|jsonl)$"#), !path.hasPattern(#"[:\\\x00-\x1f]"#),
                      parts.allSatisfy({ !$0.isEmpty && ($0 == "." || !$0.hasPrefix(".")) }) else {
                    throw LayoutFailure("请使用文档目录内的 CSV、TSV、JSON 或 JSONL 文件相对路径。")
                }
            case "title","caption","xLabel","yLabel","x","series","path","unit","size": _ = try v.text(k)
            case "columns","y","details": out[k] = try v.fields(k)
            case "names","where":
                guard case .map(let m) = v else { throw LayoutFailure(k+" 需要键值对。") }
                for item in m.values { _ = try item.text(k) }
            case "digits","xDigits": out[k] = try v.digits()
            case "xFormat": _ = try v.choice(k,"number percent pp")
            case "values","sharedLegend","stacked": out[k] = .flag(try v.choice(k,"true false") == "true")
            case "xScale": _ = try v.choice(k,"linear category log")
            case "scale": _ = try v.choice(k,"linear log")
            case "format": _ = try v.choice(k,Self.format)
            case "view": _ = try v.choice(k,"chart table both")
            case "palette":
                if type == "table" { throw LayoutFailure("palette 只用于图形，请移除独立表格的配色选项。") }
                // Read old preview documents without changing their Markdown.
                if let name = v.string, ["auto","original","academic","morandi","morandi-vivid","google"].contains(name) {
                    out[k] = .text("sea-salt-coral")
                } else {
                    _ = try v.choice(k,"sea-salt-coral blue-pink")
                }
            case "order": _ = try v.choice(k,"x input")
            case "interval": out[k] = try interval(v)
            case "phases","markers": out[k] = try spans(v,k)
            case "formats": out[k] = .map(try v.entries(k).mapValues(column))
            case "groups": out[k] = .map(try v.entries(k).mapValues { try $0.fields(k) })
            case "lines": for x in try v.entries(k).values { _ = try x.choice(k,"faint solid dashed dotted") }
            case "panels":
                guard !panel, case .list(let children) = v, (2...8).contains(children.count) else {
                    throw LayoutFailure("panels 需要 2 至 8 个并列子图。")
                }
                let keys = "type title x y series where range xScale xRange xFormat xDigits scale order xLabel yLabel names unit format digits lines interval stacked markers details values size phases"
                out[k] = .list(try children.map {
                    .map(try validate($0.entries(k,keys),fallback:type,panel:true))
                })
            case "range","xRange":
                guard case .list(let r) = v, r.count == 2 else { throw LayoutFailure("请用 \(k): [下限, 上限] 指定坐标范围。") }
                let low = try r[0].value(k), high = try r[1].value(k)
                guard low < high else { throw LayoutFailure(k+" 下限须小于上限。") }
                out[k] = .list([.number(low),.number(high)])
            default: throw LayoutFailure("未知图表选项「\(k)」。")
            }
        }
        if case .list(let children) = out["panels"] {
            for case .map(let child) in children {
                try checkBindings(out.merging(child) { _,new in new })
                if case .map(let parent) = out["where"], case .map(let filters) = child["where"] {
                    for (key,value) in filters {
                        if let old = parent[key]?.string, let new = value.string, !old.utf8.elementsEqual(new.utf8) {
                            throw LayoutFailure("子图筛选条件与上级 where.\(key) 冲突。")
                        }
                    }
                }
            }
        } else {
            try checkBindings(out)
            if out["sharedLegend"] != nil { throw LayoutFailure("sharedLegend 需要 panels。") }
        }
        if panel && type == "table" { throw LayoutFailure("子图请指定图形类型，完整表格可用 view: both。") }
        if type == "table" && ["range","xScale","scale","interval","markers","lines","stacked","order"].contains(where: {
            if case .flag(false) = out[$0] { return false }
            return out[$0] != nil
        }) {
            throw LayoutFailure("数据表不使用图形坐标轴、参考线或区间标记。")
        }
        if panel { return out }
        if type == "table" && (out["panels"] != nil || (out["view"]?.string ?? "table") != "table") {
            throw LayoutFailure("请在具体图形的配置中使用 panels 或 view: both。")
        }
        if (out["source"] != nil) == hasData { throw LayoutFailure("请提供 data 或 source 中的一项。") }
        if out["path"] != nil && !structured && out["source"]?.string?.lowercased().hasSuffix(".json") != true {
            throw LayoutFailure("path 适用于 JSON 对象。")
        }
        return out
    }
}
