import Foundation

/// The last chat page kept on this iPhone so the chat shows at once while
/// Rufi can't be reached. Kept in a folder of its own in Application Support,
/// out of iCloud backups, readable after the first unlock, and wiped whole
/// when this iPhone unpairs.
nonisolated struct ChatCache: Sendable {
    static let shared = ChatCache(folder: URL.applicationSupportDirectory.appending(path: "ChatCache"))

    private static let version = 1

    /// Process-wide lock, monotonic wipe generation per cache folder, and monotonic
    /// per-file write sequence so detached writes never resurrect data after `clear()`
    /// or let an older snapshot overwrite a newer one.
    private final class CacheCoordinator: @unchecked Sendable {
        static let shared = CacheCoordinator()

        struct State {
            var generations: [String: Int] = [:]
            var nextSequence: [String: Int] = [:]
            var committedSequence: [String: Int] = [:]
        }

        private let lock = NSLock()
        private var state = State()

        func currentGeneration(for folderPath: String) -> Int {
            lock.withLock { state.generations[folderPath, default: 0] }
        }

        func nextSequence(for filePath: String) -> Int {
            lock.withLock {
                let seq = state.nextSequence[filePath, default: 0] + 1
                state.nextSequence[filePath] = seq
                return seq
            }
        }

        func withLock<T>(_ body: (inout State) -> T) -> T {
            lock.withLock { body(&state) }
        }
    }

    private struct Scoped<Value: Codable>: Codable {
        let version: Int
        let app: String
        let person: String
        let folder: String
        let page: Value
    }

    let folder: URL
    private var file: URL { folder.appending(path: "chat.json") }
    private var heightsFile: URL { folder.appending(path: "visual-heights.json") }

    init(folder: URL) {
        self.folder = folder
    }

    /// Reads the kept chat page if it belongs to `pairing`; any mismatch or
    /// unreadable file is removed and returns none.
    func load(for pairing: Pairing) -> ChatPage? {
        load(ChatPage.self, from: file, for: pairing)
    }

    /// Monotonic sequence number for `chat.json` saves; assign on the main actor
    /// before detaching so out-of-order encodes never overwrite a newer snapshot.
    func nextChatSequence() -> Int {
        CacheCoordinator.shared.nextSequence(for: file.standardizedFileURL.path)
    }

    /// Writes `page` for `pairing`, replacing the file atomically.
    /// Drops the write when `expectedGeneration` no longer matches `currentGeneration()`
    /// or when a newer `sequence` has already committed to `chat.json`.
    @discardableResult
    func save(_ page: ChatPage, for pairing: Pairing, expectedGeneration: Int? = nil, sequence: Int? = nil) -> Bool {
        save(page, to: file, for: pairing, expectedGeneration: expectedGeneration, sequence: sequence)
    }

    /// Reads a kept visual page (`visual-card.html.json` or `visual-frame.html.json`)
    /// if it belongs to `pairing`; any mismatch or unreadable file is removed.
    func loadVisual(named name: String, for pairing: Pairing) -> VisualPages.Page? {
        load(VisualPages.Page.self, from: folder.appending(path: name), for: pairing)
    }

    /// Writes a visual page for `pairing`, replacing the file atomically.
    @discardableResult
    func saveVisual(_ page: VisualPages.Page, named name: String, for pairing: Pairing, expectedGeneration: Int? = nil) -> Bool {
        save(page, to: folder.appending(path: name), for: pairing, expectedGeneration: expectedGeneration)
    }

    /// Reads persisted visual card heights scoped to `pairing`.
    func loadHeights(for pairing: Pairing) -> [String: Double] {
        load([String: Double].self, from: heightsFile, for: pairing) ?? [:]
    }

    /// Monotonic sequence number for `visual-heights.json` saves; assign on the main
    /// actor before detaching so out-of-order encodes never roll back newer heights.
    func nextHeightsSequence() -> Int {
        CacheCoordinator.shared.nextSequence(for: heightsFile.standardizedFileURL.path)
    }

    /// Persists measured visual card heights scoped to `pairing`.
    /// Drops the write when `expectedGeneration` no longer matches `currentGeneration()`
    /// or when a newer `sequence` has already committed to `visual-heights.json`.
    @discardableResult
    func saveHeights(_ heights: [String: Double], for pairing: Pairing, expectedGeneration: Int? = nil, sequence: Int? = nil) -> Bool {
        save(heights, to: heightsFile, for: pairing, expectedGeneration: expectedGeneration, sequence: sequence)
    }

    /// Monotonic generation for this cache folder; increments on every `clear()`.
    func currentGeneration() -> Int {
        CacheCoordinator.shared.currentGeneration(for: folder.standardizedFileURL.path)
    }

    /// Removes the whole cache folder, including kept visual pages and heights.
    func clear() {
        let folderPath = folder.standardizedFileURL.path
        let folderPrefix = folderPath.hasSuffix("/") ? folderPath : folderPath + "/"
        CacheCoordinator.shared.withLock { state in
            state.generations[folderPath, default: 0] += 1
            state.committedSequence = state.committedSequence.filter { !$0.key.hasPrefix(folderPrefix) }
            try? FileManager.default.removeItem(at: folder)
        }
    }

    private func load<Value: Codable>(_ type: Value.Type, from file: URL, for pairing: Pairing) -> Value? {
        CacheCoordinator.shared.withLock { _ in
            guard let data = try? Data(contentsOf: file) else { return nil }
            guard let snapshot = try? JSONDecoder().decode(Scoped<Value>.self, from: data),
                  snapshot.version == Self.version,
                  snapshot.app == pairing.app,
                  snapshot.person == pairing.person.id,
                  snapshot.folder == pairing.folder
            else {
                try? FileManager.default.removeItem(at: file)
                return nil
            }
            return snapshot.page
        }
    }

    @discardableResult
    private func save<Value: Codable>(
        _ value: Value,
        to file: URL,
        for pairing: Pairing,
        expectedGeneration: Int? = nil,
        sequence: Int? = nil
    ) -> Bool {
        let snapshot = Scoped(version: Self.version, app: pairing.app, person: pairing.person.id,
                              folder: pairing.folder, page: value)
        guard let data = try? JSONEncoder().encode(snapshot) else { return false }
        let folderPath = folder.standardizedFileURL.path
        let filePath = file.standardizedFileURL.path
        return CacheCoordinator.shared.withLock { state in
            if let expectedGeneration, expectedGeneration != state.generations[folderPath, default: 0] {
                return false
            }
            if let sequence, sequence <= state.committedSequence[filePath, default: 0] {
                return false
            }
            do {
                try Self.write(data, to: file)
                if let sequence {
                    state.committedSequence[filePath] = sequence
                }
                return true
            } catch {
                return false
            }
        }
    }

    /// Writes `data` to `file` atomically, keeping its folder out of backups.
    static func write(_ data: Data, to file: URL) throws {
        var directory = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var away = URLResourceValues()
        away.isExcludedFromBackup = true
        try directory.setResourceValues(away)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
