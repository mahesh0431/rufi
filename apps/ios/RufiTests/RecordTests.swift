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
        _ = try read("document-reading-older", as: ReadingView.self)
        _ = try read("document-delete", as: DeletePreview.self)

        let chat = try read("chat", as: ChatPage.self)
        #expect(!chat.entries.isEmpty)
        _ = try read("chat-draft", as: Draft.self)
        _ = try read("chat-queue", as: Queue.self)

        let brief = try read("brief", as: BriefPage.self).brief
        #expect(brief.changedSince)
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
