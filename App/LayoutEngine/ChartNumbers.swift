import Foundation

/// Convert a decimal token to significant digits and a decimal exponent.
/// Retain the lexical value for labels; multiplying a binary Double by 100
/// before rounding can turn 0.29 into a spurious string of nines.
struct ChartNumber {
    private static let pattern = try! NSRegularExpression(pattern:#"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?$"#)
    static func numeric(_ s:String) -> Bool {
        pattern.firstMatch(in:s,range:NSRange(location:0,length:s.utf16.count)) != nil
    }
    private var digits:[UInt8]
    private var power:Int
    private let negative:Bool
    init(_ s:String) {
        let parts = s.utf8.split(whereSeparator:{ $0 == 69 || $0 == 101 })
        let body = parts.first ?? s.utf8.prefix(0)
        negative = body.first == 45
        let decimals = body.firstIndex(of:46).map { body.distance(from:$0,to:body.endIndex)-1 } ?? 0
        let exponent = parts.count == 2 ? Int(String(decoding:parts[1],as:UTF8.self)) ?? 0 : 0
        var d = Array(body.filter { $0 >= 48 && $0 <= 57 }.drop(while:{ $0 == 48 }))
        power = d.isEmpty ? 0 : min(10000000,max(-10000000,exponent))+d.count-decimals-1
        while d.last == 48 { d.removeLast() }
        digits = d
    }
    static func issue(_ raw:String) -> String? {
        let s = raw.stripped
        guard !s.isEmpty else { return "finite" }
        if s.utf8.count <= 15, Int64(s) != nil { return nil }
        guard let value = Double(s), value.isFinite, numeric(s) else { return "finite" }
        if s == String(value) { return nil }
        let actual = ChartNumber(s)
        if value == 0 { return actual.digits.isEmpty ? nil : "finite" }
        let back = ChartNumber(String(value))
        return actual.digits == back.digits && actual.power == back.power ? nil : "precision"
    }
    private mutating func round(_ count:Int) {
        guard count < digits.count else { return }
        if count < 0 { digits = []; power = 0; return }
        let carry = digits[count] >= 53
        digits.removeLast(digits.count-count)
        if carry {
            while digits.last == 57 { digits.removeLast() }
            if digits.isEmpty { digits = [49]; power += 1 }
            else { digits[digits.count-1] += 1 }
        }
        while digits.last == 48 { digits.removeLast() }
        if digits.isEmpty { power = 0 }
    }
    func text(percent:Bool = false, fixed:Int? = nil, significant:Int? = nil,
              axis:Bool = false, exact:Bool = false) -> String {
        var number = self
        if percent && !digits.isEmpty { number.power += 2 }
        let compact = axis && !exact && fixed == nil
        let scientific = exact ? (number.power < -6 || number.power >= 21) :
            compact ? (number.power < -4 || number.power >= 7) :
            number.power >= 15 || (fixed == nil && number.power < -6)
        if let fixed { number.round((scientific ? 1 : number.power+1)+fixed) }
        else if let significant { number.round(significant) }
        else if compact { number.round(scientific ? 5 : 7) }
        let d = String(decoding:number.digits,as:UTF8.self), decimal = scientific ? 1 : number.power+1
        var whole = decimal <= 0 || d.isEmpty ? "0" : String(d.prefix(decimal))+String(repeating:"0",count:max(0,decimal-d.count))
        if compact && !scientific && whole.count > 3 {
            var i = whole.count-3
            while i > 0 { whole.insert(",",at:whole.index(whole.startIndex,offsetBy:i)); i -= 3 }
        }
        var fraction = String(repeating:"0",count:max(0,-decimal))+d.dropFirst(max(0,decimal))
        if let fixed { fraction += String(repeating:"0",count:max(0,fixed-fraction.count)) }
        let suffix = scientific ? "e"+((compact || exact) && number.power >= 0 ? "+" : "")+String(number.power) : ""
        return (negative ? (axis ? "−" : "-") : "")+whole+(fraction.isEmpty ? "" : "."+fraction)+suffix
    }
}

struct ChartLabelValues:Decodable {
    let values:[Double]
    let format:String?
    let digits:Int?
    let ticks:Bool
    func labels() throws -> [String] {
        guard (0...9).contains(digits ?? 0) else { throw PageSolver.Failure.invalid }
        let scaled = format == "pp" || format == "percent"
        let suffix = format == "pp" ? " pp" : scaled ? "%" : ""
        guard !scaled || values.allSatisfy({ ($0*100).isFinite }) else { throw LayoutFailure("数值超出显示范围。") }
        let decimals = values.map { ChartNumber(String($0)) }
        func labels(_ precision:Int? = nil, exact:Bool = false) -> [String] {
            decimals.map { $0.text(percent:scaled,fixed:digits,significant:precision,axis:true,exact:exact)+suffix }
        }
        let initial = labels()
        if ticks {
            if Set(initial).count == values.count { return initial }
            if digits != nil { throw LayoutFailure("xDigits 会使横轴刻度重复，请增加小数位。") }
            for p in 8...17 {
                let next = labels(p,exact:true)
                if Set(next).count == values.count { return next }
            }
            throw LayoutFailure("刻度过于接近，请调整单位。")
        }
        if digits != nil { return initial }
        let count = Set(values).count
        if count > 120 { throw LayoutFailure("数值标签过多，请关闭 values 或减少数据点。") }
        return Set(initial).count < count ? labels(exact:true) : initial
    }
}

struct ChartClipboard:Decodable {
    let rows:[[String]]
    private static let special = try! NSRegularExpression(pattern:#"^(?:[\s\p{Cc}\p{Cf}]+)"#)
    private func escape(_ value:String) -> String {
        let start = Self.special.stringByReplacingMatches(in:value,range:NSRange(location:0,length:value.utf16.count),withTemplate:"")
        let number = start.hasSuffix("%") ? String(start.dropLast()) : start
        let protected = (start.first.map { "=+-@＝＋－＠".contains($0) } == true && !ChartNumber.numeric(number))
            || start.hasPattern(#"^[-+]?(?:0[0-9]+|[0-9]{16,}|[0-9]+/[0-9]+)$"#)
        let raw = protected ? "'"+value : value
        return raw.contains(where: { "\"\t\r\n".contains($0) }) || raw.contains("\r\n") ?
            "\""+raw.replacingOccurrences(of:"\"",with:"\"\"")+"\"" : raw
    }
    func text() throws -> String {
        guard rows.reduce(0,{ $0+$1.count }) <= 250256 else { throw LayoutFailure("所选数据超过 25 万个单元格。") }
        return rows.map { $0.map(escape).joined(separator:"\t") }.joined(separator:"\n")
    }
}
