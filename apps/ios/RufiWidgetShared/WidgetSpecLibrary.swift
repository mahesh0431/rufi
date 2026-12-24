import Foundation
import WidgetKit

nonisolated enum RufiWidgetKind: String, Codable, CaseIterable, Sendable {
    case morning = "morning-brief", doses, sleep, signals

    var kind: String { RufiWidgetGroup.appID + "." + rawValue }

    var families: [WidgetFamily] {
        switch self {
        case .morning, .signals: [.systemMedium, .systemLarge]
        case .doses: [.systemMedium, .systemLarge, .accessoryRectangular]
        case .sleep: [.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline]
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

    /// iOS draws the Lock Screen in one tint, so those designs have no style.
    func design(_ family: WidgetFamily, style: WidgetVisualStyle) -> String? {
        guard let base = layout(family) else { return nil }
        return family.isLockScreen ? base : style.rawValue + "-" + base
    }

    private func layout(_ family: WidgetFamily) -> String? {
        guard families.contains(family) else { return nil }
        switch family {
        case .systemSmall: return "sleep"
        case .systemMedium: return self == .sleep || self == .signals ? rawValue : rawValue + "-medium"
        case .systemLarge: return self == .signals ? rawValue : rawValue + "-large"
        case .accessoryRectangular: return rawValue + "-rectangular"
        case .accessoryCircular: return "sleep-circular"
        case .accessoryInline: return "sleep-inline"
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
        design(id) ?? storage?.designs(for: owner).first { $0.id == id }
    }

    /// A widget drawn before the Lock Screen had one design still names its old one.
    static func design(_ id: String) -> WidgetSpec? {
        specs[id] ?? WidgetVisualStyle.allCases.lazy.compactMap { style in
            id.hasPrefix(style.rawValue + "-") ? specs[String(id.dropFirst(style.rawValue.count + 1))] : nil
        }.first
    }

    static let specs: [String: WidgetSpec] = {
        var specs: [String: WidgetSpec] = [:]
        for kind in RufiWidgetKind.allCases {
            for family in kind.families {
                for style in WidgetVisualStyle.allCases {
                    if let id = kind.design(family, style: style), specs[id] == nil { specs[id] = try? load(id) }
                }
            }
        }
        return specs
    }()
}

nonisolated extension WidgetSpec {
    /// Where a saved design can go. The Lock Screen has only Rufi's own.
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
    var isLockScreen: Bool {
        switch self {
        case .accessoryRectangular, .accessoryCircular, .accessoryInline: true
        default: false
        }
    }

    var rufiMargin: CGFloat {
        switch self {
        case .systemSmall, .systemMedium, .systemLarge: 12
        default: 0
        }
    }

    var rufiFlags: [String: WidgetValue] {
        ["small": .bool(self == .systemSmall), "medium": .bool(self == .systemMedium), "large": .bool(self == .systemLarge)]
    }
}
