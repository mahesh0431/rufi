import Foundation

/// What a design writes for a condition, a number or a line of text, parsed
/// whole or refused. Nothing here loops, calls out or sees more than the
/// values it is given.
///
/// - A **value** has paths (`$signals.today.steps`), numbers, `'quoted text'`,
///   `true`/`false`, `! && || == != > >= < <= + - * /`, brackets, and
///   `exists(path)`, `ratio(a, b)`, `clamp(value, low, high)`, `if(test, a, b)`.
/// - A **text** is plain words with `${path}` or `${path:int}` in them, a lone
///   path, `'quoted text'`, or `if(test, text, text)`.
nonisolated indirect enum WidgetExpression: Sendable, Equatable {
    enum Comparison: String, Sendable { case equal = "==", unequal = "!=", atLeast = ">=", atMost = "<=", above = ">", below = "<" }
    enum Arithmetic: String, Sendable { case plus = "+", minus = "-", times = "*", over = "/" }
    enum Format: String, Sendable { case int, comma, pct, plus1 }
    enum Piece: Sendable, Equatable { case words(String), path(String, Format?) }

    case literal(WidgetValue), path(String)
    case not(Self), all(Self, Self), any(Self, Self)
    case compare(Comparison, Self, Self), math(Arithmetic, Self, Self)
    case exists(String), ratio(Self, Self), clamp(Self, Self, Self), choose(Self, Self, Self)
    case template([Piece])

    static let bytes = 512
    static let depth = 12

    static func value(_ source: String) throws -> Self {
        try value(source, depth: 0)
    }

    private static func value(_ source: String, depth: Int) throws -> Self {
        guard source.utf8.count <= bytes else { throw SpecError.limit }
        var parser = Parser(tokens: try tokens(source))
        let result = try parser.either(depth: depth)
        guard parser.done else { throw SpecError.invalid }
        return result
    }

    static func text(_ source: String) throws -> Self {
        guard source.utf8.count <= bytes else { throw SpecError.limit }
        return try text(source, depth: 0)
    }

    private static func text(_ source: String, depth: Int) throws -> Self {
        guard depth < Self.depth else { throw SpecError.limit }
        let trimmed = source.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("if(") {
            let parts = try arguments(trimmed.dropFirst(3))
            guard parts.count == 3 else { throw SpecError.invalid }
            return try .choose(value(parts[0], depth: depth + 1), text(parts[1], depth: depth + 1),
                               text(parts[2], depth: depth + 1))
        }
        // A calculation belongs in a value; as text it would show its source.
        guard !["exists(", "ratio(", "clamp("].contains(where: trimmed.hasPrefix) else { throw SpecError.invalid }
        if trimmed.count >= 2, trimmed.hasPrefix("'"), trimmed.hasSuffix("'"), !trimmed.dropFirst().dropLast().contains("'") {
            return .literal(.string(String(trimmed.dropFirst().dropLast())))
        }
        if trimmed.hasPrefix("$"), !trimmed.hasPrefix("${") { return try .path(path(trimmed.dropFirst())) }
        return try .template(pieces(source))
    }

    /// The name of one value, such as a list or a chart's series.
    static func path(_ source: some StringProtocol) throws -> String {
        guard let first = source.first, first.isASCII, first.isLetter, source.last != ".", !source.contains(".."),
              source.allSatisfy(isPath) else { throw SpecError.invalid }
        return String(source)
    }

    private static func isPath(_ character: Character) -> Bool {
        character.isASCII && (character.isLetter || character.isNumber || character == "_" || character == ".")
    }

    private static func pieces(_ source: String) throws -> [Piece] {
        var rest = source[...], pieces: [Piece] = []
        func words(_ text: Substring) throws {
            // A bare path among words would show as code.
            for (index, character) in zip(text.indices, text) where character == "$" {
                if let next = text[index...].dropFirst().first, next.isLetter { throw SpecError.invalid }
            }
            if !text.isEmpty { pieces.append(.words(String(text))) }
        }
        while let start = rest.range(of: "${") {
            try words(rest[..<start.lowerBound])
            rest = rest[start.upperBound...]
            guard let end = rest.firstIndex(of: "}") else { throw SpecError.invalid }
            let field = rest[..<end].split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard let name = field.first else { throw SpecError.invalid }
            var format: Format?
            if field.count == 2 {
                guard let named = Format(rawValue: String(field[1])) else { throw SpecError.invalid }
                format = named
            }
            pieces.append(.path(try path(name), format))
            rest = rest[rest.index(after: end)...]
        }
        try words(rest)
        return pieces
    }

    /// The parts of `a, b, c)`, up to the bracket that closes them at the end.
    private static func arguments(_ source: Substring) throws -> [String] {
        var parts = [""], open = 0, quoted = false, closed = false
        for character in source {
            guard !closed else { throw SpecError.invalid }
            if character == "'" { quoted.toggle() }
            if !quoted {
                if character == "(" { open += 1 }
                if character == ")" {
                    if open == 0 { closed = true; continue }
                    open -= 1
                }
                if character == ",", open == 0 { parts.append(""); continue }
            }
            parts[parts.count - 1].append(character)
        }
        let trimmed = parts.map { $0.trimmingCharacters(in: .whitespaces) }
        guard closed, !trimmed.contains("") else { throw SpecError.invalid }
        return trimmed
    }

    // MARK: Values

    private enum Token: Equatable {
        case number(Double), quoted(String), path(String), word(String), sign(String)
    }

    private static func tokens(_ source: String) throws -> [Token] {
        var tokens: [Token] = [], rest = source[...]
        func take(_ matches: (Character) -> Bool) -> Substring {
            let run = rest.prefix(while: matches)
            rest = rest[run.endIndex...]
            return run
        }
        while let first = rest.first {
            if first.isWhitespace {
                rest.removeFirst()
            } else if first == "$" {
                rest.removeFirst()
                tokens.append(.path(try path(take(isPath))))
            } else if first == "'" {
                rest.removeFirst()
                let text = take { $0 != "'" }
                guard !rest.isEmpty else { throw SpecError.invalid }
                rest.removeFirst()
                tokens.append(.quoted(String(text)))
            } else if first.isASCII, first.isNumber || first == "." {
                guard let number = Double(take { $0.isASCII && ($0.isNumber || $0 == ".") }), number.isFinite else { throw SpecError.invalid }
                tokens.append(.number(number))
            } else if first.isASCII, first.isLetter {
                tokens.append(.word(String(take(isPath))))
            } else {
                let sign = ["&&", "||", "==", "!=", ">=", "<="].first(where: rest.hasPrefix) ?? String(first)
                guard sign.count == 2 || "()!,<>+-*/".contains(first) else { throw SpecError.invalid }
                rest = rest.dropFirst(sign.count)
                tokens.append(.sign(sign))
            }
        }
        return tokens
    }

    private struct Parser {
        let tokens: [Token]
        private var next = 0
        var done: Bool { next == tokens.count }

        init(tokens: [Token]) { self.tokens = tokens }

        private mutating func take(_ signs: String...) -> String? {
            guard next < tokens.count, case .sign(let sign) = tokens[next], signs.contains(sign) else { return nil }
            next += 1
            return sign
        }

        private mutating func expect(_ sign: String) throws {
            guard take(sign) != nil else { throw SpecError.invalid }
        }

        mutating func either(depth: Int) throws -> WidgetExpression {
            guard depth < WidgetExpression.depth else { throw SpecError.limit }
            var left = try both(depth)
            while take("||") != nil { left = .any(left, try both(depth)) }
            return left
        }

        private mutating func both(_ depth: Int) throws -> WidgetExpression {
            var left = try comparison(depth)
            while take("&&") != nil { left = .all(left, try comparison(depth)) }
            return left
        }

        private mutating func comparison(_ depth: Int) throws -> WidgetExpression {
            let left = try sum(depth)
            guard let sign = take("==", "!=", ">=", "<=", ">", "<"), let comparison = Comparison(rawValue: sign) else { return left }
            return .compare(comparison, left, try sum(depth))
        }

        private mutating func sum(_ depth: Int) throws -> WidgetExpression {
            var left = try product(depth)
            while let sign = take("+", "-"), let math = Arithmetic(rawValue: sign) { left = .math(math, left, try product(depth)) }
            return left
        }

        private mutating func product(_ depth: Int) throws -> WidgetExpression {
            var left = try single(depth)
            while let sign = take("*", "/"), let math = Arithmetic(rawValue: sign) { left = .math(math, left, try single(depth)) }
            return left
        }

        private mutating func single(_ depth: Int) throws -> WidgetExpression {
            guard depth < WidgetExpression.depth else { throw SpecError.limit }
            if take("!") != nil { return .not(try single(depth + 1)) }
            if take("-") != nil { return .math(.minus, .literal(.number(0)), try single(depth + 1)) }
            if take("(") != nil {
                let inner = try either(depth: depth + 1)
                try expect(")")
                return inner
            }
            guard next < tokens.count else { throw SpecError.invalid }
            defer { next += 1 }
            switch tokens[next] {
            case .number(let number): return .literal(.number(number))
            case .quoted(let text): return .literal(.string(text))
            case .path(let path): return .path(path)
            case .word("true"): return .literal(.bool(true))
            case .word("false"): return .literal(.bool(false))
            case .word(let name):
                next += 1
                try expect("(")
                var parts = [try either(depth: depth + 1)]
                while take(",") != nil { parts.append(try either(depth: depth + 1)) }
                // The closing bracket is this call's last token; `defer` steps over it.
                guard next < tokens.count, tokens[next] == .sign(")") else { throw SpecError.invalid }
                switch (name, parts.count) {
                case ("exists", 1):
                    guard case .path(let path) = parts[0] else { throw SpecError.invalid }
                    return .exists(path)
                case ("ratio", 2): return .ratio(parts[0], parts[1])
                case ("clamp", 3): return .clamp(parts[0], parts[1], parts[2])
                case ("if", 3): return .choose(parts[0], parts[1], parts[2])
                default: throw SpecError.invalid
                }
            case .sign: throw SpecError.invalid
            }
        }
    }
}
