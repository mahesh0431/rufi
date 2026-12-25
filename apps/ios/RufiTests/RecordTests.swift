import Foundation
import Observation
import Testing
import WidgetKit
@testable import Rufi

/// Every JSON fixture the Mac's routes produce decodes cleanly into the
/// iPhone's models; one unreadable row never hides the rest; and waiting
/// dose logs stay scoped to their pairing.
struct RecordTests {
    @Test func widgetLayoutPreservesHiddenSettingsAndOpaqueIDs() throws {
        let json = #"""
        {"v":1,"blocks":[{"kind":"widget","widgetId":"morning-brief","style":"minimal"},
        {"kind":"signal","metric":"sleep","when":"available","size":"wide"},
        {"kind":"widget","widgetId":"custom:42","size":"large"},{"kind":"doses","style":"visual"}]}
        """#
        let layout = try JSONDecoder().decode(HomeLayout.self, from: Data(json.utf8))
        let b = layout.blocks
        let changed = layout.reordering([b[2], b[0], b[3]])
            .setting(b[1], size: .medium, look: .visual)
            .setting(b[3], size: .large, look: .minimal)
        let saved = try JSONDecoder().decode(HomeLayout.self, from: JSONEncoder().encode(changed))
        #expect(saved.blocks.map(\.id) == ["widget:custom:42", "sleep", "widget:morning-brief", "doses"])
        #expect(saved.blocks[0] == b[2])
        #expect(saved.blocks[1] == HomeBlock(kind: "signal", metric: "sleep", when: "available", size: "wide", style: "visual"))
        #expect(saved.blocks[2] == b[0])
        #expect(saved.blocks[3].look == .minimal)
        #expect(saved.blocks[3].focusSize.family == .systemLarge)
    }

    @Test func focusSavesThePreviewAndKeepsImplicitAndLegacyLooks() throws {
        let old = HomeBlock(kind: "doses", style: "standard")
        let original = HomeLayout(blocks: [old])
        #expect(old.look == .minimal && old.focusSize == .medium)
        #expect(original.setting(old, size: .large, look: .minimal).blocks.first?.style == "standard")
        #expect(HomeBlock(kind: "signal", metric: "sleep").look == .minimal)
        #expect(HomeBlock(kind: "widget", widgetId: "signals").look == .visual)
        for kind in RufiWidgetKind.allCases {
            let block = HomeBlock.widget(kind)
            for size in block.sizes {
                let layout = HomeLayout(blocks: []).setting(block, size: size, look: .minimal)
                let saved = try #require(layout.blocks.first)
                #expect(saved.size == size.rawValue && saved.style == "minimal")
                let design = try #require(saved.widgetKind?.design(saved.focusSize.family, style: saved.look))
                #expect(WidgetSpecLibrary.specs[design] != nil)
            }
        }
    }

    /// A fixture as the route answered it.
    private func read<Answer: Decodable>(_ name: String, as: Answer.Type = Answer.self) throws -> Answer {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/\(name).json")
        return try JSONDecoder().decode(Answer.self, from: Data(contentsOf: file))
    }

    @Test func upcomingIncludesPlannedVisitsWithoutVisitNotes() throws {
        let json = #"""
        {"documents":[],"followUps":[{"state":"coming_up","followUp":{"kind":"follow_up","id":"f","due":{"date":"2027-01-02"}}}],
         "visits":[{"kind":"visit","id":"v","doctor":"Dr Iyer","place":"Fern Arch","status":"planned",
                    "date":{"date":"2026-12-29T10:30"},"links":[{"kind":"condition","id":"c"}]}]}
        """#
        let needs = try JSONDecoder().decode(Overview.NeedsYou.self, from: Data(json.utf8))
        #expect(needs.upcoming.map(\.id) == ["v", "f"])
        let visit = try #require(needs.upcoming.first)
        #expect(Words.visitWhen(visit) == "Planned · 29 Dec 2026 10:30")
        #expect(visit.as_written == nil)
    }

    @Test func everyMacFixtureDecodesCleanly() throws {
        struct OverviewRead: Decodable { let overview: Overview }
        _ = try read("overview", as: OverviewRead.self)

        // Every stored record row decodes cleanly except cond-a3 ("13/2025"),
        // which stays marked as unreadable so the rest still show.
        var sawBadRow = false
        for page in ["record-condition", "record-allergy", "record-symptom", "record-care_event",
                     "record-measurement", "record-medicine_use", "record-visit"] {
            let rows = try read(page, as: RecordPage.self).groups.flatMap(\.rows.rows)
            #expect(!rows.isEmpty, "\(page) had no rows")
            for row in rows {
                if row.id == "cond-a3" {
                    sawBadRow = true
                    #expect(row.problem != nil)
                } else {
                    #expect(row.problem == nil && !Words.cells(row).title.isEmpty, "\(page): \(row.id)")
                }
            }
        }
        #expect(sawBadRow)

        for detail in ["detail-condition", "detail-medicine", "detail-none_known",
                       "detail-result-amended", "detail-result-current", "detail-test-tsh", "detail-visit"] {
            _ = try read(detail, as: RecordDetail.self)
        }

        _ = try read("follow-ups", as: FollowUps.self)
        _ = try read("lab-results", as: LabResults.self)
        _ = try read("test-tsh", as: TestPage.self)
        #expect(try read("vitals", as: Vitals.self).vitals.map(\.key) == ["tst-bp", "tst-weight"])
        let thread = try #require(try read("threads", as: ThreadList.self).threads.first)
        #expect(thread.latest?.value == "6.8" && thread.range == nil)
        let opened = try read("thread-diabetes", as: ThreadPage.self)
        #expect(opened.tracks.map(\.name) == ["Metformin 500 mg"])
        #expect(ThreadMoment.of(opened).map(\.date) == ThreadMoment.of(opened).map(\.date).sorted(by: >))
        _ = try read("today", as: Today.self)
        _ = try read("doses", as: Doses.self)

        let docs = try read("documents", as: DocumentList.self)
        #expect(!docs.documents.isEmpty)
        // Older Macs omit statusLabel and canRetry; iPhone must still decode the list.
        let docsFile = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/documents.json")
        let rawDocs = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: docsFile)) as? [String: Any])
        let legacyRows = try #require(rawDocs["documents"] as? [[String: Any]]).map { row in
            var copy = row
            copy.removeValue(forKey: "statusLabel")
            copy.removeValue(forKey: "canRetry")
            return copy
        }
        let legacyData = try JSONSerialization.data(withJSONObject: ["documents": legacyRows])
        let legacyDocs = try JSONDecoder().decode(DocumentList.self, from: legacyData)
        #expect(legacyDocs.documents.count == docs.documents.count)
        #expect(legacyDocs.documents.allSatisfy { !$0.statusLabel.isEmpty })
        _ = try read("document-items", as: DocumentItems.self)
        _ = try read("document-reading", as: ReadingView.self)
        _ = try read("document-delete", as: DeletePreview.self)

        let chat = try read("chat", as: ChatPage.self)
        #expect(!chat.entries.isEmpty)
        _ = try read("chat-draft", as: Draft.self)
        _ = try read("chat-queue", as: Queue.self)

        let briefList = try read("briefs", as: BriefList.self)
        #expect(briefList.briefs.count == 1)
        #expect(briefList.briefs[0].id == "brief-a1")
        #expect(briefList.briefs[0].title == "Summary")
        #expect(briefList.briefs[0].changedSince)
        #expect(briefList.briefs[0].citedCount == 7)
        #expect(briefList.briefs[0].chartCount == 0)

        let brief = try read("brief", as: BriefPage.self).brief
        #expect(brief.changedSince)
        #expect(brief.charts == nil)
        #expect(brief.plainText.contains(brief.origin))
        #expect(brief.plainText.contains("Sources"))
        for source in brief.sources {
            if source.record?.kind == "profile" {
                #expect(source.address(for: "asha") == nil)
            } else if source.record != nil {
                let path = try #require(source.address(for: "asha"), "missing route for \(source.kind)")
                #expect(NativePage.of(path, person: "asha") != nil, "unhandled route \(path)")
            }
        }
    }

    @Test func briefDecodesOptionalTrendChartsAndIncludesThemInPlainText() throws {
        let json = """
        {
          "brief": {
            "id": "brief-charts",
            "createdAt": "2026-10-04T04:30:00Z",
            "origin": "Prepared by Rufi (AI) on 4 Oct 2026 from Asha Fictional's records",
            "markdown": "## Summary\\n- HbA1c improved",
            "changedSince": false,
            "charts": [
              {
                "title": "HbA1c",
                "unit": "%",
                "testId": "tst-hba1c",
                "reference": { "low": 4.0, "high": 5.6, "label": "4.0 - 5.6" },
                "points": [
                  { "date": "2025-11-10", "value": 7.1, "label": "7.1", "flag": "High" },
                  { "date": "2026-08-12", "value": 6.8, "label": "6.8", "flag": "High" }
                ]
              },
              {
                "title": "Blood pressure",
                "unit": "mmHg",
                "points": [
                  { "date": "2026-08-01", "value": 132, "secondValue": 86, "label": "132/86" },
                  { "date": "2026-09-20", "value": 128, "secondValue": 84, "label": "128/84" }
                ]
              }
            ],
            "sources": []
          }
        }
        """
        let brief = try JSONDecoder().decode(BriefPage.self, from: Data(json.utf8)).brief
        let charts = try #require(brief.charts)
        #expect(charts.count == 2)
        #expect(charts[0].title == "HbA1c")
        #expect(charts[0].unit == "%")
        #expect(charts[0].testId == "tst-hba1c")
        #expect(charts[0].reference == VisitBrief.TrendChart.Reference(low: 4.0, high: 5.6, label: "4.0 - 5.6"))
        #expect(charts[0].points.count == 2)
        #expect(charts[0].points[0].flag == "High")
        #expect(charts[1].points[1].secondValue == 84)
        #expect(brief.plainText.contains("Trends"))
        #expect(brief.plainText.contains("HbA1c (%): 2025-11-10: 7.1, 2026-08-12: 6.8"))
    }

    @Test func copiedBriefSaysTheRecordChangedAndNeverQuotesTheChat() throws {
        func brief(changed: Bool, toShare: String) throws -> VisitBrief {
            let json = """
            {"brief":{"id":"b","createdAt":"2026-10-04T04:30:00Z","origin":"Prepared by Rufi (AI)",
              "markdown":"## For the visit","changedSince":\(changed),"sources":[
                {"kind":"Medicine use","what":"Vitamin D3 2000 IU",\(toShare)
                 "from":"Your message, 4 Oct 2026: “Started it after arguing with my manager”",
                 "changedSince":\(changed),"record":null}]}}
            """
            return try JSONDecoder().decode(BriefPage.self, from: Data(json.utf8)).brief
        }
        let named = #""fromToShare":"Your message, 4 Oct 2026 (chat #1)","#
        #expect(try brief(changed: false, toShare: named).plainText == """
            Visit brief
            Prepared by Rufi (AI)

            ## For the visit

            Sources
            - Medicine use: Vitamin D3 2000 IU (Your message, 4 Oct 2026 (chat #1))
            """)
        // An earlier Rufi on the Mac says only the chat's words: Copy leaves them out.
        #expect(try brief(changed: true, toShare: "").plainText == """
            Visit brief
            Prepared by Rufi (AI)

            \(VisitBrief.changedNotice)

            ## For the visit

            Sources
            - Medicine use: Vitamin D3 2000 IU, changed since
            """)
    }

    @Test func copiedBriefNeverQuotesTheWordsAVisitIsNamedBy() throws {
        func copied(_ toShare: String) throws -> String {
            let json = """
            {"brief":{"id":"b","createdAt":"2026-10-04T04:30:00Z","origin":"Prepared by Rufi (AI)",
              "markdown":"Routine review","changedSince":true,"sources":[
                {"kind":"Visit","what":"I hid this appointment from my manager · 2 Oct 2026",\(toShare)
                 "from":"Your message, 4 Oct 2026: “I hid this”","changedSince":true,"record":null}]}}
            """
            return try JSONDecoder().decode(BriefPage.self, from: Data(json.utf8)).brief.plainText
        }
        #expect(try copied(#""whatToShare":"2 Oct 2026","fromToShare":"Your message, 4 Oct 2026 (chat #1)","#)
            .hasSuffix("- Visit: 2 Oct 2026, changed since (Your message, 4 Oct 2026 (chat #1))"))
        // An earlier Rufi on the Mac doesn't say which words are the person's.
        #expect(try copied("").hasSuffix("- Visit, changed since"))
    }

    @Test func myHealthSaysThereAreNoAllergiesOnlyWhenThePersonDid() throws {
        func says(_ fields: String?) throws -> String {
            let tile = try fields.map {
                try JSONDecoder().decode(Tile.self, from: Data(#"{"kind":"allergy","names":[],\#($0)}"#.utf8))
            }
            return Words.fact(.allergies, count: tile?.count, tile: tile)
        }
        // Not read yet, then read with nothing in it.
        #expect(try says(nil) == "")
        #expect(try says(#""count":0,"now":0"#) == "")
        #expect(try says(#""count":0,"now":0,"noneKnown":"2026-10-04""#) == "None known")
        // One whose state isn't known is no "0 active".
        #expect(try says(#""count":1,"now":0"#) == "1")
        #expect(try says(#""count":2,"now":1"#) == "1 active")
    }

    @Test func briefFormattingHandlesLargeAndTinyNumbersAndSkipsMalformedCharts() throws {
        #expect(!VisitBrief.formatNumber(1e20).isEmpty)
        #expect(VisitBrief.formatNumber(0.001) == "0.001")
        #expect(VisitBrief.formatNumber(0.002) == "0.002")

        let json = """
        {
          "brief": {
            "id": "brf-lossy",
            "createdAt": "2026-10-08T10:00:00Z",
            "origin": "Prepared by Rufi",
            "markdown": "# Summary\\nBody preserved.",
            "changedSince": false,
            "charts": [
              {
                "title": "Corrupt chart",
                "points": [{ "date": "2026-01-01", "value": "not-a-number" }]
              },
              {
                "title": "Weight",
                "unit": "kg",
                "points": [
                  { "date": "2026-01-01", "value": 62.0 },
                  { "date": "2026-06-01", "value": 61.5 }
                ]
              }
            ],
            "sources": []
          }
        }
        """
        let brief = try JSONDecoder().decode(BriefPage.self, from: Data(json.utf8)).brief
        #expect(brief.markdown.contains("Body preserved."))
        let charts = try #require(brief.charts)
        #expect(charts.count == 1)
        #expect(charts[0].title == "Weight")
    }

    @Test func aRowThatCantBeReadDoesntStopTheOthers() throws {
        let page = try JSONDecoder().decode(RecordPage.self, from: Data("""
        {"groups": [{"id": "g", "type": "row", "rows": [
          {"kind": "condition"},
          {"kind": "condition", "id": "cond-1", "name": "Asthma", "status": "ongoing"}
        ]}], "next": null}
        """.utf8))
        let rows = page.groups[0].rows.rows
        #expect(rows.count == 2)
        #expect(rows[0].problem != nil)
        #expect(Words.cells(rows[1]).title == "Asthma")
    }

    @Test func todayShowsOnlyThisPairingsWaitingLogs() throws {
        let today = try read("today", as: Today.self)
        let other = Pairing(origin: OutboxTests.pairing.origin, app: "app-m2", person: OutboxTests.mahesh,
                            mac: "mahesh-mbp", folder: "fold-2")
        let outbox = Outbox(file: OutboxTests.file())
        let waiting = UnsentLog(id: "log-other", made: .init(other), medicine: "med-a1", label: "Metformin 500 mg",
                                doseAt: "2026-10-06T20:00", state: .taken, loggedAt: "2026-10-06T18:05:00.000Z")
        try outbox.add([waiting])
        let dose = today.doses[1]
        #expect(dose.shown(day: today.day, pairing: OutboxTests.pairing, outbox: outbox).0 == .open)
        #expect(dose.shown(day: today.day, pairing: other, outbox: outbox).0 == .pending(waiting))
    }
}

extension RecordTests {
    @Test func focusMatchesMacAndAdoptsLatestOnConflict() throws {
        let home: HomeLayoutState = try read("home-layout")
        #expect(home.layout.blocks.map(\.id) == ["doses", "needs", "upcoming", "sleep", "steps"])
        let response = try #require(HTTPURLResponse(url: URL(filePath: "/"), statusCode: 409,
                                                    httpVersion: nil, headerFields: nil))
        let body = Data(#"""
        {"latest":{"revision":3,"layout":{"v":1,"blocks":[{"kind":"signal","metric":"weight","size":"wide"}]},
                   "isDefault":false,"canUndo":true}}
        """#.utf8)
        guard case let .conflict(latest) = try Door.homeResult(body, response) else {
            Issue.record("Expected a conflict")
            return
        }
        #expect(latest.revision == 3)
        #expect(latest.layout.blocks == [HomeBlock(kind: "signal", metric: "weight", size: "wide")])
    }

    @Test func focusPairsOnlyAdjacentCompactTilesAndSkipsOldReadings() throws {
        let a = HomeBlock(kind: "signal", metric: "steps")
        let b = HomeBlock(kind: "signal", metric: "weight", size: "wide")
        let c = HomeBlock(kind: "signal", metric: "sleep")
        let d = HomeBlock(kind: "signal", metric: "heart_rate")
        #expect(HomeBlock.rows([a, b, c, d]) == [[a], [b], [c, d]])
        let signals = try JSONDecoder().decode(FocusSignals.self, from: Data(#"""
        {"today":"2026-11-02","metrics":[
          {"key":"weight","latest":{"date":"2026-11-01","value":74}},
          {"key":"active_energy","days":[{"date":"2026-11-02","value":null}],
           "latest":{"date":"2026-11-02","observedAt":"13:15","value":15}},
          {"key":"steps","days":[{"date":"2026-11-02","value":0}]}
        ]}
        """#.utf8))
        #expect(signals.sample("weight") == nil)
        #expect(signals.sample("active_energy") == nil)
        #expect(signals.sample("steps")?.value == 0)
    }

    @Test func focusNotificationsAndCachedPreviewsDecode() throws {
        let decoder = JSONDecoder()
        let event = Data(#"{"type":"home_layout","personId":"asha","revision":5}"#.utf8)
        #expect(try decoder.decode(StreamLine.self, from: event) == .homeLayout(personId: "asha", revision: 5))
        let data = Data(#"""
        {"id":"preview","seq":1,"kind":"home_proposal","text":"Focus layout preview","createdAt":"","updatedAt":"",
         "proposal":{"id":"preview","baseRevision":4,"state":"applied","appliedRevision":5,
           "layout":{"v":1,"blocks":[{"kind":"doses"}]},
           "diffSummary":{"added":[{"kind":"doses"}],"removed":[],"moved":[],"resized":[],"visibilityChanged":[]}}}
        """#.utf8)
        let entry = try decoder.decode(Entry.self, from: data)
        let cached = try decoder.decode(Entry.self, from: JSONEncoder().encode(entry))
        let preview = try #require(cached.proposal)
        #expect(preview.appliedRevision == 5)
        #expect(preview.diffSummary.changes(for: HomeBlock(kind: "doses")) == ["Added"])
    }

    @Test func focusGridGeometryPairsCompactTilesAndKeepsUniformHeights() {
        let items: [FocusGridGeometry.Item] = [
            .init(isCompact: true, height: FocusTileMetrics.compactHeight),
            .init(isCompact: false, height: FocusTileMetrics.wideHeight),
            .init(isCompact: true, height: FocusTileMetrics.compactHeight),
            .init(isCompact: true, height: FocusTileMetrics.compactHeight),
        ]
        let placement = FocusGridGeometry.layout(items: items, width: 361)
        let colWidth: CGFloat = (361 - FocusTileMetrics.columnSpacing) / 2
        #expect(placement.frames.count == 4)
        // Lone compact stays in left column; wide card starts on next row rather than moving ahead.
        #expect(placement.frames[0] == CGRect(x: 0, y: 0, width: colWidth, height: 158))
        #expect(placement.frames[1] == CGRect(x: 0, y: 170, width: 361, height: 158))
        // Adjacent compact tiles share the next row at equal height and spacing.
        #expect(placement.frames[2] == CGRect(x: 0, y: 340, width: colWidth, height: 158))
        #expect(placement.frames[3] == CGRect(x: colWidth + 11, y: 340, width: colWidth, height: 158))
        #expect(placement.totalHeight == 498)
    }

    @Test func focusReorderEnginePreventsTallCardOscillationAndSupportsEmptyRightSlot() {
        var engine = FocusReorderEngine()
        let needs = HomeBlock(kind: "needs")
        let steps = HomeBlock(kind: "signal", metric: "steps")
        let spo2 = HomeBlock(kind: "signal", metric: "spo2")

        // Tall card (300 pt) above two compact cards (148 pt).
        let blocks = [needs, steps, spo2]
        let items: [FocusGridGeometry.Item] = [
            .init(isCompact: false, height: 300),
            .init(isCompact: true, height: 148),
            .init(isCompact: true, height: 148),
        ]
        let frames = FocusGridGeometry.layout(items: items, width: 361).frames

        // Entering bottom edge of tall card does not swap prematurely (would oscillate).
        let premature = engine.targetIndex(
            currentIndex: 1,
            blocks: blocks,
            frames: frames,
            dragCenter: CGPoint(x: 80, y: 260),
            now: 1.0
        )
        #expect(premature == nil)

        // Crossing past the anti-oscillation threshold swaps Steps to index 0.
        let swapPoint = CGPoint(x: 80, y: 100)
        let swapped = engine.targetIndex(
            currentIndex: 1,
            blocks: blocks,
            frames: frames,
            dragCenter: swapPoint,
            now: 1.0
        )
        #expect(swapped == 0)

        // Immediately after swap, at the exact same finger point, Steps stays at index 0 with zero bounce.
        let afterBlocks = [steps, needs, spo2]
        let afterItems: [FocusGridGeometry.Item] = [
            .init(isCompact: true, height: 148),
            .init(isCompact: false, height: 300),
            .init(isCompact: true, height: 148),
        ]
        let afterFrames = FocusGridGeometry.layout(items: afterItems, width: 361).frames
        let bounce = engine.targetIndex(
            currentIndex: 0,
            blocks: afterBlocks,
            frames: afterFrames,
            dragCenter: swapPoint,
            now: 1.5
        )
        #expect(bounce == nil)

        // Dragging a compact tile into the empty right-hand slot beside a lone compact tile places it right beside it.
        var rightEngine = FocusReorderEngine()
        let rightSlotTarget = rightEngine.targetIndex(
            currentIndex: 2,
            blocks: afterBlocks,
            frames: afterFrames,
            dragCenter: CGPoint(x: 270, y: 74),
            now: 2.0
        )
        #expect(rightSlotTarget == 1)
    }

    @Test func focusReorderEngineDownwardPastTallCardDoesNotOscillate() {
        var engine = FocusReorderEngine()
        let steps = HomeBlock(kind: "signal", metric: "steps")
        let needs = HomeBlock(kind: "needs")
        let blocks = [steps, needs]
        let frames = FocusGridGeometry.layout(
            items: [.init(isCompact: true, height: 148), .init(isCompact: false, height: 300)],
            width: 361
        ).frames

        // Just entering top of Needs you does not trigger premature swap.
        #expect(engine.targetIndex(currentIndex: 0, blocks: blocks, frames: frames, dragCenter: CGPoint(x: 80, y: 200), now: 1.0) == nil)
        // Crossing lower threshold swaps cleanly to index 1.
        let swapPoint = CGPoint(x: 80, y: 370)
        #expect(engine.targetIndex(currentIndex: 0, blocks: blocks, frames: frames, dragCenter: swapPoint, now: 1.0) == 1)
        // After swap, holding finger at same spot does not bounce back.
        let swappedFrames = FocusGridGeometry.layout(
            items: [.init(isCompact: false, height: 300), .init(isCompact: true, height: 148)],
            width: 361
        ).frames
        #expect(engine.targetIndex(currentIndex: 1, blocks: [needs, steps], frames: swappedFrames, dragCenter: swapPoint, now: 1.5) == nil)
    }

    @Test func focusJiggleIsSizeProportionalAndSignalReadingPartsSplitCleanly() {
        let compact = FocusJiggle(id: "steps", compact: true)
        let wide = FocusJiggle(id: "needs", compact: false)
        #expect(compact.degrees == 1.15 && wide.degrees == 0.35)
        #expect(compact == FocusJiggle(id: "steps", compact: true))
        #expect(compact.delay != FocusJiggle(id: "spo2", compact: true).delay)

        let spo2 = SignalCatalogItem.formatReadingParts(key: "spo2", value: 98)
        #expect(spo2.value == "98" && spo2.unit == "%" && spo2.detail == nil)
        let bp = SignalCatalogItem.formatReadingParts(key: "blood_pressure", value: 118, value2: 76)
        #expect(bp.value == "118/76" && bp.unit == "mmHg" && bp.detail == nil)
        let workout = SignalCatalogItem.formatReadingParts(key: "workout", value: nil, label: "30m · Running")
        #expect(workout.value == "30m" && workout.unit == "Running" && workout.detail == nil)

        // Canonical HealthKit ECG keys keep their distinguishing qualifier visible.
        let ecgLow = SignalCatalogItem.formatReadingParts(key: "ecg", value: 46, label: "inconclusive_low_heart_rate")
        #expect(ecgLow.value == "46" && ecgLow.unit == "bpm" && ecgLow.detail == "Inconclusive (low HR)")
        let ecgHigh = SignalCatalogItem.formatReadingParts(key: "ecg", value: 152, label: "inconclusive_high_heart_rate")
        #expect(ecgHigh.value == "152" && ecgHigh.unit == "bpm" && ecgHigh.detail == "Inconclusive (high HR)")
        let ecgLowNoBpm = SignalCatalogItem.formatReadingParts(key: "ecg", value: nil, label: "inconclusive_low_heart_rate")
        #expect(ecgLowNoBpm.value == "Low HR" && ecgLowNoBpm.detail == "Inconclusive")
        let ecgHighNoBpm = SignalCatalogItem.formatReadingParts(key: "ecg", value: nil, label: "inconclusive_high_heart_rate")
        #expect(ecgHighNoBpm.value == "High HR" && ecgHighNoBpm.detail == "Inconclusive")

        // High and low heart-rate alerts preserve the threshold qualifier.
        let highAlert = SignalCatalogItem.formatReadingParts(key: "high_heart_rate_alert", value: 120)
        #expect(highAlert.value == "> 120" && highAlert.unit == "bpm threshold")
        let lowAlert = SignalCatalogItem.formatReadingParts(key: "low_heart_rate_alert", value: 45)
        #expect(lowAlert.value == "< 45" && lowAlert.unit == "bpm threshold")
    }

    @Test func focusReorderEngineEliminatesCompactWideFixedPointOscillation() {
        var engine = FocusReorderEngine()
        let steps = HomeBlock(kind: "signal", metric: "steps")
        let hrv = HomeBlock(kind: "signal", metric: "hrv_sdnn", size: "wide")
        let spo2 = HomeBlock(kind: "signal", metric: "spo2")

        func framesFor(_ blocks: [HomeBlock]) -> [CGRect] {
            let items = blocks.map {
                FocusGridGeometry.Item(
                    isCompact: $0.compact,
                    height: $0.compact ? FocusTileMetrics.compactHeight : FocusTileMetrics.wideHeight
                )
            }
            return FocusGridGeometry.layout(items: items, width: 361).frames
        }

        var blocks = [steps, hrv, spo2]
        let fixedPoint = CGPoint(x: 80, y: 220)

        // First evaluation swaps SpO2 upward from index 2 to index 1 (pairing with Steps above HRV).
        let first = engine.targetIndex(
            currentIndex: 2,
            blocks: blocks,
            frames: framesFor(blocks),
            dragCenter: fixedPoint,
            now: 0.0
        )
        #expect(first == 1)
        let moved = blocks.remove(at: 2)
        blocks.insert(moved, at: 1)

        // Repeated evaluations at the exact same point (even after >350ms intervals) must NEVER oscillate back.
        for step in 1...6 {
            let next = engine.targetIndex(
                currentIndex: 1,
                blocks: blocks,
                frames: framesFor(blocks),
                dragCenter: fixedPoint,
                now: Double(step) * 0.35
            )
            #expect(next == nil)
        }

        // Deliberate downward drag across the reverse boundary reverses back to index 2 cleanly.
        let deliberateReverse = engine.targetIndex(
            currentIndex: 1,
            blocks: blocks,
            frames: framesFor(blocks),
            dragCenter: CGPoint(x: 80, y: 250),
            now: 2.5
        )
        #expect(deliberateReverse == 2)
    }

    @Test func focusReorderEngineAndSessionResolveFastTwoRowDrop() {
        let steps = HomeBlock(kind: "signal", metric: "steps")
        let spo2 = HomeBlock(kind: "signal", metric: "spo2")
        let sleep = HomeBlock(kind: "signal", metric: "sleep")
        let home = HomeLayoutState(
            revision: 4,
            layout: HomeLayout(blocks: [steps, spo2, sleep]),
            isDefault: false,
            canUndo: false
        )

        func framesFor(_ blocks: [HomeBlock]) -> [CGRect] {
            FocusGridGeometry.layout(
                items: blocks.map { .init(isCompact: $0.compact, height: FocusTileMetrics.compactHeight) },
                width: 361
            ).frames
        }

        // Fast 2-row drag (0 -> 1 -> 2 within 80ms) must not be swallowed by any global cooldown.
        var engine = FocusReorderEngine()
        var order = [steps, spo2, sleep]
        let hop1 = engine.targetIndex(currentIndex: 0, blocks: order, frames: framesFor(order), dragCenter: CGPoint(x: 275, y: 79), now: 1.0)
        #expect(hop1 == 1)
        order.insert(order.remove(at: 0), at: 1)
        let hop2 = engine.targetIndex(currentIndex: 1, blocks: order, frames: framesFor(order), dragCenter: CGPoint(x: 80, y: 249), now: 1.08)
        #expect(hop2 == 2)

        // Final drop resolution resolves a fast release directly on drop with no extra move event.
        let session = FocusDragSession(blockId: "steps", home: home, visibleBlocks: [steps, spo2, sleep])
        let startViewport = CGPoint(x: 16 + 87.5, y: FocusTileMetrics.gridTopPadding + 79)
        _ = session.updateMove(
            startViewportPoint: startViewport,
            viewportPoint: CGPoint(x: 16 + 275, y: FocusTileMetrics.gridTopPadding + 79),
            frames: framesFor(session.order),
            scrollOffsetY: 0,
            now: 1.0
        )
        #expect(session.order == [spo2, steps, sleep])
        let droppedSwap = session.resolveFinalDrop(
            finalViewportPoint: CGPoint(x: 16 + 80, y: FocusTileMetrics.gridTopPadding + 249),
            framesProvider: framesFor,
            scrollOffsetY: 0,
            now: 1.05
        )
        #expect(droppedSwap)
        #expect(session.order == [spo2, sleep, steps])
        let plan = session.commitPlan(currentRevision: 4)
        #expect(plan?.baseRevision == 4)
        #expect(plan?.layout.blocks == [spo2, sleep, steps])
    }

    @Test func focusDragKeepsTheGrabPointThroughASwapAndScrollWithoutReorderingAgain() {
        let blocks = [HomeBlock(kind: "signal", metric: "steps"), HomeBlock(kind: "signal", metric: "spo2")]
        let home = HomeLayoutState(revision: 1, layout: HomeLayout(blocks: blocks), isDefault: false, canUndo: false)
        let session = FocusDragSession(blockId: "steps", home: home, visibleBlocks: blocks)
        let frames = FocusGridGeometry.layout(items: blocks.map { _ in .init(isCompact: true, height: 148) }, width: 361).frames
        let start = CGPoint(x: 16 + 60, y: 14 + 70)
        let end = CGPoint(x: 16 + 275, y: 14 + 70)
        let swapped = session.updateMove(startViewportPoint: start, viewportPoint: end, frames: frames, scrollOffsetY: 0)
        #expect(swapped)

        withObservationTracking {
            _ = session.order
        } onChange: {
            Issue.record("Finger travel invalidated the grid order")
        }
        _ = session.evaluateSwap(frames: frames, scrollOffsetY: 36)
        let correction = session.slotCorrection(in: frames)
        let travel = session.fingerTravel
        #expect(frames[1].minX + correction.width + travel.width + 60 == 275)
        #expect(frames[1].minY + correction.height + travel.height + 70 - 36 == 70)
        #expect(session.settleCorrection.width + travel.width == 0)
        #expect(session.settleCorrection.height + travel.height == 0)
    }

    @Test func focusDragSessionCancelsOnRemoteRevisionRefreshAndPreservesHiddenBlocks() {
        let steps = HomeBlock(kind: "signal", metric: "steps")
        let spo2 = HomeBlock(kind: "signal", metric: "spo2")
        let sleep = HomeBlock(kind: "signal", metric: "sleep")
        let hidden = HomeBlock(kind: "upcoming")
        let startHome = HomeLayoutState(
            revision: 7,
            layout: HomeLayout(blocks: [steps, hidden, spo2, sleep]),
            isDefault: false,
            canUndo: false
        )
        let session = FocusDragSession(blockId: "spo2", home: startHome, visibleBlocks: [steps, spo2, sleep])
        // Simulate swapping SpO2 ahead of Steps before a remote device removes SpO2 at revision 8.
        session.order = [spo2, steps, sleep]

        // Remote refresh bumped revision from 7 -> 8: session is invalidated and commits ZERO writes.
        #expect(session.isInvalidated(byLiveRevision: 8))
        #expect(session.commitPlan(currentRevision: 8) == nil)

        // When no remote change occurred (revision still 7), commit saves against baseRevision 7 and keeps hidden blocks.
        #expect(!session.isInvalidated(byLiveRevision: 7))
        let plan = session.commitPlan(currentRevision: 7)
        #expect(plan?.baseRevision == 7)
        #expect(plan?.layout.blocks == [spo2, hidden, steps, sleep])
    }

    @Test func focusDragSessionUnchangedOrInterruptedProducesZeroWritesAndTracksObservedScroll() {
        let steps = HomeBlock(kind: "signal", metric: "steps")
        let spo2 = HomeBlock(kind: "signal", metric: "spo2")
        let home = HomeLayoutState(
            revision: 2,
            layout: HomeLayout(blocks: [steps, spo2]),
            isDefault: false,
            canUndo: false
        )
        let session = FocusDragSession(blockId: "steps", home: home, visibleBlocks: [steps, spo2])
        // Unchanged drop yields zero writes.
        #expect(session.commitPlan(currentRevision: 2) == nil)

        let frames = FocusGridGeometry.layout(
            items: [.init(isCompact: true, height: 148), .init(isCompact: true, height: 148)],
            width: 361
        ).frames
        let fingerViewport = CGPoint(x: 16 + 80, y: FocusTileMetrics.gridTopPadding + 70)
        _ = session.updateMove(
            startViewportPoint: fingerViewport,
            viewportPoint: fingerViewport,
            frames: frames,
            scrollOffsetY: 0
        )
        #expect(session.draggedOrigin(scrollOffsetY: 0) == CGPoint(x: 0, y: 0))
        // Observed offset moves to 100 and stays delayed/clamped at 100 -> origin stays strictly anchored at y=100 (zero drift).
        #expect(session.draggedOrigin(scrollOffsetY: 100) == CGPoint(x: 0, y: 100))
        // When observed offset clamps back to 60 after row repacking, origin follows observed offset directly.
        #expect(session.draggedOrigin(scrollOffsetY: 60) == CGPoint(x: 0, y: 60))
    }

    @Test func focusEditBadgeHitRectsStayDisjointAcrossGutterAndRows() {
        let placement = FocusGridGeometry.layout(
            items: [
                .init(isCompact: true, height: FocusTileMetrics.compactHeight),
                .init(isCompact: true, height: FocusTileMetrics.compactHeight),
                .init(isCompact: true, height: FocusTileMetrics.compactHeight),
            ],
            width: 361
        )
        let leftCard = placement.frames[0]
        let rightCard = placement.frames[1]
        let row2Left = placement.frames[2]

        let leftRemove = FocusBadgeGeometry.removeHitRect(for: leftCard)
        let rightRemove = FocusBadgeGeometry.removeHitRect(for: rightCard)
        let row2Remove = FocusBadgeGeometry.removeHitRect(for: row2Left)

        #expect(leftRemove.size == CGSize(width: 44, height: 44))
        #expect(rightRemove.size == CGSize(width: 44, height: 44))
        // Strictly disjoint across the 11 pt gutter with margin for simultaneous opposite ±1.15° + 0.5 pt wobble (~4 pt).
        #expect(!leftRemove.intersects(rightRemove))
        #expect(rightRemove.minX - leftRemove.maxX >= 7)
        // First row top hit rect stays strictly inside the scroll top inset even under wobble.
        #expect(FocusTileMetrics.gridTopPadding + rightRemove.minY >= 8)
        // Second row top hit rect stays strictly clear of first row bottom edge across the 12 pt row gap.
        #expect(row2Remove.minY - leftCard.maxY >= 6)
    }
}
