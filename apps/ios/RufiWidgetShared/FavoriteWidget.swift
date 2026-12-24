import AppIntents
import WidgetKit

nonisolated struct FavoriteDesign: Codable, Hashable, Sendable {
    let subject: RufiWidgetKind
    /// None for the Lock Screen, which has one design.
    let style: WidgetVisualStyle?
}

/// What Custom can show: a design Rufi ships, or one saved for this pairing.
nonisolated enum FavoriteChoice: Sendable {
    case shipped(FavoriteDesign), saved(WidgetSpec)

    var id: String {
        switch self {
        case .shipped(let design): [design.subject.rawValue, design.style?.rawValue].compactMap(\.self).joined(separator: "|")
        case .saved(let spec): "saved|" + spec.id
        }
    }

    var families: [WidgetFamily] {
        switch self {
        case .shipped(let design): design.subject.families.filter { $0.isLockScreen == (design.style == nil) }
        case .saved(let spec): spec.families
        }
    }

    func spec(_ family: WidgetFamily) -> WidgetSpec? {
        switch self {
        case .shipped(let design): design.subject.design(family, style: design.style ?? .visual).flatMap { WidgetSpecLibrary.specs[$0] }
        case .saved(let spec): spec
        }
    }
}

nonisolated struct FavoriteWidgetEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Design"
    static let defaultQuery = FavoriteWidgetQuery()

    let owner: String
    let choice: FavoriteChoice
    /// A picture of it with fictional values, while it is being chosen.
    var thumbnail: Data?
    var id: String { owner + "|" + choice.id }

    var displayRepresentation: DisplayRepresentation {
        let (title, subtitle) = switch choice {
        case .shipped(let design): (design.subject.title, design.style?.title)
        case .saved(let spec): (spec.title, "Custom")
        }
        return DisplayRepresentation(title: "\(title)", subtitle: subtitle.map { "\($0)" },
                                     image: thumbnail.map { .init(data: $0, isTemplate: false) })
    }
}

nonisolated struct FavoriteWidgetQuery: EntityQuery {
    var storage: WidgetStorage? = .shared()
    var family: WidgetFamily = .systemMedium

    private var designs: [FavoriteWidgetEntity] {
        guard let storage, let owner = try? storage.load().ownerScope else { return [] }
        let shipped = RufiWidgetKind.allCases.flatMap { subject in
            ([nil] + WidgetVisualStyle.allCases).map { FavoriteChoice.shipped(.init(subject: subject, style: $0)) }
        }
        return (shipped + storage.designs(for: owner).map(FavoriteChoice.saved)).map { .init(owner: owner, choice: $0) }
    }

    func suggestedEntities() async throws -> [FavoriteWidgetEntity] {
        // iOS 27's Edit Widget never asks for a picture given as a closure, so each one is ready here.
        var offered = designs.filter { $0.choice.families.contains(family) }
        for index in offered.indices {
            guard let spec = offered[index].choice.spec(family) else { continue }
            offered[index].thumbnail = await WidgetThumbnails.png(spec, family, owner: offered[index].owner, in: storage)
        }
        return offered
    }

    func entities(for identifiers: [String]) async throws -> [FavoriteWidgetEntity] {
        let available = designs
        return identifiers.compactMap { id in available.first { $0.id == id } }
    }
}

struct FavoriteWidgetIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Custom"
    static let description = IntentDescription("Choose a design for this widget.")

    // Medium keeps the original parameter. Circular and inline once used Small's.
    @Parameter(title: "Design") var favorite: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .systemSmall))
    var small: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .systemLarge))
    var large: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .accessoryRectangular))
    var rectangular: FavoriteWidgetEntity?
    @Parameter(title: "Design", optionsProvider: FavoriteWidgetQuery(family: .accessoryCircular))
    var compact: FavoriteWidgetEntity?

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
                    When(widgetFamily: .equalTo, .systemSmall) {
                        Summary { \.$small }
                    } otherwise: {
                        Summary { \.$compact }
                    }
                }
            }
        }
    }

    func selection(for family: WidgetFamily) -> FavoriteWidgetEntity? {
        let selected = switch family {
        case .systemMedium: favorite
        case .systemLarge: large
        case .accessoryRectangular: rectangular
        case .systemSmall: small
        default: compact ?? small
        }
        // On upgrade or resize, carry the original choice even if unsupported.
        // The card asks for reselection instead of silently changing subjects.
        return selected ?? favorite ?? large ?? small ?? rectangular ?? compact
    }
}
