import Foundation
import SwiftUI

/// Time grain for Metric Detail and Signal Detail charts (`Day | Week | Month | Year`).
nonisolated enum HealthPeriod: String, CaseIterable, Hashable, Identifiable, Sendable {
    case day
    case week
    case month
    case year

    var id: String { rawValue }

    var title: String {
        switch self {
        case .day: "Day"
        case .week: "Week"
        case .month: "Month"
        case .year: "Year"
        }
    }

    var kicker: String {
        title.uppercased()
    }
}

/// The four Apple Health metrics shown in the Living Today 2×2 Bento grid and chart drill-down.
nonisolated enum HealthBentoMetric: String, CaseIterable, Hashable, Identifiable, Sendable {
    case sleep
    case restingHR
    case steps
    case activeEnergy

    var id: String { rawValue }

    var title: String {
        switch self {
        case .sleep: "Main sleep"
        case .restingHR: "Resting HR"
        case .steps: "Steps"
        case .activeEnergy: "Active Energy"
        }
    }

    var promptName: String {
        switch self {
        case .sleep: "sleep"
        case .restingHR: "resting heart rate"
        case .steps: "steps"
        case .activeEnergy: "active energy"
        }
    }

    var symbol: String {
        switch self {
        case .sleep: "moon.fill"
        case .restingHR: "heart.fill"
        case .steps: "figure.walk"
        case .activeEnergy: "flame.fill"
        }
    }

    var unit: String {
        switch self {
        case .sleep, .steps: ""
        case .restingHR: "bpm"
        case .activeEnergy: "kcal"
        }
    }

    /// Index into `Theme.chartHex(dark:)`.
    var chartColorIndex: Int {
        switch self {
        case .sleep: 0        // Teal #247b8c / #5ac8d8
        case .steps: 1        // Indigo #4f46e5 / #818cf8
        case .restingHR: 2    // Coral #c24a32 / #f08a73
        case .activeEnergy: 4 // Ochre #a66810 / #eab354
        }
    }

    var deviceMetricKey: String {
        switch self {
        case .sleep: "sleep"
        case .restingHR: "resting_heart_rate"
        case .steps: "steps"
        case .activeEnergy: "active_energy"
        }
    }

    var usesLineChart: Bool {
        self == .restingHR
    }

    @MainActor
    func color(dark: Bool) -> Color {
        let palette = Theme.chartHex(dark: dark)
        let hex = palette[chartColorIndex % palette.count]
        return Color(uiColor: UIColor(hex: hex) ?? .systemTeal)
    }
}

/// Merged, deduplicated sleep breakdown for a single night's episode.
nonisolated struct SleepBreakdown: Equatable, Sendable {
    let totalMinutes: Int
    let deepMinutes: Int
    let remMinutes: Int
    let coreMinutes: Int
    let awakeMinutes: Int

    var hasStages: Bool {
        deepMinutes > 0 || remMinutes > 0 || coreMinutes > 0
    }
}

/// Compact in-memory workout summary for Today and historical summaries.
nonisolated struct WorkoutSummary: Equatable, Identifiable, Sendable {
    let id: String
    let activity: WorkoutActivity
    let rawActivityName: String?
    let startDate: Date
    let endDate: Date
    let durationSeconds: Double
    let activeEnergyKcal: Double?
    let distanceMeters: Double?

    var durationMinutes: Int {
        max(1, Int((durationSeconds / 60.0).rounded()))
    }

    var displayName: String {
        switch activity {
        case .walking: "Walk"
        case .running: "Run"
        case .cycling: "Cycling"
        case .swimming: "Swim"
        case .strengthTraining, .functionalStrength: "Strength"
        case .yoga: "Yoga"
        case .hiit: "HIIT"
        case .hiking: "Hike"
        case .rowing: "Rowing"
        case .elliptical: "Elliptical"
        case .pilates: "Pilates"
        case .coreTraining: "Core"
        case .mixedCardio: "Cardio"
        case .cooldown: "Cooldown"
        case .dance: "Dance"
        case .badminton: "Badminton"
        case .tennis: "Tennis"
        case .cricket: "Cricket"
        case .basketball: "Basketball"
        case .soccer: "Soccer"
        case .stairClimbing: "Stairs"
        case .other:
            rawActivityName
                .map { $0.replacingOccurrences(of: "_", with: " ").capitalized }
                ?? "Workout"
        }
    }

    /// Compact badge text such as `"28m Walk"` or `"1h 5m Run"`.
    var shortBadge: String {
        "\(HealthHistory.formatCompactDuration(minutes: durationMinutes)) \(displayName)"
    }
}

/// One calendar day's in-memory Apple Health rollup.
nonisolated struct DaySummary: Equatable, Identifiable, Sendable {
    var id: String { localDate }
    let localDate: String
    let date: Date
    let weekdayShort: String
    let dayNumber: Int
    let steps: Double?
    let activeEnergyKcal: Double?
    let restingHeartRateBpm: Double?
    let hrvMs: Double?
    let distanceMeters: Double?
    let sleepMinutes: Int?
    let napMinutes: Int?
    let workouts: [WorkoutSummary]

    var hasAnyData: Bool {
        steps != nil
            || activeEnergyKcal != nil
            || restingHeartRateBpm != nil
            || sleepMinutes != nil
            || !workouts.isEmpty
    }

    var napCaption: String? {
        guard let napMinutes, napMinutes > 0 else { return nil }
        return "+ \(napMinutes)m nap"
    }

    func value(for metric: HealthBentoMetric) -> Double? {
        switch metric {
        case .sleep: sleepMinutes.map { Double($0) / 60.0 }
        case .restingHR: restingHeartRateBpm
        case .steps: steps
        case .activeEnergy: activeEnergyKcal
        }
    }
}

/// One rolling 7-day week rollup (oldest to newest).
nonisolated struct WeekSummary: Equatable, Identifiable, Sendable {
    let id: String
    let startDate: Date
    let endDate: Date
    let label: String
    let shortSublabel: String
    let days: [DaySummary]
    let avgSleepMinutes: Int?
    let avgRestingHR: Double?
    let minRestingHR: Double?
    let maxRestingHR: Double?
    let avgSteps: Double?
    let totalSteps: Double?
    let avgActiveEnergyKcal: Double?
    let totalActiveEnergyKcal: Double?
    let workouts: [WorkoutSummary]

    var workoutCount: Int { workouts.count }

    var hasAnyData: Bool {
        days.contains(where: \.hasAnyData)
    }
}

/// One weekly bucket inside a calendar month (for month sparklines and charts).
nonisolated struct MonthWeekBucket: Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let rangeLabel: String
    let avgSleepHours: Double?
    let avgRestingHR: Double?
    let avgSteps: Double?
    let avgActiveEnergy: Double?

    func value(for metric: HealthBentoMetric) -> Double? {
        switch metric {
        case .sleep: avgSleepHours
        case .restingHR: avgRestingHR
        case .steps: avgSteps
        case .activeEnergy: avgActiveEnergy
        }
    }
}

/// One cell in the interactive 7-column Month calendar grid.
nonisolated struct CalendarDayCell: Equatable, Identifiable, Sendable {
    let id: String
    let dayNumber: Int?
    let localDate: String?
    let date: Date?
    let isFuture: Bool
    let isToday: Bool
    let hasData: Bool
    let hasWorkout: Bool
}

/// One calendar month rollup + interactive calendar cells.
nonisolated struct MonthSummary: Equatable, Identifiable, Sendable {
    let id: String
    let year: Int
    let month: Int
    let firstOfMonth: Date
    let shortLabel: String
    let yearLabel: String
    let fullLabel: String
    let days: [DaySummary]
    let weeklyBuckets: [MonthWeekBucket]
    let calendarCells: [CalendarDayCell]
    let avgSleepMinutes: Int?
    let avgRestingHR: Double?
    let minRestingHR: Double?
    let maxRestingHR: Double?
    let avgSteps: Double?
    let avgActiveEnergyKcal: Double?
    let workouts: [WorkoutSummary]

    var workoutCount: Int { workouts.count }

    var hasAnyData: Bool {
        days.contains(where: \.hasAnyData)
    }
}

/// One bar or point slot in a Swift Charts series.
nonisolated struct ChartSlot: Equatable, Identifiable, Sendable {
    let id: String
    let index: Int
    let label: String
    let detailLabel: String
    let value: Double?

    static func points(in slots: [ChartSlot]) -> [(slot: ChartSlot, value: Double, run: Int)] {
        var run = 0
        return slots.compactMap { slot in
            guard let value = slot.value else {
                run += 1
                return nil
            }
            return (slot, value, run)
        }
    }
}

/// Stage row in the Apple Health-style Day Sleep timeline.
nonisolated enum SleepTimelineStage: String, Equatable, Hashable, Sendable {
    case awake
    case rem
    case core
    case deep
    case asleep

    var rowLabel: String {
        switch self {
        case .awake: "Awake"
        case .rem: "REM"
        case .core: "Core"
        case .deep: "Deep"
        case .asleep: "Asleep"
        }
    }

    /// Palette index into `Theme.chartHex(dark:)`.
    var chartColorIndex: Int {
        switch self {
        case .awake: 2  // Coral
        case .rem: 5    // Plum
        case .core: 0   // Teal
        case .deep: 1   // Indigo
        case .asleep: 1 // Indigo
        }
    }

    @MainActor
    func color(dark: Bool) -> Color {
        let palette = Theme.chartHex(dark: dark)
        let hex = palette[chartColorIndex % palette.count]
        return Color(uiColor: UIColor(hex: hex) ?? .systemIndigo)
    }
}

/// One non-overlapping chronological span in a night's Sleep Stages timeline.
nonisolated struct SleepTimelineSegment: Equatable, Identifiable, Sendable {
    let id: String
    let stage: SleepTimelineStage
    let start: Date
    let end: Date

    var durationSeconds: TimeInterval {
        max(0, end.timeIntervalSince(start))
    }

    var durationMinutes: Int {
        max(1, Int((durationSeconds / 60.0).rounded()))
    }
}

/// Deduplicated, chronological Sleep Stages timeline for a single night's primary episode.
nonisolated struct SleepTimeline: Equatable, Sendable {
    let start: Date
    let end: Date
    let hasStages: Bool
    let segments: [SleepTimelineSegment]

    /// Y-axis rows ordered top to bottom as in Apple Health.
    /// Includes an `"Asleep"` row when staged nights also contain unspecified or
    /// multi-source conflicting intervals so timeline durations match totals exactly.
    var stageRows: [String] {
        guard hasStages else { return ["Awake", "Asleep"] }
        if segments.contains(where: { $0.stage == .asleep }) {
            return ["Awake", "REM", "Core", "Deep", "Asleep"]
        }
        return ["Awake", "REM", "Core", "Deep"]
    }

    /// Four evenly spaced clock ticks from bedtime through wake time.
    var axisTickDates: [Date] {
        let span = end.timeIntervalSince(start)
        guard span > 60 else { return [start, end] }
        return [
            start,
            start.addingTimeInterval(span / 3.0),
            start.addingTimeInterval(span * 2.0 / 3.0),
            end,
        ]
    }

    /// Returns the segment covering `date`, falling back to the nearest segment when scrubbing across brief gaps.
    func segment(at date: Date) -> SleepTimelineSegment? {
        if let exact = segments.first(where: { date >= $0.start && date <= $0.end }) {
            return exact
        }
        return segments.min { lhs, rhs in
            let dl = min(abs(date.timeIntervalSince(lhs.start)), abs(date.timeIntervalSince(lhs.end)))
            let dr = min(abs(date.timeIntervalSince(rhs.start)), abs(date.timeIntervalSince(rhs.end)))
            return dl < dr
        }
    }
}

/// On-demand intraday series for a single Day in `MetricDetailView` (in-memory only).
nonisolated struct DayIntradayData: Equatable, Sendable {
    let localDate: String
    let hourlySteps: [ChartSlot]
    let hourlyActiveEnergy: [ChartSlot]
    let hourlyHeartRate: [ChartSlot]
    let minHeartRate: Double?
    let maxHeartRate: Double?
    var sleepBreakdown: SleepBreakdown?
    var sleepTimeline: SleepTimeline?

    static func empty(for localDate: String) -> DayIntradayData {
        DayIntradayData(localDate: localDate, hourlySteps: [], hourlyActiveEnergy: [],
                        hourlyHeartRate: [], minHeartRate: nil, maxHeartRate: nil)
    }
}

nonisolated struct MetricStatItem: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let value: String

    init(title: String, value: String) {
        self.id = title
        self.title = title
        self.value = value
    }
}

/// Presentation data for one Bento card on Living Today.
nonisolated struct BentoCardDisplay: Equatable, Sendable {
    let metric: HealthBentoMetric
    let primaryValue: String
    let unit: String
    let subtitle: String
    let badge: String?
    let sparkline: [Double?]
    let highlightIndex: Int?
}

/// Daily chart window built from the saved history in its reporting zone.
nonisolated struct HealthHistory: Equatable, Sendable {
    var lastSyncAt: Date?
    var from: String?
    let todayLocalDate: String
    let zone: TimeZone
    let days: [DaySummary]
    let daysByDate: [String: DaySummary]
    let weeks: [WeekSummary]
    let months: [MonthSummary]

    var hasAnyData: Bool {
        days.contains(where: \.hasAnyData)
    }

    static func empty(now: Date = .now, zone: TimeZone = .current) -> HealthHistory {
        build(
            now: now,
            zone: zone,
            stepsByDate: [:],
            activeEnergyByDate: [:],
            restingHRByDate: [:],
            distanceMetersByDate: [:],
            sleepByDate: [:],
            workouts: []
        )
    }

    /// Returns the Day strip window (default 90 days ending Today), expanding earlier if
    /// `includingLocalDate` is an older day tapped from the interactive Month calendar.
    func dayStrip(including selectedLocalDate: String? = nil, defaultCount: Int = 90) -> [DaySummary] {
        guard !days.isEmpty else { return [] }
        let defaultStart = max(0, days.count - defaultCount)
        if let selectedLocalDate,
           let idx = days.firstIndex(where: { $0.localDate == selectedLocalDate }),
           idx < defaultStart {
            return Array(days[idx...])
        }
        return Array(days[defaultStart...])
    }

    /// Returns up to `count` consecutive days ending at `localDate` (inclusive).
    func trailingDays(endingAt localDate: String, count: Int = 7) -> [DaySummary] {
        guard let endIdx = days.firstIndex(where: { $0.localDate == localDate }) else {
            return Array(days.suffix(count))
        }
        let startIdx = max(0, endIdx - count + 1)
        return Array(days[startIdx...endIdx])
    }

    /// Human caption for a selected day such as `"Today · Sat 12 Dec"` or `"Thu 10 Dec"`.
    func dayCaption(for day: DaySummary, now: Date = .now) -> String {
        let date = Self.formatDayMonth(day.date, zone: zone)
        guard let relative = relativeDay(day, now: now) else { return date }
        return "\(relative) · \(date)"
    }

    func relativeDay(_ day: DaySummary, now: Date) -> String? {
        let calendar = HealthDates.gregorian(in: zone)
        if calendar.isDate(day.date, inSameDayAs: now) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
           calendar.isDate(day.date, inSameDayAs: yesterday) { return "Yesterday" }
        return nil
    }

    // MARK: - Bento Card Display Builders (Pure, Real Data Only)

    func bentoDisplay(for metric: HealthBentoMetric, day: DaySummary) -> BentoCardDisplay {
        let slice = trailingDays(endingAt: day.localDate, count: 7)
        let sparkline = slice.map { $0.value(for: metric) }
        let highlight = sparkline.isEmpty ? nil : sparkline.count - 1

        switch metric {
        case .sleep:
            let primary = day.sleepMinutes.map(Self.formatSleep) ?? "–"
            let baseline = Self.average(slice.compactMap { $0.sleepMinutes.map(Double.init) })
            let badge: String?
            if let mins = day.sleepMinutes, let avg = baseline, slice.compactMap(\.sleepMinutes).count >= 2 {
                badge = Self.sleepDeltaBadge(minutes: mins, averageMinutes: avg)
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .sleep, primaryValue: primary, unit: "",
                subtitle: day.napCaption ?? "Night sleep", badge: day.napCaption == nil ? badge : nil, sparkline: sparkline, highlightIndex: highlight
            )

        case .restingHR:
            let primary = day.restingHeartRateBpm.map { "\(Int($0.rounded()))" } ?? "–"
            let unit = day.restingHeartRateBpm != nil ? "bpm" : ""
            let rhrValues = slice.compactMap(\.restingHeartRateBpm)
            let badge: String?
            if let current = day.restingHeartRateBpm, let avg = Self.average(rhrValues), rhrValues.count >= 2 {
                badge = Self.rhrDeltaBadge(bpm: current, averageBpm: avg)
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .restingHR, primaryValue: primary, unit: unit,
                subtitle: "Resting", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )

        case .steps:
            let primary = day.steps.map { Int($0.rounded()).formatted() } ?? "–"
            let badge: String? = day.distanceMeters.flatMap { meters in
                meters >= 100 ? Self.formatKilometers(meters) : nil
            }
            return BentoCardDisplay(
                metric: .steps, primaryValue: primary, unit: "",
                subtitle: "Daily steps", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )

        case .activeEnergy:
            let primary = day.activeEnergyKcal.map { Int($0.rounded()).formatted() } ?? "–"
            let unit = day.activeEnergyKcal != nil ? "kcal" : ""
            let badge: String?
            if day.workouts.count == 1, let workout = day.workouts.first {
                badge = workout.shortBadge
            } else if day.workouts.count > 1 {
                badge = "\(day.workouts.count) workouts"
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .activeEnergy, primaryValue: primary, unit: unit,
                subtitle: "Active burn", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )
        }
    }

    func bentoDisplay(for metric: HealthBentoMetric, week: WeekSummary) -> BentoCardDisplay {
        let sparkline = week.days.map { $0.value(for: metric) }
        let highlight = sparkline.lastIndex(where: { $0 != nil })

        switch metric {
        case .sleep:
            let primary = week.avgSleepMinutes.map(Self.formatSleep) ?? "–"
            return BentoCardDisplay(
                metric: .sleep, primaryValue: primary, unit: "",
                subtitle: "7-day avg", badge: week.avgSleepMinutes != nil ? "Per night" : nil,
                sparkline: sparkline, highlightIndex: highlight
            )

        case .restingHR:
            let primary = week.avgRestingHR.map { "\(Int($0.rounded()))" } ?? "–"
            let unit = week.avgRestingHR != nil ? "bpm" : ""
            let badge: String?
            if let lo = week.minRestingHR, let hi = week.maxRestingHR, week.days.compactMap(\.restingHeartRateBpm).count >= 2 {
                let spread = Int((hi - lo).rounded())
                badge = spread <= 2 ? "Steady" : "\(Int(lo.rounded()))–\(Int(hi.rounded()))"
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .restingHR, primaryValue: primary, unit: unit,
                subtitle: "7-day avg", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )

        case .steps:
            let primary = week.avgSteps.map { Int($0.rounded()).formatted() } ?? "–"
            let badge = week.totalSteps.map(Self.formatStepTotalBadge)
            return BentoCardDisplay(
                metric: .steps, primaryValue: primary, unit: "",
                subtitle: "Daily avg", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )

        case .activeEnergy:
            let primary = week.avgActiveEnergyKcal.map { Int($0.rounded()).formatted() } ?? "–"
            let unit = week.avgActiveEnergyKcal != nil ? "kcal" : ""
            let badge: String?
            if week.workoutCount == 1 {
                badge = "1 workout"
            } else if week.workoutCount > 1 {
                badge = "\(week.workoutCount) workouts"
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .activeEnergy, primaryValue: primary, unit: unit,
                subtitle: "Daily avg", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )
        }
    }

    func bentoDisplay(for metric: HealthBentoMetric, month: MonthSummary, previousMonth: MonthSummary?) -> BentoCardDisplay {
        let sparkline = month.weeklyBuckets.map { $0.value(for: metric) }
        let highlight = sparkline.lastIndex(where: { $0 != nil })

        switch metric {
        case .sleep:
            let primary = month.avgSleepMinutes.map(Self.formatSleep) ?? "–"
            return BentoCardDisplay(
                metric: .sleep, primaryValue: primary, unit: "",
                subtitle: "Monthly avg", badge: month.avgSleepMinutes != nil ? "Per night" : nil,
                sparkline: sparkline, highlightIndex: highlight
            )

        case .restingHR:
            let primary = month.avgRestingHR.map { "\(Int($0.rounded()))" } ?? "–"
            let unit = month.avgRestingHR != nil ? "bpm" : ""
            let badge: String?
            if let lo = month.minRestingHR, let hi = month.maxRestingHR, month.days.compactMap(\.restingHeartRateBpm).count >= 2 {
                let spread = Int((hi - lo).rounded())
                badge = spread <= 2 ? "Steady" : "\(Int(lo.rounded()))–\(Int(hi.rounded()))"
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .restingHR, primaryValue: primary, unit: unit,
                subtitle: "Monthly avg", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )

        case .steps:
            let primary = month.avgSteps.map { Int($0.rounded()).formatted() } ?? "–"
            let badge: String?
            if let curr = month.avgSteps, let prev = previousMonth?.avgSteps, prev > 0 {
                badge = Self.percentDeltaBadge(current: curr, baseline: prev)
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .steps, primaryValue: primary, unit: "",
                subtitle: "Daily avg", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )

        case .activeEnergy:
            let primary = month.avgActiveEnergyKcal.map { Int($0.rounded()).formatted() } ?? "–"
            let unit = month.avgActiveEnergyKcal != nil ? "kcal" : ""
            let badge: String?
            if month.workoutCount == 1 {
                badge = "1 workout"
            } else if month.workoutCount > 1 {
                badge = "\(month.workoutCount) workouts"
            } else {
                badge = nil
            }
            return BentoCardDisplay(
                metric: .activeEnergy, primaryValue: primary, unit: unit,
                subtitle: "Daily avg", badge: badge, sparkline: sparkline, highlightIndex: highlight
            )
        }
    }

    // MARK: - Detail Chart Slots & Stats Builders (Pure)

    func latestDay(for metric: HealthBentoMetric) -> String {
        days.last { $0.value(for: metric) != nil }?.localDate ?? todayLocalDate
    }

    /// The year chart uses the same units as device-data (sleep in minutes).
    func yearMonths(for metric: HealthBentoMetric, year: Int) -> [DeviceMonthBucketItem] {
        (1...12).map { number in
            let id = String(format: "%04d-%02d", year, number)
            let days = months.first { $0.id == id }?.days ?? []
            let values = days.compactMap { day in
                metric == .sleep ? day.sleepMinutes.map(Double.init) : day.value(for: metric)
            }
            return DeviceMonthBucketItem(month: id, count: values.count, valueCount: values.count,
                                         value2Count: nil, sum: values.isEmpty ? nil : values.reduce(0, +),
                                         mean: Self.average(values), mean2: nil, min: values.min(), max: values.max())
        }
    }

    func weekChartSlots(for metric: HealthBentoMetric, week: WeekSummary) -> [ChartSlot] {
        week.days.enumerated().map { idx, day in
            let detail = Self.formatDayMonth(day.date, zone: zone)
            return ChartSlot(
                id: day.localDate,
                index: idx,
                label: day.weekdayShort,
                detailLabel: detail,
                value: day.value(for: metric)
            )
        }
    }

    func monthChartSlots(for metric: HealthBentoMetric, month: MonthSummary) -> [ChartSlot] {
        month.weeklyBuckets.enumerated().map { idx, bucket in
            ChartSlot(
                id: bucket.id,
                index: idx,
                label: bucket.label,
                detailLabel: bucket.rangeLabel,
                value: bucket.value(for: metric)
            )
        }
    }

    static func dayStats(
        for metric: HealthBentoMetric,
        day: DaySummary,
        intraday: DayIntradayData,
        zone: TimeZone = .current
    ) -> [MetricStatItem] {
        switch metric {
        case .sleep:
            let breakdown = intraday.sleepBreakdown
            if let breakdown, breakdown.hasStages {
                return [
                    MetricStatItem(title: "Deep", value: breakdown.deepMinutes > 0 ? formatSleep(breakdown.deepMinutes) : "–"),
                    MetricStatItem(title: "REM", value: breakdown.remMinutes > 0 ? formatSleep(breakdown.remMinutes) : "–"),
                    MetricStatItem(title: "Core", value: breakdown.coreMinutes > 0 ? formatSleep(breakdown.coreMinutes) : "–"),
                ]
            }
            let total = (breakdown?.totalMinutes ?? day.sleepMinutes).map(formatSleep) ?? "–"
            if let timeline = intraday.sleepTimeline {
                return [
                    MetricStatItem(title: "Total", value: total),
                    MetricStatItem(title: "Bedtime", value: formatClockTime(timeline.start, zone: zone)),
                    MetricStatItem(title: "Wake", value: formatClockTime(timeline.end, zone: zone)),
                ]
            }
            let awake = (breakdown?.awakeMinutes).flatMap { $0 > 0 ? formatSleep($0) : nil } ?? "–"
            return [
                MetricStatItem(title: "Asleep", value: total),
                MetricStatItem(title: "Deep", value: "–"),
                MetricStatItem(title: "Awake", value: awake),
            ]

        case .restingHR:
            let resting = day.restingHeartRateBpm.map { "\(Int($0.rounded())) bpm" } ?? "–"
            let minHR = intraday.minHeartRate.map { "\(Int($0.rounded())) bpm" } ?? "–"
            let maxHR = intraday.maxHeartRate.map { "\(Int($0.rounded())) bpm" } ?? "–"
            return [
                MetricStatItem(title: "Resting", value: resting),
                MetricStatItem(title: "Min", value: minHR),
                MetricStatItem(title: "Max", value: maxHR),
            ]

        case .steps:
            let total = day.steps.map { Int($0.rounded()).formatted() } ?? "–"
            let peak = intraday.hourlySteps
                .compactMap { slot -> (String, Double)? in
                    guard let v = slot.value, v > 0 else { return nil }
                    return (slot.detailLabel, v)
                }
                .max(by: { $0.1 < $1.1 })?.0 ?? "–"
            let dist = day.distanceMeters.flatMap { $0 >= 100 ? formatKilometers($0) : nil } ?? "–"
            return [
                MetricStatItem(title: "Total", value: total),
                MetricStatItem(title: "Peak", value: peak),
                MetricStatItem(title: "Distance", value: dist),
            ]

        case .activeEnergy:
            let active = day.activeEnergyKcal.map { "\(Int($0.rounded()).formatted()) kcal" } ?? "–"
            let peak = intraday.hourlyActiveEnergy
                .compactMap { slot -> (String, Double)? in
                    guard let v = slot.value, v > 0 else { return nil }
                    return (slot.detailLabel, v)
                }
                .max(by: { $0.1 < $1.1 })?.0 ?? "–"
            let workoutText: String
            if day.workouts.count == 1, let first = day.workouts.first {
                workoutText = first.shortBadge
            } else if day.workouts.count > 1 {
                workoutText = "\(day.workouts.count) logged"
            } else {
                workoutText = "–"
            }
            return [
                MetricStatItem(title: "Active", value: active),
                MetricStatItem(title: "Peak", value: peak),
                MetricStatItem(title: "Workout", value: workoutText),
            ]
        }
    }

    static func periodStats(for metric: HealthBentoMetric, days: [DaySummary]) -> [MetricStatItem] {
        let values = days.compactMap { $0.value(for: metric) }
        guard !values.isEmpty else {
            return [
                MetricStatItem(title: "Average", value: "–"),
                MetricStatItem(title: "Min", value: "–"),
                MetricStatItem(title: "Max", value: "–"),
            ]
        }
        let avg = values.reduce(0, +) / Double(values.count)
        let lo = values.min() ?? avg
        let hi = values.max() ?? avg
        return [
            MetricStatItem(title: "Average", value: formatMetricValue(avg, metric: metric, includeUnit: true)),
            MetricStatItem(title: "Min", value: formatMetricValue(lo, metric: metric, includeUnit: true)),
            MetricStatItem(title: "Max", value: formatMetricValue(hi, metric: metric, includeUnit: true)),
        ]
    }

    static func formatMetricValue(_ value: Double, metric: HealthBentoMetric, includeUnit: Bool) -> String {
        switch metric {
        case .sleep:
            formatSleep(Int((value * 60.0).rounded()))
        case .restingHR:
            includeUnit ? "\(Int(value.rounded())) bpm" : "\(Int(value.rounded()))"
        case .steps:
            Int(value.rounded()).formatted()
        case .activeEnergy:
            includeUnit ? "\(Int(value.rounded()).formatted()) kcal" : Int(value.rounded()).formatted()
        }
    }

    static func askPrompt(metric: HealthBentoMetric, grain: HealthPeriod, periodLabel: String) -> String {
        switch grain {
        case .day:
            "How does my \(metric.promptName) look on \(periodLabel)?"
        case .week:
            "How did my \(metric.promptName) trend during \(periodLabel)?"
        case .month, .year:
            "How did my \(metric.promptName) trend in \(periodLabel)?"
        }
    }

    // MARK: - Formatting & Delta Helpers (Pure)

    static func formatSleep(_ totalMinutes: Int) -> String {
        let clamped = max(0, totalMinutes)
        let hours = clamped / 60
        let mins = clamped % 60
        if hours == 0 {
            return "\(mins)m"
        }
        return String(format: "%dh %02dm", hours, mins)
    }

    static func formatCompactDuration(minutes: Int) -> String {
        let clamped = max(1, minutes)
        let hours = clamped / 60
        let mins = clamped % 60
        if hours == 0 { return "\(mins)m" }
        if mins == 0 { return "\(hours)h" }
        return "\(hours)h \(mins)m"
    }

    static func formatKilometers(_ meters: Double) -> String {
        String(format: "%.1f km", meters / 1000.0)
    }

    static func formatStepTotalBadge(_ total: Double) -> String {
        let rounded = Int(total.rounded())
        if rounded >= 1000 {
            let k = Int((Double(rounded) / 1000.0).rounded())
            return "\(k)k total"
        }
        return "\(rounded) total"
    }

    static func sleepDeltaBadge(minutes: Int, averageMinutes: Double) -> String {
        let diff = Int((Double(minutes) - averageMinutes).rounded())
        if abs(diff) < 5 { return "On avg" }
        let sign = diff > 0 ? "+" : "-"
        return "\(sign)\(formatCompactDuration(minutes: abs(diff))) vs avg"
    }

    static func rhrDeltaBadge(bpm: Double, averageBpm: Double) -> String {
        let diff = Int((bpm - averageBpm).rounded())
        if abs(diff) <= 1 { return "Steady" }
        let sign = diff > 0 ? "+" : ""
        return "\(sign)\(diff) vs avg"
    }

    static func percentDeltaBadge(current: Double, baseline: Double) -> String {
        guard baseline > 0 else { return "" }
        let pct = Int((((current - baseline) / baseline) * 100.0).rounded())
        if abs(pct) < 2 { return "Steady" }
        return pct > 0 ? "+\(pct)%" : "\(pct)%"
    }

    static func average(_ values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }

    // MARK: - Pure Builder (Day / Week / Month Rollups & Calendar)

    /// Builds a complete 12-month `HealthHistory` deterministically from pre-fetched maps.
    static func build(
        now: Date,
        zone: TimeZone,
        stepsByDate: [String: Double],
        activeEnergyByDate: [String: Double],
        restingHRByDate: [String: Double],
        hrvByDate: [String: Double] = [:],
        distanceMetersByDate: [String: Double],
        sleepByDate: [String: Int],
        napsByDate: [String: Int] = [:],
        workouts: [WorkoutSummary],
        monthCount: Int = 12,
        weekCount: Int = 16,
        minDays: Int = 370
    ) -> HealthHistory {
        let cal = HealthDates.gregorian(in: zone)
        let todayStart = cal.startOfDay(for: now)
        let todayLocal = HealthDates.localDate(of: todayStart, in: zone)

        var workoutsByDate: [String: [WorkoutSummary]] = [:]
        for w in workouts {
            let key = HealthDates.localDate(of: w.startDate, in: zone)
            workoutsByDate[key, default: []].append(w)
        }
        for key in workoutsByDate.keys {
            workoutsByDate[key]?.sort { $0.durationSeconds > $1.durationSeconds }
        }

        // Start at the 1st of the earliest month in the 12-month window.
        let currentMonthComps = cal.dateComponents([.year, .month], from: todayStart)
        let currentMonthStart = cal.date(from: currentMonthComps) ?? todayStart
        let earliestMonthStart = cal.date(byAdding: .month, value: -(max(1, monthCount) - 1), to: currentMonthStart)
            ?? todayStart

        // Ensure we also cover at least `weekCount * 7` days and the full 52-week Signals year window.
        let earliestWeekStart = cal.date(byAdding: .day, value: -(max(1, weekCount) * 7 - 1), to: todayStart) ?? todayStart
        let earliestYearStart = cal.date(byAdding: .day, value: -(max(1, minDays) - 1), to: todayStart) ?? todayStart
        let rangeStart = min(earliestMonthStart, earliestWeekStart, earliestYearStart)

        var days: [DaySummary] = []
        var daysByDate: [String: DaySummary] = [:]
        var cursor = rangeStart
        while cursor <= todayStart {
            let local = HealthDates.localDate(of: cursor, in: zone)
            let dow = weekdayAbbrev(cal.component(.weekday, from: cursor))
            let dom = cal.component(.day, from: cursor)
            let day = DaySummary(
                localDate: local,
                date: cursor,
                weekdayShort: dow,
                dayNumber: dom,
                steps: stepsByDate[local],
                activeEnergyKcal: activeEnergyByDate[local],
                restingHeartRateBpm: restingHRByDate[local],
                hrvMs: hrvByDate[local],
                distanceMeters: distanceMetersByDate[local],
                sleepMinutes: sleepByDate[local],
                napMinutes: napsByDate[local],
                workouts: workoutsByDate[local] ?? []
            )
            days.append(day)
            daysByDate[local] = day
            guard let rawNext = cal.date(byAdding: .day, value: 1, to: cursor) else { break }
            let next = cal.startOfDay(for: rawNext)
            guard next > cursor else { break }
            cursor = next
        }

        // Build rolling 7-day weeks ending Today (oldest → newest).
        var weeks: [WeekSummary] = []
        for offsetFromLatest in stride(from: max(0, weekCount - 1), through: 0, by: -1) {
            let endOffset = -(offsetFromLatest * 7)
            let startOffset = endOffset - 6
            guard let start = cal.date(byAdding: .day, value: startOffset, to: todayStart),
                  let end = cal.date(byAdding: .day, value: endOffset, to: todayStart)
            else { continue }

            var weekDays: [DaySummary] = []
            for d in 0..<7 {
                if let date = cal.date(byAdding: .day, value: d, to: start) {
                    let key = HealthDates.localDate(of: date, in: zone)
                    if let existing = daysByDate[key] {
                        weekDays.append(existing)
                    }
                }
            }
            let sleepVals = weekDays.compactMap { $0.sleepMinutes.map(Double.init) }
            let rhrVals = weekDays.compactMap(\.restingHeartRateBpm)
            let stepVals = weekDays.compactMap(\.steps)
            let energyVals = weekDays.compactMap(\.activeEnergyKcal)
            let weekWorkouts = weekDays.flatMap(\.workouts)

            let sublabel: String
            switch offsetFromLatest {
            case 0: sublabel = "This wk"
            case 1: sublabel = "Last wk"
            default: sublabel = "\(offsetFromLatest)w ago"
            }

            weeks.append(WeekSummary(
                id: HealthDates.localDate(of: start, in: zone),
                startDate: start,
                endDate: end,
                label: formatRangeLabel(start: start, end: end, zone: zone),
                shortSublabel: sublabel,
                days: weekDays,
                avgSleepMinutes: average(sleepVals).map { Int($0.rounded()) },
                avgRestingHR: average(rhrVals),
                minRestingHR: rhrVals.min(),
                maxRestingHR: rhrVals.max(),
                avgSteps: average(stepVals),
                totalSteps: stepVals.isEmpty ? nil : stepVals.reduce(0, +),
                avgActiveEnergyKcal: average(energyVals),
                totalActiveEnergyKcal: energyVals.isEmpty ? nil : energyVals.reduce(0, +),
                workouts: weekWorkouts
            ))
        }

        // Build calendar months (oldest → newest).
        var months: [MonthSummary] = []
        for offsetFromLatest in stride(from: max(0, monthCount - 1), through: 0, by: -1) {
            guard let first = cal.date(byAdding: .month, value: -offsetFromLatest, to: currentMonthStart),
                  let dayRange = cal.range(of: .day, in: .month, for: first)
            else { continue }

            let comps = cal.dateComponents([.year, .month], from: first)
            let year = comps.year ?? 2026
            let month = comps.month ?? 1
            let monthId = String(format: "%04d-%02d", year, month)
            let daysInMonth = dayRange.count
            let firstWeekday = cal.component(.weekday, from: first) // 1 = Sun ... 7 = Sat
            let leadingBlanks = max(0, firstWeekday - 1)

            var monthDays: [DaySummary] = []
            var cells: [CalendarDayCell] = []
            for blank in 0..<leadingBlanks {
                cells.append(CalendarDayCell(
                    id: "\(monthId)-blank-\(blank)",
                    dayNumber: nil,
                    localDate: nil,
                    date: nil,
                    isFuture: false,
                    isToday: false,
                    hasData: false,
                    hasWorkout: false
                ))
            }

            for dayNum in 1...daysInMonth {
                guard let date = cal.date(byAdding: .day, value: dayNum - 1, to: first) else { continue }
                let local = HealthDates.localDate(of: date, in: zone)
                let isFuture = date > todayStart
                let isToday = local == todayLocal
                let summary = daysByDate[local]
                if let summary, !isFuture {
                    monthDays.append(summary)
                }
                cells.append(CalendarDayCell(
                    id: local,
                    dayNumber: dayNum,
                    localDate: local,
                    date: date,
                    isFuture: isFuture,
                    isToday: isToday,
                    hasData: !isFuture && (summary?.hasAnyData == true),
                    hasWorkout: !isFuture && !(summary?.workouts.isEmpty ?? true)
                ))
            }

            // Build weekly buckets (W1..W5) across elapsed days of the month.
            var buckets: [MonthWeekBucket] = []
            var bucketStart = 0
            var weekIndex = 1
            while bucketStart < monthDays.count {
                let bucketEnd = min(monthDays.count, bucketStart + 7)
                let slice = Array(monthDays[bucketStart..<bucketEnd])
                let sleepHours = slice.compactMap { $0.sleepMinutes.map { Double($0) / 60.0 } }
                let rhrVals = slice.compactMap(\.restingHeartRateBpm)
                let stepVals = slice.compactMap(\.steps)
                let energyVals = slice.compactMap(\.activeEnergyKcal)
                let rangeLabel: String
                if let s = slice.first?.date, let e = slice.last?.date {
                    rangeLabel = formatRangeLabel(start: s, end: e, zone: zone)
                } else {
                    rangeLabel = "W\(weekIndex)"
                }
                buckets.append(MonthWeekBucket(
                    id: "\(monthId)-W\(weekIndex)",
                    label: "W\(weekIndex)",
                    rangeLabel: rangeLabel,
                    avgSleepHours: average(sleepHours),
                    avgRestingHR: average(rhrVals),
                    avgSteps: average(stepVals),
                    avgActiveEnergy: average(energyVals)
                ))
                bucketStart = bucketEnd
                weekIndex += 1
            }

            let sleepVals = monthDays.compactMap { $0.sleepMinutes.map(Double.init) }
            let rhrVals = monthDays.compactMap(\.restingHeartRateBpm)
            let stepVals = monthDays.compactMap(\.steps)
            let energyVals = monthDays.compactMap(\.activeEnergyKcal)
            let monthWorkouts = monthDays.flatMap(\.workouts)

            months.append(MonthSummary(
                id: monthId,
                year: year,
                month: month,
                firstOfMonth: first,
                shortLabel: monthShortName(month),
                yearLabel: "\(year)",
                fullLabel: "\(monthFullName(month)) \(year)",
                days: monthDays,
                weeklyBuckets: buckets,
                calendarCells: cells,
                avgSleepMinutes: average(sleepVals).map { Int($0.rounded()) },
                avgRestingHR: average(rhrVals),
                minRestingHR: rhrVals.min(),
                maxRestingHR: rhrVals.max(),
                avgSteps: average(stepVals),
                avgActiveEnergyKcal: average(energyVals),
                workouts: monthWorkouts
            ))
        }

        return HealthHistory(
            todayLocalDate: todayLocal,
            zone: zone,
            days: days,
            daysByDate: daysByDate,
            weeks: weeks,
            months: months
        )
    }

    /// Builds chronological hourly slots across `[dayStart, dayEnd)` keyed by real bucket start
    /// instants so fall-back DST repeated hours stay distinct and spring-forward days stay exact.
    static func buildHourlySlots(
        prefix: String,
        dayStart: Date,
        dayEnd: Date,
        valuesByStart: [Date: Double],
        zone: TimeZone
    ) -> [ChartSlot] {
        let cal = HealthDates.gregorian(in: zone)
        var slots: [ChartSlot] = []
        var seenHourCount: [Int: Int] = [:]
        var cursor = dayStart
        var idx = 0
        while cursor < dayEnd && idx < 26 {
            let hour = cal.component(.hour, from: cursor)
            let occurrence = (seenHourCount[hour] ?? 0) + 1
            seenHourCount[hour] = occurrence
            let suffix = occurrence > 1 ? " (\(occurrence))" : ""
            slots.append(ChartSlot(
                id: "\(prefix)-\(idx)",
                index: idx,
                label: compactHourLabel(hour) + suffix,
                detailLabel: fullHourLabel(hour) + suffix,
                value: valuesByStart[cursor]
            ))
            cursor = cursor.addingTimeInterval(3600)
            idx += 1
        }
        return slots
    }

    // MARK: - Date Formatting Helpers (Deterministic, Gregorian)

    private static let weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let shortMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    private static let initialMonths = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"]
    private static let fullMonths = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ]

    static func weekdayAbbrev(_ weekday: Int) -> String {
        let idx = max(1, min(7, weekday)) - 1
        return weekdays[idx]
    }

    static func monthShortName(_ month: Int) -> String {
        let idx = max(1, min(12, month)) - 1
        return shortMonths[idx]
    }

    static func monthInitial(_ month: Int) -> String {
        let idx = max(1, min(12, month)) - 1
        return initialMonths[idx]
    }

    static func monthFullName(_ month: Int) -> String {
        let idx = max(1, min(12, month)) - 1
        return fullMonths[idx]
    }

    static func formatDayMonth(_ date: Date, zone: TimeZone) -> String {
        let cal = HealthDates.gregorian(in: zone)
        let dow = weekdayAbbrev(cal.component(.weekday, from: date))
        let dom = cal.component(.day, from: date)
        let mon = monthShortName(cal.component(.month, from: date))
        return "\(dow) \(dom) \(mon)"
    }

    static func formatRangeLabel(start: Date, end: Date, zone: TimeZone) -> String {
        let cal = HealthDates.gregorian(in: zone)
        let sMonth = cal.component(.month, from: start)
        let eMonth = cal.component(.month, from: end)
        let sDay = cal.component(.day, from: start)
        let eDay = cal.component(.day, from: end)
        if sMonth == eMonth {
            return "\(monthShortName(sMonth)) \(sDay) – \(eDay)"
        }
        return "\(monthShortName(sMonth)) \(sDay) – \(monthShortName(eMonth)) \(eDay)"
    }

    static func compactHourLabel(_ hour: Int) -> String {
        let h = ((hour % 24) + 24) % 24
        switch h {
        case 0: return "12a"
        case 1...11: return "\(h)a"
        case 12: return "12p"
        default: return "\(h - 12)p"
        }
    }

    static func fullHourLabel(_ hour: Int) -> String {
        let h = ((hour % 24) + 24) % 24
        switch h {
        case 0: return "12 AM"
        case 1...11: return "\(h) AM"
        case 12: return "12 PM"
        default: return "\(h - 12) PM"
        }
    }

    /// Formats a real clock timestamp such as `"11:30 PM"`, `"7:12 AM"`, or (when
    /// `compactMinutes` is true and on the hour) `"2 AM"`.
    static func formatClockTime(_ date: Date, zone: TimeZone, compactMinutes: Bool = false) -> String {
        let cal = HealthDates.gregorian(in: zone)
        let comps = cal.dateComponents([.hour, .minute], from: date)
        let hour24 = ((comps.hour ?? 0) % 24 + 24) % 24
        let minute = max(0, min(59, comps.minute ?? 0))
        let period = hour24 < 12 ? "AM" : "PM"
        let hour12 = hour24 % 12 == 0 ? 12 : hour24 % 12
        if compactMinutes && minute == 0 {
            return "\(hour12) \(period)"
        }
        return String(format: "%d:%02d %@", hour12, minute, period)
    }
}

/// The Mac assigns local days, picks senders and separates naps before the phone
/// builds its calendar. The setup snapshot is independent of these charts.
nonisolated struct SyncedHistory: Decodable, Sendable {
    struct Day: Decodable, Sendable {
        let date: String
        let steps, activeEnergyKcal, restingHrBpm, hrvMs, distanceM, sleepAsleepMin, sleepNapMin: Double?
        let workouts: [Workout]
    }

    struct Workout: Decodable, Sendable {
        let id, activity: String
        let rawActivity: String?
        let startMs, endMs, durationS: Double
        let distanceM, energyKcal: Double?

        var summary: WorkoutSummary {
            WorkoutSummary(id: id, activity: WorkoutActivity(rawValue: activity) ?? .other,
                           rawActivityName: rawActivity, startDate: Date(timeIntervalSince1970: startMs / 1000),
                           endDate: Date(timeIntervalSince1970: endMs / 1000), durationSeconds: durationS,
                           activeEnergyKcal: energyKcal, distanceMeters: distanceM)
        }
    }

    let from: String?
    let to, reportingZone: String
    let lastSyncAt: String?
    let days: [Day]

    func history() throws(Door.Problem) -> HealthHistory {
        guard let zone = TimeZone(identifier: reportingZone),
              let today = HealthDates.startOfLocalDate(to, in: zone) else { throw .mismatch }
        let byDate = Dictionary(grouping: days, by: \.date).compactMapValues(\.first)
        var result = HealthHistory.build(
            now: today, zone: zone,
            stepsByDate: byDate.compactMapValues(\.steps),
            activeEnergyByDate: byDate.compactMapValues(\.activeEnergyKcal),
            restingHRByDate: byDate.compactMapValues(\.restingHrBpm),
            hrvByDate: byDate.compactMapValues(\.hrvMs),
            distanceMetersByDate: byDate.compactMapValues(\.distanceM),
            sleepByDate: byDate.compactMapValues { $0.sleepAsleepMin.map { Int($0.rounded()) } },
            napsByDate: byDate.compactMapValues { $0.sleepNapMin.map { Int($0.rounded()) } },
            workouts: days.flatMap { $0.workouts.map(\.summary) }
        )
        result.from = from
        result.lastSyncAt = lastSyncAt.flatMap(Words.instant)
        return result
    }
}

nonisolated struct SyncedSleep: Decodable {
    struct Night: Decodable {
        let episodes: [Episode]
    }
    struct Episode: Decodable {
        let kind: String
        let asleepMin, awakeMin: Double
        let coreMin, deepMin, remMin: Double?
        let stages: [Stage]
    }
    struct Stage: Decodable {
        let startMs, endMs: Double
        let stage: SleepStage
    }
    let items: [Night]

    func detail(for day: String) -> DayIntradayData {
        var result = DayIntradayData.empty(for: day)
        guard let main = items.first?.episodes.first(where: { $0.kind == "main" }) else { return result }
        let breakdown = SleepBreakdown(
            totalMinutes: Int(main.asleepMin.rounded()), deepMinutes: Int((main.deepMin ?? 0).rounded()),
            remMinutes: Int((main.remMin ?? 0).rounded()), coreMinutes: Int((main.coreMin ?? 0).rounded()),
            awakeMinutes: Int(main.awakeMin.rounded())
        )
        result.sleepBreakdown = breakdown
        let segments = main.stages.compactMap { item -> SleepTimelineSegment? in
            let stage: SleepTimelineStage
            switch item.stage {
            case .awake: stage = .awake
            case .rem: stage = .rem
            case .deep: stage = .deep
            case .core: stage = .core
            case .asleepUnspecified: stage = .asleep
            case .unknown, .inBed: return nil
            }
            return SleepTimelineSegment(id: String(item.startMs), stage: stage,
                                        start: Date(timeIntervalSince1970: item.startMs / 1000),
                                        end: Date(timeIntervalSince1970: item.endMs / 1000))
        }
        if let first = segments.first, let last = segments.last {
            result.sleepTimeline = SleepTimeline(start: first.start, end: last.end,
                                                 hasStages: breakdown.hasStages, segments: segments)
        }
        return result
    }
}

nonisolated struct SyncedBuckets: Decodable {
    struct Bucket: Decodable {
        let startedAt: String
        let sum, mean, min, max: Double?
        let sampleCount: Int?
    }
    let items: [Bucket]

    func detail(for metric: HealthBentoMetric, day: String, zone: TimeZone) -> DayIntradayData {
        let calendar = HealthDates.gregorian(in: zone)
        guard let start = HealthDates.startOfLocalDate(day, in: zone),
              let end = calendar.dateInterval(of: .day, for: start)?.end else { return .empty(for: day) }
        var values: [Date: Double] = [:]
        var counts: [Date: Double] = [:]
        for bucket in items {
            guard let at = Words.instant(bucket.startedAt) else { continue }
            // Elapsed hours keep both occurrences of a repeated hour distinct.
            let hour = start.addingTimeInterval(floor(at.timeIntervalSince(start) / 3600) * 3600)
            if let sum = bucket.sum {
                values[hour, default: 0] += sum
            } else if let mean = bucket.mean {
                let weight = Double(max(1, bucket.sampleCount ?? 1))
                values[hour, default: 0] += mean * weight
                counts[hour, default: 0] += weight
            }
        }
        for (hour, count) in counts { values[hour, default: 0] /= count }
        let slots = HealthHistory.buildHourlySlots(prefix: metric.rawValue, dayStart: start, dayEnd: end,
                                                    valuesByStart: values, zone: zone)
        return DayIntradayData(localDate: day, hourlySteps: metric == .steps ? slots : [],
                               hourlyActiveEnergy: metric == .activeEnergy ? slots : [],
                               hourlyHeartRate: metric == .restingHR ? slots : [],
                               minHeartRate: items.compactMap(\.min).min(), maxHeartRate: items.compactMap(\.max).max())
    }
}

nonisolated extension HealthBentoMetric {
    var graphPage: OfflinePage {
        switch self {
        case .sleep: .sleep
        case .steps: .steps
        case .activeEnergy: .energy
        case .restingHR: .pulse
        }
    }

    var graphKey: String { String(graphPage.rawValue.dropFirst("device-data/".count)) }

    func dayQuery(_ day: String) -> [String: String] {
        var query = ["from": day, "to": day]
        if self != .sleep { query["grain"] = "15m" }
        return query
    }
}

/// Keep the reporting day and zone with a graph even if another day's
/// history arrives while this request is in flight.
nonisolated struct DayGraph: Sendable {
    let zone: TimeZone
    let detail: DayIntradayData

    init(_ data: Data, metric: HealthBentoMetric) throws {
        struct Range: Decodable {
            let from, to, reportingZone, metric: String
            let grain: String?
        }
        let decoder = JSONDecoder()
        let range = try decoder.decode(Range.self, from: data)
        guard range.from == range.to, let zone = TimeZone(identifier: range.reportingZone),
              range.metric == metric.graphKey,
              range.grain == metric.dayQuery(range.to)["grain"] else { throw Door.Problem.mismatch }
        self.zone = zone
        detail = metric == .sleep
            ? try decoder.decode(SyncedSleep.self, from: data).detail(for: range.to)
            : try decoder.decode(SyncedBuckets.self, from: data).detail(for: metric, day: range.to, zone: zone)
    }
}
