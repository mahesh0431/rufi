import Foundation
import WidgetKit

nonisolated struct RufiWidgetEntry: TimelineEntry {
    let date: Date
    var snapshot: RufiWidgetSnapshot?
    var ui = WidgetUIStateSnapshot()
    var style: WidgetVisualStyle = .visual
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
        let entry = current(configuration)
        let dates = entry.snapshot?.boundaries(from: entry.date) ?? [entry.date]
        let entries = dates.map { RufiWidgetEntry(date: $0, snapshot: entry.snapshot, ui: entry.ui, style: entry.style) }
        return Timeline(entries: entries, policy: .never)
    }
}
