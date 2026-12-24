import CryptoKit
import Foundation

nonisolated enum RufiWidgetGroup {
    static let development = Bundle.main.bundleIdentifier?.split(separator: ".").contains("dev") == true
    static let appID = "com.maheshpalavalli.rufi" + (development ? ".dev" : "")
    static let favoriteKind = appID + ".favorite"
    static let urlScheme = development ? "rufi-dev" : "rufi"
}

nonisolated struct WidgetStorage: Sendable {
    let directory: URL

    static func shared() -> Self? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + RufiWidgetGroup.appID)
            .map { Self(directory: $0.appending(path: "Widgets", directoryHint: .isDirectory)) }
    }

    private var snapshotURL: URL { directory.appending(path: "widget_snapshot.json") }
    private var stateURL: URL { directory.appending(path: "widget_ui_state.json") }
    private var designsURL: URL { directory.appending(path: "Designs", directoryHint: .isDirectory) }
    private var thumbnailsURL: URL { directory.appending(path: "Thumbnails", directoryHint: .isDirectory) }

    /// A name for a file or folder that shows neither the pairing nor what a design is about.
    static func fileName(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func folder(_ kind: URL, _ owner: String) -> URL {
        kind.appending(path: Self.fileName(owner), directoryHint: .isDirectory)
    }

    func load() throws -> RufiWidgetSnapshot {
        let snapshot = try JSONDecoder().decode(RufiWidgetSnapshot.self, from: Data(contentsOf: snapshotURL))
        guard snapshot.schemaVersion == 1 else { throw StorageError.unavailable }
        return snapshot
    }

    /// Only tabs, pages and an old style default. A file that can't be read,
    /// such as one from a newer Rufi, counts as empty, so the next tap replaces it.
    func state(for owner: String) -> WidgetUIStateSnapshot {
        guard let data = try? Data(contentsOf: stateURL),
              let state = try? JSONDecoder().decode(WidgetUIStateSnapshot.self, from: data),
              state.ownerScope == owner else { return .init() }
        return state
    }

    /// This pairing's own designs. One this Rufi can't read, or named like one it ships, is left out.
    func designs(for owner: String) -> [WidgetSpec] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder(designsURL, owner), includingPropertiesForKeys: [.fileSizeKey])) ?? []
        return files.compactMap { file in
            guard file.pathExtension == "json", let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                  size <= WidgetLimits.bytes, let json = try? String(contentsOf: file, encoding: .utf8),
                  let spec = try? WidgetSpecLibrary.decode(json), WidgetSpecLibrary.specs[spec.id] == nil else { return nil }
            return spec
        }.sorted { ($0.title, $0.id) < ($1.title, $1.id) }
    }

    func thumbnail(_ name: String, for owner: String) -> Data? {
        try? Data(contentsOf: folder(thumbnailsURL, owner).appending(path: name))
    }

    /// Keeps a thumbnail in place of the design's earlier one, only while its pairing lasts.
    func saveThumbnail(_ data: Data, as name: String, replacing prefix: String, for owner: String) throws {
        try locked {
            guard try load().ownerScope == owner else { throw StorageError.staleAction }
            let folder = folder(thumbnailsURL, owner)
            try write(data, to: folder.appending(path: name))
            for old in try FileManager.default.contentsOfDirectory(atPath: folder.path) where old.hasPrefix(prefix) && old != name {
                try FileManager.default.removeItem(at: folder.appending(path: old))
            }
        }
    }

    private func write(_ value: some Encodable, to file: URL) throws {
        try write(JSONEncoder().encode(value), to: file)
    }

    private func write(_ data: Data, to file: URL) throws {
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        for var folder in [directory, file.deletingLastPathComponent()] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try folder.setResourceValues(flags)
        }
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    // Only UI read-modify-write, thumbnails and unpair need coordination. Atomic snapshot reads never wait.
    private func locked(_ work: () throws -> Void) throws {
        let fd = open(directory.appending(path: "ui_state.lock").path, O_CREAT | O_RDWR | O_EXLOCK, 0o600)
        guard fd >= 0 else { throw StorageError.unavailable }
        defer { close(fd) }
        try work()
    }

    private func editState(owner: String, edit: (inout WidgetUIStateSnapshot, RufiWidgetSnapshot?) throws -> Void) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try locked {
            let snapshot: RufiWidgetSnapshot?
            do { snapshot = try load() }
            catch CocoaError.fileReadNoSuchFile { snapshot = nil }
            if let snapshot, snapshot.ownerScope != owner { throw StorageError.staleAction }
            var ui = state(for: owner)
            ui.ownerScope = owner
            try edit(&ui, snapshot)
            try write(ui, to: stateURL)
        }
    }

    @concurrent func update(_ action: WidgetAction, spec: WidgetSpec, owner: String, accessibility: Bool) async throws {
        try editState(owner: owner) { ui, snapshot in
            guard let snapshot else { throw StorageError.staleAction }
            try ui.apply(action, to: spec, providers: snapshot.providers(at: .now), accessibility: accessibility)
        }
    }

    #if !RUFI_WIDGET_EXTENSION
    func publish(_ snapshot: RufiWidgetSnapshot) throws {
        try write(snapshot, to: snapshotURL)
    }

    /// Keeps a design as it came, once it is known to be one Rufi can read.
    func saveDesign(_ json: Data, for owner: String) throws {
        guard json.count <= WidgetLimits.bytes else { throw SpecError.limit }
        guard let text = String(data: json, encoding: .utf8) else { throw SpecError.invalid }
        let spec = try WidgetSpecLibrary.decode(text)
        guard WidgetSpecLibrary.specs[spec.id] == nil else { throw SpecError.invalid }
        try write(json, to: folder(designsURL, owner).appending(path: Self.fileName(spec.id) + ".json"))
    }

    /// Takes away what a widget shows; designs stay, since the pairing does.
    func clearSnapshot() {
        try? FileManager.default.removeItem(at: snapshotURL)
        try? locked { try FileManager.default.removeItem(at: stateURL) }
    }

    func clearAll() {
        clearSnapshot()
        try? locked {
            for folder in [designsURL, thumbnailsURL] { try? FileManager.default.removeItem(at: folder) }
        }
    }
    #endif
}
