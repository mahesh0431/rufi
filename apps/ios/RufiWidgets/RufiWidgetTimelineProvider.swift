import Foundation
import WidgetKit

nonisolated struct RufiWidgetEntry: TimelineEntry {
    let date: Date
    var snapshot: RufiWidgetSnapshot?
    var ui = WidgetUIStateSnapshot()
    var style: WidgetVisualStyle = .visual
    var subject: RufiWidgetKind?

    var timeline: Timeline<Self> {
        let dates = snapshot?.boundaries(from: date) ?? [date]
        return Timeline(entries: dates.map { boundary in
            Self(date: boundary, snapshot: snapshot, ui: ui, style: style, subject: subject)
        }, policy: .never)
    }
}

nonisolated struct RufiWidgetTimelineProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RufiWidgetEntry { .init(date: .now) }

    private func current(_ configuration: RufiWidgetStyleIntent) -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else { return .init(date: .now) }
        let ui = (try? storage.state(for: snapshot.ownerScope)) ?? .init()
        return .init(date: .now, snapshot: snapshot, ui: ui, style: configuration.resolved(in: ui))
    }

    func snapshot(for configuration: RufiWidgetStyleIntent, in context: Context) async -> RufiWidgetEntry {
        context.isPreview ? placeholder(in: context) : current(configuration)
    }

    func timeline(for configuration: RufiWidgetStyleIntent, in context: Context) async -> Timeline<RufiWidgetEntry> {
        current(configuration).timeline
    }
}

nonisolated struct FavoriteProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RufiWidgetEntry { .init(date: .now) }

    private func current(_ configuration: FavoriteWidgetIntent) -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else { return .init(date: .now) }
        let ui = (try? storage.state(for: snapshot.ownerScope)) ?? .init()
        guard let favorite = configuration.favorite else {
            return .init(date: .now, snapshot: snapshot, ui: ui)
        }
        guard favorite.owner == snapshot.ownerScope else { return .init(date: .now) }
        return .init(date: .now, snapshot: snapshot, ui: ui, style: favorite.design.style, subject: favorite.design.subject)
    }

    func snapshot(for configuration: FavoriteWidgetIntent, in context: Context) async -> RufiWidgetEntry {
        context.isPreview ? placeholder(in: context) : current(configuration)
    }

    func timeline(for configuration: FavoriteWidgetIntent, in context: Context) async -> Timeline<RufiWidgetEntry> {
        current(configuration).timeline
    }
}
