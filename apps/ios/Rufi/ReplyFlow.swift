import cmark_gfm
import cmark_gfm_extensions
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
    /// single live trailing block so streaming only re-renders the trailing block.
    struct SplitBlocks: Equatable, Sendable {
        let completed: [String]
        let live: String
    }

    /// Splits `text` using `cmark_gfm`'s actual top-level AST block boundaries
    /// so nested visuals under list items, indented code blocks with blank
    /// lines, and all GFM constructs keep exact structure. Falls back to a
    /// single block whenever `]:` appears (which every CommonMark link
    /// reference definition, single-line or multiline, must contain).
    static func splitBlocks(_ text: String) -> SplitBlocks {
        guard !text.isEmpty else { return SplitBlocks(completed: [], live: "") }
        if text.contains("]:") {
            return SplitBlocks(completed: [], live: text)
        }
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else {
            return SplitBlocks(completed: [], live: text)
        }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let syntax = cmark_find_syntax_extension(name) {
                cmark_parser_attach_syntax_extension(parser, syntax)
            }
        }
        cmark_parser_feed(parser, text, text.utf8.count)
        guard let document = cmark_parser_finish(parser) else {
            return SplitBlocks(completed: [], live: text)
        }
        defer { cmark_node_free(document) }

        var startLines: [Int] = []
        var child = cmark_node_first_child(document)
        while let node = child {
            startLines.append(Int(cmark_node_get_start_line(node)))
            child = cmark_node_next(node)
        }
        guard startLines.count > 1 else {
            return SplitBlocks(completed: [], live: text)
        }

        // Build 1-based line start indices in one UTF-8 pass.
        let utf8 = text.utf8
        var lineStarts: [String.Index] = [utf8.startIndex]
        var cursor = utf8.startIndex
        while cursor < utf8.endIndex {
            if utf8[cursor] == 0x0A { // '\n'
                lineStarts.append(utf8.index(after: cursor))
            }
            cursor = utf8.index(after: cursor)
        }

        func indexOf(line: Int) -> String.Index {
            let zeroBased = max(0, line - 1)
            return zeroBased < lineStarts.count ? lineStarts[zeroBased] : text.endIndex
        }

        var completed: [String] = []
        completed.reserveCapacity(startLines.count - 1)
        for i in 0..<(startLines.count - 1) {
            let from = indexOf(line: startLines[i])
            let to = indexOf(line: startLines[i + 1])
            guard from <= to else { continue }
            var slice = text[from..<to]
            while slice.last?.isWhitespace == true { slice.removeLast() }
            if !slice.isEmpty { completed.append(String(slice)) }
        }
        let liveFrom = indexOf(line: startLines[startLines.count - 1])
        var liveSlice = text[liveFrom..<text.endIndex]
        while liveSlice.last?.isWhitespace == true { liveSlice.removeLast() }
        return SplitBlocks(completed: completed, live: String(liveSlice))
    }

    /// The reply's blocks that are whole: every top-level block but the
    /// last, which may still grow. "" while the first is being written.
    static func finishedBlocks(_ text: String) -> String {
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else { return "" }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let syntax = cmark_find_syntax_extension(name) {
                cmark_parser_attach_syntax_extension(parser, syntax)
            }
        }
        cmark_parser_feed(parser, text, text.utf8.count)
        guard let document = cmark_parser_finish(parser) else { return "" }
        defer { cmark_node_free(document) }
        guard let last = cmark_node_last_child(document) else { return "" }
        let start = Int(cmark_node_get_start_line(last))
        var line = 1
        var cut = text.startIndex
        while line < start, let newline = text[cut...].firstIndex(of: "\n") {
            line += 1
            cut = text.index(after: newline)
        }
        var finished = text[..<cut]
        while finished.last?.isWhitespace == true { finished.removeLast() }
        return String(finished)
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
