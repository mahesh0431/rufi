import Foundation
import Synchronization

/// One complete answer per file. The two rolling windows keep the dates they
/// cover inside the file, so a change of day doesn't strand yesterday's data.
nonisolated enum OfflinePage: String, CaseIterable, Sendable {
    case overview, today, home = "home-layout", medicines = "record/medicine_use"
    case history = "health-history", device = "device-data"
    case measurements = "record/measurement", visits = "record/visit", conditions = "record/condition"
    case allergies = "record/allergy", symptoms = "record/symptom", care = "record/care_event"
    case labs = "lab-results", followUps = "follow-ups", documents, briefs, doses

    static let priority: [Self] = [.overview, .today, .home, .medicines, .history, .device]
    static let records = Set(allCases.filter { $0.rawValue.hasPrefix("record/") } + [.labs])

    struct Device: Sendable {
        let overview: DeviceOverviewPayload
        let focus: FocusSignals
    }

    struct Snapshot: Sendable {
        let value: any Sendable
        let at: Date
    }

    func decode(_ data: Data, at: Date) throws -> Snapshot {
        let decoder = JSONDecoder()
        let value: any Sendable = switch self {
        case .overview: try decoder.decode(OverviewRead.self, from: data).overview
        case .today: try decoder.decode(Today.self, from: data)
        case .home: try decoder.decode(HomeLayoutState.self, from: data)
        case .history: try decoder.decode(SyncedHistory.self, from: data).history()
        case .device: try Device(overview: decoder.decode(DeviceOverviewPayload.self, from: data),
                                 focus: decoder.decode(FocusSignals.self, from: data))
        case .labs: try decoder.decode(LabResults.self, from: data)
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

    private func file(_ page: OfflinePage) -> URL {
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
            answers[page] = try? page.decode(data, at: date)
        }
        return answers
    }

    @MainActor func save(_ data: Data, for page: OfflinePage) async -> Bool {
        await withCheckedContinuation { done in
            Self.writer.async {
                let saved = Self.generations.withLock { generations in
                    guard generation == generations[key, default: 0] else { return false }
                    do {
                        var directory = folder
                        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                        var values = URLResourceValues()
                        values.isExcludedFromBackup = true
                        try directory.setResourceValues(values)
                        try data.write(to: file(page), options: [.atomic, .completeFileProtection])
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
