import Foundation

struct Band: Codable {
    var top, bottom: Int
    var size: Int { bottom - top }
}

struct PageMeasurements: Decodable {
    struct Row: Decodable {
        let band: Band
        let line: Int
        let ink: [[Double]]?
    }
    struct Block: Decodable {
        let band: Band
        let line: Int
        let kind: String
        let ink: [[Double]]?
        let rows: [Row]?
        let panels: [Band]?
        let group, placement, front: String?
        let manual, keepNext, movable, plain, blocked, multiline: Bool
        let continued: Bool?
        let prose: String?
        var mayPass: Bool {
            movable && !(prose ?? "").stripped.hasPattern(#"(?i)(?:[上下本该]图|见图|^图\s*\d|^fig(?:ure)?[. ]?\d|figure (?:above|below))"#)
        }
        let media: Media?
        let lead: Double?
    }
    struct Slice: Encodable {
        var top, bottom: Int
        let line: Int
        var header: Band?
        var label, kind: String?
        var generated: Bool?
        var room: Int { bottom - top + (header?.size ?? 0) }
    }
    let blocks: [Block]
    let height, pass: Int
    let academic, placements, compact: Bool
    let seen: [Int]
    static let keep = 10_000

    private struct Fragment {
        var top, bottom, line, penalty: Int
        var header: Band?
        var force = false, joined = false
        var piece: PageSolver.Piece {
            .init(top: top, bottom: bottom, penalty: penalty, header: header?.size ?? 0,
                  forced: force, joined: joined)
        }
    }

    private func fragments() throws -> [Fragment] {
        var pieces = [Fragment]()
        let keep = Self.keep
        var group: String?, groupStart = 0, forced = false, keepNext = false
        func finishGroup(_ end: Int) {
            guard group != nil, end > groupStart + 1 else { return }
            let first = pieces[groupStart]
            guard pieces[end-1].bottom - first.top + (first.header?.size ?? 0) <= height else { return }
            for i in groupStart+1..<end { pieces[i].joined = true }
        }
        func add(_ bounds: Band, _ source: Int, _ ink: [[Double]]?, _ kind: String,
                 _ initial: Int, header: Band? = nil) throws {
            let room = height - (header?.size ?? 0)
            let code = kind == "code", item = kind == "list" || kind == "quote"
            let inside = (code ? 45 : 18) + (bounds.size * 4 < height ? 75 : 0)
            var top = bounds.top, line = source, penalty = initial
            func segment(_ bottom: Int) throws {
                while top < bottom {
                    guard pieces.count < 1_000_000 else { throw PageSolver.Failure.invalid }
                    let end = min(top + room, bottom)
                    pieces.append(.init(top: top, bottom: end, line: line, penalty: penalty, header: header))
                    top = end
                    penalty = inside
                }
            }
            if let ink, ink.count > 1 {
                guard ink.allSatisfy({ $0.count == 3 && $0.allSatisfy { abs($0) < 1e10 } }) else {
                    throw PageSolver.Failure.invalid
                }
                // Overlapping glyph and inline widget boxes belong to one printed row.
                var rows = [[Double]]()
                for band in ink.sorted(by: { $0[0] < $1[0] }) {
                    if let i = rows.indices.last, band[0] < rows[i][1] {
                        rows[i][1] = max(rows[i][1],band[1])
                    } else { rows.append(band) }
                }
                for i in 1..<rows.count {
                    let gap = rows[i][0] - rows[i-1][1]
                    let cut = Int(floor(rows[i-1][1] + gap / 2 + 0.5))
                    if cut <= top || cut >= bounds.bottom { continue }
                    try segment(cut)
                    line = Int(rows[i][2])
                    let single = i == 1 || i == rows.count - 1
                    let boundary = code ? gap > 17 : rows[i-1][2] != rows[i][2]
                    let exposed = item && !boundary && (single || rows[i-2][2] != rows[i][2] || rows[i+1][2] != rows[i][2])
                    penalty = (single && !(item && boundary)) || exposed ? keep : boundary ? 8 : inside
                }
            }
            try segment(bounds.bottom)
        }

        for (index, block) in blocks.enumerated() {
            let bounds = block.band, first = pieces.count
            var penalty = keepNext ? keep : block.kind == "rule" ? 180 : 0
            if penalty == 0, let lead = block.lead, lead <= 75,
               ["figure","math","code","table","list"].contains(block.kind) { penalty = 55 }
            if penalty == 0 && index > 0 && blocks[index-1].kind == "math" && block.kind == "p" { penalty = 30 }
            if let rows = block.rows, let row = rows.first, row.band.top > bounds.top,
               (row.band.top - bounds.top) * 2 < height {
                let header = Band(top: bounds.top, bottom: row.band.top)
                for (i, row) in rows.enumerated() {
                    let shortest = min(i, rows.count - i)
                    let cost = shortest == 1 ? 850 : shortest == 2 && rows.count >= 6 ? 180 : 15
                    try add(row.band, row.line, row.ink, "row", i == 0 ? penalty : cost, header: header)
                }
                if pieces.count > first {
                    pieces[first].top = bounds.top
                    pieces[first].header = nil
                }
            } else if let panels = block.panels, panels.count > 1, block.group == nil,
                      block.placement == nil || block.placement == "auto" {
                // Never cut through either column in a paired grid. A small
                // cost keeps the group intact unless a real page gap is saved.
                var edge = panels[0].bottom, start = bounds.top, cost = penalty
                for panel in panels.dropFirst() {
                    if panel.top > edge && edge > start && panel.top < bounds.bottom {
                        let cut = edge + (panel.top-edge)/2
                        try add(Band(top:start,bottom:cut),block.line,nil,"panel",cost)
                        start = cut
                        cost = 70
                    }
                    edge = max(edge,panel.bottom)
                }
                try add(Band(top:start,bottom:bounds.bottom),block.line,nil,"panel",cost)
            } else {
                try add(bounds, block.line, block.ink, block.kind, penalty)
            }
            if pieces.count == first { continue }
            let manual = block.manual || forced
            if group != block.group || manual {
                finishGroup(first)
                groupStart = first
                group = block.group
            }
            let pin = placements && group == nil ? block.placement : nil
            if manual || pin == "top" {
                var start = first
                if !manual && keepNext {
                    while start > 0 && pieces[start].penalty == keep && !pieces[start].force &&
                            !pieces[start-1].joined && bounds.bottom - pieces[start-1].top <= height { start -= 1 }
                }
                pieces[start].force = true
            }
            keepNext = block.keepNext
            forced = pin == "bottom"
        }
        finishGroup(pieces.count)
        return pieces
    }

    struct Plan: Encodable {
        var slices: [Slice]
        let cost: Double
        var moves = [Action]()
        var trials = [[Action]]()
        var pinned: [Slice]?
        var continuations = [Continuation]()
        var gaps = [Adjustment]()
        var bottom = [Adjustment]()
        var tail: String?
    }
    struct Continuation: Encodable {
        let index, end, room: Int
    }
    struct Adjustment: Encodable {
        let index: Int
        let amount: Double
    }
    func plan(using solver: inout PageSolver) throws -> Plan {
        guard (1...1_000_000).contains(height), (0...4).contains(pass),
              blocks.allSatisfy({ block in
                  func valid(_ b: Band) -> Bool { Int32(exactly:b.top) != nil && Int32(exactly:b.bottom) != nil }
                  return valid(block.band) && (block.rows?.allSatisfy { valid($0.band) } ?? true)
                      && (block.panels?.allSatisfy(valid) ?? true)
              }) else { throw PageSolver.Failure.invalid }
        let pieces = try fragments()
        let solution = try solver.solve(.init(height: height, academic: academic, pieces: pieces.map(\.piece)))
        var slices = solution.starts.enumerated().map { page, start in
            let end = page+1 < solution.starts.count ? solution.starts[page+1] : pieces.count
            let first = pieces[start]
            return Slice(top: first.top, bottom: pieces[end-1].bottom, line: first.line, header: first.header)
        }
        if slices.isEmpty { slices.append(.init(top: 0, bottom: 1, line: 1)) }
        if academic { Academic.folios(&slices, blocks) }
        var result = Plan(slices: slices, cost: solution.score)
        var batch = [Candidate]()
        var page = 0
        var pairs = Array(repeating: [Int](), count: slices.count)
        let skipped = Set(seen)
        for (i, block) in blocks.enumerated() {
            while page+1 < slices.count && block.band.top >= slices[page+1].top { page += 1 }
            let slice = slices[page]
            // A float or a heading can change the first page of a long
            // derivation. Retry the original, uncut formula once against
            // that actual space instead of splitting an already split row.
            if block.continued == true, block.kind == "math", block.group == nil,
               (i == 0 || blocks[i-1].continued != true || blocks[i-1].line != block.line),
               page+1 < slices.count, block.band.top > slice.top,
               height - slice.room > height/5 {
                var end = i
                while end+1 < blocks.count && blocks[end].continued == true &&
                    blocks[end+1].kind == "math" && blocks[end+1].line == block.line { end += 1 }
                let room = height - (slice.header?.size ?? 0) - (block.band.top-slice.top)
                if end > i && blocks[end].band.bottom > slice.bottom && room > 60 {
                    result.continuations.append(.init(index:i,end:end,room:room))
                }
            }
            if block.plain && i+1 < blocks.count && blocks[i+1].plain && !blocks[i+1].manual &&
                blocks[i+1].band.top < slice.bottom && blocks[i+1].band.top - block.band.bottom >= 7 {
                pairs[page].append(i)
            }
            if !placements {
                if let action = placement(i, on: slice) { result.moves.append(action) }
            } else if pass < 4 && page > 0 && !skipped.contains(i),
                      let trial = candidate(i, page: page, slices: slices) { batch.append(trial) }
            if block.placement == "bottom" && block.group == nil && block.band.bottom == slice.bottom {
                let padding = height - slice.room - 1
                if padding > 0 { result.bottom.append(.init(index: i, amount: Double(padding))) }
            }
        }
        if batch.count <= 4 - pass { batch = Array(batch.prefix(1)) }
        for n in 0..<(batch.map { $0.options.count }.max() ?? 0) {
            result.trials.append(batch.map { candidate in
                var action = candidate.options[n < candidate.options.count ? n : 0]
                action.index = candidate.index
                action.page = candidate.page
                return action
            })
        }
        if !result.bottom.isEmpty {
            var offsets = [Int:Int](), shift = 0
            for item in result.bottom { offsets[blocks[item.index].band.bottom] = Int(item.amount) }
            result.pinned = slices.map { original in
                var slice = original
                slice.top += shift
                slice.header?.top += shift
                slice.header?.bottom += shift
                shift += offsets[original.bottom] ?? 0
                slice.bottom += shift
                return slice
            }
        }
        for i in slices.indices.dropLast() where !pairs[i].isEmpty {
            let start = solution.starts[i+1]
            if pieces[start].force { continue }
            let limit = slices[i].top + height - (slices[i].header?.size ?? 0)
            let last = slices.last!.bottom
            let maximum = min(27, pairs[i].count)
            let tail = !academic && i == slices.count-2 && last > limit && last-limit <= maximum
            if tail {
                result.tail = "available"
                if !compact { continue }
            }
            var end = start
            while end+1 < pieces.count && !pieces[end+1].force &&
                    (pieces[end+1].joined || pieces[end+1].penalty >= Self.keep) { end += 1 }
            let need = (tail ? last : pieces[end].bottom) - limit
            if need > 0 && need <= maximum {
                let delta = ceil(Double(need) * 64 / Double(pairs[i].count)) / 64
                for index in pairs[i] { result.gaps.append(.init(index: index, amount: delta)) }
            }
        }
        return result
    }
}
