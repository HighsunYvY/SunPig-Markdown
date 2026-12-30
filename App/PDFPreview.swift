import SwiftUI
import PDFKit

/// A preview owns only the anchors for this render. Switching styles, using
/// the wave outline and returning to the editor all use Markdown line numbers.
@MainActor
final class PDFNavigation: NSObject, ObservableObject {
    @Published private(set) var page = 0
    @Published private(set) var line = 1
    @Published private(set) var outlineOverPaper = true
    @Published private(set) var singlePage = UserDefaults.standard.bool(forKey: "singlePage")
    func toggleDisplay() {
        singlePage.toggle()
        UserDefaults.standard.set(singlePage, forKey: "singlePage")
        guard let view, let pdf = view.document, let current = pdf.page(at: page) else { return }
        let choice = chosenTarget
        chosenTarget = nil
        view.displayMode = singlePage ? .singlePage : .singlePageContinuous
        view.autoScales = true
        if let choice, destination(for: choice.line)?.page == choice.page {
            jump(choice.line)
        } else {
            view.go(to: current)
            update()
        }
    }
    private struct Location {
        let line, page: Int
        let point: CGPoint
    }
    private var starts: [Int] = []
    private var visual: [Int: [Location]] = [:]
    private var source: [Location] = []
    private var chosenTarget: (page: Int, line: Int, scrollY: CGFloat)?
    private var scrollY: CGFloat { view?.documentView?.enclosingScrollView?.contentView.bounds.minY ?? 0 }
    private var restoreLine = 1
    private weak var document: PDFDocument?
    private weak var view: PDFView?

    func reset(to line: Int) {
        NotificationCenter.default.removeObserver(self)
        view = nil
        document = nil
        starts = []
        visual = [:]
        source = []
        chosenTarget = nil
        outlineOverPaper = true
        restoreLine = line
        self.line = line
        page = 0
    }

    func prepare(_ plan: PagePlan, format: ReportFormat, bookmarks: [PagePlan.Bookmark], document: PDFDocument) {
        self.document = document
        starts = plan.slices.map { max(1, $0.line) }
        // Floating a figure can reverse source order, even across a page break.
        // Keep all visual positions, but jump to the first part of a split
        // block. An explicit heading wins over a generated page on the same line.
        let body = format.body
        let scale = body.width / plan.width
        visual = [:]
        var first = [Int: Location]()
        for item in bookmarks where item.section.line > 0 {
            first[item.section.line] = Location(line: item.section.line, page: item.page, point: item.point)
        }
        for anchor in plan.anchors {
            var sheet = format
            if plan.slices[anchor.page].limit != nil { sheet.landscape = true }
            let point = CGPoint(x: 0, y: sheet.body.maxY - anchor.offset * scale + 12)
            let item = Location(line: anchor.line, page: anchor.page, point: point)
            visual[item.page, default: []].append(item)
            if first[item.line] == nil { first[item.line] = item }
        }
        source = first.values.sorted { $0.line < $1.line }
    }

    private func destination(for line: Int) -> Location? {
        var lo = 0, hi = source.count
        while lo < hi {
            let mid = (lo + hi) / 2
            if source[mid].line <= line { lo = mid + 1 } else { hi = mid }
        }
        return lo > 0 ? source[lo - 1] : nil
    }

    func attach(to view: PDFView) {
        guard let pdf = view.document, pdf === document, view.window != nil, self.view !== view else { return }
        NotificationCenter.default.removeObserver(self)
        self.view = view
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(update), name: .PDFViewPageChanged, object: view)
        center.addObserver(self, selector: #selector(update), name: .PDFViewScaleChanged, object: view)
        if let clip = view.documentView?.enclosingScrollView?.contentView {
            clip.postsBoundsChangedNotifications = true
            center.addObserver(self, selector: #selector(update), name: NSView.boundsDidChangeNotification,
                               object: clip)
        }
        DispatchQueue.main.async { [weak self, weak view] in
            guard let self, let view, self.view === view, self.document === pdf else { return }
            if self.restoreLine > 1 { self.jump(self.restoreLine) }
            self.update()
        }
    }

    @objc private func update() {
        guard let view, let pdf = view.document, !view.visibleRect.isEmpty else { return }
        let rect = view.visibleRect
        let point = NSPoint(x: rect.midX, y: view.isFlipped ? rect.minY + 72 : rect.maxY - 72)
        guard let current = view.page(for: point, nearest: true) else { return }
        // A continuous page usually reaches the left rail (14 pt inset).
        // When zoomed out or in single-page mode it can sit in the gutter.
        // The page is white even in dark mode. Avoid reading pixels or
        // invalidating SwiftUI on scroll when that relationship is stable.
        let paper = view.convert(current.bounds(for: view.displayBox), from: current)
        let tick = rect.minX + 17
        let overPaper = paper.minX <= tick && paper.maxX >= tick
        if outlineOverPaper != overPaper { outlineOverPaper = overPaper }
        var index = pdf.index(for: current)
        guard starts.indices.contains(index) else { return }
        // Near the end of a page PDFKit cannot scroll the requested heading
        // all the way to the top. Keep the actual choice until the viewport
        // moves, so "back to source" still goes to the selected section.
        let active: Int
        // At small scales more than one whole page can be visible.
        if let choice = chosenTarget, abs(scrollY - choice.scrollY) < 0.5,
           choice.page == index || (!singlePage && view.visiblePages.contains { pdf.index(for: $0) == choice.page }) {
            index = choice.page
            active = choice.line
        } else {
            chosenTarget = nil
            let y = view.convert(point, to: current).y
            active = visual[index]?.last(where: { $0.point.y >= y })?.line ?? starts[index]
        }
        if page != index { page = index }
        if line != active { line = active }
    }

    func jump(_ line: Int) {
        restoreLine = line
        chosenTarget = nil
        guard let view, let pdf = view.document else { return }
        if let item = destination(for: line), let target = pdf.page(at: item.page) {
            view.go(to: PDFDestination(page: target, at: item.point))
            chosenTarget = (item.page, line, scrollY)
            update()
        } else if let first = pdf.page(at: 0) {
            view.go(to: first)
        }
    }

    func move(_ offset: Int) {
        let index = page + offset
        guard starts.indices.contains(index),
              let view, let target = view.document?.page(at: index) else { return }
        chosenTarget = nil
        view.go(to: target)
        chosenTarget = (index, starts[index], scrollY)
        update()
    }
}

// SwiftUI can create the representable several run-loop turns before its
// window is attached. Bind on either event rather than guessing a delay.
final class NavigablePDFView: PDFView {
    weak var navigation: PDFNavigation?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil { navigation?.attach(to: self) }
    }
}

struct PDFSurface: NSViewRepresentable {
    let pdf: PDFDocument
    let navigation: PDFNavigation

    func makeNSView(context: Context) -> NavigablePDFView {
        let surface = NavigablePDFView()
        surface.navigation = navigation
        surface.displayMode = navigation.singlePage ? .singlePage : .singlePageContinuous
        surface.displayDirection = .vertical
        surface.displaysPageBreaks = true
        surface.backgroundColor = .windowBackgroundColor
        surface.autoScales = true
        return surface
    }

    func updateNSView(_ view: NavigablePDFView, context: Context) {
        if view.document !== pdf { view.document = pdf }
        navigation.attach(to: view)
    }
}

struct PDFControls: View {
    @ObservedObject var navigation: PDFNavigation
    let count: Int
    let issues: [PDFIssue]
    let quality: PagePlan.Quality?
    let tail: PagePlan.Tail?
    let compact: () -> Void
    let edit: (Int) -> Void

    var body: some View {
        HStack(spacing: 9) {
            PDFIssues(issues: issues, quality: quality, edit: edit)
            if let tail {
                Button(tail == .applied ? "还原段距" : "少一页", action: compact)
                    .help(tail == .applied ? "恢复标准段距" : "仅收紧末两页的段距，每处最多 1 px，保持字号和行高")
                Divider().frame(height: 13)
            }
            if count > 1 {
                Button { navigation.toggleDisplay() } label: {
                    Image(systemName: navigation.singlePage ? "rectangle.stack" : "doc")
                }.help(navigation.singlePage ? "连续滚动" : "单页查看")
                    .accessibilityLabel(navigation.singlePage ? "连续滚动" : "单页查看")
                Button { navigation.move(-1) } label: { Image(systemName: "chevron.up") }
                    .disabled(navigation.page == 0).help("上一页").accessibilityLabel("上一页")
                Text("\(navigation.page + 1) / \(count)").monospacedDigit()
                Button { navigation.move(1) } label: { Image(systemName: "chevron.down") }
                    .disabled(navigation.page + 1 == count).help("下一页").accessibilityLabel("下一页")
                Divider().frame(height: 13)
            }
            Button { edit(navigation.line) } label: { Image(systemName: "pencil.line") }
                .help("回到这一节的原文").accessibilityLabel("回到这一节的原文")
        }
        .font(.system(size: 12, weight: .medium))
        .buttonStyle(.plain).padding(.horizontal, 13).frame(height: 30)
        .glassEffect(.regular, in: Capsule())
    }
}
