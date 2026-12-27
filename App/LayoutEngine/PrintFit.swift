import Foundation

struct CoverMeasurement: Decodable {
    let height, measured: Double
    let dense, art: Bool
    struct Step: Encodable { var dense = false, remove = false, zoom: Double? }
    func step() -> Step {
        guard measured > height, height > 2 else { return Step() }
        if !dense { return Step(dense:true) }
        if art { return Step(remove:true) }
        return Step(zoom:(height-2)/measured)
    }
}

struct PrintFit: Decodable {
    struct Element: Decodable {
        let measured: Double
        let gaps: [Double]?
        let header: Double?
        let rows: [Double]?
    }
    let height: Double
    let elements: [Element]
    struct Adjustment: Encodable {
        let index: Int
        var room: Double?
        var tall: [Int]?
    }
    func plan() -> [Adjustment] {
        elements.enumerated().compactMap { i, element in
            if let rows = element.rows {
                guard element.measured >= height else { return nil }
                let room = height - (element.header ?? 0) - 2
                return Adjustment(index:i,tall:rows.indices.filter { rows[$0] > room })
            }
            guard element.measured >= height * 0.74 else { return nil }
            let gap = element.gaps?.prefix(while: { $0 <= height / 4 }).last ?? 0
            return Adjustment(index:i,room:height - ceil(gap))
        }
    }
}

// Only probe legal boundaries. An invalid KaTeX prefix can depend on a
// preceding row, so never commit an unmeasured or failed split.
struct EquationProbe: Decodable {
    struct Step: Codable { var lower, upper: Int; var best, next: Int?; var estimated: Bool? }
    let count: Int
    let room: Double
    let previous: Step?
    let measured, total: Double?
    func step() throws -> Step {
        guard (0...1_000_000).contains(count) else { throw PageSolver.Failure.invalid }
        var state = previous ?? Step(lower:0, upper:count-1)
        // A legal break retains at least two rows on each side. Uniform
        // rows usually need just this estimate and one adjacent probe.
        if previous == nil, let total, total > 0, room > 0, count > 3 {
            let proportion = min(1,room / total)
            state.next = min(count-1,max(0,Int(Double(count+3)*proportion)-2))
            state.estimated = true
            return state
        }
        if let probe = state.next {
            guard let measured, (0..<count).contains(probe), state.lower >= 0, state.upper < count,
                  state.lower <= probe && probe <= state.upper else { throw PageSolver.Failure.invalid }
            if measured <= room {
                state.best = probe
                state.lower = probe + 1
            } else { state.upper = probe - 1 }
            if state.estimated == true && state.lower <= state.upper {
                state.next = measured <= room ? state.lower : state.upper
                state.estimated = nil
                return state
            }
        }
        guard state.lower >= 0, state.upper < count else { throw PageSolver.Failure.invalid }
        state.next = state.lower <= state.upper ? (state.lower + state.upper) / 2 : nil
        return state
    }
}
