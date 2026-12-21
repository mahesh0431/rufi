import Foundation
import WidgetKit

nonisolated enum StorageError: Error { case staleAction, unavailable }

nonisolated extension WidgetAction {
    var isPaging: Bool { op == "prevPage" || op == "nextPage" }
}

nonisolated extension RenderNode {
    // Without a snapshot, return the declared choices for restoring local UI.
    // With a snapshot, return only actions the current page can actually show.
    func actions(in context: ExprContext? = nil) -> [WidgetAction] {
        switch self {
        case .doseAction: return context?.dose?.action.map { [$0] } ?? []
        case .button(let action, let label):
            if let context, !label.hasContent(in: context) { return [] }
            return [context?.resolve(action) ?? action]
        case .vstack(_, let children), .hstack(_, let children), .zstack(_, let children),
             .grid(_, _, let children):
            return children.flatMap { $0.actions(in: context) }
        case .scroll(_, let child):
            return child.inViewport(focus: context?.isFocus == true).actions(in: context)
        case .card(_, let child):
            return child.actions(in: context)
        case .when(let condition, let child):
            return context?.evalBool(condition) == false ? [] : child.actions(in: context)
        case .forEach(let props, let child):
            guard let context else {
                let possible = ExprContext.Page(last: WidgetLimits.candidates - 1)
                return (props.pageKey.map(possible.arrows) ?? []) + child.actions()
            }
            let page = context.page(props)
            return (props.pageKey.map(page.arrows) ?? []) + page.rows.flatMap { row in
                child.actions(in: context.binding(row.fields))
            }
        default: return []
        }
    }
}

nonisolated struct WidgetUIStateSnapshot: Codable, Sendable, Equatable {
    var ownerScope: String?
    var favorites: [FavoriteDesign]?
    var defaultStyle: WidgetVisualStyle? = .visual
    var byWidget: [String: [String: String]]

    init(byWidget: [String: [String: String]] = [:]) {
        self.byWidget = byWidget
    }

    func state(for spec: WidgetSpec) -> [String: String] {
        var local = spec.defaultLocalState ?? [:]
        let actions = spec.root.actions().filter { $0.kind == "local" }
        // Existing widgets used the unprefixed layout id before styles were added.
        let previousID = String(spec.id.dropFirst("visual-".count))
        let previous = spec.id.hasPrefix("visual-") ? byWidget[previousID] : nil
        for (key, value) in byWidget[spec.id] ?? previous ?? [:] {
            let choices = actions.filter { $0.key == key }
            if let paging = choices.first(where: { $0.isPaging }) {
                let limit = paging.maxValue ?? 1
                local[key] = String(min(limit, max(0, Int(value) ?? 0)))
            } else if choices.contains(where: { $0.value == value }) {
                local[key] = value
            }
        }
        return local
    }

    mutating func apply(_ request: WidgetAction, to spec: WidgetSpec, providers: [String: WidgetValue], accessibility: Bool, focus: Bool = false) throws {
        var local = state(for: spec)
        var context = ExprContext(providers: providers, local: local, isFocus: focus)
        context.accessibility = accessibility
        guard request.kind == "local", let key = request.key,
              let action = spec.root.actions(in: context).first(where: {
                  $0.kind == "local" && $0.key == key && $0.op == request.op && ($0.value ?? "") == (request.value ?? "")
              }) else { throw StorageError.staleAction }
        if action.isPaging {
            let limit = action.maxValue ?? 1
            // Automatic arrows carry the displayed, clamped index, even after filtering.
            let current = min(limit, max(0, Int(action.value ?? local[key] ?? "") ?? 0))
            local[key] = String(min(limit, max(0, current + (action.op == "nextPage" ? 1 : -1))))
        } else {
            local[key] = action.value
        }
        byWidget[spec.id] = local
    }
}
