import Foundation

/// Built with the snapshot off the main actor. A replacement drops every
/// row and search entry that disappeared from the latest complete list.
nonisolated struct OfflineIndex: Sendable {
    struct Entry: Sendable {
        let item: Door.SearchItem
        let text: String
    }

    var rows: [String: RecordRow] = [:]
    var tests: [String: TestPage] = [:]
    var briefs: [String: VisitBrief] = [:]
    var entries: [Entry] = []

    init(_ value: any Sendable) {
        if let records = value as? RecordPage {
            for group in records.groups { group.rows.rows.forEach { add($0) } }
        } else if let followUps = value as? FollowUps {
            for group in followUps.groups { group.rows.rows.forEach { add($0) } }
        } else if let labs = value as? LabResults {
            for section in labs.sections {
                for item in section.tests { add(item.test); add(item.latest) }
            }
            for page in labs.pages ?? [] {
                tests[page.test.id] = page
                for value in page.values { add(value.row) }
            }
        } else if let list = value as? Vitals {
            for vital in list.vitals {
                if let test = vital.test { add(test) }
                for value in vital.values ?? [] { add(value.row) }
            }
        } else if let list = value as? ThreadList {
            for item in list.threads { add(item.thread) }
        } else if let list = value as? BriefList {
            for brief in list.briefs {
                briefs[brief.id] = brief.body
                add(id: brief.id, kind: "brief", title: brief.title, subtitle: nil, path: "/briefs/\(brief.id)")
            }
        } else if let list = value as? DocumentList {
            for doc in list.documents where doc.status != "deleted" && doc.deleted != true {
                let type = doc.kind.flatMap { Words.kinds[$0] }
                add(id: doc.id, kind: "document", title: doc.name, subtitle: type,
                    path: "/documents/\(doc.id)", extra: [doc.lab, doc.kind, doc.summary] + doc.files.map(\.name))
            }
        }
    }

    private mutating func add(_ row: RecordRow) {
        let key = "\(row.kind)/\(row.id)"
        guard row.problem == nil, row.removed != true, rows[key] == nil,
              let address = Words.rowPath(row) else { return }
        rows[key] = row
        let cells = Words.cells(row)
        let kind = row.kind == "result" ? Words.page(of: row) ?? row.kind : row.kind
        add(id: row.id, kind: kind, title: cells.title, subtitle: cells.detail.isEmpty ? cells.date : cells.detail,
            path: address,
            extra: [cells.status, row.details, row.as_written, row.outcome, row.directions, row.value])
    }

    private mutating func add(id: String, kind: String, title: String, subtitle: String?, path: String,
                              extra: [String?] = []) {
        let item = Door.SearchItem(id: id, kind: kind, title: title, subtitle: subtitle, path: path)
        entries.append(Entry(item: item, text: ([title, subtitle] + extra).compactMap { $0 }.joined(separator: "\n")))
    }
}

extension Shell {
    func row(_ kind: String, _ id: String) -> RecordRow? {
        for page in OfflinePage.allCases {
            if let row = pages[page]?.index.rows["\(kind)/\(id)"] { return row }
        }
        return nil
    }

    func localSearch(_ term: String, merging online: [Door.SearchItem] = []) -> [Door.SearchItem] {
        guard !term.isEmpty else { return [] }
        let person = pairing.person.id
        var seen = Set<NativePage>()
        var hits: [Door.SearchItem] = []
        for page in OfflinePage.allCases {
            guard let index = pages[page]?.index else { continue }
            for entry in index.entries where entry.text.localizedCaseInsensitiveContains(term) {
                let item = entry.item
                let path = self.path(String(item.path.dropFirst()))
                guard let destination = NativePage.of(path, person: person), seen.insert(destination).inserted else { continue }
                hits.append(.init(id: item.id, kind: item.kind, title: item.title, subtitle: item.subtitle, path: path))
            }
        }
        for item in online {
            if let destination = NativePage.of(item.path, person: person), seen.insert(destination).inserted {
                hits.append(item)
            }
        }
        return hits
    }
}
