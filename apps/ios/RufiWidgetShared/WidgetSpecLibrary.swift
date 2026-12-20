import Foundation
import WidgetKit

nonisolated enum RufiWidgetKind: String, CaseIterable, Sendable {
    case morning = "morning-brief", doses, sleep, signals

    var kind: String { RufiWidgetGroup.appID + "." + rawValue }

    var families: [WidgetFamily] {
        switch self {
        case .morning, .signals: [.systemMedium, .systemLarge]
        case .doses: [.systemMedium, .systemLarge, .accessoryRectangular]
        case .sleep: [.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline]
        }
    }

    func design(_ family: WidgetFamily) -> String? {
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
        allCases.first { kind in kind.families.contains { kind.design($0) == id } }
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

    static let specs: [String: WidgetSpec] = {
        var specs: [String: WidgetSpec] = [:]
        for kind in RufiWidgetKind.allCases {
            for family in kind.families {
                if let id = kind.design(family), specs[id] == nil { specs[id] = try? load(id) }
            }
        }
        return specs
    }()
}
