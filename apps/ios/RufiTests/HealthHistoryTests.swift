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

    @Test func signalCatalogCoversAll24MetricsIn6GroupsPlusWorkouts() {
        let grouped = SignalGroupKind.allCases.flatMap(\.metricKeys)
        #expect(SignalGroupKind.allCases.count == 6)
        #expect(grouped.count == 24)
        #expect(Set(grouped).count == 24)
        #expect(SignalCatalogItem.all.count == 25)
        for key in grouped {
            #expect(SignalCatalogItem.byKey(key) != nil)
        }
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
        #expect(SignalCatalogItem.formatOffset(bp.tzOffsetMin) == "+05:30")
    }
}
