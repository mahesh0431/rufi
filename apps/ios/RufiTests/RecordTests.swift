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
        #expect(home.layout.blocks == HomeBlock.defaults)
        #expect(!HomeBlock.defaults.contains { $0.kind == "recent" })
        #expect(HomeBlock.catalog.contains { $0.kind == "recent" })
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
}
