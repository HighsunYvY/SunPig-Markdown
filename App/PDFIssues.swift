import SwiftUI

struct PDFIssue: Decodable, Identifiable {
    let line: Int
    let message: String
    var id: String { "\(line)-\(message)" }
}

struct PDFIssues: View {
    let issues: [PDFIssue]
    let quality: PagePlan.Quality?
    let edit: (Int) -> Void
    @State private var showing = false

    var body: some View {
        if quality != nil || !issues.isEmpty {
            Button { showing.toggle() } label: {
                Image(systemName: issues.isEmpty ? "checkmark.circle" : "exclamationmark.triangle.fill")
                    .foregroundStyle(issues.isEmpty ? Color.secondary : Color.orange)
                    .frame(width: 16, height: 22)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("查看 PDF 排版提示")
            .help("查看 PDF 排版提示")
            .popover(isPresented: $showing, arrowEdge: .top) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("排版检查").font(.headline)
                    if let q = quality {
                        Text("正文 \(q.bodyPages) 页　平均空间利用率 \(q.utilization)%")
                        Text("自动横排 \(q.widePages) 页　页底脚注 \(q.footnotes) 条")
                        Divider()
                    }
                    Text(issues.isEmpty ? "未发现排版问题" : "点击提示可回到对应的原文区块。")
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
                                    .fixedSize(horizontal: false, vertical: true).padding(.vertical, 6).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .frame(width: 308, height: CGFloat(min(issues.count, 5)) * 54)
                }
                .padding(16)
            }
        }
    }
}
