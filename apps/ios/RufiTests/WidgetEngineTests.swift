import SwiftUI
import Testing
import WidgetKit
@testable import Rufi

@MainActor
struct WidgetEngineTests {
    /// While iOS loads a widget, its example readings are only shapes.
    @Test func aLoadingWidgetShowsNoWords() throws {
        func picture(_ reading: String, _ reasons: RedactionReasons) throws -> Data {
            // The same width, so only the words differ.
            let spec = WidgetSpec(id: "loading", title: "Loading", root: .text(.init(content: reading, design: "monospaced")))
            let view = RufiWidgetView(spec: spec, providers: [:], localState: [:], mode: .inApp(focus: false) { _ in })
                .environment(\.redactionReasons, reasons)
                .frame(width: 158, height: 158)
            return try #require(ImageRenderer(content: view).uiImage?.pngData())
        }
        #expect(try picture("7h 32m", []) != picture("6h 10m", []))
        #expect(try picture("7h 32m", .placeholder) == picture("6h 10m", .placeholder))
    }

    @Test func allFamiliesDecodeBoundedBundledDesigns() throws {
        #expect(WidgetSpecLibrary.specs.count == 16)
        for style in WidgetVisualStyle.allCases {
            for kind in RufiWidgetKind.allCases {
                for family in kind.families {
                    let id = try #require(kind.design(family, style: style))
                    let spec = try WidgetSpecLibrary.load(id)
                    #expect(WidgetSpecLibrary.specs[id] == spec)
                    #expect(RufiWidgetKind.matching(id) == kind)
                    #expect(try JSONDecoder().decode(WidgetSpec.self, from: JSONEncoder().encode(spec)) == spec)
                }
            }
            #expect(RufiWidgetKind.sleep.design(.systemLarge, style: style) == nil)
        }
        // A placed Lock Screen widget keeps working under its old name.
        #expect(WidgetSpecLibrary.design("minimal-sleep-circular")?.id == "sleep-circular")
        #expect(WidgetSpecLibrary.design("visual-nothing") == nil)
        let long = String(repeating: "é", count: 33)
        let leaf = #"{"type":"text","content":"x"}"#
        let deep = (0..<15).reduce(leaf) { child, _ in #"{"type":"when","expr":"true","child":\#(child)}"# }
        for node in [
            deep, #"{"type":"doseAction"}"#,
            #"{"type":"forEach","source":"$other","child":{"type":"doseAction"}}"#,
            #"{"type":"button","action":{"kind":"hook","name":"doses.log"},"child":\#(leaf)}"#,
            #"{"type":"button","action":{"kind":"local","op":"set","key":"x","value":"\#(long)"},"child":\#(leaf)}"#,
            #"{"type":"forEach","source":"$x","child":{"type":"forEach","source":"$x","child":\#(leaf)}}"#
        ] {
            #expect(throws: (any Error).self) {
                try WidgetSpecLibrary.decode(#"{"id":"a","title":"A","root":\#(node)}"#)
            }
        }
        #expect(throws: SpecError.self) {
            try WidgetSpecLibrary.decode(#"{"id":"a","title":"A","defaultLocalState":{"x":"\#(long)"},"root":\#(leaf)}"#)
        }
        #expect(throws: SpecError.self) { try WidgetSpecLibrary.decode(String(repeating: " ", count: 32769)) }
    }

    @Test func backgroundArtHasIndependentLimitsAndNoControls() throws {
        let leaf = RenderNode.shape(.init(kind: "circle"))
        func stack(_ count: Int) -> RenderNode {
            .zstack(.init(), Array(repeating: leaf, count: count - 1))
        }
        func validate(_ art: RenderNode, root: RenderNode = .spacer(nil)) throws {
            let spec = WidgetSpec(id: "test", title: "Test", backgroundArt: art, root: root)
            _ = try JSONDecoder().decode(WidgetSpec.self, from: JSONEncoder().encode(spec))
        }
        try validate(stack(48), root: stack(128))
        #expect(throws: SpecError.self) { try validate(stack(49)) }
        #expect(throws: SpecError.self) { try validate(leaf, root: stack(129)) }
        let deep = (1..<8).reduce(leaf) { node, _ in RenderNode.when("true", node) }
        try validate(deep)
        #expect(throws: SpecError.self) { try validate(.card(.init(), deep)) }
        let route = try #require(WidgetRoute("rufi://signals"))
        let controls: [RenderNode] = [
            .button(.init(kind: "local", op: "set", key: "tab", value: "steps"), leaf),
            .link(route, leaf), .doseAction, .forEach(.init(source: "$rows"), leaf), .scroll(.init(), leaf)
        ]
        for node in controls {
            #expect(throws: SpecError.self) { try validate(.when("false", .card(.init(), node))) }
        }
    }

    @Test func fullBleedArtUsesTheSelectedTabAndDisappearsWhenTintedOrLocked() throws {
        let art = RenderNode.shape(.init(kind: "rectangle", fill: .init(color: "accent"), cornerRadius: 0))
        let spec = WidgetSpec(id: "test", title: "Test", backgroundArt: .when("$local.tab == 'sleep'", art),
                              root: .text(.init(content: "Test")))
        func pixels(_ tab: String, mode: WidgetRenderingMode = .fullColor, locked: Bool = false) throws -> Data {
            let widget = RufiWidgetView(spec: spec, providers: [:], localState: ["tab": tab],
                                        mode: .inApp(focus: false) { _ in }, contentMargin: 12)
            let view = widget.frame(width: 120, height: 72)
                .environment(\.widgetRenderingMode, mode)
                .redacted(reason: locked ? .privacy : [])
            return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
        }
        // The first pixel lies outside the padded content.
        #expect(try pixels("sleep").prefix(4) != pixels("steps").prefix(4))
        #expect(try pixels("sleep", mode: .accented) == pixels("steps", mode: .accented))
        #expect(try pixels("sleep", locked: true) == pixels("steps", locked: true))
    }

    @Test func decorativeEffectsAndRingAnglesAreBounded() throws {
        func validate(_ node: RenderNode) throws {
            try WidgetSpec(id: "test", title: "Test", root: node).validate()
        }
        let path = "M 0 0 L 100 100"
        try validate(.shape(.init(kind: "circle", blur: 36, offsetX: -200, offsetY: 200)))
        try validate(.vectorPath(.init(path: path, blur: 0, offsetX: 200, offsetY: -200)))
        try validate(.ringGauge(.init(fraction: "1", colors: ["accent"], startAngle: -360, sweep: 1)))
        try validate(.ringGauge(.init(fraction: "1", colors: ["accent"], startAngle: 360, sweep: 360)))
        let invalid: [RenderNode] = [
            .shape(.init(kind: "circle", blur: -1)), .vectorPath(.init(path: path, blur: 37)),
            .shape(.init(kind: "circle", offsetX: 201)), .vectorPath(.init(path: path, offsetY: -201)),
            .icon(.init(name: "sun.max", offsetX: -201)), .card(.init(offsetY: 201), .spacer(nil)),
            .ringGauge(.init(fraction: "1", colors: ["accent"], startAngle: 361)),
            .ringGauge(.init(fraction: "1", colors: ["accent"], startAngle: -361)),
            .ringGauge(.init(fraction: "1", colors: ["accent"], sweep: 0)),
            .ringGauge(.init(fraction: "1", colors: ["accent"], sweep: 361))
        ]
        for node in invalid {
            #expect(throws: SpecError.self) { try validate(node) }
        }
    }

    @Test func arcMarkerFollowsProgressOnlyWhenPresent() throws {
        func pixels(_ fraction: String, marker: Bool, start: Double = 0, sweep: Double = 180) throws -> Data {
            let ring = RingProps(fraction: fraction, colors: ["accent"], startAngle: start, sweep: sweep,
                                 showMarker: marker, markerColor: "primary")
            let spec = WidgetSpec(id: "test", title: "Test", root: .ringGauge(ring))
            let view = RufiWidgetView(spec: spec, providers: [:], localState: [:], mode: .inApp(focus: false) { _ in })
                .frame(width: 112, height: 112)
            return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
        }
        for value in ["$missing", "0", "0.01"] {
            #expect(try pixels(value, marker: true) == pixels(value, marker: false))
        }
        let half = try pixels("0.5", marker: true)
        #expect(try half != pixels("0.5", marker: false))
        #expect(try half != pixels("0.5", marker: true, start: -90))
        #expect(try half != pixels("0.5", marker: true, sweep: 360))
        #expect(try pixels("2", marker: true) == pixels("1", marker: true))
    }

    @Test func automaticResumesFollowingTheSavedStyle() {
        var ui = WidgetUIStateSnapshot()
        ui.defaultStyle = .minimal
        let intent = RufiWidgetStyleIntent()
        #expect(intent.resolved(in: ui) == .visual)
        intent.style = WidgetStyleChoice(rawValue: "visual")
        #expect(intent.resolved(in: ui) == .visual)
        intent.style = .automatic
        #expect(intent.resolved(in: ui) == .minimal)
        ui.defaultStyle = .visual
        #expect(intent.resolved(in: ui) == .visual)
        intent.style = WidgetStyleChoice(rawValue: "minimal")
        #expect(intent.resolved(in: ui) == .minimal)
        intent.style = nil
        #expect(intent.resolved(in: ui) == .visual)
    }

    @Test(arguments: WidgetVisualStyle.allCases)
    func doseClockAndCountsDisappearWhenInapplicable(style: WidgetVisualStyle) throws {
        for family in RufiWidgetKind.doses.families {
            let id = try #require(RufiWidgetKind.doses.design(family, style: style))
            let spec = try WidgetSpecLibrary.load(id)
            func pixels(_ state: WidgetDose.State?, past: Bool = false, taken: Double = 0) throws -> Data {
                let now = Date.now
                let rows = state.map {
                    [WidgetDose(medicineId: "1", time: "08:00", name: "Vitamin D", strength: nil, state: $0,
                                scheduled: now.addingTimeInterval(past ? -60 : 60)).fields(day: "2026-10-06", at: now)]
                } ?? []
                var data = family.rufiFlags
                data["doses.today"] = .object([
                    "items": .array(rows), "hasDoses": .bool(!rows.isEmpty), "allDone": .bool(false),
                    "totalCount": .number(Double(rows.count)), "takenCount": .number(taken), "skippedCount": .number(0)
                ])
                let view = RufiWidgetView(spec: spec, providers: data, localState: [:], mode: .inApp(focus: false) { _ in })
                    .frame(width: 338, height: family == .systemLarge ? 354 : 158)
                return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
            }
            // A hidden count cannot affect the empty day, even if the value changes.
            #expect(try pixels(nil) == pixels(nil, taken: 9))
            #expect(try pixels(.pending) == pixels(.pending, past: true))
            if family.rufiMargin > 0 {
                #expect(try pixels(.open) != pixels(.open, past: true))
            }
        }
    }

    @Test func dosesKeepTheirOrderAndOpenOnTheFirstOneLeft() throws {
        func providers(_ states: [WidgetDose.State], held: Int? = nil, at date: Date = .now) -> [String: WidgetValue] {
            let doses = states.enumerated().map { i, state in
                WidgetDose(medicineId: "m\(i)", time: "0\(i + 1):00", name: "M\(i)", strength: nil, state: state, scheduled: nil)
            }
            let hold = held.map { HeldDose(id: doses[$0].id, day: "2026-12-22", until: date.addingTimeInterval(30)) }
            return RufiWidgetSnapshot(ownerScope: "test", generatedAt: date, day: "2026-12-22", zone: "GMT", midnight: .distantFuture,
                                      doses: doses.reversed(), signals: nil, comingUp: nil, held: hold).providers(at: date)
        }
        func list(_ id: String) throws -> ForEachProps {
            func find(_ node: RenderNode) -> ForEachProps? {
                switch node {
                case .forEach(let props, _): props
                case .vstack(_, let kids), .hstack(_, let kids), .zstack(_, let kids): kids.lazy.compactMap(find).first
                case .card(_, let kid), .when(_, let kid), .link(_, let kid), .scroll(_, let kid): find(kid)
                default: nil
                }
            }
            return try #require(find(WidgetSpecLibrary.load(id).root))
        }
        func rows(_ id: String, _ data: [String: WidgetValue], local: [String: String] = [:]) throws -> ([String], ExprContext.Page) {
            let page = try ExprContext(providers: data, local: local).page(list(id))
            return (page.rows.compactMap { $0.fields["name"]?.stringValue }, page)
        }
        let morningDone: [WidgetDose.State] = [.taken, .taken, .open, .open, .open, .open, .open]
        for style in ["visual", "minimal"] {
            // Logging a dose moves nothing under the finger.
            let large = style + "-morning-brief-large"
            #expect(try rows(large, providers([.open, .open, .open])).0 == ["M0", "M1", "M2"])
            #expect(try rows(large, providers([.pending, .open, .open])).0 == ["M0", "M1", "M2"])
            // It opens where the first dose left is, until someone turns the page.
            let left = providers([.taken, .taken, .taken, .skipped, .open])
            #expect(try rows(large, left).0 == ["M3", "M4"])
            #expect(try rows(large, left, local: ["page": "0"]).0 == ["M0", "M1", "M2"])
            // Medium has no pages. It counts the doses left that it doesn't show.
            let (medium, page) = try rows(style + "-doses-medium", providers(morningDone))
            #expect(medium == ["M2", "M3"] && page.overflowCount == 3)
        }
        // One row: the dose just tapped stays, then the next one takes its place.
        let tapped: [WidgetDose.State] = [.pending, .open, .open]
        for id in ["visual-morning-brief-medium", "minimal-morning-brief-medium", "doses-rectangular"] {
            #expect(try rows(id, providers(tapped, held: 0)).0 == ["M0"])
            let (next, page) = try rows(id, providers(tapped))
            #expect(next == ["M1"] && page.overflowCount == 1)
        }
    }

    @Test func expressionsCombineAndNeverShowTheirSource() throws {
        let ctx = ExprContext(providers: ["a": .number(4), "word": .string("hi"), "off": .bool(false)])
        #expect(ctx.evalBool("$a > 3 && ($word == 'no' || $word == 'hi')"))
        #expect(ctx.evalBool("!($a > 3 && $off) && !$off"))
        #expect(ctx.evalBool("$off && $off || $a == 4"))
        #expect(ctx.evalString("if($a > 3 && !$off, 'yes || no', 'x')") == "yes || no")
        #expect(ctx.evalDoubleOptional("clamp(ratio($a, 8), 0, 1)") == 0.5)
        for broken in ["if($a > 3", "$a >", "ratio($a)", "$a && ", "(($a > 3)", "$a < " + String(repeating: "9", count: 400)] {
            #expect(ctx.evalString(broken) == "—")
            #expect(ctx.evalDoubleOptional(broken) == nil)
            #expect(!ctx.evalBool(broken))
            #expect(throws: SpecError.self) {
                try WidgetSpec(id: "test", title: "Test", root: .when(broken, .text(.init(content: "x")))).validate()
            }
        }
        #expect(throws: SpecError.self) {
            try WidgetSpec(id: "test", title: "Test", root: .text(.init(content: "if($a > 3, 'x'"))).validate()
        }
    }

    @Test func sleepReadsOnATenHourScaleFromZero() throws {
        for id in ["visual-sleep", "sleep-circular", "sleep-rectangular", "visual-morning-brief-large"] {
            func rings(_ node: RenderNode) -> [RingProps] {
                switch node {
                case .ringGauge(let props): [props]
                case .vstack(_, let kids), .hstack(_, let kids), .zstack(_, let kids), .grid(_, _, let kids): kids.flatMap(rings)
                case .card(_, let kid), .when(_, let kid), .link(_, let kid), .scroll(_, let kid): rings(kid)
                default: []
                }
            }
            let found = try rings(WidgetSpecLibrary.load(id).root)
            #expect(!found.isEmpty)
            for ring in found {
                func at(_ expression: String?, _ minutes: Double) -> Double? {
                    ExprContext(providers: ["signals.today": .object(["sleepMinutes": .number(minutes), "sleepAvgMinutes": .number(minutes)])])
                        .evalDoubleOptional(expression ?? "")
                }
                #expect(at(ring.fraction, 300) == 0.5 && at(ring.fraction, 700) == 1)
                #expect(at(ring.referenceFraction, 450) == 0.75)
            }
        }
        let size = CGSize(width: 70, height: 106)
        let bars = SparkPaths([240, 480], in: size, mode: "bars", spacing: 4, highlight: 1)
        #expect(abs(bars.accent.boundingRect.height - 2 * bars.bars.boundingRect.height) < 0.01)
        #expect(bars.accent.boundingRect.maxY == bars.bars.boundingRect.maxY)
    }

    @Test func eachSignalIsOneHueInWidgetsAndTheApp() {
        for (token, key) in [("sleep", "sleep"), ("steps", "steps"), ("restingHr", "resting_heart_rate"), ("hrv", "hrv_sdnn")] {
            for scheme in [ColorScheme.light, .dark] {
                let app = SignalCatalogItem.byKey(key)?.tintColor(dark: scheme == .dark).resolve(in: .init())
                #expect(WidgetStyle.color(token, scheme: scheme).resolve(in: .init()) == app)
            }
        }
    }

    @Test func missingPulseAndVariabilityHaveNoDanglingUnits() throws {
        let ctx = ExprContext(providers: [:])
        for id in ["visual-signals", "visual-sleep", "visual-morning-brief-large", "visual-morning-brief-medium",
                   "minimal-signals", "minimal-sleep", "minimal-morning-brief-large", "minimal-morning-brief-medium"] {
            let encoded = try JSONEncoder().encode(WidgetSpecLibrary.load(id))
            func check(_ object: Any) {
                if let map = object as? [String: Any] { map.values.forEach(check) }
                if let array = object as? [Any] { array.forEach(check) }
                if let expression = object as? String, expression.contains("signals.today.") {
                    let text = ctx.evalString(expression)
                    #expect(!text.contains("— bpm") && !text.contains("— ms") && !text.contains("latest —"))
                }
            }
            check(try JSONSerialization.jsonObject(with: encoded))
        }
    }

    /// Under each of the brief's three readings: its day, once one of them is earlier.
    @Test func onlyAReadingFromTodaySaysToday() throws {
        func captions(_ fields: [String: WidgetValue]) throws -> [[String]] {
            let shown = RufiWidgetSnapshot(ownerScope: "test", generatedAt: .now, day: "2026-10-07", zone: "GMT", midnight: .distantFuture,
                                           doses: nil, signals: .object(fields), comingUp: nil).providers(at: .now)
            func texts(_ node: RenderNode, _ ctx: ExprContext) -> [String] {
                switch node {
                case .when(let test, .text(let props)) where test.contains("hasEarlier"):
                    ctx.evalBool(test) ? [ctx.evalString(props.content)] : []
                case .vstack(_, let kids), .hstack(_, let kids): kids.flatMap { texts($0, ctx) }
                case .card(_, let kid), .when(_, let kid), .link(_, let kid): texts(kid, ctx)
                default: []
                }
            }
            return try ["visual", "minimal"].map {
                texts(try WidgetSpecLibrary.load($0 + "-morning-brief-medium").root, ExprContext(providers: shown))
            }
        }
        let steps: [String: WidgetValue] = ["steps": .number(900), "stepsDate": .string("2026-10-07")]
        let sleep: [String: WidgetValue] = ["sleepMinutes": .number(458), "sleepDate": .string("2026-10-06")]
        let hrv: [String: WidgetValue] = ["hrv": .number(54), "hrvDate": .string("2026-10-06")]
        #expect(try captions(steps.merging(sleep) { $1 }) == Array(repeating: ["Tue", "Today", " "], count: 2))
        // The brief doesn't show HRV.
        #expect(try captions(steps.merging(hrv) { $1 }) == [[], []])
    }

    @Test func minimalSelectionAndLockSleepRemainVisibleWithTint() throws {
        let tab = RenderNode.button(.init(kind: "local", op: "setTab", key: "tab", value: "steps"),
                                     .text(.init(content: "          ")))
        let spec = WidgetSpec(id: "minimal-test", title: "Test", root: tab)
        func pixels(_ spec: WidgetSpec, _ mode: WidgetRenderingMode, selected: Bool = true, minutes: Double = 452) throws -> Data {
            let signals: WidgetValue = .object(["sleepMinutes": .number(minutes), "sleepText": .string("7h 32m")])
            let view = RufiWidgetView(spec: spec, providers: ["signals.today": signals],
                                      localState: ["tab": selected ? "steps" : "sleep"], mode: .inApp(focus: false) { _ in })
                .frame(width: 158, height: 72).environment(\.widgetRenderingMode, mode)
            return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
        }
        for mode in [WidgetRenderingMode.accented, .vibrant] {
            #expect(try pixels(spec, mode) != pixels(spec, mode, selected: false))
            for id in ["sleep-rectangular", "sleep-circular"] {
                let sleep = try WidgetSpecLibrary.load(id)
                #expect(try pixels(sleep, mode) != pixels(sleep, mode, minutes: 200))
            }
        }
    }

    @Test func missingReadingsNeverBecomeZeroOrFalse() {
        let ctx = ExprContext(providers: ["missing": .null, "zero": .number(0), "sleep": .string("7h 5m")])
        #expect(ctx.evalDoubleOptional("$missing") == nil)
        #expect(ctx.evalDoubleOptional("$zero") == 0)
        #expect(ctx.evalDoubleOptional("ratio($zero, $missing)") == nil)
        #expect(ctx.evalDoubleOptional("1 + $missing") == nil)
        #expect(ctx.evalBool("exists($zero)"))
        #expect(!ctx.evalBool("exists($missing)"))
        #expect(!ctx.evalBool("!$missing"))
        #expect(!ctx.evalBool("!($missing > 1)"))
        #expect(ctx.evalBool("$zero < 1 || $missing > 1"))
        #expect(!ctx.evalBool("$zero < 1 && $missing > 1"))
        #expect(!ctx.evalBool("$missing < 50"))
        #expect(ctx.evalBool("$zero < 50"))
        #expect(ctx.evalBool("1.5 == 1.50"))
        #expect(ctx.evalString("${sleep} · ${missing:int} ms · ${zero:int}") == "7h 5m · — ms · 0")
    }

    @Test func filteringAndStableSortingPrecedePagingAndOverflow() {
        let rows: [WidgetValue] = (0..<16).map { i in
            .object(["id": .string(String(i)), "taken": .bool(i % 2 == 0), "show": .bool(i > 1)])
        }
        var ctx = ExprContext(providers: ["rows": .array(rows)], local: ["page": "2"])
        var list = ForEachProps(source: "$rows", filter: "$item.show", sortBy: [.init(key: "taken")],
                                pageSize: 3, pageKey: "page", emptyText: "Empty")
        #expect(ctx.rows(list).map(\.id) == [.provider("15"), .provider("2"), .provider("4")])
        ctx.accessibility = true
        #expect(ctx.rows(list).map(\.id) == [.provider("11"), .provider("13")])
        list.pageSize = nil
        list.pageKey = nil
        #expect(ctx.page(list).overflowCount == 2)
        list.filter = "false"
        #expect(ctx.rows(list).isEmpty)
        #expect(RenderNode.forEach(list, .doseAction).hasContent(in: ctx))
    }

    @Test func chartsDistinguishZeroGapsIsolatedSamplesAndNegativeValues() throws {
        let size = CGSize(width: 150, height: 48)
        let zero = SparkPaths([0], in: size, mode: "bars", spacing: 3)
        #expect(zero.bars.isEmpty && !zero.ticks.isEmpty && zero.ticks.boundingRect.height == 0)
        let signed = SparkPaths([-4, nil, 3], in: size, mode: "bars", spacing: 3)
        #expect(!signed.gaps.isEmpty && CGRect(origin: .zero, size: size).contains(signed.bars.boundingRect))
        func pixels(_ values: [Double?], _ mode: String) throws -> Data {
            let chart = SparkNodeView(p: .init(series: "$s", colors: ["accent"], mode: mode),
                                      values: values, scheme: .light, summary: "Steps")
                .frame(width: size.width, height: size.height)
            return try #require(ImageRenderer(content: chart).cgImage?.dataProvider?.data) as Data
        }
        #expect(try pixels([0], "bars") != pixels([nil], "bars"))
        #expect(try pixels([nil, 5, nil], "line") != pixels([nil, nil, nil], "line"))
        let isolated = SparkPaths([5, nil, 3], in: size, mode: "line", spacing: 3)
        #expect(!isolated.line.isEmpty && isolated.area.isEmpty)
    }

    @Test func chartDomainsAndSmoothedRunsStayIndependent() {
        let size = CGSize(width: 140, height: 46)
        let flat = SparkPaths([0, nil], in: size, mode: "bars", spacing: 2, auto: true)
        #expect(flat.ticks.boundingRect.midY == 43)
        #expect(flat.gaps.boundingRect.midY == 43)
        let bars = SparkPaths([60, 61], in: size, mode: "bars", spacing: 2, auto: true,
                              referenceValue: 62, highlight: 1)
        #expect(bars.reference.boundingRect.midY > 3)
        #expect(bars.reference.boundingRect.midY < bars.accent.boundingRect.minY)
        #expect(bars.accent.boundingRect.height > bars.bars.boundingRect.height + 15)
        let curve = SparkPaths([60, 62, 61, nil, 59, nil, 63], in: size, mode: "line", spacing: 0,
                               auto: true, smooth: true, highlight: 6)
        #expect(curve.area.boundingRect.maxX == 50)
        #expect(curve.line.contains(CGPoint(x: 90, y: 39)))
        #expect(curve.accent.boundingRect.midX == 130)
        var cubic = false
        curve.area.forEach { if case .curve = $0 { cubic = true } }
        #expect(cubic)
    }

    @Test func lockedAccessoriesHaveIdenticalPixelsEvenWithDifferentTitlesAndReadings() throws {
        for (id, width, height) in [("sleep-rectangular", 158.0, 72.0), ("sleep-inline", 158, 20),
                                    ("sleep-circular", 64, 64), ("doses-rectangular", 158, 72)] {
            func pixels(_ value: String, locked: Bool) throws -> Data {
                var spec = try WidgetSpecLibrary.load(id)
                spec.title = value
                spec.backgroundArt = .when("$signals.today.sleepMinutes > 300",
                                           .shape(.init(kind: "circle", fill: .init(color: "accent"))))
                let row = WidgetDose(medicineId: "m", time: "08:00", name: value, strength: nil,
                                     state: .open, scheduled: nil)
                let data: [String: WidgetValue] = [
                    "signals.today": .object(["sleepText": .string(value), "sleepClock": .string(value), "sleepMinutes": .number(value == "2h" ? 120 : 480)]),
                    "doses.today": .object(["hasDoses": .bool(true), "totalCount": .number(1), "items": .array([row.fields(day: "2026-10-06", at: .now)])])
                ]
                let view = RufiWidgetView(spec: spec, providers: data, localState: [:], mode: .inApp(focus: false) { _ in })
                    .redacted(reason: locked ? .privacy : []).frame(width: width, height: height)
                return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
            }
            #expect(try pixels("2h", locked: false) != pixels("8h", locked: false))
            #expect(try pixels("2h", locked: true) == pixels("8h", locked: true))
        }
    }

    @Test(arguments: WidgetVisualStyle.allCases)
    func bundledFamiliesRenderInLightAndDark(style: WidgetVisualStyle) throws {
        let now = try Date("2026-10-06T10:00:00Z", strategy: .iso8601)
        func week(_ values: [Double]) -> [String: Double] {
            Dictionary(uniqueKeysWithValues: values.enumerated().map { (Words.days(before: "2026-10-06", 6 - $0.offset)!, $0.element) })
        }
        let history = HealthHistory.build(now: now, zone: .gmt,
            stepsByDate: week([4820, 7300, 6412, 8574, 4100, 6990, 8432]), activeEnergyByDate: [:],
            restingHRByDate: week([61, 57, 63, 60, 62, 59, 58]), hrvByDate: week([46, 58, 41, 50, 53, 47, 54]),
            distanceMetersByDate: [:], sleepByDate: week([422, 387, 470, 410, 395, 426, 462]).mapValues(Int.init), workouts: [])
        let all = ["Vitamin D", "Metformin", "Calcium", "Iron", "Magnesium", "Vitamin B12", "Folic acid"].enumerated().map { i, name in
            WidgetDose(medicineId: String(i), time: String(format: "%02d:00", 7 + 2*i), name: name,
                       strength: i == 1 ? "500 mg" : nil, state: i == 0 ? .taken : .open,
                       scheduled: now.addingTimeInterval(Double(2*i - 3) * 3600))
        }
        func data(_ count: Int, done: Bool = false, day: String = "2026-10-06") -> [String: WidgetValue] {
            let doses = all.prefix(count).map { dose in
                done ? WidgetDose(medicineId: dose.medicineId, time: dose.time, name: dose.name, strength: dose.strength,
                                  state: .taken, scheduled: dose.scheduled) : dose
            }
            return RufiWidgetSnapshot(ownerScope: "fixture", generatedAt: now, day: day, zone: "GMT",
                midnight: now.addingTimeInterval(50400), doses: doses,
                signals: WidgetSnapshotPublisher.signals(day, history, nil),
                comingUp: .object(["hasNext": .bool(true), "title": .string("Eye exam"), "dueLabel": .string("Due tomorrow")]))
                .providers(at: now)
        }
        for kind in RufiWidgetKind.allCases {
            var cases = [("", data(7))]
            if kind == .doses || kind == .morning { cases += [("-0", data(0)), ("-2", data(2)), ("-done", data(2, done: true))] }
            // Nothing has come in since yesterday.
            if kind != .doses { cases.append(("-earlier", data(2, day: "2026-10-07"))) }
            for family in kind.families {
                let id = try #require(kind.design(family, style: style))
                let spec = try WidgetSpecLibrary.load(id)
                let size: CGSize = switch family {
                case .systemSmall: .init(width: 158, height: 158)
                case .systemMedium: .init(width: 338, height: 158)
                case .systemLarge: .init(width: 338, height: 354)
                case .accessoryCircular: .init(width: 64, height: 64)
                case .accessoryInline: .init(width: 158, height: 20)
                default: .init(width: 158, height: 72)
                }
                let tabs = kind == .signals
                    ? spec.root.actions().filter { $0.op == "setTab" }.compactMap(\.value) : []
                for (name, providers) in cases {
                    for tab in tabs.isEmpty ? [nil] : tabs.map(Optional.some) {
                        let state = tab.map { ["tab": $0] }
                        let suffix = (tab.map { "-" + $0 } ?? "") + name
                        for scheme in [ColorScheme.light, .dark] {
                            let view = Group {
                                if family.rufiMargin > 0 {
                                    WidgetPreview(spec: spec, family: family, data: providers, localState: state)
                                } else {
                                    RufiWidgetView(spec: spec, providers: providers.merging(family.rufiFlags) { _, flag in flag },
                                                   localState: [:], mode: .inApp(focus: false) { _ in })
                                }
                            }
                            .frame(width: size.width, height: size.height)
                            .environment(\.colorScheme, scheme)
                            let renderer = ImageRenderer(content: view)
                            renderer.scale = 3
                            let image = try #require(renderer.uiImage)
                            #expect(image.size == size)
                            Attachment.record(try #require(image.pngData()), named: "\(id)\(suffix)-\(family.rawValue)-\(scheme).png")
                        }
                    }
                }
            }
        }
    }

    /// The cases `packages/widgets` holds the Mac to, so both read a design the same.
    @Test func expressionsMeanWhatTheyMeanOnTheMac() throws {
        struct Fixtures: Decodable {
            struct Context: Decodable { let providers: [String: WidgetValue], local: [String: String], item: [String: WidgetValue] }
            struct Case: Decodable { let kind, input: String; let expected: WidgetValue?; let refused: Bool? }
            let context: Context, cases: [Case]
        }
        let url = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../packages/widgets/src/expr-fixtures.json").standardized
        let fixtures = try JSONDecoder().decode(Fixtures.self, from: Data(contentsOf: url))
        #expect(!fixtures.cases.isEmpty)
        let ctx = ExprContext(providers: fixtures.context.providers, local: fixtures.context.local, item: fixtures.context.item)
        for each in fixtures.cases {
            let refused: Bool
            if each.kind == "text" {
                #expect(.string(ctx.evalString(each.input)) == each.expected, "\(each.input)")
                refused = (try? WidgetExpression.text(each.input)) == nil
            } else {
                let read = each.kind == "number" ? ctx.evalDoubleOptional(each.input).map(WidgetValue.number) : .bool(ctx.evalBool(each.input))
                #expect(read == each.expected, "\(each.input)")
                refused = (try? WidgetExpression.value(each.input)) == nil
            }
            #expect(refused == (each.refused == true), "\(each.input)")
        }
    }

    @Test func aDesignForALaterRufiAsksForAnUpdate() throws {
        let later = try WidgetSpecLibrary.decode(#"{"v":2,"sizes":["medium","wall"],"id":"a","title":"A","root":{"type":"hologram"}}"#)
        #expect(later.isNewer && later.families == [.systemMedium])
        #expect(later.root == .text(.init(content: "Update Rufi", role: "caption", lineLimit: 3)))
        let leaf = #"{"type":"text","content":"x"}"#
        #expect(try WidgetSpecLibrary.decode(#"{"v":1,"id":"a","title":"A","root":\#(leaf)}"#).families == [.systemSmall, .systemMedium, .systemLarge])
        for wrong in [#""v":0"#, #""sizes":[]"#, #""sizes":["wall"]"#] {
            #expect(throws: (any Error).self) { try WidgetSpecLibrary.decode(#"{\#(wrong),"id":"a","title":"A","root":\#(leaf)}"#) }
        }
    }

    @Test func readingsStandByDateAndEvenlyWhenADateCannotBeRead() {
        let dates = ["2026-01-01", "2026-04-11", "2026-11-07"]
        let x = SparkDates.places(dates, count: 3, width: 200)
        #expect(abs((x[1] - x[0]) / (x[2] - x[0]) - 100.0 / 310) < 0.001)
        #expect(x[0] == 13 && x[2] == 187)
        #expect(SparkDates.places(["2026-01-01", nil, "2026-11-07"], count: 3, width: 210) == [35, 105, 175])
        #expect(SparkDates.places(["2026-01-01"], count: 1, width: 200) == [100])
        // The curve still never goes past a real value.
        let size = CGSize(width: 200, height: 100)
        let steep = SparkPaths([1, 9, 9, 2, 8], dates: ["2026-01-01", "2026-01-03", "2026-05-01", "2026-05-02", "2026-12-01"],
                               in: size, mode: "line", spacing: 6, auto: true, smooth: true)
        #expect(steep.points.boundingRect.insetBy(dx: 0, dy: 2.4).contains(steep.line.boundingRect))
        // A lone reading, or one beside a result with no number, is a dot.
        let lone = SparkPaths([5.4, nil], dates: ["2026-04-20", "2026-11-12"], in: size, mode: "line", spacing: 6, auto: true)
        #expect(!lone.points.isEmpty && lone.line.isEmpty && !lone.gaps.isEmpty)

        let crowded = ["2024-11-05", "2025-02-11", "2025-03-02", "2026-11-12"]
        #expect(SparkDates.labels(crowded, at: [20, 40, 45, 200]).map(\.index) == [0, 3])
        #expect(SparkDates.labels(crowded, at: [20, 80, 140, 200]).count == 4)
    }

    @Test func aPrintedRangeIsOnTheScaleAndAnOpenEndRunsOff() throws {
        let size = CGSize(width: 200, height: 100)
        func chart(_ low: Double?, _ high: Double?) -> SparkPaths {
            SparkPaths([6.1], band: (low, high), in: size, mode: "line", spacing: 6, auto: true)
        }
        let both = try #require(chart(4, 5.6).band)
        #expect(both.minY > chart(4, 5.6).line.boundingRect.midY && both.maxY < 100)
        #expect(chart(nil, 5.7).band?.maxY == 100)
        #expect(chart(4, nil).band?.minY == 0)
        #expect(chart(nil, nil).band == nil)
    }

    @Test func lowHighBarsRunBetweenBothEndsAndNeedBoth() throws {
        let size = CGSize(width: 200, height: 100)
        let bars = SparkPaths([128, 122, 131], lows: [82, nil, 85], in: size, mode: "range", spacing: 6, auto: true)
        #expect(bars.bars.boundingRect.height > 60 && bars.bars.boundingRect.maxY < 97)
        #expect(!bars.bars.contains(CGPoint(x: 100, y: 50)) && abs(bars.gaps.boundingRect.midX - 100) < 0.01)
        let equal = SparkPaths([80, 120], lows: [80, 60], in: size, mode: "range", spacing: 6, auto: true, highlight: 1)
        #expect(abs(equal.bars.boundingRect.height - equal.bars.boundingRect.width) < 0.01)
        func validate(_ props: SparkProps) throws { try WidgetSpec(id: "test", title: "Test", root: .sparkChart(props)).validate() }
        try validate(.init(series: "$data.bp.values", lowSeries: "$data.bp.lows", dates: "$data.bp.dates", colors: ["accent"], mode: "range"))
        for wrong in [SparkProps(series: "$s", colors: ["accent"], mode: "range"), .init(series: "$s", lowSeries: "$l", colors: ["accent"]),
                      .init(series: "$s", dates: "dates", colors: ["accent"]), .init(series: "$s", band: .init(low: "4 +"), colors: ["accent"]),
                      .init(series: "$s", colors: ["accent"], mode: "pie")] {
            #expect(throws: SpecError.self) { try validate(wrong) }
        }
    }

    /// `Fixtures/hba1c-trend.json` is what the widget compiler makes of `sources/hba1c-trend.json`.
    @Test func aLabTrendDrawsItsReadingsDatesAndPrintedRange() throws {
        let url = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/hba1c-trend.json")
        let spec = try WidgetSpecLibrary.decode(String(contentsOf: url, encoding: .utf8))
        #expect(spec.v == 1 && spec.families == [.systemSmall, .systemMedium, .systemLarge])
        for family in spec.families {
            for scheme in [ColorScheme.light, .dark] {
                func image(_ data: [String: WidgetValue], _ mode: WidgetRenderingMode = .fullColor) throws -> UIImage {
                    let view = WidgetPreview(spec: spec, family: family, data: data)
                        .frame(width: family == .systemSmall ? 158 : 338, height: family == .systemLarge ? 354 : 158)
                        .environment(\.colorScheme, scheme).environment(\.widgetRenderingMode, mode)
                    let renderer = ImageRenderer(content: view)
                    renderer.scale = 3
                    return try #require(renderer.uiImage)
                }
                func changing(_ name: String, _ value: WidgetValue) -> [String: WidgetValue] {
                    var data = spec.exampleProviders
                    guard case .object(var fields) = data["data.a1c"] else { return data }
                    fields[name] = value
                    data["data.a1c"] = .object(fields)
                    return data
                }
                let usual = try image(spec.exampleProviders)
                Attachment.record(try #require(usual.pngData()), named: "hba1c-trend-\(family.rawValue)-\(scheme).png")
                Attachment.record(try #require(image(spec.exampleProviders, .accented).pngData()), named: "hba1c-trend-\(family.rawValue)-\(scheme)-tinted.png")
                let evenly: WidgetValue = .array(["2026-01-14", "2026-05-29", "2026-10-09"].map(WidgetValue.string))
                for (name, value) in [("dates", evenly), ("high", .number(5)), ("values", .array([.number(6.1), .null, .number(5.5)]))] {
                    #expect(try image(changing(name, value)).pngData() != usual.pngData())
                }
            }
        }
    }
}
