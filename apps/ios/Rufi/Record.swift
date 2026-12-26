import Foundation
import WidgetKit

// What the record's routes answer, as the iPhone reads them: the shapes of
// packages/contracts/src/record.ts, only the fields the native screens show.
// A row is one bag of optional fields, read by its kind, so a kind or a
// field this build doesn't know never stops a page; a literal set (a status,
// a certainty) is kept as the words it came as. The routes' real answers are
// in RufiTests/Fixtures (`pnpm ios:fixtures`).

/// A date at the precision known ("2026", "2026-05", "2026-05-20",
/// "2026-05-20T08:30"), with the words it was said or printed in.
nonisolated struct Dated: Codable, Equatable, Sendable {
    let date: String
    let words: String?
}

/// When a follow-up is due: a date, or at the next visit.
nonisolated enum Due: Codable, Equatable, Sendable {
    case date(Dated)
    case nextVisit

    /// Its date, when it has one.
    var day: String? { if case let .date(when) = self { when.date } else { nil } }

    func encode(to encoder: any Encoder) throws {
        switch self {
        case .nextVisit: try "next_visit".encode(to: encoder)
        case let .date(date): try date.encode(to: encoder)
        }
    }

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
nonisolated struct RecordRow: Codable, Equatable, Identifiable, Sendable {
    struct About: Codable, Equatable, Sendable {
        let kind: String
        let id: String
    }

    let kind: String
    let id: String
    /// Why the row can't be shown; only on a row that doesn't fit.
    var problem: String?
    var removed: Bool?

    // Conditions, symptoms, care events.
    var name: String?
    var display_name: String?
    /// What a medicine is taken for.
    var purpose: String?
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
    /// The printed range's edges as numbers, in the printed unit.
    var ref_low: Double?
    var ref_high: Double?
    /// The report it was read from.
    var document: String?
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
nonisolated struct Rows: Codable, Equatable, Sendable {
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

    func encode(to encoder: any Encoder) throws {
        try rows.encode(to: encoder)
    }

    private struct Skipped: Decodable {}
}

/// A page's group: a row, a report, a day.
nonisolated struct RecordGroup: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let type: String
    let date: String?
    let issuer: String?
    let rows: Rows
}

/// A page of a kind's groups, newest first; `next` reads on.
nonisolated struct RecordPage: Codable, Equatable, Sendable {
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
    /// The words on the page, or of the message, the record rests on.
    var quote: String?
    // The person's message.
    var entry: String?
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
    let pages: [TestPage]?
}

/// Vitals: each body measurement once, the clinic's values in the record and
/// the readings a device took at home, newest first.
nonisolated struct Vitals: Decodable, Equatable, Sendable {
    struct Reading: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        /// "2026-11-21T07:04", where it was taken.
        let at: String
        let value: Double
        /// A blood pressure's second number.
        let second: Double?
        let device: String?
    }

    struct Vital: Decodable, Equatable, Identifiable, Sendable {
        var id: String { key }
        let key: String
        let name: String
        let unit: String?
        let test: RecordRow?
        let values: [TestPage.Value]?
        let line: [LineValue]?
        let home: [Reading]
    }

    let vitals: [Vital]
}

extension Vitals.Reading {
    /// As its device gave it, to one decimal: "123/78", "72".
    nonisolated var text: String {
        let one = { (value: Double) in Words.number((value * 10).rounded() / 10) }
        return second.map { "\(one(value))/\(one($0))" } ?? one(value)
    }
}

extension Vitals.Vital {
    /// A vital's newest reading, from the clinic or from home.
    nonisolated struct Newest: Equatable, Sendable {
        let text: String
        let unit: String?
        let date: String?
        /// Where it was taken, when there are both.
        let place: String?
        let flag: String?
    }

    /// Its latest value in the record.
    nonisolated var clinic: RecordRow? { values?.lazy.map(\.row).first { $0.problem == nil && $0.kind == "result" } }
    nonisolated var both: Bool { !home.isEmpty && values?.isEmpty == false }

    nonisolated var newest: Newest? {
        if let reading = home.first, reading.at >= clinic?.measured?.date ?? "" {
            return Newest(text: reading.text, unit: unit, date: String(reading.at.prefix(10)), place: "Home", flag: nil)
        }
        return clinic.map {
            Newest(text: $0.value ?? "", unit: $0.unit, date: ($0.measured?.date.prefix(10)).map(String.init),
                   place: home.isEmpty ? nil : "Clinic", flag: $0.flag)
        }
    }

    /// Home's readings as points, oldest first.
    nonisolated var homePoints: [ChartPoint] {
        home.reversed().map { ChartPoint(date: $0.at, value: $0.value, second: $0.second, text: $0.text) }
    }
}

/// A health thread at a glance: its main test, what it is about, the
/// medicines taken for it now, and what comes next.
nonisolated struct ThreadSummary: Decodable, Equatable, Identifiable, Sendable {
    struct Main: Decodable, Equatable, Sendable {
        let test: RecordRow
        let latest: RecordRow?
        let line: [LineValue]
    }

    var id: String { thread.id }
    let thread: RecordRow
    let main: Main?
    let conditions: Rows
    let medicines: Rows
    let next: RecordRow?
}

nonisolated struct ThreadList: Decodable, Equatable, Sendable {
    let threads: [ThreadSummary]
}

/// A thread opened: also each of its tests, and its records newest first.
nonisolated struct ThreadPage: Decodable, Equatable, Sendable {
    let thread: RecordRow
    let main: ThreadSummary.Main?
    let conditions: Rows
    let next: RecordRow?
    let tests: [LabResults.Test]
    let records: Rows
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
nonisolated struct DoseLogged: Codable, Equatable, Sendable {
    let state: String
    let takenAt: String?
    let loggedAt: String
    let by: String
}

/// The person's medicine doses today, on the Mac's day.
nonisolated struct Today: Codable, Equatable, Sendable {
    struct Dose: Codable, Equatable, Sendable {
        let at: String
        let past: Bool
        let medicine: RecordRow
        let logged: DoseLogged?
    }

    struct Day: Codable, Equatable, Sendable {
        let day: String
        let doses: [Dose]
    }

    let day: String
    /// The Mac's time zone: `day` ends at its midnight.
    let zone: String
    let doses: [Dose]
    /// A dose is still to come on another day: the section shows.
    let upcoming: Bool
    /// The next day's doses, from its midnight until Today is read again.
    var tomorrow: Day?
}

nonisolated struct DoseHistory: Codable, Sendable {
    let day: String
    let doses: Doses

    func forMedicine(_ id: String) -> DoseHistory {
        DoseHistory(day: day, doses: Doses(doses: doses.doses.filter { $0.medicine.id == id }))
    }

    /// Applies this pairing's waiting and recently acknowledged iPhone logs so
    /// offline logs and undos update marks and totals immediately.
    func applying(pending: [UnsentLog], stored: [UnsentLog], pairing: Pairing) -> DoseHistory {
        let ids = Set(doses.doses.map(\.id))
        let acked = stored.filter { $0.made.matches(pairing) && $0.acknowledgedBy == pairing.app && !ids.contains($0.id) }
            .map { log in
                Doses.Log(medicine: .init(id: log.medicine), id: log.id, doseAt: log.doseAt, state: log.state.rawValue,
                          takenAt: log.takenAt, loggedAt: log.loggedAt, receivedAt: log.loggedAt, by: "app:\(pairing.app)")
            }
        let waiting = pending.filter { $0.made.matches(pairing) && $0.refused == nil && !ids.contains($0.id) }
            .map { log in
                Doses.Log(medicine: .init(id: log.medicine), id: log.id, doseAt: log.doseAt, state: log.state.rawValue,
                          takenAt: log.takenAt, loggedAt: log.loggedAt, receivedAt: log.loggedAt, by: "iPhone, pending")
            }
        guard !acked.isEmpty || !waiting.isEmpty else { return self }
        let synced = (doses.doses.enumerated().map { ($0.offset, $0.element) }
            + acked.enumerated().map { (doses.doses.count + $0.offset, $0.element) })
            .sorted { left, right in
                let a = Words.instant(left.1.loggedAt) ?? .distantPast
                let b = Words.instant(right.1.loggedAt) ?? .distantPast
                return a == b ? left.0 < right.0 : a < b
            }
            .map(\.1)
        return DoseHistory(day: day, doses: Doses(doses: synced + waiting))
    }
}

/// A medicine's dose log on some days, by dose, then in the order logged.
nonisolated struct Doses: Codable, Equatable, Sendable {
    struct Log: Codable, Equatable, Identifiable, Sendable {
        struct Medicine: Codable, Equatable, Sendable { let id: String }
        let medicine: Medicine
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
        var visits: [RecordRow]? = nil

        var upcoming: [RecordRow] {
            let ahead = followUps.filter { $0.state == "coming_up" }.map(\.followUp)
            func date(_ row: RecordRow) -> String {
                if case .date(let when) = row.due { return when.date }
                return row.date?.date ?? ""
            }
            return (ahead + (visits ?? [])).sorted { date($0) < date($1) }
        }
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

// MARK: - Synced Device Data Contracts (`/api/people/:personId/device-data`)

nonisolated struct DeviceOverviewProducer: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let metrics: [String]
    let latestAt: String?

    init(id: String, name: String, metrics: [String] = [], latestAt: String? = nil) {
        self.id = id
        self.name = name
        self.metrics = metrics
        self.latestAt = latestAt
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, metrics, latestAt
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        metrics = try c.decodeIfPresent([String].self, forKey: .metrics) ?? []
        latestAt = try c.decodeIfPresent(String.self, forKey: .latestAt)
    }
}

nonisolated struct DeviceOverviewSource: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let system: String
    let reportingZone: String?
    let lastSyncAt: String
    let latestReadingAt: String?
    let metrics: [String]
    let producers: [DeviceOverviewProducer]

    private enum CodingKeys: String, CodingKey {
        case id, name, system, reportingZone, lastSyncAt, latestReadingAt, metrics, producers
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        system = try c.decode(String.self, forKey: .system)
        reportingZone = try c.decodeIfPresent(String.self, forKey: .reportingZone)
        lastSyncAt = try c.decode(String.self, forKey: .lastSyncAt)
        latestReadingAt = try c.decodeIfPresent(String.self, forKey: .latestReadingAt)
        metrics = try c.decodeIfPresent([String].self, forKey: .metrics) ?? []
        producers = try c.decodeIfPresent([DeviceOverviewProducer].self, forKey: .producers) ?? []
    }
}

nonisolated struct DevicePreviewItem: Decodable, Equatable, Sendable {
    let date: String
    let observedAt: String?
    let value: Double?
    let value2: Double?
    let label: String?
    let napMin: Double?
    let sourceId: String?
    let producer: String?
    let producerId: String?
}

nonisolated struct DeviceOverviewDay: Decodable, Equatable, Sendable {
    let date: String
    let value: Double?
}

nonisolated struct DeviceMetricOverview: Decodable, Equatable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let kind: String
    let unit: String?
    let supports15m: Bool
    let latest: DevicePreviewItem?
    let days: [DeviceOverviewDay]?
}

nonisolated struct DeviceWorkoutItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let startedAt: String
    let endedAt: String
    let tzOffsetMin: Int
    let sourceId: String
    let producer: String
    let producerId: String
    let device: String?
    let activity: String
    let activeMin: Double
    let distanceM: Double?
    let energyKcal: Double?
    let hrAvgBpm: Double?
    let hrMaxBpm: Double?
    let indoor: Bool?
}

nonisolated struct DeviceOverviewPayload: Decodable, Equatable, Sendable {
    let reportingZone: String
    let today: String
    let lastSyncAt: String?
    let sources: [DeviceOverviewSource]
    let metrics: [DeviceMetricOverview]
    let recentWorkouts: [DeviceWorkoutItem]

    func preview(metric: String, query: [String: String]) -> DeviceDetailPayload? {
        guard query["sourceId"] == nil, query["producer"] == nil, query["grain"] != "15m" else { return nil }
        if let year = query["year"] {
            guard metric == "workout" || metrics.first(where: { $0.key == metric })?.kind == "reading" else { return nil }
            return DeviceDetailPayload(preview: self, metric: metric, from: "\(year)-01-01", to: "\(year)-12-31")
        }
        guard let from = query["from"], let to = query["to"] else { return nil }
        return DeviceDetailPayload(preview: self, metric: metric, from: from, to: to)
    }

    var recordedKeys: Set<String> {
        var keys = Set(metrics.compactMap { $0.latest == nil ? nil : $0.key })
        if !recentWorkouts.isEmpty { keys.insert("workout") }
        return keys
    }
}

nonisolated struct DeviceCoverageItem: Decodable, Equatable, Identifiable, Sendable {
    var id: String { sourceId }
    let sourceId: String
    let name: String
    let system: String
    let syncedAt: String?
    let allowedFrom: String?
    let historyFrom: String?
    let backfillDone: Bool?
    let status: String?
}

nonisolated struct DeviceBucketItem: Decodable, Equatable, Identifiable, Sendable {
    var id: String { "\(startedAt):\(sourceId)" }
    let date: String
    let sourceId: String
    let startedAt: String
    let endedAt: String
    let tzOffsetMin: Int
    let sum: Double?
    let mean: Double?
    let min: Double?
    let max: Double?
    let sampleCount: Int?
}

nonisolated struct DeviceMonthBucketItem: Decodable, Equatable, Identifiable, Sendable {
    var id: String { month }
    let month: String
    let count: Int
    let valueCount: Int?
    let value2Count: Int?
    let sum: Double?
    let mean: Double?
    let mean2: Double?
    let min: Double?
    let max: Double?
}

nonisolated struct DeviceSleepEpisodeItem: Decodable, Equatable, Identifiable, Sendable {
    var id: String { "\(kind):\(startedAt):\(producerId)" }
    let kind: String
    let startedAt: String
    let endedAt: String
    let producer: String
    let producerId: String
    let sourceId: String?
    let asleepMin: Double
    let deepMin: Double?
    let coreMin: Double?
    let remMin: Double?
    let awakeMin: Double
    let unspecifiedMin: Double
}

nonisolated struct DeviceNightItem: Decodable, Equatable, Identifiable, Sendable {
    var id: String { date }
    let date: String
    let mainMin: Double
    let napMin: Double
    let totalMin: Double
    let episodes: [DeviceSleepEpisodeItem]
}

nonisolated struct DeviceReadingItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let startedAt: String
    let endedAt: String
    let tzOffsetMin: Int
    let sourceId: String
    let producer: String
    let producerId: String
    let device: String?
    let details: [String: JSONValue]?
    let value: Double?
    let value2: Double?
    let label: String?
}

nonisolated struct DeviceDetailPayload: Decodable, Equatable, Sendable {
    let metric: String
    let kind: String
    let grain: String?
    let reportingZone: String
    let coverage: [DeviceCoverageItem]
    let from: String?
    let to: String?
    let unit: String?
    let next: String?
    let buckets: [DeviceBucketItem]
    let nights: [DeviceNightItem]
    let readings: [DeviceReadingItem]
    let workouts: [DeviceWorkoutItem]
    let monthly: [DeviceMonthBucketItem]

    // A preview is only the saved overview slice. It cannot supply annual statistics.
    let isPreview: Bool

    init?(preview overview: DeviceOverviewPayload, metric: String, from: String, to: String) {
        let item = overview.metrics.first { $0.key == metric }
        let range = from...to
        self.metric = metric
        self.from = from
        self.to = to
        isPreview = true
        reportingZone = overview.reportingZone
        coverage = []
        monthly = []
        nights = []
        next = nil
        unit = item?.unit
        grain = item?.kind == "summary" ? "day" : nil
        if metric == "workout" {
            kind = "workout"
            workouts = overview.recentWorkouts.filter { range.contains(SignalCatalogItem.localDatePart($0.startedAt)) }
            guard !workouts.isEmpty else { return nil }
            readings = []
            buckets = []
        } else if let item, item.kind == "reading", let latest = item.latest, range.contains(latest.date) {
            kind = "reading"
            let at = latest.observedAt ?? latest.date
            readings = [DeviceReadingItem(id: at, startedAt: at, endedAt: at, tzOffsetMin: 0,
                sourceId: latest.sourceId ?? "", producer: latest.producer ?? "", producerId: latest.producerId ?? "",
                device: nil, details: nil, value: latest.value, value2: latest.value2, label: latest.label)]
            workouts = []
            buckets = []
        } else if let item, item.kind == "summary" {
            kind = "summary"
            var days = (item.days ?? []).filter { range.contains($0.date) && $0.value != nil }
            if let latest = item.latest, range.contains(latest.date), latest.value != nil,
               !days.contains(where: { $0.date == latest.date }) {
                days.append(DeviceOverviewDay(date: latest.date, value: latest.value))
            }
            guard !days.isEmpty else { return nil }
            let average = SignalCatalogItem.byKey(metric)?.usesLineChart == true
            buckets = days.map { day in
                DeviceBucketItem(date: day.date, sourceId: "", startedAt: day.date, endedAt: day.date,
                    tzOffsetMin: 0, sum: average ? nil : day.value, mean: average ? day.value : nil,
                    min: nil, max: nil, sampleCount: nil)
            }
            readings = []
            workouts = []
        } else {
            return nil
        }
    }

    private enum CodingKeys: String, CodingKey {
        case metric, kind, grain, reportingZone, coverage, from, to, unit, next, items, monthly
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        isPreview = false
        metric = try c.decode(String.self, forKey: .metric)
        kind = try c.decode(String.self, forKey: .kind)
        grain = try c.decodeIfPresent(String.self, forKey: .grain)
        reportingZone = try c.decode(String.self, forKey: .reportingZone)
        coverage = try c.decodeIfPresent([DeviceCoverageItem].self, forKey: .coverage) ?? []
        from = try c.decodeIfPresent(String.self, forKey: .from)
        to = try c.decodeIfPresent(String.self, forKey: .to)
        unit = try c.decodeIfPresent(String.self, forKey: .unit)
        next = try c.decodeIfPresent(String.self, forKey: .next)
        monthly = try c.decodeIfPresent([DeviceMonthBucketItem].self, forKey: .monthly) ?? []
        switch kind {
        case "summary":
            buckets = try c.decode([DeviceBucketItem].self, forKey: .items)
            nights = []
            readings = []
            workouts = []
        case "sleep":
            buckets = []
            nights = try c.decode([DeviceNightItem].self, forKey: .items)
            readings = []
            workouts = []
        case "reading":
            buckets = []
            nights = []
            readings = try c.decode([DeviceReadingItem].self, forKey: .items)
            workouts = []
        case "workout":
            buckets = []
            nights = []
            readings = []
            workouts = try c.decode([DeviceWorkoutItem].self, forKey: .items)
        default:
            buckets = []
            nights = []
            readings = []
            workouts = []
        }
    }
}

// MARK: - Recorded signals in My Health

nonisolated struct SignalSection: Identifiable {
    var id: String { title }
    let title: String
    let keys: [String]

    static func recorded(_ keys: Set<String>) -> [Self] {
        let activity = ["sleep", "steps", "active_energy", "workout", "exercise_minutes",
                        "distance_walking_running", "flights_climbed"].filter(keys.contains)
        let heart = ["resting_heart_rate", "heart_rate", "walking_heart_rate_average", "hrv_sdnn",
                     "vo2_max", "ecg", "afib_burden", "high_heart_rate_alert", "low_heart_rate_alert",
                     "irregular_rhythm_alert", "hypertension_alert", "blood_pressure", "spo2",
                     "respiratory_rate", "wrist_temperature"].filter(keys.contains)
        let body = ["weight", "body_fat"].filter(keys.contains)
        let metabolic = ["blood_glucose"].filter(keys.contains)
        let title = body.isEmpty ? "Metabolic" : metabolic.isEmpty ? "Body" : "Body & Metabolic"
        return [Self(title: "Activity & Sleep", keys: activity),
                Self(title: "Heart & Vitals", keys: heart),
                Self(title: title, keys: body + metabolic)].filter { !$0.keys.isEmpty }
    }
}

nonisolated struct SignalCatalogItem: Equatable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let title: String
    let shortTitle: String
    let subtitle: String
    let kind: String // "summary" | "sleep" | "reading" | "workout"
    let supports15m: Bool
    let usesLineChart: Bool
    let symbol: String
    let chartColorIndex: Int
    let keywords: [String]

    static let all: [SignalCatalogItem] = [
        // 1. Sleep (2)
        SignalCatalogItem(key: "sleep", title: "Sleep", shortTitle: "Sleep", subtitle: "Main sleep, naps & stages", kind: "sleep", supports15m: false, usesLineChart: false, symbol: "moon.fill", chartColorIndex: 0, keywords: ["sleep", "nap", "rem", "deep", "core"]),
        SignalCatalogItem(key: "wrist_temperature", title: "Sleeping wrist temperature", shortTitle: "Wrist temp", subtitle: "Overnight wrist temperature", kind: "summary", supports15m: false, usesLineChart: true, symbol: "thermometer.medium", chartColorIndex: 0, keywords: ["wrist temperature", "temperature", "temp"]),
        // 2. Activity (6)
        SignalCatalogItem(key: "steps", title: "Steps", shortTitle: "Steps", subtitle: "Daily & 15-minute totals", kind: "summary", supports15m: true, usesLineChart: false, symbol: "figure.walk", chartColorIndex: 1, keywords: ["steps", "walking", "pedometer"]),
        SignalCatalogItem(key: "active_energy", title: "Active energy", shortTitle: "Active Energy", subtitle: "Active calories & 15-minute totals", kind: "summary", supports15m: true, usesLineChart: false, symbol: "flame.fill", chartColorIndex: 4, keywords: ["active energy", "calories", "kcal", "burn"]),
        SignalCatalogItem(key: "exercise_minutes", title: "Exercise minutes", shortTitle: "Exercise", subtitle: "Daily exercise minutes", kind: "summary", supports15m: false, usesLineChart: false, symbol: "figure.run.circle.fill", chartColorIndex: 1, keywords: ["exercise", "exercise minutes", "activity"]),
        SignalCatalogItem(key: "distance_walking_running", title: "Walking & running distance", shortTitle: "Distance", subtitle: "Daily walking & running distance", kind: "summary", supports15m: false, usesLineChart: false, symbol: "map.fill", chartColorIndex: 1, keywords: ["distance", "walking", "running", "km"]),
        SignalCatalogItem(key: "flights_climbed", title: "Flights climbed", shortTitle: "Flights", subtitle: "Daily flights of stairs", kind: "summary", supports15m: false, usesLineChart: false, symbol: "figure.stairs", chartColorIndex: 1, keywords: ["flights", "stairs", "climbed"]),
        SignalCatalogItem(key: "vo2_max", title: "Cardio fitness (VO₂ max)", shortTitle: "VO₂ max", subtitle: "Estimated aerobic fitness", kind: "summary", supports15m: false, usesLineChart: true, symbol: "lungs.fill", chartColorIndex: 3, keywords: ["vo2", "vo2 max", "cardio fitness", "aerobic"]),
        // 3. Heart (9)
        SignalCatalogItem(key: "resting_heart_rate", title: "Resting heart rate", shortTitle: "Resting HR", subtitle: "Daily resting heart rate", kind: "summary", supports15m: false, usesLineChart: true, symbol: "heart.fill", chartColorIndex: 2, keywords: ["resting hr", "resting heart rate", "rhr", "pulse"]),
        SignalCatalogItem(key: "heart_rate", title: "Heart rate", shortTitle: "Heart rate", subtitle: "Daily & 15-minute intervals", kind: "summary", supports15m: true, usesLineChart: true, symbol: "waveform.path.ecg", chartColorIndex: 2, keywords: ["heart rate", "hr", "pulse", "bpm"]),
        SignalCatalogItem(key: "walking_heart_rate_average", title: "Walking heart rate average", shortTitle: "Walking HR", subtitle: "Average heart rate while walking", kind: "summary", supports15m: false, usesLineChart: true, symbol: "figure.walk.motion", chartColorIndex: 2, keywords: ["walking hr", "walking heart rate"]),
        SignalCatalogItem(key: "hrv_sdnn", title: "Heart rate variability", shortTitle: "HRV", subtitle: "Daily HRV (SDNN) average", kind: "summary", supports15m: false, usesLineChart: true, symbol: "waveform.path.ecg.rectangle", chartColorIndex: 3, keywords: ["hrv", "sdnn", "heart rate variability"]),
        SignalCatalogItem(key: "ecg", title: "ECG", shortTitle: "ECG", subtitle: "Recorded ECG classifications", kind: "reading", supports15m: false, usesLineChart: true, symbol: "waveform.path.ecg", chartColorIndex: 2, keywords: ["ecg", "ekg", "electrocardiogram", "sinus rhythm"]),
        SignalCatalogItem(key: "afib_burden", title: "AFib burden", shortTitle: "AFib burden", subtitle: "Atrial fibrillation history", kind: "reading", supports15m: false, usesLineChart: true, symbol: "heart.text.square.fill", chartColorIndex: 2, keywords: ["afib", "afib burden", "atrial fibrillation"]),
        SignalCatalogItem(key: "high_heart_rate_alert", title: "High heart rate alerts", shortTitle: "High HR alerts", subtitle: "High heart rate notifications", kind: "reading", supports15m: false, usesLineChart: true, symbol: "bell.badge.fill", chartColorIndex: 2, keywords: ["high hr", "high heart rate", "alert"]),
        SignalCatalogItem(key: "low_heart_rate_alert", title: "Low heart rate alerts", shortTitle: "Low HR alerts", subtitle: "Low heart rate notifications", kind: "reading", supports15m: false, usesLineChart: true, symbol: "bell.fill", chartColorIndex: 2, keywords: ["low hr", "low heart rate", "alert"]),
        SignalCatalogItem(key: "irregular_rhythm_alert", title: "Irregular rhythm alerts", shortTitle: "Irregular rhythm", subtitle: "Irregular rhythm notifications", kind: "reading", supports15m: false, usesLineChart: true, symbol: "exclamationmark.triangle.fill", chartColorIndex: 2, keywords: ["irregular rhythm", "rhythm alert", "arrhythmia"]),
        // 4. Vitals & Breathing (4)
        SignalCatalogItem(key: "blood_pressure", title: "Blood pressure", shortTitle: "Blood pressure", subtitle: "Synced systolic & diastolic readings", kind: "reading", supports15m: false, usesLineChart: true, symbol: "drop.circle.fill", chartColorIndex: 5, keywords: ["blood pressure", "bp", "systolic", "diastolic", "cuff"]),
        SignalCatalogItem(key: "spo2", title: "Blood oxygen", shortTitle: "Blood oxygen", subtitle: "Daily SpO₂ average", kind: "summary", supports15m: false, usesLineChart: true, symbol: "lungs.fill", chartColorIndex: 0, keywords: ["spo2", "blood oxygen", "oxygen", "o2", "saturation"]),
        SignalCatalogItem(key: "respiratory_rate", title: "Respiratory rate", shortTitle: "Respiratory rate", subtitle: "Breaths per minute", kind: "summary", supports15m: false, usesLineChart: true, symbol: "wind", chartColorIndex: 0, keywords: ["respiratory", "respiratory rate", "breathing", "breaths"]),
        SignalCatalogItem(key: "hypertension_alert", title: "Hypertension alerts", shortTitle: "Hypertension alerts", subtitle: "Hypertension notifications", kind: "reading", supports15m: false, usesLineChart: true, symbol: "bell.badge.fill", chartColorIndex: 5, keywords: ["hypertension", "blood pressure alert", "high bp"]),
        // 5. Body (2)
        SignalCatalogItem(key: "weight", title: "Body weight", shortTitle: "Weight", subtitle: "Synced weight readings", kind: "reading", supports15m: false, usesLineChart: true, symbol: "scalemass.fill", chartColorIndex: 3, keywords: ["weight", "body weight", "scale", "kg"]),
        SignalCatalogItem(key: "body_fat", title: "Body fat", shortTitle: "Body fat", subtitle: "Synced body fat percentage", kind: "reading", supports15m: false, usesLineChart: true, symbol: "figure.stand", chartColorIndex: 3, keywords: ["body fat", "fat percentage"]),
        // 6. Metabolic (1)
        SignalCatalogItem(key: "blood_glucose", title: "Blood glucose", shortTitle: "Blood glucose", subtitle: "Synced glucose & meal context", kind: "reading", supports15m: false, usesLineChart: true, symbol: "drop.fill", chartColorIndex: 4, keywords: ["glucose", "blood glucose", "blood sugar", "cgm", "sugar"]),
        // Workouts
        SignalCatalogItem(key: "workout", title: "Workouts", shortTitle: "Workouts", subtitle: "Synced exercise sessions", kind: "workout", supports15m: false, usesLineChart: false, symbol: "figure.run", chartColorIndex: 3, keywords: ["workout", "workouts", "running", "cycling", "swimming", "strength", "yoga"]),
    ]

    static let byKeyMap: [String: SignalCatalogItem] = Dictionary(uniqueKeysWithValues: all.map { ($0.key, $0) })

    static func byKey(_ key: String) -> SignalCatalogItem? {
        byKeyMap[key]
    }

    static func formatSystem(_ system: String) -> String {
        switch system {
        case "apple_health": "Apple Health"
        default: system.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func formatEventLabel(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "" }
        switch raw {
        case "sinus_rhythm": return "Sinus rhythm"
        case "atrial_fibrillation": return "Atrial fibrillation"
        case "inconclusive_low_hr", "inconclusive_low_heart_rate": return "Inconclusive (low HR)"
        case "inconclusive_high_hr", "inconclusive_high_heart_rate": return "Inconclusive (high HR)"
        case "inconclusive_poor_reading": return "Poor reading"
        case "inconclusive_other": return "Inconclusive"
        case "preprandial": return "Before meal"
        case "postprandial": return "After meal"
        case "fasting": return "Fasting"
        case "high_heart_rate": return "High heart rate"
        case "low_heart_rate": return "Low heart rate"
        case "irregular_rhythm": return "Irregular rhythm"
        case "hypertension": return "Hypertension"
        default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func formatWorkoutActivity(_ raw: String) -> String {
        raw.replacingOccurrences(of: "_", with: " ").capitalized
    }

    /// Maximum safe magnitude for converting a finite `Double` to `Int` without trapping.
    private static let maxSafeIntDouble = Double(Int.max / 2)

    /// Safely rounds a finite `Double` to `Int`, returning `nil` on NaN, infinity, or overflow magnitudes.
    static func safeRoundedInt(_ value: Double) -> Int? {
        guard value.isFinite else { return nil }
        let rounded = value.rounded()
        guard rounded.isFinite, abs(rounded) < maxSafeIntDouble else { return nil }
        return Int(rounded)
    }

    /// Formats a rounded whole number safely, returning `nil` for non-finite or extreme values.
    static func formatWhole(_ value: Double, grouped: Bool = false) -> String? {
        guard let n = safeRoundedInt(value) else { return nil }
        return grouped ? n.formatted() : String(n)
    }

    /// Formats a finite decimal value safely, returning `nil` for non-finite or extreme values.
    static func formatDecimal(_ value: Double, decimals: Int = 1) -> String? {
        guard value.isFinite, abs(value) < maxSafeIntDouble else { return nil }
        return String(format: "%.\(decimals)f", value)
    }

    static func formatValue(key: String, value: Double?, value2: Double? = nil, label: String? = nil, compact: Bool = false) -> String {
        if key == "sleep" {
            guard let value, let rounded = safeRoundedInt(value), rounded >= 0 else { return "–" }
            return String(format: "%dh %02dm", rounded / 60, rounded % 60)
        }
        if key == "blood_pressure" {
            guard let value, let sys = safeRoundedInt(value) else { return "–" }
            if let value2, let dia = safeRoundedInt(value2) {
                return "\(sys)/\(dia)" + (compact ? "" : " mmHg")
            }
            return "\(sys)" + (compact ? "" : " mmHg")
        }
        if key == "ecg" {
            let cls = formatEventLabel(label)
            if let value, let bpm = formatWhole(value) {
                let text = "\(bpm) bpm"
                return cls.isEmpty ? text : "\(cls) · \(text)"
            }
            return cls.isEmpty ? "Recorded" : cls
        }
        if key == "high_heart_rate_alert" || key == "low_heart_rate_alert" {
            if let value, let bpm = formatWhole(value) {
                let op = key == "high_heart_rate_alert" ? ">" : "<"
                return "\(op) \(bpm) bpm threshold"
            }
            let text = formatEventLabel(label)
            if !text.isEmpty { return text }
            return key == "high_heart_rate_alert" ? "High heart rate" : "Low heart rate"
        }
        if key == "irregular_rhythm_alert" || key == "hypertension_alert" {
            if let value, let bpm = formatWhole(value) { return "\(bpm) bpm" }
            let text = formatEventLabel(label)
            return text.isEmpty ? "Recorded" : text
        }
        guard let value, value.isFinite else { return "–" }
        switch key {
        case "steps":
            return formatWhole(value, grouped: true) ?? "–"
        case "active_energy":
            return formatWhole(value, grouped: true).map { "\($0) kcal" } ?? "–"
        case "exercise_minutes":
            return formatWhole(value).map { "\($0) min" } ?? "–"
        case "flights_climbed":
            guard let n = safeRoundedInt(value) else { return "–" }
            return "\(n) \(n == 1 ? "flight" : "flights")"
        case "distance_walking_running":
            if value >= 1000 {
                return formatDecimal(value / 1000.0, decimals: 2).map { "\($0) km" } ?? "–"
            }
            return formatWhole(value).map { "\($0) m" } ?? "–"
        case "heart_rate", "resting_heart_rate", "walking_heart_rate_average":
            return formatWhole(value).map { "\($0) bpm" } ?? "–"
        case "hrv_sdnn":
            return formatWhole(value).map { "\($0) ms" } ?? "–"
        case "spo2":
            return formatWhole(value).map { "\($0)%" } ?? "–"
        case "respiratory_rate":
            return formatDecimal(value).map { "\($0) /min" } ?? "–"
        case "vo2_max":
            return formatDecimal(value).map { "\($0) mL/kg/min" } ?? "–"
        case "wrist_temperature":
            return formatDecimal(value).map { "\($0) °C" } ?? "–"
        case "weight":
            return formatDecimal(value).map { "\($0) kg" } ?? "–"
        case "body_fat", "afib_burden":
            return formatDecimal(value).map { "\($0)%" } ?? "–"
        case "blood_glucose":
            return formatWhole(value).map { "\($0) mg/dL" } ?? "–"
        default:
            return formatDecimal(value) ?? "–"
        }
    }

    /// Splits a reading into its hero value, secondary unit, and optional event detail
    /// so all 25 Focus signal tiles share identical typography (`24 pt bold` + `12.5 pt semibold`)
    /// while preserving full clinical qualifiers for ECG and heart-rate alert thresholds.
    static func formatReadingParts(
        key: String,
        value: Double?,
        value2: Double? = nil,
        label: String? = nil
    ) -> (value: String, unit: String, detail: String?) {
        if key == "workout" {
            let text = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !text.isEmpty else { return ("Recorded", "", nil) }
            let pieces = text.components(separatedBy: " · ")
            if pieces.count >= 2 {
                return (pieces[0], pieces.dropFirst().joined(separator: " · "), nil)
            }
            return (text, "", nil)
        }
        if key == "sleep" {
            guard let value, let rounded = safeRoundedInt(value), rounded >= 0 else { return ("–", "", nil) }
            return (String(format: "%dh %02dm", rounded / 60, rounded % 60), "", nil)
        }
        if key == "blood_pressure" {
            guard let value, let sys = safeRoundedInt(value) else { return ("–", "", nil) }
            if let value2, let dia = safeRoundedInt(value2) {
                return ("\(sys)/\(dia)", "mmHg", nil)
            }
            return ("\(sys)", "mmHg", nil)
        }
        if key == "ecg" {
            let cls = formatEventLabel(label)
            if let value, let bpm = formatWhole(value) {
                return cls.isEmpty ? (bpm, "bpm", nil) : (bpm, "bpm", cls)
            }
            switch label {
            case "inconclusive_low_hr", "inconclusive_low_heart_rate":
                return ("Low HR", "", "Inconclusive")
            case "inconclusive_high_hr", "inconclusive_high_heart_rate":
                return ("High HR", "", "Inconclusive")
            default:
                return (cls.isEmpty ? "Recorded" : cls, "", nil)
            }
        }
        if key == "high_heart_rate_alert" || key == "low_heart_rate_alert" {
            if let value, let bpm = formatWhole(value) {
                let op = key == "high_heart_rate_alert" ? ">" : "<"
                return ("\(op) \(bpm)", "bpm threshold", nil)
            }
            let text = formatEventLabel(label)
            if !text.isEmpty { return (text, "", nil) }
            return (key == "high_heart_rate_alert" ? "High heart rate" : "Low heart rate", "", nil)
        }
        if key == "irregular_rhythm_alert" || key == "hypertension_alert" {
            if let value, let bpm = formatWhole(value) { return (bpm, "bpm", nil) }
            let text = formatEventLabel(label)
            return (text.isEmpty ? "Recorded" : text, "", nil)
        }
        guard let value, value.isFinite else { return ("–", "", nil) }
        switch key {
        case "steps":
            return (formatWhole(value, grouped: true) ?? "–", "", nil)
        case "active_energy":
            return (formatWhole(value, grouped: true) ?? "–", "kcal", nil)
        case "exercise_minutes":
            return (formatWhole(value) ?? "–", "min", nil)
        case "flights_climbed":
            guard let n = safeRoundedInt(value) else { return ("–", "", nil) }
            return ("\(n)", n == 1 ? "flight" : "flights", nil)
        case "distance_walking_running":
            if value >= 1000 {
                return (formatDecimal(value / 1000.0, decimals: 2) ?? "–", "km", nil)
            }
            return (formatWhole(value) ?? "–", "m", nil)
        case "heart_rate", "resting_heart_rate", "walking_heart_rate_average":
            return (formatWhole(value) ?? "–", "bpm", nil)
        case "hrv_sdnn":
            return (formatWhole(value) ?? "–", "ms", nil)
        case "spo2":
            return (formatWhole(value) ?? "–", "%", nil)
        case "respiratory_rate":
            return (formatDecimal(value) ?? "–", "/min", nil)
        case "vo2_max":
            return (formatDecimal(value) ?? "–", "mL/kg/min", nil)
        case "wrist_temperature":
            return (formatDecimal(value) ?? "–", "°C", nil)
        case "weight":
            return (formatDecimal(value) ?? "–", "kg", nil)
        case "body_fat", "afib_burden":
            return (formatDecimal(value) ?? "–", "%", nil)
        case "blood_glucose":
            return (formatWhole(value) ?? "–", "mg/dL", nil)
        default:
            return (formatDecimal(value) ?? "–", "", nil)
        }
    }

    static func readingContextTags(key: String, reading: DeviceReadingItem) -> [String] {
        var tags: [String] = []
        if key == "blood_glucose", let label = reading.label, !label.isEmpty {
            tags.append(formatEventLabel(label))
        }
        if case let .string(sym) = reading.details?["symptomsStatus"], !sym.isEmpty, sym != "none" {
            tags.append("Symptoms: \(formatEventLabel(sym))")
        }
        if case .bool(true) = reading.details?["userEntered"] {
            tags.append("Manual entry")
        }
        return tags
    }

    static func localClockTime(_ isoLocal: String) -> String {
        guard let tIdx = isoLocal.firstIndex(of: "T") else { return isoLocal }
        let afterT = isoLocal[isoLocal.index(after: tIdx)...]
        return String(afterT.prefix(5))
    }

    static func localDatePart(_ isoLocal: String) -> String {
        String(isoLocal.prefix(10))
    }

    /// Extracts the UTC offset suffix (e.g. `+05:30`, `-04:00`, or `+00:00` for `Z`) from the same ISO timestamp.
    static func localUtcOffset(_ isoLocal: String) -> String {
        if isoLocal.hasSuffix("Z") { return "+00:00" }
        guard let tIdx = isoLocal.firstIndex(of: "T") else { return "" }
        let timePart = isoLocal[isoLocal.index(after: tIdx)...]
        guard let signIdx = timePart.lastIndex(where: { $0 == "+" || $0 == "-" }) else { return "" }
        let offset = String(timePart[signIdx...])
        return offset.count == 6 ? offset : ""
    }

    static func formatOffset(_ minutes: Int) -> String {
        let sign = minutes >= 0 ? "+" : "-"
        let absMin = abs(minutes)
        return String(format: "%@%02d:%02d", sign, absMin / 60, absMin % 60)
    }

    static func formatActiveMinutes(_ minutes: Double) -> String {
        guard let rounded = safeRoundedInt(minutes) else { return "–" }
        let mins = max(1, rounded)
        if mins < 60 { return "\(mins)m" }
        let h = mins / 60
        let rem = mins % 60
        return rem == 0 ? "\(h)h" : "\(h)h \(rem)m"
    }
}

nonisolated enum FocusSize: String, CaseIterable, Sendable {
    case small = "compact", medium = "wide", large

    var title: String {
        switch self {
        case .small: "Small"
        case .medium: "Medium"
        case .large: "Large"
        }
    }

    var family: WidgetFamily {
        switch self {
        case .small: .systemSmall
        case .medium: .systemMedium
        case .large: .systemLarge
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

    var widgetId: String?
    var style: String?

    var id: String { widgetId.map { "widget:" + $0 } ?? metric ?? kind }
    var look: WidgetVisualStyle {
        if let style { return WidgetVisualStyle(rawValue: style) ?? .minimal }
        return kind == "widget" ? .visual : .minimal
    }

    var sizes: [FocusSize] {
        if let widgetKind { return FocusSize.allCases.filter { widgetKind.families.contains($0.family) } }
        return kind == "signal" ? [.small, .medium] : []
    }

    var focusSize: FocusSize { size.flatMap(FocusSize.init) ?? (kind == "signal" ? .small : .medium) }

    static func widget(_ subject: RufiWidgetKind) -> Self {
        switch subject {
        case .sleep: HomeBlock(kind: "signal", metric: "sleep", style: "visual")
        case .doses: HomeBlock(kind: "doses", style: "visual")
        case .morning, .signals: HomeBlock(kind: "widget", widgetId: subject.rawValue, style: "visual")
        }
    }

    var widgetKind: RufiWidgetKind? {
        switch id {
        case "widget:morning-brief": .morning
        case "widget:signals": .signals
        case "doses": .doses
        case "sleep": .sleep
        default: nil
        }
    }
    var compact: Bool { focusSize == .small }

    /// The cards drawn here, as tall as what they hold: Minimal at Medium.
    /// Other looks are the widgets' designs.
    var isOwnDoses: Bool { kind == "doses" && look == .minimal && focusSize == .medium }
    var isOwnSignals: Bool { widgetKind == .signals && look == .minimal && focusSize == .medium }
    var title: String {
        switch id {
        case "doses": "Today’s Doses"
        case "needs": "Needs you"
        case "upcoming": "Coming up"
        case "recent": "Recent saves"
        case "sleep": "Sleep"
        case "resting_heart_rate": "Resting HR"
        default: widgetKind?.title ?? widgetId ?? HealthMetricKey.displayName(for: id)
        }
    }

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

    /// Keep implicit defaults and legacy values until that setting actually changes.
    func setting(_ block: HomeBlock, size: FocusSize, look: WidgetVisualStyle) -> Self {
        var result = self
        if let index = blocks.firstIndex(where: { $0.id == block.id }) {
            if blocks[index].focusSize != size { result.blocks[index].size = size.rawValue }
            if block.widgetKind != nil, blocks[index].look != look { result.blocks[index].style = look.rawValue }
        } else {
            var added = block
            if !block.sizes.isEmpty { added.size = size.rawValue }
            if block.widgetKind != nil { added.style = look.rawValue }
            result.blocks.append(added)
        }
        return result
    }

    /// Conditional cards keep their positions until they have something to show.
    func reordering(_ visible: [HomeBlock]) -> Self {
        let keys = Set(visible.map(\.id))
        var next = visible.makeIterator()
        var result = self
        for index in blocks.indices where keys.contains(blocks[index].id) {
            if let block = next.next() { result.blocks[index] = block }
        }
        return result
    }
}

extension HomeLayout {
    /// The Sleep and Steps cards Focus starts with, as one Signals card in
    /// the first one's place. A signal the person added themselves stays its
    /// own card.
    nonisolated var withOneSignalsCard: HomeLayout {
        let started = blocks.indices.filter {
            ["sleep", "steps"].contains(blocks[$0].metric) && blocks[$0].kind == "signal" && blocks[$0].when == "available"
                && blocks[$0].compact && blocks[$0].look == .minimal
        }
        guard started.count == 2, !blocks.contains(where: { $0.widgetKind == .signals }) else { return self }
        var layout = self
        layout.blocks[started[0]] = HomeBlock(kind: "widget", widgetId: "signals", style: "minimal")
        layout.blocks.remove(at: started[1])
        return layout
    }
}

nonisolated struct HomeLayoutState: Codable, Equatable, Sendable {
    let revision: Int
    var layout: HomeLayout
    let isDefault: Bool
    let canUndo: Bool
}

nonisolated struct HomeLayoutProposal: Codable, Hashable, Sendable {
    struct Diff: Codable, Hashable, Sendable {
        let added, removed, moved, resized, visibilityChanged: [HomeBlock]

        var styleChanged: [HomeBlock]?

        func changes(for block: HomeBlock) -> [String] {
            [("Added", added), ("Removed", removed), ("Moved", moved), ("Resized", resized),
             ("Visibility", visibilityChanged), ("Look", styleChanged ?? [])].compactMap { label, blocks in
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
        let latest: Sample?
        let days: [Sample]?
    }

    let today: String
    let metrics: [Metric]
    let recentWorkouts: [DeviceWorkoutItem]?

    func sample(_ key: String, preview: Bool = false) -> Sample? {
        if key == "workout" {
            guard let workout = recentWorkouts?.first(where: {
                preview || SignalCatalogItem.localDatePart($0.startedAt) == today
            }) else { return nil }
            let duration = SignalCatalogItem.formatActiveMinutes(workout.activeMin)
            let activity = SignalCatalogItem.formatWorkoutActivity(workout.activity)
            return Sample(date: SignalCatalogItem.localDatePart(workout.startedAt),
                          value: nil, value2: nil, label: "\(duration) · \(activity)")
        }
        guard let metric = metrics.first(where: { $0.key == key }) else { return nil }
        if preview {
            if let daily = metric.days?.last(where: { $0.value != nil }),
               daily.date >= (metric.latest?.date ?? "") { return daily }
            return metric.latest
        }
        if let days = metric.days { return days.first { $0.date == today && $0.value != nil } }
        return metric.latest?.date == today ? metric.latest : nil
    }
}
