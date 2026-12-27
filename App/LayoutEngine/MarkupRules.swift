import Foundation

// Lezer and markdown-it both require synchronous inline rules. Install the
// same grammar in each parser before starting either document view.
struct MarkupRules: Encodable {
    struct Math: Encodable {
        let open, close, body: String
        let display: Bool
    }
    let math = [
        Math(open:"$$",close:"$$",body:#"^(?:\\[\s\S]|(?!\$\$)[^\\])+(?=\$\$)"#,display:true),
        Math(open:"\\[",close:"\\]",body:#"^(?:\\(?!\])[\s\S]|[^\\])+(?=\\\])"#,display:true),
        Math(open:"\\(",close:"\\)",body:#"^(?:\\(?!\))[^\n]|[^\\\n])+(?=\\\))"#,display:false),
        Math(open:"$",close:"$",body:#"^(?![\s$])(?:\\[^\n]|[^\\$\n])+(?<!\s)(?=\$(?![0-9$]))"#,display:false)
    ]
    let label = #"\\label\{(eq:[\p{L}\p{N}_.-]{1,112})\}\s*$"#
    let reference = #"^\[@((?:fig|tbl|eq|sec|page):[\p{L}\p{N}_.:-]{1,120})\](?![\[(])"#
    let directive = #"^<!--[ \t]*(pagebreak|sunpig:(?:keep|endkeep|figure (?:auto|here|top|bottom)))[ \t]*-->$"#
    let limit = 16384
}

struct RenderResources: Decodable {
    struct Item: Decodable {
        let kind:String
        let text, url, info:String?
        let lines:Int?
    }
    struct Result: Encodable {
        var image:ImageLabel?
        var path:String?
        var local, allowed:Bool?
        var language, chart:String?
        var closed, diagram, unsupported:Bool?
    }
    let items:[Item]
    private static let aliases = ["js":"javascript","ts":"typescript","py":"python","yml":"yaml",
        "zsh":"shellscript","sh":"shellscript","shell":"shellscript","bash":"shellscript","c++":"cpp","rs":"rust","golang":"go"]
    private static let dataImage = try! NSRegularExpression(pattern:#"(?i)^data:image/(?:png|gif|jpe?g|webp);base64,[a-z0-9+/]+={0,2}\z"#)
    private static func image(_ src:String) -> String? {
        if src.prefix(5).lowercased() == "data:" {
            guard src.utf16.count <= 2_800_000,
                  dataImage.firstMatch(in:src,range:NSRange(location:0,length:src.utf16.count)) != nil else { return nil }
            return src
        }
        guard let path = String(src.prefix { $0 != "?" && $0 != "#" }).removingPercentEncoding,
              !path.isEmpty, !path.hasPrefix("/"), !path.hasPattern(#"[:\\\x00-\x1f]"#),
              !path.components(separatedBy:"/").contains("..") else { return nil }
        return path
    }
    func plan() -> [Result] {
        items.map { item in
            let text = item.text ?? "", url = item.url ?? ""
            switch item.kind {
            case "image": return Result(image:ImageLabel(text),path:Self.image(url))
            case "link_open":
                let local = !url.isEmpty && !url.hasPattern(#"(?i)^(?:#|[a-z][a-z0-9+.-]*:|[\\/])"#)
                return Result(local:local,allowed:local || url.hasPattern(#"(?i)^(?:#|https?://|mailto:)"#))
            default:
                let info = (item.info ?? "").stripped
                let name = info.prefix { !$0.isWhitespace }.lowercased()
                let content = text.hasSuffix("\n") ? String(text.dropLast()) : text
                let lines = content.components(separatedBy:"\n")
                let complete = item.lines == 2 + (text.isEmpty ? 0 : lines.count)
                let chart = complete && info.hasPattern(#"^chart(?:\s+[a-z]+)?$"#)
                let highlight = text.utf16.count <= 32768 && !lines.contains { $0.utf16.count > 2048 }
                return Result(language:highlight ? Self.aliases[name] ?? name : nil,
                              chart:chart ? String(info.dropFirst(5)).stripped : nil,closed:complete,
                              diagram:complete && info.lowercased()=="mermaid",
                              unsupported:info.hasPattern(#"(?i)^(chart|mermaid)\b"#))
            }
        }
    }
}

/// Analyze only the text around the caret, including an unfinished display
/// equation split across Markdown paragraphs. Return positions, never HTML.
struct FormulaContext: Decodable {
    let source:String
    let base, head:Int
    struct Match:Encodable {
        let start,from,to:Int
        let display:Bool
        var missing:String?
    }
    func inspect() throws -> [Match] {
        let text = source as NSString, caret = head-base
        guard base >= 0, caret >= 0, caret <= text.length else { throw PageSolver.Failure.invalid }
        let line = text.lineRange(for:NSRange(location:caret,length:0))
        let left = line.location, right = NSMaxRange(line)-(NSMaxRange(line)>0 && text.character(at:NSMaxRange(line)-1)==10 ? 1 : 0)
        let grammar = MarkupRules(), limit = grammar.limit+2
        func last(_ end:Int, _ from:Int, _ opens:[String]) -> Int? {
            let range = NSRange(location:from,length:end-from)
            return opens.map { text.range(of:$0,options:.backwards,range:range).location }.filter { $0 != NSNotFound }.max()
        }
        var result = [Match]()
        if var i = last(caret,max(left,caret-limit),["$","\\[","\\("]) {
            if i > left && text.character(at:i)==36 && text.character(at:i-1)==36 { i -= 1 }
            let before = text.substring(with:NSRange(location:i,length:caret-i))
            if let delimiter = grammar.math.first(where:{ before.hasPrefix($0.open) }) {
                let body = String(before.dropFirst(delimiter.open.count))
                let empty = body.isEmpty && text.substring(from:caret).hasPrefix(delimiter.close)
                if empty || (caret == right && (delimiter.open != "$" || (!body.hasPattern(#"^\s"#) && body.hasPattern(#"[\\^_{}=]"#)))) {
                    result.append(Match(start:base+i,from:base+i+delimiter.open.utf16.count,to:head,
                                        display:delimiter.display,missing:empty ? nil : delimiter.close))
                }
            }
        }
        guard let i = last(left,max(0,left-limit),["$$","\\["]) else { return result }
        let previous = text.lineRange(for:NSRange(location:i,length:0))
        let opener = text.substring(with:previous).stripped
        guard let delimiter = grammar.math.first(where:{ $0.display && $0.open==opener }) else { return result }
        let from = NSMaxRange(previous)
        let scope = NSRange(location:from,length:min(limit+1,text.length-from))
        let close = text.range(of:#"(?m)^[ \t]*(\$\$|\\\])[ \t]*$"#,options:.regularExpression,range:scope)
        if close.location != NSNotFound, close.location > caret, text.substring(with:close).stripped == delimiter.close {
            result.append(Match(start:base+i,from:base+from,to:base+close.location-1,display:true))
        } else if from == left, text.substring(with:line).stripped != delimiter.close {
            result.append(Match(start:base+i,from:base+from,to:base+right,display:true,missing:delimiter.close))
        }
        return result
    }
}
