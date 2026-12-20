import SwiftUI
import WidgetKit

// A gap ends a line run. A lone sample needs a mark of its own.
nonisolated struct SparkPaths {
    var bars = Path()
    var line = Path()
    var area = Path()
    var ticks = Path()
    var gaps = Path()

    init(_ values: [Double?], in size: CGSize, bars showBars: Bool, spacing: Double) {
        guard !values.isEmpty else { return }
        let numbers = values.compactMap { $0 }
        let low = min(0, numbers.min() ?? 0)
        let high = max(0, numbers.max() ?? 0)
        let range = high == low ? 1 : high - low
        let slot = size.width / Double(values.count)
        let width = max(1, slot - spacing)
        func y(_ n: Double) -> CGFloat { 3 + (high - n) / range * max(0, size.height - 6) }
        let base = y(0)
        var run: [CGPoint] = []
        func dot(_ p: CGPoint, _ r: CGFloat) -> CGRect { CGRect(x: p.x-r, y: p.y-r, width: 2*r, height: 2*r) }
        for (i, value) in values.enumerated() {
            let x = slot * (Double(i) + 0.5)
            guard let value else {
                gaps.addEllipse(in: dot(CGPoint(x: x, y: base), 1))
                continue
            }
            let point = CGPoint(x: x, y: y(value))
            if showBars {
                if value == 0 {
                    ticks.move(to: CGPoint(x: x - width/2, y: base))
                    ticks.addLine(to: CGPoint(x: x + width/2, y: base))
                } else {
                    let rect = CGRect(x: x - width/2, y: min(point.y, base), width: width, height: abs(point.y - base))
                    bars.addRoundedRect(in: rect, cornerSize: CGSize(width: 3, height: 3))
                }
            } else {
                run.append(point)
                if i == values.count - 1 || values[i+1] == nil {
                    if run.count == 1 { line.addEllipse(in: dot(point, 1.8)) }
                    else {
                        line.addLines(run)
                        area.addLines(run)
                        area.addLine(to: CGPoint(x: x, y: base))
                        area.addLine(to: CGPoint(x: run[0].x, y: base))
                        area.closeSubpath()
                    }
                    run.removeAll()
                }
            }
        }
    }
}

struct SparkNodeView: View {
    let p: SparkProps, values: [Double?], scheme: ColorScheme
    let summary: String
    var labels: [String]?
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11
    var body: some View {
        let colors = p.colors.map { WidgetStyle.color($0, scheme: scheme) }
        let gradient = LinearGradient(colors: colors, startPoint: .top, endPoint: .bottom)
        VStack(spacing: 3) {
            GeometryReader { g in
                let paths = SparkPaths(values, in: g.size, bars: p.mode == "bars", spacing: p.spacing ?? 6)
                ZStack {
                    paths.gaps.fill(.secondary.opacity(0.4))
                    paths.ticks.stroke(.secondary, lineWidth: 1.5)
                    paths.bars.fill(gradient).widgetAccentable()
                    if p.mode == "area" { paths.area.fill(gradient).opacity(0.15) }
                    paths.line.stroke(gradient, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                        .widgetAccentable()
                }
            }.frame(height: p.height.map { CGFloat($0) })
            if let labels {
                HStack(spacing: 0) {
                    ForEach(Array(labels.enumerated()), id: \.offset) { _, label in
                        Text(label).font(.system(size: labelSize)).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(summary)
    }
}
