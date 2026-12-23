import SwiftUI

struct WritingStats: Equatable {
    let han: Int
    let words: Int
    let characters: Int

    var count: Int { han + words }
    var readingTime: String {
        let minutes = Int(ceil(Double(han) / 400 + Double(words) / 200))
        return minutes == 0 ? "—" : "约 \(minutes.formatted()) 分钟"
    }

    init?(_ payload: Any?) {
        guard let values = payload as? [String: Int], let han = values["han"],
              let words = values["words"], let chars = values["characters"] else { return nil }
        self.han = han
        self.words = words
        self.characters = chars
    }
}

struct StatisticsButton: View {
    @ObservedObject var editor: EditorSession
    let total: WritingStats
    private var selection: WritingStats? { editor.selectionStats }

    var body: some View {
        Button {
            editor.showStats.toggle()
        } label: {
            Text(selection.map { "选中 \($0.count.formatted()) 字" } ?? "\(total.count.formatted()) 字")
                .font(.callout).monospacedDigit().foregroundStyle(.secondary)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: Capsule())
        .help("字数统计 ⇧⌘I")
        .popover(isPresented: $editor.showStats, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 12) {
                Grid(alignment: .trailing, horizontalSpacing: 20, verticalSpacing: 9) {
                    GridRow {
                        Text("字数统计").gridColumnAlignment(.leading)
                        Text("全文")
                        Text("选区")
                    }.fontWeight(.semibold)
                    Divider().gridCellUnsizedAxes(.horizontal)
                    row("字数") { $0.count.formatted() }
                    row("汉字") { $0.han.formatted() }
                    row("单词和数字") { $0.words.formatted() }
                    row("字符（不含空白）") { $0.characters.formatted() }
                    row("预计阅读时间") { $0.readingTime }
                }
                .monospacedDigit()
                Text("每个汉字计一字，其他单词和数字按词计。阅读时间按每分钟 400 个汉字或 200 个单词估算。")
                    .font(.caption).foregroundStyle(.secondary)
                    .frame(maxWidth: 278, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            }
            .padding(16)
        }
    }

    private func row(_ label: String, value: (WritingStats) -> String) -> some View {
        GridRow {
            Text(label).foregroundStyle(.secondary)
            Text(value(total))
            Text(selection.map(value) ?? "—")
        }
    }
}
