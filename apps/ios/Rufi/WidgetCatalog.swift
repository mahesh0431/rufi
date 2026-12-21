import SwiftUI
import WidgetKit

/// Examples exist only in the catalog. Focus and WidgetKit never read them.
struct WidgetCatalogPreview {
    let example: Bool
    let providers: [String: WidgetValue]

    init(_ kind: RufiWidgetKind, snapshot: RufiWidgetSnapshot?, now: Date) {
        func hasData(_ snapshot: RufiWidgetSnapshot) -> Bool {
            let doses = snapshot.doses?.isEmpty == false
            let readings = ["steps", "sleepMinutes", "restingHr", "hrv"].contains {
                snapshot.signals?[$0]?.doubleValue != nil
            }
            switch kind {
            case .doses: return doses
            case .sleep: return snapshot.signals?["sleepMinutes"]?.doubleValue != nil
            case .morning: return readings || doses || snapshot.comingUp?["hasNext"] == .bool(true)
            case .signals: return readings
            }
        }
        if let snapshot, now < snapshot.midnight, hasData(snapshot) {
            example = false
            providers = snapshot.providers(at: now)
        } else {
            example = true
            providers = Self.sample
        }
    }

    private static let sample: [String: WidgetValue] = {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let day = HealthDates.localDate(of: date, in: .gmt)
        func week<T>(_ values: [T]) -> [String: T] {
            var result: [String: T] = [:]
            for (index, value) in values.reversed().enumerated() {
                if let key = Words.days(before: day, index) { result[key] = value }
            }
            return result
        }
        let history = HealthHistory.build(now: date, zone: .gmt,
            stepsByDate: week([4720, 8512, 6351, 3928, 9620, 5302, 7140]),
            activeEnergyByDate: [:], restingHRByDate: week([62, 61, 64, 59, 60, 62, 61]),
            hrvByDate: week([42, 38, 49, 53, 44, 39, 47]), distanceMetersByDate: [:],
            sleepByDate: week([417, 465, 389, 428, 484, 395, 452]), workouts: [])
        return RufiWidgetSnapshot(ownerScope: "", generatedAt: date, day: day, zone: "GMT", midnight: .distantFuture,
            doses: [.init(medicineId: "a", time: "08:00", name: "Vitamin D", strength: nil, state: .taken, scheduled: nil),
                    .init(medicineId: "b", time: "19:00", name: "Calcium", strength: nil, state: .open, scheduled: nil)],
            signals: WidgetSnapshotPublisher.signals(day, history, nil),
            comingUp: .object(["hasNext": .bool(true), "title": .string("Dental checkup"), "dueLabel": .string("Tomorrow")]))
            .providers(at: date)
    }()
}

struct WidgetCatalog: Hashable {
    var query = ""
    var filter: WidgetVisualStyle?

    private func matches(_ words: [String]) -> Bool {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty || words.contains { $0.localizedStandardContains(text) }
    }

    var styled: [RufiWidgetKind] {
        RufiWidgetKind.allCases.filter { matches([$0.title, $0.rawValue]) }
    }

    var daily: [HomeBlock] {
        guard filter == nil else { return [] }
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
        guard filter == nil else { return [] }
        let all = SignalCatalogItem.all.filter {
            $0.key != "sleep" && matches([$0.key, $0.title, $0.shortTitle] + $0.keywords)
        }
        return (all.filter { keys.contains($0.key) } + all.filter { !keys.contains($0.key) })
            .map { HomeBlock(kind: "signal", metric: $0.key) }
    }
}
