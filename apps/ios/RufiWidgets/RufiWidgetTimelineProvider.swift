import Foundation
import WidgetKit

nonisolated struct RufiWidgetTimelineProvider: AppIntentTimelineProvider {
    let kind: RufiWidgetKind

    func placeholder(in context: Context) -> RufiWidgetEntry { .placeholder(kind, family: context.family) }

    private func current(_ configuration: RufiWidgetStyleIntent) -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else {
            return .init(date: .now, subject: kind)
        }
        let ui = storage.state(for: snapshot.ownerScope)
        return .init(date: .now, snapshot: snapshot, ui: ui, style: configuration.resolved(in: ui), subject: kind)
    }

    func snapshot(for configuration: RufiWidgetStyleIntent, in context: Context) async -> RufiWidgetEntry {
        current(configuration).gallery(isPreview: context.isPreview, family: context.family)
    }

    func timeline(for configuration: RufiWidgetStyleIntent, in context: Context) async -> Timeline<RufiWidgetEntry> {
        current(configuration).timeline
    }
}

nonisolated struct FavoriteProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RufiWidgetEntry { .placeholder(nil, family: context.family) }

    private func current(_ configuration: FavoriteWidgetIntent, family: WidgetFamily) -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else { return .init(date: .now) }
        let ui = storage.state(for: snapshot.ownerScope)
        guard let favorite = configuration.selection(for: family) else {
            return .init(date: .now, snapshot: snapshot, ui: ui)
        }
        guard favorite.owner == snapshot.ownerScope else { return .init(date: .now) }
        return .init(date: .now, snapshot: snapshot, ui: ui, style: favorite.design.style ?? .visual,
                     subject: favorite.design.subject)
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
