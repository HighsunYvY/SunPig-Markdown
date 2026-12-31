import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// One inspector per document. Draft changes update that window after a short
/// pause. Saving a preset copies the style only, never the author's details.
@MainActor
final class LayoutPanel: NSPanel {
    init(editor: EditorSession, owner: NSWindow) {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 410, height: 600),
            styleMask: [.titled, .closable, .resizable, .utilityWindow], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        title = "排版与导出"
        isFloatingPanel = true
        hidesOnDeactivate = true
        let hosting = NSHostingController(
            rootView: LayoutInspector(editor: editor) { [weak self] in self?.close() })
        hosting.sizingOptions = [.minSize]
        contentViewController = hosting
        setContentSize(NSSize(width: 402, height: min(635, (owner.screen?.visibleFrame.height ?? 760) - 54)))
        let screen = owner.screen?.visibleFrame ?? owner.frame
        let left = max(screen.minX, min(owner.frame.maxX + 12, screen.maxX - frame.width - 12))
        setFrameTopLeftPoint(
            NSPoint(
                x: left,
                y: max(
                    screen.minY + frame.height,
                    min(screen.maxY, owner.frame.maxY - 8))))
        owner.addChildWindow(self, ordered: .above)
    }
}

private struct LayoutInspector: View {
    private enum Tab: String, CaseIterable {
        case page = "页面", text = "文字", document = "文档", presets = "预设"
    }

    @ObservedObject var editor: EditorSession
    let close: () -> Void
    @State private var settings: ReportSettings
    @State private var page = Tab.page
    @State private var visited: Set<Tab> = [.page]
    @State private var linked = false
    @State private var presets: [LayoutPreset] = []
    @State private var selected: UUID?
    @State private var naming: LayoutPreset?
    @State private var deleting: LayoutPreset?
    @State private var message = ""
    @State private var families: [String] = []

    init(editor: EditorSession, close: @escaping () -> Void) {
        self.editor = editor
        self.close = close
        _settings = State(initialValue: editor.report)
    }
    private var f: ReportFormat { settings.format }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Picker("样式", selection: $settings.style) {
                    ForEach(PDFStyle.allCases, id: \.self) { Text($0.title).tag($0) }
                }.labelsHidden().frame(width: 132).accessibilityLabel("PDF 样式")
                Spacer()
                Text("正文区 \(f.widthMM.formatted()) × \(f.heightMM.formatted()) mm")
                    .font(.callout).monospacedDigit().foregroundStyle(.secondary).lineLimit(1)
                    .help("扣除页边距后的正文宽度与高度")
            }.padding(.horizontal, 16).padding(.vertical, 10)
            Picker("设置", selection: $page) {
                ForEach(Tab.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.labelsHidden().pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 10)
            Divider()
            // Each visited tab owns its native scroll view. A new tab starts at
            // the top, and returning to a tab restores the exact previous offset.
            ZStack {
                ForEach(Tab.allCases, id: \.self) { tab in
                    if tab == page || visited.contains(tab) {
                        Form {
                            switch tab {
                            case .page: pageOptions
                            case .text: textOptions
                            case .document: metadata
                            case .presets: presetOptions
                            }
                        }
                        .formStyle(.grouped)
                        .opacity(tab == page ? 1 : 0)
                        .allowsHitTesting(tab == page)
                        .disabled(tab != page)
                        .accessibilityHidden(tab != page)
                    }
                }
            }
            Divider()
            HStack {
                Button("还原此样式") {
                    settings.format = ReportFormat(settings.style)
                    settings.zoom = 1
                    settings.sourceFont = ""
                    linked = false
                    selected = nil
                }.help("保留题名与作者，恢复纸张、字体及排版参数")
                Spacer()
                if editor.mode != .pdf {
                    Button("预览 PDF") {
                        commit()
                        editor.switchTo(.pdf)
                    }
                    .disabled(!settings.valid)
                }
                Button("完成") {
                    commit()
                    close()
                }
                .disabled(!settings.valid).buttonStyle(.borderedProminent)
            }.padding(14)
        }
        .frame(minWidth: 366, minHeight: 386)
        .disabled(editor.writingRange || editor.blockEditing)
        .onAppear { presets = LayoutPreset.list() }
        .onChange(of: settings) { old, new in
            if old.style != new.style { linked = false }
            if new.valid && new != editor.report { editor.apply(new, debounce: true) }
        }
        .onChange(of: editor.report) { _, new in
            if settings != new { settings = new }
        }
        .onChange(of: page) { _, new in
            visited.insert(new)
            if new == .text && families.isEmpty { families = NSFontManager.shared.availableFontFamilies.sorted() }
        }
        .alert("排版预设", isPresented: Binding(get: { !message.isEmpty }, set: { if !$0 { message = "" } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(message)
        }
        .sheet(item: $naming) { item in
            PresetNameSheet(item: item, presets: presets) { name in
                if let i = presets.firstIndex(where: { $0.id == item.id }) {
                    presets[i].name = name
                    saveList()
                } else {
                    insert(LayoutPreset(name: name, format: item.format))
                }
            }
        }
        .alert("删除预设「\(deleting?.name ?? "")」？", isPresented: Binding(
            get: { deleting != nil }, set: { if !$0 { deleting = nil } }
        ), presenting: deleting) { item in
            Button("取消", role: .cancel) {}
            Button("删除", role: .destructive) {
                presets.removeAll { $0.id == item.id }
                if selected == item.id { selected = nil }
                saveList()
            }
        } message: { _ in
            Text("当前文稿会保留已经应用的排版。")
        }
    }

    private func commit() {
        if settings.valid && settings != editor.report { editor.apply(settings) }
    }
    private func margin(_ label: String, _ key: WritableKeyPath<Margins, Double>) -> some View {
        let value = Binding<Double>(
            get: { f.margins[keyPath: key] },
            set: { new in
                var margins = f.margins
                let v = max(6, min(60, new))
                if linked {
                    margins.left = v
                    margins.right = v
                    margins.top = v
                    margins.bottom = v
                } else {
                    margins[keyPath: key] = v
                }
                settings.format.margins = margins
            })
        return HStack(spacing: 6) {
            Text(label).accessibilityHidden(true)
            TextField("\(label)页边距（毫米）", value: value, format: .number.precision(.fractionLength(0...1)))
                .labelsHidden().monospacedDigit().multilineTextAlignment(.trailing)
                .textFieldStyle(.roundedBorder).frame(width: 56)
            Stepper("调整\(label)页边距（毫米）", value: value, in: 6...60, step: 1).labelsHidden()
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var pageOptions: some View {
        Section("纸张") {
            Picker("尺寸", selection: $settings.format.paper) {
                ForEach(PaperSize.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            Picker("方向", selection: $settings.format.landscape) {
                Text("纵向").tag(false)
                Text("横向").tag(true)
            }.pickerStyle(.segmented)
        }
        Section("智能分页") {
            Picker("排版策略", selection: $settings.format.pagination) {
                Text("均衡排版").tag(LayoutStrategy.balanced)
                Text("紧凑排版").tag(LayoutStrategy.compact)
                Text("学术严谨").tag(LayoutStrategy.strict)
                Text("出版精排").tag(LayoutStrategy.publication)
            }
            Picker("跨页段落两端", selection: $settings.format.paragraphLines) {
                Text("跟随策略").tag(0)
                Text("至少两行").tag(2)
                Text("至少三行").tag(3)
            }
            Toggle("同节图文浮动", isOn: $settings.format.floating)
            Toggle("均衡相邻页面", isOn: $settings.format.balancing)
            Toggle("超宽内容自动横排", isOn: $settings.format.horizontalPages)
                .disabled(settings.format.landscape)
            Toggle("脚注置于引用页底", isOn: $settings.format.bottomNotes)
        }
        Section {
            HStack(spacing: 18) {
                margin("上", \.top)
                margin("下", \.bottom)
            }
            HStack(spacing: 18) {
                margin("左", \.left)
                margin("右", \.right)
            }
            Toggle("四边联动", isOn: $linked)
        } header: {
            HStack {
                Text("页边距（毫米）")
                Spacer()
                Button("还原页边距") {
                    settings.format.margins = Margins(settings.style)
                    linked = false
                }
                .buttonStyle(.borderless).font(.callout)
                .disabled(f.margins == Margins(settings.style) && !linked)
            }
        }
        Section("分页") {
            Picker("另起一页", selection: $settings.format.chapterLevel) {
                Text("仅手动分页").tag(0)
                Text("一级标题").tag(1)
                Text("一、二级标题").tag(2)
            }
            Picker("正文目录", selection: $settings.format.contentsLevel) {
                Text("不生成").tag(0)
                ForEach(1...4, id: \.self) { Text("显示至 \($0) 级标题").tag($0) }
            }
            Toggle("独立封面", isOn: $settings.format.cover)
        }
        Section("写作辅助") {
            Toggle("在纸张宽度下显示页界", isOn: $settings.hints)
            Toggle("右栏显示分页预览", isOn: $settings.facing)
        }
    }

    private func fontPicker(_ title: String, _ binding: Binding<String>) -> some View {
        let missing =
            !binding.wrappedValue.isEmpty && !families.isEmpty && !families.contains(binding.wrappedValue)
        return Picker(title, selection: binding) {
            Text("跟随样式").tag("")
            if missing { Text(binding.wrappedValue + "（未安装）").tag(binding.wrappedValue) }
            ForEach(families, id: \.self) { Text($0).tag($0) }
        }.foregroundStyle(missing ? Color.orange : Color.primary)
    }
    private func scale(
        _ name: String, _ value: Binding<Double>, _ range: ClosedRange<Double>,
        step: Double = 0.05
    ) -> some View {
        HStack {
            Text(name)
            Spacer()
            Text(value.wrappedValue.formatted(.percent.precision(.fractionLength(0)))).monospacedDigit()
            Stepper(name, value: value, in: range, step: step).labelsHidden()
        }
    }
    private func points(_ title: String, _ value: Binding<Double>, _ range: ClosedRange<Double>) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text("\(value.wrappedValue.formatted()) pt").monospacedDigit()
            Stepper(title, value: value, in: range, step: 0.5).labelsHidden()
        }
    }
    @ViewBuilder private var textOptions: some View {
        Section {
            let size = CGFloat(f.points * 96 / 72)
            let chinese = f.chinese.isEmpty ? (f.style == .original ? "PingFang SC" : "Songti SC") : f.chinese
            let latin =
                f.english.isEmpty
                ? (f.style == .original ? Font.system(size: size) : Font.custom("Times New Roman", size: size))
                : Font.custom(f.english, size: size)
            Text(
                "\(Text("观测记录，").font(.custom(chinese, size: size)))\(Text("SunPig 3.14 ± 0.02").font(latin))\(Text("。").font(.custom(chinese, size: size)))"
            )
            .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 5)
            fontPicker("中文", $settings.format.chinese)
            fontPicker("英文与数字", $settings.format.english)
            points("正文字号", $settings.format.points, 8...18)
            scale("标题比例", $settings.format.headingScale, 0.8...1.5)
        } header: {
            Text("正文与预览")
        }
        Section("段落") {
            Picker("行距", selection: $settings.format.leading) {
                Text("跟随样式").tag(0.0)
                ForEach([1.3, 1.5, 1.6, 1.75, 2.0], id: \.self) { Text("\($0.formatted()) 倍").tag($0) }
            }
            points("段前", $settings.format.paragraphBefore, 0...32)
            points("段后", $settings.format.paragraphAfter, 0...32)
            Toggle("首行缩进两字符", isOn: $settings.format.indent)
            Toggle("两端对齐", isOn: $settings.format.justify)
            Toggle("紧凑表格", isOn: $settings.format.compactTable)
        }
        Section("仅影响屏幕") {
            fontPicker("源码字体", $settings.sourceFont)
            scale("阅读与源码缩放", $settings.zoom, 0.75...1.8)
        }
    }

    @ViewBuilder private var metadata: some View {
        Section("文档信息") {
            TextField("题名", text: $settings.info.title, prompt: Text("默认取首个一级标题"))
            TextField("作者", text: $settings.info.author, prompt: Text("选填"))
            TextField("封面日期", text: $settings.info.date, prompt: Text("选填"))
        }
        Section("页眉与页脚") {
            TextField("页眉", text: $settings.info.header)
            TextField("页脚", text: $settings.info.footer)
            Picker("页码", selection: $settings.format.pageNumber) {
                ForEach(PageNumber.allCases, id: \.self) { Text($0.title).tag($0) }
            }
            Toggle("首页隐藏页码", isOn: $settings.format.hideFirst)
        }
        Section {
            Picker("图片质量", selection: $settings.format.quality) {
                Text("原始").tag(0)
                Text("轻量 · 150 ppi").tag(150)
                Text("标准 · 192 ppi").tag(192)
                Text("印刷 · 300 ppi").tag(300)
            }
        } footer: {
            VStack(alignment: .leading, spacing: 14) {
                Text("默认保留原图。印刷模式按 450 ppi 处理大幅 PNG。小图不放大，矢量图表保持原样。")
                Button {
                    GeneralSettingsWindow.shared.present(nil)
                } label: {
                    Label("自动保存与导出位置…", systemImage: "gearshape")
                }
                .buttonStyle(.link).font(.callout).help("打开应用设置")
            }
        }
    }

    private func saveList() { LayoutPreset.store(presets) }
    private func insert(_ item: LayoutPreset) {
        var next = item
        let base = item.name
        var n = 2
        while presets.contains(where: { $0.name == next.name }) {
            next.name = "\(base) \(n)"
            n += 1
        }
        next.id = UUID()
        presets.append(next)
        selected = next.id
        settings.format = next.format
        saveList()
    }

    private func importPreset() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do { insert(try LayoutPreset.load(url)) }
        catch { message = "无法读取预设，请检查文件版本、页面参数和字体名称。" }
    }

    private func exportPreset(_ item: LayoutPreset) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = item.name.replacingOccurrences(of: "/", with: "-") + ".json"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do { try item.export(to: url) }
        catch { message = error.localizedDescription }
    }

    @ViewBuilder private var presetOptions: some View {
        Section {
            ForEach(presets) { preset in
                presetRow(preset)
            }
            HStack {
                Button("新建预设…") { naming = LayoutPreset(name: "", format: f) }
                Spacer()
                Button("导入 JSON…", action: importPreset)
            }
        } header: {
            Text("个人预设")
        } footer: {
            Text(presets.isEmpty
                 ? "把当前页面与文字设置存为预设，方便在其他文稿中使用。"
                 : "点按预设即可应用。预设只包含版面与字体，文稿信息和存储路径保留在本机。")
        }
    }

    private func presetRow(_ preset: LayoutPreset) -> some View {
        let active = selected == preset.id
        let changed = active && preset.format != f
        return HStack(spacing: 8) {
            Button {
                selected = preset.id
                settings.format = preset.format
            } label: {
                HStack {
                    Image(systemName: changed ? "circle.dashed" : (active ? "checkmark.circle.fill" : "circle"))
                        .foregroundStyle(active ? Color.accentColor : .secondary)
                    Text(preset.name).lineLimit(1)
                    Spacer(minLength: 4)
                    Text(preset.format.style.title).foregroundStyle(.secondary).font(.caption)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(changed ? "重新应用已保存的预设" : preset.name)
            .accessibilityValue(changed ? "排版已修改" : (active ? "已应用" : ""))
            if changed {
                Button("更新") {
                    guard let i = presets.firstIndex(where: { $0.id == preset.id }) else { return }
                    presets[i].format = f
                    saveList()
                }.help("用当前排版更新此预设")
            }
            Menu {
                Button("重命名…") { naming = preset }
                Button("复制") { insert(preset) }
                Button("导出 JSON…") { exportPreset(preset) }
                Divider()
                Button("删除…", role: .destructive) { deleting = preset }
            } label: {
                Label("管理预设 \(preset.name)", systemImage: "ellipsis.circle")
                    .labelStyle(.iconOnly)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help("管理预设「\(preset.name)」")
        }
    }
}

private struct PresetNameSheet: View {
    let item: LayoutPreset
    let presets: [LayoutPreset]
    let save: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name: String

    init(item: LayoutPreset, presets: [LayoutPreset], save: @escaping (String) -> Void) {
        self.item = item
        self.presets = presets
        self.save = save
        _name = State(initialValue: item.name)
    }

    var body: some View {
        let renaming = presets.contains { $0.id == item.id }
        let trimmed = ReportInfo.clean(name, max: 48).trimmingCharacters(in: .whitespaces)
        let duplicate = presets.contains { $0.id != item.id && $0.name == trimmed }
        VStack(alignment: .leading, spacing: 12) {
            Text(renaming ? "重命名预设" : "新建预设").font(.headline)
            TextField("预设名称", text: $name).textFieldStyle(.roundedBorder)
            if duplicate { Text("已有同名预设，请换一个名称。").font(.callout).foregroundStyle(.secondary) }
            HStack {
                Spacer()
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(renaming ? "重命名" : "新建") {
                    save(trimmed)
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
                .disabled(trimmed.isEmpty || duplicate || trimmed == item.name)
            }
        }
        .frame(width: 264).padding(20)
    }
}
