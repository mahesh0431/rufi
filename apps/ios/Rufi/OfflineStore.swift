import Foundation
import Synchronization

/// One complete answer per file. The two rolling windows keep the dates they
/// cover inside the file, so a change of day doesn't strand yesterday's data.
nonisolated enum OfflinePage: String, CaseIterable, Sendable {
    case overview, today, home = "home-layout", medicines = "record/medicine_use"
    case history = "health-history", device = "device-data"
    case measurements = "record/measurement", visits = "record/visit", conditions = "record/condition"
    case allergies = "record/allergy", symptoms = "record/symptom", care = "record/care_event"
    case labs = "lab-results", vitals, threads, followUps = "follow-ups", documents, briefs, doses

    case sleep = "device-data/sleep", steps = "device-data/steps"
    case energy = "device-data/active_energy", pulse = "device-data/heart_rate"

    var metric: HealthBentoMetric? {
        HealthBentoMetric.allCases.first { $0.graphPage == self }
    }

    static let priority: [Self] = [.overview, .today, .home, .medicines, .history, .device]
    static let clinical = Set(allCases.filter { $0.rawValue.hasPrefix("record/") } + [.labs, .vitals, .threads, .followUps, .briefs])

    struct Device: Sendable {
        let overview: DeviceOverviewPayload
        let focus: FocusSignals
    }

    struct Snapshot: Sendable {
        let value: any Sendable
        var at: Date
        var payloads: [Door.Payload]
        var parts: [RecordPage]
        let index: OfflineIndex
        let revision = UUID()

        init(value: any Sendable, at: Date, payloads: [Door.Payload] = [], parts: [RecordPage] = []) {
            self.value = value
            self.at = at
            self.payloads = payloads
            self.parts = parts
            index = OfflineIndex(value)
        }
    }

    func restore(_ data: Data, at: Date) throws -> Snapshot {
        // Earlier saves and the locally assembled Today and dose files are JSON.
        guard data.starts(with: "bplist".utf8) else { return try decode(data, at: at) }
        let payloads = try PropertyListDecoder().decode([Door.Payload].self, from: data)
        guard let first = payloads.first else { throw Door.Problem.mismatch }
        if rawValue.hasPrefix("record/") {
            let parts = try payloads.map { try JSONDecoder().decode(RecordPage.self, from: $0.data) }
            return Snapshot(value: RecordPage(groups: parts.flatMap(\.groups), next: nil), at: at,
                            payloads: payloads, parts: parts)
        }
        var snapshot = try decode(first.data, at: at)
        snapshot.payloads = payloads
        return snapshot
    }

    func decode(_ data: Data, at: Date) throws -> Snapshot {
        let decoder = JSONDecoder()
        if let metric { return Snapshot(value: try DayGraph(data, metric: metric), at: at) }
        let value: any Sendable = switch self {
        case .overview: try decoder.decode(OverviewRead.self, from: data).overview
        case .today: try decoder.decode(Today.self, from: data)
        case .home: try decoder.decode(HomeLayoutState.self, from: data)
        case .history: try decoder.decode(SyncedHistory.self, from: data).history()
        case .device: try Device(overview: decoder.decode(DeviceOverviewPayload.self, from: data),
                                 focus: decoder.decode(FocusSignals.self, from: data))
        case .labs: try decoder.decode(LabResults.self, from: data)
        case .vitals: try decoder.decode(Vitals.self, from: data)
        case .threads: try decoder.decode(ThreadList.self, from: data)
        case .followUps: try decoder.decode(FollowUps.self, from: data)
        case .documents: try decoder.decode(DocumentList.self, from: data)
        case .briefs: try decoder.decode(BriefList.self, from: data)
        case .doses: try decoder.decode(DoseHistory.self, from: data)
        default: try decoder.decode(RecordPage.self, from: data)
        }
        return Snapshot(value: value, at: at)
    }
}

/// All writes for a pairing are submitted in acceptance order on the main
/// actor. Clearing advances the generation under the same lock as replacement,
/// so even work still queued at unpair cannot recreate the directory.
nonisolated struct OfflineStore: Sendable {
    static let root = URL.applicationSupportDirectory.appending(path: "Offline")
    private static let generations = Mutex<[String: Int]>([:])
    private static let writer = DispatchQueue(label: "Rufi.Offline", qos: .utility)
    private let root: URL
    private let key: String
    let folder: URL
    private let generation: Int

    init(_ pairing: Pairing, root: URL = Self.root) {
        self.root = root
        let key = root.standardizedFileURL.path
        self.key = key
        // Escape separators as well as path components, including user-chosen IDs.
        let scope = [pairing.folder, pairing.person.id, pairing.app].map {
            $0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        }.joined(separator: "-")
        folder = root.appending(component: scope, directoryHint: .isDirectory)
        generation = Self.generations.withLock { $0[key, default: 0] }
    }

    func file(_ page: OfflinePage) -> URL {
        folder.appending(component: "v1-" + page.rawValue.replacingOccurrences(of: "/", with: "-") + ".json")
    }

    /// Never delete on a failed read. Protected files may be unavailable
    /// until the next unlock, at which point the shell fills the missing slots.
    @concurrent func load(_ pages: Set<OfflinePage>) async -> [OfflinePage: OfflinePage.Snapshot] {
        var answers: [OfflinePage: OfflinePage.Snapshot] = [:]
        for page in pages {
            let url = file(page)
            guard let date = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                  let data = try? Data(contentsOf: url) else { continue }
            answers[page] = try? page.restore(data, at: date)
        }
        return answers
    }

    @MainActor func save(_ data: Data?, for page: OfflinePage) async -> Bool {
        await save(data, to: file(page))
    }

    @MainActor private func save(_ data: Data?, to url: URL) async -> Bool {
        await withCheckedContinuation { done in
            Self.writer.async {
                let saved = Self.generations.withLock { generations in
                    guard generation == generations[key, default: 0] else { return false }
                    do {
                        guard let data else {
                            try FileManager.default.setAttributes([.modificationDate: Date.now], ofItemAtPath: url.path(percentEncoded: false))
                            return true
                        }
                        var directory = folder
                        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                        var values = URLResourceValues()
                        values.isExcludedFromBackup = true
                        try directory.setResourceValues(values)
                        try data.write(to: url, options: [.atomic, .completeFileProtection])
                        return true
                    } catch {
                        return false
                    }
                }
                done.resume(returning: saved)
            }
        }
    }

    func clear() { Self.clear(root: root) }

    static func clear(root: URL = Self.root) {
        let key = root.standardizedFileURL.path
        generations.withLock { generations in
            generations[key, default: 0] += 1
            try? FileManager.default.removeItem(at: root)
        }
    }
}

extension OfflineStore {
    /// Keep the starting week and year separate from each other and from
    /// the last custom query. Each slot still requires an exact path and query.
    @concurrent func opened<T: Sendable>(_ door: Door, person: String, metric: String,
                                         query: [String: String], online: Bool, graph: Bool,
                                         initial: Bool = false, allowCachedFallback: Bool = true,
                                         decode: @Sendable (Data) throws -> T) async throws -> T {
        guard SignalCatalogItem.byKey(metric) != nil else { throw Door.Problem.mismatch }
        let path = "device-data/\(metric)"
        let prefix = initial ? (query["year"] == nil ? "week-" : "year-") : (graph ? "day-" : "signal-")
        let url = folder.appending(component: prefix + metric + ".plist")
        // An earlier build may have saved the starting query as its last opened page.
        let source = initial && !online && !FileManager.default.fileExists(atPath: url.path(percentEncoded: false))
            ? folder.appending(component: "signal-" + metric + ".plist") : url
        let old = (try? Data(contentsOf: source)).flatMap { try? PropertyListDecoder().decode(Door.Payload.self, from: $0) }
        let cached = old.flatMap {
            $0.query == query && $0.path == "/api/people/\(person)/\(path)" ? try? decode($0.data) : nil
        }
        guard online else {
            guard let cached else { throw Door.Problem.unreachable }
            return cached
        }
        do {
            if let answer = try await door.payload(path, for: person, query: query,
                                                   previous: cached == nil ? nil : old,
                                                   available: { FileManager.default.isReadableFile(atPath: url.path(percentEncoded: false)) }) {
                let value = try decode(answer.data)
                try Task.checkCancellation()
                _ = await save(try PropertyListEncoder().encode(answer), to: url)
                return value
            }
            _ = await save(nil, to: url)
        } catch Door.Problem.unreachable where allowCachedFallback {
            guard let cached else { throw Door.Problem.unreachable }
            return cached
        }
        guard let cached else { throw Door.Problem.mismatch }
        return cached
    }
}
