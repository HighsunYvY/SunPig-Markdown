import Foundation

struct ChartAxis: Decodable {
    let min, max: Double
    let count: Int
    let exact, log: Bool
    struct Scale: Encodable {
        let low, high: Double
        let ticks: [Double]
    }
    func scale() throws -> Scale {
        guard (1...10000).contains(count), max >= min else { throw LayoutFailure("无法确定坐标范围。") }
        if log {
            guard min > 0 else { throw LayoutFailure("对数轴需要正数。") }
            let a = log10(min), b = log10(max), fixed = exact && a != b
            let lo = fixed ? a : floor(a), hi = fixed ? b : Swift.max(lo+1, ceil(b))
            let step = Swift.max(1, ((hi-lo)/Double(count)).rounded())
            var ticks = [Double]()
            for exponent in stride(from: floor(lo), through: hi, by: step) {
                for factor in hi-lo <= 2 ? [1.0,2,5] : [1.0] {
                    let n = factor * pow(10,exponent)
                    if n > 0 && n.isFinite && log10(n) >= lo && log10(n) <= hi { ticks.append(n) }
                }
            }
            return .init(low: lo, high: hi, ticks: ticks.count < 2 ? [min,max] : ticks)
        }
        let pad = min == max ? (min == 0 ? 1 : abs(min)*0.1) : 0
        let a = min-pad, b = max+pad
        let ideal = (b-a)/Double(count), base = pow(10,floor(log10(ideal)))
        let step = base * ([1.0,2,2.5,5,10].first { $0 * base >= ideal*0.999999 } ?? 10)
        guard step > 0, step.isFinite, abs(b/step) <= 1e15 else {
            throw LayoutFailure("坐标范围超出数值精度，请换用合适的单位。")
        }
        let lo = exact ? a : Swift.min(a,floor(a/step+1e-9)*step)
        let hi = exact ? b : Swift.max(b,ceil(b/step-1e-9)*step)
        guard (hi-lo).isFinite, hi > lo else { throw LayoutFailure("无法确定坐标范围。") }
        let first = ceil(lo/step-1e-9)
        var ticks = [Double]()
        for i in 0...count+2 {
            let n = (first+Double(i))*step
            if n > hi+step*1e-8 { break }
            ticks.append(n)
        }
        return Scale(low: lo, high: hi, ticks: ticks)
    }
}

struct ChartData: Decodable {
    private static let decimal = try! NSRegularExpression(pattern:#"^[+-]?(?!0\d)(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$"#)
    struct Row: Decodable {
        let x, group: String?
        let values: [Double?]
        let absent: [Int]
        let low, high: Double?
    }
    struct Series: Encodable {
        let field, color: Int
        let group: String?
        var name = "", line = ""
        var rows = [Int?]()
        var bases, ends: [Double]?
    }
    struct Sizes: Encodable {
        let values:[Double?], minimum:Int, maximum:Int
    }
    struct Model: Encodable {
        let labels: [String], xs: [Double]?, series: [Series]
        let min, max: Double
        let fractions: [Double]?
        var sizes:Sizes?
    }
    let type, xKey: String
    let sizeKey:String?
    let sizeValues:[String?]?
    let fields: [String], rows: [Row]
    let groupKey, order, xScale, scale: String?
    let interval, band: Bool
    let stacked: Bool?
    let markers: [Double]
    let range: [Double]?

    struct Phase: Decodable { let from, to: Double }
    let phases: [Phase]?
    let xRange, xMarkers: [Double]?
    let formattedX: Bool?
    let names, lines: [String:String]?
    let units, formats: [String]?

    private func validate(_ xs:[Double]?) throws {
        if let units, Set(units).count > 1 { throw LayoutFailure("同一坐标轴的数值及区间需要相同单位。请先换算，或分别使用子图。") }
        if let formats, Set(formats.map { ["percent","pp"].contains($0) ? $0 : "number" }).count > 1 {
            throw LayoutFailure("同一数值轴及区间请统一比例、百分点或数值格式。")
        }
        if scale == "log", let start = range?.first, start <= 0 { throw LayoutFailure("对数轴的下限须大于零。") }
        guard let xs, let lower = xs.min(), let upper = xs.max() else {
            if phases != nil { throw LayoutFailure("标记阶段需要数值横轴。") }
            if xRange != nil || formattedX == true { throw LayoutFailure("请为 xRange、xFormat 或 xDigits 选择数值横轴。") }
            if xMarkers?.isEmpty == false { throw LayoutFailure("阶段线 x 需要位于数值横轴范围内。") }
            return
        }
        let a = xRange?.first ?? lower, b = xRange?.last ?? upper
        if xScale == "log" && a <= 0 { throw LayoutFailure("对数横轴的范围必须为正数。") }
        if lower < a || upper > b { throw LayoutFailure("指定的 xRange 会截断数据，请扩大横轴范围。") }
        if phases?.contains(where: { $0.from < a || $0.to > b }) == true {
            throw LayoutFailure("阶段超出横轴范围，请核对起止位置或指定 xRange。")
        }
        if xMarkers?.contains(where: { $0 < a || $0 > b }) == true { throw LayoutFailure("阶段线 x 需要位于数值横轴范围内。") }
    }

    func model() throws -> Model {
        let area = type == "area", line = type == "line" || area, scatter = type == "scatter"
        let bars = type == "bar" || type == "column", dot = type == "interval"
        let sector = type == "pie" || type == "donut", limit = scatter ? 9 : 8
        guard !fields.isEmpty, fields.count <= limit, rows.count <= 50_000 else { throw LayoutFailure("图表数据量或字段数无效。") }
        let merge = (line && order != "input") || (groupKey != nil && (bars || dot))
        var groups = [String:Int](), labels = [String](), indices = [String:Int]()
        var sets = [Series]()
        if groupKey == nil { sets = fields.indices.map { .init(field:$0, color:$0, group:nil) } }
        for (i,row) in rows.enumerated() {
            guard row.values.count == fields.count else { throw LayoutFailure("图表字段数量不一致。") }
            if line && row.absent.count == fields.count && row.low == nil && row.high == nil { continue }
            guard let x = row.x, !x.stripped.isEmpty else {
                throw LayoutFailure("第 \(i+1) 行的「\(xKey)」为空。")
            }
            let group = row.group
            if let key = groupKey, (group ?? "").stripped.isEmpty {
                throw LayoutFailure("第 \(i+1) 行的「\(key)」为空。")
            }
            let j = merge ? indices[x] ?? labels.count : labels.count
            if j == labels.count {
                labels.append(x)
                if merge { indices[x] = j }
            }
            for field in fields.indices {
                if line && row.absent.contains(field) && !interval { continue }
                let k = sets.firstIndex { $0.field == field && $0.group == group } ?? sets.count
                if k == sets.count {
                    guard sets.count < limit else { throw LayoutFailure("数值系列超过 \(limit) 组，请用 where 筛选或拆成子图。") }
                    if let group, groups[group] == nil { groups[group] = groups.count }
                    let color = scatter ? k : group.flatMap { groups[$0] } ?? k
                    sets.append(.init(field:field, color:color, group:group))
                }
                if sets[k].rows.count <= j {
                    let count = j+1-sets[k].rows.count
                    sets[k].rows.append(contentsOf: repeatElement(nil,count:count))
                }
                if sets[k].rows[j] != nil {
                    throw LayoutFailure("第 \(i+1) 行重复出现「\(x) / \(group ?? fields[field])」。请用 series 区分，或用 order: input 保留逐行轨迹。")
                }
                sets[k].rows[j] = i
            }
        }
        guard !labels.isEmpty else { throw LayoutFailure("筛选后的记录没有所选指标。") }
        if sector && labels.count > 8 { throw LayoutFailure("扇区超过 8 个，请改用条形图或先分组。") }
        if (bars || dot) && (labels.count > (type == "column" ? 80 : 24) || labels.count*sets.count > 120) {
            throw LayoutFailure("分类或系列过多，请用 where 筛选数据或改用折线图。")
        }
        let auto = line && xScale == nil && labels.allSatisfy { value in
            let s = value.stripped
            return Self.decimal.firstMatch(in:s,range:NSRange(location:0,length:s.utf16.count)) != nil
        }
        let numeric = scatter || auto || (line && (xScale == "linear" || xScale == "log"))
        var orderIndices = Array(labels.indices), xs: [Double]?
        if numeric {
            let values = try labels.map { label -> Double in
                guard let n = Double(label.stripped), n.isFinite else {
                    throw LayoutFailure("「\(xKey)」需要有限数值。")
                }
                if xScale == "log" && n <= 0 { throw LayoutFailure("对数横轴只接受正数。") }
                return n
            }
            let sorted = (line && order != "input") || order == "x"
            if sorted { orderIndices.sort { values[$0] < values[$1] } }
            let coords = orderIndices.map { values[$0] }
            for (a,b) in zip(coords,coords.dropFirst()) {
                if sorted && line && a == b { throw LayoutFailure("折线图横坐标重复。请用 order: input 保留顺序或改用散点图。") }
                if a >= b && area { throw LayoutFailure("面积图需要严格递增的横坐标。") }
                if a >= b && band { throw LayoutFailure("连续区间带需要递增的横坐标。逐行轨迹可选 style: bars。") }
            }
            xs = coords
        } else if order == "x" { throw LayoutFailure("order: x 需要数值横轴。") }

        try validate(xs)
        if (bars || dot || sector) && Set(labels.map { names?[$0] ?? $0 }).count != labels.count {
            throw LayoutFailure("分类有重复，请用 series 区分不同组或用 where 筛选条件。")
        }
        let stack = stacked ?? area
        var lo = bars || area ? 0.0 : Double.infinity, hi = -lo
        var positive = [Double](repeating:0,count:stack ? labels.count : 0), negative = positive
        func include(_ value: Double) throws {
            if scale == "log" && value <= 0 { throw LayoutFailure("对数轴只能表示大于零的数值和区间。") }
            if sector && value < 0 { throw LayoutFailure("扇区数值不能为负。") }
            lo = min(lo,value); hi = max(hi,value)
        }
        var legends = Set<String>()
        for k in sets.indices {
            let source = sets[k].rows, field = sets[k].field
            let key = fields[field], group = sets[k].group
            var parts = [String]()
            if let group, !group.isEmpty { parts.append(names?[group] ?? group) }
            if group == nil || fields.count > 1 { parts.append(names?[key] ?? key) }
            let name = parts.joined(separator:" · ")
            guard legends.insert(name).inserted else { throw LayoutFailure("图例名称重复，请检查 names。") }
            sets[k].name = name
            sets[k].line = lines?[name] ?? lines?[key] ?? group.flatMap { lines?[$0] } ?? (k % 2 == 0 ? "solid" : "dashed")
            let selection = orderIndices.map { $0 < source.count ? source[$0] : nil }
            sets[k].rows = selection
            var bases = [Double](), ends = [Double](), present = false
            for (j,index) in selection.enumerated() {
                guard let index, let v = rows[index].values[field] else {
                    if stack { throw LayoutFailure("堆叠数据缺少分量，无法确定合计。请补充原始记录或使用分组图形。") }
                    if sector { throw LayoutFailure("扇区数据不能有空值。") }
                    if let index, rows[index].low != nil || rows[index].high != nil { throw LayoutFailure("区间需要有效的中心值。") }
                    continue
                }
                present = true
                if stack {
                    if area && v < 0 { throw LayoutFailure("堆叠面积图需要非负分量。") }
                    let base = v >= 0 ? positive[j] : negative[j], end = base+v
                    guard end.isFinite else { throw LayoutFailure("堆叠总值超出有效范围。") }
                    bases.append(base); ends.append(end)
                    if v >= 0 { positive[j] = end } else { negative[j] = end }
                    try include(end)
                } else { try include(v) }
                if rows[index].low != nil || rows[index].high != nil {
                    guard let a = rows[index].low, let b = rows[index].high, a <= v, v <= b else {
                        throw LayoutFailure("第 \(index+1) 行需要满足下界 ≤ 观测值 ≤ 上界。")
                    }
                    try include(a); try include(b)
                }
            }
            if !present { throw LayoutFailure("「\(fields[field])」没有可绘制的数值。") }
            if stack { sets[k].bases = bases; sets[k].ends = ends }
        }
        if sector && hi == 0 { throw LayoutFailure("扇区数值总和须大于零。") }
        for n in markers { try include(n) }
        if let range, range.count != 2 || lo < range[0] || hi > range[1] {
            throw LayoutFailure("指定的 range 会截断观测值、区间、参考线或零基线，请扩大范围。")
        }
        guard lo.isFinite && hi.isFinite else { throw LayoutFailure("没有有效的观测值。") }
        var fractions: [Double]?
        if sector, let first = sets.first {
            let values = first.rows.compactMap { i in i.flatMap { rows[$0].values[first.field] } }.map { $0/hi }
            let total = values.reduce(0,+)
            fractions = values.map { $0/total }
        }
        var result = Model(labels:orderIndices.map { labels[$0] }, xs:xs, series:sets, min:lo, max:hi, fractions:fractions)
        if let key = sizeKey, let raw = sizeValues {
            guard raw.count == rows.count else { throw PageSolver.Failure.invalid }
            var values = [Double?](), minimum:Int?, maximum:Int?
            var low = Double.infinity, high = -Double.infinity
            for i in result.labels.indices {
                guard let index = sets.lazy.compactMap({ series -> Int? in
                    guard let row = series.rows[i],rows[row].values[series.field] != nil else { return nil }
                    return row
                }).first else { values.append(nil); continue }
                guard let token = raw[index],token != "N/A" else { throw LayoutFailure("第 \(index+1) 行的散点缺少 size。") }
                let value = try ChartValue.text(token).value("第 \(index+1) 行「\(key)」")
                if value < 0 { throw LayoutFailure("散点面积需要非负数值。") }
                if value < low { low = value; minimum = index }
                if value > high { high = value; maximum = index }
                values.append(value)
            }
            if let minimum, let maximum { result.sizes = Sizes(values:values,minimum:minimum,maximum:maximum) }
        }
        return result
    }
}
