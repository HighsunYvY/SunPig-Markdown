import Foundation

/// UTC instants are integral milliseconds. Validate the civil date before
/// applying the explicit offset so invalid calendar days cannot roll over.
struct ChartTimeline: Decodable {
    struct Record:Decodable { let a,b,lane:String? }
    struct Span:Encodable { let a,b:Double; let lane,index:Int }
    struct Tick:Encodable { let n:Double; let text:String }
    struct Plan:Encodable {
        let lanes:[String], spans:[Span]
        var caption:String?
        var ticks:[Tick]?
    }
    let records:[Record]
    let formatted:Bool
    private static let iso = try! NSRegularExpression(pattern:#"^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,3}))?)?(?:Z|([+-])((?:0[0-9]|1[0-3]):[0-5][0-9]|14:00)))?$"#)
    private static let utc:Calendar = {
        var calendar = Calendar(identifier:.iso8601)
        calendar.timeZone = TimeZone(secondsFromGMT:0)!
        return calendar
    }()
    private func instant(_ raw:String, row:Int) throws -> Double {
        let error = LayoutFailure("第 \(row+1) 行请使用数值、YYYY-MM-DD 或带 Z、±HH:mm 时区的 ISO 日期时间。")
        guard let parts = raw.stripped.captures(Self.iso) else { throw error }
        func n(_ i:Int) -> Int { Int(parts[i]) ?? 0 }
        let d = DateComponents(year:n(1),month:n(2),day:n(3),hour:n(4),minute:n(5),second:n(6))
        guard d.isValidDate(in:Self.utc), let date = Self.utc.date(from:d) else { throw error }
        let zone = parts[9].split(separator:":").compactMap { Int($0) }
        let offset = zone.count == 2 ? (zone[0]*60+zone[1])*(parts[8]=="-" ? -1 : 1) : 0
        let fraction = Int((parts[7]+"000").prefix(3)) ?? 0
        let ms = (date.timeIntervalSince1970*1000).rounded()+Double(fraction-offset*60000)
        guard ms >= -62167219200000 && ms < 253402300800000 else { throw error }
        return ms
    }
    func plan() throws -> Plan {
        guard let first = records.first, records.count <= 32 else { throw PageSolver.Failure.invalid }
        let dated = !ChartNumber.numeric((first.a ?? "").stripped)
        if dated && formatted { throw LayoutFailure("日期时间线以 UTC 标记原始时间，请移除数值格式、单位及 range。") }
        var spans = [Span](), lanes = [String]()
        for (i,item) in records.enumerated() {
            func value(_ s:String?) throws -> Double {
                guard let text = s, !text.stripped.isEmpty else { throw LayoutFailure("第 \(i+1) 行时间线需要起点和终点。") }
                return try dated ? instant(text,row:i) : ChartValue.text(text).value("第 \(i+1) 行")
            }
            if let lane = item.lane, !lanes.contains(lane) { lanes.append(lane) }
            guard lanes.count <= 8 else { throw LayoutFailure("时间线最多 8 条泳道，请先筛选分组。") }
            let a = try value(item.a), b = try value(item.b)
            guard a <= b else { throw LayoutFailure("第 \(i+1) 行事件终点早于起点。") }
            spans.append(Span(a:a,b:b,lane:lanes.firstIndex(of:item.lane ?? "") ?? 0,index:i))
        }
        spans.sort { $0.lane < $1.lane }
        var plan = Plan(lanes:lanes,spans:spans)
        guard dated else { return plan }
        let values = Set(spans.flatMap { [$0.a,$0.b] }).sorted()
        let dates = values.map { Date(timeIntervalSince1970:$0/1000) }
        let same = Self.utc.isDate(dates[0],inSameDayAs:dates[dates.count-1])
        func has(_ unit:Int) -> Bool { values.contains { Int64($0) % Int64(unit) != 0 } }
        let time = has(86400000)
        let format = DateFormatter()
        format.locale = Locale(identifier:"en_US_POSIX")
        format.calendar = Self.utc
        format.timeZone = Self.utc.timeZone
        format.dateFormat = "yyyy-MM-dd"
        plan.caption = (same && time ? format.string(from:dates[0])+" " : "")+"UTC"
        if time { format.dateFormat = (same ? "" : "yyyy-MM-dd ")+"HH:mm"+(has(1000) ? ":ss.SSS" : has(60000) ? ":ss" : "") }
        plan.ticks = zip(values,dates).map { Tick(n:$0,text:format.string(from:$1)) }
        return plan
    }
}
