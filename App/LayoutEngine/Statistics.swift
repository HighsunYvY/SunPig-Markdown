import Foundation

struct Statistics: Decodable {
    let kind: String
    let rows: [[Double?]]
    let x, y: [String]?
    let range: [Double]?
    let log: Bool?
    struct Result: Encodable {
        let low, high: Double
        let order: [Int]
        var xs, ys: [String]?
        var edges: [Double]?
    }
    func calculate() throws -> Result {
        let matrix = kind == "heatmap" || kind == "confusion"
        var order = Array(rows.indices)
        var values = rows.flatMap { $0.compactMap { $0 } }
        var edges: [Double]?, xs: [String]?, ys: [String]?
        switch kind {
        case "histogram":
            var bins = [(Double,Double,Double)]()
            for (i,row) in rows.enumerated() {
                guard row.count == 3, let a = row[0], let b = row[1], let h = row[2], a < b else {
                    throw LayoutFailure("第 \(i+1) 行的箱左界需要小于右界。")
                }
                guard h >= 0 else { throw LayoutFailure("第 \(i+1) 行的直方图高度不能为负。") }
                bins.append((a,b,h))
            }
            order.sort { bins[$0].0 < bins[$1].0 }
            var ticks = [Double]()
            for i in order {
                let (a,b,_) = bins[i]
                if let last = ticks.last, last > a { throw LayoutFailure("第 \(i+1) 行的分箱与前一个区间重叠。") }
                if ticks.last != a { ticks.append(a) }
                ticks.append(b)
            }
            edges = ticks
            values = [0] + bins.map { $0.2 }
        case "box":
            for (i,row) in rows.enumerated() {
                let stats = row.compactMap { $0 }
                if stats.count != 5 || !zip(stats,stats.dropFirst()).allSatisfy({ $0 <= $1 }) {
                    throw LayoutFailure("第 \(i+1) 行需要满足下须 ≤ Q1 ≤ 中位数 ≤ Q3 ≤ 上须。")
                }
            }
        case "heatmap","confusion":
            guard let x, let y, x.count == rows.count, y.count == rows.count else { throw PageSolver.Failure.invalid }
            func unique(_ labels:[String]) -> [String] {
                var keys = Set<String>()
                return labels.filter { keys.insert($0).inserted }
            }
            let vertical = unique(kind == "confusion" ? y+x : y)
            let horizontal = kind == "confusion" ? vertical : unique(x)
            guard horizontal.count <= 24 && vertical.count <= 24 else { throw LayoutFailure("矩阵每边最多 24 个类别，请用 where 筛选。") }
            xs = horizontal; ys = vertical
            var positions = Set<Int>(), slots = [Int]()
            for i in rows.indices {
                let slot = vertical.firstIndex(of:y[i])! * horizontal.count + horizontal.firstIndex(of:x[i])!
                if !positions.insert(slot).inserted { throw LayoutFailure("第 \(i+1) 行的矩阵位置重复，请先明确统计方式。") }
                slots.append(slot)
            }
            order.sort { slots[$0] < slots[$1] }
        case "timeline":
            for (i,row) in rows.enumerated() where row.count != 2 || (row[0] ?? 0) > (row[1] ?? 0) {
                throw LayoutFailure("第 \(i+1) 行事件终点早于起点。")
            }
        default: break
        }
        guard var lo = values.min(), var hi = values.max() else { throw LayoutFailure("没有可绘制的有效数值。") }
        if let range {
            guard range.count == 2, range[0] <= lo, range[1] >= hi else { throw LayoutFailure("range 会截断数据或零基线，请扩大范围。") }
            lo = range[0]; hi = range[1]
        }
        if kind == "confusion" {
            if lo < 0 { throw LayoutFailure("混淆矩阵的值和色标下限不能为负。") }
            if range == nil { lo = 0 }
        }
        if matrix && lo == hi { lo = min(0,lo); hi = max(0,hi) }
        if (matrix || kind == "histogram") && lo == 0 && hi == 0 { hi = 1 }
        if log == true && lo <= 0 { throw LayoutFailure("对数轴只能表示大于零的数值。") }
        if !(hi-lo).isFinite { throw LayoutFailure("数值范围过大，请调整单位。") }
        return Result(low:lo, high:hi, order:order, xs:xs, ys:ys, edges:edges)
    }
}
