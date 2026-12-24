import Foundation

// MARK: - Safe Bounded Expression & Binding Resolver (Zero JS)

nonisolated struct ExprContext: Sendable {
    var providers: [String: WidgetValue]
    var local: [String: String]
    var item: [String: WidgetValue]?
    var accessibility = false
    let isFocus: Bool

    init(providers: [String: WidgetValue], local: [String: String] = [:], item: [String: WidgetValue]? = nil, isFocus: Bool = false, accessibility: Bool = false) {
        self.accessibility = accessibility
        self.isFocus = isFocus
        self.providers = providers; self.local = local; self.item = item
    }

    func resolve(_ action: WidgetAction) -> WidgetAction {
        var resolved = action
        resolved.payload = action.payload.map { evalString($0) }
        resolved.value = action.value.map { evalString($0) }
        return resolved
    }

    func lookup(_ raw: String) -> WidgetValue? {
        let p = raw.hasPrefix("$") ? String(raw.dropFirst()) : raw
        if p.hasPrefix("local.") { return local[String(p.dropFirst(6))].map(WidgetValue.string) }
        if p.hasPrefix("item.") { return item?[String(p.dropFirst(5))] }
        guard p.utf8.count <= 512 else { return nil }
        if let root = providers[p] { return root }
        guard let id = providers.keys.filter({ p.hasPrefix($0 + ".") }).max(by: { $0.count < $1.count }) else {
            return nil
        }
        return p.dropFirst(id.count + 1).split(separator: ".", omittingEmptySubsequences: false)
            .reduce(providers[id]) { $0?[String($1)] }
    }

    /// The words to show; a dash for a missing value or anything that doesn't parse.
    func evalString(_ source: String) -> String {
        guard let expression = try? WidgetExpression.text(source) else { return "—" }
        let text = value(expression)?.stringValue ?? "—"
        return text.utf8.count <= 1024 ? text : "—"
    }

    func evalDoubleOptional(_ source: String) -> Double? {
        (try? WidgetExpression.value(source)).flatMap(number)
    }

    func evalBool(_ source: String) -> Bool {
        (try? WidgetExpression.value(source)).flatMap { value($0)?.boolValue } ?? false
    }

    private func number(_ expression: WidgetExpression) -> Double? {
        value(expression)?.doubleValue.flatMap { $0.isFinite ? $0 : nil }
    }

    /// None for a missing reading, which stays missing through a calculation
    /// and never becomes zero, false or its opposite.
    private func value(_ expression: WidgetExpression) -> WidgetValue? {
        switch expression {
        case .literal(let value): return value
        case .path(let path): return lookup(path).flatMap { $0 == .null ? nil : $0 }
        case .exists(let path): return .bool((lookup(path) ?? .null) != .null)
        case .not(let inner): return value(inner)?.boolValue.map { .bool(!$0) }
        case .all(let a, let b):
            let sides = [value(a)?.boolValue, value(b)?.boolValue]
            return sides.contains(false) ? .bool(false) : sides.contains(nil) ? nil : .bool(true)
        case .any(let a, let b):
            let sides = [value(a)?.boolValue, value(b)?.boolValue]
            return sides.contains(true) ? .bool(true) : sides.contains(nil) ? nil : .bool(false)
        case .compare(let comparison, let a, let b):
            guard let left = value(a), let right = value(b) else { return nil }
            guard let x = left.doubleValue, let y = right.doubleValue else {
                let same = left.stringValue == right.stringValue
                return comparison == .equal ? .bool(same) : comparison == .unequal ? .bool(!same) : nil
            }
            return switch comparison {
            case .equal: .bool(x == y)
            case .unequal: .bool(x != y)
            case .atLeast: .bool(x >= y)
            case .atMost: .bool(x <= y)
            case .above: .bool(x > y)
            case .below: .bool(x < y)
            }
        case .math(let arithmetic, let a, let b):
            guard let x = number(a), let y = number(b) else { return nil }
            return switch arithmetic {
            case .plus: .number(x + y)
            case .minus: .number(x - y)
            case .times: .number(x * y)
            case .over: y == 0 ? nil : .number(x / y)
            }
        case .ratio(let a, let b):
            guard let x = number(a), let y = number(b), y != 0 else { return nil }
            return .number(x / y)
        case .clamp(let inner, let low, let high):
            guard let x = number(inner), let low = number(low), let high = number(high) else { return nil }
            return .number(min(max(x, low), high))
        case .choose(let test, let a, let b):
            return value(test)?.boolValue == true ? value(a) : value(b)
        case .template(let pieces):
            var text = ""
            for piece in pieces {
                switch piece {
                case .words(let words): text += words
                case .path(let path, let format):
                    guard let found = value(.path(path)) else { text += "—"; continue }
                    guard let format else { text += found.stringValue; continue }
                    guard let number = found.doubleValue, let integer = Int(exactly: number.rounded()) else { return nil }
                    let shown = switch format {
                    case .int: String(integer)
                    case .comma: integer.formatted(.number.grouping(.automatic))
                    case .pct: "\(integer)%"
                    case .plus1: String(integer + 1)
                    }
                    text += shown
                }
            }
            return .string(text)
        }
    }

    func evalSeries(_ e: String) -> [Double?] {
        samples(e).map {
            guard let n = $0.doubleValue, n.isFinite, abs(n) < 1e12 else { return nil }
            return n
        }
    }
    func evalBoolSeries(_ e: String) -> [Bool?] { samples(e).map(\.boolValue) }

    /// A list of words, such as dates.
    func evalWords(_ e: String) -> [String?] {
        samples(e).map { if case .string(let word) = $0 { word } else { nil } }
    }

    /// Oldest first, so the newest are the ones kept.
    private func samples(_ e: String) -> ArraySlice<WidgetValue> {
        guard case .array(let a) = lookup(e) else { return [] }
        return a.suffix(WidgetLimits.samples)
    }

    func binding(_ fields: [String: WidgetValue]) -> Self {
        var nested = self
        nested.item = fields
        return nested
    }

    struct Row: Identifiable {
        enum ID: Hashable { case provider(String), position(Int) }
        let id: ID
        let fields: [String: WidgetValue]
    }

    struct Page {
        var rows: [Row] = []
        var index = 0
        var last = 0
        var overflowCount = 0

        func arrows(key: String) -> [WidgetAction] {
            guard last > 0 else { return [] }
            return ["prevPage", "nextPage"].map {
                WidgetAction(kind: "local", op: $0, key: key, value: String(index), maxValue: last)
            }
        }
    }

    func rows(_ props: ForEachProps) -> [Row] { page(props).rows }

    // One selection pipeline for rendering, empty states and intent revalidation.
    // Use source positions only for anonymous or duplicate rows, never sorted offsets.
    func page(_ props: ForEachProps) -> Page {
        guard case .array(let items) = lookup(props.source) else { return Page() }
        var seen = Set<String>()
        var candidates: [Row] = []
        for (offset, item) in items.prefix(WidgetLimits.candidates).enumerated() {
            guard case .object(let fields) = item else { continue }
            let id: Row.ID
            if case .string(let key) = fields["id"], !key.isEmpty, seen.insert(key).inserted {
                id = .provider(key)
            } else {
                id = .position(offset)
            }
            if let filter = props.filter, !binding(fields).evalBool(filter) { continue }
            candidates.append(Row(id: id, fields: fields))
        }
        if let keys = props.sortBy {
            candidates.sort { lhs, rhs in
                for sort in keys {
                    let a = SortValue(lhs.fields[sort.key]), b = SortValue(rhs.fields[sort.key])
                    if a == b { continue }
                    // Missing values stay at the end in either direction.
                    guard let a else { return false }
                    guard let b else { return true }
                    return sort.direction == .desc ? b < a : a < b
                }
                return false // Swift's stable sort keeps provider order for ties.
            }
        }
        let count = min(candidates.count, max(0, props.limit ?? WidgetLimits.candidates))
        // Larger text needs the height of a row for the line under the list.
        let footer = props.pageKey != nil || props.overflowURL != nil
        let size = min(WidgetLimits.rows, max(1, props.capacity - (accessibility && footer ? 1 : 0)))
        let last = max(0, count - 1) / size
        // The page someone turned to, else the design's own first page.
        var sized = self
        sized.providers["page.size"] = .number(Double(size))
        let requested = props.pageKey.flatMap { local[$0] }.flatMap(Int.init).map(Double.init)
            ?? props.pageExpr.flatMap { sized.evalDoubleOptional($0) } ?? 0
        let index = Int(min(Double(last), max(0, requested)))
        let slice = candidates.prefix(count).dropFirst(index * size).prefix(size)
        let hidden = candidates.count { row in
            !slice.contains { $0.id == row.id } && props.overflowFilter.map { binding(row.fields).evalBool($0) } != false
        }
        return Page(rows: Array(slice), index: index, last: last, overflowCount: props.pageKey == nil ? hidden : 0)
    }

    // A consistent ordering even for heterogeneous provider fields.
    private enum SortValue: Comparable {
        case boolean(Int), number(Double), text(String)
        init?(_ value: WidgetValue?) {
            switch value {
            case .bool(let b): self = .boolean(b ? 1 : 0)
            case .number(let n) where n.isFinite: self = .number(n)
            case .string(let s): self = .text(s)
            default: return nil
            }
        }
    }
}
