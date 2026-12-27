import CoreGraphics
import CoreText
import Foundation
import zlib

/// Quartz sometimes encodes the shared CJK glyph for 行 as the radical ⾏
/// when it builds a PDF font subset. Keep the glyphs and positions untouched.
/// Only process the classic xref layout emitted by our own CGContext.
enum PDFText {
    static func preservingCharacters(in pdf: Data, source: String, plan: PagePlan, info: ReportInfo,
                                     range: Range<Int>? = nil) -> Data {
        // A page range can contain characters found only in the running header
        // or cover. Use the same character set as the full document.
        var characters = Set(source.utf16)
        for sample in plan.glyphs ?? [] { characters.formUnion(sample.text.utf16) }
        for field in [info.title, info.author, info.date, info.header, info.footer] {
            characters.formUnion(field.utf16)
        }
        let pageLabels = plan.slices[range ?? plan.slices.indices].compactMap(\.label)
        let hasHan = characters.contains(where: { (0x3400...0x9fff).contains($0) })
        guard hasHan || !pageLabels.isEmpty,
              let marker = pdf.range(of: Data("startxref\n".utf8), options: .backwards),
              let xref = Int(String(decoding: pdf[marker.upperBound...].prefix(while: { $0 != 10 }), as: UTF8.self)),
              xref > 0, xref < marker.lowerBound,
              let section = String(data: pdf[xref..<marker.lowerBound], encoding: .ascii),
              section.hasPrefix("xref\n0 "), let trailer = section.range(of: "trailer\n<<"),
              !section.contains("/Prev") else { return pdf }

        let lines = section[..<trailer.lowerBound].split(separator: "\n")
        guard lines.count > 3, Int(lines[1].dropFirst(2)) == lines.count - 2 else { return pdf }
        let offsets = lines.dropFirst(2).map { Int($0.prefix(10)) ?? 0 }
        var maps = [Int: String]()
        for offset in offsets where hasHan && offset > 0 && offset < xref {
            let prefix = String(decoding: pdf[offset..<min(xref, offset+64)], as: UTF8.self)
            guard prefix.contains("/LastChar") || prefix.contains("/Type /Font"),
                  let end = pdf.range(of: Data("endobj".utf8), in: offset..<min(xref, offset+16384)),
                  let dictionary = String(data: pdf[offset..<end.lowerBound], encoding: .ascii) else { continue }
            guard let id = integer(after: "/ToUnicode", in: dictionary), offsets.indices.contains(id) else { continue }
            if dictionary.contains("PingFang") { maps[id] = "PingFangSC-Regular" }
            if dictionary.contains("Songti") { maps[id] = "STSongti-SC-Regular" }
            if dictionary.contains("STHeitiSC-Medium") { maps[id] = "STHeitiSC-Medium" }
        }

        // Keep labels and ToUnicode repairs in a single incremental update.
        // Re-serializing through PDFKit could change links and vector content.
        var output = pdf
        // Quartz reserves object numbers for unused resources but marks some
        // as live at byte zero. Retire only those empty slots in the original
        // fixed-width table. Object offsets and the /Prev pointer stay exact.
        let entriesStart = xref + lines[0].utf8.count + lines[1].utf8.count + 2
        for (id, line) in lines.dropFirst(2).enumerated() where id != 0 && line == "0000000000 00000 n " {
            let start = entriesStart + id * 20
            guard start + 20 <= marker.lowerBound,
                  output[start..<(start + 20)].elementsEqual("0000000000 00000 n \n".utf8) else { continue }
            output.replaceSubrange(start..<(start + 20), with: "0000000000 65535 f \n".utf8)
        }
        var updates = [Int: Int]()
        if let labels = labelDictionary(pageLabels),
           let root = integer(after: "/Root", in: section), offsets.indices.contains(root) {
            let start = offsets[root]
            if start > 0, start < xref,
               let end = pdf.range(of: Data("\nendobj".utf8), in: start..<min(xref, start + 16384)),
               var catalog = String(data: pdf[start..<end.lowerBound], encoding: .ascii),
               catalog.hasPrefix("\(root) 0 obj\n<<"), !catalog.contains("/PageLabels"),
               let type = catalog.range(of: "/Type /Catalog") {
                catalog.insert(contentsOf: " " + labels, at: type.upperBound)
                updates[root] = output.count
                output.append(contentsOf: (catalog + "\nendobj\n").utf8)
            }
        }
        var aliasesByFont = [String: [UInt16: UInt16]]()
        for (id, font) in maps.sorted(by: { $0.key < $1.key }) {
            if aliasesByFont[font] == nil { aliasesByFont[font] = aliases(for: characters, fontName: font) }
            guard let mapping = aliasesByFont[font], !mapping.isEmpty,
                  let text = cmap(pdf, id: id, offset: offsets[id]),
                  let corrected = correct(text, mapping) else { continue }
            updates[id] = output.count
            output.append(contentsOf: "\(id) 0 obj\n<< /Length \(corrected.utf8.count) >>\nstream\n".utf8)
            output.append(contentsOf: corrected.utf8)
            output.append(contentsOf: "\nendstream\nendobj\n".utf8)
        }
        guard !updates.isEmpty else { return output }
        let entries = updates.sorted { $0.key < $1.key }.map { id, offset in
            "\(id) 1\n" + String(format: "%010lld 00000 n \n", Int64(offset))
        }.joined()
        let table = output.count
        let tail = section[trailer.upperBound...]
        output.append(contentsOf: "xref\n0 1\n0000000000 65535 f \n\(entries)trailer\n<< /Prev \(xref) \(tail)startxref\n\(table)\n%%EOF\n".utf8)
        guard let data = CGDataProvider(data: output as CFData), let check = CGPDFDocument(data),
              pageLabels.isEmpty || check.numberOfPages == pageLabels.count else { return pdf }
        return output
    }

    // Reuse the exact cover and Roman labels from the layout. Decimal labels
    // form one continuous range even if only a selection of pages is exported.
    private static func labelDictionary(_ labels: [String]) -> String? {
        guard !labels.isEmpty else { return nil }
        var ranges = [String]()
        for (index, label) in labels.enumerated() {
            if let start = Int(label), start > 0 {
                ranges.append("\(index) << /S /D /St \(start) >>")
                break
            }
            guard label.allSatisfy({ "IVXLCDM".contains($0) }) else { return nil }
            ranges.append("\(index) << /P (\(label)) >>")
        }
        return "/PageLabels << /Nums [\(ranges.joined(separator: " "))] >>"
    }

    // Repair only unambiguous pairs present in this document. A literal radical
    // in a linguistic document must never be changed into an ideograph.
    private static func aliases(for characters: Set<UInt16>, fontName: String) -> [UInt16: UInt16] {
        let han = characters.filter { (0x3400...0x9fff).contains($0) }
        guard !han.isEmpty else { return [:] }
        let font = CTFontCreateWithName(fontName as CFString, 14, nil)
        let codes = Array(han) + Array(UInt16(0x2e80)...UInt16(0x2fd5))
        var glyphs = [CGGlyph](repeating: 0, count: codes.count)
        CTFontGetGlyphsForCharacters(font, codes, &glyphs, codes.count)
        var seen = [CGGlyph: UInt16]()
        var result = [UInt16: UInt16]()
        for (code, glyph) in zip(codes, glyphs) where glyph != 0 {
            if code >= 0x3400 {
                seen[glyph] = seen[glyph] == nil ? code : 0
            } else if !characters.contains(code), let original = seen[glyph], original != 0 {
                result[code] = original
            }
        }
        return result
    }

    // PDFKit and the original Quartz output can order and wrap keys differently.
    private static func integer(after key: String, in dictionary: String) -> Int? {
        guard let range = dictionary.range(of: key) else { return nil }
        let rest = dictionary[range.upperBound...].drop(while: { $0.isWhitespace })
        return Int(rest.prefix(while: { $0.isNumber }))
    }

    private static func cmap(_ pdf: Data, id: Int, offset: Int) -> String? {
        guard offset > 0, offset < pdf.count,
              let header = pdf.range(of: Data("\nstream\n".utf8), in: offset..<min(pdf.count, offset+128)),
              let info = String(data: pdf[offset..<header.lowerBound], encoding: .ascii),
              info.hasPrefix("\(id) 0 obj\n<<"), info.contains("/Filter /FlateDecode"),
              let count = integer(after: "/Length", in: info),
              count > 0, count < 65536, count <= pdf.count-header.upperBound else { return nil }
        var length: uLongf = 65536
        var bytes = [UInt8](repeating: 0, count: Int(length))
        let status = pdf.withUnsafeBytes { buffer -> Int32 in
            guard let start = buffer.bindMemory(to: UInt8.self).baseAddress else { return Z_DATA_ERROR }
            return uncompress(&bytes, &length, start + header.upperBound, uLong(count))
        }
        guard status == Z_OK, let text = String(bytes: bytes.prefix(Int(length)), encoding: .ascii),
              text.contains("begincmap"), text.contains("endcmap") else { return nil }
        return text
    }

    private static func correct(_ text: String, _ mapping: [UInt16: UInt16]) -> String? {
        var changed = false
        var lines = text.components(separatedBy: "\n")
        for (i, line) in lines.enumerated() where line.hasPrefix("<") {
            let fields = line.split(whereSeparator: { $0 == "<" || $0 == ">" })
            guard fields.count == 3, fields[0] == fields[1], fields[2].count == 4,
                  let code = UInt16(fields[2], radix: 16), let original = mapping[code] else { continue }
            lines[i] = "<\(fields[0])><\(fields[1])><\(String(original, radix: 16))>"
            changed = true
        }
        return changed ? lines.joined(separator: "\n") : nil
    }
}
