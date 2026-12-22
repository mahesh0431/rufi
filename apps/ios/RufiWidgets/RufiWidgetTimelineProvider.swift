import Foundation
import WidgetKit

nonisolated struct RufiWidgetTimelineProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RufiWidgetEntry { .init(date: .now) }

    private func current(_ configuration: RufiWidgetStyleIntent) -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else { return .init(date: .now) }
        let ui = (try? storage.state(for: snapshot.ownerScope)) ?? .init()
        return .init(date: .now, snapshot: snapshot, ui: ui, style: configuration.resolved(in: ui))
    }

    func snapshot(for configuration: RufiWidgetStyleIntent, in context: Context) async -> RufiWidgetEntry {
        current(configuration).gallery(isPreview: context.isPreview, family: context.family)
    }

    func timeline(for configuration: RufiWidgetStyleIntent, in context: Context) async -> Timeline<RufiWidgetEntry> {
        current(configuration).timeline
    }
}

nonisolated struct FavoriteProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RufiWidgetEntry { .init(date: .now) }

    private func current(_ configuration: FavoriteWidgetIntent, family: WidgetFamily) -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else { return .init(date: .now) }
        let ui = (try? storage.state(for: snapshot.ownerScope)) ?? .init()
        guard let favorite = configuration.selection(for: family) else {
            return .init(date: .now, snapshot: snapshot, ui: ui)
        }
        guard favorite.owner == snapshot.ownerScope else { return .init(date: .now) }
        return .init(date: .now, snapshot: snapshot, ui: ui, style: favorite.design.style, subject: favorite.design.subject)
    }

    func snapshot(for configuration: FavoriteWidgetIntent, in context: Context) async -> RufiWidgetEntry {
        let entry = current(configuration, family: context.family)
        if context.isPreview, entry.subject == nil {
            return RufiWidgetEntry(date: entry.date).gallery(isPreview: true, family: context.family)
        }
        return entry.gallery(isPreview: context.isPreview, family: context.family)
    }

    func timeline(for configuration: FavoriteWidgetIntent, in context: Context) async -> Timeline<RufiWidgetEntry> {
        current(configuration, family: context.family).timeline
    }
}
