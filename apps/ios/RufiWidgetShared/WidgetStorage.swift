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

    func load() throws -> RufiWidgetSnapshot {
        let snapshot = try JSONDecoder().decode(RufiWidgetSnapshot.self, from: Data(contentsOf: snapshotURL))
        guard snapshot.schemaVersion == 1 else { throw StorageError.unavailable }
        return snapshot
    }

    func state(for owner: String) throws -> WidgetUIStateSnapshot {
        do {
            let state = try JSONDecoder().decode(WidgetUIStateSnapshot.self, from: Data(contentsOf: stateURL))
            return state.ownerScope == owner ? state : .init()
        } catch CocoaError.fileReadNoSuchFile {
            return .init()
        }
    }

    private func write(_ value: some Encodable, to file: URL) throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    // Only UI read-modify-write and unpair need coordination. Atomic snapshot reads never wait.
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
            var ui = try state(for: owner)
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
    func toggleFavorite(_ design: FavoriteDesign, owner: String) throws {
        try editState(owner: owner) { ui, _ in
            var favorites = ui.favorites ?? []
            if let index = favorites.firstIndex(of: design) { favorites.remove(at: index) }
            else { favorites.append(design) }
            ui.favorites = favorites
        }
    }

    func setDefaultStyle(_ style: WidgetVisualStyle, owner: String) throws {
        try editState(owner: owner) { ui, _ in ui.defaultStyle = style }
    }

    func publish(_ snapshot: RufiWidgetSnapshot) throws {
        try write(snapshot, to: snapshotURL)
    }

    func clearAll() {
        try? FileManager.default.removeItem(at: snapshotURL)
        try? locked { try FileManager.default.removeItem(at: stateURL) }
    }
    #endif
}
