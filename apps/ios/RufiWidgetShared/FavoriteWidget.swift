import AppIntents
import WidgetKit

nonisolated struct FavoriteDesign: Codable, Hashable, Sendable {
    let subject: RufiWidgetKind
    let style: WidgetVisualStyle

    var title: String { subject.title + " · " + style.title }
}

nonisolated struct FavoriteWidgetEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Design"
    static let defaultQuery = FavoriteWidgetQuery()

    let owner: String
    let design: FavoriteDesign
    var id: String { owner + "|" + design.subject.rawValue + "|" + design.style.rawValue }
    var displayRepresentation: DisplayRepresentation { .init(title: "\(design.title)") }
}

nonisolated struct FavoriteWidgetQuery: EntityQuery {
    var storage: WidgetStorage? = .shared()

    var family: WidgetFamily = .systemMedium

    private var designs: [FavoriteWidgetEntity] {
        guard let owner = try? storage?.load().ownerScope else { return [] }
        return RufiWidgetKind.allCases.flatMap { subject in
            WidgetVisualStyle.allCases.map { style in
                FavoriteWidgetEntity(owner: owner, design: .init(subject: subject, style: style))
            }
        }
    }

    func suggestedEntities() async throws -> [FavoriteWidgetEntity] {
        designs.filter { $0.design.subject.families.contains(family) }
    }

    func entities(for identifiers: [String]) async throws -> [FavoriteWidgetEntity] {
        let available = designs
        return identifiers.compactMap { id in available.first { $0.id == id } }
    }
}

struct FavoriteWidgetIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Custom"
    static let description = IntentDescription("Choose a design for this widget.")

    // Medium keeps the original parameter. Small, circular and inline all offer Sleep.
    @Parameter(title: "Design") var favorite: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .systemSmall))
    var small: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .systemLarge))
    var large: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .accessoryRectangular))
    var rectangular: FavoriteWidgetEntity?

    static var parameterSummary: some ParameterSummary {
        When(widgetFamily: .equalTo, .systemMedium) {
            Summary { \.$favorite }
        } otherwise: {
            When(widgetFamily: .equalTo, .systemLarge) {
                Summary { \.$large }
            } otherwise: {
                When(widgetFamily: .equalTo, .accessoryRectangular) {
                    Summary { \.$rectangular }
                } otherwise: {
                    Summary { \.$small }
                }
            }
        }
    }

    func selection(for family: WidgetFamily) -> FavoriteWidgetEntity? {
        let selected = switch family {
        case .systemMedium: favorite
        case .systemLarge: large
        case .accessoryRectangular: rectangular
        default: small
        }
        // On upgrade or resize, carry the original choice even if unsupported.
        // The card asks for reselection instead of silently changing subjects.
        return selected ?? favorite ?? large ?? small ?? rectangular
    }
}
