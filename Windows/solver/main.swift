import Foundation

// One service per window preserves both page and chart caches. Requests are
// operation:JSON lines, exactly as sent by the shared editor.
var service = LayoutService()
let encoder = JSONEncoder()
let framed = CommandLine.arguments.dropFirst().contains("--framed-v2")
let output = FileHandle.standardOutput

// The result is already JSON. Send it directly instead of escaping the whole
// document a second time. SP2, status byte, UInt32LE byte count, UTF-8 body.
func writeFrame(_ reply: LayoutReply) throws {
    var success = reply.result != nil && reply.error == nil
    var text = reply.error ?? reply.result ?? "核心未返回计算结果。"
    if text.utf8.count > 128 * 1024 * 1024 {
        success = false
        text = "计算结果超过 128 MiB，请缩小文稿或图表数据范围。"
    }
    var header = Data("SP2".utf8)
    header.append(success ? 0 : 1)
    var size = UInt32(text.utf8.count).littleEndian
    withUnsafeBytes(of: &size) { header.append(contentsOf: $0) }
    try output.write(contentsOf: header)
    try output.write(contentsOf: Data(text.utf8))
}

while let input = readLine() {
    let reply = service.respond(input)
    if framed {
        try writeFrame(reply)
    } else {
        // Direct command-line clients still use one JSON reply per line.
        var data = try encoder.encode(reply)
        data.append(10)
        try output.write(contentsOf: data)
    }
}
