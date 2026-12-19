import Foundation

// What the record's routes answer, as the iPhone reads them: the shapes of
// packages/contracts/src/record.ts, only the fields the native screens show.
// A row is one bag of optional fields, read by its kind, so a kind or a
// field this build doesn't know never stops a page; a literal set (a status,
// a certainty) is kept as the words it came as. The routes' real answers are
// in RufiTests/Fixtures (`pnpm ios:fixtures`).

/// A date at the precision known ("2026", "2026-05", "2026-05-20",
/// "2026-05-20T08:30"), with the words it was said or printed in.
nonisolated struct Dated: Decodable, Equatable, Sendable {
    let date: String
    let words: String?
}

/// When a follow-up is due: a date, or at the next visit.
nonisolated enum Due: Decodable, Equatable, Sendable {
    case date(Dated)
    case nextVisit

    init(from decoder: any Decoder) throws {
        if let words = try? decoder.singleValueContainer().decode(String.self), words == "next_visit" {
            self = .nextVisit
        } else {
            self = .date(try Dated(from: decoder))
        }
    }
}

/// One stored record as the screens show it, or a row that doesn't fit its
/// shape (`problem`).
nonisolated struct RecordRow: Decodable, Equatable, Identifiable, Sendable {
    struct About: Decodable, Equatable, Sendable {
        let kind: String
        let id: String
    }

    let kind: String
    let id: String
    /// Why the row can't be shown; only on a row that doesn't fit.
    var problem: String?

    // Conditions, symptoms, care events.
    var name: String?
    var status: String?
    var certainty: String?
    var recognised: Dated?
    var resolved: Dated?
    var onset: Dated?
    var ended: Dated?
    var severity: String?
    var location: String?
    var details: String?
    var type: String?
    var date: Dated?
    var provider: String?
    // Allergies and "none known".
    var substance: String?
    var reaction: String?
    var reacted: Dated?
    var asserted: String?
    // Follow-ups.
    var title: String?
    var due: Due?
    var outcome: String?
    var about: About?
    // A result, as a follow-up names what it is about.
    var test: String?
    var value: String?
    var unit: String?
    var category: String?
    var measured: Dated?
    var replaces: String?
    var range: String?
    var flag: String?
    var context: String?
    var comparator: String?
    var number: Double?
    var second_number: Double?
    // Named as the route says: the result's test, and its numbers in the test's unit.
    var in_test: String?
    var test_number: Double?
    var test_second_number: Double?
    // A test.
    var section: String?
    // A visit and a medicine, as a follow-up names what it is about.
    var doctor: String?
    var place: String?
    var reason: String?
    var setting: String?
    var cited: Int?
    var strength: String?
    var amount: String?
    var directions: String?
    var times: [String]?
    var started: Dated?
    var days: String?
    var days_words: String?
    var until: Dated?
    var remind: Bool?
    /// A visit's doctor's words, as written (Markdown).
    var as_written: String?

    /// A row that couldn't be read at all, as one that doesn't fit.
    static func unreadable(_ problem: String) -> RecordRow {
        RecordRow(kind: "", id: UUID().uuidString, problem: problem)
    }
}

/// A list of rows where one that can't be read doesn't stop the others.
nonisolated struct Rows: Decodable, Equatable, Sendable {
    let rows: [RecordRow]

    init(from decoder: any Decoder) throws {
        var list = try decoder.unkeyedContainer()
        var rows: [RecordRow] = []
        while !list.isAtEnd {
            if let row = try? list.decode(RecordRow.self) {
                rows.append(row)
            } else {
                _ = try? list.decode(Skipped.self)
                rows.append(.unreadable("This row can't be read."))
            }
        }
        self.rows = rows
    }

    private struct Skipped: Decodable {}
}

/// A page's group: a row, a report, a day.
nonisolated struct RecordGroup: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let type: String
    let date: String?
    let issuer: String?
    let rows: Rows
}

/// A page of a kind's groups, newest first; `next` reads on.
nonisolated struct RecordPage: Decodable, Equatable, Sendable {
    let groups: [RecordGroup]
    let next: String?
}

/// Where a record came from.
nonisolated struct RecordSource: Decodable, Equatable, Sendable {
    let type: String
    // A document's page.
    let document: String?
    let page: Int?
    let file: String?
    let deleted: Bool?
    // The person's message.
    let text: String?
    let at: String?
    // A visit.
    let visit: String?
    let label: String?
    let removed: Bool?
}

/// One change a save made to a record.
nonisolated struct RecordChange: Decodable, Equatable, Sendable {
    struct Field: Decodable, Equatable, Sendable {
        let field: String
        let before: JSONValue?
        let after: JSONValue?
    }

    let save: String
    let at: String
    let action: String
    let fields: [Field]
    let fromMessage: Bool
    let fromVisit: Bool
}

/// A row opened: its sources and its history.
nonisolated struct RecordDetail: Decodable, Equatable, Sendable {
    let row: RecordRow
    let removed: Bool
    let sources: [RecordSource]
    let history: [RecordChange]
    /// The result amended since: the one that replaces it.
    var replacedBy: RecordRow?
    /// The earlier result this amended one replaces.
    var replaces: RecordRow?
    /// For a result: when it entered Rufi.
    var entered: String?
    /// For a visit: the records saved from it.
    var fromVisit: Rows?
}

/// Lab results: each test once, by section, with its latest value.
nonisolated struct LabResults: Decodable, Equatable, Sendable {
    struct Test: Decodable, Equatable, Sendable {
        let test: RecordRow
        let latest: RecordRow
        let count: Int
    }

    struct Section: Decodable, Equatable, Sendable {
        let section: String?
        let tests: [Test]
    }

    let sections: [Section]
}

/// A test's page: the test, and its current values newest first.
nonisolated struct TestPage: Decodable, Equatable, Sendable {
    struct Value: Decodable, Equatable, Sendable {
        struct Report: Decodable, Equatable, Sendable { let issuer: String? }
        let row: RecordRow
        /// Its report; none: typed in the chat.
        let report: Report?
    }

    let test: RecordRow
    let values: [Value]
    /// Its line, oldest first; none from a Mac before charts.
    let line: [LineValue]?
}

/// One value on a test's line, as the Mac works it out: where it goes (its
/// numbers in the test's unit, its date) and what a chart says of it (its
/// label and its date as kept).
nonisolated struct LineValue: Decodable, Equatable, Sendable {
    /// As printed, or the comparator with the test's numbers: "<0.5".
    let value: String
    let number: Double
    /// A blood pressure's second number, in the test's unit.
    let second_number: Double?
    /// The lab's flag, as printed.
    let flag: String?
    /// As printed, with its printed unit and its lab.
    let range: String?
    let measured: Dated
}

/// Who logged a dose, and how it stands.
nonisolated struct DoseLogged: Decodable, Equatable, Sendable {
    let state: String
    let takenAt: String?
    let loggedAt: String
    let by: String
}

/// The person's medicine doses today, on the Mac's day.
nonisolated struct Today: Decodable, Equatable, Sendable {
    struct Dose: Decodable, Equatable, Sendable {
        let at: String
        let past: Bool
        let medicine: RecordRow
        let logged: DoseLogged?
    }

    let day: String
    /// The Mac's time zone: `day` ends at its midnight.
    let zone: String
    let doses: [Dose]
    /// A dose is still to come on another day: the section shows.
    let upcoming: Bool
}

/// A medicine's dose log on some days, by dose, then in the order logged.
nonisolated struct Doses: Decodable, Equatable, Sendable {
    struct Log: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let doseAt: String
        let state: String
        let takenAt: String?
        let loggedAt: String
        let receivedAt: String
        let by: String
    }

    let doses: [Log]
}

/// A page's tile on Overview.
nonisolated struct Tile: Decodable, Equatable, Sendable {
    struct Latest: Decodable, Equatable, Sendable {
        let label: String
        let date: String?
        let results: Int?
        let flagged: Int?
    }

    let kind: String
    let count: Int
    let now: Int?
    let names: [String]
    let latest: Latest?
    let noneKnown: String?
}

/// A person's Overview: what needs them, their record as tiles, the latest saves.
nonisolated struct Overview: Decodable, Equatable, Sendable {
    struct Waiting: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let name: String
        let state: String
        let results: Int
        let toCheck: Int
    }

    struct Need: Decodable, Equatable, Sendable {
        let state: String
        let followUp: RecordRow
    }

    struct NeedsYou: Decodable, Equatable, Sendable {
        let documents: [Waiting]
        let followUps: [Need]
    }

    struct Change: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let at: String
        let receipt: String
    }

    let person: String
    let needsYou: NeedsYou
    let tiles: [Tile]
    let recent: [Change]
    let openFollowUps: Int
}

/// The person's follow-ups in the page's groups, in its order.
nonisolated struct FollowUps: Decodable, Equatable, Sendable {
    struct Group: Decodable, Equatable, Sendable {
        let group: String
        let rows: Rows
    }

    let groups: [Group]
}

/// Any JSON value, as a history's before and after keep it.
nonisolated indirect enum JSONValue: Decodable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() {
            self = .null
        } else if let bool = try? value.decode(Bool.self) {
            self = .bool(bool)
        } else if let number = try? value.decode(Double.self) {
            self = .number(number)
        } else if let string = try? value.decode(String.self) {
            self = .string(string)
        } else if let array = try? value.decode([JSONValue].self) {
            self = .array(array)
        } else {
            self = .object(try value.decode([String: JSONValue].self))
        }
    }
}

/// Focus keeps signal settings exactly as received. Omitted size and visibility
/// mean compact and always, including for newly added signals.
nonisolated struct HomeBlock: Codable, Hashable, Identifiable, Sendable {
    let kind: String
    var metric: String?
    var when: String?
    var size: String?

    var id: String { metric ?? kind }
    var compact: Bool { kind == "signal" && size != "wide" }
    var title: String {
        switch id {
        case "doses": "Today's doses"
        case "needs": "Needs you"
        case "upcoming": "Coming up"
        case "recent": "Recent saves"
        case "sleep": "Main sleep"
        case "resting_heart_rate": "Resting HR"
        default: HealthMetricKey.displayName(for: id)
        }
    }

    static let catalog = ["doses", "needs", "upcoming", "recent"].map { HomeBlock(kind: $0) }
        + (SummaryMetric.allCases.map(\.rawValue) + ReadingMetric.allCases.map(\.rawValue))
            .map { HomeBlock(kind: "signal", metric: $0) }

    static let defaults = [HomeBlock(kind: "doses"), HomeBlock(kind: "needs"), HomeBlock(kind: "upcoming"),
                           HomeBlock(kind: "signal", metric: "sleep", when: "available"),
                           HomeBlock(kind: "signal", metric: "steps", when: "available"), HomeBlock(kind: "recent")]

    /// Only adjacent compact signals share a row. A wide card never moves
    /// ahead of a preceding tile to fill a gap.
    static func rows(_ blocks: [HomeBlock]) -> [[HomeBlock]] {
        var rows: [[HomeBlock]] = []
        for block in blocks {
            if block.compact, let last = rows.last, last.count == 1, last[0].compact {
                rows[rows.count - 1].append(block)
            } else {
                rows.append([block])
            }
        }
        return rows
    }
}

nonisolated struct HomeLayout: Codable, Hashable, Sendable {
    var v = 1
    var blocks: [HomeBlock]
}

nonisolated struct HomeLayoutState: Decodable, Equatable, Sendable {
    let revision: Int
    let layout: HomeLayout
    let isDefault: Bool
    let canUndo: Bool
}

nonisolated struct HomeLayoutProposal: Codable, Hashable, Sendable {
    struct Diff: Codable, Hashable, Sendable {
        let added, removed, moved, resized, visibilityChanged: [HomeBlock]

        func changes(for block: HomeBlock) -> [String] {
            [("Added", added), ("Removed", removed), ("Moved", moved), ("Resized", resized),
             ("Visibility", visibilityChanged)].compactMap { label, blocks in
                blocks.contains { $0.id == block.id } ? label : nil
            }
        }
    }

    let id: String
    let baseRevision: Int
    let layout: HomeLayout
    let diffSummary: Diff
    let state: String
    let appliedRevision: Int?
}

/// The latest reading can be a single 15-minute bucket. For summaries use the daily series.
nonisolated struct FocusSignals: Decodable, Sendable {
    struct Sample: Decodable, Sendable {
        let date: String
        let value, value2: Double?
        let label: String?
    }
    struct Metric: Decodable, Sendable {
        let key: String
        let unit: String?
        let latest: Sample?
        let days: [Sample]?

        var unitLabel: String {
            switch unit {
            case "/min": key == "respiratory_rate" ? "breaths/min" : "bpm"
            case "mm[Hg]": "mmHg"
            case "Cel": "°C"
            case "{flights}", "{steps}", nil: ""
            default: unit ?? ""
            }
        }
    }

    let today: String
    let metrics: [Metric]

    func sample(_ key: String) -> Sample? {
        guard let metric = metrics.first(where: { $0.key == key }) else { return nil }
        if let days = metric.days { return days.first { $0.date == today && $0.value != nil } }
        return metric.latest?.date == today ? metric.latest : nil
    }
}
