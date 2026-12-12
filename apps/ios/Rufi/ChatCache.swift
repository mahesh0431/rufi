import Foundation

/// The last chat page kept on this iPhone so the chat shows at once while
/// Rufi can't be reached. Kept in a folder of its own in Application Support,
/// out of iCloud backups, readable after the first unlock, and wiped whole
/// when this iPhone unpairs.
nonisolated struct ChatCache: Sendable {
    static let shared = ChatCache(folder: URL.applicationSupportDirectory.appending(path: "ChatCache"))

    private static let version = 1

    /// Process-wide lock and monotonic wipe generation per cache folder so detached
    /// writes never resurrect data after `clear()` or race with pairing teardown.
    private final class CacheCoordinator: @unchecked Sendable {
        static let shared = CacheCoordinator()
        private let lock = NSLock()
        private var generations: [String: Int] = [:]

        func currentGeneration(for folderPath: String) -> Int {
            lock.withLock { generations[folderPath, default: 0] }
        }

        func withLock<T>(_ body: (inout [String: Int]) -> T) -> T {
            lock.withLock { body(&generations) }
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

    /// Writes `page` for `pairing`, replacing the file atomically.
    /// When `expectedGeneration` no longer matches `currentGeneration()`, the write is dropped.
    @discardableResult
    func save(_ page: ChatPage, for pairing: Pairing, expectedGeneration: Int? = nil) -> Bool {
        save(page, to: file, for: pairing, expectedGeneration: expectedGeneration)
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

    /// Persists measured visual card heights scoped to `pairing`.
    /// When `expectedGeneration` no longer matches `currentGeneration()`, the write is dropped.
    @discardableResult
    func saveHeights(_ heights: [String: Double], for pairing: Pairing, expectedGeneration: Int? = nil) -> Bool {
        save(heights, to: heightsFile, for: pairing, expectedGeneration: expectedGeneration)
    }

    /// Monotonic generation for this cache folder; increments on every `clear()`.
    func currentGeneration() -> Int {
        CacheCoordinator.shared.currentGeneration(for: folder.standardizedFileURL.path)
    }

    /// Removes the whole cache folder, including kept visual pages and heights.
    func clear() {
        let folderPath = folder.standardizedFileURL.path
        CacheCoordinator.shared.withLock { generations in
            generations[folderPath, default: 0] += 1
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
        expectedGeneration: Int? = nil
    ) -> Bool {
        let snapshot = Scoped(version: Self.version, app: pairing.app, person: pairing.person.id,
                              folder: pairing.folder, page: value)
        guard let data = try? JSONEncoder().encode(snapshot) else { return false }
        let folderPath = folder.standardizedFileURL.path
        return CacheCoordinator.shared.withLock { generations in
            if let expectedGeneration, expectedGeneration != generations[folderPath, default: 0] {
                return false
            }
            do {
                try Self.write(data, to: file)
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
