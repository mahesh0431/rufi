import SwiftUI

nonisolated enum SpecError: Error { case limit, invalid }

nonisolated enum WidgetLimits {
    static let bytes = 32 * 1024
    static let depth = 12
    static let nodes = 128
    static let artDepth = 8
    static let artNodes = 48
    static let rows = 12
    static let candidates = 128
    static let samples = 64
    static let segments = 128
}

nonisolated extension WidgetSpec {
    func validate() throws {
        guard id != "unavailable", !id.isEmpty, id.utf8.count <= 64, !title.isEmpty, title.utf8.count <= 100,
              (v ?? 1) >= 1, sizes?.isEmpty != true, (sizes?.count ?? 0) <= WidgetSize.allCases.count,
              (defaultLocalState?.count ?? 0) <= 8,
              defaultLocalState?.allSatisfy({ (1...64).contains($0.key.utf8.count) && $0.value.utf8.count <= 64 }) != false else { throw SpecError.invalid }
        try background?.validate()
        if let backgroundArt {
            var artBudget = WidgetLimits.artNodes
            try backgroundArt.validate(copies: 1, remaining: &artBudget, artDepth: 1)
        }
        var budget = WidgetLimits.nodes
        try root.validate(copies: 1, remaining: &budget)
    }
}

private nonisolated extension FillSpec {
    func validate() throws {
        guard abs(angle ?? 0) <= 360, (colors?.count ?? 1) <= 8 else { throw SpecError.limit }
    }
}

private nonisolated extension RenderNode {
    // Charge the largest possible page even when the current provider has fewer rows.
    func validate(copies: Int, remaining: inout Int, inControl: Bool = false, source: String? = nil,
                  artDepth: Int? = nil) throws {
        if let artDepth {
            guard artDepth <= WidgetLimits.artDepth else { throw SpecError.limit }
            switch self {
            case .button, .link, .doseAction, .forEach, .scroll: throw SpecError.invalid
            default: break
            }
        }
        remaining -= copies
        guard remaining >= 0 else { throw SpecError.limit }
        func dimensions(_ values: Double?...) throws {
            guard values.allSatisfy({ (0...512).contains($0 ?? 0) }) else { throw SpecError.limit }
        }
        func effects(_ x: Double?, _ y: Double?, blur: Double? = nil) throws {
            guard (-200...200).contains(x ?? 0), (-200...200).contains(y ?? 0),
                  (0...36).contains(blur ?? 0) else { throw SpecError.limit }
        }
        func font(_ size: Double?) throws {
            guard (1...96).contains(size ?? 12) else { throw SpecError.limit }
        }
        func palette(_ colors: [String]) throws {
            guard (1...8).contains(colors.count) else { throw SpecError.limit }
        }
        // Everything a design writes must parse here, so nothing can fail on screen.
        func text(_ sources: String?...) throws {
            for source in sources.compactMap(\.self) { _ = try WidgetExpression.text(source) }
        }
        func value(_ sources: String?...) throws {
            for source in sources.compactMap(\.self) { _ = try WidgetExpression.value(source) }
        }
        func list(_ source: String) throws {
            guard source.hasPrefix("$") else { throw SpecError.invalid }
            _ = try WidgetExpression.path(source.dropFirst())
        }
        func children(_ nodes: [RenderNode]) throws {
            guard !nodes.isEmpty else { throw SpecError.invalid }
            for child in nodes {
                try child.validate(copies: copies, remaining: &remaining, inControl: inControl,
                                   source: source, artDepth: artDepth.map { $0 + 1 })
            }
        }
        switch self {
        case .vstack(let p, let nodes), .hstack(let p, let nodes), .zstack(let p, let nodes):
            try dimensions(p.spacing, p.padding, p.paddingH, p.paddingV, p.width, p.height)
            try children(nodes)
        case .grid(let columns, let spacing, let nodes):
            guard (1...12).contains(columns ?? 2) else { throw SpecError.limit }
            try dimensions(spacing)
            try children(nodes)
        case .card(let p, let child):
            try effects(p.offsetX, p.offsetY)
            try dimensions(p.padding, p.paddingH, p.paddingV, p.width, p.height, p.strokeWidth)
            guard (0...24).contains(p.shadowRadius ?? 0), (0...999).contains(p.cornerRadius ?? 0) else { throw SpecError.limit }
            try p.fill?.validate()
            try children([child])
        case .scroll(let p, let child):
            guard !inControl, (1...512).contains(p.maxHeight ?? 1) else { throw SpecError.limit }
            // Validate both projections, charging the larger one (never both at once).
            var focusBudget = remaining
            try child.validate(copies: copies, remaining: &remaining, inControl: inControl, source: source)
            if case .forEach = child {
                try child.inViewport(focus: true).validate(copies: copies, remaining: &focusBudget)
                remaining = min(remaining, focusBudget)
            }
        case .forEach(let p, let child):
            if let key = p.pageKey {
                guard !inControl, (1...64).contains(key.utf8.count), p.pageSize != nil else {
                    throw SpecError.invalid
                }
                remaining -= 3 * copies // arrows and page number
            }
            guard (1...WidgetLimits.rows).contains(p.pageSize ?? 1),
                  (1...WidgetLimits.candidates).contains(p.limit ?? 1),
                  (p.sortBy?.count ?? 0) <= 4,
                  p.sortBy?.allSatisfy({ (1...64).contains($0.key.utf8.count) }) != false else {
                throw SpecError.limit
            }
            try list(p.source)
            try text(p.emptyText)
            try value(p.filter, p.pageExpr, p.overflowFilter)
            if p.overflowURL != nil {
                guard !inControl else { throw SpecError.invalid }
                remaining -= copies
            }
            try dimensions(p.spacing)
            try child.validate(copies: copies * p.capacity, remaining: &remaining, inControl: inControl, source: p.source)
        case .when(let condition, let child):
            try value(condition)
            try children([child])
        case .button(_, let child), .link(_, let child):
            guard !inControl else { throw SpecError.invalid }
            if case .button(let action, _) = self {
                try action.validate()
                try text(action.value, action.label)
            }
            try child.validate(copies: copies, remaining: &remaining, inControl: true)
        case .doseAction:
            guard !inControl, source == "$doses.today.items" else { throw SpecError.invalid }
        case .spacer(let length): try dimensions(length)
        case .divider(_, let opacity):
            guard (0...1).contains(opacity ?? 1) else { throw SpecError.limit }
        case .text(let p):
            guard (1...8).contains(p.lineLimit ?? 1), abs(p.tracking ?? 0) <= 16,
                  !p.content.isEmpty else { throw SpecError.invalid }
            try text(p.content, p.color, p.label)
            try font(p.size)
        case .rollingNumber(let p):
            try value(p.value)
            try font(p.size)
        case .timerText(let p):
            try text(p.date)
            try font(p.size)
        case .icon(let p):
            try text(p.name, p.color, p.secondaryColor)
            try value(p.variableValue)
            try effects(p.offsetX, p.offsetY)
            try font(p.size)
        case .badge(let p):
            try text(p.text, p.icon, p.fill, p.textColor)
            guard (0...999).contains(p.cornerRadius ?? 0) else { throw SpecError.limit }
        case .shape(let p):
            try effects(p.offsetX, p.offsetY, blur: p.blur)
            try dimensions(p.width, p.height, p.lineWidth, p.cornerRadius)
            guard (0...1).contains(p.trimFrom ?? 0) else { throw SpecError.limit }
            try value(p.trimTo)
            try p.fill?.validate()
        case .vectorPath(let p):
            try effects(p.offsetX, p.offsetY, blur: p.blur)
            try dimensions(p.width, p.height, p.lineWidth)
            try p.fill?.validate()
            _ = try NormalizedVectorPath.parse(p.path)
        case .silhouetteFill(let p):
            try value(p.fraction)
            try dimensions(p.width, p.height, p.strokeWidth)
            try palette(p.colors)
            _ = try NormalizedVectorPath.parse(p.path)
        case .ringGauge(let p):
            guard (-360...360).contains(p.startAngle ?? -90), (1...360).contains(p.sweep ?? 360) else { throw SpecError.limit }
            try value(p.fraction, p.referenceFraction)
            try dimensions(p.size, p.thickness)
            try palette(p.colors)
        case .progressBar(let p):
            try value(p.fraction)
            try dimensions(p.height, p.cornerRadius)
            try palette(p.colors)
        case .sparkChart(let p):
            try dimensions(p.height, p.spacing)
            try palette(p.colors)
            guard (p.labels?.count ?? 0) <= WidgetLimits.samples else { throw SpecError.limit }
            guard ["bars", "line", "area", "range"].contains(p.mode ?? "line"),
                  ["zero", "auto"].contains(p.baseline ?? "zero"),
                  (p.mode == "range") == (p.lowSeries != nil) else { throw SpecError.invalid }
            for source in [p.series, p.lowSeries, p.dates].compactMap(\.self) { try list(source) }
            try value(p.referenceValue, p.band?.low, p.band?.high)
            try text(p.summary)
            for label in p.labels ?? [] { try text(label) }
            remaining -= copies * (p.labels?.count ?? 0)
        case .dotMatrix(let p):
            guard (1...12).contains(p.columns ?? 7) else { throw SpecError.limit }
            try list(p.values)
            try dimensions(p.dotSize, p.spacing)
            remaining -= copies * WidgetLimits.samples
        }
        guard remaining >= 0 else { throw SpecError.limit }
    }
}

private nonisolated extension WidgetAction {
    func validate() throws {
        guard kind == "local", let key, !key.isEmpty, key.utf8.count <= 64,
              op == "setTab" || op == "set", let value, (1...64).contains(value.utf8.count)
        else { throw SpecError.invalid }
    }
}

nonisolated struct NormalizedVectorPath: Shape {
    private let unitPath: Path

    init(pathData: String) {
        unitPath = (try? Self.parse(pathData)) ?? Path()
    }

    func path(in rect: CGRect) -> Path {
        unitPath.applying(CGAffineTransform(translationX: rect.minX, y: rect.minY)
            .scaledBy(x: rect.width / 100, y: rect.height / 100))
    }

    static func parse(_ input: String) throws -> Path {
        guard input.utf8.count <= 4096 else { throw SpecError.limit }
        var tokens = input.split { $0 == "," || $0.isWhitespace }.makeIterator()
        func coordinate() throws -> Double {
            guard let token = tokens.next(), let n = Double(token), n.isFinite else { throw SpecError.invalid }
            return min(max(n, -20), 120)
        }
        func point() throws -> CGPoint { try CGPoint(x: coordinate(), y: coordinate()) }
        var path = Path()
        var count = 0
        while let command = tokens.next() {
            count += 1
            guard count <= WidgetLimits.segments else { throw SpecError.limit }
            guard count > 1 || command == "M" else { throw SpecError.invalid }
            switch command {
            case "M": path.move(to: try point())
            case "L": path.addLine(to: try point())
            case "Q":
                let control = try point()
                path.addQuadCurve(to: try point(), control: control)
            case "C":
                let first = try point(), second = try point()
                path.addCurve(to: try point(), control1: first, control2: second)
            case "Z": path.closeSubpath()
            default: throw SpecError.invalid
            }
        }
        guard count >= 2 else { throw SpecError.invalid }
        return path
    }
}
