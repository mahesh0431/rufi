import Foundation

/// The days the four signals show together, and the part of them picked: all
/// four say the same days. A day with no data stays empty, never a zero.
nonisolated struct SignalsWindow: Equatable, Sendable {
    enum Range: String, CaseIterable, Identifiable, Sendable {
        case week, month, quarter, year

        var id: String { rawValue }
        var title: String {
            switch self {
            case .week: "Week"
            case .month: "Month"
            case .quarter: "3 months"
            case .year: "Year"
            }
        }
        /// Whole weeks, so each window starts on a Monday.
        var weeks: Int {
            switch self {
            case .week: 1
            case .month: 5
            case .quarter: 13
            case .year: 52
            }
        }
    }

    let range: Range
    /// The window's days, Monday to Sunday, to the week that holds today or
    /// an earlier one.
    let days: [String]
    let today: String
    /// How many windows before the newest.
    let back: Int
    /// The days picked, by their place in `days`; none: the whole window.
    var picked: ClosedRange<Int>?

    init(_ range: Range, today: String, back: Int = 0) {
        self.range = range
        self.today = today
        self.back = back
        let day = ChartMath.day(today) ?? 0
        // 1 January 1970 was a Thursday: 0 is Monday.
        let weekday = Int((day + 3).truncatingRemainder(dividingBy: 7))
        let last = day + Double(6 - weekday) - Double(back * range.weeks * 7)
        days = (0..<range.weeks * 7).map { Self.name(last - Double(range.weeks * 7 - 1 - $0)) }
    }

    private static func name(_ day: Double) -> String {
        let parts = ChartMath.utc.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: day * 86_400))
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// Picks the day at `index` in a week, else the week that holds it.
    mutating func pick(_ index: Int) {
        guard days.indices.contains(index), days[index] <= today else { return }
        picked = range == .week ? index...index : (index / 7 * 7)...(index / 7 * 7 + 6)
    }

    /// Moves what is picked by one: the day, or the week.
    mutating func step(_ by: Int) {
        let unit = range == .week ? 1 : 7
        let from = picked?.lowerBound ?? (by < 0 ? days.count : -unit)
        pick(from + by * unit)
    }

    var pickedDays: ArraySlice<String> { picked.map { days[$0] } ?? days[...] }

    /// "7–13 Sep 2026", "28 Sep – 27 Dec 2026", "Wed 9 Sep 2026".
    var title: String {
        guard let first = pickedDays.first, let last = pickedDays.last else { return "" }
        let end = Words.printed(last)
        if first == last { return "\(Words.weekdayDate(first)) \(first.prefix(4))" }
        if first.prefix(7) == last.prefix(7) { return "\(Int(first.suffix(2)) ?? 0)–\(end)" }
        return "\(first.prefix(4) == last.prefix(4) ? Words.monthDay(first) : Words.printed(first)) – \(end)"
    }

    /// Each day's value; none: nothing was measured.
    func values(_ metric: HealthBentoMetric, in history: HealthHistory) -> [Double?] {
        days.map { history.daysByDate[$0]?.value(for: metric) }
    }

    /// The daily average of the days that have a value; none when none do.
    static func average(_ values: some Sequence<Double?>) -> Double? {
        let known = values.compactMap(\.self)
        return known.isEmpty ? nil : known.reduce(0, +) / Double(known.count)
    }

    /// The runs of days with no value between the first and the last ever
    /// measured: missing, not before it began or still to come.
    func gaps(_ metric: HealthBentoMetric, in history: HealthHistory) -> [ClosedRange<Int>] {
        guard let first = history.days.first(where: { $0.value(for: metric) != nil })?.localDate,
              let last = history.days.last(where: { $0.value(for: metric) != nil })?.localDate else { return [] }
        let values = values(metric, in: history)
        return days.indices.filter { values[$0] == nil && days[$0] > first && days[$0] < last }
            .reduce(into: []) { runs, index in
                if let run = runs.last, run.upperBound == index - 1 { runs[runs.count - 1] = run.lowerBound...index }
                else { runs.append(index...index) }
            }
    }

    /// "No data 4–5 Nov".
    func gapTitle(_ gap: ClosedRange<Int>) -> String {
        let (first, last) = (days[gap.lowerBound], days[gap.upperBound])
        if first == last { return "No data \(Words.monthDay(first))" }
        return first.prefix(7) == last.prefix(7) ? "No data \(Int(first.suffix(2)) ?? 0)–\(Words.monthDay(last))"
            : "No data \(Words.monthDay(first)) – \(Words.monthDay(last))"
    }
}
