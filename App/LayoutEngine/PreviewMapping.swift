import Foundation

struct ReadingPoint: Codable {
    let line: Int
    let top: Double

    static func continuous(_ points: [Self]) -> [Self] {
        var result = [Self]()
        for point in points where point.line > (result.last?.line ?? 0) {
            let top = max(0, point.top - 28)
            // Notes may precede their references and hidden chart controls
            // can have the same geometry as the following table.
            if let last = result.last, last.top >= top { continue }
            result.append(Self(line: point.line, top: top))
        }
        return result
    }
}

struct SheetMapping: Decodable {
    struct Sheet: Decodable {
        let line, top: Int
        let header: Band?
        let generated: Bool?
        let label: String?
    }
    struct Block: Decodable { let line: Int; let y: Double }
    struct Target: Decodable { let id: String; let y: Double }
    struct Anchor: Encodable { let line, page: Int; let offset: Double }
    struct Map: Encodable {
        let anchors: [Anchor]
        // Indices into the visual array, avoiding duplicate geometry on the wire.
        let source, transitions: [Int]
        var destinations: [String:String]?
    }
    let slices: [Sheet]
    let targets: [Target]?
    let blocks: [Block]

    func plan() -> Map {
        var anchors = [Anchor](), first = [Int: Int](), cursor = 0
        for (page, sheet) in slices.enumerated() {
            func add(_ line: Int, _ offset: Double) {
                guard line > 0, anchors.last?.page != page || anchors.last?.line != line else { return }
                if first[line] == nil { first[line] = anchors.count }
                anchors.append(Anchor(line: line, page: page, offset: offset))
            }
            let next = page + 1 < slices.count ? Double(slices[page + 1].top) : .infinity
            func onSheet() -> Bool {
                cursor < blocks.count && floor(blocks[cursor].y + 0.5) < next
            }
            // A continued paragraph has no new element. A bottom-pinned
            // picture, on the other hand, has a meaningful absolute offset.
            if sheet.generated != true && (!onSheet() || blocks[cursor].line != sheet.line) {
                add(sheet.line, 0)
            }
            while onSheet() {
                let block = blocks[cursor]
                add(block.line, max(0, block.y - Double(sheet.top)) + Double(sheet.header?.size ?? 0))
                cursor += 1
            }
        }
        // Floating pictures may reverse source order on the page. Source
        // jumps always target the first occurrence of a continued block.
        let source = first.values.sorted { anchors[$0].line < anchors[$1].line }
        var previous = 0
        let transitions = source.filter {
            let page = anchors[$0].page
            defer { previous = page }
            return page != previous
        }
        var map = Map(anchors:anchors,source:source,transitions:transitions)
        if let targets, !slices.isEmpty {
            var destinations = [String:String]()
            for target in targets where destinations[target.id] == nil {
                var lo = 0, hi = slices.count
                while lo+1 < hi {
                    let mid = (lo+hi)/2
                    if Double(slices[mid].top) > floor(target.y+0.5) { hi = mid } else { lo = mid }
                }
                destinations[target.id] = slices[lo].label ?? String(lo+1)
            }
            map.destinations = destinations
        }
        return map
    }
}

/// A reconciliation request is self-contained. Two superseding renders may
/// finish in either order, including after switching documents or styles.
struct PreviewDiff: Decodable {
    struct Block: Decodable {
        let position, line, id: Int
        let anchors: [Int]
    }
    struct Match: Encodable {
        let index, shift: Int
    }
    let previous, next: [Block]
    // Original start, original end, and new end, composed by CodeMirror.
    let changes: [[Int]]

    // Each id represents exact markup with the source attributes extracted
    // into a separate array. Even nested anchors must move by the same delta.
    private func same(_ old: Block, _ new: Block, shift: Int) -> Bool {
        guard old.id == new.id, old.anchors.count == new.anchors.count else { return false }
        return zip(old.anchors, new.anchors).allSatisfy { a, b in
            a >= 0 && b >= 0 && b - a == shift
        }
    }

    func plan() throws -> [Match?] {
        var last = 0
        for change in changes {
            guard change.count == 3, change[0] >= last, change[1] >= change[0], change[2] >= 0 else {
                throw LayoutFailure("文稿修改范围无效。")
            }
            last = change[1]
        }
        func mapped(_ pos: Int) -> Int? {
            var lo = 0, hi = changes.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if changes[mid][0] <= pos { lo = mid + 1 } else { hi = mid }
            }
            guard lo > 0 else { return pos }
            let change = changes[lo - 1]
            // Associate with the content to the right of an insertion. A
            // newly inserted duplicate must never steal the original node.
            guard pos >= change[1], pos - change[1] <= Int.max - change[2] else { return nil }
            return change[2] + (pos - change[1])
        }
        var pool = [Int: [Int]]()
        for (index, block) in previous.enumerated() where block.line > 0 && block.position >= 0 {
            if let pos = mapped(block.position) { pool[pos, default: []].append(index) }
        }
        var used = Set<Int>()
        return next.map { block in
            guard block.line > 0, let candidates = pool[block.position] else { return nil }
            for index in candidates where !used.contains(index) {
                let old = previous[index], shift = block.line - old.line
                if same(old, block, shift: shift) {
                    used.insert(index)
                    return Match(index: index, shift: shift)
                }
            }
            return nil
        }
    }
}

// Compare mounted paper only. A change above the viewport may translate an
// entire sheet without changing anything inside its two clipping bands.
struct SheetReuse: Decodable {
    struct Box: Decodable {
        let top, bottom, left, width: Double
        let id: Int?
    }
    struct Sheet: Decodable {
        let index, top, bottom, line: Int
        let label, kind: String?
        let header: Band?
        let boxes: [Box]

        func matches(_ other: Sheet) -> Bool {
            guard line == other.line, label == other.label, kind == other.kind,
                  Double(bottom) - Double(top) == Double(other.bottom) - Double(other.top),
                  header?.top == other.header?.top, header?.bottom == other.header?.bottom,
                  boxes.count == other.boxes.count else { return false }
            for (a, b) in zip(boxes, other.boxes) {
                guard a.id != nil, a.id == b.id, a.left == b.left, a.width == b.width,
                      a.top - Double(top) == b.top - Double(other.top),
                      a.bottom - Double(top) == b.bottom - Double(other.top) else { return false }
            }
            return true
        }
    }
    struct Snapshot: Decodable {
        let style: Int
        let sheets: [Sheet]
    }
    let previous, next: Snapshot

    func indices() -> [Int] {
        guard previous.style == next.style else { return [] }
        var old = [Int: Sheet]()
        for sheet in previous.sheets { old[sheet.index] = sheet }
        return next.sheets.compactMap { sheet in
            old[sheet.index]?.matches(sheet) == true ? sheet.index : nil
        }
    }
}
