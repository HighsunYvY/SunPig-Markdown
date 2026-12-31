import Foundation

/// A session owns one solver. Only geometry and break decisions survive between passes.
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
        let pieces: [Piece]

        init(height: Int, pieces: [Piece]) {
            self.height = height
            self.pieces = pieces
        }

        #if SUNPIG_REFERENCE_TESTS
        // Packed fixtures for the independent JavaScript reference solver.
        init(_ message: String) throws {
            struct Payload: Decodable {
                let height: Int32
                let pieces: [Int32]
            }
            let data = try JSONDecoder().decode(Payload.self, from: Data(message.utf8))
            let values = data.pieces
            guard data.height > 0, values.count.isMultiple(of: 5) else { throw Failure.invalid }
            height = Int(data.height)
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

    static let keep = 10_000

    struct Rank: Codable, Comparable {
        var broken = 0, pages = 0, shortRows = 0

        static func < (lhs: Rank, rhs: Rank) -> Bool {
            (lhs.broken, lhs.pages, lhs.shortRows) < (rhs.broken, rhs.pages, rhs.shortRows)
        }
    }

    struct Result: Encodable {
        let starts: [Int]
        let rank: Rank
    }

    private struct Cache {
        let input: Input
        let ranks: [Rank]
        let next: [Int]
    }
    private var last: Cache?

    mutating func solve(_ input: Input) throws -> Result {
        try Task.checkCancellation()
        let pieces = input.pieces, n = pieces.count
        guard n > 0 else {
            last = nil
            return Result(starts: [], rank: Rank())
        }

        // Solve suffixes first. Among equally safe, equally short routes,
        // the latest end wins here, before any later page is considered.
        var ranks = Array(repeating: Rank(broken: Int.max), count: n + 1)
        var next = Array(repeating: n, count: n)
        ranks[n] = Rank()
        var suffix = n, prefix = 0
        let old = last?.input.height == input.height ? last : nil
        if let old {
            let prior = old.input.pieces, shift = prior.count - n
            let offset = pieces[n-1].bottom - prior[prior.count-1].bottom
            while suffix > max(0, -shift) &&
                    pieces[suffix-1].matches(prior[suffix-1+shift], shiftedBy: offset) {
                suffix -= 1
                ranks[suffix] = old.ranks[suffix+shift]
                next[suffix] = old.next[suffix+shift] - shift
            }
            while prefix < min(suffix, prior.count), pieces[prefix] == prior[prefix] {
                prefix += 1
            }
        }

        var stableEnd = prefix
        for start in (0..<suffix).reversed() {
            try Task.checkCancellation()
            let first = pieces[start]
            let height = first.limit > 0 ? first.limit : input.height
            var reserved = first.header
            for end in (start+1)...n {
                let tail = pieces[end-1]
                reserved += tail.reserve
                let used = tail.bottom - first.top + reserved
                if used > height { break }
                // The continuation footer disappears on the last table row.
                let forced = end == n || pieces[end].forced
                if used + tail.footer <= height && (forced || !pieces[end].joined) && ranks[end].broken != Int.max {
                    var rank = ranks[end]
                    rank.pages += 1
                    if !forced {
                        let penalty = pieces[end].penalty
                        if penalty >= Self.keep { rank.broken += 1 }
                        else { rank.shortRows += penalty }
                    }
                    if first.header > 0 && tail.footer > 0 && end-start <= 2 {
                        rank.shortRows += 3 - (end-start)
                    }
                    if rank <= ranks[start] {
                        ranks[start] = rank
                        next[start] = end
                    }
                }
                if forced { break }
            }

            // A late edit can stop propagating once every reachable next
            // start has the old rank. Keep the new decisions in that window.
            if let old, start < prefix, start > 0 {
                if ranks[start] != old.ranks[start] { stableEnd = start }
                else if first.forced || pieces[stableEnd-1].bottom - pieces[start-1].top > input.height {
                    ranks[..<start] = old.ranks[..<start]
                    next[..<start] = old.next[..<start]
                    break
                }
            }
        }
        guard ranks[0].broken != Int.max else { throw Failure.noRoom }
        var starts = [Int](), start = 0
        while start < n {
            starts.append(start)
            start = next[start]
        }
        try Task.checkCancellation()
        last = Cache(input: input, ranks: ranks, next: next)
        return Result(starts: starts, rank: ranks[0])
    }
}
