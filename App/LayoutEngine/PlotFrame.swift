import Foundation

// Label widths are measured in the actual document font. Compute margins
// before wrapping, then allocate rows using the resulting line count.
struct BarFrame: Decodable {
    let width, label, tick, value, minimum, maximum: Double
    let series, count, markers: Int
    let horizontal, dots, interval, stacked, show, pdf: Bool
    let lines: Int?

    func geometry() throws -> [String:Double] {
        guard series > 0, count > 0, width > 0 else { throw PageSolver.Failure.invalid }
        let k = Double(series), n = Double(count)
        let labelWidth = min(ceil(width*0.34),label)
        let minBand = max(18,k*max(5,value),min(48,labelWidth+5))
        let pad = max(tick/2, dots ? 7 : 0)
        let before = max(pad,minimum < 0 && !dots && !stacked ? value+6 : 0)
        let after = max(pad,maximum >= 0 || dots ? value+6 : 0)
        let required = horizontal ? labelWidth+before+after+115 : tick+17+n*minBand
        if pdf && required > width*1.14 { throw LayoutFailure("标签超出页宽，请减少分类、改用条形图或关闭 values。") }
        let space = max(width,required)
        var result = ["width":space, "wrap":horizontal ? labelWidth : (space-tick-17)/n-4]
        if !pdf && required > width*1.2 { result["minimum"] = ceil(required/1.2) }
        guard let lines else { return result }
        let top: Double = horizontal ? Double(markers)*16+4 : (show || interval ? 24 : 14)
        let row = max(Double(lines)*15+10,(dots ? 18 : 24)+k*18)
        let bottom = top + (horizontal ? min(704,n*row) : max(152,min(254,space*0.36)).rounded())
        let left = horizontal ? labelWidth+14+before : tick+13, right = space-(horizontal ? after+3 : 4)
        let pitch = (horizontal ? bottom-top : right-left)/n
        let gap = k == 1 ? 0 : min(4,pitch/k*0.15)
        let thickness = min(horizontal ? 23 : 56,(pitch*0.72-(k-1)*gap)/k)
        if right-left < 70 || thickness < 1.2 || (horizontal && (Double(lines)*15 > pitch ||
            ((show || dots || interval) && k>1 && thickness+gap < 12))) {
            throw LayoutFailure("标签或柱形放不下，请增大窗口、减少分类或关闭 values。")
        }
        return ["top":top,"bottom":bottom,"left":left,"right":right,"pitch":pitch,"gap":gap,"thickness":thickness]
    }
}

struct PlotFrame: Decodable {
    let width: Double
    let required, height, available, tick: Double?
    let pdf, bubble: Bool?
    func geometry() throws -> [String:Double] {
        if let height, let available, height > available && height > 0 {
            let zoom = (available-3)/height
            if zoom < 0.7 { throw LayoutFailure("图表高度超出单页范围，请改为纵向、减少分类或缩短标签。") }
            return ["zoom":zoom]
        }
        if let tick {
            let pad = bubble == true ? 15.0 : 8.0
            let left = tick+5+pad, right = width-pad
            if right-left < 72 { throw LayoutFailure("绘图区太窄，请增大窗口或换用较短的刻度单位。") }
            return ["left":left,"right":right,"pad":pad,"height":max(154,min(250,width*0.35)).rounded()]
        }
        let required = required ?? 0
        if required > 4200 || (pdf == true && required > width*1.14) {
            throw LayoutFailure("图表宽度超出页面，请减少分类、缩短标签或关闭 values。")
        }
        var result = ["width":max(width,ceil(required))]
        if pdf != true && required > width*1.2 { result["minimum"] = ceil(required/1.2) }
        return result
    }
}
