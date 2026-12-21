import AppIntents
import SwiftUI
import WidgetKit

@main
struct RufiWidgetsBundle: WidgetBundle {
    var body: some Widget {
        MorningWidget()
        DosesWidget()
        SleepWidget()
        SignalsWidget()
        FavoriteWidget()
        AskRufiControl()
    }
}

private struct AskRufiControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: RufiWidgetGroup.appID + ".ask") {
            ControlWidgetButton(action: AskRufiIntent()) {
                Label("Ask Rufi", systemImage: "bubble.left")
            }
        }
        .displayName("Ask Rufi")
    }
}

private struct MorningWidget: RufiWidget {
    let kind = RufiWidgetKind.morning
}

private struct DosesWidget: RufiWidget {
    let kind = RufiWidgetKind.doses
}

private struct SleepWidget: RufiWidget {
    let kind = RufiWidgetKind.sleep
}

private struct SignalsWidget: RufiWidget {
    let kind = RufiWidgetKind.signals
}

private protocol RufiWidget: Widget {
    var kind: RufiWidgetKind { get }
}

private extension RufiWidget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind.kind, intent: RufiWidgetStyleIntent.self, provider: RufiWidgetTimelineProvider()) { entry in
            WidgetCard(kind: kind, entry: entry)
        }
        .configurationDisplayName(Text(verbatim: kind.title))
        .supportedFamilies(kind.families)
        .contentMarginsDisabled()
    }
}

private struct WidgetCard: View {
    @Environment(\.widgetFamily) private var family
    let kind: RufiWidgetKind
    let entry: RufiWidgetEntry

    var body: some View {
        let spec = kind.design(family, style: entry.style).flatMap { WidgetSpecLibrary.specs[$0] } ?? .unavailable
        let data = entry.snapshot?.providers(at: entry.date) ?? [:]
        let unavailable = data["meta"]?["isStale"] != .bool(false) || (kind == .doses && data["doses.today"] == nil)
        let widget = RufiWidgetView(spec: unavailable ? .unavailable : spec,
                                    providers: data.merging(family.rufiFlags) { _, new in new },
                                    localState: entry.ui.state(for: spec), mode: .widgetKit(widgetId: spec.id),
                                    contentMargin: family.rufiMargin)
        widget
            .environment(\.widgetSnapshot, entry.snapshot)
            .containerBackground(for: .widget) { widget.backgroundLayer }
    }
}

private struct FavoriteWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: RufiWidgetGroup.favoriteKind, intent: FavoriteWidgetIntent.self, provider: FavoriteProvider()) {
            FavoriteCard(entry: $0)
        }
        .configurationDisplayName("Favorite")
        .description("Star a design in Settings → Widgets.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline])
        .promptsForUserConfiguration()
        .contentMarginsDisabled()
    }
}

private struct FavoriteCard: View {
    @Environment(\.widgetFamily) private var family
    let entry: RufiWidgetEntry

    var body: some View {
        if entry.snapshot == nil {
            WidgetCard(kind: .sleep, entry: entry)
        } else if let subject = entry.subject, subject.families.contains(family) {
            WidgetCard(kind: subject, entry: entry)
        } else {
            let message = entry.subject != nil ? "Choose Medium on the Home Screen" :
                (entry.ui.favorites ?? []).isEmpty ? "Star a design in Settings → Widgets" : "Edit Widget → Favorite"
            ViewThatFits {
                Text(message).font(.caption).multilineTextAlignment(.center).padding(8)
                Image(systemName: "star").accessibilityLabel(message)
            }
            .containerBackground(.background, for: .widget)
        }
    }
}
