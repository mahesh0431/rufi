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
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var mode
    let kind: RufiWidgetKind
    let entry: RufiWidgetEntry

    var body: some View {
        let spec = kind.design(family, style: entry.style).flatMap { WidgetSpecLibrary.specs[$0] } ?? .unavailable
        let data = entry.snapshot?.providers(at: entry.date) ?? [:]
        let unavailable = data["meta"]?["isStale"] != .bool(false) || (kind == .doses && data["doses.today"] == nil)
        RufiWidgetView(spec: unavailable ? .unavailable : spec,
                       providers: data.merging(family.rufiFlags) { _, new in new },
                       localState: entry.ui.state(for: spec), mode: .widgetKit(widgetId: spec.id))
            .padding(family.rufiMargin)
            .environment(\.widgetSnapshot, entry.snapshot)
            .containerBackground(for: .widget) {
                if mode == .fullColor {
                    Rectangle().fill(WidgetStyle.fill(unavailable ? .init(color: "surface") : spec.background ?? .init(color: "surface"), scheme: scheme))
                }
            }
    }
}
