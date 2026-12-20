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

    func evalString(_ expr: String, depth: Int = 0) -> String {
        guard depth < 12, expr.utf8.count <= 512 else { return "—" }
        let t = expr.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("if("), t.hasSuffix(")"), let a = splitArgs(String(t.dropFirst(3).dropLast())), a.count == 3 {
            return evalBool(a[0], depth: depth + 1) ? evalString(a[1], depth: depth + 1) : evalString(a[2], depth: depth + 1)
        }
        if t.hasPrefix("'"), t.hasSuffix("'"), t.count >= 2 { return String(t.dropFirst().dropLast()) }
        if t.hasPrefix("$"), !t.contains(" "), !t.contains("{") { return lookup(t)?.stringValue ?? "—" }
        var rest = expr[...], output = ""
        while let start = rest.range(of: "${") {
            output += rest[..<start.lowerBound]
            rest = rest[start.upperBound...]
            guard let end = rest.firstIndex(of: "}") else { return "—" }
            let fields = rest[..<end].split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            rest = rest[rest.index(after: end)...]
            guard let key = fields.first, !key.isEmpty, let value = lookup(String(key)), value != .null else {
                output += "—"
                continue
            }
            if fields.count == 1 {
                output += value.stringValue
            } else {
                guard let n = value.doubleValue, let integer = Int(exactly: n.rounded()) else { return "—" }
                switch fields[1] {
                case "int": output += String(integer)
                case "comma": output += integer.formatted(.number.grouping(.automatic))
                case "pct": output += "\(integer)%"
                case "plus1": output += String(integer + 1)
                default: return "—"
                }
            }
            guard output.utf8.count <= 1024 else { return "—" }
        }
        return output + rest
    }

    func evalDoubleOptional(_ expr: String, depth: Int = 0) -> Double? {
        guard depth < 12, expr.utf8.count <= 512, let value = number(expr, depth: depth), value.isFinite else { return nil }
        return value
    }

    private func number(_ expr: String, depth: Int) -> Double? {
        let t = expr.trimmingCharacters(in: .whitespaces)
        if let n = Double(t) { return n }
        if let (lhs, op, rhs) = operation(t, levels: [["+","-"], ["*","/"]]) {
            guard let a = evalDoubleOptional(lhs, depth: depth + 1), let b = evalDoubleOptional(rhs, depth: depth + 1) else { return nil }
            switch op {
            case "+": return a + b
            case "-": return a - b
            case "*": return a * b
            default: return b == 0 ? nil : a / b
            }
        }
        if t.hasPrefix("ratio("), t.hasSuffix(")"), let a = splitArgs(String(t.dropFirst(6).dropLast())), a.count == 2 {
            guard let n = evalDoubleOptional(a[0], depth: depth + 1),
                  let d = evalDoubleOptional(a[1], depth: depth + 1), d != 0 else { return nil }
            return n / d
        }
        if t.hasPrefix("clamp("), t.hasSuffix(")"), let a = splitArgs(String(t.dropFirst(6).dropLast())), a.count == 3 {
            let args = a.compactMap { evalDoubleOptional($0, depth: depth + 1) }
            guard args.count == 3 else { return nil }
            return min(max(args[0], args[1]), args[2])
        }
        if t.hasPrefix("if("), t.hasSuffix(")"), let a = splitArgs(String(t.dropFirst(3).dropLast())), a.count == 3 {
            return evalBool(a[0], depth: depth + 1) ? evalDoubleOptional(a[1], depth: depth + 1) : evalDoubleOptional(a[2], depth: depth + 1)
        }
        return lookup(t)?.doubleValue
    }

    func evalBool(_ expr: String, depth: Int = 0) -> Bool {
        boolean(expr, depth: depth) ?? false
    }

    private func boolean(_ expr: String, depth: Int) -> Bool? {
        guard depth < 12, expr.utf8.count <= 512 else { return nil }
        let t = expr.trimmingCharacters(in: .whitespaces)
        if t == "true" { return true }; if t == "false" { return false }
        if t.hasPrefix("!") { return boolean(String(t.dropFirst()), depth: depth + 1).map(!) }
        if t.hasPrefix("exists("), t.hasSuffix(")") {
            return (lookup(String(t.dropFirst(7).dropLast())) ?? .null) != .null
        }
        if let (lhs, op, rhs) = operation(t, levels: [["==", "!=", ">=", "<=", ">", "<"]]) {
            if op == "==" || op == "!=" {
                if let a = evalDoubleOptional(lhs, depth: depth + 1), let b = evalDoubleOptional(rhs, depth: depth + 1) {
                    return op == "==" ? a == b : a != b
                }
                let a = evalString(lhs, depth: depth + 1), b = evalString(rhs, depth: depth + 1)
                guard a != "—", b != "—" else { return nil }
                return op == "==" ? a == b : a != b
            }
            guard let a = evalDoubleOptional(lhs, depth: depth + 1), let b = evalDoubleOptional(rhs, depth: depth + 1) else { return nil }
            return op == ">=" ? a >= b : op == "<=" ? a <= b : op == ">" ? a > b : a < b
        }
        return lookup(t)?.boolValue
    }

    func evalSeries(_ e: String) -> [Double?] {
        guard case .array(let a) = lookup(e) else { return [] }
        return a.prefix(WidgetLimits.samples).map {
            guard let n = $0.doubleValue, n.isFinite, abs(n) < 1e12 else { return nil }
            return n
        }
    }
    func evalBoolSeries(_ e: String) -> [Bool?] {
        guard case .array(let a) = lookup(e) else { return [] }
        return a.prefix(WidgetLimits.samples).map { $0.boolValue }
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
        let size = min(WidgetLimits.rows, max(1, props.capacity - (accessibility && props.pageKey != nil ? 1 : 0)))
        let last = max(0, count - 1) / size
        let requested = props.pageKey.flatMap { local[$0] }.flatMap(Int.init).map(Double.init)
            ?? props.pageExpr.flatMap { evalDoubleOptional($0) } ?? 0
        let index = Int(min(Double(last), max(0, requested)))
        let slice = candidates.prefix(count).dropFirst(index * size).prefix(size)
        return Page(rows: Array(slice), index: index, last: last,
                    overflowCount: props.pageKey == nil ? max(0, candidates.count - slice.count) : 0)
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

    // Only split top-level, space-delimited operators. The last match at the
    // lowest precedence makes subtraction and division left-associative.
    private func operation(_ text: String, levels: [[String]]) -> (String, String, String)? {
        guard text.contains(" ") else { return nil }
        var nesting = 0, quoted = false, best = levels.count
        var result: (String, String, String)?
        for i in text.indices {
            switch text[i] {
            case "'": quoted.toggle()
            case "(" where !quoted: nesting += 1
            case ")" where !quoted: nesting -= 1
            case " " where !quoted && nesting == 0:
                let tail = text[text.index(after: i)...]
                guard let end = tail.firstIndex(of: " ") else { continue }
                let op = String(tail[..<end])
                if let rank = levels.firstIndex(where: { $0.contains(op) }), rank <= best {
                    best = rank
                    result = (String(text[..<i]), op, String(tail[tail.index(after: end)...]))
                }
            default: break
            }
        }
        return result
    }

    private func splitArgs(_ s: String) -> [String]? {
        var out: [String] = [], cur = "", d = 0, q = false
        for ch in s {
            if ch == "'" { q.toggle(); cur.append(ch) }
            else if !q && ch == "(" { d += 1; cur.append(ch) }
            else if !q && ch == ")" { d -= 1; cur.append(ch) }
            else if !q && d == 0 && ch == "," { out.append(cur.trimmingCharacters(in: .whitespaces)); cur = "" }
            else { cur.append(ch) }
        }
        guard d == 0, !q, !cur.isEmpty else { return nil }
        out.append(cur.trimmingCharacters(in: .whitespaces))
        return out
    }
}
