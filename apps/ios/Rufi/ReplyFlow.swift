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

    /// Splits `text` into lines following CommonMark / `cmark_gfm` line endings
    /// (`\r\n`, `\n`, and bare `\r` each end a line).
    static func lines(of text: String) -> [Substring] {
        let utf8 = text.utf8
        let end = utf8.endIndex
        var result: [Substring] = []
        var lineStart = utf8.startIndex
        var cursor = lineStart
        while cursor < end {
            let byte = utf8[cursor]
            if byte == 0x0A { // '\n'
                result.append(text[lineStart..<cursor])
                cursor = utf8.index(after: cursor)
                lineStart = cursor
            } else if byte == 0x0D { // '\r' or '\r\n'
                result.append(text[lineStart..<cursor])
                cursor = utf8.index(after: cursor)
                if cursor < end, utf8[cursor] == 0x0A {
                    cursor = utf8.index(after: cursor)
                }
                lineStart = cursor
            } else {
                cursor = utf8.index(after: cursor)
            }
        }
        result.append(text[lineStart..<end])
        return result
    }

    /// Builds 1-based line start indices matching CommonMark / `cmark_gfm` line
    /// endings (`\r\n`, `\n`, and bare `\r` each advance one line).
    private static func lineStarts(in text: String) -> [String.Index] {
        let utf8 = text.utf8
        let end = utf8.endIndex
        var starts: [String.Index] = [utf8.startIndex]
        var cursor = utf8.startIndex
        while cursor < end {
            let byte = utf8[cursor]
            if byte == 0x0A { // '\n'
                cursor = utf8.index(after: cursor)
                starts.append(cursor)
            } else if byte == 0x0D { // '\r' or '\r\n'
                cursor = utf8.index(after: cursor)
                if cursor < end, utf8[cursor] == 0x0A {
                    cursor = utf8.index(after: cursor)
                }
                starts.append(cursor)
            } else {
                cursor = utf8.index(after: cursor)
            }
        }
        return starts
    }

    private static func parseDocument(_ text: String) -> UnsafeMutablePointer<cmark_node>? {
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else { return nil }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let syntax = cmark_find_syntax_extension(name) {
                cmark_parser_attach_syntax_extension(parser, syntax)
            }
        }
        cmark_parser_feed(parser, text, text.utf8.count)
        return cmark_parser_finish(parser)
    }

    /// True when `node` is a top-level `rufi-visual` fenced code block whose
    /// closing fence has already arrived in `text`.
    private static func isClosedVisual(
        _ node: UnsafeMutablePointer<cmark_node>,
        in text: String,
        lineStarts: [String.Index]
    ) -> Bool {
        guard cmark_node_get_type(node) == CMARK_NODE_CODE_BLOCK else { return false }
        let info = cmark_node_get_fence_info(node).map(String.init(cString:))
        guard Visuals.isVisual(info) else { return false }
        let zeroBased = max(0, Int(cmark_node_get_start_line(node)) - 1)
        let from = zeroBased < lineStarts.count ? lineStarts[zeroBased] : text.endIndex
        let scanned = Visuals.scan(String(text[from..<text.endIndex]))
        return scanned.last?.whole == true
    }

    /// Splits `text` using `cmark_gfm`'s actual top-level AST block boundaries
    /// so nested visuals under list items, indented code blocks with blank
    /// lines, and all GFM constructs keep exact structure. Falls back to a
    /// single block only when a CommonMark link reference definition appears
    /// outside fenced code blocks.
    static func splitBlocks(_ text: String) -> SplitBlocks {
        guard !text.isEmpty else { return SplitBlocks(completed: [], live: "") }
        if ReplySplit.hasLinkReferenceDefinition(outsideFencesIn: text) {
            return SplitBlocks(completed: [], live: text)
        }
        guard let document = parseDocument(text) else {
            return SplitBlocks(completed: [], live: text)
        }
        defer { cmark_node_free(document) }

        var nodes: [UnsafeMutablePointer<cmark_node>] = []
        var child = cmark_node_first_child(document)
        while let node = child {
            nodes.append(node)
            child = cmark_node_next(node)
        }
        guard !nodes.isEmpty else {
            return SplitBlocks(completed: [], live: "")
        }

        let starts = lineStarts(in: text)
        func indexOf(line: Int) -> String.Index {
            let zeroBased = max(0, line - 1)
            return zeroBased < starts.count ? starts[zeroBased] : text.endIndex
        }

        let lastComplete = isClosedVisual(nodes[nodes.count - 1], in: text, lineStarts: starts)
        if nodes.count == 1 && !lastComplete {
            return SplitBlocks(completed: [], live: text)
        }

        let completedCount = lastComplete ? nodes.count : nodes.count - 1
        var completed: [String] = []
        completed.reserveCapacity(completedCount)
        for i in 0..<completedCount {
            let from = indexOf(line: Int(cmark_node_get_start_line(nodes[i])))
            let to = (i + 1 < nodes.count)
                ? indexOf(line: Int(cmark_node_get_start_line(nodes[i + 1])))
                : text.endIndex
            guard from <= to else { continue }
            var slice = text[from..<to]
            while slice.last?.isWhitespace == true { slice.removeLast() }
            if !slice.isEmpty { completed.append(String(slice)) }
        }
        if lastComplete {
            return SplitBlocks(completed: completed, live: "")
        }
        let liveFrom = indexOf(line: Int(cmark_node_get_start_line(nodes[nodes.count - 1])))
        var liveSlice = text[liveFrom..<text.endIndex]
        while liveSlice.last?.isWhitespace == true { liveSlice.removeLast() }
        return SplitBlocks(completed: completed, live: String(liveSlice))
    }

    private static let finishedCache: NSCache<NSString, NSString> = {
        let cache = NSCache<NSString, NSString>()
        cache.countLimit = 64
        cache.totalCostLimit = 512 * 1024
        return cache
    }()

    /// True when `text` ends inside an unclosed `rufi-visual` fenced code block.
    static func hasOpenVisualFence(in text: String) -> Bool {
        guard text.contains("rufi-visual") else { return false }
        return Visuals.scan(text).last?.whole == false
    }

    /// The reply's blocks that are whole: every top-level block before the
    /// last, plus the last block itself when it is a closed `rufi-visual`
    /// fenced code block. "" while the first unfinished block is being written
    /// or when a CommonMark link reference definition appears outside fences.
    static func finishedBlocks(_ text: String) -> String {
        guard !text.isEmpty else { return "" }
        let key = text as NSString
        if let cached = finishedCache.object(forKey: key) {
            return cached as String
        }
        let result: String
        if ReplySplit.hasLinkReferenceDefinition(outsideFencesIn: text) {
            result = ""
        } else if let document = parseDocument(text) {
            defer { cmark_node_free(document) }
            if let last = cmark_node_last_child(document) {
                let starts = lineStarts(in: text)
                if isClosedVisual(last, in: text, lineStarts: starts) {
                    var whole = text[...]
                    while whole.last?.isWhitespace == true { whole.removeLast() }
                    result = String(whole)
                } else {
                    let start = Int(cmark_node_get_start_line(last))
                    let zeroBased = max(0, start - 1)
                    let cut = zeroBased < starts.count ? starts[zeroBased] : text.endIndex
                    var finished = text[..<cut]
                    while finished.last?.isWhitespace == true { finished.removeLast() }
                    result = String(finished)
                }
            } else {
                result = ""
            }
        } else {
            result = ""
        }
        finishedCache.setObject(result as NSString, forKey: key, cost: max(1, text.utf8.count))
        return result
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
