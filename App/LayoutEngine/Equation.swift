import Foundation

struct FormulaWidth: Decodable {
    let width, needed: Double
    let gutter, widest: Double?
    struct Fit: Encodable {
        let wrap: Bool
        let scale: Double
    }
    func fit() -> Fit {
        let extra = 2 * (gutter ?? 0)
        let wrap = widest != nil && width < Equation.minimum * (needed + extra)
        let total = (wrap ? widest! : needed) + extra
        return Fit(wrap: wrap, scale: total > width && width > 0 ? width / total : 1)
    }
}

struct Equation: Decodable {
    static let minimum = 0.9
    let room, height, size, extra, zoom: Double
    let source: String
    var explicitOnly: Bool?
    struct Parts: Encodable {
        let begin, body, end, tag: String
        let cuts: [[Int]]
        let preferred: [Int]
    }
    struct Plan: Encodable {
        var scale, fallback: Double?
        var limits = [Double]()
        var parts: Parts?
    }
    func fit() -> Plan {
        var result = Plan()
        if explicitOnly == true {
            result.parts = derivation()
            return result
        }
        guard size > 0, room < extra + size else { return result }
        let scale = zoom * (room-extra) / size
        if scale >= Self.minimum { result.scale = scale }
        if room >= 60 { result.limits.append(room - 2) }
        if size + extra > height {
            if room < height { result.limits.append(height - 2) }
            if height > extra { result.fallback = zoom * (height-extra) / size }
        }
        if !result.limits.isEmpty { result.parts = derivation() }
        return result
    }

    // NSString offsets are UTF-16, as are DOM text and JS slice indices.
    // Only the outer alignment may split. Preserve nested matrices and tags.
    private func derivation() -> Parts? {
        guard source.hasPrefix("\\begin{"), source.contains("\\\\"),
              source.range(of: #"\\(?:[egx]?def|(?:re)?newcommand|providecommand|let|global|verb|cr)\b|%"#, options:.regularExpression) == nil
        else { return nil }
        let expression = #"^(\\begin\{(align(?:ed)?(?:at)?\*?|gather(?:ed|\*)?|split)\})([\s\S]*?)(\\end\{\2\})(\s*\\tag\*?\s*\{[\s\S]*\})?$"#
        let text = source as NSString
        guard let regex = try? NSRegularExpression(pattern: expression),
              let m = regex.firstMatch(in: source, range: NSRange(location: 0, length: text.length)) else { return nil }
        func part(_ i: Int) -> String {
            m.range(at: i).location == NSNotFound ? "" : text.substring(with: m.range(at: i))
        }
        var begin = part(1), body = part(3) as NSString
        if part(2).replacingOccurrences(of: "*", with: "").hasSuffix("at") {
            let pairs = body.range(of: #"^\s*\{\s*\d+\s*\}"#, options: .regularExpression)
            guard pairs.location == 0 else { return nil }
            begin += body.substring(with: pairs)
            body = body.substring(from: pairs.length) as NSString
        }
        let tokens = #"\\(?:begin|end)\{[^{}]+\}|(?:\\displaybreak(?:\[([0-4])\])?\s*)?\\\\\*?(?:\[[^\]]*\])?|\\.|[{}]"#
        guard let parser = try? NSRegularExpression(pattern: tokens) else { return nil }
        var cuts = [[Int]](), weights = [Int](), depth = 0, previous = 0
        for match in parser.matches(in: body as String, range: NSRange(location: 0, length: body.length)) {
            let word = body.substring(with: match.range)
            if word == "{" || word.hasPrefix("\\begin{") { depth += 1 }
            if word == "}" || word.hasPrefix("\\end{") { depth -= 1 }
            guard depth >= 0 else { return nil }
            if depth == 0 && (word.hasPrefix("\\\\") || word.hasPrefix("\\displaybreak")) {
                let start = match.range.location
                let row = body.substring(with: NSRange(location: previous, length: start-previous))
                if row.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
                previous = NSMaxRange(match.range)
                let level = match.range(at: 1)
                let weight = word.contains("\\\\*") ? -1 : level.location != NSNotFound
                    ? Int(body.substring(with: level)) ?? 0 : word.hasPrefix("\\displaybreak") ? 4 : 0
                cuts.append([start, previous])
                weights.append(weight)
            }
        }
        if body.substring(from: previous).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { _ = cuts.popLast() }
        guard depth == 0 else { return nil }
        // Explicit page breaks may leave one row. Automatic cuts keep two per side.
        let legal = cuts.indices.filter { i in
            explicitOnly == true ? weights[i] == 4 : i > 0 && i+1 < cuts.count && weights[i] >= 0
        }
        guard !legal.isEmpty else { return nil }
        let chosen = explicitOnly == true ? [legal[0]] : legal
        let preferred = chosen.indices.filter { weights[chosen[$0]] > 0 }.sorted {
            let a = weights[chosen[$0]], b = weights[chosen[$1]]
            return a == b ? $0 > $1 : a > b
        }
        return Parts(begin: begin, body: body as String, end: part(4), tag: part(5),
                     cuts: chosen.map { cuts[$0] }, preferred: preferred)
    }
}
