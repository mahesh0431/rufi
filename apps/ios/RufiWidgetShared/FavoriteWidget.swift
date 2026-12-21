import AppIntents
import WidgetKit

nonisolated struct FavoriteDesign: Codable, Hashable, Sendable {
    let subject: RufiWidgetKind
    let style: WidgetVisualStyle

    var title: String { subject.title + " · " + style.title }
}

nonisolated struct FavoriteWidgetEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Favorite"
    static let defaultQuery = FavoriteWidgetQuery()

    let owner: String
    let design: FavoriteDesign
    var id: String { owner + "|" + design.subject.rawValue + "|" + design.style.rawValue }
    var displayRepresentation: DisplayRepresentation { .init(title: "\(design.title)") }
}

nonisolated struct FavoriteWidgetQuery: EntityQuery {
    var storage: WidgetStorage? = .shared()

    func suggestedEntities() async throws -> [FavoriteWidgetEntity] {
        guard let storage, let owner = try? storage.load().ownerScope else { return [] }
        let ui = try storage.state(for: owner)
        return (ui.favorites ?? []).map { FavoriteWidgetEntity(owner: owner, design: $0) }
    }

    func entities(for identifiers: [String]) async throws -> [FavoriteWidgetEntity] {
        guard let owner = try? storage?.load().ownerScope else { return [] }
        // Placement survives unstarring, but never a change of pairing.
        let designs = RufiWidgetKind.allCases.flatMap { subject in
            WidgetVisualStyle.allCases.map { style in
                FavoriteWidgetEntity(owner: owner, design: .init(subject: subject, style: style))
            }
        }
        return identifiers.compactMap { id in designs.first { $0.id == id } }
    }
}

struct FavoriteWidgetIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Favorite"
    static let description = IntentDescription("Star a design in Settings → Widgets.")
    @Parameter(title: "Favorite") var favorite: FavoriteWidgetEntity?
}
