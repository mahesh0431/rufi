import CryptoKit
import SwiftUI
import WidgetKit

/// The small pictures of designs in iOS's Edit Widget. iOS keeps copies of
/// them outside Rufi, so they are drawn from fictional values only: nothing
/// here takes a snapshot.
nonisolated enum WidgetThumbnails {
    /// iOS fits a picture in about 25 points, so it is a square: a whole wide
    /// widget would be a thin strip.
    private static let points: CGFloat = 32
    private static let build = Bundle.main.object(forInfoDictionaryKey: kCFBundleVersionKey as String) as? String ?? ""

    /// The kept picture, or a new one. Rufi doesn't have to have been open.
    static func png(_ spec: WidgetSpec, _ family: WidgetFamily, owner: String, in storage: WidgetStorage? = .shared()) async -> Data? {
        // Only words to say so; there is nothing to picture.
        guard !spec.isNewer else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let json = try? encoder.encode(spec) else { return nil }
        // A changed design, or a Rufi that may draw it differently, has another name.
        let prefix = WidgetStorage.fileName("\(spec.id) \(family.rawValue)") + "-"
        let name = prefix + WidgetStorage.fileName(build + String(decoding: json, as: UTF8.self)) + ".png"
        if let kept = storage?.thumbnail(name, for: owner) { return kept }
        guard let drawn = await draw(spec, family) else { return nil }
        // Without a place to keep it, it is drawn again next time.
        try? storage?.saveThumbnail(drawn, as: name, replacing: prefix, for: owner)
        return drawn
    }

    /// The design's top leading corner, which has its heading and first reading.
    @MainActor static func draw(_ spec: WidgetSpec, _ family: WidgetFamily) -> Data? {
        let size: CGSize = switch family {
        case .systemSmall: .init(width: 158, height: 158)
        case .systemMedium: .init(width: 338, height: 158)
        case .systemLarge: .init(width: 338, height: 354)
        case .accessoryCircular: .init(width: 64, height: 64)
        case .accessoryInline: .init(width: 158, height: 20)
        default: .init(width: 158, height: 72)
        }
        let side = min(size.width, size.height, 158)
        let locked = family.isLockScreen
        let edge = RoundedRectangle(cornerRadius: side * 0.2, style: .continuous)
        let picture = RufiWidgetView(spec: spec, providers: spec.exampleProviders.merging(family.rufiFlags) { $1 },
                                     localState: spec.defaultLocalState ?? [:], mode: .inApp(focus: false) { _ in },
                                     contentMargin: family.rufiMargin)
            .padding(family == .accessoryRectangular ? 8 : 0)
            .frame(width: size.width, height: size.height)
            .frame(width: side, height: side, alignment: .topLeading)
            .background(locked ? AnyShapeStyle(Color(white: 0.16)) : AnyShapeStyle(WidgetStyle.color("surface", scheme: .light)))
            .clipShape(edge)
            .overlay(edge.strokeBorder(.gray.opacity(0.5), lineWidth: side * 0.02))
            .environment(\.colorScheme, locked ? .dark : .light)
            .environment(\.dynamicTypeSize, .large)
            .environment(\.widgetRenderingMode, .fullColor)
            .environment(\.redactionReasons, [])
            // Laid out at full size, then shrunk, so no word is cut that fits in the widget.
            .scaleEffect(points / side, anchor: .topLeading)
            .frame(width: points, height: points, alignment: .topLeading)
        let renderer = ImageRenderer(content: picture)
        renderer.scale = 3
        return renderer.uiImage?.pngData()
    }
}

nonisolated extension WidgetSpec {
    /// Fictional values for this design, with readings for each list it brings itself (`$data.a1c`).
    var exampleProviders: [String: WidgetValue] {
        var data = RufiWidgetSnapshot.exampleProviders
        guard let json = try? JSONEncoder().encode(self) else { return data }
        let source = String(decoding: json, as: UTF8.self)
        for match in source.matches(of: /\$\{?data\.([A-Za-z0-9_]+)/) {
            let name = "data." + match.output.1
            data[name] = data[name] ?? Self.exampleReadings(pairs: source.contains(name + ".lows"))
        }
        return data
    }

    /// The same fields the Mac makes from readings (`packages/widgets/src/data.ts`).
    private static func exampleReadings(pairs: Bool) -> WidgetValue {
        let readings: [(date: String, day: String, value: Double, low: Double?)] = pairs
            ? [("2026-10-07", "7 Oct", 126, 82), ("2026-10-08", "8 Oct", 121, 78), ("2026-10-09", "9 Oct", 129, 84), ("2026-10-11", "11 Oct", 122, 79)]
            : [("2026-01-14", "14 Jan", 6.1, nil), ("2026-04-20", "20 Apr", 5.9, nil), ("2026-10-09", "9 Oct", 5.5, nil)]
        let words = readings.map { each in
            each.low.map { "\(Int(each.value))/\(Int($0)) mmHg" } ?? "\(each.value)%"
        }
        let range: WidgetValue = pairs ? .null : .string("4.0–5.6%")
        let last = readings.count - 1
        return .object([
            "text": .string(words[last]), "value": .number(readings[last].value), "day": .string(readings[last].day),
            "range": range, "low": pairs ? .null : .number(4), "high": pairs ? .null : .number(5.6),
            "previous": .string(words[last - 1]), "previousDay": .string(readings[last - 1].day),
            "values": .array(readings.map { .number($0.value) }),
            "lows": .array(readings.map { $0.low.map(WidgetValue.number) ?? .null }),
            "dates": .array(readings.map { .string($0.date) }),
            "items": .array(readings.indices.reversed().map { i in
                .object(["id": .string(readings[i].date), "text": .string(words[i]), "value": .number(readings[i].value),
                         "low": pairs ? .null : .number(4), "day": .string(readings[i].day), "range": range, "latest": .bool(i == last)])
            })
        ])
    }
}
