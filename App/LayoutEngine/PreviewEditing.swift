import Foundation

// The Markdown parser supplies token boundaries, never rendered HTML. All
// offsets crossing this boundary are UTF-16, including selections in WebKit.
struct PreviewField: Decodable {
    enum Kind: String, Codable { case text, math, chart, code, table }
    struct Formula: Decodable { let begin: Int; let content: String }
    struct Caret: Decodable { let runs: [String]; let offset: Int }
    struct Range: Encodable {
        let from, to: Int
        let kind: Kind
        let offset: Int
        var row: Int?
    }

    let start: Int
    let raw: String
    let kind: Kind
    let content: String?
    let formula: Formula?
    let heading, item, task, abstract: Bool?
    let caret: Caret?
    let line, rowLine: Int?

    private func cursor(in source: NSString) -> Int {
        // Walk visible runs in order. In "x **x** x" the same text occurs
        // three times, and a click on the bold run belongs to the second x.
        guard let caret, !caret.runs.isEmpty else { return source.length }
        var cursor = 0
        for (index, run) in caret.runs.enumerated() {
            let span = source.range(of: run, options: .literal,
                                    range: NSRange(location: cursor, length: source.length - cursor))
            if index == caret.runs.count - 1 {
                guard span.location != NSNotFound, (0...span.length).contains(caret.offset) else { break }
                return span.location + caret.offset
            }
            if span.location != NSNotFound { cursor = NSMaxRange(span) }
        }
        return source.length
    }

    func resolve() -> Range? {
        let text = raw as NSString
        guard start >= 0, start <= Int.max - text.length else { return nil }
        func field(_ lower: Int, _ upper: Int, _ type: Kind, offset: Int? = nil) -> Range? {
            guard lower >= 0, lower <= upper, upper <= text.length else { return nil }
            return Range(from: start + lower, to: start + upper, kind: type, offset: offset ?? upper - lower)
        }
        switch kind {
        case .table:
            var range = field(0, text.length, kind)
            if let line, let rowLine, line > 0, rowLine >= line {
                // The delimiter row has no corresponding HTML row. Continued
                // tables may mount only a window of rows on the target sheet.
                range?.row = max(0, rowLine - line - 1)
            }
            return range
        case .code, .chart:
            let first = text.range(of: "\n"), last = text.range(of: "\n", options: .backwards)
            guard first.location != NSNotFound else { return nil }
            return field(NSMaxRange(first), last.location, kind)
        case .math, .text: break
        }
        guard let content, !content.isEmpty else { return nil }
        let match = text.range(of: content, options: item == true ? [.literal, .backwards] : .literal)
        guard match.location != NSNotFound else { return nil }
        var lower = match.location, upper = NSMaxRange(match)
        let body = content as NSString
        func pattern(_ expression: String) -> NSRange? {
            let r = body.range(of: expression, options: .regularExpression)
            return r.location == NSNotFound ? nil : r
        }
        if kind == .math {
            if let label = pattern(#"\s*\\label\{eq:[\p{L}\p{N}_.-]{1,112}\}\s*$"#) {
                upper = lower + label.location
            }
            return field(lower, upper, .math)
        }
        if heading == true, let tag = pattern(#"\s+\{#sec:[\p{L}\p{N}_.-]{1,112}\}\s*$"#) {
            upper = lower + tag.location
        }
        if task == true, let marker = pattern(#"^\[[ xX]\]\s+"#) { lower += marker.length }
        if abstract == true, let marker = pattern(#"(?i)^(?:\*\*|__|\*|_)?(?:摘要|Abstract)[：:]?(?:\*\*|__|\*|_)?[\s：:]*"#) {
            lower += marker.length
        }
        guard lower <= upper else { return nil }
        if let formula {
            guard (0...match.length).contains(formula.begin) else { return nil }
            let begin = match.location + formula.begin, length = formula.content.utf16.count
            guard begin >= lower, length <= upper - begin,
                  text.compare(formula.content, options: .literal, range: NSRange(location: begin, length: length)) == .orderedSame
            else { return nil }
            return field(begin, begin + length, .math)
        }
        let editable = text.substring(with: NSRange(location: lower, length: upper - lower)) as NSString
        return field(lower, upper, kind, offset: cursor(in: editable))
    }
}

struct PreviewInput: Decodable {
    struct Change: Codable { let from, to: Int; let insert: String }
    struct Patch: Encodable { let changes: [Change]; let anchor, length: Int }
    let from, length, selection: Int
    let before, after: String
    let reference: Change?

    func patch() throws -> Patch {
        // Compare literal code units: canonically equivalent spellings can
        // differ in length, and emoji can share only the high surrogate.
        let a = Array(before.utf16), b = Array(after.utf16)
        guard length >= a.count, from >= 0, from <= length - a.count,
              length <= Int.max - b.count, (0...b.count).contains(selection) else {
            throw LayoutFailure("预览编辑范围已失效。")
        }
        let limit = min(a.count, b.count)
        var left = 0, right = 0
        while left < limit && a[left] == b[left] { left += 1 }
        if left > 0 && UTF16.isLeadSurrogate(a[left - 1]) { left -= 1 }
        while right < limit - left && a[a.count - 1 - right] == b[b.count - 1 - right] { right += 1 }
        if right > 0 && UTF16.isTrailSurrogate(a[a.count - right]) { right -= 1 }
        var changes = [Change(from: from + left, to: from + a.count - right,
                              insert: String(decoding: b[left..<(b.count - right)], as: UTF16.self))]
        var total = length - a.count + b.count
        if let reference {
            guard reference.from >= from + a.count, reference.to >= reference.from, reference.to <= length,
                  total <= Int.max - reference.insert.utf16.count else {
                throw LayoutFailure("图片引用范围已失效。")
            }
            changes.append(reference)
            total += reference.insert.utf16.count - (reference.to - reference.from)
        }
        return Patch(changes: changes, anchor: from + selection, length: total)
    }
}

struct ImageMapping: Decodable {
    struct Span: Encodable { let from, to: Int }
    struct Parts: Encodable {
        let caption, align, width: Span
        let reference: PreviewInput.Change?
    }
    let start: Int
    let alt: String
    let tail: String
    let visible: String?

    func resolve() -> Parts? {
        let text = alt as NSString
        guard start >= 0, start <= Int.max - text.length - 5 else { return nil }
        let from = start + 2, end = from + text.length
        let parsed = ImageLabel(alt)
        let label = parsed.label
        if let visible {
            let normalized = label.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            guard normalized.utf8.elementsEqual(visible.trimmingCharacters(in: .whitespacesAndNewlines).utf8) else {
                return nil
            }
        }
        // The first edit to a shortcut or collapsed image must make its
        // lookup key explicit, without altering a URL, title or named key.
        let reference = tail == "" || tail == "[]" ?
            PreviewInput.Change(from: end + 1, to: end + 1 + tail.utf16.count, insert: "[" + alt + "]") : nil
        let size = end - (parsed.width.map { $0.utf16.count+1 } ?? 0), alignment = from + label.utf16.count
        return Parts(caption: Span(from: from, to: alignment), align: Span(from: alignment, to: size),
                     width: Span(from: size, to: end), reference: reference)
    }
}
