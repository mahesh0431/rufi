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
}
