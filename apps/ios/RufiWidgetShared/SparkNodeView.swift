import SwiftUI
import WidgetKit

// A gap ends a line run. A lone sample needs a mark of its own.
nonisolated struct SparkPaths {
    var bars = Path()
    var accent = Path()
    var line = Path()
    var area = Path()
    var ticks = Path()
    var gaps = Path()
    var reference = Path()

    init(_ values: [Double?], in size: CGSize, bars showBars: Bool, spacing: Double,
         auto: Bool = false, referenceValue: Double? = nil, smooth: Bool = false, highlight: Int? = nil) {
        guard !values.isEmpty else { return }
        let numbers = (values + [referenceValue]).compactMap { $0 }
        let minimum = numbers.min() ?? 0, maximum = numbers.max() ?? 0
        let pad = (maximum == minimum ? abs(maximum) : maximum - minimum) * 0.12
        let low = auto ? minimum - pad : min(0, minimum)
        let high = auto ? maximum + pad : max(0, maximum)
        let slot = size.width / Double(values.count)
        let width = max(1, slot - spacing)
        func y(_ n: Double) -> CGFloat {
            guard high > low else { return size.height - 3 }
            return 3 + (high - n) / (high - low) * max(0, size.height - 6)
        }
        let base = y(min(high, max(low, 0)))
        if let referenceValue {
            reference.move(to: CGPoint(x: 0, y: y(referenceValue)))
            reference.addLine(to: CGPoint(x: size.width, y: y(referenceValue)))
        }
        var run: [CGPoint] = []
        func dot(_ p: CGPoint, _ r: CGFloat) -> CGRect { CGRect(x: p.x-r, y: p.y-r, width: 2*r, height: 2*r) }
        for (i, value) in values.enumerated() {
            let x = slot * (Double(i) + 0.5)
            guard let value else {
                gaps.addEllipse(in: dot(CGPoint(x: x, y: base), 1))
                continue
            }
            let point = CGPoint(x: x, y: y(value))
            let highlighted = i == highlight
            if showBars {
                if value == 0 {
                    ticks.move(to: CGPoint(x: x - width/2, y: base))
                    ticks.addLine(to: CGPoint(x: x + width/2, y: base))
                } else {
                    let rect = CGRect(x: x - width/2, y: min(point.y, base), width: width, height: abs(point.y - base))
                    let bar = Path(roundedRect: rect, cornerRadius: 3)
                    if highlighted { accent.addPath(bar) } else { bars.addPath(bar) }
                }
            } else {
                run.append(point)
                if highlighted { accent.addEllipse(in: dot(point, 3)) }
                if i == values.count - 1 || values[i+1] == nil {
                    if run.count == 1 {
                        line.addEllipse(in: dot(point, 1.8))
                    } else {
                        var path = Self.curve(run, smooth: smooth)
                        line.addPath(path)
                        path.addLine(to: CGPoint(x: x, y: base))
                        path.addLine(to: CGPoint(x: run[0].x, y: base))
                        path.closeSubpath()
                        area.addPath(path)
                    }
                    run.removeAll()
                }
            }
        }
    }

    // Uniform x spacing lets us use the harmonic mean of adjacent rises as
    // the monotone cubic tangent. Flatten at each change of direction.
    private static func curve(_ points: [CGPoint], smooth: Bool) -> Path {
        var path = Path()
        path.move(to: points[0])
        func tangent(_ i: Int) -> CGFloat {
            if i == 0 { return points[1].y - points[0].y }
            let left = points[i].y - points[i-1].y
            if i == points.count - 1 { return left }
            let right = points[i+1].y - points[i].y
            return left * right > 0 ? 2 * left * right / (left + right) : 0
        }
        for i in 1..<points.count {
            let a = points[i-1], b = points[i]
            guard smooth else { path.addLine(to: b); continue }
            let dx = (b.x - a.x) / 3
            path.addCurve(to: b, control1: CGPoint(x: a.x + dx, y: a.y + tangent(i-1) / 3),
                          control2: CGPoint(x: b.x - dx, y: b.y - tangent(i) / 3))
        }
        return path
    }
}

struct SparkNodeView: View {
    let p: SparkProps, values: [Double?], scheme: ColorScheme
    let summary: String
    var labels: [String]?
    var referenceValue: Double?
    @Environment(\.widgetRenderingMode) private var renderingMode
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11
    var body: some View {
        let colors = p.colors.map { WidgetStyle.color($0, scheme: scheme) }
        // The reading shown beside the chart, which can be an earlier day's.
        let latest = p.accentLast == true ? values.lastIndex { $0 != nil } : nil
        // Tinted, iOS keeps only how opaque a bar is.
        let past = renderingMode == .fullColor ? p.quietColor.map { AnyShapeStyle(WidgetStyle.color($0, scheme: scheme)) } : nil
        let gradient = LinearGradient(colors: colors, startPoint: .top, endPoint: .bottom)
        VStack(spacing: 3) {
            GeometryReader { g in
                let paths = SparkPaths(values, in: g.size, bars: p.mode == "bars", spacing: p.spacing ?? 6,
                                       auto: p.baseline == "auto", referenceValue: referenceValue,
                                       smooth: p.smooth == true, highlight: latest)
                ZStack {
                    paths.reference.stroke(.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    paths.gaps.fill(.secondary.opacity(0.4))
                    paths.ticks.stroke(.secondary, lineWidth: 1.5)
                    paths.bars.fill(past ?? AnyShapeStyle(gradient)).opacity(past == nil && latest != nil ? 0.56 : 1).widgetAccentable()
                    if p.mode == "area" { paths.area.fill(gradient).opacity(0.15) }
                    paths.line.stroke(gradient, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                        .widgetAccentable()
                    paths.accent.fill(p.mode == "bars" ? AnyShapeStyle(gradient) : AnyShapeStyle(colors.first ?? .primary))
                        .widgetAccentable()
                }
            }.frame(height: p.height.map { CGFloat($0) })
            if let labels {
                HStack(spacing: 0) {
                    ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                        let today = index == labels.count - 1
                        Text(label).font(.system(size: labelSize, weight: today ? .bold : .regular))
                            .foregroundStyle(WidgetStyle.color(p.labelColor ?? "primary", scheme: scheme))
                            .opacity(today ? 1 : 0.7).frame(maxWidth: .infinity)
                    }
                }
                // Every chart's days are one size, however tight its height.
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(summary)
    }
}
