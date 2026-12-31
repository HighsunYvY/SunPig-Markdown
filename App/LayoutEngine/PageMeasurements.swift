import Foundation

struct Band: Codable {
    var top, bottom: Int
    var continuation: String?
    var size: Int { bottom - top + (continuation == nil ? 0 : 24) }
}

enum LayoutStrategy: String, Codable {
    case balanced, compact, strict, publication
    var lines: Int { self == .strict || self == .publication ? 3 : 2 }
    var budget: Int { self == .strict ? 14 : self == .compact ? 36 : 27 }
    var balance: Double { self == .publication ? 620 : self == .compact ? 115 : 320 }
    var window: Int { self == .publication ? 5 : 3 }
}

struct PageMeasurements: Decodable {
    struct Note: Decodable { let y, height: Int }
    var notes: [Note]?
    var strategy: LayoutStrategy?
    var minimumLines: Int?
    var paragraphLines: Int { minimumLines.flatMap { (2...3).contains($0) ? $0 : nil } ?? policy.lines }
    var balancePages, floatFigures: Bool?
    var policy: LayoutStrategy { strategy ?? .balanced }
    struct Row: Decodable {
        let band: Band
        let line: Int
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
        var related: Bool {
            linked == true || (prose ?? "").stripped.hasPattern(
                #"(?i)(?:[上下本该两见如从据由]图|图中|对照图|对比图|如下所示|图\s*\d|fig(?:ure)?s?[. ]?\d|figure (?:above|below)|as shown|shown below)"#)
        }
        var mayPass: Bool { movable && !related }
        let media: Media?
        var flex: Double?
        var tableLabel: String?
        let lead: Double?
        var limit: Int?
        var linked: Bool?
    }
    struct Slice: Encodable {
        var top, bottom: Int
        let line: Int
        var header: Band?
        var label, kind: String?
        var generated: Bool?
        var footer: Int?
        var limit: Int?
        var reserve: Int?
        var room: Int { bottom - top + (header?.size ?? 0) + (footer ?? 0) + (reserve ?? 0) }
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
        var footer = 0, reserve = 0, limit = 0
        var piece: PageSolver.Piece {
            .init(top: top, bottom: bottom, penalty: penalty, header: header?.size ?? 0,
                  forced: force, joined: joined, footer: footer, reserve: reserve, limit: limit)
        }
    }

    static func mergedRows(_ ink: [[Double]]) -> [[Double]] {
        var rows = [[Double]]()
        for band in ink.sorted(by: { $0[0] < $1[0] }) {
            if let i = rows.indices.last, band[0] < rows[i][1] {
                rows[i][1] = max(rows[i][1],band[1])
            } else { rows.append(band) }
        }
        return rows
    }

    private func fragments() throws -> [Fragment] {
        var pieces = [Fragment]()
        let keep = Self.keep
        var limit = height, noteIndex = 0
        let notes = self.notes ?? []
        var group: String?, groupStart = 0, forced = false, keepNext = false
        func finishGroup(_ end: Int) {
            guard group != nil, end > groupStart + 1 else { return }
            let first = pieces[groupStart]
            let reserve = pieces[groupStart..<end].reduce(0) { $0 + $1.reserve }
            guard pieces[end-1].bottom - first.top + (first.header?.size ?? 0) + pieces[end-1].footer + reserve <= height else { return }
            for i in groupStart+1..<end { pieces[i].joined = true }
        }
        func add(_ bounds: Band, _ source: Int, _ ink: [[Double]]?, _ kind: String,
                 _ initial: Int, header: Band? = nil) throws {
            let room = limit - (header?.size ?? 0) - (header?.continuation == nil ? 0 : 20)
            guard room > 0 else { throw PageSolver.Failure.noRoom }
            let code = kind == "code", item = kind == "list" || kind == "quote"
            let inside = (code ? 45 : 18) + (bounds.size * 4 < height ? 75 : 0)
            var top = bounds.top, line = source, penalty = initial
            func segment(_ bottom: Int) throws {
                while top < bottom {
                    guard pieces.count < 1_000_000 else { throw PageSolver.Failure.invalid }
                    if kind == "row" && bottom - top > room {
                        throw LayoutFailure("第 \(source) 行表格缺少安全分页位置，请拆分超高单元格。")
                    }
                    let end = min(top + room, bottom)
                    var piece = Fragment(top: top, bottom: end, line: line, penalty: penalty, header: header)
                    if limit != height { piece.limit = limit }
                    while noteIndex < notes.count && notes[noteIndex].y < end {
                        piece.reserve += notes[noteIndex].height
                        noteIndex += 1
                    }
                    pieces.append(piece)
                    top = end
                    penalty = inside
                }
            }
            if let ink, ink.count > 1 {
                guard ink.allSatisfy({ $0.count == 3 && $0.allSatisfy { abs($0) < 1e10 } }) else {
                    throw PageSolver.Failure.invalid
                }
                let rows = Self.mergedRows(ink)
                for i in 1..<rows.count {
                    let gap = rows[i][0] - rows[i-1][1]
                    let cut = Int(floor(rows[i-1][1] + gap / 2 + 0.5))
                    if cut <= top || cut >= bounds.bottom { continue }
                    try segment(cut)
                    line = Int(rows[i][2])
                    let minimum = kind == "p" ? paragraphLines : 2
                    let single = i < minimum || rows.count - i < minimum
                    let boundary = code ? gap > 17 : rows[i-1][2] != rows[i][2]
                    let exposed = item && !boundary && (single || rows[i-2][2] != rows[i][2] || rows[i+1][2] != rows[i][2])
                    penalty = (single && !(item && boundary)) || exposed ? keep : boundary ? 8 : inside
                }
            }
            try segment(bounds.bottom)
        }

        for (index, block) in blocks.enumerated() {
            limit = block.limit ?? height
            let bounds = block.band, first = pieces.count
            var penalty = keepNext ? keep : block.kind == "rule" ? 180 : 0
            if penalty == 0, let lead = block.lead, lead <= 75,
               ["figure","math","code","table","list"].contains(block.kind) { penalty = 55 }
            if index > 0 && block.kind == "figure" && blocks[index-1].related { penalty = max(penalty, 250) }
            if penalty == 0 && index > 0 && block.kind == "p" {
                if blocks[index-1].kind == "math" { penalty = 30 }
                if blocks[index-1].kind == "figure" && block.plain {
                    if block.related { penalty = 320 }
                    else if bounds.size < height/7 { penalty = 80 }
                }
            }
            if let rows = block.rows, let row = rows.first, row.band.top > bounds.top,
               (row.band.top - bounds.top) * 2 < height {
                let header = Band(top: bounds.top, bottom: row.band.top,
                                  continuation: academic ? block.tableLabel : nil)
                for (i, row) in rows.enumerated() {
                    let shortest = min(i, rows.count - i)
                    let cost = shortest == 1 ? 850 : shortest == 2 && rows.count >= 6 ? (policy.lines == 3 ? 520 : 180) : 15
                    try add(row.band, row.line, nil, "row", i == 0 ? penalty : cost, header: header)
                }
                if pieces.count > first {
                    pieces[first].top = bounds.top
                    pieces[first].header = nil
                    if header.continuation != nil {
                        for j in first..<(pieces.count-1) { pieces[j].footer = 20 }
                    }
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
        var stretch = [Adjustment]()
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
        guard (1...1_000_000).contains(height), (0...24).contains(pass),
              notes?.allSatisfy({ (1...height).contains($0.height) }) ?? true,
              blocks.allSatisfy({ block in
                  func valid(_ b: Band) -> Bool { Int32(exactly:b.top) != nil && Int32(exactly:b.bottom) != nil }
                  return (1...height).contains(block.limit ?? height) && valid(block.band) && (block.rows?.allSatisfy { valid($0.band) } ?? true)
                      && (block.panels?.allSatisfy(valid) ?? true)
              }) else { throw PageSolver.Failure.invalid }
        let pieces = try fragments()
        let solution = try solver.solve(.init(height: height, academic: academic, pieces: pieces.map(\.piece),
            balance: balancePages == true ? policy.balance : 0))
        var slices = solution.starts.enumerated().map { page, start in
            let end = page+1 < solution.starts.count ? solution.starts[page+1] : pieces.count
            let first = pieces[start]
            let reserve = pieces[start..<end].reduce(0) { $0 + $1.reserve }
            let footer = pieces[end-1].footer
            return Slice(top:first.top, bottom:pieces[end-1].bottom, line:first.line, header:first.header,
                         footer:footer == 0 ? nil : footer, limit:first.limit == 0 ? nil : first.limit,
                         reserve:reserve == 0 ? nil : reserve)
        }
        if slices.isEmpty { slices.append(.init(top: 0, bottom: 1, line: 1)) }
        if academic { Academic.folios(&slices, blocks) }
        var result = Plan(slices: slices, cost: solution.score)
        var batch = [Candidate]()
        var page = 0
        var spaces = Array(repeating: [Adjustment](), count: slices.count)
        let skipped = Set(seen)
        for (i, block) in blocks.enumerated() {
            while page+1 < slices.count && block.band.top >= slices[page+1].top { page += 1 }
            let slice = slices[page]
            if slice.limit != nil { continue }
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
                let room = height - (slice.reserve ?? 0) - (slice.header?.size ?? 0) - (block.band.top-slice.top)
                if end > i && blocks[end].band.bottom > slice.bottom && room > 60 {
                    result.continuations.append(.init(index:i,end:end,room:room))
                }
            }
            if i+1 < blocks.count, !blocks[i+1].manual, blocks[i+1].band.top < slice.bottom,
               block.group == nil, blocks[i+1].group == nil, block.front == nil, let flex = blocks[i+1].flex {
                let next = blocks[i+1]
                let distance = next.band.top - block.band.bottom
                let allowance = block.plain && next.plain && distance >= 7 ? 1.0 :
                    (academic ? min(Double(distance-2), flex) : 0)
                if allowance > 0 {
                    spaces[page].append(.init(index:i, amount:allowance))
                }
            }
            if !placements {
                if let action = placement(i, on: slice) { result.moves.append(action) }
            } else if pass < min(24, 6 + slices.count/2) && page > 0 && slices[page-1].limit == nil && !skipped.contains(i),
                      let trial = candidate(i, page: page, slices: slices, spaces: spaces[page-1]) { batch.append(trial) }
            if block.placement == "bottom" && block.group == nil && block.band.bottom == slice.bottom {
                let padding = height - slice.room - 1
                if padding > 0 { result.bottom.append(.init(index: i, amount: Double(padding))) }
            }
        }
        // Bound WebKit measurements on long reports, with a wider search for publication.
        let maxTrials = policy == .publication ? 18 : 10
        for candidate in batch.prefix(policy.window) {
            guard candidate.page < batch[0].page + policy.window else { break }
            let previous = result.trials
            for var action in candidate.options {
                if result.trials.count >= maxTrials { break }
                action.index = candidate.index
                action.page = candidate.page
                result.trials.append([action])
                for trial in previous where trial.allSatisfy({
                    ($0.target ?? $0.index ?? 0) < candidate.index && $0.page != candidate.page
                }) {
                    if result.trials.count >= maxTrials { break }
                    result.trials.append(trial + [action])
                }
            }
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
        for i in slices.indices.dropLast() where !spaces[i].isEmpty {
            let start = solution.starts[i+1]
            if pieces[start].force { continue }
            let limit = slices[i].top + height - (slices[i].header?.size ?? 0) - (slices[i].reserve ?? 0)
            let last = slices.last!.bottom
            let capacity = spaces[i].reduce(0) { $0 + $1.amount }
            let maximum = min(policy.budget, Int(capacity))
            // Only return space to an already full body page. Preserve
            // manual breaks, front matter, line height and the last page.
            let slack = height - slices[i].room
            if academic && policy != .compact && balancePages == true &&
                slices[i].generated != true && slack > 2 && slack < height/5 {
                let extra = min(Double(slack-2), min(10,capacity*0.45))
                if extra >= 1 {
                    for space in spaces[i] {
                        result.stretch.append(.init(index:space.index, amount:-extra*space.amount/capacity))
                    }
                }
            }
            let tail = !academic && i == slices.count-2 && last > limit && last-limit <= maximum
            if tail {
                result.tail = "available"
                if !compact { continue }
            }
            var end = start
            while end+1 < pieces.count && !pieces[end+1].force &&
                    (pieces[end+1].joined || pieces[end+1].penalty >= Self.keep) { end += 1 }
            let need = (tail ? last : pieces[end].bottom + pieces[end].footer) - limit
            if need > 0 && need <= maximum {
                let fraction = Double(need) / capacity
                for space in spaces[i] {
                    result.gaps.append(.init(index:space.index, amount:ceil(space.amount * fraction * 64)/64))
                }
            }
        }
        return result
    }
}
