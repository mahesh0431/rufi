import Foundation
import Testing
@testable import Rufi

/// Every JSON fixture the Mac's routes produce decodes cleanly into the
/// iPhone's models; one unreadable row never hides the rest; and waiting
/// dose logs stay scoped to their pairing.
struct RecordTests {
    /// A fixture as the route answered it.
    private func read<Answer: Decodable>(_ name: String, as: Answer.Type = Answer.self) throws -> Answer {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/\(name).json")
        return try JSONDecoder().decode(Answer.self, from: Data(contentsOf: file))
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
        #expect(placement.frames[0] == CGRect(x: 0, y: 0, width: colWidth, height: 148))
        #expect(placement.frames[1] == CGRect(x: 0, y: 160, width: 361, height: 116))
        // Adjacent compact tiles share the next row at equal height and spacing.
        #expect(placement.frames[2] == CGRect(x: 0, y: 288, width: colWidth, height: 148))
        #expect(placement.frames[3] == CGRect(x: colWidth + 11, y: 288, width: colWidth, height: 148))
        #expect(placement.totalHeight == 436)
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
        for t in stride(from: 0.0, through: 2.0, by: 0.05) {
            let compact = FocusJiggle.motion(for: "steps", compact: true, at: t)
            let wide = FocusJiggle.motion(for: "needs", compact: false, at: t)
            #expect(abs(compact.degrees) <= FocusJiggle.compactMaxDegrees + 0.001)
            #expect(abs(wide.degrees) <= FocusJiggle.wideMaxDegrees + 0.001)
        }
        let a = FocusJiggle.motion(for: "steps", compact: true, at: 0.37)
        let b = FocusJiggle.motion(for: "spo2", compact: true, at: 0.37)
        #expect(a.degrees != b.degrees)

        let spo2 = SignalCatalogItem.formatReadingParts(key: "spo2", value: 98)
        #expect(spo2.value == "98" && spo2.unit == "%")
        let bp = SignalCatalogItem.formatReadingParts(key: "blood_pressure", value: 118, value2: 76)
        #expect(bp.value == "118/76" && bp.unit == "mmHg")
        let workout = SignalCatalogItem.formatReadingParts(key: "workout", value: nil, label: "30m · Running")
        #expect(workout.value == "30m" && workout.unit == "Running")
    }
}
