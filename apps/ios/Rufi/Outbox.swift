import Foundation
import Observation

/// One dose log made on this iPhone that the Mac hasn't acknowledged yet:
/// one medicine at one dose time, taken or skipped, with the pairing it was
/// made under. Its id is made here and kept, so sending it again is stored
/// once on the Mac.
nonisolated struct UnsentLog: Codable, Equatable, Identifiable, Sendable {
    /// Cleared: Undo on Today, a log of its own that clears the dose's.
    enum State: String, Codable, Sendable { case taken, skipped, cleared }

    /// The pairing a log was made under: it goes only to this person on
    /// this Mac's folder, whichever app pairs for them next.
    struct Made: Codable, Equatable, Sendable {
        let folder: String
        let person: String
        let name: String
        let mac: String
        let app: String

        init(_ pairing: Pairing) {
            folder = pairing.folder
            person = pairing.person.id
            name = pairing.person.name
            mac = pairing.mac
            app = pairing.app
        }

        /// Whether `pairing` may send it: the same person on the same Mac's folder.
        func matches(_ pairing: Pairing) -> Bool {
            folder == pairing.folder && person == pairing.person.id
        }
    }

    let id: String
    let made: Made
    /// The medicine use, and how it was named: "Amoxicillin 500 mg".
    let medicine: String
    let label: String
    /// The dose's local date and time, 'YYYY-MM-DDTHH:MM'.
    let doseAt: String
    let state: State
    /// When it was logged, as an instant.
    let loggedAt: String
    /// When it was taken: the tap, for Taken on a reminder; none when skipped.
    var takenAt: String?
    /// The Mac refused it, in its words: kept, not sent again.
    var refused: String?
    /// App that received the acknowledgement. It can differ from made.app
    /// when a waiting log was sent after pairing again. Absent in old files.
    var acknowledgedBy: String?
}

/// Pending, refused and acknowledged logs share one atomic replacement.
/// Acknowledged logs bridge the gap until a newer Today is safe on disk.
@Observable
final class Outbox {
    /// In a folder of its own in Application Support, kept out of the
    /// iPhone's backups, readable after the first unlock since a restart, so
    /// a reminder's Taken works while the iPhone is locked.
    static let file = URL.applicationSupportDirectory.appending(path: "Outbox/unsent-logs.json")

    @ObservationIgnored var didWrite: (() -> Void)?
    private var entries: [UnsentLog]
    var logs: [UnsentLog] { entries.filter { $0.acknowledgedBy == nil } }
    var stored: [UnsentLog] { entries.filter { $0.acknowledgedBy != nil } }
    private let file: URL
    private var sending = false
    private var generation = 0
    private var readable = true

    init(file: URL = Outbox.file) {
        self.file = file
        do {
            entries = try JSONDecoder().decode([UnsentLog].self, from: Data(contentsOf: file))
        } catch CocoaError.fileReadNoSuchFile {
            entries = []
        } catch {
            // Never overwrite a file we couldn't read.
            entries = []
            readable = false
        }
    }

    func acknowledgements(for pairing: Pairing) -> Set<String> {
        Set(stored.filter { $0.acknowledgedBy == pairing.app && $0.made.matches(pairing) }.map(\.id))
    }

    /// A reminder can be ahead of the Mac's day when travelling.
    func retire(_ ids: Set<String>, through day: String) {
        guard !ids.isEmpty else { return }
        try? write(entries.filter {
            $0.acknowledgedBy == nil || !ids.contains($0.id) || String($0.doseAt.prefix(10)) > day
        })
    }

    func endPairing() {
        generation += 1
        guard !stored.isEmpty else { return }
        entries = logs
        try? write(entries)
    }

    /// Adds a group, kept in the file before this returns; on a failure,
    /// nothing is added.
    func add(_ group: [UnsentLog]) throws {
        try write(entries + group)
    }

    /// The person discarded one: it is never sent.
    func discard(_ id: String) throws {
        try write(entries.filter { $0.id != id || $0.acknowledgedBy != nil })
    }

    /// Sends, one at a time, each log `pairing` may send that the Mac hasn't
    /// refused, and keeps what isn't acknowledged. Out of reach: the rest
    /// waits for the next time. One send at a time; logs added meanwhile go
    /// in the same run. Throws `unpaired` as the Mac says it.
    func send(to pairing: Pairing,
              _ deliver: (UnsentLog) async throws(Door.Problem) -> Door.Logged) async throws(Door.Problem) {
        // The send under way takes logs added meanwhile.
        guard !sending else { return }
        let started = generation
        sending = true
        defer { sending = false }
        var tried: Set<String> = []
        repeat {
            for log in logs where log.refused == nil && log.made.matches(pairing) && !tried.contains(log.id) {
                tried.insert(log.id)
                let answer: Door.Logged
                do {
                    answer = try await deliver(log)
                } catch .unpaired {
                    throw .unpaired
                } catch {
                    return
                }
                // Read again after the wait: a log may have come or gone meanwhile.
                guard generation == started else { return }
                var now = entries
                guard let index = now.firstIndex(where: { $0.id == log.id }) else { continue }
                switch answer {
                case .stored:
                    now[index].acknowledgedBy = pairing.app
                case let .refused(words):
                    now[index].refused = words
                }
                // The file first, then memory, so they never differ: a write
                // that fails keeps the log in both, and it is sent again,
                // which the Mac answers as already stored.
                try? write(now)
            }
        } while logs.contains { $0.refused == nil && $0.made.matches(pairing) && !tried.contains($0.id) }
    }

    private func write(_ logs: [UnsentLog]) throws {
        guard readable else { throw CocoaError(.fileReadNoPermission) }
        // The folder, not the file: each write replaces the file.
        var folder = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var away = URLResourceValues()
        away.isExcludedFromBackup = true
        try folder.setResourceValues(away)
        try JSONEncoder().encode(logs).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        entries = logs
        didWrite?()
    }
}
