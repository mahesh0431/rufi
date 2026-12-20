import SwiftUI
import Testing
import WidgetKit
@testable import Rufi

@MainActor
struct WidgetEngineTests {
    @Test func allFamiliesDecodeBoundedBundledDesigns() throws {
        for kind in RufiWidgetKind.allCases {
            for family in kind.families {
                let id = try #require(kind.design(family))
                let spec = try WidgetSpecLibrary.load(id)
                #expect(WidgetSpecLibrary.specs[id] == spec)
                #expect(try JSONDecoder().decode(WidgetSpec.self, from: JSONEncoder().encode(spec)) == spec)
            }
        }
        #expect(RufiWidgetKind.sleep.design(.systemLarge) == nil)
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

    @Test func lockedAccessoriesHaveIdenticalPixelsEvenWithDifferentTitlesAndReadings() throws {
        for (id, width, height) in [("sleep-rectangular", 158.0, 72.0), ("sleep-inline", 158, 20),
                                    ("sleep-circular", 64, 64), ("doses-rectangular", 158, 72)] {
            func pixels(_ value: String, locked: Bool) throws -> Data {
                var spec = try WidgetSpecLibrary.load(id)
                spec.title = value
                let row = WidgetDose(medicineId: "m", time: "08:00", name: value, strength: nil,
                                     state: .open, scheduled: nil)
                let data: [String: WidgetValue] = [
                    "signals.today": .object(["sleepText": .string(value)]),
                    "doses.today": .object(["items": .array([row.fields(day: "2026-10-06", at: .now)])])
                ]
                let view = RufiWidgetView(spec: spec, providers: data, localState: [:], mode: .inApp(focus: false) { _ in })
                    .redacted(reason: locked ? .privacy : []).frame(width: width, height: height)
                return try #require(ImageRenderer(content: view).cgImage?.dataProvider?.data) as Data
            }
            #expect(try pixels("2h", locked: false) != pixels("8h", locked: false))
            #expect(try pixels("2h", locked: true) == pixels("8h", locked: true))
        }
    }
}
