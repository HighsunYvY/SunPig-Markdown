import AppKit
import SwiftUI

/// One window per application, independent of the active document.
@MainActor
final class CodexIntegrationWindow: NSWindow {
    private let model: IntegrationModel
    var changingFiles: Bool { model.changingFiles }

    init(store: CodexSkills = .current) {
        model = IntegrationModel(store: store)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 526, height: 420),
                   styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        title = "Codex 集成"
        isReleasedWhenClosed = false
        isRestorable = false
        let host = NSHostingController(rootView: IntegrationView(model: model) { [weak self] in self?.close() })
        host.sizingOptions = [.preferredContentSize]
        contentViewController = host
        center()
    }

    func present(suggestion: CodexSkills.Status? = nil) {
        if let suggestion {
            guard !isVisible, !model.busy, suggestion.canSuggestUpdate else { return }
            model.suggest(suggestion)
        } else {
            model.perform()
        }
        makeKeyAndOrderFront(nil)
    }
}

@MainActor
private final class IntegrationModel: ObservableObject {
    let store: CodexSkills
    @Published private(set) var status: CodexSkills.Status?
    @Published private(set) var error: String?
    @Published private(set) var busy = false
    @Published private(set) var suggested = false
    private(set) var changingFiles = false

    init(store: CodexSkills) { self.store = store }

    func suggest(_ state: CodexSkills.Status) {
        error = nil
        status = state
        suggested = true
    }

    func perform(_ action: CodexSkills.Action? = nil) {
        guard !busy else { return }
        if action != nil && status == nil { return }
        busy = true
        changingFiles = action != nil
        suggested = false
        let expected = status
        Task {
            let (state, issue) = await Task.detached(priority: .userInitiated) { [store] () -> (CodexSkills.Status?, String?) in
                do {
                    if let action, let expected {
                        return (try store.apply(action, expecting: expected), nil)
                    }
                    return (try store.inspect(), nil)
                } catch {
                    let latest = action == nil ? nil : try? store.inspect()
                    return (latest, error.localizedDescription)
                }
            }.value
            status = state
            error = issue
            changingFiles = false
            busy = false
        }
    }
}

private struct IntegrationView: View {
    @ObservedObject var model: IntegrationModel
    let close: () -> Void
    @State private var confirmRemoval = false
    @State private var copied = false
    private let example = "请用 $sunpig-markdown 和 $sunpig-graphics 把已有实验结果整理成一份报告。保留原始数据，生成图表并核对数值与引用。"

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 9) {
                Text(model.suggested ? "Codex 技能有更新" : "在 Codex 中使用 SunPig")
                    .font(.system(size: 18, weight: .semibold))
                if let version = model.status?.version {
                    Text("随附版本 \(version)").font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    copied = false
                    model.perform()
                } label: {
                    Image(systemName: "arrow.clockwise").frame(width: 22, height: 22)
                }.buttonStyle(.borderless).disabled(model.busy)
                    .accessibilityLabel("重新检查").help("重新检查用户技能")
            }
            if let status = model.status {
                Text(model.suggested
                     ? "新版技能已随应用提供。你也可以稍后从「Codex 集成」离线更新。"
                     : "安装到当前账户后，Codex 可以在不同项目中按需使用这两项技能。")
                VStack(spacing: 0) {
                    ForEach(status.entries, id: \.skill) { entry in
                        if entry.skill != .markdown { Divider().padding(.leading, 54) }
                        skillRow(entry)
                    }
                }
                .background(.background, in: RoundedRectangle(cornerRadius: 13))
                .overlay(RoundedRectangle(cornerRadius: 13).stroke(.quaternary, lineWidth: 0.7))
                VStack(alignment: .leading, spacing: 7) {
                    Text("用户技能目录   ~/.agents/skills/").textSelection(.enabled)
                        .font(.subheadline).foregroundStyle(.secondary)
                    if let issue = model.error {
                        warning(issue)
                    } else if let problem = explanation(status) {
                        warning(problem)
                    } else if status.complete {
                        HStack(alignment: .center, spacing: 12) {
                            Text("若技能尚未出现，请重启 Codex。")
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            Button {
                                let board = NSPasteboard.general
                                board.clearContents()
                                copied = board.setString(example, forType: .string)
                            } label: {
                                Label(copied ? "已拷贝" : "拷贝示例", systemImage: copied ? "checkmark" : "doc.on.doc")
                            }.help(example)
                        }
                    } else {
                        Text("仅从应用离线安装。已使用 SunPig 独立插件时，无需重复安装。")
                        Text("不使用 Codex 时，仍可完整使用编辑、绘图和导出功能。")
                            .foregroundStyle(.secondary)
                    }
                }.frame(maxWidth: .infinity, minHeight: 64, alignment: .topLeading)
            } else if let issue = model.error {
                warning(issue).frame(maxWidth: .infinity, minHeight: 180, alignment: .leading)
            } else {
                ProgressView("正在检查用户技能…").controlSize(.small)
                    .frame(maxWidth: .infinity, minHeight: 252)
            }
            Divider()
            HStack {
                if let status = model.status, !model.suggested, !status.removable.isEmpty {
                    Button("移除\(status.removable.count == 2 ? "两" : "一")项技能…", role: .destructive) {
                        confirmRemoval = true
                    }
                }
                Spacer()
                Button(model.suggested ? "稍后" : "完成", action: close).keyboardShortcut(.cancelAction)
                if let status = model.status, let offer = status.offer {
                    Button(offerLabel(status)) {
                        copied = false
                        model.perform(offer)
                    }.buttonStyle(.borderedProminent)
                }
            }.disabled(model.busy)
        }
        .padding(22)
        .frame(width: 526)
        .fixedSize(horizontal: false, vertical: true)
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { copied = false }
        }
        .alert("从当前账户移除技能？", isPresented: $confirmRemoval) {
            Button("取消", role: .cancel) {}
            Button("移除", role: .destructive) {
                copied = false
                model.perform(.remove)
            }
        } message: {
            let names = model.status?.removable.map(\.rawValue).joined(separator: "、") ?? ""
            Text("只移除 SunPig 安装且未经改动的 \(names)。保留你的文稿、数据、独立插件和其他技能。")
        }
    }

    private func skillRow(_ item: CodexSkills.Entry) -> some View {
        let writing = item.skill == .markdown
        let good = item.state == .installed && !item.legacy
        return HStack(spacing: 12) {
            Image(systemName: writing ? "doc.text" : "chart.xyaxis.line")
                .font(.system(size: 19, weight: .medium))
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 7) {
                    Text(writing ? "文稿与排版" : "科学图表").fontWeight(.medium)
                    Text("$" + item.skill.rawValue).font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary).textSelection(.enabled)
                }
                Text(writing ? "撰写报告，检查扩展语法和交叉引用。" : "整理实验数据，绘制图表并核对读数。")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 2)
            VStack(alignment: .trailing, spacing: 3) {
                HStack(spacing: 4) {
                    if good { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
                    Text(stateLabel(item)).fontWeight(.medium)
                }
                if let version = item.version {
                    Text(version).font(.caption).monospacedDigit().foregroundStyle(.secondary)
                }
            }.font(.subheadline)
        }.padding(.horizontal, 14).padding(.vertical, 15)
    }

    private func stateLabel(_ item: CodexSkills.Entry) -> String {
        if item.legacy { return "旧目录有同名项" }
        switch item.state {
        case .missing: return "未添加"
        case .installed: return "已安装"
        case .update: return "可更新"
        case .newer: return "本机版本较新"
        case .modified: return "文件有变化"
        case .unmanaged: return "已有同名目录"
        case .unavailable: return "路径被占用"
        }
    }

    private func explanation(_ status: CodexSkills.Status) -> String? {
        if status.entries.contains(where: \.legacy) {
            return "~/.codex/skills/ 中已有同名项。请先核对旧目录，再重新检查。SunPig 会保留旧目录中的文件。"
        }
        if status.entries.contains(where: { [.modified, .unmanaged, .unavailable].contains($0.state) }) {
            return "同名目录有本地改动或由其他方式管理。请先备份并移走冲突项，再重新检查。SunPig 会保留这些文件。"
        }
        if status.entries.contains(where: { $0.state == .newer }) {
            return "本机技能版本高于随附版本。请保留现有技能，或用较新的 SunPig 管理。"
        }
        return nil
    }

    private func warning(_ message: String) -> some View {
        Label(message, systemImage: "exclamationmark.triangle")
            .labelStyle(.titleAndIcon).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }

    private func offerLabel(_ status: CodexSkills.Status) -> String {
        if status.offer == .install { return "安装两项技能" }
        let missing = status.entries.contains { $0.state == .missing }
        let outdated = status.entries.contains { $0.state == .update }
        if missing && outdated { return "更新并补齐" }
        if missing { return "补装缺少的技能" }
        return "更新至 \(status.version)"
    }
}
