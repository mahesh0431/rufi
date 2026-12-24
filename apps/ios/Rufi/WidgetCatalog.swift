import SwiftUI
import WidgetKit

/// Focus never displays example data outside its catalog and preview sheet.
struct WidgetCatalogPreview {
    let example: Bool
    let providers: [String: WidgetValue]

    init(_ kind: RufiWidgetKind, snapshot: RufiWidgetSnapshot?, now: Date) {
        if let snapshot, snapshot.has(kind, at: now) {
            example = false
            providers = snapshot.providers(at: now)
        } else {
            example = true
            providers = RufiWidgetSnapshot.exampleProviders
        }
    }
}

struct WidgetCatalog: Hashable {
    var query = ""

    private func matches(_ words: [String]) -> Bool {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty || words.contains { $0.localizedStandardContains(text) }
    }

    var styled: [RufiWidgetKind] {
        RufiWidgetKind.allCases.filter { matches([$0.title, $0.rawValue]) }
    }

    var daily: [HomeBlock] {
        return ["upcoming", "needs", "recent"].map { HomeBlock(kind: $0) }.filter { matches([$0.title]) }
    }

    static func recordedMetrics(overview: DeviceOverviewPayload?, history: HealthHistory) -> Set<String> {
        var recorded = overview?.recordedKeys ?? []
        for metric in HealthBentoMetric.allCases where history.days.contains(where: { $0.value(for: metric) != nil }) {
            recorded.insert(metric.deviceMetricKey)
        }
        return recorded
    }

    func metrics(recorded keys: Set<String>) -> [HomeBlock] {
        let all = SignalCatalogItem.all.filter {
            $0.key != "sleep" && matches([$0.key, $0.title, $0.shortTitle] + $0.keywords)
        }
        return (all.filter { keys.contains($0.key) } + all.filter { !keys.contains($0.key) })
            .map { HomeBlock(kind: "signal", metric: $0.key) }
    }
}
