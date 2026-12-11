import Foundation

/// How a reply shows while it is written, as Settings › Chat on the Mac
/// chose, the same as the Mac draws it. Paragraph by paragraph: each
/// top-level Markdown block once the next one has started, as the parser
/// MarkdownUI draws with reads them; the one being written waits. Word by
/// word: the words as they come, at a pace that follows how much waits.
/// Whole reply: nothing until it is done. The reply itself is the same.
enum ReplyFlow: String {
    case paragraphs, words, whole

    /// Top-level Markdown blocks split into immutable completed blocks and the
    /// single live trailing block so streaming only re-parses the trailing block.
    struct SplitBlocks: Equatable, Sendable {
        let completed: [String]
        let live: String
    }

    /// Splits `text` into completed top-level Markdown blocks and the trailing
    /// live block using direct UTF-8 byte scanning (no grapheme clustering or
    /// `cmark_gfm` parse). Falls back to a single block when a Markdown link
    /// reference definition (`[label]: url`) is present so cross-block
    /// references resolve identically.
    static func splitBlocks(_ text: String) -> SplitBlocks {
        guard !text.isEmpty else { return SplitBlocks(completed: [], live: "") }
        if hasReferenceDefinition(text) {
            return SplitBlocks(completed: [], live: text)
        }

        let utf8 = text.utf8
        let end = utf8.endIndex
        var completed: [String] = []
        var blockStart = utf8.startIndex
        var blockEnd = utf8.startIndex
        var hasBlock = false
        var inListOrQuote = false
        var wasAtxHeading = false
        var sawBlank = false
        var openFence: (mark: UInt8, count: Int)?

        var cursor = utf8.startIndex
        while cursor < end {
            let lineStart = cursor
            var rawEnd = cursor
            while rawEnd < end, utf8[rawEnd] != 0x0A { // '\n'
                rawEnd = utf8.index(after: rawEnd)
            }
            let hasNewline = rawEnd < end
            let lineEnd: String.Index
            if rawEnd > lineStart {
                let before = utf8.index(before: rawEnd)
                lineEnd = utf8[before] == 0x0D ? before : rawEnd // '\r'
            } else {
                lineEnd = rawEnd
            }
            cursor = hasNewline ? utf8.index(after: rawEnd) : end

            // Count leading spaces
            var rest = lineStart
            var indent = 0
            while rest < lineEnd, utf8[rest] == 0x20 { // ' '
                indent += 1
                rest = utf8.index(after: rest)
            }
            // Check blank line
            var scanBlank = rest
            while scanBlank < lineEnd, utf8[scanBlank] == 0x20 || utf8[scanBlank] == 0x09 {
                scanBlank = utf8.index(after: scanBlank)
            }
            let blank = scanBlank == lineEnd

            if let fence = openFence {
                blockEnd = lineEnd
                if indent <= 3 {
                    var p = rest
                    var run = 0
                    while p < lineEnd, utf8[p] == fence.mark {
                        run += 1
                        p = utf8.index(after: p)
                    }
                    if run >= fence.count, hasNewline {
                        while p < lineEnd, utf8[p] == 0x20 || utf8[p] == 0x09 {
                            p = utf8.index(after: p)
                        }
                        if p == lineEnd {
                            completed.append(String(text[blockStart..<lineEnd]))
                            hasBlock = false
                            openFence = nil
                            sawBlank = false
                            inListOrQuote = false
                            wasAtxHeading = false
                        }
                    }
                }
                continue
            }

            if blank {
                if hasBlock { sawBlank = true }
                continue
            }

            // Opening fenced code block (``` 0x60 or ~~~ 0x7E)
            if indent <= 3, rest < lineEnd {
                let mark = utf8[rest]
                if mark == 0x60 || mark == 0x7E {
                    var p = rest
                    var run = 0
                    while p < lineEnd, utf8[p] == mark {
                        run += 1
                        p = utf8.index(after: p)
                    }
                    if run >= 3 {
                        var hasBacktickInInfo = false
                        if mark == 0x60 {
                            var q = p
                            while q < lineEnd {
                                if utf8[q] == 0x60 { hasBacktickInInfo = true; break }
                                q = utf8.index(after: q)
                            }
                        }
                        if !hasBacktickInInfo {
                            if hasBlock {
                                completed.append(String(text[blockStart..<blockEnd]))
                            }
                            blockStart = lineStart
                            blockEnd = lineEnd
                            hasBlock = true
                            openFence = (mark, run)
                            sawBlank = false
                            inListOrQuote = false
                            wasAtxHeading = false
                            continue
                        }
                    }
                }
            }

            let isAtxHeading = indent <= 3 && Self.isAtxHeading(utf8, from: rest, to: lineEnd)

            if hasBlock, sawBlank || wasAtxHeading || isAtxHeading {
                let staysInLooseBlock = sawBlank && !wasAtxHeading && inListOrQuote
                    && (indent >= 2 || (lineStart < lineEnd && utf8[lineStart] == 0x09)
                        || isListOrQuoteStart(utf8, from: rest, to: lineEnd))
                if !staysInLooseBlock {
                    completed.append(String(text[blockStart..<blockEnd]))
                    hasBlock = false
                    sawBlank = false
                    inListOrQuote = false
                    wasAtxHeading = false
                }
            }

            if !hasBlock {
                blockStart = lineStart
                hasBlock = true
                sawBlank = false
                inListOrQuote = indent <= 3 && isListOrQuoteStart(utf8, from: rest, to: lineEnd)
                wasAtxHeading = isAtxHeading
            } else {
                sawBlank = false
                wasAtxHeading = false
            }
            blockEnd = lineEnd
        }

        let live = hasBlock ? String(text[blockStart..<blockEnd]) : ""
        return SplitBlocks(completed: completed, live: live)
    }

    private static func isAtxHeading(_ utf8: String.UTF8View, from start: String.Index, to end: String.Index) -> Bool {
        var p = start
        var hashes = 0
        while p < end, utf8[p] == 0x23 { // '#'
            hashes += 1
            p = utf8.index(after: p)
            if hashes > 6 { return false }
        }
        guard hashes >= 1 else { return false }
        return p == end || utf8[p] == 0x20 || utf8[p] == 0x09
    }

    private static func isListOrQuoteStart(_ utf8: String.UTF8View, from start: String.Index, to end: String.Index) -> Bool {
        guard start < end else { return false }
        let first = utf8[start]
        if first == 0x3E { return true } // '>'
        if first == 0x2D || first == 0x2A || first == 0x2B { // '-', '*', '+'
            let next = utf8.index(after: start)
            return next == end || utf8[next] == 0x20 || utf8[next] == 0x09
        }
        if first >= 0x30 && first <= 0x39 { // '0'...'9'
            var p = start
            var digits = 0
            while p < end, utf8[p] >= 0x30 && utf8[p] <= 0x39 {
                digits += 1
                if digits > 9 { return false }
                p = utf8.index(after: p)
            }
            guard p < end, utf8[p] == 0x2E || utf8[p] == 0x29 else { return false } // '.' or ')'
            let afterPunct = utf8.index(after: p)
            return afterPunct == end || utf8[afterPunct] == 0x20 || utf8[afterPunct] == 0x09
        }
        return false
    }

    /// Fast UTF-8 scan for `[label]: url` reference link definitions at line start.
    private static func hasReferenceDefinition(_ text: String) -> Bool {
        let utf8 = text.utf8
        let end = utf8.endIndex
        var cursor = utf8.startIndex
        while cursor < end {
            var p = cursor
            var spaces = 0
            while p < end, utf8[p] == 0x20, spaces < 3 {
                spaces += 1
                p = utf8.index(after: p)
            }
            if p < end, utf8[p] == 0x5B { // '['
                p = utf8.index(after: p)
                var hasLabel = false
                while p < end, utf8[p] != 0x0A, utf8[p] != 0x5D {
                    hasLabel = true
                    p = utf8.index(after: p)
                }
                if hasLabel, p < end, utf8[p] == 0x5D {
                    let afterClose = utf8.index(after: p)
                    if afterClose < end, utf8[afterClose] == 0x3A { // ':'
                        return true
                    }
                }
            }
            while cursor < end, utf8[cursor] != 0x0A {
                cursor = utf8.index(after: cursor)
            }
            if cursor < end { cursor = utf8.index(after: cursor) }
        }
        return false
    }

    /// The reply's blocks that are whole: every top-level block but the
    /// last, which may still grow. "" while the first is being written.
    static func finishedBlocks(_ text: String) -> String {
        let split = splitBlocks(text)
        guard !split.completed.isEmpty else { return "" }
        return split.completed.joined(separator: "\n\n")
    }

    /// Where the last whole word up to `upTo` (in UTF-16) ends: just before
    /// a space that follows it. 0 when none has. Scans `text.utf16` directly
    /// with zero heap allocation or buffer copy.
    static func wordsEnd(_ text: String, upTo: Int) -> Int {
        let utf16 = text.utf16
        let count = utf16.count
        guard count > 1, upTo > 0 else { return 0 }
        let target = min(upTo, count - 1)
        var offset = target
        var idx = utf16.index(utf16.startIndex, offsetBy: target)
        let space: (UInt16) -> Bool = { $0 == 0x20 || $0 == 0x0A || $0 == 0x09 || $0 == 0x0D }
        while offset > 0 {
            let prev = utf16.index(before: idx)
            if space(utf16[idx]) && !space(utf16[prev]) { return offset }
            idx = prev
            offset -= 1
        }
        return 0
    }

    /// At least one character every 5 ms; what waits shows within 250 ms.
    static let msPerCharacter = 5.0
    static let catchUpMs = 250.0

    /// How far the flow has come after `ms` more, from `shown` towards
    /// `length`: quicker the more waits, so it keeps up without a jump.
    static func paced(_ shown: Double, length: Int, ms: Double) -> Double {
        let waiting = Double(length) - shown
        guard waiting > 0 else { return Double(length) }
        let perMs = max(waiting / catchUpMs, 1 / msPerCharacter)
        return min(Double(length), shown + ms * perMs)
    }

    /// The first `count` UTF-16 units of `text`, which end at a space.
    static func prefix(_ text: String, _ count: Int) -> String {
        let utf16 = text.utf16
        guard count > 0 else { return "" }
        guard count < utf16.count else { return text }
        let end = utf16.index(utf16.startIndex, offsetBy: count)
        if let scalarEnd = end.samePosition(in: text) {
            return String(text[..<scalarEnd])
        }
        return String(decoding: utf16.prefix(count), as: UTF16.self)
    }
}

/// Word by word's pace for one reply. It keeps its clock from step to step,
/// new text or not, so the time between steps always counts: text that
/// comes faster than the view's ticks still flows.
struct WordPace {
    private var at: Double?
    private var last: ContinuousClock.Instant?
    /// The most one step counts, so text after a pause (a tool running)
    /// flows too, rather than showing at once.
    static let longestStepMs = 100.0

    /// The whole words of `text` shown `now`: all it holds the first time
    /// (a reply opened while it is written), then as far as the pace came.
    mutating func step(_ text: String, at now: ContinuousClock.Instant) -> Int {
        let length = text.utf16.count
        let since = last.map { min(Self.longestStepMs, max(0, (now - $0) / .milliseconds(1))) } ?? 0
        let paced = at.map { ReplyFlow.paced($0, length: length, ms: since) } ?? Double(length)
        at = paced
        last = now
        return ReplyFlow.wordsEnd(text, upTo: Int(paced))
    }

    /// The pace has reached the end of `text`.
    func caughtUp(_ text: String) -> Bool {
        (at ?? 0) >= Double(text.utf16.count)
    }
}
