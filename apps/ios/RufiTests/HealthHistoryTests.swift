import Charts
import Foundation
import Testing
@testable import Rufi

/// Pure Swift Testing suite for in-memory HealthKit history aggregation, overlap-merged
/// sleep stages, Day/Week/Month rollups, interactive calendar cells, delta badges,
/// chart slot builders, and Ask Rufi prompts.
struct HealthHistoryTests {
    private let utc = TimeZone(identifier: "UTC")!

    private func date(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0, _ minute: Int = 0) -> Date {
        var comps = DateComponents()
        comps.calendar = HealthDates.gregorian(in: utc)
        comps.timeZone = utc
        comps.year = year
        comps.month = month
        comps.day = day
        comps.hour = hour
        comps.minute = minute
        return comps.calendar!.date(from: comps)!
    }

    @Test func dailySleepMergesOverlappingSourcesAttributesByWakeDayAndIgnoresShorterNap() throws {
        // Overnight sleep Dec 11 23:00 -> Dec 12 06:00 (420 min) recorded by Watch (staged)
        // AND overlapping iPhone asleepUnspecified 23:15 -> 05:45 (must NOT double-count!),
        // plus a 40-min afternoon nap on Dec 12 14:00 -> 14:40 (must NOT overwrite or add to overnight).
        let intervals: [SleepInterval] = [
            SleepInterval(start: date(2026, 12, 11, 23, 0), end: date(2026, 12, 12, 0, 30), stage: .deep),     // 90m
            SleepInterval(start: date(2026, 12, 12, 0, 30), end: date(2026, 12, 12, 4, 30), stage: .core),     // 240m
            SleepInterval(start: date(2026, 12, 12, 4, 30), end: date(2026, 12, 12, 6, 0), stage: .rem),       // 90m
            // Overlapping second source (ring/phone)
            SleepInterval(start: date(2026, 12, 11, 23, 15), end: date(2026, 12, 12, 5, 45), stage: .asleepUnspecified),
            // Awake moment inside night (does not count as asleep)
            SleepInterval(start: date(2026, 12, 12, 2, 0), end: date(2026, 12, 12, 2, 15), stage: .awake),
            // Afternoon nap on Dec 12
            SleepInterval(start: date(2026, 12, 12, 14, 0), end: date(2026, 12, 12, 14, 40), stage: .core),
        ]

        let byDate = HealthHistory.dailySleepByLocalDate(from: intervals, zone: utc)
        #expect(byDate["2026-12-11"] == nil)

        let dec12 = try #require(byDate["2026-12-12"])
        #expect(dec12.minutes == 420)
        #expect(dec12.breakdown.totalMinutes == 420)
        #expect(dec12.breakdown.deepMinutes == 90)
        #expect(dec12.breakdown.coreMinutes == 240)
        #expect(dec12.breakdown.remMinutes == 90)
        #expect(dec12.breakdown.awakeMinutes == 15)
        #expect(dec12.breakdown.hasStages == true)
    }

    @Test func sleepHourlySlotsBucketAcrossMidnightWithoutDoubleCounting() throws {
        // 23:30 Dec 11 -> 02:30 Dec 12 (30m in 11p, 60m in 12a, 60m in 1a, 30m in 2a)
        // plus overlapping duplicate source 23:45 -> 02:15.
        let intervals: [SleepInterval] = [
            SleepInterval(start: date(2026, 12, 11, 23, 30), end: date(2026, 12, 12, 2, 30), stage: .core),
            SleepInterval(start: date(2026, 12, 11, 23, 45), end: date(2026, 12, 12, 2, 15), stage: .asleepUnspecified),
        ]

        let result = HealthHistory.sleepHourlySlots(for: "2026-12-12", from: intervals, zone: utc)
        #expect(result.breakdown?.totalMinutes == 180)
        #expect(result.slots.map(\.label) == ["11p", "12a", "1a", "2a"])
        #expect(result.slots.map(\.value) == [30, 60, 60, 30])
    }

    @Test func buildsRollingWeeksAndCalendarMonthsWithAccurateAveragesAndCalendarDots() throws {
        let now = date(2026, 12, 12, 15, 0) // Saturday Dec 12, 2026
        let walk = WorkoutSummary(
            id: "w-1",
            activity: .walking,
            rawActivityName: nil,
            startDate: date(2026, 12, 12, 8, 0),
            endDate: date(2026, 12, 12, 8, 28),
            durationSeconds: 28 * 60,
            activeEnergyKcal: 145,
            distanceMeters: 2400
        )
        let run = WorkoutSummary(
            id: "w-2",
            activity: .running,
            rawActivityName: nil,
            startDate: date(2026, 12, 11, 7, 0),
            endDate: date(2026, 12, 11, 7, 38),
            durationSeconds: 38 * 60,
            activeEnergyKcal: 380,
            distanceMeters: 6200
        )

        let history = HealthHistory.build(
            now: now,
            zone: utc,
            stepsByDate: [
                "2026-12-10": 9000,
                "2026-12-11": 11000,
                "2026-12-12": 8000,
                "2026-11-15": 7000,
            ],
            activeEnergyByDate: [
                "2026-12-11": 600,
                "2026-12-12": 400,
            ],
            restingHRByDate: [
                "2026-12-10": 60,
                "2026-12-11": 58,
                "2026-12-12": 59,
            ],
            distanceMetersByDate: [
                "2026-12-12": 6400,
            ],
            sleepIntervals: [
                SleepInterval(start: date(2026, 12, 10, 23, 0), end: date(2026, 12, 11, 6, 0), stage: .core), // 420m on Dec 11
                SleepInterval(start: date(2026, 12, 11, 22, 30), end: date(2026, 12, 12, 6, 30), stage: .core), // 480m on Dec 12
            ],
            workouts: [walk, run]
        )

        #expect(history.todayLocalDate == "2026-12-12")
        #expect(history.hasAnyData == true)
        #expect(history.weeks.count == 16)
        #expect(history.months.count == 12)

        // Latest week ("This wk": Dec 6 – 12) averages ONLY days that have readings (never zeros out missing days).
        let thisWeek = try #require(history.weeks.last)
        #expect(thisWeek.label == "Dec 6 – 12")
        #expect(thisWeek.shortSublabel == "This wk")
        #expect(thisWeek.days.count == 7)
        #expect(thisWeek.avgSleepMinutes == 450) // (420 + 480) / 2
        #expect(thisWeek.avgRestingHR == 59)     // (60 + 58 + 59) / 3
        #expect(thisWeek.totalSteps == 28000)
        #expect(abs((thisWeek.avgSteps ?? 0) - (28000.0 / 3.0)) < 0.01)
        #expect(thisWeek.avgActiveEnergyKcal == 500)
        #expect(thisWeek.workoutCount == 2)

        let lastWeek = history.weeks[history.weeks.count - 2]
        #expect(lastWeek.shortSublabel == "Last wk")
        #expect(lastWeek.label == "Nov 29 – Dec 5")

        // December 2026 calendar grid: Dec 1, 2026 is Tuesday -> 2 leading blank cells (Sun, Mon).
        let dec = try #require(history.months.last)
        #expect(dec.id == "2026-12")
        #expect(dec.fullLabel == "December 2026")
        #expect(dec.shortLabel == "Dec")
        #expect(dec.yearLabel == "2026")
        #expect(dec.days.count == 12) // Dec 1..12 elapsed

        let blanks = dec.calendarCells.prefix(while: { $0.dayNumber == nil })
        #expect(blanks.count == 2)

        let dec12Cell = try #require(dec.calendarCells.first(where: { $0.localDate == "2026-12-12" }))
        #expect(dec12Cell.isToday == true)
        #expect(dec12Cell.isFuture == false)
        #expect(dec12Cell.hasData == true)
        #expect(dec12Cell.hasWorkout == true)

        let dec13Cell = try #require(dec.calendarCells.first(where: { $0.localDate == "2026-12-13" }))
        #expect(dec13Cell.isFuture == true)
        #expect(dec13Cell.hasData == false)

        let dec5Cell = try #require(dec.calendarCells.first(where: { $0.localDate == "2026-12-05" }))
        #expect(dec5Cell.isFuture == false)
        #expect(dec5Cell.hasData == false)
    }

    @Test func bentoDisplaysComputeRealDeltaBadgesAndOmitMissingOnes() throws {
        let now = date(2026, 12, 12, 12, 0)
        let walk = WorkoutSummary(
            id: "w-1",
            activity: .walking,
            rawActivityName: nil,
            startDate: date(2026, 12, 12, 9, 0),
            endDate: date(2026, 12, 12, 9, 28),
            durationSeconds: 28 * 60,
            activeEnergyKcal: 150,
            distanceMeters: 2200
        )

        let history = HealthHistory.build(
            now: now,
            zone: utc,
            stepsByDate: ["2026-12-12": 8420, "2026-12-11": 7000],
            activeEnergyByDate: ["2026-12-12": 460],
            restingHRByDate: ["2026-12-11": 58, "2026-12-12": 58],
            distanceMetersByDate: ["2026-12-12": 6400],
            sleepIntervals: [
                SleepInterval(start: date(2026, 12, 10, 23, 0), end: date(2026, 12, 11, 5, 30), stage: .core), // 390m
                SleepInterval(start: date(2026, 12, 11, 22, 42), end: date(2026, 12, 12, 6, 0), stage: .core), // 438m
            ],
            workouts: [walk]
        )

        let today = try #require(history.daysByDate["2026-12-12"])
        let sleepCard = history.bentoDisplay(for: .sleep, day: today)
        #expect(sleepCard.primaryValue == "7h 18m")
        #expect(sleepCard.badge == "+24m vs avg") // avg(390, 438) = 414 -> 438 - 414 = +24m

        let rhrCard = history.bentoDisplay(for: .restingHR, day: today)
        #expect(rhrCard.primaryValue == "58")
        #expect(rhrCard.unit == "bpm")
        #expect(rhrCard.badge == "Steady")

        let stepsCard = history.bentoDisplay(for: .steps, day: today)
        #expect(stepsCard.primaryValue == "8,420")
        #expect(stepsCard.badge == "6.4 km")

        let energyCard = history.bentoDisplay(for: .activeEnergy, day: today)
        #expect(energyCard.primaryValue == "460")
        #expect(energyCard.unit == "kcal")
        #expect(energyCard.badge == "28m Walk")

        // Day without distance or workout must omit badges cleanly (no fabricated values).
        let yesterday = try #require(history.daysByDate["2026-12-11"])
        #expect(history.bentoDisplay(for: .steps, day: yesterday).badge == nil)
        #expect(history.bentoDisplay(for: .activeEnergy, day: yesterday).primaryValue == "–")
        #expect(history.bentoDisplay(for: .activeEnergy, day: yesterday).badge == nil)
    }

    @Test func dayStripExpandsWhenSelectingAnOlderCalendarDate() {
        let now = date(2026, 12, 12, 12, 0)
        let history = HealthHistory.empty(now: now, zone: utc)

        let defaultStrip = history.dayStrip()
        #expect(defaultStrip.count == 90)
        #expect(defaultStrip.last?.localDate == "2026-12-12")

        // Tapping a date 5 months earlier expands the strip to include it seamlessly.
        let expanded = history.dayStrip(including: "2026-06-15")
        #expect(expanded.first?.localDate == "2026-06-15")
        #expect(expanded.last?.localDate == "2026-12-12")
    }

    @Test func detailStatsShowRealStageBreakdownAndDashesWhenUnavailable() throws {
        let now = date(2026, 12, 12, 12, 0)
        let history = HealthHistory.build(
            now: now,
            zone: utc,
            stepsByDate: ["2026-12-12": 8420],
            activeEnergyByDate: [:],
            restingHRByDate: ["2026-12-12": 58],
            distanceMetersByDate: ["2026-12-12": 6400],
            sleepIntervals: [
                SleepInterval(start: date(2026, 12, 11, 23, 0), end: date(2026, 12, 12, 0, 28), stage: .deep),
                SleepInterval(start: date(2026, 12, 12, 0, 28), end: date(2026, 12, 12, 2, 14), stage: .rem),
                SleepInterval(start: date(2026, 12, 12, 2, 14), end: date(2026, 12, 12, 6, 18), stage: .core),
            ],
            workouts: []
        )
        let today = try #require(history.daysByDate["2026-12-12"])
        let intraday = DayIntradayData(
            localDate: "2026-12-12",
            hourlySteps: HealthHistory.buildHourlySlots(prefix: "steps", valuesByHour: [9: 1200, 18: 2360]),
            hourlyActiveEnergy: [],
            hourlyHeartRate: HealthHistory.buildHourlySlots(prefix: "hr", valuesByHour: [6: 54, 18: 118]),
            minHeartRate: 52,
            maxHeartRate: 128,
            sleepHourlyMinutes: [],
            sleepBreakdown: today.sleepBreakdown,
            sleepIntervals: []
        )

        let sleepStats = HealthHistory.dayStats(for: .sleep, day: today, intraday: intraday)
        #expect(sleepStats == [
            MetricStatItem(title: "Deep", value: "1h 28m"),
            MetricStatItem(title: "REM", value: "1h 46m"),
            MetricStatItem(title: "Core", value: "4h 04m"),
        ])

        let stepsStats = HealthHistory.dayStats(for: .steps, day: today, intraday: intraday)
        #expect(stepsStats == [
            MetricStatItem(title: "Total", value: "8,420"),
            MetricStatItem(title: "Peak", value: "6 PM"),
            MetricStatItem(title: "Distance", value: "6.4 km"),
        ])

        let rhrStats = HealthHistory.dayStats(for: .restingHR, day: today, intraday: intraday)
        #expect(rhrStats == [
            MetricStatItem(title: "Resting", value: "58 bpm"),
            MetricStatItem(title: "Min", value: "52 bpm"),
            MetricStatItem(title: "Max", value: "128 bpm"),
        ])

        // Empty period stats cleanly return "–" placeholders.
        let emptyPeriod = HealthHistory.periodStats(for: .activeEnergy, days: [])
        #expect(emptyPeriod == [
            MetricStatItem(title: "Average", value: "–"),
            MetricStatItem(title: "Min", value: "–"),
            MetricStatItem(title: "Max", value: "–"),
        ])
    }

    @Test func askRufiPromptAndDayCaptionsFormatCleanly() throws {
        let now = date(2026, 12, 12, 12, 0)
        let history = HealthHistory.empty(now: now, zone: utc)

        let today = try #require(history.daysByDate["2026-12-12"])
        let yesterday = try #require(history.daysByDate["2026-12-11"])
        let earlier = try #require(history.daysByDate["2026-12-08"])

        #expect(history.dayCaption(for: today) == "Today · Sat 12 Dec")
        #expect(history.dayCaption(for: yesterday) == "Yesterday · Fri 11 Dec")
        #expect(history.dayCaption(for: earlier) == "Tue 8 Dec")

        #expect(
            HealthHistory.askPrompt(metric: .sleep, grain: .day, periodLabel: "Sat 12 Dec")
                == "How does my sleep look on Sat 12 Dec?"
        )
        #expect(
            HealthHistory.askPrompt(metric: .steps, grain: .week, periodLabel: "Dec 6 – 12")
                == "How did my steps trend during Dec 6 – 12?"
        )
        #expect(
            HealthHistory.askPrompt(metric: .restingHR, grain: .month, periodLabel: "December 2026")
                == "How did my resting heart rate trend in December 2026?"
        )
    }

    @Test func metricChartColorIndicesMatchThemePalette() {
        let light = Theme.chartHex(dark: false)
        #expect(light[HealthBentoMetric.sleep.chartColorIndex] == "#247b8c")
        #expect(light[HealthBentoMetric.steps.chartColorIndex] == "#4f46e5")
        #expect(light[HealthBentoMetric.restingHR.chartColorIndex] == "#c24a32")
        #expect(light[HealthBentoMetric.activeEnergy.chartColorIndex] == "#a66810")
    }

    @Test func midnightDSTTransitionPreservesTodayInHistory() throws {
        let santiago = try #require(TimeZone(identifier: "America/Santiago"))
        let cal = HealthDates.gregorian(in: santiago)
        let now = try #require(cal.date(from: DateComponents(year: 2026, month: 9, day: 12, hour: 12)))
        let history = HealthHistory.build(
            now: now,
            zone: santiago,
            stepsByDate: ["2026-09-12": 5432],
            activeEnergyByDate: [:],
            restingHRByDate: [:],
            distanceMetersByDate: [:],
            sleepIntervals: [],
            workouts: [],
            monthCount: 2,
            weekCount: 4
        )
        #expect(history.todayLocalDate == "2026-09-12")
        #expect(history.days.last?.localDate == "2026-09-12")
        #expect(history.daysByDate["2026-09-12"]?.steps == 5432)
    }

    @Test func fallBackRepeatedHourPreservesBothBuckets() throws {
        let ny = try #require(TimeZone(identifier: "America/New_York"))
        let dayStart = try #require(HealthDates.startOfLocalDate("2026-11-01", in: ny))
        let cal = HealthDates.gregorian(in: ny)
        let dayEnd = cal.startOfDay(for: try #require(cal.date(byAdding: .day, value: 1, to: dayStart)))
        let first1AM = dayStart.addingTimeInterval(3600)
        let second1AM = dayStart.addingTimeInterval(7200)

        let slots = HealthHistory.buildHourlySlots(
            prefix: "steps",
            dayStart: dayStart,
            dayEnd: dayEnd,
            valuesByStart: [first1AM: 310, second1AM: 420],
            zone: ny
        )
        #expect(slots.count == 25)
        #expect(slots[1].value == 310)
        #expect(slots[2].value == 420)
        #expect(slots[1].label == "1a")
        #expect(slots[2].label == "1a (2)")
    }

    @Test func conflictingMultiSourceSleepStagesNeverDoubleCount() throws {
        // Watch reports 7h Core; ring overlaps 90m as Deep. Total is 420m,
        // non-conflicting Core is 330m, conflicting 90m stays unspecified (not counted in both).
        let intervals = [
            SleepInterval(start: date(2026, 12, 11, 23, 0), end: date(2026, 12, 12, 6, 0), stage: .core),
            SleepInterval(start: date(2026, 12, 12, 0, 0), end: date(2026, 12, 12, 1, 30), stage: .deep),
        ]
        let breakdown = try #require(HealthHistory.sleepBreakdown(from: intervals))
        #expect(breakdown.totalMinutes == 420)
        #expect(breakdown.coreMinutes == 330)
        #expect(breakdown.deepMinutes == 0)
        #expect(breakdown.unspecifiedMinutes == 90)
        #expect(breakdown.deepMinutes + breakdown.remMinutes + breakdown.coreMinutes <= breakdown.totalMinutes)
    }

    @Test func barMarkWidthAlwaysUsesPositiveFixedWidthNeverRatio() {
        for count in 1...25 {
            let points = MetricDetailView.barMarkWidthPoints(slotCount: count)
            #expect(points > 0)
            let dimension = String(describing: MetricDetailView.barMarkWidth(slotCount: count))
            #expect(dimension == String(describing: MarkDimension.fixed(points)))
            #expect(dimension != String(describing: MarkDimension.ratio(0.62)))
            #expect(dimension != String(describing: MarkDimension.ratio(0.56)))
        }
        #expect(MetricDetailView.barMarkWidthPoints(slotCount: 5) == 32)
        #expect(MetricDetailView.barMarkWidthPoints(slotCount: 7) == 24)
        #expect(MetricDetailView.barMarkWidthPoints(slotCount: 12) == 14)
        #expect(MetricDetailView.barMarkWidthPoints(slotCount: 24) == 8)
        #expect(MetricDetailView.barMarkWidthPoints(slotCount: 25) == 8)
        #expect(MetricDetailView.barMarkCornerRadius(slotCount: 7) == 6)
        #expect(MetricDetailView.barMarkCornerRadius(slotCount: 24) == 3)
    }

    @Test func sleepTimelineBuildsNonOverlappingStagedSegmentsAndIgnoresNap() throws {
        let intervals: [SleepInterval] = [
            SleepInterval(start: date(2026, 12, 11, 23, 30), end: date(2026, 12, 12, 0, 42), stage: .core),
            SleepInterval(start: date(2026, 12, 12, 0, 42), end: date(2026, 12, 12, 1, 40), stage: .deep),
            SleepInterval(start: date(2026, 12, 12, 1, 40), end: date(2026, 12, 12, 1, 55), stage: .awake),
            SleepInterval(start: date(2026, 12, 12, 1, 55), end: date(2026, 12, 12, 4, 30), stage: .core),
            // Contiguous Core segment coalesces with previous Core.
            SleepInterval(start: date(2026, 12, 12, 4, 30), end: date(2026, 12, 12, 5, 30), stage: .core),
            SleepInterval(start: date(2026, 12, 12, 5, 30), end: date(2026, 12, 12, 7, 12), stage: .rem),
            // Shorter afternoon nap must not belong to overnight episode.
            SleepInterval(start: date(2026, 12, 12, 14, 0), end: date(2026, 12, 12, 14, 40), stage: .core),
        ]

        let timeline = try #require(HealthHistory.sleepTimeline(for: "2026-12-12", from: intervals, zone: utc))
        #expect(timeline.hasStages == true)
        #expect(timeline.stageRows == ["Awake", "REM", "Core", "Deep"])
        #expect(timeline.start == date(2026, 12, 11, 23, 30))
        #expect(timeline.end == date(2026, 12, 12, 7, 12))
        #expect(timeline.segments.map(\.stage) == [.core, .deep, .awake, .core, .rem])
        #expect(timeline.segments[1].durationMinutes == 58)
        #expect(timeline.segments[3].start == date(2026, 12, 12, 1, 55))
        #expect(timeline.segments[3].end == date(2026, 12, 12, 5, 30))
        #expect(timeline.axisTickDates.count == 4)
        #expect(timeline.axisTickDates.first == timeline.start)
        #expect(timeline.axisTickDates.last == timeline.end)

        let hovered = try #require(timeline.segment(at: date(2026, 12, 12, 1, 10)))
        #expect(hovered.stage == .deep)
        #expect(HealthHistory.formatClockTime(hovered.start, zone: utc) == "12:42 AM")
        #expect(HealthHistory.formatClockTime(hovered.end, zone: utc) == "1:40 AM")
        #expect(HealthHistory.formatClockTime(date(2026, 12, 12, 2, 0), zone: utc, compactMinutes: true) == "2 AM")
    }

    @Test func sleepTimelineResolvesMultiSourceOverlapsChronologicallyWithoutOverlap() throws {
        // Watch reports staged Core night; Ring overlaps a Deep span inside Watch's Core
        // (ambiguous -> unspecified `Asleep`, matching `sleepBreakdown` totals); Watch logs a brief Awake bout.
        let intervals: [SleepInterval] = [
            SleepInterval(start: date(2026, 12, 11, 23, 0), end: date(2026, 12, 12, 3, 0), stage: .core),
            SleepInterval(start: date(2026, 12, 11, 23, 15), end: date(2026, 12, 12, 2, 45), stage: .asleepUnspecified),
            SleepInterval(start: date(2026, 12, 12, 0, 0), end: date(2026, 12, 12, 1, 30), stage: .deep),
            SleepInterval(start: date(2026, 12, 12, 3, 0), end: date(2026, 12, 12, 3, 15), stage: .awake),
            SleepInterval(start: date(2026, 12, 12, 3, 15), end: date(2026, 12, 12, 6, 0), stage: .core),
        ]

        let timeline = try #require(HealthHistory.sleepTimeline(for: "2026-12-12", from: intervals, zone: utc))
        let breakdown = try #require(HealthHistory.sleepBreakdown(from: intervals))
        #expect(timeline.hasStages == true)
        #expect(timeline.stageRows == ["Awake", "REM", "Core", "Deep", "Asleep"])
        #expect(timeline.segments.map(\.stage) == [.core, .asleep, .core, .awake, .core])

        let timelineCoreMin = Int((timeline.segments.filter { $0.stage == .core }.reduce(0.0) { $0 + $1.durationSeconds } / 60.0).rounded())
        let timelineDeepMin = Int((timeline.segments.filter { $0.stage == .deep }.reduce(0.0) { $0 + $1.durationSeconds } / 60.0).rounded())
        let timelineAsleepMin = Int((timeline.segments.filter { $0.stage == .asleep }.reduce(0.0) { $0 + $1.durationSeconds } / 60.0).rounded())
        #expect(timelineCoreMin == breakdown.coreMinutes)
        #expect(timelineDeepMin == breakdown.deepMinutes)
        #expect(timelineAsleepMin == breakdown.unspecifiedMinutes)

        for idx in 0..<(timeline.segments.count - 1) {
            #expect(timeline.segments[idx].end <= timeline.segments[idx + 1].start)
            #expect(timeline.segments[idx].end > timeline.segments[idx].start)
        }
        for seg in timeline.segments {
            #expect(timeline.stageRows.contains(seg.stage.rowLabel))
        }
    }

    @Test func sleepTimelineFallsBackToUnstagedRowsAndHandlesEmptyNight() throws {
        let unstagedIntervals: [SleepInterval] = [
            SleepInterval(start: date(2026, 12, 11, 23, 0), end: date(2026, 12, 12, 2, 0), stage: .asleepUnspecified),
            SleepInterval(start: date(2026, 12, 12, 2, 0), end: date(2026, 12, 12, 2, 20), stage: .awake),
            SleepInterval(start: date(2026, 12, 12, 2, 20), end: date(2026, 12, 12, 6, 30), stage: .asleepUnspecified),
        ]

        let timeline = try #require(HealthHistory.sleepTimeline(for: "2026-12-12", from: unstagedIntervals, zone: utc))
        #expect(timeline.hasStages == false)
        #expect(timeline.stageRows == ["Awake", "Asleep"])
        #expect(timeline.segments.map(\.stage) == [.asleep, .awake, .asleep])

        let history = HealthHistory.build(
            now: date(2026, 12, 12, 12, 0),
            zone: utc,
            stepsByDate: [:],
            activeEnergyByDate: [:],
            restingHRByDate: [:],
            distanceMetersByDate: [:],
            sleepIntervals: unstagedIntervals,
            workouts: []
        )
        let today = try #require(history.daysByDate["2026-12-12"])
        let intraday = DayIntradayData(
            localDate: "2026-12-12",
            hourlySteps: [],
            hourlyActiveEnergy: [],
            hourlyHeartRate: [],
            minHeartRate: nil,
            maxHeartRate: nil,
            sleepHourlyMinutes: [],
            sleepBreakdown: today.sleepBreakdown,
            sleepIntervals: unstagedIntervals,
            sleepTimeline: timeline
        )
        let stats = HealthHistory.dayStats(for: .sleep, day: today, intraday: intraday, zone: utc)
        #expect(stats == [
            MetricStatItem(title: "Total", value: "7h 10m"),
            MetricStatItem(title: "Bedtime", value: "11:00 PM"),
            MetricStatItem(title: "Wake", value: "6:30 AM"),
        ])

        // Empty night or non-matching date returns nil cleanly.
        #expect(HealthHistory.sleepTimeline(for: "2026-12-12", from: [], zone: utc) == nil)
        #expect(HealthHistory.sleepTimeline(for: "2026-12-13", from: unstagedIntervals, zone: utc) == nil)
    }

    @Test func dayHourlyXAxisTicksSpanFullDayIncludingDST() {
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 24, isDayHourly: true) == [0, 6, 12, 18, 23])
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 23, isDayHourly: true) == [0, 5, 11, 17, 22])
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 25, isDayHourly: true) == [0, 6, 12, 18, 24])
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 7, isDayHourly: false) == [0, 1, 2, 3, 4, 5, 6])
    }
}
