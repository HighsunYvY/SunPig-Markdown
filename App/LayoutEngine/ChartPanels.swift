import Foundation

struct ChartPanels: Decodable {
    struct Panel: Decodable {
        let type: String
        let min, max: Double?
        let xs: [Double]?
        let x, scale, xScale, xFormat: String?
        let range, xRange: Bool
        let units: [[String?]]?
        let y: [String]?
        let stacked: Bool?
        let legend: String?
        let identities: [String]?
        let size: String?
        let minimum, maximum: Double?
    }
    struct Plan: Encodable {
        var shared = false
        var xRange, range: [Double]?
        var colors = [[Int]]()
        var scales = [[Int]]()
    }
    let panels: [Panel]
    let shared: Bool?
    func plan() throws -> Plan {
        var plan = Plan()
        guard let first = panels.first, panels.count > 1 else { return plan }
        let eligible = panels.allSatisfy { $0.min != nil && $0.max != nil && !["pie","donut"].contains($0.type) }
        plan.shared = eligible && shared != false && panels.allSatisfy { $0.legend == first.legend }
        if shared == true && !plan.shared { throw LayoutFailure("共享图例需要相同的图形、系列、顺序及线型。可设置 sharedLegend: false。") }
        let scatter = panels.indices.filter { panels[$0].identities != nil }
        if scatter.count > 1 {
            var colors = [String:Int]()
            let indices = panels.map { panel in
                (panel.identities ?? []).map { id -> Int in
                    if let color = colors[id] { return color }
                    let color = colors.count
                    colors[id] = color
                    return color
                }
            }
            if colors.count <= 9 { plan.colors = indices }
            for i in scatter {
                guard let size = panels[i].size else { continue }
                let peers = scatter.filter { panels[$0].size == size && panels[$0].minimum != nil && panels[$0].maximum != nil }
                if let a = peers.min(by:{ panels[$0].minimum! < panels[$1].minimum! }),
                   let b = peers.min(by:{ panels[$0].maximum! > panels[$1].maximum! }) {
                    plan.scales.append([i,a,b])
                }
            }
        }
        guard eligible else { return plan }
        if panels.allSatisfy({ !$0.range && $0.type == first.type && $0.y == first.y &&
            $0.scale == first.scale && $0.stacked == first.stacked && $0.units == first.units }),
           let lo = panels.compactMap(\.min).min(), let hi = panels.compactMap(\.max).max(), lo < hi {
            let axis = try ChartAxis(min:lo,max:hi,count:5,exact:false,log:first.scale == "log").scale()
            plan.range = [min(lo,axis.ticks.min() ?? lo),max(hi,axis.ticks.max() ?? hi)]
        }
        if panels.allSatisfy({ $0.xs != nil && !$0.xRange && $0.x == first.x && $0.xScale == first.xScale && $0.xFormat == first.xFormat }),
           let lo = panels.compactMap({$0.xs?.min()}).min(), let hi = panels.compactMap({$0.xs?.max()}).max(), lo < hi {
            plan.xRange = [lo,hi]
        }
        return plan
    }
}

struct SectorPlan: Decodable {
    let width: Double
    let pie: Bool
    let fractions: [Double]
    let digits: Int?
    struct Sector: Encodable {
        let label:String
        let anchor:[Double]
        var path:String?
    }
    struct Layout: Encodable {
        let seam, size, inner: Double
        let stacked: Bool
        let sectors: [Sector]
    }
    func layout() throws -> Layout {
        guard fractions.allSatisfy({ $0 >= 0 && $0 <= 1 }), (0...9).contains(digits ?? 0) else { throw PageSolver.Failure.invalid }
        let seam = min(1.6,(fractions.filter { $0 > 0 }.min() ?? 1)*80)
        let size = min(216,floor(width * (width < 400 ? 0.72 : 0.4)))
        let center = size/2, radius = center-2, inner = pie ? 0 : radius*0.63
        guard radius > 0 else { throw LayoutFailure("图形区域过窄。") }
        func xy(_ a:Double,_ r:Double) -> [Double] { [center+sin(a)*r,center-cos(a)*r] }
        func point(_ a:Double,_ r:Double) -> String {
            let p = xy(a,r)
            return "\(p[0]),\(p[1])"
        }
        var angle = 0.0
        let sectors = fractions.map { fraction -> Sector in
            let start = angle
            angle += fraction * 2 * Double.pi
            let n = fraction*100
            let precision = digits ?? (abs(n.rounded()-n) <= max(1,n)*5e-10 ? 0 : 1)
            let unit = pow(10.0,-Double(precision))/100
            let small = fraction > 0 && fraction < unit/2, large = fraction < 1 && fraction > 1-unit/2
            let shown = small ? unit : large ? 1-unit : fraction
            let label = (small ? "<" : large ? ">" : "")+ChartNumber(String(shown)).text(percent:true,fixed:precision)+"%"
            var sector = Sector(label:label,anchor:xy((start+angle)/2,(radius+inner)/2))
            if fraction > 0 && fraction < 1 {
                let arc = fraction > 0.5 ? 1 : 0
                let outer = "M\(point(start,radius)) A\(radius),\(radius) 0 \(arc) 1 \(point(angle,radius))"
                let inside = pie ? "L\(center),\(center)" : "L\(point(angle,inner)) A\(inner),\(inner) 0 \(arc) 0 \(point(start,inner))"
                sector.path = outer+inside+"Z"
            }
            return sector
        }
        return Layout(seam:seam,size:size,inner:inner,stacked:width<400,sectors:sectors)
    }
}
