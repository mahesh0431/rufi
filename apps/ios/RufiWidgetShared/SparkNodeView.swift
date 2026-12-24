import SwiftUI
import WidgetKit

/// Where a chart's marks stand, the same as on the Mac (`apps/web/src/widgets/spark-paths.ts`).
/// A gap ends a line run. A lone sample needs a mark of its own.
nonisolated struct SparkPaths {
    var bars = Path()
    var accent = Path()
    /// Around the latest reading of a chart by date.
    var halo = Path()
    var line = Path()
    /// Each reading of a chart by date, which can be months from the next.
    var points = Path()
    var area = Path()
    /// A real zero, so it isn't taken for a missing day.
    var ticks = Path()
    var gaps = Path()
    var reference = Path()
    /// The printed range. One with a single end runs off the other.
    var band: CGRect?

    init(_ values: [Double?], lows: [Double?]? = nil, dates: [String?]? = nil, band range: (low: Double?, high: Double?)? = nil,
         in size: CGSize, mode: String = "line", spacing: Double, auto: Bool = false, referenceValue: Double? = nil,
         smooth: Bool = false, highlight: Int? = nil) {
        guard !values.isEmpty else { return }
        let ranged = mode == "range"
        let numbers = (values + (lows ?? []) + [referenceValue, range?.low, range?.high]).compactMap { $0 }
        let minimum = numbers.min() ?? 0, maximum = numbers.max() ?? 0
        let pad = (maximum == minimum ? abs(maximum) : maximum - minimum) * 0.12
        let low = auto ? minimum - pad : min(0, minimum)
        let high = auto ? maximum + pad : max(0, maximum)
        func y(_ n: Double) -> CGFloat {
            guard high > low else { return size.height - 3 }
            return 3 + (high - n) / (high - low) * max(0, size.height - 6)
        }
        let base = y(min(high, max(low, 0)))

        let slot = size.width / Double(values.count)
        let places = SparkDates.places(dates, count: values.count, width: size.width)
        let closest = zip(places.dropFirst(), places).map { $0 - $1 }.min() ?? slot
        let width = max(2, min(slot - spacing, ranged ? 7 : slot, closest - 2))

        if let referenceValue {
            reference.move(to: CGPoint(x: 0, y: y(referenceValue)))
            reference.addLine(to: CGPoint(x: size.width, y: y(referenceValue)))
        }
        if let range, range.low != nil || range.high != nil {
            let top = range.high.map(y) ?? 0, bottom = range.low.map(y) ?? size.height
            band = CGRect(x: 0, y: top, width: size.width, height: max(0, bottom - top))
        }

        var run: [CGPoint] = []
        func dot(_ p: CGPoint, _ r: CGFloat) -> CGRect { CGRect(x: p.x-r, y: p.y-r, width: 2*r, height: 2*r) }
        func endRun() {
            defer { run.removeAll() }
            guard let first = run.first, let last = run.last else { return }
            guard run.count > 1 else {
                if dates == nil { line.addEllipse(in: dot(first, 1.8)) }
                return
            }
            var path = Self.curve(run, smooth: smooth)
            line.addPath(path)
            path.addLine(to: CGPoint(x: last.x, y: base))
            path.addLine(to: CGPoint(x: first.x, y: base))
            path.closeSubpath()
            area.addPath(path)
        }
        for (i, value) in values.enumerated() {
            let x = places[i]
            let lowEnd = lows.flatMap { $0.indices.contains(i) ? $0[i] : nil }
            guard let value, !ranged || lowEnd != nil else {
                gaps.addEllipse(in: dot(CGPoint(x: x, y: base), 1))
                endRun()
                continue
            }
            let point = CGPoint(x: x, y: y(value))
            let highlighted = i == highlight
            if ranged || mode == "bars" {
                if !ranged, value == 0 {
                    ticks.move(to: CGPoint(x: x - width/2, y: base))
                    ticks.addLine(to: CGPoint(x: x + width/2, y: base))
                    continue
                }
                let end = ranged ? y(lowEnd ?? value) : base
                // Equal ends still show, as a dot.
                let height = max(ranged ? width : 0, abs(point.y - end))
                let rect = CGRect(x: x - width/2, y: min(point.y, end), width: width, height: height)
                let bar = Path(roundedRect: rect, cornerRadius: min(ranged ? width/2 : 3, height/2))
                if highlighted { accent.addPath(bar) } else { bars.addPath(bar) }
            } else {
                run.append(point)
                if dates != nil { points.addEllipse(in: dot(point, 2.5)) }
                if highlighted {
                    accent.addEllipse(in: dot(point, dates == nil ? 3 : 4))
                    if dates != nil { halo.addEllipse(in: dot(point, 7)) }
                }
            }
        }
        endRun()
    }

    // The weighted harmonic mean of the slopes beside a point is the monotone
    // cubic tangent, flat at each turn: the line never goes past a real value.
    private static func curve(_ points: [CGPoint], smooth: Bool) -> Path {
        var path = Path()
        path.move(to: points[0])
        func rise(_ i: Int) -> (over: CGFloat, slope: CGFloat)? {
            guard i >= 0, i + 1 < points.count else { return nil }
            let over = points[i+1].x - points[i].x
            return (over, over > 0 ? (points[i+1].y - points[i].y) / over : 0)
        }
        func slope(_ i: Int) -> CGFloat {
            guard let left = rise(i - 1), let right = rise(i) else { return (rise(i - 1) ?? rise(i))?.slope ?? 0 }
            guard left.slope * right.slope > 0 else { return 0 }
            let a = 2 * right.over + left.over, b = right.over + 2 * left.over
            return (a + b) / (a / left.slope + b / right.slope)
        }
        for i in 1..<points.count {
            let a = points[i-1], b = points[i]
            guard smooth else { path.addLine(to: b); continue }
            let third = (b.x - a.x) / 3
            path.addCurve(to: b, control1: CGPoint(x: a.x + third, y: a.y + third * slope(i-1)),
                          control2: CGPoint(x: b.x - third, y: b.y - third * slope(i)))
        }
        return path
    }
}

/// A chart's days: how far apart its readings stand, and which it names.
nonisolated enum SparkDates {
    private static func parse(_ dates: [String?]) -> [Date?] {
        dates.map { $0.flatMap { HealthDay.date(String($0.prefix(10))) } }
    }

    private static func varies(_ days: [Date?], _ part: Calendar.Component) -> Bool {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return Set(days.compactMap { $0.map { calendar.component(part, from: $0) } }).count > 1
    }

    /// Each value's place along the width: by its date, or evenly when one can't be read.
    static func places(_ dates: [String?]?, count: Int, width: CGFloat) -> [CGFloat] {
        let days = parse(dates ?? []), known = days.compactMap(\.self)
        guard days.count == count, known.count == count, let first = known.min(), let last = known.max() else {
            return (0..<count).map { width / CGFloat(max(1, count)) * (CGFloat($0) + 0.5) }
        }
        // Room at the sides for the first and last date under their points.
        let side: CGFloat = varies(days, .year) ? 21 : 13
        let span = last.timeIntervalSince(first)
        return known.map { day in
            span == 0 ? width / 2 : side + day.timeIntervalSince(first) / span * max(0, width - 2 * side)
        }
    }

    /// The dates to write under a chart: the first and the last always, and
    /// those between that have room.
    static func labels(_ dates: [String?], at places: [CGFloat], scale: CGFloat = 1) -> [(index: Int, text: String)] {
        let days = parse(dates)
        let years = varies(days, .year), months = years || varies(days, .month)
        let style = Date.FormatStyle(timeZone: .gmt).month(.abbreviated)
        let words = days.map { day in
            guard let day else { return "" }
            let month = day.formatted(months ? style : style.day())
            return years ? month + " ’" + day.formatted(Date.FormatStyle(timeZone: .gmt).year(.twoDigits)) : month
        }
        guard let last = words.indices.last, places.count == words.count else { return [] }
        func fit(_ i: Int, _ j: Int) -> Bool {
            abs(places[i] - places[j]) >= CGFloat(words[i].count + words[j].count) * 3.1 * scale + 8
        }
        var shown: [Int] = []
        for i in words.indices.dropLast() where !words[i].isEmpty && fit(i, last) {
            if shown.last.map({ fit(i, $0) }) != false { shown.append(i) }
        }
        return (shown + [last]).map { ($0, words[$0]) }
    }
}

struct SparkNodeView: View {
    let p: SparkProps, values: [Double?], scheme: ColorScheme
    let summary: String
    var lows: [Double?]?
    var dates: [String?]?
    var band: (low: Double?, high: Double?)?
    var labels: [String]?
    var referenceValue: Double?
    @Environment(\.widgetRenderingMode) private var renderingMode
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11

    /// The reading shown beside the chart: the last one, or none when that has
    /// no number. Only a signal's week shows an earlier day's in its place.
    private var latest: Int? {
        guard p.accentLast == true, let last = values.lastIndex(where: { $0 != nil }) else { return nil }
        return p.series.hasPrefix("$signals.") || last == values.count - 1 ? last : nil
    }

    var body: some View {
        let colors = p.colors.map { WidgetStyle.color($0, scheme: scheme) }
        let latest = latest
        let barred = p.mode == "bars" || p.mode == "range"
        let fullColor = renderingMode == .fullColor
        // Tinted, iOS keeps only how opaque a bar is.
        let past = fullColor ? p.quietColor.map { AnyShapeStyle(WidgetStyle.color($0, scheme: scheme)) } : nil
        let gradient = LinearGradient(colors: colors, startPoint: .top, endPoint: .bottom)
        VStack(spacing: 3) {
            GeometryReader { g in
                let paths = SparkPaths(values, lows: lows, dates: dates, band: band, in: g.size, mode: p.mode ?? "line",
                                       spacing: p.spacing ?? 6, auto: p.baseline == "auto" || (p.mode == "range" && p.baseline == nil),
                                       referenceValue: referenceValue, smooth: p.smooth == true, highlight: latest)
                ZStack {
                    if let band = paths.band {
                        // Never a colour that reads as good or bad.
                        RoundedRectangle(cornerRadius: 4).fill(.primary.opacity(fullColor ? 0.07 : 0.14))
                            .frame(width: band.width, height: band.height)
                            .position(x: band.midX, y: band.midY)
                    }
                    paths.reference.stroke(.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    paths.gaps.fill(.secondary.opacity(0.4))
                    paths.ticks.stroke(.secondary, lineWidth: 1.5)
                    paths.bars.fill(past ?? AnyShapeStyle(gradient)).opacity(past == nil && latest != nil ? 0.56 : 1).widgetAccentable()
                    if p.mode == "area" { paths.area.fill(gradient).opacity(0.15) }
                    paths.line.stroke(gradient, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                        .widgetAccentable()
                    paths.points.fill(gradient).widgetAccentable()
                    paths.halo.fill(colors.first ?? .primary).opacity(0.18).widgetAccentable()
                    paths.accent.fill(barred ? AnyShapeStyle(gradient) : AnyShapeStyle(colors.first ?? .primary))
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
            } else if let dates {
                Text(" ").font(.system(size: labelSize)).frame(maxWidth: .infinity)
                    .overlay { GeometryReader { g in days(dates, in: g.size) } }
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(summary)
    }

    private func days(_ dates: [String?], in size: CGSize) -> some View {
        let places = SparkDates.places(dates, count: values.count, width: size.width)
        return ForEach(SparkDates.labels(dates, at: places, scale: labelSize / 11), id: \.index) { label in
            Text(label.text)
                .font(.system(size: labelSize, weight: label.index == dates.count - 1 ? .semibold : .regular))
                .foregroundStyle(WidgetStyle.color(p.labelColor ?? "primary", scheme: scheme))
                .fixedSize()
                .position(x: places[label.index], y: size.height / 2)
        }
    }
}
