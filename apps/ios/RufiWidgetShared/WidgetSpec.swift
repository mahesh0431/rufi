import Foundation

nonisolated enum WidgetSize: String, Codable, Sendable, CaseIterable { case small, medium, large }

/// The JSON the Mac sends and draws too (`packages/widgets/src/spec.ts`).
nonisolated struct WidgetSpec: Codable, Sendable, Equatable, Identifiable {
    /// The format this Rufi can draw; a design without one is version 1.
    static let version = 1

    var v: Int?
    /// The sizes it is drawn for; without a list, every Home Screen size.
    var sizes: [WidgetSize]?
    let id: String
    var title: String
    var defaultLocalState: [String: String]?
    var background: FillSpec?
    var backgroundArt: RenderNode?
    var widgetURL: WidgetRoute?
    let root: RenderNode

    static let unavailable = WidgetSpec(id: "unavailable", title: "Rufi", root: words("Open Rufi"))

    /// Made for a later Rufi than this one.
    var isNewer: Bool { (v ?? 1) > Self.version }

    /// Only a line of words, which sits in the middle with no art around it.
    var isNotice: Bool { isNewer || self == .unavailable }

    private static func words(_ text: String) -> RenderNode {
        .text(TextProps(content: text, role: "caption", lineLimit: 3))
    }
}

nonisolated extension WidgetSpec {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        v = try fields.decodeIfPresent(Int.self, forKey: .v)
        id = try fields.decode(String.self, forKey: .id)
        title = try fields.decode(String.self, forKey: .title)
        if (v ?? 1) > Self.version {
            // Its parts may be ones this Rufi doesn't know, so none are read.
            let known = (try? fields.decodeIfPresent([String].self, forKey: .sizes))?.compactMap(WidgetSize.init)
            sizes = known?.isEmpty == false ? known : nil
            root = Self.words("Update Rufi")
            try validate()
            return
        }
        sizes = try fields.decodeIfPresent([WidgetSize].self, forKey: .sizes)
        defaultLocalState = try fields.decodeIfPresent([String: String].self, forKey: .defaultLocalState)
        background = try fields.decodeIfPresent(FillSpec.self, forKey: .background)
        backgroundArt = try fields.decodeIfPresent(RenderNode.self, forKey: .backgroundArt)
        widgetURL = try fields.decodeIfPresent(WidgetRoute.self, forKey: .widgetURL)
        root = try fields.decode(RenderNode.self, forKey: .root)
        try validate()
    }
}

// Routes are literal navigation targets. No interpolation of provider data.
nonisolated struct WidgetRoute: Codable, Sendable, Equatable {
    let url: URL

    var runtimeURL: URL { replacingScheme(RufiWidgetGroup.urlScheme) }

    func replacingScheme(_ scheme: String) -> URL {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        parts?.scheme = scheme
        return parts?.url ?? url
    }

    init?(incoming: URL, scheme: String = RufiWidgetGroup.urlScheme) {
        guard incoming.scheme == scheme, incoming.absoluteString.hasPrefix(scheme + "://") else { return nil }
        self.init("rufi" + incoming.absoluteString.dropFirst(scheme.count))
    }

    init?(_ raw: String) {
        guard raw.utf8.count <= 512,
              let url = URL(string: raw, encodingInvalidCharacters: false) else { return nil }
        switch raw {
        case "rufi://focus", "rufi://medicines", "rufi://follow-ups", "rufi://signals", "rufi://chat",
             "rufi://signal/sleep", "rufi://signal/steps", "rufi://signal/resting_heart_rate",
             "rufi://signal/hrv_sdnn", "rufi://signal/active_energy": break
        default:
            guard raw.hasPrefix("rufi://chat?prompt="), url.fragment == nil,
                  let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                  items.count == 1, let prompt = items.first?.value, !prompt.isEmpty,
                  prompt.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        }
        self.url = url
    }

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        guard let route = Self(try value.decode(String.self)) else { throw SpecError.invalid }
        self = route
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        try value.encode(url.absoluteString)
    }
}

nonisolated struct WidgetAction: Codable, Sendable, Equatable {
    var kind: String // "local" | "hook"
    var op, key, value, name, payload, label: String?
    /// The selected tab's colour in Minimal.
    var tint: String?
    var maxValue: Int?
}

nonisolated struct FillSpec: Codable, Sendable, Equatable {
    var color: String?
    var colors: [String]?
    var angle: Double?
    var angular, radial: Bool?
}

nonisolated indirect enum RenderNode: Codable, Sendable, Equatable {
    case vstack(LayoutProps, [RenderNode]), hstack(LayoutProps, [RenderNode]), zstack(LayoutProps, [RenderNode])
    case grid(columns: Int?, spacing: Double?, [RenderNode]), card(CardProps, RenderNode)
    case scroll(ScrollProps, RenderNode), forEach(ForEachProps, RenderNode), when(String, RenderNode)
    case spacer(Double?), divider(String?, Double?)
    case text(TextProps), rollingNumber(RollingProps), timerText(TimerProps), icon(IconProps), badge(BadgeProps)
    case shape(ShapeProps), vectorPath(VectorProps), silhouetteFill(SilhouetteProps)
    case ringGauge(RingProps), progressBar(ProgressProps), sparkChart(SparkProps), dotMatrix(DotProps)
    case link(WidgetRoute, RenderNode), button(WidgetAction, RenderNode), doseAction

    private enum K: String, CodingKey { case type, children, child, expr, minLength, color, opacity, action, columns, spacing, url }

    init(from d: Decoder) throws {
        // Reject before recursing. Array indices do not represent extra nodes.
        guard d.codingPath.lazy.filter({ $0.intValue == nil }).count <= WidgetLimits.depth else {
            throw SpecError.limit
        }
        let c = try d.container(keyedBy: K.self)
        switch try c.decode(String.self, forKey: .type) {
        case "vstack": self = .vstack(try LayoutProps(from: d), try c.decodeIfPresent([RenderNode].self, forKey: .children) ?? [])
        case "hstack": self = .hstack(try LayoutProps(from: d), try c.decodeIfPresent([RenderNode].self, forKey: .children) ?? [])
        case "zstack": self = .zstack(try LayoutProps(from: d), try c.decodeIfPresent([RenderNode].self, forKey: .children) ?? [])
        case "grid": self = .grid(columns: try c.decodeIfPresent(Int.self, forKey: .columns), spacing: try c.decodeIfPresent(Double.self, forKey: .spacing), try c.decodeIfPresent([RenderNode].self, forKey: .children) ?? [])
        case "card": self = .card(try CardProps(from: d), try c.decode(RenderNode.self, forKey: .child))
        case "scroll": self = .scroll(try ScrollProps(from: d), try c.decode(RenderNode.self, forKey: .child))
        case "forEach": self = .forEach(try ForEachProps(from: d), try c.decode(RenderNode.self, forKey: .child))
        case "when": self = .when(try c.decode(String.self, forKey: .expr), try c.decode(RenderNode.self, forKey: .child))
        case "spacer": self = .spacer(try c.decodeIfPresent(Double.self, forKey: .minLength))
        case "divider": self = .divider(try c.decodeIfPresent(String.self, forKey: .color), try c.decodeIfPresent(Double.self, forKey: .opacity))
        case "text": self = .text(try TextProps(from: d))
        case "rollingNumber": self = .rollingNumber(try RollingProps(from: d))
        case "timerText": self = .timerText(try TimerProps(from: d))
        case "icon": self = .icon(try IconProps(from: d))
        case "badge": self = .badge(try BadgeProps(from: d))
        case "shape": self = .shape(try ShapeProps(from: d))
        case "vectorPath": self = .vectorPath(try VectorProps(from: d))
        case "silhouetteFill": self = .silhouetteFill(try SilhouetteProps(from: d))
        case "ringGauge": self = .ringGauge(try RingProps(from: d))
        case "progressBar": self = .progressBar(try ProgressProps(from: d))
        case "sparkChart": self = .sparkChart(try SparkProps(from: d))
        case "dotMatrix": self = .dotMatrix(try DotProps(from: d))
        case "link": self = .link(try c.decode(WidgetRoute.self, forKey: .url), try c.decode(RenderNode.self, forKey: .child))
        case "button": self = .button(try c.decode(WidgetAction.self, forKey: .action), try c.decode(RenderNode.self, forKey: .child))
        case "doseAction": self = .doseAction
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown node: \(other)")
        }
    }

    func encode(to e: Encoder) throws {
        var c = e.container(keyedBy: K.self)
        switch self {
        case .vstack(let p, let ch): try c.encode("vstack", forKey: .type); try p.encode(to: e); try c.encode(ch, forKey: .children)
        case .hstack(let p, let ch): try c.encode("hstack", forKey: .type); try p.encode(to: e); try c.encode(ch, forKey: .children)
        case .zstack(let p, let ch): try c.encode("zstack", forKey: .type); try p.encode(to: e); try c.encode(ch, forKey: .children)
        case .grid(let cols, let sp, let ch): try c.encode("grid", forKey: .type); try c.encodeIfPresent(cols, forKey: .columns); try c.encodeIfPresent(sp, forKey: .spacing); try c.encode(ch, forKey: .children)
        case .card(let p, let ch): try c.encode("card", forKey: .type); try p.encode(to: e); try c.encode(ch, forKey: .child)
        case .scroll(let p, let ch): try c.encode("scroll", forKey: .type); try p.encode(to: e); try c.encode(ch, forKey: .child)
        case .forEach(let p, let ch): try c.encode("forEach", forKey: .type); try p.encode(to: e); try c.encode(ch, forKey: .child)
        case .when(let ex, let ch): try c.encode("when", forKey: .type); try c.encode(ex, forKey: .expr); try c.encode(ch, forKey: .child)
        case .spacer(let m): try c.encode("spacer", forKey: .type); try c.encodeIfPresent(m, forKey: .minLength)
        case .divider(let col, let op): try c.encode("divider", forKey: .type); try c.encodeIfPresent(col, forKey: .color); try c.encodeIfPresent(op, forKey: .opacity)
        case .text(let p): try c.encode("text", forKey: .type); try p.encode(to: e)
        case .rollingNumber(let p): try c.encode("rollingNumber", forKey: .type); try p.encode(to: e)
        case .timerText(let p): try c.encode("timerText", forKey: .type); try p.encode(to: e)
        case .icon(let p): try c.encode("icon", forKey: .type); try p.encode(to: e)
        case .badge(let p): try c.encode("badge", forKey: .type); try p.encode(to: e)
        case .shape(let p): try c.encode("shape", forKey: .type); try p.encode(to: e)
        case .vectorPath(let p): try c.encode("vectorPath", forKey: .type); try p.encode(to: e)
        case .silhouetteFill(let p): try c.encode("silhouetteFill", forKey: .type); try p.encode(to: e)
        case .ringGauge(let p): try c.encode("ringGauge", forKey: .type); try p.encode(to: e)
        case .progressBar(let p): try c.encode("progressBar", forKey: .type); try p.encode(to: e)
        case .sparkChart(let p): try c.encode("sparkChart", forKey: .type); try p.encode(to: e)
        case .dotMatrix(let p): try c.encode("dotMatrix", forKey: .type); try p.encode(to: e)
        case .link(let url, let ch): try c.encode("link", forKey: .type); try c.encode(url, forKey: .url); try c.encode(ch, forKey: .child)
        case .button(let a, let ch): try c.encode("button", forKey: .type); try c.encode(a, forKey: .action); try c.encode(ch, forKey: .child)
        case .doseAction: try c.encode("doseAction", forKey: .type)
        }
    }
}

nonisolated struct LayoutProps: Codable, Sendable, Equatable { var spacing, padding, paddingH, paddingV, width, height: Double?; var alignment: String?; var flex: Bool? }
nonisolated struct CardProps: Codable, Sendable, Equatable {
    var padding, paddingH, paddingV, cornerRadius, strokeWidth, shadowRadius, width, height: Double?
    var fill: FillSpec?
    var stroke, alignment: String?
    var flex: Bool?
    var offsetX, offsetY: Double?
}
nonisolated struct ScrollProps: Codable, Sendable, Equatable {
    enum Axis: String, Codable, Sendable { case vertical, horizontal }
    var axis: Axis?
    var maxHeight: Double?
    var showsIndicators: Bool?
}

nonisolated struct RowSort: Codable, Sendable, Equatable {
    enum Direction: String, Codable, Sendable { case asc, desc }
    let key: String
    var direction: Direction?
}

nonisolated struct ForEachProps: Codable, Sendable, Equatable {
    var source: String
    var filter: String?
    var sortBy: [RowSort]?
    var limit, pageSize: Int?
    /// `pageExpr` is the page to open on, with `$page.size` for the rows a
    /// page holds; `pageKey` keeps the page someone turned to.
    var pageExpr, pageKey, emptyText: String?
    /// Which hidden rows "+N more" counts, and where it goes.
    var overflowFilter: String?
    var overflowURL: WidgetRoute?
    var spacing: Double?

    var capacity: Int { min(limit ?? WidgetLimits.rows, pageSize ?? WidgetLimits.rows) }
}

// Only a direct list expands inside a Focus viewport. Snapshot and Focus use
// this same projection for layout, empty states, action visibility and budgets.
nonisolated extension RenderNode {
    func inViewport(focus: Bool) -> RenderNode {
        guard focus, case .forEach(var props, let child) = self else { return self }
        props.pageSize = nil
        props.pageExpr = nil
        props.pageKey = nil
        props.overflowURL = nil
        return .forEach(props, child)
    }
}
nonisolated struct TextProps: Codable, Sendable, Equatable { var content: String; var role, weight, design, color, label: String?; var size, tracking: Double?; var lineLimit: Int? }
nonisolated struct RollingProps: Codable, Sendable, Equatable { var value: String; var suffix, weight, design, color: String?; var size: Double?; var grouped: Bool? }
nonisolated struct TimerProps: Codable, Sendable, Equatable { var date: String; var style, weight, design, color: String?; var size: Double? }
nonisolated struct IconProps: Codable, Sendable, Equatable {
    var name: String
    var decorative, variableDraw: Bool?
    var variableValue, weight, color, secondaryColor, renderingMode: String?
    var size: Double?
    var offsetX, offsetY: Double?
}
nonisolated struct BadgeProps: Codable, Sendable, Equatable { var text: String; var icon, fill, textColor: String?; var cornerRadius: Double? }
nonisolated struct ShapeProps: Codable, Sendable, Equatable {
    var kind: String
    var fill: FillSpec?
    var stroke, trimTo: String?
    var cornerRadius, lineWidth, trimFrom, width, height: Double?
    var blur, offsetX, offsetY: Double?
}
nonisolated struct VectorProps: Codable, Sendable, Equatable {
    var path: String
    var fill: FillSpec?
    var stroke: String?
    var lineWidth, width, height: Double?
    var blur, offsetX, offsetY: Double?
}
nonisolated struct SilhouetteProps: Codable, Sendable, Equatable { var path, fraction: String; var colors: [String]; var emptyColor, stroke: String?; var strokeWidth, width, height: Double?; var animateWave: Bool? }
nonisolated struct RingProps: Codable, Sendable, Equatable {
    var fraction: String
    var colors: [String]
    var trackColor: String?
    var thickness, size: Double?
    var glow: Bool?
    var startAngle, sweep: Double?
    var showMarker: Bool?
    var markerColor: String?
    /// A tick on the scale, such as the average, and its colour.
    var referenceFraction, referenceColor: String?
}
nonisolated struct ProgressProps: Codable, Sendable, Equatable { var fraction: String; var colors: [String]; var trackColor: String?; var height, cornerRadius: Double? }
nonisolated struct SparkProps: Codable, Sendable, Equatable {
    /// The range as the report prints it, always neutral; one end may be missing.
    struct Band: Codable, Sendable, Equatable { var low, high: String? }

    /// The values, or the high ends when `mode` is `range`.
    var series: String
    /// The low ends of a `range` chart.
    var lowSeries: String?
    /// One `2026-01-14` per value: points then sit by date, not evenly.
    var dates: String?
    var band: Band?
    var colors: [String]
    var mode, baseline, referenceValue, labelColor, quietColor, summary: String?
    var smooth, accentLast: Bool?
    var height, spacing: Double?
    var labels: [String]?
}
nonisolated struct DotProps: Codable, Sendable, Equatable { var values: String; var columns: Int?; var activeColor, inactiveColor: String?; var dotSize, spacing: Double? }
