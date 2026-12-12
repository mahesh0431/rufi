import CryptoKit
import Foundation

/// The last chat page kept on this iPhone so the chat shows at once while
/// Rufi can't be reached. Kept in a folder of its own in Application Support,
/// out of iCloud backups, readable after the first unlock, and wiped whole
/// when this iPhone unpairs.
nonisolated struct ChatCache: Sendable {
    static let shared = ChatCache(folder: URL.applicationSupportDirectory.appending(path: "ChatCache"))

    private static let version = 1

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
    func save(_ page: ChatPage, for pairing: Pairing) {
        save(page, to: file, for: pairing)
    }

    /// Reads a kept visual page (`visual-card.html.json` or `visual-frame.html.json`)
    /// if it belongs to `pairing`; any mismatch or unreadable file is removed.
    func loadVisual(named name: String, for pairing: Pairing) -> VisualPages.Page? {
        load(VisualPages.Page.self, from: folder.appending(path: name), for: pairing)
    }

    /// Writes a visual page for `pairing`, replacing the file atomically.
    func saveVisual(_ page: VisualPages.Page, named name: String, for pairing: Pairing) {
        save(page, to: folder.appending(path: name), for: pairing)
    }

    /// Reads persisted visual card heights scoped to `pairing`.
    func loadHeights(for pairing: Pairing) -> [String: Double] {
        load([String: Double].self, from: heightsFile, for: pairing) ?? [:]
    }

    /// Persists measured visual card heights scoped to `pairing`.
    func saveHeights(_ heights: [String: Double], for pairing: Pairing) {
        save(heights, to: heightsFile, for: pairing)
    }

    /// Reads a cached visual snapshot PNG scoped to `pairing`. Any snapshot
    /// directory belonging to another pairing is removed immediately.
    func loadSnapshotData(forKey key: String, for pairing: Pairing) -> Data? {
        let scope = Self.pairingScopeHash(for: pairing)
        pruneForeignSnapshotScopes(keeping: scope)
        let file = snapshotsFolder.appending(path: scope).appending(path: "\(key).png")
        return try? Data(contentsOf: file)
    }

    /// Persists a visual snapshot PNG scoped to `pairing`, excluded from backups.
    func saveSnapshotData(_ data: Data, forKey key: String, for pairing: Pairing) {
        let scope = Self.pairingScopeHash(for: pairing)
        pruneForeignSnapshotScopes(keeping: scope)
        let file = snapshotsFolder.appending(path: scope).appending(path: "\(key).png")
        try? Self.write(data, to: file)
    }

    /// Removes one cached visual snapshot PNG scoped to `pairing`.
    func removeSnapshot(forKey key: String, for pairing: Pairing) {
        let scope = Self.pairingScopeHash(for: pairing)
        let file = snapshotsFolder.appending(path: scope).appending(path: "\(key).png")
        try? FileManager.default.removeItem(at: file)
    }

    /// Removes the whole cache folder, including kept visual pages, heights, and snapshots.
    func clear() {
        try? FileManager.default.removeItem(at: folder)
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

    private func save<Value: Codable>(_ value: Value, to file: URL, for pairing: Pairing) {
        let snapshot = Scoped(version: Self.version, app: pairing.app, person: pairing.person.id,
                              folder: pairing.folder, page: value)
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        try? Self.write(data, to: file)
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
