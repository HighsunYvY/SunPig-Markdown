import Foundation

struct Media: Decodable {
    let width, height, extra, zoom, room: Double
    let plot, fixed: Bool
    var minimumScale: Double?

    func fit(_ available: Double, full: Bool = false) -> Action? {
        let room = floor(available - extra - 2)
        guard height > 0, room >= 1, room < height, !(plot && zoom < 1), full || !fixed else { return nil }
        let ratio = room / height
        guard ratio >= max(minimumScale ?? 0, plot ? 0.9 : full ? 0 : 0.85) else { return nil }
        return Action(kind: "scale", price: 4 + (1 - ratio) * 130, width: floor(width * ratio), height: room)
    }
}

struct Action: Encodable {
    let kind: String
    var price = 0.0
    var index, target, page: Int?
    var width, height: Double?
    var through: Int?
    var gaps: [PageMeasurements.Adjustment]?
}

struct Candidate {
    let index, page: Int
    let options: [Action]
}

extension PageMeasurements {
    // A floating figure may only pass adjacent, unreferenced prose.
    private func fill(_ i: Int, _ room: Int, allowSplit: Bool) -> Action? {
        // Consecutive auto figures can wait together, in source order.
        var end = i
        if allowSplit && floatFigures == false { return nil }
        while allowSplit && end+1 < blocks.count {
            let next = blocks[end+1]
            guard next.kind == "figure", next.group == nil, !next.manual, !next.blocked,
                  next.placement == nil || next.placement == "auto",
                  next.band.bottom - blocks[i].band.top <= height else { break }
            end += 1
        }
        let box = Band(top: blocks[i].band.top, bottom: blocks[end].band.bottom)
        var count = 0, last = i
        for j in end+1..<blocks.count {
            let block = blocks[j]
            if allowSplit && policy == .strict && count >= 1 { break }
            guard block.mayPass && !block.manual && (!allowSplit || !block.blocked) else { break }
            let used = block.band.bottom - box.bottom
            if used > room {
                let left = room - (block.band.top - box.bottom)
                if allowSplit, let ink = block.ink, ink.allSatisfy({ $0.count == 3 }) {
                    let lines = Self.mergedRows(ink)
                    if lines.count >= paragraphLines * 2, lines[paragraphLines-1][1] <= Double(block.band.top + left) {
                        let cut = min(lines[lines.count-paragraphLines][0], Double(block.band.top + left))
                        if Double(box.size + 24 + block.band.bottom) - cut < Double(height) { last = j }
                    }
                }
                break
            }
            last = j
            count += 1
            if room - used < 24 { break }
        }
        return last == i ? nil : Action(kind: "after", price: Double(15 + count * 3 + (end-i)*6), index: i, target: last, through: end)
    }

    func placement(_ i: Int, on page: Slice) -> Action? {
        let block = blocks[i]
        guard block.group == nil else { return nil }
        if block.placement == "top" && !block.manual {
            var first = i
            while first > 0 && !blocks[first].manual && blocks[first-1].mayPass &&
                    blocks[first-1].band.top >= page.top { first -= 1 }
            if first < i && blocks[first].band.top == page.top {
                return .init(kind: "before", index: i, target: first)
            }
        } else if block.placement == "bottom" {
            return fill(i, height - (page.reserve ?? 0) - (page.header?.size ?? 0) - (block.band.bottom-page.top), allowSplit: false)
        }
        return nil
    }

    func candidate(_ i: Int, page: Int, slices: [Slice], spaces: [Adjustment]) -> Candidate? {
        let block = blocks[i], box = block.band
        guard (block.kind == "figure" || block.kind == "math"), block.group == nil,
              !block.blocked, !block.manual, block.placement != "top" else { return nil }
        let top = slices[page].top
        if box.top != top {
            guard i > 0, blocks[i-1].mayPass, !blocks[i-1].blocked, !blocks[i-1].manual,
                  blocks[i-1].band.top == top, box.top-top < 100 else { return nil }
        }
        let previous = slices[page-1]
        let room = height - (previous.reserve ?? 0) - (previous.header?.size ?? 0) - (box.top - previous.top)
        guard room >= 24 else { return nil }
        var options = [Action]()
        let capacity = spaces.reduce(0) { $0 + $1.amount }
        let budget = min(Double(policy.budget), capacity)
        func shrink(_ need: Double) -> [Adjustment] {
            spaces.map { .init(index:$0.index, amount:$0.amount * need / capacity) }
        }
        if block.kind == "math" {
            if box.size > room && (Double(room) >= Double(box.size)*0.9 || (room >= 60 && block.multiline)) {
                options.append(.init(kind: "equation", price: policy == .strict ? 42 : 10, height: Double(room)))
            }
        } else {
            let tail = i+2 == blocks.count && blocks[i+1].kind == "p" ? blocks[i+1].band.bottom-box.bottom : 0
            var asset = block.media
            if policy == .strict { asset?.minimumScale = max(0.96,block.media?.minimumScale ?? 0) }
            if let media = asset, let change = media.fit(Double(room-tail)) ?? media.fit(Double(room)) {
                options.append(change)
            }
            // A near miss may need both a smaller figure and elastic space.
            if academic, options.isEmpty, budget >= 1, let media = asset,
               var change = media.fit(Double(room)+budget) {
                change.gaps = shrink(budget)
                change.price += 9
                options.append(change)
            }
            if Double(room) > Double(height)*0.12, !["here","bottom","part"].contains(block.placement ?? ""),
               let move = fill(i, room, allowSplit: true) { options.append(move) }
        }
        if academic, box.size > room, Double(box.size - room) <= budget {
            let fraction = Double(box.size - room) / budget
            options.append(Action(kind: "space", price: 9 * pow(fraction,3),
                gaps: shrink(Double(box.size - room))))
        }
        return options.isEmpty ? nil : Candidate(index: i, page: page, options: options)
    }
}

struct Comparison: Decodable {
    struct Trial: Decodable {
        let cost: Double
        let pages: Int
        let prices: [Double]
        let edges: [[Int]]
    }
    let cost: Double
    let pages: Int
    let trials: [Trial]

    func winner() -> Int {
        var best = cost, selected = -1
        for (index, trial) in trials.enumerated() where trial.pages <= pages {
            let score = trial.cost + trial.prices.reduce(0,+)
            if score < best && trial.edges.allSatisfy({ $0.count == 2 && $0[0] <= $0[1] }) {
                selected = index
                best = score
            }
        }
        return selected
    }
}
