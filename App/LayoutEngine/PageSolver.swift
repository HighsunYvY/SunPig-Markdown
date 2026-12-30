import Foundation

/// A session owns one solver. Only geometry and costs survive between passes.
/// Page starts refer to the incoming pieces, so edits to source line numbers
/// and changes to the absolute position of a repeated header need no cache key.
struct PageSolver {
    struct Piece: Equatable {
        let top, bottom, penalty, header: Int
        let forced, joined: Bool
        var footer = 0, reserve = 0, limit = 0

        func matches(_ old: Piece, shiftedBy offset: Int) -> Bool {
            top - old.top == offset && bottom - old.bottom == offset &&
            penalty == old.penalty && header == old.header &&
            forced == old.forced && joined == old.joined && footer == old.footer && reserve == old.reserve && limit == old.limit
        }
    }

    struct Input {
        let height: Int
        let academic: Bool
        let pieces: [Piece]
        var balance = 0.0

        init(height: Int, academic: Bool, pieces: [Piece], balance: Double = 0) {
            self.balance = balance
            self.height = height
            self.academic = academic
            self.pieces = pieces
        }

        #if SUNPIG_REFERENCE_TESTS
        // Packed fixtures for the independent JavaScript reference solver.
        init(_ message: String) throws {
            struct Payload: Decodable {
                let height: Int32
                let academic: Bool
                let pieces: [Int32]
            }
            let data = try JSONDecoder().decode(Payload.self, from: Data(message.utf8))
            let values = data.pieces
            guard data.height > 0, values.count.isMultiple(of: 5) else { throw Failure.invalid }
            height = Int(data.height)
            academic = data.academic
            var parsed = [Piece]()
            parsed.reserveCapacity(values.count / 5)
            for i in stride(from: 0, to: values.count, by: 5) {
                let top = Int(values[i]), bottom = Int(values[i + 1])
                let penalty = Int(values[i + 2]), header = Int(values[i + 3]), flags = values[i + 4]
                guard bottom > top, penalty >= 0, header >= 0, (0...3).contains(flags)
                else { throw Failure.invalid }
                parsed.append(Piece(top: top, bottom: bottom, penalty: penalty, header: header,
                                    forced: flags & 1 != 0, joined: flags & 2 != 0))
            }
            pieces = parsed
        }
        #endif
    }

    enum Failure: Error { case invalid, noRoom }

    struct Result {
        let starts: [Int]
        let score: Double
    }

    private struct Cache {
        let input: Input
        let cost: [Double]
        let parent: [Int]
    }
    private var last: Cache?

    mutating func solve(_ input: Input) throws -> Result {
        try Task.checkCancellation()
        let pieces = input.pieces, n = pieces.count, height = input.height
        guard n > 0 else {
            last = nil
            return Result(starts: [], score: 0)
        }

        let lastFill = input.academic ? 0.48 : 0.36
        let precision = 100_000.0
        var cost = [Double](repeating: .infinity, count: n + 1)
        var parent = [Int](repeating: 0, count: n + 1)
        cost[0] = 0

        // The following piece decides whether an end is scored like a last page.
        let old = last?.input.height == height && last?.input.academic == input.academic && last?.input.balance == input.balance ? last : nil
        let previous = old?.input.pieces ?? []
        let m = previous.count
        var prefix = 0, suffix = n
        if let old {
            while prefix < min(n, m), pieces[prefix] == previous[prefix],
                  (prefix + 1 == m || previous[prefix + 1].forced) ==
                  (prefix + 1 == n || pieces[prefix + 1].forced) {
                prefix += 1
                cost[prefix] = old.cost[prefix]
                parent[prefix] = old.parent[prefix]
            }
            let offset = pieces[n - 1].bottom - previous[m - 1].bottom
            while suffix > max(prefix, n - m),
                  pieces[suffix - 1].matches(previous[suffix - 1 + m - n], shiftedBy: offset) {
                suffix -= 1
            }
        }

        // References reserve their notes only once, on the first citing page.
        var notes = [0]
        for p in pieces { notes.append(notes.last! + p.reserve) }
        func fill(_ a: Int, _ b: Int) -> Double {
            let p = pieces[a], last = pieces[b-1]
            let used = last.bottom-p.top + p.header + last.footer + notes[b]-notes[a]
            return Double(used) / Double(p.limit > 0 ? p.limit : height)
        }
        var stable = n + 1, delta = Double.nan
        for end in (prefix + 1)..<(n + 1) {
            try Task.checkCancellation()
            let bottom = pieces[end - 1].bottom
            let final = end == n || pieces[end].forced
            // Look back one page. Descending order and strict comparison
            // select the same boundary on ties as the reference renderer.
            for start in stride(from: end - 1, through: 0, by: -1) {
                let first = pieces[start]
                let body = bottom - first.top
                if body > height { break }
                let ratio = fill(start,end)
                if ratio <= 1 && !first.joined && cost[start].isFinite {
                    let slack = max(0, (final && first.limit == 0 ? lastFill : 1) - ratio)
                    var penalty = start == 0 || first.forced ? 0 : first.penalty
                    // A short intermediate slice can occur far from either table edge.
                    if first.header > 0 && pieces[end-1].footer > 0 && end-start <= 2 {
                        penalty += end-start == 1 ? 850 : 180
                    }
                    var base = 1400.0 + (final && first.limit == 0 ? 2800.0 : 1100.0) * slack * slack
                    if start > 0 && !first.forced && input.balance > 0 {
                        let delta = abs(ratio - fill(parent[start],start))
                        let excess = max(0,delta - (final ? 0.34 : 0.08))
                        base += input.balance * excess * excess
                    }
                    let score = cost[start] + ((base + Double(penalty)) * precision).rounded()
                    if score < cost[end] {
                        cost[end] = score
                        parent[end] = start
                    }
                }
                if first.forced { break }
            }

            // Reuse a translated tail only after every possible predecessor
            // has the same cost delta, or at a mandatory page boundary.
            let prior = end + m - n
            if let old, input.balance == 0, end >= suffix, end < n, prior > 0, cost[end].isFinite, old.cost[prior].isFinite {
                let change = cost[end] - old.cost[prior]
                if change != delta { stable = end; delta = change }
                if pieces[end].forced || (stable < end && pieces[end].bottom - pieces[stable - 1].top > height) {
                    for j in (end + 1)...n {
                        parent[j] = old.parent[j + m - n] + n - m
                        cost[j] = old.cost[j + m - n] + delta
                    }
                    break
                }
            }
        }
        guard cost[n].isFinite else { throw Failure.noRoom }
        var starts = [Int]()
        var end = n
        while end > 0 {
            end = parent[end]
            starts.append(end)
        }
        try Task.checkCancellation()
        last = Cache(input: input, cost: cost, parent: parent)
        return Result(starts: starts.reversed(), score: cost[n] / precision)
    }
}
