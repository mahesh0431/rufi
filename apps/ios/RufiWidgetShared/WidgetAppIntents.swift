import AppIntents
import WidgetKit

nonisolated enum WidgetVisualStyle: String, Codable, Sendable, CaseIterable {
    case visual, minimal
    var title: String { self == .visual ? "Visual" : "Minimal" }
}

nonisolated enum WidgetStyleChoice: String, AppEnum {
    case automatic, visual, minimal
    // Keep the identifier and saved raw values of existing Edit Widget configurations.
    static let persistentIdentifier = "WidgetVisualStyle"
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Style"
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .automatic: "Default",
        .visual: .init(title: "Visual", image: .init(systemName: "paintpalette.fill")),
        .minimal: .init(title: "Minimal", image: .init(systemName: "text.alignleft"))
    ]
}

struct RufiWidgetStyleIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Widget style"
    @Parameter(title: "Style", default: .visual, supportedValues: [.visual, .minimal]) var style: WidgetStyleChoice?

    // The Lock Screen has one design, so there is nothing to choose.
    static var parameterSummary: some ParameterSummary {
        When(widgetFamily: .oneOf, [.accessoryRectangular, .accessoryCircular, .accessoryInline]) {
            Summary()
        } otherwise: {
            Summary { \.$style }
        }
    }

    func resolved(in ui: WidgetUIStateSnapshot) -> WidgetVisualStyle {
        switch style {
        case .automatic, nil: ui.defaultStyle ?? .visual
        case .visual: .visual
        case .minimal: .minimal
        }
    }
}

struct SetWidgetUIStateIntent: AppIntent {
    static let title: LocalizedStringResource = "Change widget view"
    static let isDiscoverable = false
    static var allowedExecutionTargets: IntentExecutionTargets { .widgetKitExtension }

    @Parameter(title: "Widget") var widgetId: String
    @Parameter(title: "Operation") var op: String
    @Parameter(title: "Key") var key: String
    @Parameter(title: "Value") var value: String
    @Parameter(title: "Pairing") var owner: String
    @Parameter(title: "Large text") var accessibility: Bool

    init() {}
    init(id: String, action: WidgetAction, owner: String, accessibility: Bool) {
        widgetId = id
        op = action.op ?? ""
        key = action.key ?? ""
        value = action.value ?? ""
        self.owner = owner
        self.accessibility = accessibility
    }

    func perform() async throws -> some IntentResult {
        let storage = WidgetStorage.shared()
        if let spec = WidgetSpecLibrary.design(widgetId, owner: owner, in: storage) {
            let action = WidgetAction(kind: "local", op: op, key: key, value: value)
            try? await storage?.update(action, spec: spec, owner: owner, accessibility: accessibility)
            if let kind = RufiWidgetKind.matching(spec.id) { WidgetCenter.shared.reloadTimelines(ofKind: kind.kind) }
            WidgetCenter.shared.reloadTimelines(ofKind: RufiWidgetGroup.favoriteKind)
        }
        return .result()
    }
}

struct RunHealthHookIntent: AppIntent {
    static let title: LocalizedStringResource = "Log dose"
    static let isDiscoverable = false
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    @Parameter(title: "Widget") var widgetId: String
    @Parameter(title: "Pairing") var owner: String
    @Parameter(title: "Day") var day: String
    @Parameter(title: "Time zone") var zone: String
    @Parameter(title: "Medicine") var medicineId: String
    @Parameter(title: "Name") var name: String
    @Parameter(title: "Strength") var strength: String?
    @Parameter(title: "Time") var time: String
    @Parameter(title: "State") var targetState: String

    init() {}
    /// Names the dose as it was drawn. The app checks it against the record,
    /// so a widget iOS hasn't redrawn yet still logs what it shows.
    init(id: String, snapshot: RufiWidgetSnapshot, day: String, dose: WidgetDose) {
        widgetId = id
        owner = snapshot.ownerScope
        self.day = day
        zone = snapshot.zone
        medicineId = dose.medicineId
        name = dose.name
        strength = dose.strength
        time = dose.time
        targetState = dose.action?.value ?? ""
    }

    @MainActor func perform() async throws -> some IntentResult {
        #if !RUFI_WIDGET_EXTENSION
        await WidgetActionBridge.run(self)
        #endif
        return .result()
    }
}

nonisolated enum WidgetDestination: String, AppEnum {
    case chat
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Rufi"
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.chat: "Chat"]
}

struct AskRufiIntent: OpenIntent {
    static let title: LocalizedStringResource = "Ask Rufi"
    static let openAppWhenRun = true
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    @Parameter(title: "Destination") var target: WidgetDestination

    init() { target = .chat }

    @MainActor func perform() async throws -> some IntentResult {
        #if !RUFI_WIDGET_EXTENSION
        if let route = WidgetRoute("rufi://chat") { WidgetActionBridge.app.openWidgetURL(route.runtimeURL) }
        #endif
        return .result()
    }
}
