import Charts
import Foundation
import Testing
@testable import Rufi

/// Pure Swift Testing suite for synced history, resolved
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

    @Test func syncedHistoryKeepsTheMacDayMainSleepNapsAndMeasuredZero() throws {
        let json = """
        {"to":"2026-12-12","reportingZone":"Asia/Kolkata","lastSyncAt":"2026-12-12T07:12:00.000Z",
         "days":[{"date":"2026-12-12","steps":0,"activeEnergyKcal":460.4,"restingHrBpm":58,
                  "sleepAsleepMin":420,"sleepNapMin":40,
                  "workouts":[{"id":"a","activity":"running","startMs":1797015600000,
                               "endMs":1797017400000,"durationS":1800}]}]}
        """
        let history = try JSONDecoder().decode(SyncedHistory.self, from: Data(json.utf8)).history()
        let day = try #require(history.days.last)
        #expect(history.zone.identifier == "Asia/Kolkata")
        #expect(history.lastSyncAt == date(2026, 12, 12, 7, 12))
        #expect(day.steps == 0)
        #expect(day.activeEnergyKcal == 460.4)
        #expect(day.restingHeartRateBpm == 58)
        #expect(day.workouts.first?.durationMinutes == 30)
        #expect(day.sleepMinutes == 420)
        #expect(day.napMinutes == 40)
        #expect(history.bentoDisplay(for: .sleep, day: day).primaryValue == "7h 00m")
        #expect(history.weeks.last?.avgSleepMinutes == 420)
        #expect(history.daysByDate["2026-12-11"]?.sleepMinutes == nil)
    }

    @Test func hourlyDetailUsesOnlySyncedBucketsAndWeightsPulseBySampleCount() throws {
        let json = """
        {"items":[{"startedAt":"2026-12-12T09:00:00+00:00","mean":60,"min":54,"sampleCount":3},
                  {"startedAt":"2026-12-12T09:15:00+00:00","mean":80,"max":90,"sampleCount":1}]}
        """
        let buckets = try JSONDecoder().decode(SyncedBuckets.self, from: Data(json.utf8))
        let data = buckets.detail(for: .restingHR, day: "2026-12-12", zone: utc)
        #expect(data.hourlyHeartRate[9].value == 65)
        #expect(data.hourlyHeartRate[10].value == nil)
        #expect(data.minHeartRate == 54)
        #expect(data.maxHeartRate == 90)
    }

    @Test func missingSlotsBreakLinesAndZeroIsStillAReading() {
        let values: [Double?] = [60, 61, nil, 0, nil, 58]
        let slots = values.enumerated().map { index, value in
            ChartSlot(id: String(index), index: index, label: "", detailLabel: "", value: value)
        }
        let points = ChartSlot.points(in: slots)
        #expect(points.map(\.value) == [60, 61, 0, 58])
        #expect(points[0].run == points[1].run)
        #expect(points[1].run != points[2].run)
        #expect(points[2].run != points[3].run)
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
            sleepByDate: ["2026-12-11": 420, "2026-12-12": 480],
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
            sleepByDate: ["2026-12-11": 390, "2026-12-12": 438],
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
            sleepByDate: ["2026-12-12": 438],
            workouts: []
        )
        let today = try #require(history.daysByDate["2026-12-12"])
        let intraday = DayIntradayData(
            localDate: "2026-12-12",
            hourlySteps: [ChartSlot(id: "evening", index: 18, label: "6p", detailLabel: "6 PM", value: 2360)],
            hourlyActiveEnergy: [], hourlyHeartRate: [],
            minHeartRate: 52, maxHeartRate: 128,
            sleepBreakdown: SleepBreakdown(totalMinutes: 438, deepMinutes: 88, remMinutes: 106,
                                           coreMinutes: 244, awakeMinutes: 0)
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

        #expect(history.dayCaption(for: today, now: now) == "Today · Sat 12 Dec")
        #expect(history.dayCaption(for: yesterday, now: now) == "Yesterday · Fri 11 Dec")
        #expect(history.dayCaption(for: earlier, now: now) == "Tue 8 Dec")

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
            sleepByDate: [:],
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
        func stage(_ kind: SleepStage, _ start: Date, _ end: Date) -> SyncedSleep.Stage {
            .init(startMs: start.timeIntervalSince1970 * 1000, endMs: end.timeIntervalSince1970 * 1000, stage: kind)
        }
        let main = SyncedSleep.Episode(kind: "main", asleepMin: 447, awakeMin: 15,
                                       coreMin: 287, deepMin: 58, remMin: 102, stages: [
            stage(.core, date(2026, 12, 11, 23, 30), date(2026, 12, 12, 0, 42)),
            stage(.deep, date(2026, 12, 12, 0, 42), date(2026, 12, 12, 1, 40)),
            stage(.awake, date(2026, 12, 12, 1, 40), date(2026, 12, 12, 1, 55)),
            stage(.core, date(2026, 12, 12, 1, 55), date(2026, 12, 12, 5, 30)),
            stage(.rem, date(2026, 12, 12, 5, 30), date(2026, 12, 12, 7, 12))
        ])
        let nap = SyncedSleep.Episode(kind: "nap", asleepMin: 40, awakeMin: 0,
                                      coreMin: nil, deepMin: nil, remMin: nil, stages: [])
        let sleep = SyncedSleep(items: [.init(episodes: [nap, main])])
        let timeline = try #require(sleep.detail(for: "2026-12-12").sleepTimeline)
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

    @Test func sleepTimelineFallsBackToUnstagedRowsAndHandlesEmptyNight() throws {
        let json = """
        {"items":[{"episodes":[{"kind":"main","asleepMin":430,"awakeMin":20,"coreMin":null,
          "deepMin":null,"remMin":null,"stages":[
            {"startMs":1797030000000,"endMs":1797040800000,"stage":"asleep_unspecified"},
            {"startMs":1797040800000,"endMs":1797042000000,"stage":"awake"},
            {"startMs":1797042000000,"endMs":1797057000000,"stage":"asleep_unspecified"}]}]}]}
        """
        let intraday = try JSONDecoder().decode(SyncedSleep.self, from: Data(json.utf8)).detail(for: "2026-12-12")
        let timeline = try #require(intraday.sleepTimeline)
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
            sleepByDate: ["2026-12-12": 430],
            workouts: []
        )
        let today = try #require(history.daysByDate["2026-12-12"])
        let stats = HealthHistory.dayStats(for: .sleep, day: today, intraday: intraday, zone: utc)
        #expect(stats == [
            MetricStatItem(title: "Total", value: "7h 10m"),
            MetricStatItem(title: "Bedtime", value: "11:00 PM"),
            MetricStatItem(title: "Wake", value: "6:30 AM"),
        ])

        #expect(SyncedSleep(items: []).detail(for: "2026-12-12").sleepTimeline == nil)
    }

    @Test func dayHourlyXAxisTicksSpanFullDayIncludingDST() {
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 24, isDayHourly: true) == [0, 6, 12, 18, 23])
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 23, isDayHourly: true) == [0, 5, 11, 17, 22])
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 25, isDayHourly: true) == [0, 6, 12, 18, 24])
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 7, isDayHourly: false) == [0, 1, 2, 3, 4, 5, 6])
    }

    @Test func recordedSignalSectionsCoverTheCatalogOnceAndHideEmptyGroups() {
        let keys = Set(SignalCatalogItem.all.map(\.key))
        let grouped = SignalSection.recorded(keys).flatMap(\.keys)
        #expect(grouped.sorted() == keys.sorted())
        #expect(SignalSection.recorded(["weight"]).map(\.title) == ["Body"])
        #expect(SignalSection.recorded(["blood_glucose"]).map(\.title) == ["Metabolic"])
        #expect(SignalSection.recorded(["weight", "blood_glucose"]).map(\.title) == ["Body & Metabolic"])
        #expect(SignalCatalogItem.formatValue(key: "blood_pressure", value: 121, value2: 78, compact: true) == "121/78")
        #expect(SignalCatalogItem.byKey("workout")?.kind == "workout")
        #expect(SignalCatalogItem.formatValue(key: "blood_pressure", value: 122, value2: 78) == "122/78 mmHg")
        #expect(SignalCatalogItem.formatValue(key: "spo2", value: 98) == "98%")
        #expect(SignalCatalogItem.formatValue(key: "blood_glucose", value: 96) == "96 mg/dL")
        #expect(SignalCatalogItem.formatValue(key: "ecg", value: 64, label: "sinus_rhythm") == "Sinus rhythm · 64 bpm")
    }

    @Test func decodesDeviceOverviewSourcesAndAllDetailShapes() throws {
        let overviewJson = """
        {
          "reportingZone": "Asia/Kolkata",
          "today": "2026-12-12",
          "lastSyncAt": "2026-12-12T08:00:00.000Z",
          "sources": [
            {
              "id": "src-1",
              "name": "Asha's iPhone",
              "system": "apple_health",
              "reportingZone": "Asia/Kolkata",
              "lastSyncAt": "2026-12-12T08:00:00.000Z",
              "latestReadingAt": "2026-12-12T07:30:00.000Z",
              "metrics": ["blood_pressure", "steps", "workout"],
              "producers": [
                {
                  "id": "com.omron",
                  "name": "Omron Cuff",
                  "metrics": ["blood_pressure"],
                  "latestAt": "2026-12-12T07:30:00.000Z"
                }
              ]
            }
          ],
          "metrics": [
            {
              "key": "blood_pressure",
              "kind": "reading",
              "unit": "mm[Hg]",
              "supports15m": false,
              "latest": {
                "date": "2026-12-12",
                "observedAt": "2026-12-12T07:30:00+05:30",
                "value": 122,
                "value2": 78,
                "sourceId": "src-1",
                "producer": "Omron Cuff",
                "producerId": "com.omron"
              }
            }
          ],
          "recentWorkouts": []
        }
        """
        let overview = try JSONDecoder().decode(DeviceOverviewPayload.self, from: Data(overviewJson.utf8))
        #expect(overview.sources.count == 1)
        #expect(overview.sources[0].metrics == ["blood_pressure", "steps", "workout"])
        #expect(overview.sources[0].producers.first?.name == "Omron Cuff")
        #expect(overview.metrics.first?.latest?.value == 122)
        #expect(overview.metrics.first?.latest?.value2 == 78)

        let readingJson = """
        {
          "metric": "blood_pressure",
          "kind": "reading",
          "reportingZone": "Asia/Kolkata",
          "coverage": [{"sourceId": "src-1", "name": "Asha's iPhone", "system": "apple_health", "syncedAt": "2026-12-12T08:00:00.000Z", "allowedFrom": null, "historyFrom": null, "backfillDone": true, "status": "ok"}],
          "from": null,
          "to": null,
          "unit": "mm[Hg]",
          "next": "cursor-2",
          "items": [
            {
              "id": "bp-1",
              "startedAt": "2026-12-12T07:30:00+05:30",
              "endedAt": "2026-12-12T07:30:00+05:30",
              "tzOffsetMin": 330,
              "sourceId": "src-1",
              "producer": "Omron Cuff",
              "producerId": "com.omron",
              "device": "HEM-7361T",
              "details": {"userEntered": true},
              "value": 122,
              "value2": 78,
              "label": null
            }
          ]
        }
        """
        let readingDetail = try JSONDecoder().decode(DeviceDetailPayload.self, from: Data(readingJson.utf8))
        #expect(readingDetail.kind == "reading")
        #expect(readingDetail.next == "cursor-2")
        #expect(readingDetail.readings.count == 1)
        let bp = try #require(readingDetail.readings.first)
        #expect(SignalCatalogItem.readingContextTags(key: "blood_pressure", reading: bp) == ["Manual entry"])
        #expect(SignalCatalogItem.localClockTime(bp.startedAt) == "07:30")
        #expect(SignalCatalogItem.localUtcOffset(bp.startedAt) == "+05:30")
        #expect(SignalCatalogItem.formatOffset(bp.tzOffsetMin) == "+05:30")
    }

    @Test func safeNumericFormattingHandlesExtremeNonFiniteAndFractionalValues() {
        // Extreme & non-finite inputs never trap and return an unavailable dash.
        #expect(SignalCatalogItem.formatValue(key: "blood_glucose", value: 1e20) == "–")
        #expect(SignalCatalogItem.formatValue(key: "blood_glucose", value: .nan) == "–")
        #expect(SignalCatalogItem.formatValue(key: "blood_glucose", value: .infinity) == "–")
        #expect(SignalCatalogItem.formatValue(key: "blood_glucose", value: -.infinity) == "–")
        #expect(SignalCatalogItem.formatValue(key: "steps", value: 1e25) == "–")
        #expect(SignalCatalogItem.formatValue(key: "sleep", value: 1e20) == "–")
        #expect(SignalCatalogItem.formatValue(key: "sleep", value: -30) == "–")
        #expect(SignalCatalogItem.formatValue(key: "blood_pressure", value: 1e20, value2: 80) == "–")
        #expect(SignalCatalogItem.formatValue(key: "blood_pressure", value: 120, value2: 1e20) == "120 mmHg")
        #expect(SignalCatalogItem.formatValue(key: "wrist_temperature", value: .nan) == "–")
        #expect(SignalCatalogItem.formatValue(key: "wrist_temperature", value: 1e30) == "–")
        #expect(SignalCatalogItem.formatActiveMinutes(1e20) == "–")
        #expect(SignalCatalogItem.formatActiveMinutes(.nan) == "–")

        // Normal fractional values round consistently without changing stored data.
        #expect(SignalCatalogItem.formatValue(key: "blood_glucose", value: 96.6) == "97 mg/dL")
        #expect(SignalCatalogItem.formatValue(key: "spo2", value: 98.4) == "98%")
        #expect(SignalCatalogItem.formatValue(key: "weight", value: 64.25) == "64.2 kg")
        #expect(SignalCatalogItem.formatValue(key: "wrist_temperature", value: -1.4) == "-1.4 °C")
        #expect(SignalCatalogItem.formatActiveMinutes(75.4) == "1h 15m")
    }

    @Test func safeChartYAxisDomainHandlesNegativeEmptyAndExtremeBounds() {
        // Single negative wrist temperature (-10) must never produce a reversed range (0...-6).
        let negLine = SignalMetricDetailView.safeYAxisDomain(values: [-10], usesLine: true)
        #expect(negLine.lowerBound.isFinite && negLine.upperBound.isFinite)
        #expect(negLine.lowerBound < negLine.upperBound)
        #expect(negLine.contains(-10))

        let mixedLine = SignalMetricDetailView.safeYAxisDomain(values: [-1.5, 0.8], usesLine: true)
        #expect(mixedLine.lowerBound < -1.5 && mixedLine.upperBound > 0.8)

        // Non-finite and overflow values fall back cleanly to a finite ordered domain.
        let extreme = SignalMetricDetailView.safeYAxisDomain(
            values: [.nan, .infinity, -.infinity, Double.greatestFiniteMagnitude, 1e20],
            usesLine: true
        )
        #expect(extreme == 0...10)

        let negBar = SignalMetricDetailView.safeYAxisDomain(values: [-10], usesLine: false)
        #expect(negBar.lowerBound < negBar.upperBound)
        #expect(negBar.contains(-10))

        let zeroBar = SignalMetricDetailView.safeYAxisDomain(values: [0], usesLine: false)
        #expect(zeroBar.lowerBound == 0 && zeroBar.upperBound >= 1)
    }

    @Test func alertThresholdsLabelOnceWithAndWithoutValue() throws {
        #expect(SignalCatalogItem.formatValue(key: "high_heart_rate_alert", value: 120) == "> 120 bpm threshold")
        #expect(SignalCatalogItem.formatValue(key: "low_heart_rate_alert", value: 45) == "< 45 bpm threshold")
        #expect(SignalCatalogItem.formatValue(key: "high_heart_rate_alert", value: nil, label: "high_heart_rate") == "High heart rate")
        #expect(SignalCatalogItem.formatValue(key: "low_heart_rate_alert", value: nil, label: nil) == "Low heart rate")
        #expect(SignalCatalogItem.formatValue(key: "high_heart_rate_alert", value: 1e20) == "High heart rate")

        let alertJson = """
        {"id":"a1","startedAt":"2026-11-01T17:30:00+05:30","endedAt":"2026-11-01T17:30:00+05:30",
         "tzOffsetMin":-300,"sourceId":"s1","producer":"Apple Watch","producerId":"com.apple.watch",
         "device":null,"details":null,"value":120,"value2":null,"label":"high_heart_rate"}
        """
        let alert = try JSONDecoder().decode(DeviceReadingItem.self, from: Data(alertJson.utf8))
        #expect(SignalCatalogItem.readingContextTags(key: "high_heart_rate_alert", reading: alert).isEmpty)
    }

    @Test func localTimestampPartsStayConsistentForTravelAndFallBackDST() throws {
        // Travel: reading at 12:00 UTC shown in Kolkata (+05:30) even when tzOffsetMin was NY (-300).
        let travel = "2026-11-01T17:30:00+05:30"
        #expect(SignalCatalogItem.localDatePart(travel) == "2026-11-01")
        #expect(SignalCatalogItem.localClockTime(travel) == "17:30")
        #expect(SignalCatalogItem.localUtcOffset(travel) == "+05:30")
        let expectedTravel = try #require(Words.instant("2026-11-01T12:00:00Z"))
        let reconstructedTravel = try #require(Words.instant(
            "\(SignalCatalogItem.localDatePart(travel))T\(SignalCatalogItem.localClockTime(travel)):00\(SignalCatalogItem.localUtcOffset(travel))"
        ))
        #expect(reconstructedTravel == expectedTravel)

        // Fall-back hour: two 01:15 readings carry distinct -04:00 and -05:00 offsets (1h apart).
        let first = "2026-11-01T01:15:00-04:00"
        let second = "2026-11-01T01:15:00-05:00"
        #expect(SignalCatalogItem.localUtcOffset(first) == "-04:00")
        #expect(SignalCatalogItem.localUtcOffset(second) == "-05:00")
        let d1 = try #require(Words.instant(first))
        let d2 = try #require(Words.instant(second))
        #expect(d2.timeIntervalSince(d1) == 3600)
        #expect(SignalCatalogItem.localUtcOffset("2026-11-01T12:00:00Z") == "+00:00")
    }

    @Test func signalDetailQueryStatePreventsStaleFiltersAppendRacesAndPreservesRowsOnAppendFailure() throws {
        func makeDetail(metric: String, kind: String, ids: [String], next: String?) throws -> DeviceDetailPayload {
            let itemsJson: String
            if kind == "reading" {
                itemsJson = ids.map { id in
                    """
                    {"id":"\(id)","startedAt":"2026-12-12T07:30:00+05:30","endedAt":"2026-12-12T07:30:00+05:30",
                     "tzOffsetMin":330,"sourceId":"src-1","producer":"Cuff","producerId":"p",
                     "device":null,"details":null,"value":120,"value2":78,"label":null}
                    """
                }.joined(separator: ",")
            } else {
                itemsJson = ids.map { id in
                    """
                    {"id":"\(id)","startedAt":"2026-12-12T07:30:00+05:30","endedAt":"2026-12-12T08:00:00+05:30",
                     "tzOffsetMin":330,"sourceId":"src-1","producer":"Watch","producerId":"p",
                     "device":null,"details":null,"activity":"running","activeMin":30,
                     "distanceM":5000,"energyKcal":320,"hrAvgBpm":145,"hrMaxBpm":168,"indoor":false}
                    """
                }.joined(separator: ",")
            }
            let nextJson = next.map { "\"\($0)\"" } ?? "null"
            let raw = """
            {"metric":"\(metric)","kind":"\(kind)","reportingZone":"Asia/Kolkata",
             "coverage":[],"from":null,"to":null,"unit":null,"next":\(nextJson),"items":[\(itemsJson)]}
            """
            return try JSONDecoder().decode(DeviceDetailPayload.self, from: Data(raw.utf8))
        }

        // 1. Load cuff A, start paging A, switch to cuff B; B finishes first, then A's append completes -> A is rejected.
        var state = SignalDetailQueryState()
        let genA = state.beginLoad(queryKey: "blood_pressure|cuffA")
        let pageA1 = try makeDetail(metric: "blood_pressure", kind: "reading", ids: ["a1"], next: "cur-A2")
        state.finishLoad(generation: genA, detail: pageA1)
        #expect(state.readings.map(\.id) == ["a1"])
        #expect(state.nextCursor == "cur-A2")

        let appendAResult = state.beginAppend()
        let appendA = try #require(appendAResult)
        let genB = state.beginLoad(queryKey: "blood_pressure|cuffB")
        // Switching filter clears cuff A immediately before B resolves.
        #expect(state.detail == nil)
        #expect(state.readings.isEmpty)
        #expect(state.nextCursor == nil)

        let pageB1 = try makeDetail(metric: "blood_pressure", kind: "reading", ids: ["b1"], next: "cur-B2")
        state.finishLoad(generation: genB, detail: pageB1)
        #expect(state.readings.map(\.id) == ["b1"])
        #expect(state.nextCursor == "cur-B2")

        // Stale append from A arriving late must be ignored completely.
        let pageA2 = try makeDetail(metric: "blood_pressure", kind: "reading", ids: ["a2"], next: "cur-A3")
        state.finishAppend(token: appendA, detail: pageA2)
        #expect(state.readings.map(\.id) == ["b1"])
        #expect(state.nextCursor == "cur-B2")

        // 2. Failed switch to cuff C never retains cuff B's readings.
        let genC = state.beginLoad(queryKey: "blood_pressure|cuffC")
        #expect(state.detail == nil && state.readings.isEmpty)
        state.failLoad(generation: genC, message: "Can't reach Rufi")
        #expect(state.detail == nil)
        #expect(state.readings.isEmpty)
        #expect(state.problem == "Can't reach Rufi")

        // 3. Same-filter refresh keeps rows visible, invalidates old append, and updates cleanly.
        var wkState = SignalDetailQueryState()
        let wkGen1 = wkState.beginLoad(queryKey: "workout|all")
        wkState.finishLoad(generation: wkGen1, detail: try makeDetail(metric: "workout", kind: "workout", ids: ["w1"], next: "cur-w2"))
        let wkAppend1Result = wkState.beginAppend()
        let wkAppend1 = try #require(wkAppend1Result)
        // Failed append surfaces error without wiping loaded workouts or losing nextCursor.
        wkState.failAppend(token: wkAppend1, message: "Can't reach Rufi")
        #expect(wkState.workouts.map(\.id) == ["w1"])
        #expect(wkState.nextCursor == "cur-w2")
        #expect(wkState.appendProblem == "Can't reach Rufi")

        // Start a retry append, then trigger pull-to-refresh on the same key -> old append is dropped.
        let wkAppend2Result = wkState.beginAppend()
        let wkAppend2 = try #require(wkAppend2Result)
        let wkRefreshGen = wkState.beginLoad(queryKey: "workout|all")
        #expect(wkState.workouts.map(\.id) == ["w1"])
        wkState.finishAppend(token: wkAppend2, detail: try makeDetail(metric: "workout", kind: "workout", ids: ["w2"], next: nil))
        #expect(wkState.workouts.map(\.id) == ["w1"])
        wkState.finishLoad(generation: wkRefreshGen, detail: try makeDetail(metric: "workout", kind: "workout", ids: ["w0", "w1"], next: "cur-w2"))
        #expect(wkState.workouts.map(\.id) == ["w0", "w1"])
    }

    @Test func intraday15mGridPreservesSparseGapsAndDSTSlotCounts() throws {
        func bucket(_ startedAt: String, _ endedAt: String, _ mean: Double) throws -> DeviceBucketItem {
            let json = """
            {"date":"\(String(startedAt.prefix(10)))","startedAt":"\(startedAt)","endedAt":"\(endedAt)",
             "tzOffsetMin":0,"sourceId":"s1","sum":null,"mean":\(mean),"min":null,"max":null,"sampleCount":1}
            """
            return try JSONDecoder().decode(DeviceBucketItem.self, from: Data(json.utf8))
        }

        // Sparse normal day: 08:00 and 18:00 are separated by nil slots so line charts break.
        let sparse = try SignalMetricDetailView.build15mDaySlots(
            date: "2026-10-02",
            zoneId: "UTC",
            items: [
                bucket("2026-10-02T08:00:00+00:00", "2026-10-02T08:15:00+00:00", 62),
                bucket("2026-10-02T18:00:00+00:00", "2026-10-02T18:15:00+00:00", 78),
            ]
        )
        #expect(sparse.count == 96)
        #expect(sparse[32].value == 62)
        #expect(sparse[33].value == nil)
        #expect(sparse[72].value == 78)
        let points = ChartSlot.points(in: sparse)
        #expect(points.count == 2)
        #expect(points[0].run != points[1].run)

        // Spring-forward 23-hour day (America/New_York 2026-03-08) -> 92 slots.
        let spring = SignalMetricDetailView.build15mDaySlots(
            date: "2026-03-08",
            zoneId: "America/New_York",
            items: []
        )
        #expect(spring.count == 92)

        // Fall-back 25-hour day (America/New_York 2026-11-01) -> 100 slots with disambiguated 01:15.
        let fallBack = try SignalMetricDetailView.build15mDaySlots(
            date: "2026-11-01",
            zoneId: "America/New_York",
            items: [
                bucket("2026-11-01T01:15:00-04:00", "2026-11-01T01:30:00-04:00", 58),
                bucket("2026-11-01T01:15:00-05:00", "2026-11-01T01:30:00-05:00", 64),
            ]
        )
        #expect(fallBack.count == 100)
        #expect(fallBack[5].value == 58)
        #expect(fallBack[5].label == "01:15")
        #expect(fallBack[9].value == 64)
        #expect(fallBack[9].label == "01:15 -05:00")
    }

    @Test func askRufiSignalPromptIncludesSourceAndProducerContext() {
        #expect(
            SignalMetricDetailView.askPrompt(
                title: "Blood pressure",
                rangeText: "recent synced history",
                sourceLabel: "Asha's iPhone",
                producerLabel: "Omron Cuff",
                reportingZone: "Asia/Kolkata"
            ) == "Tell me about my blood pressure recent synced history from Omron Cuff via Asha's iPhone (Asia/Kolkata)."
        )
        #expect(
            SignalMetricDetailView.askPrompt(
                title: "Blood pressure",
                rangeText: "recent synced history",
                sourceLabel: nil,
                producerLabel: "Omron Cuff",
                reportingZone: "Asia/Kolkata"
            ) == "Tell me about my blood pressure recent synced history from Omron Cuff (Asia/Kolkata)."
        )
    }

    @Test func yearViewPeriodsMonthlyBucketsAndStatsAggregateAccurately() throws {
        #expect(HealthPeriod.allCases == [.day, .week, .month, .year])
        #expect(HealthHistory.askPrompt(metric: .steps, grain: .year, periodLabel: "2026") == "How did my steps trend in 2026?")
        #expect(MetricDetailView.xAxisTickIndices(slotCount: 12, isDayHourly: false, isYearMonthly: true) == Array(0..<12))

        // Period bounds and stepping for Day / Week / Month / Year
        #expect(
            SignalMetricDetailView.periodBounds(period: .day, anchor: "2026-10-10", supports15m: true)
                == .init(from: "2026-10-10", to: "2026-10-10", grain: "15m", year: nil)
        )
        #expect(
            SignalMetricDetailView.periodBounds(period: .day, anchor: "2026-10-10", supports15m: false)
                == .init(from: "2026-10-10", to: "2026-10-10", grain: "day", year: nil)
        )
        #expect(
            SignalMetricDetailView.periodBounds(period: .month, anchor: "2024-02-15", supports15m: false)
                == .init(from: "2024-02-01", to: "2024-02-29", grain: "day", year: nil)
        )
        #expect(
            SignalMetricDetailView.periodBounds(period: .year, anchor: "2026-10-10", supports15m: true)
                == .init(from: "2026-01-01", to: "2026-12-31", grain: nil, year: 2026)
        )
        #expect(SignalMetricDetailView.stepPeriodAnchor(period: .year, anchor: "2026-10-10", today: "2026-10-10", direction: -1) == "2025-01-01")
        #expect(SignalMetricDetailView.stepPeriodAnchor(period: .year, anchor: "2025-01-01", today: "2026-10-10", direction: 1) == nil)
        #expect(SignalMetricDetailView.isAtLatestPeriod(period: .year, anchor: "2026-01-01", today: "2026-10-10"))
        #expect(!SignalMetricDetailView.isAtLatestPeriod(period: .year, anchor: "2025-12-31", today: "2026-10-10"))

        // Decode monthly payload and verify 12-month chart slots & weighted Average / Min / Max
        let yearJson = """
        {
          "metric": "steps",
          "kind": "summary",
          "grain": "day",
          "reportingZone": "UTC",
          "coverage": [],
          "from": "2026-01-01",
          "to": "2026-12-31",
          "unit": "count",
          "next": null,
          "items": [],
          "monthly": [
            {"month": "2026-01", "count": 1, "sum": 6000, "mean": 6000, "mean2": null, "min": 6000, "max": 6000},
            {"month": "2026-02", "count": 0, "sum": null, "mean": null, "mean2": null, "min": null, "max": null},
            {"month": "2026-03", "count": 3, "sum": 30000, "mean": 10000, "mean2": null, "min": 8000, "max": 12000}
          ]
        }
        """
        let detail = try JSONDecoder().decode(DeviceDetailPayload.self, from: Data(yearJson.utf8))
        #expect(detail.monthly.count == 3)
        let stats = SignalMetricDetailView.summarizeYearMonths(detail.monthly)
        #expect(stats.recordedMonths == 2)
        #expect(stats.totalCount == 4)
        #expect(stats.totalSum == 36000)
        #expect(stats.average == 9000)
        #expect(stats.min == 6000)
        #expect(stats.max == 12000)

        let slots = SignalMetricDetailView.buildYearChartSlots(
            months: detail.monthly,
            isWorkout: false,
            isSleep: false,
            isEventOnly: false
        )
        #expect(slots.map(\.label) == ["J", "F", "M"])
        #expect(slots[0].value == 6000)
        #expect(slots[1].value == nil)
        #expect(slots[2].value == 10000)
        #expect(slots[2].detailLabel == "March 2026")

        // Mixed ECG case: 2 ECGs in Jan (60 bpm + classification-only) and 1 in Feb (90 bpm)
        // -> 3 total events, 2 measured rates, annual average 75 bpm (not 70 bpm).
        let ecgJson = """
        {
          "metric": "ecg",
          "kind": "reading",
          "reportingZone": "UTC",
          "coverage": [],
          "from": "2026-01-01",
          "to": "2026-12-31",
          "unit": "bpm",
          "next": null,
          "items": [],
          "monthly": [
            {"month": "2026-01", "count": 2, "valueCount": 1, "value2Count": 0, "sum": null, "mean": 60, "mean2": null, "min": 60, "max": 60},
            {"month": "2026-02", "count": 1, "valueCount": 1, "value2Count": 0, "sum": null, "mean": 90, "mean2": null, "min": 90, "max": 90}
          ]
        }
        """
        let ecgDetail = try JSONDecoder().decode(DeviceDetailPayload.self, from: Data(ecgJson.utf8))
        let ecgStats = SignalMetricDetailView.summarizeYearMonths(ecgDetail.monthly)
        #expect(ecgStats.totalCount == 3)
        #expect(ecgStats.measuredCount == 2)
        #expect(ecgStats.average == 75)
        #expect(ecgStats.min == 60)
        #expect(ecgStats.max == 90)
    }
}
