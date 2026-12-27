import Foundation

struct LayoutFailure: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

actor LayoutEngine {
    private var service = LayoutService()
    func solve(_ message: String) throws -> String {
        try Task.checkCancellation()
        return try service.run(message)
    }
}

/// One protocol for WKWebView and the Windows worker. The prefix selects the
/// payload schema without decoding the entire document twice.
struct LayoutReply: Encodable {
    let result: String?
    let error: String?
}

struct LayoutService {
    private var plots = PlotIndices()
    private var search = SearchNavigation()
    private var solver = PageSolver()
    mutating func respond(_ input: String) -> LayoutReply {
        do { return LayoutReply(result: try run(input), error: nil) }
        catch let failure as LayoutFailure { return LayoutReply(result:nil, error:failure.message) }
        catch PageSolver.Failure.noRoom {
            return LayoutReply(result:nil, error:"正文区域过小，请调整纸张、页边距或超高内容。")
        } catch { return LayoutReply(result:nil, error:"无法读取排版数据。") }
    }

    mutating func run(_ request: String) throws -> String {
        guard let index = request.firstIndex(of: ":"), request.utf8.count <= 64 * 1024 * 1024 else {
            throw PageSolver.Failure.invalid
        }
        let data = Data(request[request.index(after: index)...].utf8)
        func read<T: Decodable>(_ type: T.Type) throws -> T {
            try JSONDecoder().decode(type, from: data)
        }
        func reply<T: Encodable>(_ value: T) throws -> String {
            String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
        }
        switch request[..<index] {
        case "batch":
            // One frame may measure several independent plots. A faulty
            // chart must never discard its siblings or recurse into a batch.
            let requests = try read([String].self)
            guard requests.count <= 64, requests.allSatisfy({ !$0.hasPrefix("batch:") }) else {
                throw PageSolver.Failure.invalid
            }
            return try reply(requests.map { respond($0) })
        case "document": return try reply(read(MarkdownPlan.self).plan())
        case "counts": return try reply(WordCounts(read(String.self)))
        case "completion": return try reply(read(CompletionRequest.self).plan())
        case "coverFit": return try reply(read(CoverMeasurement.self).step())
        case "printFit": return try reply(read(PrintFit.self).plan())
        case "probe": return try reply(read(EquationProbe.self).step())
        case "prose": return try reply(read(Prose.self).plan())
        case "captionScan": return try reply(read(CaptionScan.self).plan())
        case "contents": return try reply(read(ContentsPlan.self).entries())
        case "review": return try reply(read(PrintReview.self).issues())
        case "block": return try reply(read(BlockTransform.self).transform())
        case "blockText": return try reply(read(BlockText.self).text)
        case "grid": return try reply(read(GridCommand.self).plan())
        case "frontSpan": return try reply(FrontMatter.candidate(read(String.self)))
        case "chartHeader": return try reply(ChartSnapshot.header(read(String.self))[2])
        case "suggestions": return try reply(read(CompletionItems.self).items())
        case "chartOptions": return try reply(read(ChartOptions.self).validate())
        case "chartInput": return try reply(ChartInput(read(String.self)))
        case "chartSheet": return try reply(read(ChartSheet.self).sheet())
        case "point": return try reply(plots.resolve(read(ChartPointer.self)))
        case "wrap": return try reply(read(ChartWrapping.self).plan())
        case "chartLabels": return try reply(read(ChartLabels.self).plan())
        case "chartRows": return try reply(read(ChartRows.self).plan())
        case "traces": return try reply(read(ChartTrace.self).plan())
        case "manifest": return try reply(read(DocumentAssets.self).plan())
        case "replacement": return try reply(read(ReplacementImage.self).find())
        case "layoutEdit": return try reply(read(LayoutEdit.self).changes())
        case "findQuery": return try reply(SearchNavigation.Query(read(String.self)))
        case "findPosition": return try reply(search.position(read(SearchNavigation.Request.self)))
        case "styleTargets": return try reply(read(StyleTargets.self).ranges())
        case "textStyle": return try reply(read(TextStyle.self).plan())
        case "original": return try reply(Academic.original(read([Academic.Element].self)))
        case "frontMatter": return try reply(read(FrontMatter.self).hiddenLines())
        case "panels": return try reply(read(ChartPanels.self).plan())
        case "sectors": return try reply(read(SectorPlan.self).layout())
        case "chartMetrics": return try reply(read(ChartMetrics.self).plan())
        case "write": return try reply(read(WritingCommand.self).plan())
        case "grammar": return try reply(MarkupRules())
        case "resources": return try reply(read(RenderResources.self).plan())
        case "inspectMath": return try reply(read(FormulaContext.self).inspect())
        case "timeline": return try reply(read(ChartTimeline.self).plan())
        case "labels": return try reply(read(ChartLabelValues.self).labels())
        case "tsv": return try reply(read(ChartClipboard.self).text())
        case "tableInsertion": return try reply(read(TableInsertion.self).plan())
        case "files": return try reply(read(FileInsertion.self).text())
        case "imageEdit": return try reply(read(ImageEdit.self).changes())
        case "snapshot": return try reply(read(ChartSnapshot.self).text())
        case "snapshotEdit": return try reply(read(ChartSnapshot.Verification.self).insert())
        case "field": return try reply(read(PreviewField.self).resolve())
        case "imageMapping": return try reply(read(ImageMapping.self).resolve())
        case "edit": return try reply(read(PreviewInput.self).patch())
        case "reconcile": return try reply(read(PreviewDiff.self).plan())
        case "reading": return try reply(ReadingPoint.continuous(read([ReadingPoint].self)))
        case "sheets": return try reply(read(SheetReuse.self).indices())
        case "anchors": return try reply(read(SheetMapping.self).plan())
        case "pages": return try reply(read(PageMeasurements.self).plan(using: &solver))
        case "winner": return try reply(read(Comparison.self).winner())
        case "media": return try reply(read([Media].self).map { $0.fit($0.room, full: true) })
        case "widths": return try reply(read([FormulaWidth].self).map { $0.fit() })
        case "equation": return try reply(read(Equation.self).fit())
        case "academic": return try reply(read(Academic.self).plan())
        case "gaps": return try reply(read(GapCheck.self).issues())
        case "selection": return try reply(read(ChartSelection.self).select())
        case "table": return try reply(read(ResearchTable.self).projection())
        case "frame": return try reply(read(PlotFrame.self).geometry())
        case "bars": return try reply(read(BarFrame.self).geometry())
        case "axis": return try reply(read(ChartAxis.self).scale())
        case "plot": return try reply(read(ChartData.self).model())
        case "statistics": return try reply(read(Statistics.self).calculate())
        default: throw PageSolver.Failure.invalid
        }
    }
}
