import CoreGraphics
import Foundation
import Testing
@testable import Rufi

/// What the charts and the 14 marks may claim: a range only in its own unit,
/// a day only where the record has it, a gap never as a zero.
struct ChartTests {
    private func rows(_ json: String) throws -> [RecordRow] { try JSONDecoder().decode(Rows.self, from: Data(json.utf8)).rows }

    @Test func theLabsRangeIsDrawnOnlyInTheChartsUnit() throws {
        let printed = #"[{"kind":"result","id":"b","value":"6.4","number":6.4,"unit":"mmol/L","test_number":116,"ref_low":3.9,"ref_high":5.5},{"kind":"result","id":"a","value":"127","number":127,"unit":"mg/dL","test_number":127,"ref_low":70,"ref_high":99}]"#
        let results = try rows(printed)
        // The newest is in another unit: the last one in the chart's gives it.
        #expect(ChartMath.range(results, unit: "mg/dL") == ChartRange(low: 70, high: 99, text: "70–99"))
        #expect(ChartMath.range([results[0]], unit: "mg/dL") == nil)
        #expect(ChartMath.range(results, unit: "g/L") == nil)
        // Zero is zero in any unit, and still not this one.
        let zero = try rows(#"[{"kind":"result","id":"z","value":"0","number":0,"unit":"mmol/L","test_number":0,"ref_high":5}]"#)
        #expect(ChartMath.range(zero, unit: "mg/dL") == nil)
        #expect(ChartMath.range(zero, unit: "mmol/L")?.text == "up to 5")
        // In words only: nothing to draw.
        #expect(ChartMath.range(try rows(#"[{"kind":"result","id":"w","value":"5","number":5,"unit":"mg/L","test_number":5,"range":"<10"}]"#), unit: "mg/L") == nil)
    }

    @Test func aValueWrittenInAnotherUnitSaysBoth() throws {
        let row = try rows(#"[{"kind":"result","id":"a","value":"6.4","number":6.4,"unit":"mmol/L","test_number":116}]"#)[0]
        let shown = Words.inTest(row, unit: "mg/dL")
        #expect(shown.value == "116" && shown.unit == "mg/dL" && shown.written == "written as 6.4 mmol/L")
        let same = try rows(#"[{"kind":"result","id":"a","value":"<0.50","number":0.5,"unit":"mg/L","test_number":0.5}]"#)[0]
        #expect(Words.inTest(same, unit: "mg/L").value == "<0.50" && Words.inTest(same, unit: "mg/L").written == nil)
    }

    @Test func theHighestLowestAndLatestAreNamedOnce() {
        func named(_ values: [Double]) -> [Int] {
            ChartMath.named(values.map { ChartPoint(date: "2026", value: $0, text: "") })
        }
        #expect(named([2.2, 3.8, 6.3, 2.6, 2.4, 2.3]) == [5, 2, 0])
        #expect(named([1, 2, 3]) == [2, 0])
        #expect(named([5, 5]) == [1])
        #expect(named([]) == [])
    }

    @Test func valuesSitByTimeUnlessADateIsInWords() throws {
        func input(_ dates: [String]) -> ChartInput {
            ChartInput(points: dates.map { ChartPoint(date: $0, value: 1, text: "1") })
        }
        let timed = try #require(ChartScale(input(["2026-01-01", "2026-01-11", "2026-03-02"])))
        #expect(timed.timed && timed.x[1] - timed.x[0] == 10 && timed.x[2] - timed.x[1] == 50)
        let words = try #require(ChartScale(input(["Aug", "2026-09-01"])))
        #expect(!words.timed && words.x == [0, 1])
        #expect(ChartScale(ChartInput(points: [])) == nil)
    }

    /// A bar under the chart covers only days the record knows.
    @Test func aMedicinesBarKeepsToItsKnownDates() throws {
        let medicines = try rows(#"""
        [{"kind":"medicine_use","id":"now","name":"Now","status":"current","started":{"date":"2026-01-10","words":""}},
         {"kind":"medicine_use","id":"stopped","name":"Stopped","status":"stopped","started":{"date":"2026-02-01","words":""},"ended":{"date":"2026-03-01","words":""}},
         {"kind":"medicine_use","id":"open","name":"Open","status":"stopped","started":{"date":"2026-02-01","words":""}},
         {"kind":"medicine_use","id":"paused","name":"Paused","status":"paused"}]
        """#)
        let day = { (date: String) in try #require(ChartMath.day(date)) }
        let days = try day("2026-01-01")...day("2026-12-31")
        let bars = medicines.map { ChartMath.bar(ChartTrack($0), over: days, today: "2026-06-01") }
        #expect(bars[0] == (try day("2026-01-10")...day("2026-06-01")))
        #expect(bars[1] == (try day("2026-02-01")...day("2026-03-01")))
        // It stopped, and no one said when.
        #expect(bars[2] == nil && ChartTrack(medicines[2]).note == "Stopped, started 1 Feb 2026")
        #expect(bars[3] == nil && ChartTrack(medicines[3]).note == "Paused")
    }

    @Test func homesNewestReadingIsAVitalsNewest() throws {
        let vital = try JSONDecoder().decode(Vitals.self, from: Data(#"""
        {"vitals":[{"key":"blood_pressure","name":"Blood pressure","unit":"mmHg",
          "values":[{"row":{"kind":"result","id":"r","value":"134/84","unit":"mmHg","measured":{"date":"2026-12-11","words":""}},"report":null}],
          "home":[{"id":"h","at":"2026-12-23T06:15","value":123.04,"second":78}]},
         {"key":"weight","name":"Weight","unit":"kg","home":[{"id":"w","at":"2026-12-23T06:16","value":72}]}]}
        """#.utf8)).vitals
        #expect(vital[0].newest == .init(text: "123/78", unit: "mmHg", date: "2026-12-23", place: "Home", flag: nil))
        #expect(vital[0].clinic?.value == "134/84" && vital[0].both)
        #expect(!vital[1].both && vital[1].newest?.text == "72")
    }

    // MARK: Doses

    @Test func aDayWithNoLogIsNeverTakenOrMissed() throws {
        let medicine = try rows(#"[{"kind":"medicine_use","id":"m","status":"current","times":["21:00"],"started":{"date":"2026-12-10","words":""}}]"#)[0]
        func log(_ day: String, _ state: String) -> String {
            #"{"id":"\#(day)\#(state)","medicine":{"kind":"medicine_use","id":"m"},"doseAt":"\#(day)T21:00","state":"\#(state)","loggedAt":"\#(day)T21:05:00Z","receivedAt":"\#(day)T21:05:00Z","by":"mac"}"#
        }
        let logs = [log("2026-12-20", "taken"), log("2026-12-21", "skipped"), log("2026-12-22", "skipped"), log("2026-12-22", "taken"),
                    log("2026-12-23", "taken"), log("2026-12-23", "cleared")].joined(separator: ",")
        let doses = try JSONDecoder().decode(Doses.self, from: Data(#"{"doses":[\#(logs)]}"#.utf8))
        let days = DoseDay.of(medicine, DoseHistory(day: "2026-12-25", doses: doses))
        #expect(days.count == 14 && days.first?.day == "2026-12-12")
        #expect(days.suffix(6).map(\.mark) == [.taken, .skipped, .corrected, .notLogged, .notLogged, .notLogged])
        #expect(DoseDay.note(days) == "Corrected Tue 22 · 1 more")
        #expect(!DoseDay.said(days).contains("every day"))
        #expect(DoseDay.said(days.filter { $0.mark == .taken }) == "Taken every day")
    }

    // MARK: Signals

    private var fever: HealthHistory {
        get throws {
            let days = [("2026-09-07", 3000, 80), ("2026-09-08", 2000, 76), ("2026-09-10", 4000, 84), ("2026-09-14", 8000, 66)].map {
                #"{"date":"\#($0.0)","steps":\#($0.1),"restingHrBpm":\#($0.2),"workouts":[]}"#
            }.joined(separator: ",")
            return try JSONDecoder().decode(SyncedHistory.self, from: Data(#"{"from":"2026-01-01","to":"2026-09-16","reportingZone":"UTC","days":[\#(days)]}"#.utf8)).history()
        }
    }

    @Test func aWeekPickedIsTheSameOnAllFourAndAMissingDayIsNoZero() throws {
        let history = try fever
        var window = SignalsWindow(.month, today: "2026-09-16")
        #expect(window.days.count == 35 && window.days.last == "2026-09-20")
        window.pick(try #require(window.days.firstIndex(of: "2026-09-10")))
        #expect(window.title == "7–13 Sep 2026")
        let picked = try #require(window.picked)
        let steps = window.values(.steps, in: history)
        #expect(steps[picked].compactMap(\.self) == [3000, 2000, 4000])
        #expect(SignalsWindow.average(steps[picked]) == 3000)
        #expect(SignalsWindow.average(window.values(.restingHR, in: history)[picked]) == 80)
        #expect(SignalsWindow.average(window.values(.sleep, in: history)[picked]) == nil)
        // Missing days between two measured ones; not the days before or to come.
        #expect(window.gaps(.steps, in: history).map(window.gapTitle) == ["No data 9 Sep", "No data 11–13 Sep"])
        #expect(window.gaps(.sleep, in: history).isEmpty)
        // A week that has not come can't be picked.
        window.pick(34)
        #expect(window.title == "7–13 Sep 2026")
        window.step(1)
        #expect(window.title == "14–20 Sep 2026")
    }

    // MARK: Documents

    @Test func aPacketStaysTogetherAndWhatWaitsIsFirst() throws {
        func document(_ id: String, _ date: String, packet: String? = nil, page: Int = 1, retry: Bool = false, results: Int = 0) -> String {
            #"""
            {"id":"\#(id)","addedAt":"\#(date)T10:00:00Z","title":"\#(id)","packet":\#(packet.map { "\"\($0)\"" } ?? "null"),"kind":"letter","date":"\#(date)","lab":"Sunrise Labs",
             "place":{"pages":[\#(page)],"of":4},"notSorted":false,"status":"done","statusLabel":"Saved","canRetry":\#(retry),"reader":null,
             "reading":{"saved":1,"of":1,"results":\#(results),"toCheck":0,"hasPending":false,"itemsSaved":0,"itemsSetAside":0,"canRetry":\#(retry)},
             "files":[{"id":"f","name":"a.jpg","mediaType":"image/jpeg","pages":1}]}
            """#
        }
        let list = try JSONDecoder().decode(DocumentList.self, from: Data("""
        {"documents":[\(document("glare", "2025-01-02", retry: true)),\(document("second", "2026-04-11", packet: "p", page: 3)),
         \(document("first", "2026-04-10", packet: "p", page: 1)),\(document("old", "2025-09-12"))]}
        """.utf8)).documents
        let sections = Packet.sections(list)
        #expect(sections.map(\.title) == ["To check", "2026", "2025"])
        #expect(sections.map { $0.packets.map { $0.parts.map(\.id) } } == [[["glare"]], [["first", "second"]], [["old"]]])
        #expect(sections[1].packets[0].name == "Sunrise Labs packet")
        // A citation opens on its page; one with no such page, on the first.
        #expect(list[1].opening(on: 3) == 3 && list[1].opening(on: 9) == 3 && list[1].opening(on: nil) == 3)
    }

    @Test func theUnclearPartIsMarkedOnlyWhenItIsTheValues() throws {
        func item(_ quote: String, _ value: String, original: String? = nil) throws -> DraftItem {
            let fields = { (value: String) in #"{"test_name":"LDL","value_text":"\#(value)"}"# }
            return try JSONDecoder().decode(DraftItem.self, from: Data(#"""
            {"id":"i","version":1,"page":1,"status":"pending","fields":\#(fields(value)),"original":\#(fields(original ?? value)),
             "unsure":["Smudged."],"quote":"\#(quote)","outOfDate":false}
            """#.utf8))
        }
        let smudged = try item("LDL | 9[8?] | mg/dL", "98")
        #expect(smudged.unclear.map { [$0.before, $0.part, $0.after] } == ["9", "8?", ""])
        #expect(smudged.toCheck)
        // Changed since: checked, and the mark no longer fits.
        let changed = try item("LDL | 9[8?] | mg/dL", "93", original: "98")
        #expect(changed.unclear == nil && !changed.toCheck)
        #expect(try item("LDL | 98 | mg/dL", "98").unclear == nil)
    }

    @Test func focusHasOneSignalsCardInsteadOfSleepAndSteps() throws {
        func layout(_ json: String) throws -> HomeLayout { try JSONDecoder().decode(HomeLayout.self, from: Data(json.utf8)) }
        let started = try layout(#"{"v":1,"blocks":[{"kind":"doses"},{"kind":"signal","metric":"sleep","when":"available"},{"kind":"signal","metric":"steps","when":"available"},{"kind":"recent"}]}"#)
        #expect(started.withOneSignalsCard.blocks.map(\.id) == ["doses", "widget:signals", "recent"])
        // One the person chose stays its own card.
        let chosen = try layout(#"{"v":1,"blocks":[{"kind":"signal","metric":"sleep","when":"always"},{"kind":"signal","metric":"steps","when":"available"}]}"#)
        #expect(chosen.withOneSignalsCard == chosen)
    }

    // MARK: P1 & P2 regression coverage

    @Test func offlineUndoBlocksTakenEveryDayAndMidnightSpeaksEndDate() throws {
        let pairing = Pairing(origin: URL(string: "https://example.test")!, app: "app-1",
                              person: .init(id: "asha", name: "Asha"), mac: "Mac", folder: "folder-1")
        let other = Pairing(origin: URL(string: "https://example.test")!, app: "app-2",
                            person: .init(id: "other", name: "Other"), mac: "Mac", folder: "folder-1")
        let medicine = try rows(#"[{"kind":"medicine_use","id":"m","status":"current","times":["08:00"],"started":{"date":"2026-12-01","words":""}}]"#)[0]
        let logs = (0..<14).reversed().compactMap { offset -> String? in
            guard let day = Words.days(before: "2026-12-25", offset) else { return nil }
            return #"{"id":"t-\#(day)","medicine":{"kind":"medicine_use","id":"m"},"doseAt":"\#(day)T08:00","state":"taken","loggedAt":"\#(day)T08:05:00Z","receivedAt":"\#(day)T08:05:00Z","by":"mac"}"#
        }.joined(separator: ",")
        let doses = try JSONDecoder().decode(Doses.self, from: Data(#"{"doses":[\#(logs)]}"#.utf8))
        let history = DoseHistory(day: "2026-12-25", doses: doses)

        // All 14 taken while synced through today.
        let synced = DoseDay.of(medicine, history)
        #expect(synced.count { $0.mark == .taken } == 14)
        #expect(DoseDay.spoken(synced, today: "2026-12-25") == "Last 14 days. Taken every day")

        // Offline midnight: cache ends yesterday, so VoiceOver speaks the actual end date.
        #expect(DoseDay.heading(to: "2026-12-25", today: "2026-12-26") == "14 days to 25 Dec 2026")
        #expect(DoseDay.spoken(synced, today: "2026-12-26") == "14 days to 25 Dec 2026. Taken every day")
        #expect(DoseDay.spoken(synced, today: nil) == "14 days to 25 Dec 2026. Taken every day")

        // Offline Undo for today (even with slight clock skew) must clear today's mark.
        let undo = UnsentLog(id: "undo-1", made: .init(pairing), medicine: "m", label: "Med",
                             doseAt: "2026-12-25T08:00", state: .cleared, loggedAt: "2026-12-25T08:04:00Z")
        var refused = UnsentLog(id: "refused-1", made: .init(pairing), medicine: "m", label: "Med",
                                doseAt: "2026-12-24T08:00", state: .cleared, loggedAt: "2026-12-24T09:00:00Z")
        refused.refused = "Already used"
        let foreign = UnsentLog(id: "other-1", made: .init(other), medicine: "m", label: "Med",
                                doseAt: "2026-12-23T08:00", state: .cleared, loggedAt: "2026-12-23T09:00:00Z")
        let effective = history.applying(pending: [undo, refused, foreign], stored: [], pairing: pairing)
        let afterUndo = DoseDay.of(medicine, effective)
        #expect(afterUndo.last?.mark == .notLogged)
        #expect(afterUndo.count { $0.mark == .taken } == 13)
        #expect(!DoseDay.said(afterUndo).contains("every day"))
        #expect(!DoseDay.spoken(afterUndo, today: "2026-12-25").contains("every day"))

        // Reconnect: acknowledged in stored before doses refreshes, then present in server payload.
        var acked = undo
        acked.acknowledgedBy = pairing.app
        let ackedWithNewerTime = UnsentLog(id: acked.id, made: acked.made, medicine: acked.medicine, label: acked.label,
                                           doseAt: acked.doseAt, state: .cleared, loggedAt: "2026-12-25T08:10:00Z", acknowledgedBy: pairing.app)
        let afterAck = DoseDay.of(medicine, history.applying(pending: [], stored: [ackedWithNewerTime], pairing: pairing))
        #expect(afterAck.last?.mark == .notLogged && afterAck.count { $0.mark == .taken } == 13)
    }

    @Test func draftConfirmationInvalidatesOnChangeAndUnrelatedEditKeepsToCheck() throws {
        func draft(version: Int, value: String, unit: String = "mg/dL", originalValue: String = "98",
                   originalUnit: String = "mg/dL", status: String = "pending", outOfDate: Bool = false) throws -> DraftItem {
            try JSONDecoder().decode(DraftItem.self, from: Data(#"""
            {"id":"d1","version":\#(version),"page":1,"status":"\#(status)",
             "fields":{"test_name":"LDL","value_text":"\#(value)","unit":"\#(unit)"},
             "original":{"test_name":"LDL","value_text":"\#(originalValue)","unit":"\#(originalUnit)"},
             "unsure":["Smudged digit"],"quote":"LDL | 9[8?] | mg/dL","outOfDate":\#(outOfDate)}
            """#.utf8))
        }
        let v1 = try draft(version: 1, value: "98")
        let confirmation = DraftConfirmation(v1)
        #expect(confirmation.matches(v1))
        // Mac changes LDL from 98 -> 93 (version 2): confirmation must not apply.
        let v2Changed = try draft(version: 2, value: "93")
        #expect(!confirmation.matches(v2Changed))
        // Same value on a fresh version or out-of-date item: confirmation must not carry over.
        #expect(!confirmation.matches(try draft(version: 2, value: "98")))
        #expect(!confirmation.matches(try draft(version: 1, value: "98", outOfDate: true)))
        #expect(!confirmation.matches(try draft(version: 1, value: "98", status: "saved")))
        // An unrelated field edit (unit capitalization) must not suppress checking an uncertain digit.
        let unitFixed = try draft(version: 2, value: "98", unit: "mg/dL", originalValue: "98", originalUnit: "mg/dl")
        #expect(unitFixed.toCheck)
        #expect(!v2Changed.toCheck)
        // Reconciling a newer fixed item replaces the kept draft item; an older one does not.
        let items = DocumentItems(pages: [], items: [v1], extracts: [], savedAs: [])
        #expect(items.applying(v2Changed).items.first?.fields.value_text == "93")
        #expect(items.applying(v2Changed).applying(v1).items.first?.fields.value_text == "93")
    }

    @Test func convertedClinicVitalAndUnconvertedHistoryUnitsStayExact() throws {
        // Mixed-unit clinic-only weight: 154 lb converted to 69.85 kg, plus 70 kg.
        let converted = try rows(#"""
        [{"kind":"result","id":"w1","value":"154","number":154,"unit":"lb","test_number":69.85},
         {"kind":"result","id":"w2","value":"70","number":70,"unit":"kg","test_number":70}]
        """#)
        let hero = Words.inTest(converted[0], unit: "kg")
        #expect(hero.value == "69.85" && hero.unit == "kg" && hero.written == "written as 154 lb")
        let commonConverted = Words.commonRowUnit(converted, testUnit: "kg", visibleUnit: hero.unit)
        #expect(commonConverted == "kg")
        #expect(Words.rowUnit(shown: hero.unit, common: commonConverted) == nil)
        #expect(Words.chartUnitLabel(chartUnit: "kg", headlineUnits: [hero.unit]) == nil)

        // Unconverted newest clinic row (154 lb, no test_number) above TWO older plotted kg rows (69.85, 70):
        // headline stays 154 lb, resting chart surfaces "kg", and every history row keeps its exact unit.
        let unconverted = try rows(#"""
        [{"kind":"result","id":"w1","value":"154","number":154,"unit":"lb"},
         {"kind":"result","id":"w2","value":"69.85","number":69.85,"unit":"kg","test_number":69.85},
         {"kind":"result","id":"w3","value":"70","number":70,"unit":"kg","test_number":70}]
        """#)
        let rawHero = Words.inTest(unconverted[0], unit: "kg")
        #expect(rawHero.value == "154" && rawHero.unit == "lb" && rawHero.written == nil)
        #expect(Words.chartUnitLabel(chartUnit: "kg", headlineUnits: [rawHero.unit]) == "kg")
        #expect(Words.chartUnitLabel(chartUnit: "kg", headlineUnits: [rawHero.unit, "kg"]) == "kg")
        #expect(Words.chartUnitLabel(chartUnit: "kg", headlineUnits: []) == "kg")
        let commonMixed = Words.commonRowUnit(unconverted, testUnit: "kg", visibleUnit: rawHero.unit)
        #expect(commonMixed == nil)
        #expect(Words.rowUnit(shown: Words.inTest(unconverted[0], unit: "kg").unit, common: commonMixed) == "lb")
        #expect(Words.rowUnit(shown: Words.inTest(unconverted[1], unit: "kg").unit, common: commonMixed) == "kg")
        #expect(Words.rowUnit(shown: Words.inTest(unconverted[2], unit: "kg").unit, common: commonMixed) == "kg")
        // With no visible unit at all, row unit is preserved.
        #expect(Words.rowUnit(shown: "kg", common: nil) == "kg")
    }

    @Test func cachedSignalsRollOverAfterReportingZoneMidnight() throws {
        let history = try JSONDecoder().decode(SyncedHistory.self, from: Data(#"""
        {"from":"2026-01-01","to":"2026-12-19","reportingZone":"America/Los_Angeles",
         "days":[{"date":"2026-12-19","steps":8400,"restingHrBpm":62,"workouts":[]}]}
        """#.utf8)).history()
        // Saturday evening in Los Angeles (UTC 2026-12-20T06:00Z = Sat 2026-12-19 22:00 PST).
        let saturday = try Date("2026-12-20T06:00:00Z", strategy: .iso8601)
        let onSat = SignalsSummary(history: history, now: saturday)
        #expect(onSat.today == "2026-12-19" && onSat.hasToday && onSat.hasData)
        #expect(onSat.metric(.steps).isToday && onSat.metric(.steps).values.last == 8400)
        // Sunday morning in Los Angeles (UTC 2026-12-20T16:00Z = Sun 2026-12-20 08:00 PST).
        let sunday = try Date("2026-12-20T16:00:00Z", strategy: .iso8601)
        let onSun = SignalsSummary(history: history, now: sunday)
        #expect(onSun.today == "2026-12-20" && !onSun.hasToday && onSun.hasData)
        #expect(onSun.days.last == "2026-12-20")
        #expect(onSun.metric(.steps).values[6] == nil && onSun.metric(.steps).values[5] == 8400)
        #expect(onSun.metric(.steps).latestDay == "2026-12-19" && !onSun.metric(.steps).isToday)
        #expect(OtherSignals.dayLabel("2026-12-19", reportingZone: "America/Los_Angeles", now: saturday) == "Today")
        #expect(OtherSignals.dayLabel("2026-12-19", reportingZone: "America/Los_Angeles", now: sunday) == "19 Dec 2026")
        // Older than 7 days: 7-day card hides, but Signals remains browsable via hasAny.
        let tenDaysLater = try Date("2026-12-30T16:00:00Z", strategy: .iso8601)
        #expect(!SignalsCard.has(history, now: tenDaysLater))
        #expect(SignalsCard.hasAny(history, device: nil, vitals: nil))

        // Weight-only or BP-only device data (shown in Vitals) must not offer a blank Signals fallback;
        // workout-only data must keep Signals reachable.
        let empty = HealthHistory.empty(zone: TimeZone(identifier: "UTC")!)
        let weightVital = try JSONDecoder().decode(Vitals.self, from: Data(#"""
        {"vitals":[{"key":"weight","name":"Weight","unit":"kg","home":[{"id":"w","at":"2026-12-19T08:00","value":70}]}]}
        """#.utf8)).vitals
        let weightOnly = try JSONDecoder().decode(DeviceOverviewPayload.self, from: Data(#"""
        {"today":"2026-12-19","reportingZone":"UTC",
         "sources":[{"id":"apple","name":"Apple Health","system":"apple_health","lastSyncAt":"2026-12-19T08:00:00Z","metrics":["weight"]}],
         "metrics":[{"key":"weight","kind":"reading","unit":"kg","supports15m":false,"latest":{"date":"2026-12-19","value":70}}],
         "recentWorkouts":[]}
        """#.utf8))
        #expect(!SignalsCard.hasAny(empty, device: weightOnly, vitals: weightVital))
        let workoutOnly = try JSONDecoder().decode(DeviceOverviewPayload.self, from: Data(#"""
        {"today":"2026-12-19","reportingZone":"UTC",
         "sources":[{"id":"apple","name":"Apple Health","system":"apple_health","lastSyncAt":"2026-12-19T08:00:00Z","metrics":["workout"]}],
         "metrics":[],
         "recentWorkouts":[{"id":"wk-1","startedAt":"2026-12-19T07:00:00Z","endedAt":"2026-12-19T07:30:00Z","tzOffsetMin":0,"sourceId":"apple","producer":"Apple Watch","producerId":"watch-1","activity":"running","activeMin":30}]}
        """#.utf8))
        #expect(SignalsCard.hasAny(empty, device: workoutOnly, vitals: weightVital))

        // Foreground midnight wake-up tracks both Mac and Signals reporting zones independently of Today.
        let ny = try #require(TimeZone(identifier: "America/New_York"))
        let la = try #require(TimeZone(identifier: "America/Los_Angeles"))
        // 23:59 EST on 19 Dec 2026 (20:59 PST) -> next midnight is 00:00 EST (05:00Z).
        let beforeNY = try Date("2026-12-20T04:59:00Z", strategy: .iso8601)
        #expect(Shell.nextMidnight(after: beforeNY, in: [ny, la]) == (try Date("2026-12-20T05:00:00Z", strategy: .iso8601)))
        // 00:01 EST on 20 Dec 2026 (21:01 PST) -> next midnight is 00:00 PST (08:00Z), NOT 24h later in NY.
        let afterNY = try Date("2026-12-20T05:01:00Z", strategy: .iso8601)
        #expect(Shell.nextMidnight(after: afterNY, in: [ny, la]) == (try Date("2026-12-20T08:00:00Z", strategy: .iso8601)))
    }

    @Test func prescriptionExtractsPreserveUncertaintyAndStaleCopyWarnings() throws {
        let items = try JSONDecoder().decode(DocumentItems.self, from: Data(#"""
        {"pages":[{"position":1,"state":"read","why":null}],
         "items":[{"id":"bp-1","version":1,"page":1,"status":"pending",
                   "fields":{"test_name":"Blood pressure","value_text":"138/86","unit":"mmHg"},
                   "original":{"test_name":"Blood pressure","value_text":"138/86","unit":"mmHg"},
                   "unsure":[],"quote":"BP 138/86","outOfDate":false}],
         "extracts":[
           {"id":"ex-fresh","kind":"medicine_use","page":1,"status":"pending",
            "fields":{"name":"Amlodipine","strength":"5 mg","directions":"Once daily"},
            "unsure":["Strength digit blurred"],"outOfDate":false},
           {"id":"ex-stale","kind":"medicine_use","page":1,"status":"saved",
            "fields":{"name":"Amlodipine","strength":"10 mg","directions":"Twice daily"},
            "unsure":["From earlier scan"],"outOfDate":true}
         ],
         "savedAs":[]}
        """#.utf8))
        let extracts = try #require(items.extracts)
        #expect(extracts.count == 2 && !extracts[0].outOfDate && extracts[1].outOfDate)
        let fresh = Words.found(extracts[0])
        #expect(fresh.status == "Not saved" && fresh.warnings == ["Strength digit blurred"])
        let stale = Words.found(extracts[1])
        #expect(stale.status == "Out of date" && stale.warnings == ["This page was read again", "From earlier scan"])
    }

    @Test func signalsSameDaysExcludesCancelledVisitsAndKeepsOngoingSymptoms() throws {
        let records = try rows(#"""
        [{"kind":"visit","id":"v-cancelled","status":"cancelled","date":{"date":"2026-09-09","words":""},"doctor":"Dr Rao","reason":"Cardiology"},
         {"kind":"visit","id":"v-planned","status":"planned","date":{"date":"2026-09-10","words":""},"doctor":"Dr Iyer","reason":"Check-up"},
         {"kind":"visit","id":"v-done","status":"completed","date":{"date":"2026-09-09","words":""},"doctor":"Dr Patel","reason":"Follow-up"},
         {"kind":"visit","id":"v-stay","status":"completed","date":{"date":"2026-09-05","words":""},"ended":{"date":"2026-09-08","words":""},"place":"City Hospital","reason":"Observation"},
         {"kind":"symptom","id":"s-ongoing","status":"ongoing","name":"Fatigue","onset":{"date":"2026-09-01","words":""}},
         {"kind":"symptom","id":"s-resolved-no-end","status":"resolved","name":"Fever","onset":{"date":"2026-09-01","words":""}},
         {"kind":"symptom","id":"s-unknown","status":"unknown","name":"Dizziness","onset":{"date":"2026-09-01","words":""}},
         {"kind":"symptom","id":"s-resolved-ended","status":"resolved","name":"Cough","onset":{"date":"2026-09-01","words":""},"ended":{"date":"2026-09-05","words":""}}]
        """#)
        var window = SignalsWindow(.month, today: "2026-09-16")
        window.pick(try #require(window.days.firstIndex(of: "2026-09-10"))) // 7–13 Sep 2026
        let matched = SameDays.matching(records, on: window)
        #expect(matched.map(\.id) == ["v-done", "v-stay", "s-ongoing"])
        #expect(SameDays.dates(matched[0]) == "9 Sep")
        #expect(SameDays.dates(matched[1]) == "5–8 Sep")
        #expect(SameDays.dates(matched[2]) == "since 1 Sep")
        #expect(SameDays.dates(records[5]) == "1 Sep")
    }

    @Test func yearHistoryRetainsLeftEdgeOf52WeekWindowAndShortBarsStayBounded() throws {
        // P2 #3: On Sunday 1 March 2026, 52-week window starts 3 March 2025.
        let history = try JSONDecoder().decode(SyncedHistory.self, from: Data(#"""
        {"from":"2025-02-24","to":"2026-03-01","reportingZone":"UTC",
         "days":[{"date":"2025-03-03","steps":9100,"workouts":[]},{"date":"2026-03-01","steps":5100,"workouts":[]}]}
        """#.utf8)).history()
        let year = SignalsWindow(.year, today: "2026-03-01")
        #expect(year.days.first == "2025-03-03")
        #expect(history.daysByDate["2025-03-03"]?.steps == 9100)
        #expect(year.values(.steps, in: history).first == 9100)
        #expect(SignalsWindow.average(year.values(.steps, in: history)) == 7100)

        // P2 #4: A 1-day medicine bar on a 2-year 300pt plot draws a centered 5pt dot, never stretching right.
        let day = { (date: String) in try #require(ChartMath.day(date)) }
        let spanDays = try day("2024-01-01")...day("2026-01-01")
        let plot = CGRect(x: 20, y: 0, width: 300, height: 100)
        let oneDay = try day("2025-01-01")...day("2025-01-02")
        let short = ChartMath.trackSpan(oneDay, over: spanDays, in: plot)
        #expect(short.dot && short.width == 5)
        let exactStart = plot.minX + CGFloat((oneDay.lowerBound - spanDays.lowerBound) / (spanDays.upperBound - spanDays.lowerBound)) * plot.width
        #expect(abs((short.x + short.width / 2) - exactStart) < 1)
        let sixtyDays = try day("2025-01-01")...day("2025-03-02")
        let long = ChartMath.trackSpan(sixtyDays, over: spanDays, in: plot)
        #expect(!long.dot && long.width > 20)
    }
}
