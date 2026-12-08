import Foundation

/// The last chat page kept on this iPhone so the chat shows at once while
/// Rufi can't be reached. Kept in a folder of its own in Application Support,
/// out of iCloud backups, readable after the first unlock, and wiped whole
/// when this iPhone unpairs.
nonisolated struct ChatCache: Sendable {
    static let shared = ChatCache(folder: URL.applicationSupportDirectory.appending(path: "ChatCache"))

    private static let version = 1

    private struct Snapshot: Codable {
        let version: Int
        let app: String
        let person: String
        let folder: String
        let page: ChatPage
    }

    let folder: URL
    private var file: URL { folder.appending(path: "chat.json") }

    init(folder: URL) {
        self.folder = folder
    }

    /// Reads the kept page if it belongs to `pairing`; any mismatch or
    /// unreadable file is removed and returns none.
    func load(for pairing: Pairing) -> ChatPage? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        guard let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data),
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

    /// Writes `page` for `pairing`, replacing the file atomically.
    func save(_ page: ChatPage, for pairing: Pairing) {
        let snapshot = Snapshot(version: Self.version, app: pairing.app, person: pairing.person.id,
                                folder: pairing.folder, page: page)
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        try? Self.write(data, to: file)
    }

    /// Removes the whole cache folder, including kept visual pages.
    func clear() {
        try? FileManager.default.removeItem(at: folder)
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
