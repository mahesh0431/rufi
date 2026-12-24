import AppIntents
import WidgetKit
import SwiftUI

private nonisolated struct LiquidWaveShape: Shape, Sendable {
    var fraction, phase, amplitude: Double
    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(fraction, phase) }
        set { fraction = newValue.first; phase = newValue.second }
    }
    func path(in rect: CGRect) -> Path {
        let y0 = rect.maxY - min(max(fraction, 0), 1) * rect.height
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.maxY)); p.addLine(to: CGPoint(x: rect.minX, y: y0))
        for s in 0...28 {
            let t = Double(s) / 28
            let w = amplitude > 0 ? sin(t * .pi * 2.2 + phase) * amplitude + cos(t * .pi * 1.4 - phase * 0.7) * (amplitude * 0.45) : 0
            p.addLine(to: CGPoint(x: rect.minX + t * rect.width, y: y0 + w))
        }
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY)); p.closeSubpath()
        return p
    }
}

// MARK: - Style Tokens & Mode

nonisolated enum WidgetRenderMode: Sendable {
    case widgetKit(widgetId: String)
    case inApp(focus: Bool, onAction: @MainActor @Sendable (WidgetAction) -> Void)

    var isFocus: Bool { if case .inApp(let focus, _) = self { focus } else { false } }
    var isWidgetKit: Bool { if case .widgetKit = self { true } else { false } }
}

enum WidgetStyle {
    static func color(_ token: String?, scheme: ColorScheme) -> Color {
        guard let token, !token.isEmpty else { return .primary }
        let pair = token.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false)
        let raw = String(pair[scheme == .dark && pair.count == 2 ? 1 : 0])
        if raw.hasPrefix("#") {
            let s = raw.dropFirst()
            guard [6, 8].contains(s.utf8.count), let v = UInt64(s, radix: 16) else { return .primary }
            if s.count == 8 { return Color(red: Double((v >> 24) & 255) / 255, green: Double((v >> 16) & 255) / 255, blue: Double((v >> 8) & 255) / 255, opacity: Double(v & 255) / 255) }
            return Color(red: Double((v >> 16) & 255) / 255, green: Double((v >> 8) & 255) / 255, blue: Double(v & 255) / 255)
        }
        return switch raw {
        case "primary": .primary; case "secondary": .secondary; case "tertiary": Color(UIColor.tertiaryLabel)
        case "surface": color("#ffffff|#1a1a1e", scheme: scheme)
        case "surfaceElevated": color("#f5f6f8|#16161a", scheme: scheme)
        case "border": color("#e5e7eb|#2d2d34", scheme: scheme)
        case "accent": color("#1f7a8c|#5ac8d8", scheme: scheme)
        case "soft": color("#e4f3f6|#14333a", scheme: scheme)
        // One hue per signal, the same as its chart in the app (`Theme.chartHex`),
        // and a quiet, solid tone of it for the days before.
        case "sleep": color("#247b8c|#5ac8d8", scheme: scheme)
        case "steps": color("#4f46e5|#818cf8", scheme: scheme)
        case "restingHr": color("#c24a32|#f08a73", scheme: scheme)
        case "hrv": color("#2b7a54|#5ac18e", scheme: scheme)
        case "sleepQuiet": color("#a9ccd3|#2f626b", scheme: scheme)
        case "stepsQuiet": color("#bfbcf5|#474c86", scheme: scheme)
        case "clear": .clear
        default: .accentColor
        }
    }

    static func fill(_ spec: FillSpec?, scheme: ColorScheme, size: CGSize = .zero) -> AnyShapeStyle {
        guard let spec else { return AnyShapeStyle(.clear) }
        if let cols = spec.colors, !cols.isEmpty {
            let resolved = cols.map { color($0, scheme: scheme) }
            if spec.radial == true && size == .zero {
                return AnyShapeStyle(EllipticalGradient(colors: resolved, endRadiusFraction: 0.65))
            }
            if spec.radial == true { return AnyShapeStyle(RadialGradient(colors: resolved, center: .center, startRadius: 0, endRadius: max(size.width, size.height) * 0.65)) }
            if spec.angular == true { return AnyShapeStyle(AngularGradient(colors: resolved, center: .center)) }
            let r = (spec.angle ?? 135) * .pi / 180
            return AnyShapeStyle(LinearGradient(colors: resolved, startPoint: UnitPoint(x: 0.5 - cos(r) * 0.5, y: 0.5 - sin(r) * 0.5), endPoint: UnitPoint(x: 0.5 + cos(r) * 0.5, y: 0.5 + sin(r) * 0.5)))
        }
        return AnyShapeStyle(color(spec.color, scheme: scheme))
    }

    static func font(role: String?, size: Double?, weight: String?, design: String?) -> Font {
        let w: Font.Weight = switch weight { case "ultraLight": .ultraLight; case "light": .light; case "medium": .medium; case "semibold": .semibold; case "bold": .bold; case "heavy": .heavy; case "black": .black; default: .regular }
        let d: Font.Design = switch design { case "rounded": .rounded; case "monospaced": .monospaced; case "serif": .serif; default: .default }
        if let size { return .system(size: size, weight: w, design: d) }
        let s: Font.TextStyle = switch role { case "largeTitle": .largeTitle; case "title": .title; case "title2": .title2; case "title3": .title3; case "headline": .headline; case "subheadline": .subheadline; case "callout": .callout; case "footnote": .footnote; case "caption": .caption; case "caption2": .caption2; default: .body }
        return .system(s, design: d, weight: w)
    }

    static func hAlign(_ s: String?) -> HorizontalAlignment { s == "leading" ? .leading : s == "trailing" ? .trailing : .center }
    static func vAlign(_ s: String?) -> VerticalAlignment { s == "top" ? .top : s == "bottom" ? .bottom : .center }
    static func align(_ s: String?) -> Alignment {
        switch s { case "topLeading": .topLeading; case "top": .top; case "topTrailing": .topTrailing; case "leading": .leading; case "trailing": .trailing; case "bottomLeading": .bottomLeading; case "bottom": .bottom; case "bottomTrailing": .bottomTrailing; default: .center }
    }
}

// MARK: - Zero-AnyView Recursive SwiftUI Renderer

struct RufiWidgetView: View {
    let spec: WidgetSpec
    let providers: [String: WidgetValue]
    let localState: [String: String]
    let contentMargin: CGFloat
    let mode: WidgetRenderMode
    init(spec: WidgetSpec, providers: [String: WidgetValue], localState: [String: String], mode: WidgetRenderMode, contentMargin: CGFloat = 0) {
        self.contentMargin = contentMargin
        self.spec = spec; self.providers = providers; self.localState = localState; self.mode = mode
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.redactionReasons) private var redaction

    var body: some View {
        if let route = spec.widgetURL, !redaction.contains(.privacy) {
            content.widgetURL(mode.isWidgetKit ? route.runtimeURL : nil)
        } else {
            content
        }
    }

    // A Home Screen design hangs from the top, where its art expects it.
    // The Lock Screen's small shapes, and a lone line, sit in the middle.
    private var startsAtTop: Bool { contentMargin > 0 && !spec.isNotice }

    private var content: some View {
        Group {
            if redaction.contains(.privacy) {
                Label("Rufi", systemImage: "lock.fill").font(.caption)
            } else {
                let context = ExprContext(providers: providers, local: localState, isFocus: mode.isFocus, accessibility: typeSize.isAccessibilitySize)
                if spec.root.hasContent(in: context) {
                    RenderNodeView(node: spec.root, ctx: context, mode: mode)
                        .environment(\.minimalWidget, spec.id.hasPrefix("minimal-"))
                        .modifier(PrivateUnlessLoading(loading: redaction.contains(.placeholder)))
                        .frame(maxHeight: .infinity, alignment: startsAtTop ? .top : .center)
                } else {
                    VStack(spacing: 3) {
                        Text(spec.title).font(.caption.bold())
                        Text("No data").font(.caption2)
                    }.privacySensitive()
                }
            }
        }
        .transaction { transaction in
            if reduceMotion {
                transaction.animation = nil
                transaction.disablesAnimations = true
            }
        }
        .minimumScaleFactor(0.75)
        .padding(contentMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            if !mode.isWidgetKit { backgroundLayer }
        }
    }

    var backgroundLayer: some View {
        WidgetBackground(spec: spec, providers: providers, localState: localState, mode: mode)
    }
}

/// `privacySensitive` undoes iOS's loading placeholder, whichever value it is
/// given, and a loading widget has only the example to hide.
private struct PrivateUnlessLoading: ViewModifier {
    let loading: Bool

    func body(content: Content) -> some View {
        if loading { content } else { content.privacySensitive() }
    }
}

// Use an overlay so even oversized art cannot change the content proposal.
private struct WidgetBackground: View {
    let spec: WidgetSpec
    let providers: [String: WidgetValue]
    let localState: [String: String]
    let mode: WidgetRenderMode
    @Environment(\.widgetRenderingMode) private var renderingMode
    @Environment(\.redactionReasons) private var redaction
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if renderingMode == .fullColor {
            let fallback = mode.isWidgetKit ? FillSpec(color: "surface") : nil
            Rectangle().fill(WidgetStyle.fill(spec.background ?? fallback, scheme: scheme))
                .overlay {
                    if !redaction.contains(.privacy), let art = spec.backgroundArt {
                        let context = ExprContext(providers: providers, local: localState,
                                                  isFocus: mode.isFocus, accessibility: typeSize.isAccessibilitySize)
                        RenderNodeView(node: art, ctx: context, mode: mode)
                            .privacySensitive()
                    }
                }
                .clipped()
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

nonisolated extension RenderNode {
    func hasContent(in context: ExprContext) -> Bool {
        switch self {
        case .spacer, .divider: return false
        case .when(let condition, let child):
            return context.evalBool(condition) && child.hasContent(in: context)
        case .scroll(_, let child):
            return child.inViewport(focus: context.isFocus).hasContent(in: context)
        case .forEach(let props, let child):
            return props.emptyText != nil || context.rows(props).contains { row in
                child.hasContent(in: context.binding(row.fields))
            }
        case .card(_, let child), .button(_, let child), .link(_, let child): return child.hasContent(in: context)
        case .vstack(_, let nodes), .hstack(_, let nodes), .zstack(_, let nodes), .grid(_, _, let nodes):
            return nodes.contains { $0.hasContent(in: context) }
        default: return true
        }
    }
}

extension EnvironmentValues {
    @Entry var minimalWidget = false
    @Entry var widgetSnapshot: RufiWidgetSnapshot? = nil
    /// Half the space between two rows, which a row's button can take without
    /// reaching into the next one.
    @Entry var rowReach: CGFloat = 8
}

private struct RenderNodeView: View {
    @Environment(\.minimalWidget) private var minimal
    let node: RenderNode, ctx: ExprContext, mode: WidgetRenderMode
    var listAxis: ScrollProps.Axis = .vertical
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var renderingMode
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        switch node {
        case .vstack(let p, let kids):
            VStack(alignment: WidgetStyle.hAlign(p.alignment), spacing: p.spacing ?? 6) {
                ForEach(Array(kids.enumerated()), id: \.offset) { _, ch in RenderNodeView(node: ch, ctx: ctx, mode: mode) }
            }.applyLayout(p)
        case .hstack(let p, let kids):
            HStack(alignment: WidgetStyle.vAlign(p.alignment), spacing: p.spacing ?? 6) {
                ForEach(Array(kids.enumerated()), id: \.offset) { _, ch in RenderNodeView(node: ch, ctx: ctx, mode: mode) }
            }.applyLayout(p)
        case .zstack(let p, let kids):
            ZStack(alignment: WidgetStyle.align(p.alignment)) {
                ForEach(Array(kids.enumerated()), id: \.offset) { _, ch in RenderNodeView(node: ch, ctx: ctx, mode: mode) }
            }.applyLayout(p)
        case .grid(let cols, let sp, let kids):
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: sp ?? 6), count: min(12, max(1, cols ?? 2))), spacing: sp ?? 6) {
                ForEach(Array(kids.enumerated()), id: \.offset) { _, ch in RenderNodeView(node: ch, ctx: ctx, mode: mode) }
            }
        case .card(let p, let ch):
            let r = p.cornerRadius ?? 14
            RenderNodeView(node: ch, ctx: ctx, mode: mode)
                .padding(.horizontal, p.paddingH ?? p.padding ?? 12).padding(.vertical, p.paddingV ?? p.padding ?? 10)
                .frame(width: p.width.map { CGFloat($0) }, height: p.height.map { CGFloat($0) }, alignment: WidgetStyle.align(p.alignment))
                .frame(maxWidth: p.flex == true ? .infinity : nil, alignment: WidgetStyle.align(p.alignment))
                .background(RoundedRectangle(cornerRadius: r, style: .continuous).fill(WidgetStyle.fill(p.fill, scheme: scheme)).opacity(renderingMode == .fullColor ? 1 : 0.18))
                .overlay(RoundedRectangle(cornerRadius: r, style: .continuous).strokeBorder(WidgetStyle.color(p.stroke, scheme: scheme), lineWidth: p.strokeWidth ?? (p.stroke == nil ? 0 : 1)).opacity(renderingMode == .fullColor ? 1 : 0.18))
                .shadow(color: .black.opacity(p.shadowRadius != nil ? 0.14 : 0), radius: p.shadowRadius ?? 0, y: 4)
                .artEffects(x: p.offsetX, y: p.offsetY)
        case .scroll(let p, let child):
            let content = RenderNodeView(node: child.inViewport(focus: mode.isFocus), ctx: ctx,
                                         mode: mode, listAxis: p.axis ?? .vertical)
            if mode.isFocus {
                ScrollView(p.axis == .horizontal ? .horizontal : .vertical) { content }
                    .scrollIndicators(p.showsIndicators == false ? .hidden : .automatic)
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(maxHeight: p.maxHeight.map { CGFloat($0) }, alignment: .topLeading)
            } else {
                content.frame(maxWidth: .infinity, maxHeight: p.maxHeight.map { CGFloat($0) },
                              alignment: p.axis == .horizontal ? .top : .topLeading)
                    .clipped()
            }
        case .forEach(let p, let tmpl):
            ListNodeView(props: p, template: tmpl, page: ctx.page(p), ctx: ctx, mode: mode, axis: listAxis)
        case .when(let ex, let ch):
            if ctx.evalBool(ex) { RenderNodeView(node: ch, ctx: ctx, mode: mode) }
        case .spacer(let m):
            Spacer(minLength: m.map { CGFloat($0) })
        case .divider(let col, let op):
            Rectangle().fill(WidgetStyle.color(col ?? "border", scheme: scheme).opacity(op ?? 1)).frame(height: 1)
        case .text(let p):
            Text(ctx.evalString(p.content))
                .font(WidgetStyle.font(role: p.role, size: p.size.map { $0 * scale }, weight: p.weight, design: p.design))
                .tracking(p.tracking ?? 0).lineLimit(p.lineLimit ?? 1)
                // A line shrinks to fit a width, never because its column is short.
                .fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(WidgetStyle.color(p.color.map { ctx.evalString($0) }, scheme: scheme))
                .accessibilityLabel(Text(ctx.evalString(p.label ?? "")), isEnabled: p.label != nil)
                .invalidatableContent(p.content.countsDoses)
        case .rollingNumber(let p):
            let v = ctx.evalDoubleOptional(p.value)
            let integer = v.flatMap { Int(exactly: $0.rounded()) }
            let str = (integer.map { p.grouped == true ? $0.formatted() : String($0) } ?? "—") + (p.suffix ?? "")
            Text(str).monospacedDigit().font(WidgetStyle.font(role: nil, size: (p.size ?? 24) * scale, weight: p.weight ?? "bold", design: p.design ?? "rounded"))
                .foregroundStyle(renderingMode == .fullColor ? WidgetStyle.color(p.color, scheme: scheme) : .primary)
                .contentTransition(.numericText(value: v ?? 0)).animation(.snappy(duration: 0.35), value: v)

        case .timerText(let p):
            let raw = ctx.evalString(p.date)
            let dt = (try? Date(raw, strategy: .iso8601)) ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(raw))
            let st: Text.DateStyle = p.style == "timer" ? .timer : p.style == "offset" ? .offset : .relative
            (dt.map { Text($0, style: st) } ?? Text("—")).font(WidgetStyle.font(role: nil, size: (p.size ?? 12) * scale, weight: p.weight ?? "semibold", design: p.design ?? "monospaced"))
                .foregroundStyle(renderingMode == .fullColor ? WidgetStyle.color(p.color, scheme: scheme) : .primary)
        case .icon(let p):
            IconNodeView(p: p, ctx: ctx, scheme: scheme)
                .widgetAccentable()
                .accessibilityHidden(p.decorative == true)
                .artEffects(x: p.offsetX, y: p.offsetY)
        case .badge(let p):
            HStack(spacing: 4) {
                if let ic = p.icon { Image(systemName: ctx.evalString(ic)).font(.system(size: 11 * scale, weight: .bold)) }
                Text(ctx.evalString(p.text)).font(.system(size: 11 * scale, weight: .semibold, design: .rounded))
            }
            .foregroundStyle(renderingMode == .fullColor ? WidgetStyle.color(p.textColor.map { ctx.evalString($0) }, scheme: scheme) : .primary)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: p.cornerRadius ?? 999, style: .continuous).fill(WidgetStyle.color(p.fill.map { ctx.evalString($0) } ?? "soft", scheme: scheme)).opacity(renderingMode == .fullColor ? 1 : 0.2))
            .invalidatableContent(p.text.countsDoses)
        case .shape(let p):
            ShapeNodeView(p: p, ctx: ctx, scheme: scheme)
                .artEffects(x: p.offsetX, y: p.offsetY, blur: p.blur)
        case .vectorPath(let p):
            let s = NormalizedVectorPath(pathData: p.path)
            ZStack {
                if let f = p.fill { s.fill(WidgetStyle.fill(f, scheme: scheme)) }
                if let st = p.stroke { s.stroke(WidgetStyle.color(st, scheme: scheme), style: StrokeStyle(lineWidth: p.lineWidth ?? 2, lineCap: .round, lineJoin: .round)) }
            }.frame(width: p.width.map { CGFloat($0) }, height: p.height.map { CGFloat($0) })
            .artEffects(x: p.offsetX, y: p.offsetY, blur: p.blur)
        case .silhouetteFill(let p):
            SilhouetteNodeView(p: p, fraction: min(max(ctx.evalDoubleOptional(p.fraction) ?? 0, 0), 1), inFocus: mode.isFocus, scheme: scheme)
        case .ringGauge(let p):
            // The reading beside or inside it says the same in words.
            RingNodeView(p: p, value: ctx.evalDoubleOptional(p.fraction),
                         reference: p.referenceFraction.flatMap { ctx.evalDoubleOptional($0) })
                .invalidatableContent(p.fraction.countsDoses)
                .accessibilityHidden(true)
        case .progressBar(let p):
            let frac = min(max(ctx.evalDoubleOptional(p.fraction) ?? 0, 0), 1)
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    RoundedRectangle(cornerRadius: p.cornerRadius ?? 999).fill(WidgetStyle.color(p.trackColor ?? "border", scheme: scheme))
                    RoundedRectangle(cornerRadius: p.cornerRadius ?? 999)
                        .fill(LinearGradient(colors: p.colors.map { renderingMode == .fullColor ? WidgetStyle.color($0, scheme: scheme) : .primary }, startPoint: .leading, endPoint: .trailing))
                        .widgetAccentable().frame(width: max(0, g.size.width * frac)).animation(.spring(response: 0.45, dampingFraction: 0.8), value: frac)
                }
            }.frame(height: p.height ?? 8)
            .invalidatableContent(p.fraction.countsDoses)
            .accessibilityHidden(true)
        case .sparkChart(let p):
            SparkNodeView(p: p, values: ctx.evalSeries(p.series), scheme: scheme,
                          summary: ctx.evalString(p.summary ?? "Chart"), lows: p.lowSeries.map { ctx.evalSeries($0) },
                          dates: p.dates.map { ctx.evalWords($0) },
                          band: p.band.map { ($0.low.flatMap(ctx.evalDoubleOptional), $0.high.flatMap(ctx.evalDoubleOptional)) },
                          labels: p.labels?.map { ctx.evalString($0) },
                          referenceValue: p.referenceValue.flatMap { ctx.evalDoubleOptional($0) })
        case .dotMatrix(let p):
            let vals = ctx.evalBoolSeries(p.values), sz = p.dotSize ?? 10, sp = p.spacing ?? 5
            let on = WidgetStyle.color(p.activeColor ?? "accent", scheme: scheme), off = WidgetStyle.color(p.inactiveColor ?? "border", scheme: scheme)
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(sz), spacing: sp), count: min(12, max(1, p.columns ?? 7))), alignment: .leading, spacing: sp) {
                ForEach(Array(vals.enumerated()), id: \.offset) { _, sample in
                    let active = sample == true
                    Circle().fill(active ? on : off).widgetAccentable(active).opacity(sample == nil ? 0 : (active || renderingMode == .fullColor ? 1 : 0.2)).frame(width: sz, height: sz).shadow(color: active ? on.opacity(0.35) : .clear, radius: 2)
                }
            }
        case .link(let route, let ch):
            Link(destination: route.runtimeURL) { RenderNodeView(node: ch, ctx: ctx, mode: mode) }
                .buttonStyle(.plain)
        case .button(let act, let ch):
            let selected = act.op == "setTab" && act.key.flatMap { ctx.local[$0] } == act.value
            ActionButton(action: ctx.resolve(act), mode: mode) {
                RenderNodeView(node: ch, ctx: ctx, mode: mode)
                    .background(alignment: .bottom) {
                        if selected {
                            if minimal {
                                Rectangle().fill(WidgetStyle.color(act.tint ?? "accent", scheme: scheme))
                                    .widgetAccentable()
                                    .frame(height: 2).padding(.horizontal, 10)
                            } else {
                                Capsule().fill(.secondary.opacity(0.14))
                            }
                        }
                    }
            }
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityLabel(Text(ctx.evalString(act.label ?? "")), isEnabled: act.label != nil)
        case .doseAction:
            if let dose = ctx.dose {
                let home = ctx.evalBool("$medium") || ctx.evalBool("$large")
                let due = dose.state == .open && ctx.evalBool("$item.past")
                DoseControl(dose: dose, day: ctx.evalString("$doses.today.day"), mode: mode, home: home, showClock: due)
            }
        }
    }
}

private nonisolated extension String {
    /// Changes when a dose is logged, so iOS dims it until the new count is in.
    var countsDoses: Bool { contains("doses.today.") }
}

private struct RingNodeView: View {
    let p: RingProps
    let value, reference: Double?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var renderingMode

    var body: some View {
        let fraction = min(max(value ?? 0, 0), 1)
        let size = p.size ?? 88, thickness = p.thickness ?? 12
        let start = p.startAngle ?? -90, sweep = p.sweep ?? 360
        let stroke = StrokeStyle(lineWidth: thickness, lineCap: .round)
        let fullColor = renderingMode == .fullColor
        let colors = p.colors.map { fullColor ? WidgetStyle.color($0, scheme: scheme) : .primary }
        let base = colors.first ?? .cyan
        let track = fullColor ? WidgetStyle.color(p.trackColor, scheme: scheme).opacity(p.trackColor == nil ? 0.16 : 1)
            : .primary.opacity(0.24)
        ZStack {
            Circle().trim(from: 0, to: sweep / 360)
                .stroke(track, style: stroke)
                .rotationEffect(.degrees(start))
            Circle().trim(from: 0, to: fraction * sweep / 360)
                .stroke(AngularGradient(colors: colors + [base], center: .center), style: stroke)
                .rotationEffect(.degrees(start))
                .widgetAccentable()
                .shadow(color: fullColor && (p.glow ?? true) ? base.opacity(0.45) : .clear, radius: 4)
            if let reference {
                let radians = (start + min(max(reference, 0), 1) * sweep) * .pi / 180
                Capsule().fill(fullColor ? WidgetStyle.color(p.referenceColor, scheme: scheme) : .primary)
                    .frame(width: thickness + 7, height: 2)
                    .rotationEffect(.radians(radians))
                    .offset(x: cos(radians) * size / 2, y: sin(radians) * size / 2)
            }
            if p.showMarker == true, fraction > 0.01 {
                let radians = (start + fraction * sweep) * .pi / 180
                let diameter = max(thickness + 2, 7)
                let marker = p.markerColor.map { WidgetStyle.color($0, scheme: scheme) } ?? base
                Circle().fill(fullColor ? marker : .primary)
                    .frame(width: diameter, height: diameter)
                    .shadow(color: fullColor ? marker.opacity(0.6) : .clear, radius: 3)
                    .offset(x: cos(radians) * size / 2, y: sin(radians) * size / 2)
                    .widgetAccentable()
            }
        }
        .frame(width: size, height: size)
        .animation(.spring(response: 0.55, dampingFraction: 0.8), value: fraction)
    }
}

private struct DoseControl: View {
    let dose: WidgetDose
    let day: String
    let mode: WidgetRenderMode
    let home, showClock: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetSnapshot) private var snapshot

    var body: some View {
        HStack(spacing: 5) {
            if home {
                Image(systemName: "clock.fill").font(.caption2)
                    .opacity(showClock ? 1 : 0)
                    .foregroundStyle(WidgetStyle.color("#a4630a|#f5b041", scheme: scheme))
                    .accessibilityHidden(true)
            }
            Group {
                if home {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 6) {
                            Text(dose.time).fontWeight(.semibold).monospacedDigit().opacity(0.72)
                            Text(dose.label).fontWeight(.medium)
                        }.fixedSize()
                        stacked
                    }
                } else { stacked }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityHidden(true)
            control
        }
        .font(.caption).lineLimit(1)
    }

    /// The Lock Screen has room for one dose, so its name is as large as it can be.
    private var stacked: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(dose.name).font(home ? .caption : .subheadline).fontWeight(home ? .medium : .semibold)
                .fontWidth(home ? .standard : .condensed).lineLimit(home ? 1 : 2).allowsTightening(true)
            Text([dose.time, dose.strength].compactMap { $0 }.joined(separator: " · "))
                .font(home ? .caption2 : .caption).monospacedDigit().foregroundStyle(.primary.opacity(0.72))
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var control: some View {
        if let action = dose.action {
            switch mode {
            case .widgetKit(let id):
                if let snapshot {
                    // Not a Toggle, whose row can stay half faded on iOS 27 until the next touch, and
                    // no `invalidatableContent`, which takes the tap away from the button.
                    Button(intent: RunHealthHookIntent(id: id, snapshot: snapshot, day: day, dose: dose)) {
                        DoseLabel(dose: dose)
                    }
                    .buttonStyle(.plain)
                }
            case .inApp(_, let run):
                Button { run(action) } label: { DoseLabel(dose: dose) }.buttonStyle(.plain)
            }
        } else { DoseLabel(dose: dose) }
    }
}

private struct DoseLabel: View {
    let dose: WidgetDose
    @Environment(\.colorScheme) private var scheme
    @Environment(\.rowReach) private var reach

    var body: some View {
        let tint = WidgetStyle.color(dose.state == .taken ? "#045C45|#62dab0" : "#17606e|#5ac8d8", scheme: scheme)
        let live = dose.action != nil
        HStack(spacing: 3) {
            if dose.state == .taken { Image(systemName: "checkmark") }
            Text(dose.status)
        }
        .fontWeight(.semibold)
        .foregroundStyle(live ? tint : Color.primary.opacity(0.72))
        .fixedSize(horizontal: true, vertical: false)
        .padding(.horizontal, live ? 7 : 0)
        .frame(minWidth: 48, minHeight: 26)
        .background(tint.opacity(live ? 0.14 : 0), in: Capsule())
        .widgetAccentable(live)
        .frame(minHeight: 29)
        .contentShape(Reach(x: 8, y: reach))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(dose.label), \(dose.time), \(dose.state == .taken ? "Taken, " : "")\(dose.status)")
    }
}

/// A touch area larger than what is drawn.
private nonisolated struct Reach: Shape {
    let x, y: CGFloat
    func path(in rect: CGRect) -> Path { Path(rect.insetBy(dx: -x, dy: -y)) }
}

// MARK: - Focused Subviews

private struct ListNodeView: View {
    @Environment(\.minimalWidget) private var minimal
    let props: ForEachProps, template: RenderNode, page: ExprContext.Page
    let ctx: ExprContext, mode: WidgetRenderMode, axis: ScrollProps.Axis
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if page.rows.isEmpty, let empty = props.emptyText {
                Text(ctx.evalString(empty)).font(.caption).foregroundStyle(.primary.opacity(0.72))
            }
            if axis == .horizontal {
                HStack(spacing: props.spacing ?? 6) { rows }
            } else {
                VStack(alignment: .leading, spacing: props.spacing ?? 6) { rows }
            }
            if page.overflowCount > 0 {
                let more = Text("+\(page.overflowCount) more").font(.caption.weight(.semibold))
                    .invalidatableContent()
                if let url = props.overflowURL {
                    Link(destination: url.runtimeURL) {
                        more.foregroundStyle(WidgetStyle.color("#17606e|#5ac8d8", scheme: scheme))
                            .padding(.leading, 17) // Under the times, past the clock.
                            .frame(minWidth: 61, minHeight: 24, alignment: .leading).contentShape(Reach(x: 8, y: 8))
                    }
                    .buttonStyle(.plain)
                } else {
                    more.foregroundStyle(.primary.opacity(0.72))
                }
            }
            if let key = props.pageKey, page.last > 0 {
                Spacer(minLength: 0)
                let arrows = page.arrows(key: key)
                HStack(spacing: 8) {
                    arrow(arrows[0], next: false, disabled: page.index == 0)
                    Text("\(page.index + 1) / \(page.last + 1)")
                        .font(.caption2.monospacedDigit().weight(.medium))
                        .foregroundStyle(.primary.opacity(0.72))
                    arrow(arrows[1], next: true, disabled: page.index == page.last)
                }
                .frame(maxWidth: .infinity)
            }
        }
    }

    private var rows: some View {
        ForEach(page.rows) { row in
            RenderNodeView(node: template, ctx: ctx.binding(row.fields), mode: mode)
                .environment(\.rowReach, page.rows.count > 1 ? min(8, (props.spacing ?? 6) / 2) : 8)
        }
        .animation(reduceMotion ? nil : .smooth(duration: 0.42), value: page.rows.map(\.id))
    }

    private func arrow(_ action: WidgetAction, next: Bool, disabled: Bool) -> some View {
        ActionButton(action: action, mode: mode) {
            Image(systemName: next ? "chevron.forward" : "chevron.backward")
                .font(.caption2.bold())
                .frame(width: 44, height: 32)
                .background(.secondary.opacity(minimal ? 0 : 0.12), in: Capsule())
        }
        .accessibilityLabel(next ? "Next page" : "Previous page")
        .disabled(disabled)
        .opacity(disabled ? 0.35 : 1)
    }
}

private struct ActionButton<Label: View>: View {
    @Environment(\.widgetSnapshot) private var snapshot
    @Environment(\.dynamicTypeSize) private var typeSize
    let action: WidgetAction, mode: WidgetRenderMode
    @ViewBuilder let label: () -> Label
    var body: some View {
        // The whole control answers a tap, its empty parts and a little around it too.
        let target = label().contentShape(Reach(x: 1.5, y: 10))
        switch mode {
        case .widgetKit(let wid):
            Button(intent: SetWidgetUIStateIntent(id: wid, action: action, owner: snapshot?.ownerScope ?? "",
                                                  accessibility: typeSize.isAccessibilitySize)) { target }.buttonStyle(.plain)
        case .inApp(_, let onAction):
            Button { onAction(action) } label: { target }.buttonStyle(.plain)
        }
    }
}

private struct IconNodeView: View {
    @ScaledMetric private var scale: CGFloat = 1
    let p: IconProps, ctx: ExprContext, scheme: ColorScheme
    var body: some View {
        let primary = WidgetStyle.color(p.color.map { ctx.evalString($0) }, scheme: scheme)
        let img = Image(systemName: ctx.evalString(p.name), variableValue: p.variableValue.flatMap { ctx.evalDoubleOptional($0) }.map { min(max($0, 0), 1) })
            .symbolVariableValueMode(p.variableDraw == true ? .draw : nil)
            .font(WidgetStyle.font(role: nil, size: (p.size ?? 16) * scale, weight: p.weight ?? "semibold", design: nil))
        switch p.renderingMode {
        case "hierarchical": img.symbolRenderingMode(.hierarchical).foregroundStyle(primary)
        case "palette": img.symbolRenderingMode(.palette).foregroundStyle(primary, WidgetStyle.color(p.secondaryColor.map { ctx.evalString($0) } ?? "secondary", scheme: scheme))
        case "multicolor": img.symbolRenderingMode(.multicolor)
        default: img.symbolRenderingMode(.monochrome).foregroundStyle(primary)
        }
    }
}

private struct SilhouetteNodeView: View {
    @Environment(\.scenePhase) private var phase
    let p: SilhouetteProps, fraction: Double, inFocus: Bool, scheme: ColorScheme
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.widgetRenderingMode) private var renderingMode
    var body: some View {
        let outline = NormalizedVectorPath(pathData: p.path)
        let grad = LinearGradient(colors: p.colors.map { WidgetStyle.color($0, scheme: scheme) }, startPoint: .top, endPoint: .bottom)
        ZStack {
            outline.fill(WidgetStyle.color(p.emptyColor ?? "surfaceElevated", scheme: scheme))
                .opacity(renderingMode == .fullColor ? 1 : 0.18)
            GeometryReader { proxy in
                let bounds = outline.path(in: CGRect(origin: .zero, size: proxy.size)).boundingRect
                if phase == .active && inFocus && !reducedMotion && p.animateWave == true {
                    TimelineView(.animation(minimumInterval: 1.0 / 30)) { timeline in
                        LiquidWaveShape(fraction: fraction, phase: timeline.date.timeIntervalSinceReferenceDate * 2.4,
                                        amplitude: (0.03...0.97).contains(fraction) ? 2.4 : 0)
                            .fill(grad)
                    }
                    .frame(width: bounds.width, height: bounds.height)
                    .offset(x: bounds.minX, y: bounds.minY)
                } else {
                    Rectangle().fill(grad)
                        .frame(width: bounds.width, height: bounds.height * fraction)
                        .offset(x: bounds.minX, y: bounds.maxY - bounds.height * fraction)
                }
            }
            .clipShape(outline)
            .widgetAccentable()
            outline.fill(LinearGradient(colors: [.white.opacity(0.28), .clear, .clear], startPoint: .leading, endPoint: .trailing)).blendMode(.overlay)
            outline.stroke(WidgetStyle.color(p.stroke ?? "border", scheme: scheme), style: StrokeStyle(lineWidth: p.strokeWidth ?? 2, lineCap: .round, lineJoin: .round))
        }.frame(width: p.width ?? 68, height: p.height ?? 92)
    }
}

private struct ShapeNodeView: View {
    let p: ShapeProps, ctx: ExprContext, scheme: ColorScheme
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let to = p.trimTo.map { min(max(ctx.evalDoubleOptional($0) ?? 0, 0), 1) } ?? 1
        GeometryReader { geometry in
            let fill = WidgetStyle.fill(p.fill, scheme: scheme, size: geometry.size)
            let shape = switch p.kind {
            case "circle": AnyShape(Circle().trim(from: p.trimFrom ?? 0, to: to))
            case "capsule": AnyShape(Capsule())
            default: AnyShape(RoundedRectangle(cornerRadius: p.cornerRadius ?? 8, style: .continuous))
            }
            shape.fill(fill).opacity(mode == .fullColor ? 1 : 0.18)
                .overlay(shape.stroke(WidgetStyle.color(p.stroke, scheme: scheme), lineWidth: p.lineWidth ?? 0))
        }
        .frame(width: p.width.map { CGFloat($0) }, height: p.height.map { CGFloat($0) })
    }
}

private extension View {
    @ViewBuilder func artEffects(x: Double?, y: Double?, blur: Double? = nil) -> some View {
        if let blur, blur > 0 {
            self.blur(radius: blur).offset(x: x ?? 0, y: y ?? 0)
        } else if x != nil || y != nil {
            self.offset(x: x ?? 0, y: y ?? 0)
        } else {
            self
        }
    }

    @ViewBuilder func applyLayout(_ p: LayoutProps) -> some View {
        self.padding(.horizontal, p.paddingH ?? p.padding ?? 0).padding(.vertical, p.paddingV ?? p.padding ?? 0)
            .frame(width: p.width.map { CGFloat($0) }, height: p.height.map { CGFloat($0) })
            .frame(maxWidth: p.flex == true ? .infinity : nil, alignment: WidgetStyle.align(p.alignment))
    }
}
