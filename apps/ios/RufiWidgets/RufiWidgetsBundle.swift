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
    let title = "Morning Brief"
}

private struct DosesWidget: RufiWidget {
    let kind = RufiWidgetKind.doses
    let title = "Today’s Doses"
}

private struct SleepWidget: RufiWidget {
    let kind = RufiWidgetKind.sleep
    let title = "Sleep"
}

private struct SignalsWidget: RufiWidget {
    let kind = RufiWidgetKind.signals
    let title = "Health Signals"
}

private protocol RufiWidget: Widget {
    var kind: RufiWidgetKind { get }
    var title: String { get }
}

private extension RufiWidget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind.kind, provider: RufiWidgetTimelineProvider()) { entry in
            WidgetCard(kind: kind, entry: entry)
        }
        .configurationDisplayName(Text(verbatim: title))
        .supportedFamilies(kind.families)
    }
}

private struct WidgetCard: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var mode
    let kind: RufiWidgetKind
    let entry: RufiWidgetEntry

    var body: some View {
        let spec = kind.design(family).flatMap { WidgetSpecLibrary.specs[$0] } ?? .unavailable
        let data = entry.snapshot?.providers(at: entry.date) ?? [:]
        let unavailable = data["meta"]?["isStale"] != .bool(false) || (kind == .doses && data["doses.today"] == nil)
        RufiWidgetView(spec: unavailable ? .unavailable : spec,
                       providers: data.merging(["medium": .bool(family == .systemMedium)]) { _, new in new },
                       localState: entry.ui.state(for: spec), mode: .widgetKit(widgetId: spec.id))
            .environment(\.widgetSnapshot, entry.snapshot)
            .containerBackground(for: .widget) {
                if mode == .fullColor {
                    Rectangle().fill(WidgetStyle.fill(unavailable ? .init(color: "surface") : spec.background ?? .init(color: "surface"), scheme: scheme))
                }
            }
    }
}
