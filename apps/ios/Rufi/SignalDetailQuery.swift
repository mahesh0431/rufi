import Foundation

/// Tracks a signal detail query's displayed payload, pagination cursor, and errors
/// against a query identity and monotonic request generation so filter switches,
/// period changes, refreshes, and in-flight page appends can never misattribute rows.
nonisolated struct SignalDetailQueryState: Equatable, Sendable {
    struct AppendToken: Equatable, Sendable {
        let generation: Int
        let cursor: String
    }

    var queryKey = ""
    var generation = 0
    var detail: DeviceDetailPayload?
    var readings: [DeviceReadingItem] = []
    var workouts: [DeviceWorkoutItem] = []
    var nextCursor: String?
    var loading = true
    var loadingMore = false
    var problem: String?
    var appendProblem: String?

    /// Starts a first-page load (on query change or pull-to-refresh).
    /// Clears incompatible rows/detail/cursor immediately when `queryKey` changes.
    mutating func beginLoad(queryKey newKey: String) -> Int {
        generation &+= 1
        let sameQuery = (queryKey == newKey)
        queryKey = newKey
        loading = true
        loadingMore = false
        problem = nil
        appendProblem = nil
        if !sameQuery {
            detail = nil
            readings = []
            workouts = []
            nextCursor = nil
        }
        return generation
    }

    mutating func finishLoad(generation gen: Int, detail loaded: DeviceDetailPayload) {
        guard gen == generation else { return }
        detail = loaded
        readings = loaded.readings
        workouts = loaded.workouts
        nextCursor = loaded.next
        loading = false
        problem = nil
        appendProblem = nil
    }

    mutating func failLoad(generation gen: Int, message: String?) {
        guard gen == generation else { return }
        loading = false
        problem = message ?? "Can't reach Rufi"
    }

    mutating func cancelLoad(generation gen: Int) {
        guard gen == generation else { return }
        loading = false
    }

    /// Starts a next-page append if a cursor exists and no load/append is already running.
    mutating func beginAppend() -> AppendToken? {
        guard let cursor = nextCursor, !loadingMore, !loading else { return nil }
        loadingMore = true
        appendProblem = nil
        return AppendToken(generation: generation, cursor: cursor)
    }

    mutating func finishAppend(token: AppendToken, detail loaded: DeviceDetailPayload) {
        guard token.generation == generation, nextCursor == token.cursor else { return }
        readings.append(contentsOf: loaded.readings)
        workouts.append(contentsOf: loaded.workouts)
        nextCursor = loaded.next
        loadingMore = false
        appendProblem = nil
    }

    mutating func failAppend(token: AppendToken, message: String?) {
        guard token.generation == generation, nextCursor == token.cursor else { return }
        loadingMore = false
        appendProblem = message ?? "Can't reach Rufi"
    }

    mutating func cancelAppend(token: AppendToken) {
        guard token.generation == generation, nextCursor == token.cursor else { return }
        loadingMore = false
    }
}

extension SignalMetricDetailView {
    nonisolated struct PeriodSpec: Equatable, Sendable {
        let from: String
        let to: String
        let grain: String?
        let year: Int?

        func query(summary: Bool) -> [String: String] {
            if let year { return ["year": "\(year)"] }
            var params = ["from": from, "to": to]
            if summary { params["grain"] = grain }
            return params
        }
    }

    /// The first unfiltered screen follows the latest observation, even in a past year.
    nonisolated struct Start {
        let period: HealthPeriod
        let anchor: String?

        init(metric: String, overview: DeviceOverviewPayload?) {
            let kind = SignalCatalogItem.byKey(metric)?.kind
            let period: HealthPeriod = kind == "reading" || kind == "workout" ? .year : .week
            self.period = period
            guard let overview else { anchor = nil; return }
            let latest = metric == "workout"
                ? overview.recentWorkouts.first.map { SignalCatalogItem.localDatePart($0.startedAt) }
                : overview.metrics.first { $0.key == metric }?.latest?.date
            let bounds = periodBounds(period: period, anchor: overview.today, supports15m: false)
            anchor = latest.flatMap { $0 < bounds.from ? $0 : nil }
        }

        func queries(today: String) -> [[String: String]] {
            (period == .year ? [.year] : [HealthPeriod.week, .year]).map {
                periodBounds(period: $0, anchor: anchor ?? today, supports15m: false).query(summary: true)
            }
        }
    }

    /// Resolves query bounds and grain for `Day | Week | Month | Year`.
    nonisolated static func periodBounds(
        period: HealthPeriod,
        anchor: String,
        supports15m: Bool
    ) -> PeriodSpec {
        switch period {
        case .year:
            let year = Int(anchor.prefix(4)) ?? 2026
            return PeriodSpec(from: "\(year)-01-01", to: "\(year)-12-31", grain: nil, year: year)
        case .month:
            let ym = String(anchor.prefix(7))
            return PeriodSpec(from: "\(ym)-01", to: lastDayOfMonth(ym), grain: "day", year: nil)
        case .day:
            return PeriodSpec(from: anchor, to: anchor, grain: supports15m ? "15m" : "day", year: nil)
        case .week:
            return PeriodSpec(from: shiftLocalDate(anchor, by: -6), to: anchor, grain: "day", year: nil)
        }
    }

    nonisolated static func stepPeriodAnchor(
        period: HealthPeriod,
        anchor: String,
        today: String,
        direction: Int
    ) -> String? {
        switch period {
        case .year:
            let currentYear = Int(today.prefix(4)) ?? 2026
            let anchorYear = Int(anchor.prefix(4)) ?? currentYear
            let nextYear = anchorYear + direction
            if nextYear >= currentYear { return nil }
            return "\(max(1970, nextYear))-01-01"
        case .month:
            let currentYm = String(today.prefix(7))
            let utc = TimeZone(secondsFromGMT: 0) ?? .current
            let ym = String(anchor.prefix(7))
            guard let start = HealthDates.startOfLocalDate("\(ym)-01", in: utc),
                  let shifted = HealthDates.gregorian(in: utc).date(byAdding: .month, value: direction, to: start)
            else { return nil }
            let nextIso = HealthDates.localDate(of: shifted, in: utc)
            let nextYm = String(nextIso.prefix(7))
            return nextYm >= currentYm ? nil : "\(nextYm)-01"
        case .day, .week:
            let delta = period == .day ? 1 : 7
            let next = shiftLocalDate(anchor, by: direction * delta)
            return next >= today ? nil : next
        }
    }

    nonisolated static func isAtLatestPeriod(period: HealthPeriod, anchor: String, today: String) -> Bool {
        switch period {
        case .year:
            return String(anchor.prefix(4)) >= String(today.prefix(4))
        case .month:
            return String(anchor.prefix(7)) >= String(today.prefix(7))
        case .day, .week:
            return anchor >= today
        }
    }

    private nonisolated static func lastDayOfMonth(_ ym: String) -> String {
        let utc = TimeZone(secondsFromGMT: 0) ?? .current
        let cal = HealthDates.gregorian(in: utc)
        guard let first = HealthDates.startOfLocalDate("\(ym)-01", in: utc),
              let range = cal.range(of: .day, in: .month, for: first)
        else { return "\(ym)-28" }
        return String(format: "%@-%02d", ym, range.count)
    }

    nonisolated static func shiftLocalDate(_ iso: String, by days: Int) -> String {
        let utc = TimeZone(secondsFromGMT: 0) ?? .current
        guard let start = HealthDates.startOfLocalDate(iso, in: utc),
              let shifted = HealthDates.gregorian(in: utc).date(byAdding: .day, value: days, to: start)
        else { return iso }
        return HealthDates.localDate(of: shifted, in: utc)
    }
}
