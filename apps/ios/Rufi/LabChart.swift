import Charts
import SwiftUI

/// Rufi's one chart: Labs, Vitals, a thread and a visit brief draw their
/// values with it, and each says the same things the same way. The newest
/// value is filled; no colour says anything about a value.
struct LabChart: View {
    let input: ChartInput
    var unit: String?
    /// Show `unit` in the resting key when the headline above doesn't supply it.
    var showUnit = false
    var height: CGFloat = 190
    /// What the clinic's line is called next to home's.
    var both = false
    @Environment(Theme.self) private var theme
    @ScaledMetric(relativeTo: .caption) private var scale = 1.0
    @State private var plot = CGRect.zero
    @State private var picked: Double?

    private var restingUnit: String? {
        guard showUnit, let unit, !unit.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return unit
    }

    var body: some View {
        if let scaled = ChartScale(input) {
            VStack(alignment: .leading, spacing: 6) {
                key(scaled)
                VStack(alignment: .leading, spacing: 0) {
                    if !input.marks.isEmpty { MarkNames(marks: input.marks, days: scaled.days, plot: plot) }
                    chart(scaled).frame(height: height * min(scale, 1.3))
                    if !input.tracks.isEmpty {
                        Tracks(tracks: input.tracks, days: scaled.days, plot: plot, today: input.today)
                    }
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }

    /// What the grey is, or the value under the finger.
    private func key(_ scaled: ChartScale) -> some View {
        HStack(spacing: 12) {
            if let tip = tip(scaled) {
                Text(tip).fontWeight(.semibold).foregroundStyle(theme.ink)
            } else {
                if let restingUnit {
                    Text("Chart in \(restingUnit)")
                }
                if let range = input.range {
                    HStack(spacing: 5) {
                        RoundedRectangle(cornerRadius: 2).fill(theme.band)
                            .overlay { RoundedRectangle(cornerRadius: 2).strokeBorder(theme.mark, lineWidth: 0.75) }
                            .frame(width: 16, height: 9)
                        Text("Lab range \(range.text)")
                    }
                }
                if both {
                    HStack(spacing: 5) {
                        Capsule().fill(theme.accent).frame(width: 14, height: 2)
                        Text("Clinic")
                    }
                    HStack(spacing: 5) {
                        Capsule().fill(theme.markInk).frame(width: 14, height: 2)
                        Text("Home")
                    }
                }
            }
        }
        .font(.caption)
        .foregroundStyle(theme.muted)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(minHeight: input.range != nil || both || restingUnit != nil || picked != nil ? 16 * scale : 0)
    }

    private func tip(_ scaled: ChartScale) -> String? {
        guard let picked else { return nil }
        let all = zip(scaled.x, input.points).map { ($0, $1, both ? "Clinic" : nil) }
            + zip(scaled.homeX, input.home).map { ($0, $1, "Home") }
        guard let (_, point, place) = all.min(by: { abs($0.0 - picked) < abs($1.0 - picked) }) else { return nil }
        return [[point.text, unit].compactMap(\.self).joined(separator: " "), Words.printed(String(point.date.prefix(10))), place]
            .compactMap(\.self).joined(separator: " · ")
    }

    private func chart(_ scaled: ChartScale) -> some View {
        Chart {
            if let range = input.range { band(range, scaled) }
            ForEach(Array(input.marks.enumerated()), id: \.offset) { _, mark in
                if let day = ChartMath.day(mark.date), scaled.days.contains(day) {
                    RuleMark(x: .value("Date", day))
                        .foregroundStyle(theme.mark)
                        .lineStyle(StrokeStyle(lineWidth: 1))
                        .accessibilityLabel(mark.name)
                        .accessibilityValue(Words.printed(mark.date))
                }
            }
            if let picked {
                RuleMark(x: .value("Date", picked)).foregroundStyle(theme.markInk).lineStyle(StrokeStyle(lineWidth: 1))
                    .accessibilityHidden(true)
            }
            line(input.home, at: scaled.homeX, named: "home", colour: theme.markInk, width: 1.25)
            if input.home.count == 1, let home = input.home.first, let x = scaled.homeX.first {
                dot(home, x: x, latest: false, colour: theme.markInk)
            }
            line(input.points, at: scaled.x, named: "clinic", colour: theme.accent, width: 1.75)
            ForEach(Array(zip(scaled.x, input.points).enumerated()), id: \.offset) { index, pair in
                dot(pair.1, x: pair.0, latest: index == input.points.count - 1, colour: theme.accent)
            }
        }
        .chartXScale(domain: scaled.days)
        // Room over the highest value for its words.
        .chartYScale(domain: scaled.values, range: .plotDimension(startPadding: 0, endPadding: 16))
        .chartYAxis {
            AxisMarks(position: .leading, values: scaled.ticks) { value in
                AxisValueLabel {
                    if let tick = value.as(Double.self) { Text(tick.formatted()).foregroundStyle(theme.muted) }
                }
            }
        }
        .chartXAxis { dates(scaled) }
        .chartLegend(.hidden)
        .chartXSelection(value: $picked)
        .chartOverlay { proxy in
            GeometryReader { geometry in
                if let anchor = proxy.plotFrame {
                    let frame = geometry[anchor]
                    names(scaled, proxy: proxy, frame: frame, bounds: geometry.size)
                        .onChange(of: frame, initial: true) { _, frame in plot = frame }
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    private func band(_ range: ChartRange, _ scaled: ChartScale) -> some ChartContent {
        let low = min(max(range.low ?? scaled.values.lowerBound, scaled.values.lowerBound), scaled.values.upperBound)
        let high = max(min(range.high ?? scaled.values.upperBound, scaled.values.upperBound), scaled.values.lowerBound)
        return Plot {
            if high > low {
                RectangleMark(yStart: .value("From", low), yEnd: .value("To", high)).foregroundStyle(theme.band)
            }
            ForEach([range.low, range.high].compactMap(\.self).filter { $0 > scaled.values.lowerBound && $0 < scaled.values.upperBound }, id: \.self) { edge in
                RuleMark(y: .value("Edge", edge)).foregroundStyle(theme.mark)
                    .lineStyle(StrokeStyle(lineWidth: 0.75, dash: [3, 3]))
            }
        }
        .accessibilityHidden(true)
    }

    private func line(_ points: [ChartPoint], at x: [Double], named name: String, colour: Color, width: CGFloat) -> some ChartContent {
        ForEach(Array(zip(x, points).enumerated()), id: \.offset) { _, pair in
            LineMark(x: .value("Date", pair.0), y: .value("Value", pair.1.value), series: .value("Line", name))
                .foregroundStyle(colour)
                .lineStyle(StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
            if let second = pair.1.second {
                LineMark(x: .value("Date", pair.0), y: .value("Value", second), series: .value("Line", name + " second"))
                    .foregroundStyle(colour)
                    .lineStyle(StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
            }
        }
        .accessibilityHidden(true)
    }

    private func dot(_ point: ChartPoint, x: Double, latest: Bool, colour: Color) -> some ChartContent {
        ForEach(Array([point.value, point.second].compactMap(\.self).enumerated()), id: \.offset) { index, value in
            PointMark(x: .value("Date", x), y: .value("Value", value))
                .symbol {
                    Circle().fill(latest ? colour : theme.surface)
                        .overlay { Circle().strokeBorder(colour, lineWidth: 1.5) }
                        .frame(width: latest ? 9 : 7, height: latest ? 9 : 7)
                }
                .accessibilityLabel(Words.printed(point.date))
                .accessibilityValue([point.text, unit].compactMap(\.self).joined(separator: " "))
                .accessibilityHidden(index > 0)
        }
    }

    private func dates(_ scaled: ChartScale) -> some AxisContent {
        let wide = max(1, plot.width > 0 ? plot.width : 280)
        let shown = scaled.timed ? scaled.dates(room: Int(wide / (58 * scale)))
            : input.points.enumerated().map { (day: Double($0.offset), text: $0.element.date) }
        return AxisMarks(values: shown.map(\.day)) { value in
            if shown.indices.contains(value.index) {
                let first = scaled.timed && scaled.months && value.index == 0
                AxisValueLabel(anchor: first ? .topLeading : .top, collisionResolution: .greedy) {
                    Text(shown[value.index].text).foregroundStyle(theme.muted)
                }
            }
        }
    }

    /// The highest, lowest and latest value, each with its date.
    private func names(_ scaled: ChartScale, proxy: ChartProxy, frame: CGRect, bounds: CGSize) -> some View {
        // When every reading is from home, theirs are the ones named.
        let (points, x) = input.points.isEmpty ? (input.home, scaled.homeX) : (input.points, scaled.x)
        let spot = { (x: Double, value: Double) in
            CGPoint(x: frame.minX + (proxy.position(forX: x) ?? 0), y: frame.minY + (proxy.position(forY: value) ?? 0))
        }
        let indices = ChartMath.named(points)
        let dates = indices.map { Words.printed(String(points[$0].date.prefix(10))) }
        let sizes = zip(indices, dates).map { index, date in
            (index, CGSize(width: max(CGFloat(points[index].text.count) * 7.8, CGFloat(date.count) * 6) * scale, height: 29 * scale))
        }
        let boxes = ChartLabels.place(
            sizes, points: zip(x, points).map { spot($0, $1.value) },
            seconds: zip(x, points).compactMap { x, point in point.second.map { spot(x, $0) } },
            home: input.points.isEmpty ? [] : zip(scaled.homeX, input.home).map { spot($0, $1.value) },
            marks: input.marks.compactMap { ChartMath.day($0.date) }.filter(scaled.days.contains).map { spot($0, 0).x },
            in: CGRect(x: frame.minX - 8, y: 0, width: bounds.width - frame.minX + 8, height: frame.maxY))
        return ZStack(alignment: .topLeading) {
            Color.clear
            ForEach(Array(indices.enumerated()), id: \.offset) { order, index in
                VStack(spacing: 0) {
                    Text(points[index].text).font(.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(theme.ink)
                    Text(dates[order]).font(.caption2).foregroundStyle(theme.muted)
                }
                .fixedSize()
                .position(x: boxes[order].midX, y: boxes[order].midY)
            }
        }
    }
}

/// Where a day is across the plot, in points.
private func place(_ day: Double, _ days: ClosedRange<Double>, _ plot: CGRect) -> CGFloat {
    plot.minX + CGFloat((day - days.lowerBound) / (days.upperBound - days.lowerBound)) * plot.width
}

/// The visits' names over the plot, each at its line, on as many lines as
/// keep them apart.
private struct MarkNames: View {
    let marks: [ChartMark]
    let days: ClosedRange<Double>
    let plot: CGRect
    @Environment(Theme.self) private var theme
    @ScaledMetric(relativeTo: .caption2) private var scale = 1.0

    var body: some View {
        var ends: [CGFloat] = []
        let shown = marks.compactMap { mark -> (name: String, x: CGFloat, row: Int)? in
            guard let day = ChartMath.day(mark.date), days.contains(day), plot.width > 0 else { return nil }
            let words = "\(mark.name) · \(Words.printed(mark.date))"
            let wide = CGFloat(words.count) * 5.7 * scale
            let x = max(0, min(place(day, days, plot), plot.maxX - wide))
            let row = ends.firstIndex { $0 + 8 < x } ?? ends.count
            if row == ends.count { ends.append(x + wide) } else { ends[row] = x + wide }
            return (words, x, row)
        }
        ZStack(alignment: .topLeading) {
            Color.clear
            ForEach(Array(shown.enumerated()), id: \.offset) { _, mark in
                Text(mark.name).font(.caption2.weight(.medium)).foregroundStyle(theme.muted).fixedSize()
                    .offset(x: mark.x, y: CGFloat(mark.row) * 15 * scale)
            }
        }
        .frame(height: CGFloat(max(1, ends.count)) * 15 * scale + 2)
        .accessibilityHidden(true)
    }
}

/// The medicines under the chart, on its own dates, each with its name and
/// dates in words. A bar covers only days the record knows.
private struct Tracks: View {
    let tracks: [ChartTrack]
    let days: ClosedRange<Double>
    let plot: CGRect
    let today: String?
    @Environment(Theme.self) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(tracks.enumerated()), id: \.offset) { _, track in
                VStack(alignment: .leading, spacing: 4) {
                    if let bar = ChartMath.bar(track, over: days, today: today), plot.width > 0 {
                        let placed = ChartMath.trackSpan(bar, over: days, in: plot)
                        if placed.dot {
                            Circle().fill(theme.markInk)
                                .frame(width: placed.width, height: 5)
                                .offset(x: placed.x)
                        } else {
                            Capsule().fill(theme.markInk)
                                .frame(width: placed.width, height: 5)
                                .offset(x: placed.x)
                        }
                    }
                    Text("\(Text(track.name).fontWeight(.medium).foregroundStyle(theme.ink)) \(Text(track.note).foregroundStyle(theme.muted))")
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, plot.minX)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.top, 12)
    }
}

/// A small line in a row: the values and the latest dot, nothing else.
struct MiniTrend: View {
    let points: [ChartPoint]
    var range: ChartRange?
    @Environment(Theme.self) private var theme

    var body: some View {
        Canvas { context, size in
            guard points.count > 1, let ends = ChartMath.ends(ChartInput(points: points.map {
                ChartPoint(date: $0.date, value: $0.value, text: "")
            })) else { return }
            let times = points.map { ChartMath.day($0.date) }
            let first = times[0] ?? 0
            let span = (times[times.count - 1] ?? 0) - first
            let even = times.contains(nil) || span <= 0
            let gap = (ends.high - ends.low) * 0.15
            let y = { (value: Double) in
                5 + CGFloat((ends.high + gap - value) / (ends.high - ends.low + 2 * gap)) * (size.height - 10)
            }
            let placed = points.enumerated().map { index, point in
                let part = even ? Double(index) / Double(points.count - 1) : ((times[index] ?? first) - first) / span
                return CGPoint(x: 4 + CGFloat(part) * (size.width - 8), y: y(point.value))
            }
            if let range {
                let top = max(0, min(size.height, range.high.map(y) ?? 0))
                let foot = max(0, min(size.height, range.low.map(y) ?? size.height))
                if foot - top > 2 {
                    context.fill(Path(CGRect(x: 0, y: top, width: size.width, height: foot - top)), with: .color(theme.band))
                }
            }
            var line = Path()
            line.addLines(placed)
            context.stroke(line, with: .color(theme.markInk), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            let last = placed[placed.count - 1]
            context.fill(Path(ellipseIn: CGRect(x: last.x - 3, y: last.y - 3, width: 6, height: 6)), with: .color(theme.accent))
        }
        .frame(width: 60, height: 26)
        .accessibilityHidden(true)
    }
}
