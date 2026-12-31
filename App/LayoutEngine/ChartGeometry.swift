import Foundation

struct ChartLabels: Decodable {
    struct Item: Decodable { let x, width: Double; let y, end: Double? }
    struct Placement: Encodable {
        let index: Int
        let x: Double
        var lane: Int?
    }
    struct Layout: Encodable {
        var items = [Placement]()
        var height = 0
    }
    let kind: String
    let left, right: Double
    let items: [Item]
    func plan() throws -> Layout {
        var plan = Layout(), lanes = [Double](), occupied = [(Double,Double,Double)]()
        var last = -Double.infinity
        func center(_ x:Double, _ w:Double) -> Double { max(left+w/2,min(right-w/2,x)) }
        let limit = items.last.map { center($0.x,$0.width)-$0.width/2-10 } ?? right
        for (i,item) in items.enumerated() {
            let w = item.width
            let x = center(item.end.map { ($0+item.x)/2 } ?? item.x,w)
            var placement = Placement(index:i,x:x)
            switch kind {
            case "phases":
                guard let end = item.end, end-item.x >= 0.5 else { throw LayoutFailure("阶段在当前宽度下无法辨识，请按范围分图。") }
                guard w <= right-left else { throw LayoutFailure("阶段名称超出绘图区，请缩短 label。") }
                if w > 0 {
                    let lane = lanes.firstIndex { x-w/2 >= $0+8 } ?? lanes.count
                    if lane == lanes.count { lanes.append(0) }
                    lanes[lane] = x+w/2
                    placement.lane = lane
                }
            case "values":
                guard let y = item.y, w <= right-left else { throw LayoutFailure("数值过长，请用 digits 指定显示的小数位数。") }
                if occupied.count > 100 || occupied.contains(where: { abs(y-$0.2)<16 && x+w/2+4 > $0.0 && x-w/2 < $0.1 }) {
                    throw LayoutFailure("数值标签会重叠，请关闭 values 或减少数据点。")
                }
                occupied.append((x-w/2,x+w/2,y))
            default:
                if x+w/2 > right+1 { throw LayoutFailure("横轴标签过长，请使用短名称或条形图。") }
                if x-w/2 < last+10 || i+1 < items.count && x+w/2 > limit { continue }
                last = x+w/2
            }
            plan.items.append(placement)
        }
        plan.height = lanes.count * 17
        return plan
    }
}

struct ChartRows: Decodable {
    let pdf, values: Bool
    let lanes: Int
    let rows: [[Int]]
    struct Row: Encodable { let start, end, y: Double; let caption: Double? }
    func plan() throws -> [Row] {
        guard (0...50000).contains(lanes) else { throw PageSolver.Failure.invalid }
        let pitch = pdf ? min(32,(750-23*lanes)/max(1,rows.count)) : 34
        var bottom = 3.0
        return try rows.map { row in
            guard row.count == 2, row.allSatisfy({ (0...256).contains($0) }) else { throw PageSolver.Failure.invalid }
            var caption: Double?
            if row[0] > 0 {
                let height = Double(row[0]*15+8)
                caption = bottom + height/2
                bottom += height
            }
            let start = bottom, h = Double(max(pitch,row[1]*15+8,values ? 31 : 0))
            bottom += h
            return Row(start:start,end:bottom,y:start+h/2,caption:caption)
        }
    }
}

// Keep discontinuities and skipped observations distinct. Return runs of
// source indices for the SVG painter, preserving the original drawing order.
struct ChartTrace: Decodable {
    struct Series: Decodable { let color: Int; let states: [Int] }
    struct Trace: Encodable {
        var runs = [[Int]](), bands = [[Int]](), dots = [Int](), marks = [Int]()
    }
    let area, scatter: Bool
    let series: [Series]
    func plan() -> [Trace] {
        series.map { s in
            var trace = Trace(), line = [Int](), band = [Int]()
            let count = s.states.count, interval = max(1,(count+5)/6)
            let phase = Int((Double(s.color)*0.382).truncatingRemainder(dividingBy:1) * Double(interval))
            func flushLine() {
                if line.isEmpty { return }
                if !scatter {
                    trace.runs.append(line)
                    if count > 28 && line.count == 1 { trace.dots.append(line[0]) }
                }
                line = []
            }
            func flushBand() {
                if band.count > 1 || (!area && !band.isEmpty) { trace.bands.append(band) }
                band = []
            }
            for (i,state) in s.states.enumerated() where state >= 0 {
                if state == 0 { flushLine(); flushBand(); continue }
                line.append(i)
                if area || state == 2 { band.append(i) } else { flushBand() }
                if scatter || count <= 28 { trace.dots.append(i) }
                if i % interval == phase { trace.marks.append(i) }
            }
            flushLine()
            flushBand()
            return trace
        }
    }
}

// Store projected coordinates only, local to this editor. After eviction
// WebKit sends one fresh snapshot on the next pointer movement.
struct ChartPointer: Decodable {
    struct Geometry: Decodable {
        let xs: [Double]
        let ys: [[Double]]
        let scatter: Bool
        let radii: [Double]?
    }
    struct Hit: Encodable { let index: Int; var close = [Int]() }
    struct Index {
        let data: Geometry
        let order: [Int]
        init(_ data:Geometry) throws {
            guard data.xs.count == data.ys.count, data.radii == nil || data.xs.count == data.radii?.count else {
                throw PageSolver.Failure.invalid
            }
            self.data = data
            order = data.xs.indices.sorted { data.xs[$0] < data.xs[$1] }
        }
        func hit(x:Double,y:Double) -> Hit {
            func lower(_ x:Double) -> Int {
                var a = 0, b = order.count
                while a < b {
                    let k = (a+b)/2
                    if data.xs[order[k]] < x { a = k+1 } else { b = k }
                }
                return a
            }
            func square(_ n:Double) -> Double { n*n }
            var right = lower(x), left = right-1
            var best = Double.infinity, nearestY = Double.infinity, index = -1
            while left >= 0 || right < order.count {
                let l = left >= 0 ? x-data.xs[order[left]] : .infinity
                let r = right < order.count ? data.xs[order[right]]-x : .infinity
                let dx = square(min(l,r))
                if dx > best { break }
                let i:Int
                if right == order.count || (left >= 0 && l <= r) { i = order[left]; left -= 1 }
                else { i = order[right]; right += 1 }
                let dy = data.ys[i].reduce(Double.infinity) { min($0,square($1-y)) }
                let d = data.scatter ? dx+dy : dx
                if d < best || (d == best && dy < nearestY) { best = d; nearestY = dy; index = i }
            }
            var result = Hit(index:index)
            guard data.scatter, index >= 0, !data.ys[index].isEmpty else { return result }
            let center = data.xs[index], distance = (data.radii?[index] ?? 0)+9
            for j in order.dropFirst(lower(center-distance)) where j != index {
                let dx = data.xs[j]-center
                if dx > distance { break }
                if data.ys[j].contains(where: { p in data.ys[index].contains { square(dx)+square(p-$0) <= square(distance) } }) {
                    result.close.append(j)
                    if result.close.count == 3 { break }
                }
            }
            return result
        }
    }
    let id: String
    let x, y: Double
    let geometry: Geometry?
}

struct PlotIndices {
    private var indices = [String:ChartPointer.Index](), recent = [String]()
    mutating func resolve(_ request:ChartPointer) throws -> ChartPointer.Hit? {
        if let geometry = request.geometry { indices[request.id] = try .init(geometry) }
        guard let index = indices[request.id] else { return nil }
        recent.removeAll { $0 == request.id }
        recent.append(request.id)
        if recent.count > 12 { indices.removeValue(forKey:recent.removeFirst()) }
        return index.hit(x:request.x,y:request.y)
    }
}

/// WebKit measures the actual font. Swift chooses line breaks only at
/// grapheme boundaries, so combining marks and emoji stay intact.
struct ChartWrapping:Decodable {
    struct Item:Decodable {
        let text:String
        let width:Double
        let prefixes:[Double]?
    }
    struct Part:Encodable { let line:String; var rest:String? }
    let items:[Item], room:Double, row:Int
    func plan() throws -> [Part] {
        let error = LayoutFailure("分类名放不下，请用 names 缩短显示名称。")
        return try items.map { item in
            let text = item.text
            guard text.utf16.count <= 256 else { throw error }
            if item.width <= room { return Part(line:text) }
            guard row < 4, let widths = item.prefixes, widths.count == text.unicodeScalars.count else { throw error }
            var offset = 0, end = text.startIndex
            for ch in text {
                offset += ch.unicodeScalars.count
                if widths[offset-1] > room { break }
                end = text.index(after:end)
            }
            guard end > text.startIndex && end < text.endIndex else { throw error }
            // Keep a sample number together when it fits on the next line.
            if text[end].isNumber {
                var start = end
                while start > text.startIndex && text[text.index(before:start)].isNumber {
                    start = text.index(before:start)
                }
                if start > text.startIndex && start < end &&
                    item.width - widths[text[..<start].unicodeScalars.count-1] <= room {
                    end = start
                }
            }
            return Part(line:String(text[..<end]),rest:String(text[end...]))
        }
    }
}
