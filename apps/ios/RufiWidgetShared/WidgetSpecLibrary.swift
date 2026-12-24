import Foundation
import WidgetKit

nonisolated enum RufiWidgetKind: String, Codable, CaseIterable, Sendable {
    case morning = "morning-brief", doses, sleep, signals

    var kind: String { RufiWidgetGroup.appID + "." + rawValue }

    var families: [WidgetFamily] {
        switch self {
        case .morning, .doses, .signals: [.systemMedium, .systemLarge]
        case .sleep: [.systemSmall, .systemMedium]
        }
    }

    var title: String {
        switch self {
        case .morning: "Morning Brief"
        case .doses: "Today’s Doses"
        case .sleep: "Sleep"
        case .signals: "Health Signals"
        }
    }

    func design(_ family: WidgetFamily, style: WidgetVisualStyle) -> String? {
        layout(family).map { style.rawValue + "-" + $0 }
    }

    private func layout(_ family: WidgetFamily) -> String? {
        guard families.contains(family) else { return nil }
        switch family {
        case .systemSmall: return "sleep"
        case .systemMedium: return self == .sleep || self == .signals ? rawValue : rawValue + "-medium"
        case .systemLarge: return self == .signals ? rawValue : rawValue + "-large"
        default: return nil
        }
    }

    static func matching(_ id: String) -> Self? {
        allCases.first { kind in
            kind.families.contains { family in
                WidgetVisualStyle.allCases.contains { kind.design(family, style: $0) == id }
            }
        }
    }
}

nonisolated enum WidgetSpecLibrary {
    static func decode(_ json: String) throws -> WidgetSpec {
        guard json.utf8.count <= WidgetLimits.bytes else { throw SpecError.limit }
        return try JSONDecoder().decode(WidgetSpec.self, from: Data(json.utf8))
    }

    static func load(_ id: String, bundle: Bundle = .main) throws -> WidgetSpec {
        guard let url = bundle.url(forResource: id, withExtension: "json"),
              let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= WidgetLimits.bytes
        else { throw SpecError.invalid }
        let spec = try decode(String(contentsOf: url, encoding: .utf8))
        guard spec.id == id else { throw SpecError.invalid }
        return spec
    }

    /// Any design by its id: one Rufi ships, else one saved for this pairing.
    static func design(_ id: String, owner: String, in storage: WidgetStorage?) -> WidgetSpec? {
        specs[id] ?? storage?.designs(for: owner).first { $0.id == id }
    }

    static let specs: [String: WidgetSpec] = {
        var specs: [String: WidgetSpec] = [:]
        for kind in RufiWidgetKind.allCases {
            for family in kind.families {
                for style in WidgetVisualStyle.allCases {
                    if let id = kind.design(family, style: style) { specs[id] = try? load(id) }
                }
            }
        }
        return specs
    }()
}

nonisolated extension WidgetSpec {
    /// The sizes a saved design can go in.
    var families: [WidgetFamily] {
        (sizes ?? WidgetSize.allCases).map { size in
            switch size {
            case .small: .systemSmall
            case .medium: .systemMedium
            case .large: .systemLarge
            }
        }
    }
}

nonisolated extension WidgetFamily {
    static let rufiMargin: CGFloat = 12

    var rufiFlags: [String: WidgetValue] {
        ["small": .bool(self == .systemSmall), "medium": .bool(self == .systemMedium), "large": .bool(self == .systemLarge)]
    }
}
