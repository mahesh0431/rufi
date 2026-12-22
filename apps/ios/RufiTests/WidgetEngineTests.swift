import SwiftUI
import Testing
import WidgetKit
@testable import Rufi

@MainActor
struct WidgetEngineTests {
    @Test func allFamiliesDecodeBoundedBundledDesigns() throws {
        #expect(WidgetSpecLibrary.specs.count == 20)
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
        func pixels(_ tab: String, tint: Color? = nil, locked: Bool = false) throws -> Data {
            let widget = RufiWidgetView(spec: spec, providers: [:], localState: ["tab": tab],
                                        mode: .inApp(focus: false) { _ in }, contentMargin: 12)
            let view = widget.frame(width: 120, height: 72)
                .environment(\.previewTint, tint)
                .redacted(reason: locked ? .privacy : [])
            return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
        }
        // The first pixel lies outside the padded content.
        #expect(try pixels("sleep").prefix(4) != pixels("steps").prefix(4))
        #expect(try pixels("sleep", tint: .blue) == pixels("steps", tint: .blue))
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

    @Test func openDosePrecedesEarlierPendingDoseOnEverySurface() throws {
        let doses = [WidgetDose(medicineId: "a", time: "07:00", name: "A", strength: nil, state: .pending, scheduled: nil),
                     WidgetDose(medicineId: "b", time: "09:00", name: "B", strength: nil, state: .open, scheduled: nil)]
        let snapshot = RufiWidgetSnapshot(ownerScope: "test", generatedAt: .now, day: "2026-12-22", zone: "GMT",
                                          midnight: .distantFuture, doses: doses, signals: nil, comingUp: nil)
        for kind in [RufiWidgetKind.morning, .doses] {
            for family in kind.families {
                for style in WidgetVisualStyle.allCases {
                    let id = try #require(kind.design(family, style: style))
                    let spec = try WidgetSpecLibrary.load(id)
                    let data = snapshot.providers(at: .now).merging(family.rufiFlags) { _, new in new }
                    let ctx = ExprContext(providers: data, local: [:])
                    #expect(spec.root.actions(in: ctx).first { $0.kind == "hook" }?.payload == doses[1].id)
                }
            }
        }
    }

    @Test func missingPulseAndVariabilityHaveNoDanglingUnits() throws {
        let ctx = ExprContext(providers: [:])
        for id in ["visual-signals", "visual-sleep", "visual-morning-brief-large", "visual-morning-brief-medium"] {
            let encoded = try JSONEncoder().encode(WidgetSpecLibrary.load(id))
            func check(_ object: Any) {
                if let map = object as? [String: Any] { map.values.forEach(check) }
                if let array = object as? [Any] { array.forEach(check) }
                if let expression = object as? String, expression.contains("signals.today.") {
                    let text = ctx.evalString(expression)
                    #expect(!text.contains("— bpm") && !text.contains("— ms"))
                }
            }
            check(try JSONSerialization.jsonObject(with: encoded))
        }
    }

    @Test func minimalSelectionAndLockSleepRemainVisibleWithTint() throws {
        let tab = RenderNode.button(.init(kind: "local", op: "setTab", key: "tab", value: "steps"),
                                     .text(.init(content: "          ")))
        let spec = WidgetSpec(id: "minimal-test", title: "Test", root: tab)
        func pixels(_ spec: WidgetSpec, tint: Color, selected: Bool = true) throws -> Data {
            let view = RufiWidgetView(spec: spec, providers: RufiWidgetSnapshot.exampleProviders,
                                      localState: ["tab": selected ? "steps" : "sleep"], mode: .inApp(focus: false) { _ in })
                .frame(width: 158, height: 72).environment(\.previewTint, tint)
            return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
        }
        #expect(try pixels(spec, tint: .blue, selected: false) == pixels(spec, tint: .purple, selected: false))
        #expect(try pixels(spec, tint: .blue) != pixels(spec, tint: .purple))
        for id in ["minimal-sleep-rectangular", "minimal-sleep-inline", "minimal-sleep-circular", "visual-sleep-rectangular"] {
            let sleep = try WidgetSpecLibrary.load(id)
            #expect(try pixels(sleep, tint: .blue) != pixels(sleep, tint: .purple))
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
        let zero = SparkPaths([0], in: size, bars: true, spacing: 3)
        #expect(zero.bars.isEmpty && !zero.ticks.isEmpty && zero.ticks.boundingRect.height == 0)
        let signed = SparkPaths([-4, nil, 3], in: size, bars: true, spacing: 3)
        #expect(!signed.gaps.isEmpty && CGRect(origin: .zero, size: size).contains(signed.bars.boundingRect))
        func pixels(_ values: [Double?], _ mode: String) throws -> Data {
            let chart = SparkNodeView(p: .init(series: "$s", colors: ["accent"], mode: mode),
                                      values: values, scheme: .light, summary: "Steps")
                .frame(width: size.width, height: size.height)
            return try #require(ImageRenderer(content: chart).cgImage?.dataProvider?.data) as Data
        }
        #expect(try pixels([0], "bars") != pixels([nil], "bars"))
        #expect(try pixels([nil, 5, nil], "line") != pixels([nil, nil, nil], "line"))
        let isolated = SparkPaths([5, nil, 3], in: size, bars: false, spacing: 3)
        #expect(!isolated.line.isEmpty && isolated.area.isEmpty)
    }

    @Test func chartDomainsAndSmoothedRunsStayIndependent() {
        let size = CGSize(width: 140, height: 46)
        let flat = SparkPaths([0, nil], in: size, bars: true, spacing: 2, auto: true)
        #expect(flat.ticks.boundingRect.midY == 43)
        #expect(flat.gaps.boundingRect.midY == 43)
        let bars = SparkPaths([60, 61], in: size, bars: true, spacing: 2, auto: true,
                              referenceValue: 62, accentLast: true)
        #expect(bars.reference.boundingRect.midY > 3)
        #expect(bars.reference.boundingRect.midY < bars.accent.boundingRect.minY)
        #expect(bars.accent.boundingRect.height > bars.bars.boundingRect.height + 15)
        let curve = SparkPaths([60, 62, 61, nil, 59, nil, 63], in: size, bars: false, spacing: 0,
                               auto: true, smooth: true, accentLast: true)
        #expect(curve.area.boundingRect.maxX == 50)
        #expect(curve.line.contains(CGPoint(x: 90, y: 39)))
        #expect(curve.accent.boundingRect.midX == 130)
        var cubic = false
        curve.area.forEach { if case .curve = $0 { cubic = true } }
        #expect(cubic)
    }

    @Test(arguments: WidgetVisualStyle.allCases)
    func lockedAccessoriesHaveIdenticalPixelsEvenWithDifferentTitlesAndReadings(style: WidgetVisualStyle) throws {
        for (id, width, height) in [("sleep-rectangular", 158.0, 72.0), ("sleep-inline", 158, 20),
                                    ("sleep-circular", 64, 64), ("doses-rectangular", 158, 72)] {
            func pixels(_ value: String, locked: Bool) throws -> Data {
                var spec = try WidgetSpecLibrary.load(style.rawValue + "-" + id)
                spec.title = value
                spec.backgroundArt = .when("$signals.today.sleepMinutes > 300",
                                           .shape(.init(kind: "circle", fill: .init(color: "accent"))))
                let row = WidgetDose(medicineId: "m", time: "08:00", name: value, strength: nil,
                                     state: .open, scheduled: nil)
                let data: [String: WidgetValue] = [
                    "signals.today": .object(["sleepText": .string(value), "sleepMinutes": .number(value == "2h" ? 120 : 480)]),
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
        let doses = ["Vitamin D", "Metformin", "Calcium", "Iron", "Magnesium", "Vitamin B12", "Folic acid"].enumerated().map { i, name in
            WidgetDose(medicineId: String(i), time: String(format: "%02d:00", 7 + 2*i), name: name,
                       strength: i == 1 ? "500 mg" : nil, state: i == 0 ? .taken : .open,
                       scheduled: now.addingTimeInterval(Double(2*i - 3) * 3600))
        }
        let snapshot = RufiWidgetSnapshot(ownerScope: "fixture", generatedAt: now, day: "2026-10-06", zone: "GMT",
            midnight: now.addingTimeInterval(50400), doses: doses,
            signals: WidgetSnapshotPublisher.signals("2026-10-06", history, nil),
            comingUp: .object(["hasNext": .bool(true), "title": .string("Eye exam"), "dueLabel": .string("Tomorrow")]))
        let data = snapshot.providers(at: now)
        for kind in RufiWidgetKind.allCases {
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
                for tab in tabs.isEmpty ? [nil] : tabs.map(Optional.some) {
                    let state = tab.map { ["tab": $0] }
                    let suffix = tab.map { "-" + $0 } ?? ""
                    for scheme in [ColorScheme.light, .dark] {
                        let view = Group {
                            if family.rufiMargin > 0 {
                                WidgetPreview(spec: spec, family: family, data: data, localState: state)
                            } else {
                                RufiWidgetView(spec: spec, providers: data.merging(family.rufiFlags) { _, flag in flag },
                                               localState: [:], mode: .inApp(focus: false) { _ in })
                            }
                        }
                        .frame(width: size.width, height: size.height)
                        .environment(\.colorScheme, scheme)
                        let renderer = ImageRenderer(content: view)
                        renderer.scale = 2
                        let image = try #require(renderer.uiImage)
                        #expect(image.size == size)
                        Attachment.record(try #require(image.pngData()), named: "\(id)\(suffix)-\(family.rawValue)-\(scheme).png")
                    }
                }
            }
        }
    }
}
