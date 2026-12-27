import Foundation

/// Resolve field bindings, chart constraints and row selections together.
/// Send back indices rather than serializing large data sets a second time.
struct ChartSelection: Decodable {
    struct Specification: Decodable {
        struct Interval: Decodable { let low, high: String; let style,unit: String? }
        struct Format: Codable {
            var numerator,denominator,undefinedWhenZero,format,unit,best:String?
            var digits:Int?
            var measure,inferred:Bool?
        }
        let format,unit,xFormat:String?
        let digits,xDigits:Int?
        let markers:Bool?
        func bindings(_ keys:[String], _ fields:[String]) -> [String:Format] {
            var resolved = [String:Format]()
            let matrix = ["confusion","heatmap","histogram"].contains(type)
            for key in keys {
                let identifier = type == "table" && (key.hasPattern(#"(?i)(?:^|[ _.-])(?:id|uid|uuid|index|code|key|label|class|group|category|name|step|epoch|seed|run)$|(?:编号|序号|标识|名称|类别|分类|标签|代码|分组|组别|种子)$"#) || key.hasSuffix("Id") || key.hasSuffix("ID"))
                let bound = interval?.low == key || interval?.high == key
                var f = formats?[key] ?? Format()
                f.measure = !identifier && (matrix ? fields.dropFirst().first == key : fields.contains(key))
                if type == "table" && formats?[key] == nil { f.inferred = true }
                if key == (x ?? keys.first), xFormat != nil || xDigits != nil {
                    f.format = f.format ?? xFormat
                    f.digits = f.digits ?? xDigits
                } else if bound || f.measure == true {
                    let metric = bound && fields.count == 1 ? formats?[fields[0]] : nil
                    let mode = metric?.format ?? format
                    if !bound || mode != "fraction" { f.format = f.format ?? mode }
                    f.digits = f.digits ?? metric?.digits ?? digits
                    f.unit = f.unit ?? (bound ? interval?.unit : nil) ?? metric?.unit ?? unit
                }
                resolved[key] = f
            }
            return resolved
        }
        let type: String
        let x, series, size, scale, xScale, order: String?
        let y, details, columns: [String]?
        let formats: [String:Format]?
        let interval: Interval?
        let stacked: Bool?
        let axes, lines, graph: Bool
        let filters: [String:String]
    }
    struct Selection: Encodable {
        let fields, chosen: [String]
        var indices: [Int]?
        var bindings:[String:Specification.Format]?
        var tableKeys:[String]?
    }
    let keys: [String]
    let columns: [String:[String?]]
    let specs: [Specification]
    let rowCount:Int?
    func select() throws -> [Selection] {
        guard let first = keys.first else { throw LayoutFailure("请先指定数据列。") }
        return try specs.map { o in
            let x = o.x ?? first
            var skip = Set([x]+(o.details ?? []))
            for key in [o.series,o.size,o.interval?.low,o.interval?.high].compactMap({$0}) { skip.insert(key) }
            for f in (o.formats ?? [:]).values {
                for key in [f.numerator,f.denominator,f.undefinedWhenZero].compactMap({$0}) { skip.insert(key) }
            }
            let fields = o.y ?? keys.filter { !skip.contains($0) }
            if o.graph && ["scatter","line","area","pie","donut","bar","column","interval"].contains(o.type) {
                let sector = o.type == "pie" || o.type == "donut"
                let bars = o.type == "bar" || o.type == "column", area = o.type == "area"
                let line = o.type == "line" || area
                if sector && o.axes { throw LayoutFailure("饼图与环形图使用一列分类和一列数值，请移除坐标轴和分组选项。") }
                if bars && (o.scale == "log" || (o.xScale != nil && o.xScale != "category")) {
                    throw LayoutFailure("柱形图与条形图按分类排列，数值轴需使用包含零的线性刻度。")
                }
                if o.type == "scatter" && o.xScale == "category" { throw LayoutFailure("散点图需要数值横轴。") }
                if o.type == "interval" && (o.interval == nil || o.xScale != nil || o.interval?.style == "band") {
                    throw LayoutFailure("点区间图请用 interval 指定上下界，数值轴由 scale 和 range 控制。")
                }
                if o.interval?.style == "band" && o.type != "line" { throw LayoutFailure("连续区间带适用于折线图。") }
                if o.stacked == true && !bars && !area { throw LayoutFailure("stacked 适用于柱状、条形或面积图。") }
                if o.interval != nil && (o.stacked == true || area) { throw LayoutFailure("请在非堆叠图上标记区间。") }
                if area && o.scale == "log" { throw LayoutFailure("面积图需要零基线，请使用线性轴。") }
                if o.lines && !line { throw LayoutFailure("lines 只用于折线和面积图。") }
                if o.order != nil && !line && o.type != "scatter" { throw LayoutFailure("order 适用于轨迹或散点的横轴，分类轴沿用输入顺序。") }
                let limit = o.type == "scatter" ? 9 : 8
                if fields.isEmpty || fields.count > limit { throw LayoutFailure("请用 y 指定 1 至 \(limit) 个数值列。") }
                if let size = o.size, o.type != "scatter" || size == x || size == o.series || fields.contains(size) {
                    throw LayoutFailure("请用独立的数值列指定散点面积 size。")
                }
                if (sector || o.interval != nil) && fields.count != 1 { throw LayoutFailure("扇区和区间图只使用一个数值字段，多个组请用 series。") }
                if let interval = o.interval, fields.contains(interval.low) || fields.contains(interval.high) {
                    throw LayoutFailure("区间的上下界与中心值需要三个不同的字段。")
                }
                if fields.contains(x) || o.series == x || o.series.map(fields.contains) == true {
                    throw LayoutFailure("x、y 和 series 应分别使用不同的列。")
                }
            }
            var selected = Set(o.columns ?? [])
            if o.type == "table" {
                if o.columns == nil { selected.formUnion(keys) }
            } else {
                selected.formUnion(fields)
                selected.formUnion(o.details ?? [])
                selected.formUnion([x,o.series,o.size,o.interval?.low,o.interval?.high].compactMap { $0 })
            }
            selected.formUnion(o.filters.keys)
            for (key,format) in o.formats ?? [:] where selected.contains(key) {
                selected.formUnion([format.numerator,format.denominator,format.undefinedWhenZero].compactMap { $0 })
            }
            for key in selected.union((o.formats ?? [:]).keys) where !keys.contains(key) {
                throw LayoutFailure("找不到列「\(key)」。可用列为 \(keys.joined(separator:"、").prefix(160))。")
            }
            var result = Selection(fields:fields,chosen:keys.filter(selected.contains))
            for (key,value) in o.filters {
                guard let cells = columns[key] else { throw LayoutFailure("缺少筛选列「\(key)」。") }
                let candidates = result.indices ?? Array(cells.indices)
                result.indices = candidates.filter { $0 < cells.count && cells[$0]?.utf8.elementsEqual(value.utf8) == true }
            }
            if result.indices?.isEmpty == true { throw LayoutFailure("没有符合 where 条件的数据。") }
            let bindings = o.bindings(keys,fields)
            if rowCount != nil {
                result.bindings = bindings
                var visible = [x] + [o.series,o.size].compactMap { $0 } + fields
                visible += [o.interval?.low,o.interval?.high].compactMap { $0 } + (o.details ?? [])
                var seen = Set<String>()
                result.tableKeys = o.columns ?? (o.type == "table" ? keys : visible.filter { seen.insert($0).inserted })
            }
            if o.graph && ["heatmap","confusion","histogram","timeline","box","paired"].contains(o.type) {
                let heat = o.type == "heatmap" || o.type == "confusion", bins = o.type == "histogram", time = o.type == "timeline"
                if o.series != nil && !time { throw LayoutFailure("此图形使用固定字段，请移除 series 或用 where 分别筛选。") }
                if o.interval != nil || o.stacked == true || o.markers == true || o.lines || o.order != nil {
                    throw LayoutFailure("此图形不支持 interval、stacked、markers、lines 和 order。")
                }
                if let axis = o.xScale, axis != (time || bins ? "linear" : "category") {
                    throw LayoutFailure(time || bins ? "时间线和直方图需要线性横轴。" : "请使用分类轴，数值轴用 scale 指定。")
                }
                if (heat || time || bins) && o.scale == "log" { throw LayoutFailure("此图形需要线性刻度。") }
                if fields.count != (o.type == "box" ? 5 : 2) {
                    let hint = heat ? "行类别, 数值" : bins ? "箱右界, 高度" : o.type == "box" ? "下须, Q1, 中位数, Q3, 上须" : time ? "起点, 终点" : "基线, 方法"
                    throw LayoutFailure("请用 y: [\(hint)] 依次指定字段。")
                }
                if fields.contains(x) || o.series == x || o.series.map(fields.contains) == true {
                    throw LayoutFailure("请为 x、y 和 series 选择不同的字段。")
                }
                let limit = heat ? 576 : bins ? 512 : 32
                if (result.indices?.count ?? rowCount ?? 0) > limit { throw LayoutFailure("此图形最多绘制 \(limit) 行，请用 where 筛选。") }
                let metrics = (heat || bins ? [fields[1]] : fields).compactMap { bindings[$0] }
                let units = Set(([o.unit]+metrics.map(\.unit)).compactMap { $0 })
                let formats = Set(metrics.map { ["pp","percent"].contains($0.format ?? "") ? $0.format ?? "" : "number" })
                if units.count > 1 || formats.count > 1 { throw LayoutFailure("同一坐标轴上的数据需要统一的数值格式和单位。") }
            }
            return result
        }
    }
}

// Resolve ratios on the filtered rows once, including points that are
// only inspected later via a tooltip or the paged data table.
struct ChartMetrics: Decodable {
    let formats: [String:ChartSelection.Specification.Format]
    let columns: [String:[String?]]

    func plan() throws -> [String:[String?]] {
        var labels = [String:[String?]]()
        for key in formats.keys.sorted() {
            guard let rule = formats[key], let values = columns[key] else { throw PageSolver.Failure.invalid }
            if rule.inferred == true && values.contains(where: { cell in
                guard let value = cell?.stripped, value != "N/A" else { return false }
                return !ResearchTable.isDecimal(value)
            }) { continue }
            if rule.undefinedWhenZero == key { throw LayoutFailure("无定义条件不能引用指标自身。") }
            func column(_ name:String?) throws -> [String?]? {
                guard let name else { return nil }
                guard let cells = columns[name], cells.count == values.count else {
                    throw LayoutFailure("请检查「\(key)」引用的列「\(name)」。")
                }
                return cells
            }
            guard (0...9).contains(rule.digits ?? 0) else { throw PageSolver.Failure.invalid }
            let condition = try column(rule.undefinedWhenZero)
            let top = try column(rule.numerator), bottom = try column(rule.denominator)
            labels[key] = try values.enumerated().map { i, value -> String? in
                let prefix = "第 \(i+1) 行"
                if let field = rule.undefinedWhenZero, let raw = condition?[i], raw != "N/A",
                   try ChartValue.text(raw).value(prefix+field) == 0 {
                    guard value == nil || value == "N/A" else {
                        throw LayoutFailure("\(prefix)「\(field)」为零，但「\(key)」有实测值，请核对无定义条件。")
                    }
                    return "N/A"
                }
                guard let value, value.stripped != "N/A" else { return nil }
                let measured = try ChartValue.text(value).value(prefix+"「\(key)」")
                let percent = rule.format == "percent", pp = rule.format == "pp"
                func display(_ fraction:String?) throws -> String {
                    var label = value
                    if rule.format == "fraction" {
                        guard let fraction else { throw LayoutFailure("「\(key)」需提供同一行的 numerator 和 denominator 两个不同字段。") }
                        label = fraction
                    } else if percent || pp || rule.digits != nil {
                        guard !(percent || pp) || (measured * 100).isFinite else { throw LayoutFailure("数值超出显示范围。") }
                        label = ChartNumber(value.stripped).text(percent:percent || pp,fixed:rule.digits)
                        label += percent ? "%" : pp ? " pp" : ""
                    }
                    if let unit = rule.unit, !(percent && unit == "%" || pp && unit == "pp") {
                        label += (unit == "%" ? "" : " ")+unit
                    }
                    return label
                }
                guard let a = rule.numerator, let b = rule.denominator else { return try display(nil) }
                func read(_ cell:String?, _ field:String) throws -> (String,Double) {
                    guard let text = cell?.stripped, !text.isEmpty, text != "N/A" else {
                        throw LayoutFailure("\(prefix)「\(key)」的分数字段「\(field)」缺少数值。")
                    }
                    return (text,try ChartValue.text(text).value(prefix+"「\(field)」"))
                }
                let (left,n) = try read(top?[i],a), (right,d) = try read(bottom?[i],b)
                guard d != 0 else { throw LayoutFailure("\(prefix)「\(key)」的分母「\(b)」不能为零。") }
                let ratio = n/d
                guard ratio.isFinite, ratio != 0 || n == 0,
                      abs(measured-ratio) <= 1e-12 * max(abs(measured),abs(ratio)) else {
                    throw LayoutFailure("\(prefix)「\(key)」原值 \(value) 与 \(a)/\(b)（\(left)/\(right)）不一致。")
                }
                return try display(left+"/"+right)
            }
        }
        return labels
    }
}

struct ResearchTable: Decodable {
    private static let decimal = try! NSRegularExpression(pattern:#"^[+-]?(?!0\d|\d{16,}$)(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$"#)
    static func isDecimal(_ value:String) -> Bool {
        decimal.firstMatch(in:value,range:NSRange(location:0,length:value.utf16.count)) != nil
    }
    let columns: [String]
    let groups: [String:[String]]
    let values: [[String?]]
    let best: [String?]
    struct Panel: Decodable {
        let type:String
        let x,series,size,xFormat:String?
        let xDigits:Int?
        let y:[String]?
        let interval:ChartSelection.Specification.Interval?
        let filters:[String:String]
        let bindings:[String:ChartSelection.Specification.Format]?
        func owns(_ key:String) -> Bool {
            [x,series,size,interval?.low,interval?.high].contains(key) || y?.contains(key) == true
        }
        func category(_ key:String) -> Bool {
            series == key || (key == x && xFormat == nil && xDigits == nil) ||
                (["heatmap","confusion"].contains(type) && y?.first == key)
        }
    }
    let panels:[Panel]?
    let first:String?
    let firstIsMeasure:Bool?
    struct Column: Encodable {
        let numeric:Bool
        let best:Double?
        let group:String?
        var owners:[Int]?
        var category,conflict:Bool?
    }
    func projection() throws -> [Column] {
        guard columns.count == values.count, best.count == values.count else { throw PageSolver.Failure.invalid }
        var headers = [String:String]()
        for (name,keys) in groups {
            guard let key = keys.first, let i = columns.firstIndex(of: key),
                  columns.dropFirst(i).starts(with:keys) else { throw LayoutFailure("表头组「\(name)」须按显示顺序指定连续列，请检查 columns。") }
            for key in keys {
                if headers[key] != nil { throw LayoutFailure("「\(key)」只能属于一个表头组。") }
                headers[key] = name
            }
        }
        let filters = Set((panels ?? []).flatMap { $0.filters.keys })
        return try values.enumerated().map { i, cells in
            var measured = false, numeric = true, selected: Double?
            for (row,cell) in cells.enumerated() {
                guard let raw = cell else { continue }
                let value = raw.stripped
                if value == "N/A" { continue }
                measured = true
                if numeric && !Self.isDecimal(value) { numeric = false }
                if let direction = best[i] {
                    let n = try ChartValue.text(value).value("第 \(row+1) 行「\(columns[i])」")
                    if let current = selected { selected = direction == "max" ? max(n,current) : min(n,current) }
                    else { selected = n }
                }
            }
            let key = columns[i]
            guard let panels, !panels.isEmpty else {
                return Column(numeric:measured && numeric,best:selected,group:headers[key])
            }
            let owners = panels.indices.filter { panels[$0].owns(key) }
            let source = panels[owners.first ?? 0]
            let format = source.bindings?[key]
            let conflict = owners.dropFirst().contains { index in
                let other = panels[index].bindings?[key]
                return (format?.format ?? "number") != (other?.format ?? "number") ||
                    format?.unit != other?.unit || format?.digits != other?.digits
            }
            let metric = key != first || firstIsMeasure == true || owners.contains { i in
                let p = panels[i]
                return p.bindings?[key]?.measure == true || p.interval?.low == key || p.interval?.high == key
            }
            return Column(numeric:measured && numeric && metric,best:selected,group:headers[key],
                          owners:owners,category:filters.contains(key) || source.category(key),conflict:conflict)
        }
    }
}
