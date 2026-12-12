import CryptoKit
import Foundation

/// The last chat page kept on this iPhone so the chat shows at once while
/// Rufi can't be reached. Kept in a folder of its own in Application Support,
/// out of iCloud backups, readable after the first unlock, and wiped whole
/// when this iPhone unpairs.
nonisolated struct ChatCache: Sendable {
    static let shared = ChatCache(folder: URL.applicationSupportDirectory.appending(path: "ChatCache"))

    private static let version = 1
    /// Bounded LRU disk budget for pairing-scoped visual snapshot PNGs.
    static let maxSnapshotCount = 64
    static let maxSnapshotBytes = 32 * 1024 * 1024

    /// Process-wide lock and monotonic wipe generation per cache folder so detached
    /// PNG writes never resurrect data after `clear()` or delete a newer pairing's files.
    private final class SnapshotCoordinator: @unchecked Sendable {
        static let shared = SnapshotCoordinator()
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
    private var snapshotsFolder: URL { folder.appending(path: "visual-snapshots") }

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
        SnapshotCoordinator.shared.currentGeneration(for: folder.standardizedFileURL.path)
    }

    /// Monotonic generation for this cache folder; increments on every `clear()`.
    func currentSnapshotGeneration() -> Int {
        currentGeneration()
    }

    /// Reads a cached visual snapshot PNG scoped to `pairing` without modifying disk.
    func loadSnapshotData(forKey key: String, for pairing: Pairing) -> Data? {
        let scope = Self.pairingScopeHash(for: pairing)
        let file = snapshotsFolder.appending(path: scope).appending(path: "\(key).png")
        return SnapshotCoordinator.shared.withLock { _ in
            try? Data(contentsOf: file)
        }
    }

    /// Persists a visual snapshot PNG scoped to `pairing`, excluded from backups,
    /// serialized against `clear()`, and bounded by `maxSnapshotCount` / `maxSnapshotBytes`.
    /// When `expectedGeneration` is provided and no longer matches the folder's current
    /// generation (e.g. `clear()` ran while encoding), the write is dropped cleanly.
    @discardableResult
    func saveSnapshotData(
        _ data: Data,
        forKey key: String,
        for pairing: Pairing,
        expectedGeneration: Int? = nil,
        maxCount: Int = ChatCache.maxSnapshotCount,
        maxBytes: Int = ChatCache.maxSnapshotBytes
    ) -> Bool {
        let folderPath = folder.standardizedFileURL.path
        let scope = Self.pairingScopeHash(for: pairing)
        let scopeFolder = snapshotsFolder.appending(path: scope)
        let file = scopeFolder.appending(path: "\(key).png")
        return SnapshotCoordinator.shared.withLock { generations in
            let current = generations[folderPath, default: 0]
            if let expectedGeneration, expectedGeneration != current {
                return false
            }
            pruneForeignSnapshotScopes(keeping: scope)
            do {
                try Self.write(data, to: file)
                evictExcessSnapshots(in: scopeFolder, keeping: file.lastPathComponent, maxCount: maxCount, maxBytes: maxBytes)
                return true
            } catch {
                return false
            }
        }
    }

    /// Removes one cached visual snapshot PNG scoped to `pairing`.
    func removeSnapshot(forKey key: String, for pairing: Pairing) {
        let scope = Self.pairingScopeHash(for: pairing)
        let file = snapshotsFolder.appending(path: scope).appending(path: "\(key).png")
        SnapshotCoordinator.shared.withLock { _ in
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// Removes the whole cache folder, including kept visual pages, heights, and snapshots.
    func clear() {
        let folderPath = folder.standardizedFileURL.path
        SnapshotCoordinator.shared.withLock { generations in
            generations[folderPath, default: 0] += 1
            try? FileManager.default.removeItem(at: folder)
        }
    }

    private func evictExcessSnapshots(in scopeFolder: URL, keeping newestName: String, maxCount: Int, maxBytes: Int) {
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: scopeFolder,
            includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        struct Entry {
            let url: URL
            let modified: Date
            let size: Int
        }
        var entries: [Entry] = urls.compactMap { url in
            guard url.pathExtension == "png" else { return nil }
            let values = try? url.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
            return Entry(
                url: url,
                modified: values?.contentModificationDate ?? .distantPast,
                size: values?.fileSize ?? 0
            )
        }
        entries.sort { $0.modified < $1.modified }
        var totalCount = entries.count
        var totalBytes = entries.reduce(0) { $0 + $1.size }
        for entry in entries {
            guard totalCount > maxCount || totalBytes > maxBytes else { break }
            if entry.url.lastPathComponent == newestName && totalCount <= 1 { continue }
            try? FileManager.default.removeItem(at: entry.url)
            totalCount -= 1
            totalBytes -= entry.size
        }
    }

    private static func pairingScopeHash(for pairing: Pairing) -> String {
        let raw = "\(Self.version)\0\(pairing.app)\0\(pairing.person.id)\0\(pairing.folder)"
        let digest = SHA256.hash(data: Data(raw.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private func pruneForeignSnapshotScopes(keeping scope: String) {
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: snapshotsFolder,
            includingPropertiesForKeys: nil
        ) else { return }
        for entry in entries where entry.lastPathComponent != scope {
            try? FileManager.default.removeItem(at: entry)
        }
    }

    private func load<Value: Codable>(_ type: Value.Type, from file: URL, for pairing: Pairing) -> Value? {
        SnapshotCoordinator.shared.withLock { _ in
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
        return SnapshotCoordinator.shared.withLock { generations in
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
