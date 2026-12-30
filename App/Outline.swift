import Foundation
import SwiftUI

/// Headings arrive in source order. Lines are one-based, including in split view.
struct OutlineEntry: Decodable, Equatable {
    let line: Int
    let level: Int
    let title: String
    let excerpt: String
}

// An insertion above a section should not move its bookmark to another heading.
struct OutlineBookmark: Hashable {
    let path: [String]
    let occurrence: Int
}

private struct Heading: Identifiable {
    let entry: OutlineEntry
    let parent: String
    let bookmark: OutlineBookmark
    let issue: String?
    var id: Int { entry.line }
}

private struct HeadingIndex {
    let all: [Heading]
    let visible: [Heading]

    init(entries: [OutlineEntry] = [], capacity: Int = 1) {
        var ancestors: [OutlineEntry] = []
        var counts: [[String]: Int] = [:]
        let headings: [Heading] = entries.map { entry in
            while let last = ancestors.last, last.level >= entry.level {
                ancestors.removeLast()
            }
            let parents = ancestors.map(\.title)
            let path = parents + [entry.title]
            let occurrence = counts[path, default: 0]
            counts[path] = occurrence + 1
            let issue: String?
            if entry.title.trimmingCharacters(in: .whitespaces).isEmpty { issue = "标题为空" }
            else if entry.level > (ancestors.last?.level ?? 0) + 1 { issue = "跳至 \(entry.level) 级标题" }
            else { issue = nil }
            ancestors.append(entry)
            return Heading(entry: entry, parent: parents.joined(separator: "  ›  "),
                           bookmark: .init(path: path, occurrence: occurrence), issue: issue)
        }
        all = headings
        guard headings.count > capacity else {
            visible = headings
            return
        }

        // Keep the highest ranks intact. Fill the remaining slots from the next
        // rank at regular intervals. Scrolling never repositions a click target.
        var selected = Set<Int>()
        for level in 1...6 {
            let available = capacity - selected.count
            guard available > 0 else { break }
            let tier = headings.filter { $0.entry.level == level }
            if tier.count <= available {
                selected.formUnion(tier.map(\.id))
            } else {
                for slot in 0..<available {
                    let offset = slot * (tier.count - 1) / max(1, available - 1)
                    selected.insert(tier[offset].id)
                }
            }
        }
        visible = headings.filter { selected.contains($0.id) }
    }

    static func activeIndex(in headings: [Heading], line: Int) -> Int? {
        guard !headings.isEmpty else { return nil }
        var low = 0
        var high = headings.count
        while low < high {
            let mid = low + (high - low) / 2
            if headings[mid].id <= line {
                low = mid + 1
            } else {
                high = mid
            }
        }
        return max(low - 1, 0)
    }
}

struct WorkspaceOutline: View {
    let entries: [OutlineEntry]
    let currentLine: Int
    @Binding var bookmarks: Set<OutlineBookmark>
    @Binding var focusRequest: Int
    let onFocusChange: () -> Void
    let onJump: (Int) -> Void
    @State private var index = HeadingIndex()

    var body: some View {
        OutlinePanel(headings: index.all, currentLine: currentLine,
                     bookmarks: $bookmarks, focusRequest: $focusRequest,
                     onFocusChange: onFocusChange, onJump: onJump)
            .onChange(of: entries, initial: true) {
                index = HeadingIndex(entries: entries, capacity: entries.count)
            }
    }
}

struct WaveOutline: View {
    let entries: [OutlineEntry]
    let currentLine: Int
    let overPaper: Bool
    @Binding var showIndex: Bool
    @Binding var bookmarks: Set<OutlineBookmark>
    let onJump: (Int) -> Void

    @State private var index = HeadingIndex()

    var body: some View {
        GeometryReader { geometry in
            let capacity = max(1, Int((geometry.size.height - 50) / WaveRail.pitch))
            WaveRail(headings: index.visible, currentLine: currentLine, overPaper: overPaper,
                     container: geometry.size, bookmarks: $bookmarks,
                     showIndex: $showIndex, onJump: onJump)
                .onChange(of: entries, initial: true) {
                    index = HeadingIndex(entries: entries, capacity: capacity)
                }
                .onChange(of: capacity) {
                    index = HeadingIndex(entries: entries, capacity: capacity)
                }
                .popover(isPresented: $showIndex, attachmentAnchor: .point(.trailing),
                         arrowEdge: .leading) {
                    OutlinePanel(headings: index.all, currentLine: currentLine,
                                 bookmarks: $bookmarks, onJump: { line in
                        showIndex = false
                        onJump(line)
                    })
                    .frame(width: 324, height: 380)
                }
                .position(x: WaveRail.width / 2, y: geometry.size.height / 2)
        }
    }
}

/// Pointer updates invalidate only the small rail, never the document or index.
private struct WaveRail: View {
    static let pitch: CGFloat = 10
    static let width: CGFloat = 44

    let headings: [Heading]
    let currentLine: Int
    let overPaper: Bool
    let container: CGSize
    @Binding var bookmarks: Set<OutlineBookmark>
    @Binding var showIndex: Bool
    let onJump: (Int) -> Void

    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.colorScheme) private var colorScheme
    @State private var hover: CGFloat?
    @State private var overScale = false
    @State private var overCard = false

    private var target: Int? {
        guard let hover, !headings.isEmpty else { return nil }
        return min(headings.count - 1, max(0, Int(hover.rounded())))
    }

    private func position(_ point: CGPoint) -> CGFloat {
        min(CGFloat(headings.count - 1), max(0, point.y / Self.pitch - 0.5))
    }

    private func length(at i: Int) -> CGFloat {
        let base = max(6, 14 - 3 * CGFloat(headings[i].entry.level))
        guard let hover, abs(hover - CGFloat(i)) < 4.5 else { return base }
        // At rest the bars encode rank. Near the pointer they trace a common
        // crest, with a roughly 26, 20, 14, 10, 6 pt profile.
        let d = abs(hover - CGFloat(i))
        let crest = d < 2 ? (26 - 6 * d) : (14 - 4 * (d - 2))
        return max(base, crest)
    }

    var body: some View {
        let current = HeadingIndex.activeIndex(in: headings, line: currentLine)
        let highlighted = target ?? current
        // Only the ticks sit on the paper. The bubble and index always
        // inherit the user's chosen appearance.
        let ink: Color = overPaper ? .black : .primary
        let idleOpacity = !overPaper && colorScheme == .dark ? 0.28 : 0.20
        VStack(alignment: .leading, spacing: 0) {
            ForEach(headings.indices, id: \.self) { i in
                Rectangle()
                    .fill(ink.opacity(i == highlighted ? 0.94 : idleOpacity))
                    // Scale the painted bar, keeping layout and hit targets fixed.
                    .frame(width: 26, height: 2)
                    .scaleEffect(x: length(at: i) / 26, y: 1, anchor: .leading)
                    .frame(height: Self.pitch)
            }
        }
        .animation(reducedMotion ? nil : .smooth(duration: 0.115), value: hover)
        .padding(.leading, 14)
        .frame(width: Self.width, alignment: .leading)
        .contentShape(Rectangle())
        .onContinuousHover { phase in
            guard !showIndex, !headings.isEmpty else { return }
            switch phase {
            case .active(let point):
                overScale = true
                let location = position(point)
                if hover != location { hover = location }
            case .ended:
                overScale = false
            }
        }
        .onTapGesture { (point: CGPoint) in
            guard !headings.isEmpty else { return }
            let i = Int(position(point).rounded())
            onJump(headings[i].id)
        }
        .contextMenu {
            Button("查找章节…") { showIndex = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("章节索引")
        .accessibilityValue(current.map { headings[$0].entry.title } ?? "暂无标题")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { showIndex = true }
        .overlay(alignment: .leading) {
            if let i = target, !showIndex {
                let offset = (CGFloat(i) - CGFloat(headings.count - 1) / 2) * Self.pitch
                let limit = max(0, container.height / 2 - 76)
                HoverCard(heading: headings[i], bookmarks: $bookmarks,
                          onExpand: { showIndex = true }, onJump: onJump)
                    .frame(width: max(1, min(320, container.width - Self.width - 14)))
                    .fixedSize(horizontal: false, vertical: true)
                    .onHover { overCard = $0 }
                    .offset(x: Self.width, y: min(limit, max(-limit, offset)))
                    .animation(reducedMotion ? nil : .smooth(duration: 0.11), value: i)
                    .transition(.opacity)
            }
        }
        .task(id: overScale || overCard) {
            guard !overScale, !overCard, hover != nil else { return }
            // Allow the pointer to cross the seam into the card.
            do { try await Task.sleep(for: .milliseconds(110)) } catch { return }
            guard !overScale, !overCard else { return }
            hover = nil
        }
        .onChange(of: showIndex) {
            hover = nil
            overScale = false
            overCard = false
        }
    }
}

private struct BookmarkButton: View {
    let heading: Heading
    @Binding var bookmarks: Set<OutlineBookmark>
    var reveal = true
    @FocusState private var focused: Bool

    var body: some View {
        let saved = bookmarks.contains(heading.bookmark)
        let action = saved ? "移除书签" : "添加书签"
        Button {
            if saved {
                bookmarks.remove(heading.bookmark)
            } else {
                bookmarks.insert(heading.bookmark)
            }
        } label: {
            Image(systemName: saved ? "bookmark.fill" : "bookmark")
                .opacity(saved || reveal || focused ? 1 : 0)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focused($focused)
        .foregroundStyle(saved ? Color.accentColor : .secondary)
        .help(action)
        .accessibilityLabel(action)
    }
}

private struct HoverCard: View {
    let heading: Heading
    @Binding var bookmarks: Set<OutlineBookmark>
    let onExpand: () -> Void
    let onJump: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 2) {
                VStack(alignment: .leading, spacing: 2) {
                    if !heading.parent.isEmpty {
                        Text(heading.parent)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.head)
                    }
                    Text(heading.entry.title).fontWeight(.medium).lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { onJump(heading.id) }
                Button(action: onExpand) {
                    Image(systemName: "list.bullet")
                        .frame(width: 22, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("全部标题")
                .help("全部标题")
                BookmarkButton(heading: heading, bookmarks: $bookmarks)
            }
            if !heading.entry.excerpt.isEmpty {
                Text(heading.entry.excerpt)
                    .foregroundStyle(.secondary)
                    .lineSpacing(3)
                    .lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .onTapGesture { onJump(heading.id) }
            }
        }
        .font(.system(size: 13))
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }
}

private struct OutlinePanel: View {
    let headings: [Heading]
    let currentLine: Int
    @Binding var bookmarks: Set<OutlineBookmark>
    var focusRequest: Binding<Int>? = nil
    var onFocusChange: (() -> Void)? = nil
    let onJump: (Int) -> Void

    @State private var query = ""
    @State private var scope: Scope = .all
    @State private var selection: Int?
    @FocusState private var searching: Bool
    private var inSidebar: Bool { focusRequest != nil }

    private enum Scope: String, CaseIterable {
        case all = "全部标题"
        case chapters = "主要章节"
        case saved = "书签"
        case structure = "检查"
    }

    private var results: [Heading] {
        let keyword = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if keyword.isEmpty && scope == .all { return headings }
        return headings.filter { heading in
            if scope == .structure && heading.issue == nil { return false }
            if scope == .chapters && heading.entry.level > 2 { return false }
            if scope == .saved && !bookmarks.contains(heading.bookmark) { return false }
            return keyword.isEmpty || heading.entry.title.localizedStandardContains(keyword)
        }
    }

    private func move(_ offset: Int, in rows: [Heading]) {
        guard !rows.isEmpty else { return }
        let index = rows.firstIndex { $0.id == selection } ?? 0
        selection = rows[min(rows.count - 1, max(0, index + offset))].id
    }

    private func jump(_ line: Int) {
        selection = line
        let wasSearching = searching
        searching = false
        // Let the search field finish resigning before restoring the editor.
        if wasSearching && inSidebar {
            DispatchQueue.main.async { onJump(line) }
        } else { onJump(line) }
    }

    private var scopePicker: some View {
        Picker("范围", selection: $scope) {
            ForEach(Scope.allCases, id: \.self) { item in
                Text(item.rawValue).tag(item)
            }
        }
        .labelsHidden()
    }

    private func searchField(in rows: [Heading]) -> some View {
        TextField("搜索标题", text: $query)
            .focused($searching)
            .onSubmit {
                if let match = rows.first(where: { $0.id == selection }) ?? rows.first {
                    jump(match.id)
                }
            }
            .onKeyPress(keys: [.upArrow, .downArrow]) { press in
                // The input method owns the arrow keys while composing text.
                guard searching, !rows.isEmpty,
                      press.modifiers.intersection([.command, .option, .control, .shift]).isEmpty,
                      (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() != true
                else { return .ignored }
                move(press.key == .upArrow ? -1 : 1, in: rows)
                return .handled
            }
    }

    private func searchBar(in rows: [Heading]) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            searchField(in: rows)
                .textFieldStyle(.plain)
                .onExitCommand {
                    if query.isEmpty { searching = false }
                    else { query = "" }
                }
            if !query.isEmpty {
                Button { query = ""; searching = true } label: {
                    Image(systemName: "xmark.circle.fill")
                        .frame(width: 18, height: 24).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("清空搜索")
            }
            Menu {
                scopePicker.pickerStyle(.inline)
            } label: {
                Image(systemName: scope == .all ? "line.3.horizontal.decrease.circle" :
                      "line.3.horizontal.decrease.circle.fill")
                    .font(.system(size: 14))
                    .frame(width: 24, height: 24)
                    .foregroundStyle(scope == .all ? Color.secondary : .accentColor)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("筛选标题 · \(scope.rawValue)")
            .accessibilityLabel("筛选标题")
            .accessibilityValue(scope.rawValue)
        }
        .padding(.leading, 8).padding(.trailing, 4)
        .frame(height: 30)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
        .overlay {
            RoundedRectangle(cornerRadius: 8)
                .strokeBorder(Color.accentColor.opacity(searching ? 0.7 : 0), lineWidth: 1.5)
                .allowsHitTesting(false)
        }
    }

    var body: some View {
        let rows = results
        let current = HeadingIndex.activeIndex(in: rows, line: currentLine).map { rows[$0].id }
        VStack(spacing: inSidebar ? 10 : 8) {
            if inSidebar {
                searchBar(in: rows)
            } else {
                searchField(in: rows).textFieldStyle(.roundedBorder)
                scopePicker.pickerStyle(.segmented)
            }
            if rows.isEmpty {
                Group {
                    if inSidebar && headings.isEmpty && query.isEmpty && scope == .all {
                        VStack(spacing: 5) {
                            Text("暂无标题").fontWeight(.medium)
                            Text("在行首输入 # 和空格创建标题").font(.callout)
                        }
                    } else {
                        Text(emptyMessage)
                    }
                }
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, inSidebar ? 30 : 0)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: inSidebar ? .top : .center)
            } else {
                ScrollViewReader { reader in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 1) {
                            ForEach(rows) { heading in
                                if inSidebar {
                                    SidebarRow(selected: selection == heading.id) { hovering in
                                        row(heading, revealBookmark: hovering)
                                    }
                                } else {
                                    row(heading, revealBookmark: true)
                                        .background(Color.accentColor.opacity(selection == heading.id ? 0.16 : 0),
                                                    in: RoundedRectangle(cornerRadius: 7))
                                }
                            }
                        }
                    }
                    .onChange(of: selection, initial: true) {
                        if let selection { reader.scrollTo(selection) }
                    }
                }
            }
        }
        .padding(.horizontal, inSidebar ? WorkspaceSidebar.inset : 10)
        .padding(.top, inSidebar ? 0 : 12)
        .padding(.bottom, 10)
        .font(.system(size: 13))
        .onChange(of: focusRequest?.wrappedValue, initial: true) {
            if let focusRequest {
                if focusRequest.wrappedValue != 0 {
                    searching = true
                    focusRequest.wrappedValue = 0
                }
            } else {
                searching = true
            }
        }
        .onChange(of: searching) { onFocusChange?() }
        .onChange(of: current, initial: true) {
            if query.isEmpty || !searching { selection = current }
        }
        .onChange(of: query) { selection = query.isEmpty ? current : rows.first?.id }
        .onChange(of: scope) {
            selection = query.isEmpty ? current : rows.first?.id
            searching = true
        }
        .onChange(of: bookmarks) {
            if !rows.contains(where: { $0.id == selection }) {
                selection = rows.first?.id
            }
        }
    }

    private var emptyMessage: String {
        if headings.isEmpty { return "文档中还没有标题" }
        if scope == .structure && query.isEmpty { return "标题层级连续，没有空标题" }
        if scope == .saved && query.isEmpty { return "本次打开期间还没有添加书签" }
        return "没有匹配的标题"
    }

    private func row(_ heading: Heading, revealBookmark: Bool) -> some View {
        HStack(spacing: 4) {
            Button {
                jump(heading.id)
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    if scope == .structure, let problem = heading.issue {
                        Text("第 \(heading.id) 行 · \(problem)").font(.caption).foregroundStyle(.secondary)
                    }
                    Text(heading.entry.title.isEmpty ? "未命名标题" : heading.entry.title)
                        .fontWeight(heading.entry.level <= 2 ? .medium : .regular)
                }
                    .lineLimit(2)
                    .padding(.leading, CGFloat(max(0, heading.entry.level - 1)) * 11)
                    .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(heading.entry.title)
            .accessibilityAddTraits(selection == heading.id ? .isSelected : [])
            BookmarkButton(heading: heading, bookmarks: $bookmarks, reveal: revealBookmark)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
    }
}
