import CoreGraphics
import Foundation

// Rufi's one chart, worked out before it is drawn, as the Mac does
// (apps/web/src/chart-drawing.ts): values on a true time axis, the lab's
// printed range as a neutral band only in the chart's own unit, and the
// highest, lowest and latest value written with their dates. It shows where
// a value sits; the lab's own words say what it means.

/// A value on a chart.
nonisolated struct ChartPoint: Equatable, Sendable {
    /// At its own precision ("2026-05", "2026-05-20T08:30"), or a period in words.
    let date: String
    let value: Double
    /// A blood pressure's second number.
    var second: Double?
    /// As written: "6.3", "134/84", "<0.5".
    let text: String
}

/// The lab's printed range, as numbers in the chart's unit, and in its words.
nonisolated struct ChartRange: Equatable, Sendable {
    var low: Double?
    var high: Double?
    let text: String
}

/// A day something happened: a line across the chart.
nonisolated struct ChartMark: Equatable, Sendable {
    let date: String
    let name: String
}

/// Something that lasted, under the chart: a medicine, from when to when.
nonisolated struct ChartTrack: Equatable, Sendable {
    let name: String
    /// Its dates in words.
    let note: String
    /// From its first known day; without one, only its words are shown.
    var from: String?
    /// To its last day; without one, until today.
    var to: String?
}

nonisolated struct ChartInput: Equatable, Sendable {
    var points: [ChartPoint]
    /// Readings from home, behind the line.
    var home: [ChartPoint] = []
    var range: ChartRange?
    var marks: [ChartMark] = []
    var tracks: [ChartTrack] = []
    /// The day it is, for tracks that still go on.
    var today: String?
}

nonisolated enum ChartMath {
    static let utc: Calendar = Calendar.phone(in: .gmt)

    /// Days since 1970, to space values by; nil: words, not a calendar date.
    static func day(_ date: String) -> Double? {
        Words.placed(date, calendar: utc).map { $0.timeIntervalSince1970 / 86_400 }
    }

    static func points(_ line: [LineValue]) -> [ChartPoint] {
        line.map { ChartPoint(date: $0.measured.date, value: $0.number, second: $0.second_number, text: $0.value) }
    }

    /// The band for a test's line: the range on the newest value printed in
    /// the line's own unit. The units are compared, never only the numbers:
    /// 0 is 0 in any unit. `rows`: newest first; `unit`: the chart's.
    static func range(_ rows: [RecordRow], unit: String?) -> ChartRange? {
        let plain = { (unit: String?) in (unit ?? "").trimmingCharacters(in: .whitespaces).lowercased() }
        guard let row = rows.first(where: {
            $0.problem == nil && $0.kind == "result" && ($0.ref_low != nil || $0.ref_high != nil)
                && $0.number != nil && $0.number == $0.test_number && plain($0.unit) == plain(unit)
        }) else { return nil }
        let text = switch (row.ref_low, row.ref_high) {
        case let (low?, high?): "\(Words.number(low))–\(Words.number(high))"
        case let (low?, nil): "from \(Words.number(low))"
        case let (nil, high?): "up to \(Words.number(high))"
        case (nil, nil): ""
        }
        return ChartRange(low: row.ref_low, high: row.ref_high, text: row.range ?? text)
    }

    /// Which points say their value and date: the latest, the highest, the
    /// lowest. Where the latest is also one of those, once is enough.
    static func named(_ points: [ChartPoint]) -> [Int] {
        guard let last = points.indices.last, let top = points.map(\.value).max(), let low = points.map(\.value).min() else { return [] }
        var named = [last]
        if top != points[last].value, let index = points.firstIndex(where: { $0.value == top }) { named.append(index) }
        if low != points[last].value, let index = points.lastIndex(where: { $0.value == low }), !named.contains(index) {
            named.append(index)
        }
        return named
    }

    /// Three to five round steps from below `low` to above `high`.
    static func ticks(_ low: Double, _ high: Double, wanted: Double = 4) -> [Double] {
        let spread = high - low
        let raw = (spread > 0 ? spread : abs(high) > 0 ? abs(high) : 1) / wanted
        let power = pow(10, floor(log10(raw)))
        let step = [1, 2, 2.5, 5, 10].map { $0 * power }.first { $0 >= raw * 0.999 } ?? 10 * power
        let first = floor(low / step + 1e-9)
        let last = max(first + 1, ceil(high / step - 1e-9))
        return stride(from: first, through: last, by: 1).map { ($0 * step * 1e9).rounded() / 1e9 }
    }

    /// The scale's ends: the values, with the lab's range when it is near them.
    static func ends(_ input: ChartInput) -> (low: Double, high: Double)? {
        let numbers = (input.points + input.home).flatMap { [$0.value, $0.second].compactMap(\.self) }
        guard var low = numbers.min(), var high = numbers.max() else { return nil }
        let spread = high > low ? high - low : abs(high) > 0 ? abs(high) * 0.2 : 1
        let (bottom, top) = (low, high)
        if let edge = input.range?.low, edge > bottom - spread * 2 { low = min(low, edge) }
        if let edge = input.range?.high, edge < top + spread * 1.5 { high = max(high, edge) }
        // All outside it: some of the range shows beside them, unless it
        // would flatten the line.
        if let under = input.range?.high, under < bottom, bottom - under <= spread * 3 { low = min(low, under - spread * 0.3) }
        if let over = input.range?.low, over > top, over - top <= spread * 3 { high = max(high, over + spread * 0.3) }
        return low == high ? (low - spread / 2, high + spread / 2) : (low, high)
    }

    /// The days a track's bar covers: its known days on the chart, none of
    /// them to come. None when the record doesn't say.
    static func bar(_ track: ChartTrack, over days: ClosedRange<Double>, today: String?) -> ClosedRange<Double>? {
        let now = today.flatMap(day)
        guard let from = track.from.flatMap(day), let to = track.to == nil ? now : track.to.flatMap(day) else { return nil }
        let start = max(from, days.lowerBound)
        let end = min(to, days.upperBound, now ?? to)
        return end < start ? nil : start...end
    }

    /// Places a track's bar on `plot`: draws the exact span when wide enough,
    /// or a centered 5-point dot when subpixel so it never stretches past its stop.
    static func trackSpan(_ bar: ClosedRange<Double>, over days: ClosedRange<Double>, in plot: CGRect) -> (x: CGFloat, width: CGFloat, dot: Bool) {
        let range = max(days.upperBound - days.lowerBound, 1e-9)
        let start = plot.minX + CGFloat((bar.lowerBound - days.lowerBound) / range) * plot.width
        let end = plot.minX + CGFloat((bar.upperBound - days.lowerBound) / range) * plot.width
        let span = max(0, end - start)
        if span < 5 {
            let x = min(max((start + end) / 2 - 2.5, plot.minX), max(plot.minX, plot.maxX - 5))
            return (x, 5, true)
        }
        return (start, span, false)
    }
}

/// A chart placed on its axes, whatever its size.
nonisolated struct ChartScale: Equatable, Sendable {
    /// Days since 1970, or 0, 1, 2 for periods in words.
    let x: [Double]
    let homeX: [Double]
    let days: ClosedRange<Double>
    let values: ClosedRange<Double>
    let ticks: [Double]
    let timed: Bool
    /// The dates under it are months; else days.
    let months: Bool

    init?(_ input: ChartInput) {
        guard let ends = ChartMath.ends(input) else { return nil }
        ticks = ChartMath.ticks(ends.low, ends.high)
        values = ticks[0]...ticks[ticks.count - 1]
        let times = input.points.map { ChartMath.day($0.date) }
        let homes = input.home.map { ChartMath.day($0.date) }
        guard !(times + homes).contains(nil) else {
            timed = false
            months = false
            x = input.points.indices.map(Double.init)
            homeX = input.home.indices.map(Double.init)
            days = -0.5...max(0.5, Double(input.points.count) - 0.5)
            return
        }
        timed = true
        x = times.compactMap(\.self)
        homeX = homes.compactMap(\.self)
        let first = (x + homeX).min() ?? 0
        let now = input.tracks.isEmpty ? nil : input.today.flatMap(ChartMath.day)
        let last = max((x + homeX).max() ?? 0, now ?? -.infinity)
        months = last - first > 45
        let gap = max(0.5, (last - first) * 0.04)
        days = months ? Self.month(of: first, adding: 0)...Self.month(of: last, adding: 1) : (first - gap)...(last + gap)
    }

    private static func month(of day: Double, adding count: Int) -> Double {
        let at = Date(timeIntervalSince1970: day * 86_400)
        let start = ChartMath.utc.dateInterval(of: .month, for: at)?.start ?? at
        return (ChartMath.utc.date(byAdding: .month, value: count, to: start) ?? start).timeIntervalSince1970 / 86_400
    }

    /// The dates under the plot, as many as fit in `room` label widths:
    /// months, a year with each January and the first.
    func dates(room: Int) -> [(day: Double, text: String)] {
        guard timed else { return [] }
        let count = max(1, room)
        guard months else {
            let whole = stride(from: days.lowerBound.rounded(.up), through: days.upperBound, by: 1).map(\.self)
            let every = max(1, Int((Double(whole.count) / Double(count)).rounded(.up)))
            return whole.enumerated().filter { $0.offset % every == 0 }.map { _, day in
                (day, Words.shortDay(day))
            }
        }
        let span = (days.upperBound - days.lowerBound) / 30.4
        let every = [1, 3, 6, 12, 24, 60].first { span / Double($0) <= Double(count) } ?? 120
        var dates: [(Double, String)] = []
        for step in 0..<1200 {
            let at = Self.month(of: days.lowerBound, adding: step)
            guard at < days.upperBound else { break }
            let parts = ChartMath.utc.dateComponents([.year, .month], from: Date(timeIntervalSince1970: at * 86_400))
            let (year, month) = (parts.year ?? 0, parts.month ?? 1)
            guard step == 0 || ((month - 1) + 12 * (every > 12 ? year % (every / 12) : 0)) % every == 0 else { continue }
            // The first always shows; one too close to it gives way.
            if step > 0, step < every, Double(step) < Double(every) * 0.75 { continue }
            dates.append((at, Words.months[month - 1] + (month == 1 || step == 0 ? " \(year)" : "")))
        }
        return dates
    }
}

/// Where the named values are written: each beside its point, clear of the
/// line, the other values and the marks, as the Mac places them.
nonisolated enum ChartLabels {
    /// `points`: the line's, in order; `seconds`: a second line's.
    static func place(_ named: [(index: Int, size: CGSize)], points: [CGPoint], seconds: [CGPoint] = [],
                      home: [CGPoint] = [], marks: [CGFloat] = [], in bounds: CGRect) -> [CGRect] {
        var taken = marks.map { CGRect(x: $0 - 3, y: bounds.minY, width: 6, height: bounds.height) }
        return named.map { label in
            let at = points[label.index]
            let (wide, tall) = (label.size.width, label.size.height)
            let rows = [11.0, 20, 32].map { at.y - $0 - tall } + [11.0, 20, 32].map { at.y + $0 }
            var sides = rows.map { CGPoint(x: at.x - wide / 2, y: $0) }
            for y in rows { sides += [CGPoint(x: at.x + 5 - wide, y: y), CGPoint(x: at.x - 5, y: y)] }
            sides += [CGPoint(x: at.x - 11 - wide, y: at.y - tall / 2), CGPoint(x: at.x + 11, y: at.y - tall / 2)]
            let best = sides.enumerated().map { order, origin -> (cost: CGFloat, box: CGRect) in
                let box = CGRect(origin: origin, size: label.size)
                let outside = max(0, bounds.minX - box.minX) + max(0, box.maxX - bounds.maxX)
                    + max(0, bounds.minY - box.minY) + max(0, box.maxY - bounds.maxY)
                var cost = CGFloat(order) * 0.6 + outside * 60
                cost += CGFloat(crossed(box, points) + crossed(box, seconds)) * 14 + CGFloat(crossed(box, home)) * 3
                for other in taken { cost += overlap(box, other) * 4 }
                for point in points + seconds {
                    cost += overlap(box, CGRect(x: point.x - 6, y: point.y - 6, width: 12, height: 12))
                }
                return (cost, box)
            }.min { $0.cost < $1.cost }?.box ?? .zero
            taken.append(best.insetBy(dx: -2, dy: 0))
            return best
        }
    }

    private static func overlap(_ a: CGRect, _ b: CGRect) -> CGFloat {
        let shared = a.intersection(b)
        return shared.isNull ? 0 : shared.width * shared.height
    }

    /// How much of the line runs through a box, in steps along it.
    private static func crossed(_ box: CGRect, _ path: [CGPoint]) -> Int {
        zip(path, path.dropFirst()).reduce(0) { hits, pair in
            guard pair.1.x >= box.minX, pair.0.x <= box.maxX else { return hits }
            return hits + (0...24).count { step in
                let part = CGFloat(step) / 24
                return box.contains(CGPoint(x: pair.0.x + (pair.1.x - pair.0.x) * part, y: pair.0.y + (pair.1.y - pair.0.y) * part))
            }
        }
    }
}
