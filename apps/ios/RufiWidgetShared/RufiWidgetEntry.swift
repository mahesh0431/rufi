import Foundation
import WidgetKit

nonisolated struct RufiWidgetEntry: TimelineEntry {
    let date: Date
    var snapshot: RufiWidgetSnapshot?
    var ui = WidgetUIStateSnapshot()
    var style: WidgetVisualStyle = .visual
    var subject: RufiWidgetKind?

    var example = false

    func gallery(isPreview: Bool, family: WidgetFamily) -> Self {
        guard isPreview, snapshot.map({ date < $0.midnight }) != true else { return self }
        return Self(date: date, style: style, subject: family == .systemLarge ? .morning : .sleep, example: true)
    }

    var timeline: Timeline<Self> {
        let dates = snapshot?.boundaries(from: date) ?? [date]
        return Timeline(entries: dates.map { boundary in
            Self(date: boundary, snapshot: snapshot, ui: ui, style: style, subject: subject)
        }, policy: .never)
    }
}
