import CoreText
import Foundation

/// Analyze text that actually reached the print DOM, including data labels.
/// Core Text runs are inspected in batches after layout, never on a keystroke.
enum GlyphCheck {
    struct Sample: Decodable, Sendable {
        let line: Int
        let text: String
    }

    static func issues(in samples: [Sample], format: ReportFormat) -> [PDFIssue] {
        let asian =
            format.chinese.isEmpty ? (format.style == .academic ? "Songti SC" : "PingFang SC") : format.chinese
        let western =
            format.english.isEmpty
            ? (format.style == .academic ? "Times New Roman" : "Helvetica Neue") : format.english
        var result: [PDFIssue] = []
        var reported = Set<String>()
        let available: Set<String> =
            (format.chinese.isEmpty && format.english.isEmpty)
            ? [] : Set((CTFontManagerCopyAvailableFontFamilyNames() as? [String] ?? []).map { $0.lowercased() })
        func report(_ text: String, at line: Int, key: String) {
            guard result.count < 8, reported.insert(key).inserted else { return }
            result.append(PDFIssue(line: max(1, line), message: text))
        }

        for (chinese, preferred) in [(true, asian), (false, western)] {
            let specified = !(chinese ? format.chinese : format.english).isEmpty
            let missing = specified && !available.contains(preferred.lowercased())
            let face =
                missing
                ? (chinese
                    ? (format.style == .academic ? "Songti SC" : "PingFang SC")
                    : (format.style == .academic ? "Times New Roman" : "Helvetica Neue")) : preferred
            let font = CTFontCreateWithName(face as CFString, format.points, nil)
            let actual = CTFontCopyFamilyName(font) as String
            var chars = ""
            var lines = [Int]()
            for sample in samples {
                for scalar in sample.text.unicodeScalars {
                    let value = scalar.value
                    let cjk =
                        (0x2e80...0x9fff).contains(value) || (0xf900...0xfaff).contains(value)
                        || (0x20000...0x323af).contains(value) || (0xff01...0xff60).contains(value)
                    if cjk != chinese || scalar.properties.isDefaultIgnorableCodePoint
                        || scalar.properties.isWhitespace || scalar.properties.generalCategory == .control
                    {
                        continue
                    }
                    chars.unicodeScalars.append(scalar)
                    lines.append(sample.line)
                    if value > 0xffff { lines.append(sample.line) }
                }
            }
            if missing {
                report("未安装 \(preferred)，将使用 \(actual) 等本机字体", at: lines.first ?? 1, key: "missing-" + preferred)
            }
            if chars.isEmpty { continue }
            let attributed = NSAttributedString(
                string: chars,
                attributes: [
                    NSAttributedString.Key(kCTFontAttributeName as String): font,
                    NSAttributedString.Key(kCTLigatureAttributeName as String): 0,
                ])
            let line = CTLineCreateWithAttributedString(attributed)
            let runs = CTLineGetGlyphRuns(line) as! [CTRun]
            for run in runs {
                let runAttributes = CTRunGetAttributes(run) as NSDictionary
                guard let obj = runAttributes[kCTFontAttributeName] else { continue }
                let used = obj as! CTFont
                let family = CTFontCopyFamilyName(used) as String
                let lastResort = (CTFontCopyPostScriptName(used) as String).lowercased().contains("lastresort")
                let count = CTRunGetGlyphCount(run)
                guard count > 0 else { continue }
                var glyphs = [CGGlyph](repeating: 0, count: count)
                var indices = [CFIndex](repeating: 0, count: count)
                CTRunGetGlyphs(run, CFRange(location: 0, length: 0), &glyphs)
                CTRunGetStringIndices(run, CFRange(location: 0, length: 0), &indices)
                for i in indices.indices where lines.indices.contains(indices[i]) {
                    let pos = indices[i]
                    let number = lines[pos]
                    let unrenderable = glyphs[i] == 0 || lastResort
                    if !unrenderable
                        && (!specified || missing || family == actual || reported.contains("fallback-" + family))
                    {
                        continue
                    }
                    let str = chars as NSString
                    let symbol = str.substring(with: str.rangeOfComposedCharacterSequence(at: pos))
                    if unrenderable {
                        let hex = String(symbol.unicodeScalars.first?.value ?? 0, radix: 16, uppercase: true)
                        report("字符 U+\(hex) 可能缺字，请检查字体", at: number, key: "glyph-" + hex)
                    } else {
                        report("「\(symbol)」回退到 \(family)", at: number, key: "fallback-" + family)
                    }
                }
            }
        }
        return result
    }
}
