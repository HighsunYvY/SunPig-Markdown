import Foundation

/// CodeMirror owns the regular expression dialect and replacements. Retain
/// only UTF-16 offsets and a revision number for selection changes and wraparound.
struct SearchNavigation {
    struct Request: Decodable {
        let bounds:[Int]?
        let revision:Int?
        let from,to:Int
    }
    struct Position: Encodable {
        let revision:Int
        let current:Int?
        let previous,next,reveal:Int
    }
    struct Query: Encodable {
        let search:String
        let regexp:Bool
        init(_ selected:String) {
            regexp = selected.contains("\n")
            guard regexp else { search = selected; return }
            // CodeMirror compiles Unicode ECMAScript regexes, where a bare
            // closing bracket is invalid even if the opening bracket is escaped.
            var pattern = ""
            for c in selected.unicodeScalars {
                if c == "\n" { pattern += "\\n"; continue }
                if #".*+?^$(){}|[]\"#.unicodeScalars.contains(c) { pattern.append("\\") }
                pattern.unicodeScalars.append(c)
            }
            search = pattern
        }
    }
    private var bounds = [Int]()
    private var revision = 0
    mutating func position(_ request:Request) throws -> Position? {
        if let offsets = request.bounds {
            guard offsets.count.isMultiple(of:2) else { throw PageSolver.Failure.invalid }
            var start = 0
            for i in stride(from:0,to:offsets.count,by:2) {
                guard offsets[i] >= start, offsets[i+1] >= offsets[i] else { throw PageSolver.Failure.invalid }
                start = offsets[i]
            }
            bounds = offsets
            revision &+= 1
        } else if request.revision != revision { return nil }
        let count = bounds.count / 2
        guard count > 0 else { return nil }
        var lo = 0, hi = count
        while lo < hi {
            let mid = (lo+hi)/2
            if bounds[2*mid] < request.from { lo = mid+1 } else { hi = mid }
        }
        let selected = lo < count && bounds[2*lo] == request.from && bounds[2*lo+1] == request.to
        return Position(revision:revision,current:selected ? lo : nil,previous:(lo+count-1)%count,
                        next:(lo+(selected ? 1 : 0))%count,reveal:lo%count)
    }
}
