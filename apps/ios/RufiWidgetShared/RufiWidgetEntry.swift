import Foundation
import WidgetKit

nonisolated struct RufiWidgetEntry: TimelineEntry {
    let date: Date
    var snapshot: RufiWidgetSnapshot?
    var ui = WidgetUIStateSnapshot()
    var style: WidgetVisualStyle = .visual
    var subject: RufiWidgetKind?

    var example = false
    /// The design's shape while iOS loads the widget, with nothing to read in it.
    var placeholder = false

    static func placeholder(_ subject: RufiWidgetKind?, family: WidgetFamily) -> Self {
        Self(date: .now, subject: subject ?? .example(for: family), example: true, placeholder: true)
    }

    func gallery(isPreview: Bool, family: WidgetFamily) -> Self {
        guard isPreview, snapshot?.current(at: date) == nil else { return self }
        return Self(date: date, style: style, subject: subject ?? .example(for: family), example: true)
    }

    var timeline: Timeline<Self> {
        let dates = snapshot?.boundaries(from: date) ?? [date]
        return Timeline(entries: dates.map { boundary in
            Self(date: boundary, snapshot: snapshot, ui: ui, style: style, subject: subject)
        }, policy: .never)
    }

    /// Brings Today's Doses forward in a Smart Stack for the hour after a dose comes due.
    var relevance: TimelineEntryRelevance? {
        guard subject == .doses else { return nil }
        let due = (snapshot?.current(at: date)?.doses ?? []).compactMap { dose in
            dose.state == .open ? dose.scheduled : nil
        }.filter { $0 <= date && date.timeIntervalSince($0) < 3600 }.max()
        guard let due else { return TimelineEntryRelevance(score: 0) }
        return TimelineEntryRelevance(score: 1, duration: 3600 - date.timeIntervalSince(due))
    }
}

private nonisolated extension RufiWidgetKind {
    static func example(for family: WidgetFamily) -> Self { family == .systemLarge ? .morning : .sleep }
}
