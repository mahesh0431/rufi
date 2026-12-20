import Foundation
import WidgetKit

nonisolated struct RufiWidgetEntry: TimelineEntry {
    let date: Date
    var snapshot: RufiWidgetSnapshot?
    var ui = WidgetUIStateSnapshot()
}

nonisolated struct RufiWidgetTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> RufiWidgetEntry { .init(date: .now) }

    private func current() -> RufiWidgetEntry {
        guard let storage = WidgetStorage.shared(), let snapshot = try? storage.load() else { return .init(date: .now) }
        return .init(date: .now, snapshot: snapshot, ui: (try? storage.state(for: snapshot.ownerScope)) ?? .init())
    }

    func getSnapshot(in context: Context, completion: @escaping (RufiWidgetEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<RufiWidgetEntry>) -> Void) {
        let entry = current()
        let dates = entry.snapshot?.boundaries(from: entry.date) ?? [entry.date]
        let entries = dates.map { RufiWidgetEntry(date: $0, snapshot: entry.snapshot, ui: entry.ui) }
        completion(Timeline(entries: entries, policy: .never))
    }
}
