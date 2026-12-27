import Foundation

struct Media: Decodable {
    let width, height, extra, zoom, room: Double
    let plot, fixed: Bool

    func fit(_ available: Double, full: Bool = false) -> Action? {
        let room = floor(available - extra - 2)
        guard height > 0, room >= 1, room < height, !(plot && zoom < 1), full || !fixed else { return nil }
        let ratio = room / height
        guard ratio >= (plot ? 0.9 : full ? 0 : 0.85) else { return nil }
        return Action(kind: "scale", price: 4 + (1 - ratio) * 130, width: floor(width * ratio), height: room)
    }
}

struct Action: Encodable {
    let kind: String
    var price = 0.0
    var index, target, page: Int?
    var width, height: Double?
}

struct Candidate {
    let index, page: Int
    let options: [Action]
}

extension PageMeasurements {
    // A floating figure may only pass adjacent, unreferenced prose.
    private func fill(_ i: Int, _ room: Int, allowSplit: Bool) -> Action? {
        let box = blocks[i].band
        var count = 0, last = i
        for j in i+1..<blocks.count {
            let block = blocks[j]
            guard block.mayPass && !block.manual else { break }
            let used = block.band.bottom - box.bottom
            if used > room {
                let left = room - (block.band.top - box.bottom)
                let rest = block.band.size - left
                if allowSplit && left >= 52 && rest >= 46 && rest + box.size + 24 < height { last = j }
                break
            }
            last = j
            count += 1
            if room - used < 24 { break }
        }
        return last == i ? nil : Action(kind: "after", price: Double(15 + count * 3), index: i, target: last)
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
            return fill(i, height - (page.header?.size ?? 0) - (block.band.bottom-page.top), allowSplit: false)
        }
        return nil
    }

    func candidate(_ i: Int, page: Int, slices: [Slice]) -> Candidate? {
        let block = blocks[i], box = block.band
        guard (block.kind == "figure" || block.kind == "math"), block.group == nil,
              !block.blocked, !block.manual else { return nil }
        let top = slices[page].top
        if box.top != top {
            guard i > 0, blocks[i-1].mayPass, !blocks[i-1].blocked, !blocks[i-1].manual,
                  blocks[i-1].band.top == top, box.top-top < 100 else { return nil }
        }
        let previous = slices[page-1]
        let room = height - (previous.header?.size ?? 0) - (box.top - previous.top)
        guard room >= 24 else { return nil }
        var options = [Action]()
        if block.kind == "math" {
            if box.size > room && (Double(room) >= Double(box.size)*0.9 || (room >= 60 && block.multiline)) {
                options.append(.init(kind: "equation", price: 10, height: Double(room)))
            }
        } else {
            let tail = i+2 == blocks.count && blocks[i+1].kind == "p" ? blocks[i+1].band.bottom-box.bottom : 0
            if let media = block.media, let change = media.fit(Double(room-tail)) ?? media.fit(Double(room)) {
                options.append(change)
            }
            if Double(room) > Double(height)*0.12, !["here","bottom","part"].contains(block.placement ?? ""),
               let move = fill(i, room, allowSplit: true) { options.append(move) }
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
