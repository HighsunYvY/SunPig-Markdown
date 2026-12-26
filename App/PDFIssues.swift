import SwiftUI

struct PDFIssue: Decodable, Identifiable {
    let line: Int
    let message: String
    var id: String { "\(line)-\(message)" }
}

struct PDFIssues: View {
    let issues: [PDFIssue]
    let edit: (Int) -> Void
    @State private var showing = false

    var body: some View {
        if !issues.isEmpty {
            Button { showing.toggle() } label: {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .frame(width: 16, height: 22)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("查看 PDF 排版提示")
            .help("查看 PDF 排版提示")
            .popover(isPresented: $showing, arrowEdge: .top) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("PDF 排版提示").font(.headline)
                    Text(issues.count < 20 ? "点击可回到对应的原文区块。" : "最多显示前 20 项，点击可回到原文。")
                        .font(.callout).foregroundStyle(.secondary)
                    ScrollView {
                        VStack(spacing: 0) {
                            ForEach(issues) { issue in
                                Button {
                                    showing = false
                                    edit(issue.line)
                                } label: {
                                    HStack(spacing: 8) {
                                        Text("第 \(issue.line) 行")
                                            .monospacedDigit().foregroundStyle(.secondary)
                                        Text(issue.message)
                                        Spacer(minLength: 0)
                                        Image(systemName: "chevron.right")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    .frame(height: 32).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .frame(width: 286, height: CGFloat(min(issues.count, 6)) * 32)
                }
                .padding(16)
            }
        }
    }
}
