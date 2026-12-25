import Foundation

/// The pages the iPhone draws itself, by their address on the Mac. The
/// addresses are the Mac's, so a link in a reply opens the same page; any
/// unknown or Mac-only address resolves to `.missing` instead of a web view.
nonisolated enum NativePage: Hashable, Sendable {
    /// The chat with Rufi.
    case chat
    case overview
    /// My Health hub (Records + Signals; also handles legacy `/browse`).
    case browse
    /// Synced device signals history & workouts.
    case signals
    /// One synced signal or Workouts detail page (`/people/:personId/signals/:metric`).
    case signalDetail(String, sourceId: String?, producerId: String?)
    /// One core daily/week/month synced metric detail page (`/people/:personId/metrics/:metric`).
    case metricDetail(HealthBentoMetric, grain: HealthPeriod, day: String, week: String, month: String)
    /// Apple Health sync & status page.
    case health
    /// Settings / This iPhone root view (and legacy `/profile` route).
    case profile
    /// Reminders permissions & unsent dose log status pushed under Settings.
    case reminders
    /// A record page: its kind's rows.
    case list(String)
    case procedures
    /// Lab results: each test once, by section.
    case labResults
    /// A test's page: its values.
    case test(String)
    /// A vital: its key, its test's id, or one of its values.
    case vital(String)
    /// A health thread: a test followed, with what goes with it.
    case thread(String)
    /// A visit's page: the doctor's words and what was saved from it.
    case visit(String)
    /// One row opened: what it is, its sources and its history.
    case row(kind: String, id: String)
    case followUps
    case documents
    /// A document's page: its pages, what was read from them; open on the one
    /// a record cites, by its position.
    case document(String, page: Int?)
    /// Visit briefs newest-first list.
    case briefs
    /// A visit brief's page: provenance, Markdown body, Copy, View PDF and Sources.
    case brief(String)
    /// An unknown, removed, or Mac-only address.
    case missing

    /// These pages show their own sync time or range-specific offline state.
    var usesReachPill: Bool {
        switch self {
        case .overview, .browse, .metricDetail, .signalDetail: false
        default: true
        }
    }

    /// The record pages drawn here.
    static let kinds: Set<String> = [
        "lab_result", "measurement", "medicine_use", "visit", "condition", "allergy", "symptom", "care_event",
    ]

    /// The native page at `path` for `person`, or `nil` when `path` is not a
    /// supported page for `person` (another person's, Mac-only, or unknown).
    static func of(_ path: String, person: String) -> NativePage? {
        guard let components = URLComponents(string: path) else { return nil }
        let query = { (name: String) in components.queryItems?.first { $0.name == name }?.value }
        let opened = query("open").flatMap { $0.isEmpty ? nil : $0 }
        if components.path == "/" { return .overview }
        let at = "/people/\(person)/"
        guard components.path.hasPrefix(at) else { return nil }
        let rest = components.path.dropFirst(at.count).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        switch (rest.first, rest.count) {
        case ("chat", 1):
            return .chat
        case ("health", 1), ("browse", 1):
            return .browse
        case ("signals", 1):
            return .signals
        case ("signals", 2) where SignalCatalogItem.byKey(rest[1]) != nil:
            let sourceFilter = query("source").flatMap { $0.isEmpty ? nil : $0 }
                ?? query("sourceId").flatMap { $0.isEmpty ? nil : $0 }
            let producerFilter = query("producer").flatMap { $0.isEmpty ? nil : $0 }
            if sourceFilter == nil, producerFilter == nil,
               let metric = HealthBentoMetric.allCases.first(where: { $0.deviceMetricKey == rest[1] }) {
                return .metricDetail(metric, grain: .day, day: "", week: "", month: "")
            }
            return .signalDetail(rest[1], sourceId: sourceFilter, producerId: producerFilter)
        case ("metrics", 2):
            guard let metric = HealthBentoMetric(rawValue: rest[1]) else { return nil }
            let grain = query("grain").flatMap(HealthPeriod.init(rawValue:)) ?? .day
            return .metricDetail(
                metric,
                grain: grain,
                day: query("day") ?? "",
                week: query("week") ?? "",
                month: query("month") ?? ""
            )
        case ("apple-health", 1):
            return .health
        case ("profile", 1):
            return .profile
        case ("reminders", 1):
            return .reminders
        case ("conversations", 2) where !rest[1].isEmpty:
            return .chat
        case ("briefs", 1):
            return .briefs
        case ("briefs", 2) where !rest[1].isEmpty:
            return .brief(rest[1])
        case ("follow-ups", 1):
            return opened.map { .row(kind: "follow_up", id: $0) } ?? .followUps
        case ("documents", 1):
            return .documents
        case ("documents", 2) where !rest[1].isEmpty:
            return .document(rest[1], page: query("page").flatMap(Int.init))
        case ("tests", 2) where !rest[1].isEmpty:
            return opened.map { .row(kind: "result", id: $0) } ?? .test(rest[1])
        // The threads are on My Health; the Mac has no list of them either.
        case ("threads", 2) where !rest[1].isEmpty:
            return .thread(rest[1])
        case ("visits", 2) where !rest[1].isEmpty:
            return .visit(rest[1])
        case ("record", 2) where rest[1] == "result":
            return opened.map { .row(kind: "result", id: $0) } ?? .labResults
        case ("record", 2) where kinds.contains(rest[1]):
            let page = rest[1]
            if page == "care_event", opened == nil, query("type") == "procedure" { return .procedures }
            guard let opened else { return page == "lab_result" ? .labResults : .list(page) }
            if page == "measurement", query("kind") == nil { return .vital(opened) }
            if page == "visit" { return .visit(opened) }
            // A row whose kind isn't its page's says so: a result, "No known allergies".
            return .row(kind: query("kind") ?? (page == "lab_result" || page == "measurement" ? "result" : page), id: opened)
        default:
            return nil
        }
    }
}
