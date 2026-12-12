import cmark_gfm
import cmark_gfm_extensions
import MarkdownUI
import SwiftUI

/// A reply: one Markdown document, as the Mac draws it, with each visual
/// block drawn as a card in its place (ADR 0034). While it is written, it
/// shows as the Mac's Settings › Chat chose (ReplyFlow): its whole blocks,
/// its words, or nothing until it is done.
struct ReplyView: View {
    let entry: Entry
    let streaming: Bool
    /// Whether live reply-flow animation runs; false for offline/cached views
    /// while still guarding incomplete visual fences when `streaming` is true.
    var animate = true
    let chat: ChatModel
    /// Word by word: its pace, and the words shown, in UTF-16. Until it
    /// starts, the words the reply holds show at once.
    @State private var pace = WordPace()
    @State private var shown: Int?
    @Environment(\.isMeasuringRow) private var isMeasuringRow

    var body: some View {
        let flow = streaming && animate ? chat.replyFlow : nil
        let text = switch flow {
        case .paragraphs?: ReplyFlow.finishedBlocks(entry.text)
        case .words?: ReplyFlow.prefix(entry.text, shown ?? ReplyFlow.wordsEnd(entry.text, upTo: entry.text.utf16.count))
        case .whole?: ""
        case nil: entry.text
        }
        // One view in every way, so a card drawn while the reply is written
        // stays as it is when the reply ends.
        if !text.isEmpty {
            if isMeasuringRow {
                ReplyText(text: text, incomplete: streaming, id: entry.id, chat: chat)
            } else {
                ReplyText(text: text, incomplete: streaming, id: entry.id, chat: chat)
                    .task(id: flow == .words ? entry.text : nil) {
                        if flow == .words { await flowWords() }
                    }
            }
        }
    }

    /// The words, at a pace that follows how much waits, so uneven parts
    /// from the AI flow evenly. New text restarts this; the pace keeps its
    /// clock, so text that comes faster than a tick still flows.
    private func flowWords() async {
        let text = entry.text
        while true {
            let words = pace.step(text, at: .now)
            if words != shown { shown = words }
            guard !pace.caughtUp(text), (try? await Task.sleep(for: .milliseconds(33))) != nil else { return }
        }
    }
}

/// A reply's text. Completed replies render as a single whole Markdown document
/// so all CommonMark/GFM structure stays untouched; streaming replies split on
/// `cmark_gfm`'s top-level AST boundaries so completed blocks stay memoized and
/// only the live trailing block re-renders.
private struct ReplyText: View {
    let text: String
    let incomplete: Bool
    let id: String
    let chat: ChatModel

    var body: some View {
        if !incomplete {
            MarkdownBlockView(
                text: text,
                incomplete: false,
                id: id,
                visualOffset: 0,
                chat: chat
            )
            .equatable()
        } else {
            let split = ReplyFlow.splitBlocks(text)
            let blocks = split.live.isEmpty ? split.completed : split.completed + [split.live]
            let offsets = Self.visualOffsets(for: blocks)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(blocks.indices), id: \.self) { index in
                    let isLive = index == blocks.count - 1 && !split.live.isEmpty
                    MarkdownBlockView(
                        text: blocks[index],
                        incomplete: isLive,
                        id: id,
                        visualOffset: offsets[index],
                        chat: chat
                    )
                    .equatable()
                }
            }
        }
    }

    private static func visualOffsets(for blocks: [String]) -> [Int] {
        var offsets: [Int] = []
        offsets.reserveCapacity(blocks.count)
        var seen = 0
        for block in blocks {
            offsets.append(seen)
            if block.contains("rufi-visual") {
                seen += Visuals.scan(block).count
            }
        }
        return offsets
    }
}

/// One block of a completed reply split for independent `LazyVStack` rows:
/// either a contiguous Markdown section or a standalone top-level `rufi-visual`.
nonisolated enum ReplyBlock: Equatable, Hashable, Sendable {
    case markdown(String, visualOffset: Int)
    case visual(html: String, visualIndex: Int)
}

/// Splits a completed reply on top-level `rufi-visual`, table, code block, and
/// prose chunk boundaries so each section mounts and recycles independently.
enum ReplySplit {
    private static let targetProseChunkBytes = 500
    private static let headingFlushThresholdBytes = 350
    private static let linkRefRegex = try! NSRegularExpression(
        pattern: #"(?m)^[ ]{0,3}\[(?:[^\]\r\n]|\r?\n(?![ \t]*(?:\r?\n|$)))+\]:"#
    )

    private final class CachedBlocks: NSObject {
        let blocks: [ReplyBlock]

        init(_ blocks: [ReplyBlock]) {
            self.blocks = blocks
        }
    }

    private static let cache: NSCache<NSString, CachedBlocks> = {
        let cache = NSCache<NSString, CachedBlocks>()
        cache.countLimit = 128
        cache.totalCostLimit = 2 * 1024 * 1024
        return cache
    }()

    static func blocks(of text: String) -> [ReplyBlock] {
        guard !text.isEmpty else { return [] }
        if !text.contains("rufi-visual"),
           !text.contains("```"),
           !text.contains("~~~"),
           !text.contains("|"),
           text.utf8.count < targetProseChunkBytes {
            return [.markdown(text, visualOffset: 0)]
        }
        let key = text as NSString
        if let cached = cache.object(forKey: key) {
            return cached.blocks
        }
        let parsed: [ReplyBlock]
        if hasLinkReferenceDefinition(outsideFencesIn: text) {
            parsed = [.markdown(text, visualOffset: 0)]
        } else {
            parsed = parseBlocks(of: text)
        }
        cache.setObject(CachedBlocks(parsed), forKey: key, cost: max(1, text.utf8.count))
        return parsed
    }

    /// True only when a CommonMark link reference definition (`^\s{0,3}\[...\]:`)
    /// appears outside fenced code blocks, so Tailwind arbitrary variants like
    /// `[&>tr]:border-b` inside `rufi-visual` HTML never block splitting.
    static func hasLinkReferenceDefinition(outsideFencesIn text: String) -> Bool {
        guard text.contains("]:") else { return false }
        var outsideLines: [Substring] = []
        var openFence: (mark: Character, count: Int)?
        for line in ReplyFlow.lines(of: text) {
            let indent = line.prefix { $0 == " " }.count
            let rest = line.dropFirst(indent)
            if let fence = openFence {
                let run = rest.prefix { $0 == fence.mark }.count
                if indent <= 3, run >= fence.count, rest.dropFirst(run).allSatisfy({ $0 == " " || $0 == "\t" }) {
                    openFence = nil
                }
                outsideLines.append("")
            } else if indent <= 3, let mark = rest.first, mark == "`" || mark == "~" {
                let run = rest.prefix { $0 == mark }.count
                if run >= 3, !(mark == "`" && rest.dropFirst(run).contains("`")) {
                    openFence = (mark, run)
                    outsideLines.append("")
                } else {
                    outsideLines.append(line)
                }
            } else {
                outsideLines.append(line)
            }
        }
        let nonFenced = outsideLines.joined(separator: "\n")
        guard nonFenced.contains("]:") else { return false }
        let range = NSRange(nonFenced.startIndex..., in: nonFenced)
        return linkRefRegex.firstMatch(in: nonFenced, range: range) != nil
    }

    private static func parseBlocks(of text: String) -> [ReplyBlock] {
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else {
            return [.markdown(text, visualOffset: 0)]
        }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let syntax = cmark_find_syntax_extension(name) {
                cmark_parser_attach_syntax_extension(parser, syntax)
            }
        }
        cmark_parser_feed(parser, text, text.utf8.count)
        guard let document = cmark_parser_finish(parser) else {
            return [.markdown(text, visualOffset: 0)]
        }
        defer { cmark_node_free(document) }

        var nodes: [UnsafeMutablePointer<cmark_node>] = []
        var child = cmark_node_first_child(document)
        while let node = child {
            nodes.append(node)
            child = cmark_node_next(node)
        }
        guard !nodes.isEmpty else {
            return [.markdown(text, visualOffset: 0)]
        }

        let starts = lineStarts(in: text)
        func indexOf(line: Int) -> String.Index {
            let zeroBased = max(0, line - 1)
            return zeroBased < starts.count ? starts[zeroBased] : text.endIndex
        }

        var result: [ReplyBlock] = []
        var markdownStart: String.Index?
        var markdownBytes = 0
        var lastWasHeading = false
        var visualCount = 0

        func emitMarkdownSlice(_ start: String.Index, _ end: String.Index) {
            guard start < end else { return }
            var slice = text[start..<end]
            while slice.first == "\n" || slice.first == "\r" { slice.removeFirst() }
            while slice.last?.isWhitespace == true { slice.removeLast() }
            if !slice.isEmpty {
                let chunk = String(slice)
                let offset = visualCount
                result.append(.markdown(chunk, visualOffset: offset))
                if chunk.contains("rufi-visual") {
                    visualCount += Visuals.scan(chunk).count
                }
            }
        }

        func flushMarkdown(upTo end: String.Index) {
            if let start = markdownStart {
                emitMarkdownSlice(start, end)
            }
            markdownStart = nil
            markdownBytes = 0
            lastWasHeading = false
        }

        for i in 0..<nodes.count {
            let node = nodes[i]
            let from = indexOf(line: Int(cmark_node_get_start_line(node)))
            let to = (i + 1 < nodes.count)
                ? indexOf(line: Int(cmark_node_get_start_line(nodes[i + 1])))
                : text.endIndex
            let nodeType = cmark_node_get_type(node)
            let typeName = String(cString: cmark_node_get_type_string(node))
            let isTopLevelVisual: Bool = {
                guard nodeType == CMARK_NODE_CODE_BLOCK else { return false }
                let info = cmark_node_get_fence_info(node).map(String.init(cString:))
                return Visuals.isVisual(info)
            }()

            if isTopLevelVisual {
                flushMarkdown(upTo: from)
                let slice = from <= to ? String(text[from..<to]) : ""
                let html: String
                if let scanned = Visuals.scan(slice).first {
                    html = scanned.html
                } else {
                    var literal = cmark_node_get_literal(node).map(String.init(cString:)) ?? ""
                    if literal.hasSuffix("\n") { literal.removeLast() }
                    html = literal
                }
                result.append(.visual(html: html, visualIndex: visualCount))
                visualCount += 1
            } else if nodeType == CMARK_NODE_CODE_BLOCK || typeName == "table" {
                flushMarkdown(upTo: from)
                emitMarkdownSlice(from, to)
            } else {
                let nodeBytes = from <= to ? text.utf8.distance(from: from, to: to) : 0
                let isHeading = nodeType == CMARK_NODE_HEADING
                if markdownStart != nil {
                    if isHeading, markdownBytes >= headingFlushThresholdBytes, !lastWasHeading {
                        flushMarkdown(upTo: from)
                    } else if !lastWasHeading, markdownBytes > 0, markdownBytes + nodeBytes > targetProseChunkBytes {
                        flushMarkdown(upTo: from)
                    }
                }
                if markdownStart == nil {
                    markdownStart = from
                    markdownBytes = nodeBytes
                } else {
                    markdownBytes += nodeBytes
                }
                lastWasHeading = isHeading
            }
        }
        flushMarkdown(upTo: text.endIndex)
        return result.isEmpty ? [.markdown(text, visualOffset: 0)] : result
    }

    private static func lineStarts(in text: String) -> [String.Index] {
        let utf8 = text.utf8
        let end = utf8.endIndex
        var starts: [String.Index] = [utf8.startIndex]
        var cursor = utf8.startIndex
        while cursor < end {
            let byte = utf8[cursor]
            if byte == 0x0A {
                cursor = utf8.index(after: cursor)
                starts.append(cursor)
            } else if byte == 0x0D {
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
}

/// Renders one split row of a completed reply inside `LazyVStack`.
struct ReplyBlockRowView: View {
    let entryId: String
    let block: ReplyBlock
    let chat: ChatModel

    var body: some View {
        switch block {
        case let .markdown(text, visualOffset):
            MarkdownBlockView(
                text: text,
                incomplete: false,
                id: entryId,
                visualOffset: visualOffset,
                chat: chat
            )
            .equatable()
        case let .visual(html, visualIndex):
            VisualCard(html: html, key: "\(entryId):\(visualIndex)", chat: chat)
        }
    }
}

/// One memoized top-level Markdown block: completed blocks stay equal across
/// streaming ticks so SwiftUI skips re-parsing them.
struct MarkdownBlockView: View, Equatable {
    let text: String
    let incomplete: Bool
    let id: String
    let visualOffset: Int
    let chat: ChatModel

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text
            && lhs.incomplete == rhs.incomplete
            && lhs.id == rhs.id
            && lhs.visualOffset == rhs.visualOffset
            && lhs.chat === rhs.chat
    }

    var body: some View {
        let visuals = text.contains("rufi-visual") ? Visuals.scan(text) : []
        RufiMarkdown(text: text, tagVisuals: true) { configuration in
            if let occurrence = Visuals.taggedIndex(of: configuration.language) {
                let html = configuration.content
                let isWhole: Bool = if occurrence < visuals.count, visuals[occurrence].html == html {
                    visuals[occurrence].whole
                } else if let place = Visuals.place(of: html, in: visuals) {
                    visuals[place].whole
                } else {
                    false
                }
                if incomplete, !isWhole {
                    RoundedRectangle(cornerRadius: 8).fill(.quaternary)
                        .frame(height: VisualCard.waiting)
                        .padding(.bottom, 8)
                } else {
                    VisualCard(html: html, key: "\(id):\(visualOffset + occurrence)", chat: chat)
                }
            } else {
                CodeBlock(configuration: configuration)
            }
        }
    }
}

/// Markdown as the chat draws it: the Mac's sizes, no pictures from the web,
/// links as the chat's `openURL` takes them.
struct RufiMarkdown<Code: View>: View {
    let text: String
    var muted = false
    /// Whether links stay clickable; false for visit briefs (`brief.tsx`).
    var links = true
    /// Whether `rufi-visual` fenced blocks are tagged with a document-order occurrence index.
    var tagVisuals = false
    /// How a code block draws: a reply's visual draws as a card.
    @ViewBuilder var code: (CodeBlockConfiguration) -> Code
    @Environment(Rufi.Theme.self) private var theme
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 17

    var body: some View {
        Markdown(ReplyLink.markdownContent(for: text, links: links, tagVisuals: tagVisuals))
            .markdownTheme(MarkdownUI.Theme.rufi(size: muted ? size * 0.88 : size, theme: theme).codeBlock(body: code))
            .markdownImageProvider(NoImages())
            .markdownInlineImageProvider(NoImages())
            .foregroundStyle(muted ? theme.muted : theme.ink)
            .textSelection(.enabled)
    }
}

extension RufiMarkdown where Code == CodeBlock {
    init(text: String, muted: Bool = false, links: Bool = true) {
        self.init(text: text, muted: muted, links: links) { CodeBlock(configuration: $0) }
    }
}

/// A code block: its text in a box that scrolls sideways.
struct CodeBlock: View {
    let configuration: CodeBlockConfiguration
    @Environment(Rufi.Theme.self) private var theme

    var body: some View {
        ScrollView(.horizontal) {
            configuration.label
                .fixedSize(horizontal: false, vertical: true)
                .markdownTextStyle {
                    FontFamilyVariant(.monospaced)
                    FontSize(.em(0.85))
                }
                .padding(10)
        }
        .background(theme.side, in: .rect(cornerRadius: 8))
        .markdownMargin(top: .zero, bottom: 8)
    }
}

/// Replies show no pictures from addresses: Rufi's own come as links.
private struct NoImages: ImageProvider, InlineImageProvider {
    func makeImage(url: URL?) -> some View {
        EmptyView()
    }

    func image(with url: URL, label: String) async throws -> Image {
        throw CancellationError()
    }
}

extension MarkdownUI.Theme {
    /// The Mac's reply style: headings at the text's size, a little space
    /// under each block, links in the accent's ink.
    static func rufi(size: CGFloat, theme: Rufi.Theme) -> MarkdownUI.Theme {
        let heading = { (configuration: BlockConfiguration) in
            configuration.label
                .markdownMargin(top: 12, bottom: 4)
                .markdownTextStyle { FontWeight(.semibold) }
        }
        return MarkdownUI.Theme()
            .text { FontSize(size) }
            .code {
                FontFamilyVariant(.monospaced)
                FontSize(.em(0.85))
                BackgroundColor(theme.side)
            }
            .strong { FontWeight(.semibold) }
            .link {
                ForegroundColor(theme.accentInk)
                UnderlineStyle(.single)
            }
            .heading1(body: heading)
            .heading2(body: heading)
            .heading3(body: heading)
            .heading4(body: heading)
            .heading5(body: heading)
            .heading6(body: heading)
            .paragraph { configuration in
                configuration.label
                    .fixedSize(horizontal: false, vertical: true)
                    .relativeLineSpacing(.em(0.15))
                    .markdownMargin(top: .zero, bottom: 8)
            }
            .list { $0.label.markdownMargin(top: .zero, bottom: 8) }
            .listItem { $0.label.markdownMargin(top: .em(0.2)) }
            .blockquote { configuration in
                HStack(spacing: 0) {
                    RoundedRectangle(cornerRadius: 1.5).fill(Color(.separator)).frame(width: 3)
                    configuration.label
                        .foregroundStyle(.secondary)
                        .padding(.leading, 10)
                }
                .fixedSize(horizontal: false, vertical: true)
                .markdownMargin(top: .zero, bottom: 8)
            }
            .table { configuration in
                ScrollView(.horizontal) {
                    configuration.label
                        .fixedSize(horizontal: false, vertical: true)
                        .markdownTableBorderStyle(.init(.horizontalBorders, color: Color(.separator)))
                }
                .markdownMargin(top: .zero, bottom: 8)
            }
            .tableCell { configuration in
                configuration.label
                    .markdownTextStyle { if configuration.row == 0 { FontWeight(.semibold) } }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
            }
            .thematicBreak { Divider().markdownMargin(top: 8, bottom: 8) }
    }
}

/// The visual blocks in a reply (ADR 0034): fenced code whose info string
/// starts with `rufi-visual`, and whether each is whole yet (its closing
/// fence is in the text).
enum Visuals {
    struct Block: Equatable {
        /// The block's text, without its last line end.
        let html: String
        let whole: Bool
    }

    /// Which block a code block MarkdownUI draws is: its content comes
    /// without the fence's last line end, as `scan` keeps it; a blank last
    /// line stays.
    static func place(of content: String, in visuals: [Block]) -> Int? {
        visuals.firstIndex { $0.html == content }
    }

    static let taggedPrefix = "rufi-visual\0"

    static func taggedLanguage(for index: Int) -> String {
        "\(taggedPrefix)\(index)"
    }

    static func taggedIndex(of language: String?) -> Int? {
        guard let language, language.hasPrefix(taggedPrefix) else { return nil }
        return Int(language.dropFirst(taggedPrefix.count))
    }

    static func isVisual(_ info: String?) -> Bool {
        info?.split(whereSeparator: \.isWhitespace).first == "rufi-visual"
    }

    /// Each fence at the top of the text: up to three spaces, then three or
    /// more backticks or tildes; it closes with as many or more of the same.
    static func scan(_ text: String) -> [Block] {
        var blocks: [Block] = []
        var open: (mark: Character, count: Int, indent: Int, visual: Bool, lines: [Substring])?
        for line in ReplyFlow.lines(of: text) {
            let indent = line.prefix { $0 == " " }.count
            let rest = line.dropFirst(indent)
            if let fence = open {
                let run = rest.prefix { $0 == fence.mark }.count
                if indent <= 3, run >= fence.count, rest.dropFirst(run).allSatisfy({ $0 == " " || $0 == "\t" }) {
                    if fence.visual { blocks.append(Block(html: fence.lines.joined(separator: "\n"), whole: true)) }
                    open = nil
                } else {
                    // A fence's indent leaves its lines, as Markdown reads them.
                    open?.lines.append(line.dropFirst(min(fence.indent, line.prefix { $0 == " " }.count)))
                }
            } else if indent <= 3, let mark = rest.first, mark == "`" || mark == "~" {
                let run = rest.prefix { $0 == mark }.count
                guard run >= 3 else { continue }
                let info = rest.dropFirst(run).trimmingCharacters(in: .whitespaces)
                open = (mark, run, indent, isVisual(info), [])
            }
        }
        if let fence = open, fence.visual {
            blocks.append(Block(html: fence.lines.joined(separator: "\n"), whole: false))
        }
        return blocks
    }
}

/// Where a link in a reply goes, as the Mac's chat decides it.
enum ReplyLink: Equatable {
    /// A page of this person's: its address in Rufi.
    case page(String)
    /// A web page, in Safari.
    case web
    /// Nothing: a file, Settings (on the Mac only), or an address Rufi doesn't open.
    case nothing

    static func of(_ url: URL, person: String) -> ReplyLink {
        let scheme = url.scheme?.lowercased()
        if scheme == "http" || scheme == "https" { return .web }
        guard scheme == "rufi" else { return .nothing }
        // "rufi:/documents/doc-1": the part after the scheme, as written.
        let written = String(url.absoluteString.dropFirst("rufi:".count))
        guard written.hasPrefix("/"), !written.hasPrefix("//") else { return .nothing }
        let path = written.prefix { $0 != "?" && $0 != "#" }
        let segments = path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
        let decoded = segments.map { $0.removingPercentEncoding ?? String($0) }
        if decoded.contains(where: { $0 == "." || $0 == ".." || $0.contains("\\") || $0.contains("/") }) { return .nothing }
        let at = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        let target = "/people/\(at)\(written)"
        guard NativePage.of(target, person: person) != nil else { return .nothing }
        return .page(target)
    }

    private final class CachedContent: NSObject {
        let content: MarkdownContent

        init(_ content: MarkdownContent) {
            self.content = content
        }
    }

    private static let contentCache: NSCache<NSString, CachedContent> = {
        let cache = NSCache<NSString, CachedContent>()
        cache.countLimit = 128
        cache.totalCostLimit = 2 * 1024 * 1024
        return cache
    }()

    /// Builds `MarkdownContent` in a single `cmark_gfm` pass directly from the
    /// parsed AST so every emitted link (including GFM autolinks decoded from
    /// HTML character references such as `nurse&#64;example.com`) passes through
    /// `ReplyLink.of` and `links` without ever double-parsing. Results are cached
    /// in a bounded in-memory `NSCache` so scrolling long replies back into view
    /// skips main-thread re-parsing.
    static func markdownContent(for markdown: String, links: Bool = true, tagVisuals: Bool = false) -> MarkdownContent {
        let cacheKey = "\(links ? "L" : "P")\(tagVisuals ? "V" : ""):\(markdown)" as NSString
        if let cached = contentCache.object(forKey: cacheKey) {
            return cached.content
        }
        let parsed = parseMarkdownContent(for: markdown, links: links, tagVisuals: tagVisuals)
        contentCache.setObject(CachedContent(parsed), forKey: cacheKey, cost: max(1, markdown.utf8.count))
        return parsed
    }

    private final class VisualCounter {
        var next = 0

        func take() -> Int {
            defer { next += 1 }
            return next
        }
    }

    private static func parseMarkdownContent(for markdown: String, links: Bool, tagVisuals: Bool) -> MarkdownContent {
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else { return MarkdownContent(markdown) }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let syntax = cmark_find_syntax_extension(name) {
                cmark_parser_attach_syntax_extension(parser, syntax)
            }
        }
        cmark_parser_feed(parser, markdown, markdown.utf8.count)
        guard let document = cmark_parser_finish(parser) else { return MarkdownContent(markdown) }
        defer { cmark_node_free(document) }
        let counter = VisualCounter()
        return blocks(of: document, links: links, tagVisuals: tagVisuals, visualCounter: counter)
    }

    private typealias Node = UnsafeMutablePointer<cmark_node>

    private static func children(of node: Node) -> [Node] {
        var result: [Node] = []
        var current = cmark_node_first_child(node)
        while let child = current {
            result.append(child)
            current = cmark_node_next(child)
        }
        return result
    }

    private static func typeName(of node: Node) -> String {
        String(cString: cmark_node_get_type_string(node))
    }

    private static func literal(of node: Node) -> String {
        cmark_node_get_literal(node).map(String.init(cString:)) ?? ""
    }

    @MarkdownContentBuilder
    private static func blocks(
        of node: Node,
        links: Bool,
        tagVisuals: Bool,
        visualCounter: VisualCounter
    ) -> MarkdownContent {
        for child in children(of: node) {
            block(child, links: links, tagVisuals: tagVisuals, visualCounter: visualCounter)
        }
    }

    @MarkdownContentBuilder
    private static func block(
        _ node: Node,
        links: Bool,
        tagVisuals: Bool,
        visualCounter: VisualCounter
    ) -> MarkdownContent {
        switch typeName(of: node) {
        case "block_quote":
            Blockquote { blocks(of: node, links: links, tagVisuals: tagVisuals, visualCounter: visualCounter) }
        case "list":
            list(node, links: links, tagVisuals: tagVisuals, visualCounter: visualCounter)
        case "code_block":
            let rawLanguage = cmark_node_get_fence_info(node).map(String.init(cString:))
            let language: String? = (tagVisuals && Visuals.isVisual(rawLanguage))
                ? Visuals.taggedLanguage(for: visualCounter.take())
                : rawLanguage
            MarkdownUI.CodeBlock(
                language: language,
                content: literal(of: node)
            )
        case "html_block":
            Paragraph { literal(of: node) }
        case "paragraph":
            Paragraph { inlines(of: node, links: links) }
        case "heading":
            Heading(Heading.Level(rawValue: Int(cmark_node_get_heading_level(node))) ?? .level1) {
                inlines(of: node, links: links)
            }
        case "table":
            table(node, links: links)
        case "thematic_break":
            ThematicBreak()
        default:
            MarkdownContent {}
        }
    }

    @MarkdownContentBuilder
    private static func list(
        _ node: Node,
        links: Bool,
        tagVisuals: Bool,
        visualCounter: VisualCounter
    ) -> MarkdownContent {
        let items = children(of: node)
        let tight = cmark_node_get_list_tight(node) != 0
        if items.contains(where: { typeName(of: $0) == "tasklist" }) {
            TaskList(of: items, tight: tight) { item in
                TaskListItem(isCompleted: cmark_gfm_extensions_get_tasklist_item_checked(item)) {
                    blocks(of: item, links: links, tagVisuals: tagVisuals, visualCounter: visualCounter)
                }
            }
        } else if cmark_node_get_list_type(node) == CMARK_BULLET_LIST {
            BulletedList(of: items, tight: tight) { item in
                ListItem { blocks(of: item, links: links, tagVisuals: tagVisuals, visualCounter: visualCounter) }
            }
        } else {
            NumberedList(of: items, tight: tight, start: Int(cmark_node_get_list_start(node))) { item in
                ListItem { blocks(of: item, links: links, tagVisuals: tagVisuals, visualCounter: visualCounter) }
            }
        }
    }

    private static func table(_ node: Node, links: Bool) -> MarkdownContent {
        let cols = Int(cmark_gfm_extensions_get_table_columns(node))
        let rows = children(of: node)
        guard cols > 0, let header = rows.first else { return MarkdownContent {} }
        let headerCells = children(of: header)
        let bodyRows = Array(rows.dropFirst()).map { children(of: $0) }
        let rawAlignments = cmark_gfm_extensions_get_table_alignments(node)
        return MarkdownContent {
            TextTable(bodyRows) {
                for col in 0..<cols {
                    TextTableColumn(
                        alignment: tableAlignment(rawAlignments?[col] ?? 0),
                        title: {
                            if col < headerCells.count {
                                inlines(of: headerCells[col], links: links)
                            }
                        },
                        content: { row in
                            if col < row.count {
                                inlines(of: row[col], links: links)
                            }
                        }
                    )
                }
            }
        }
    }

    private static func tableAlignment(_ ascii: UInt8) -> TextTableColumnAlignment? {
        switch Character(UnicodeScalar(ascii)) {
        case "l": .leading
        case "c": .center
        case "r": .trailing
        default: nil
        }
    }

    private static func inlines(of node: Node, links: Bool) -> InlineContent {
        var skipWhitespace = false
        return inlines(of: node, links: links, skipWhitespace: &skipWhitespace)
    }

    private static func inlines(of node: Node, links: Bool, skipWhitespace: inout Bool) -> InlineContent {
        let parts = children(of: node).map { inline($0, links: links, skipWhitespace: &skipWhitespace) }
        return InlineContentBuilder.buildArray(parts)
    }

    private static func wrap(@InlineContentBuilder _ content: () -> InlineContent) -> InlineContent {
        content()
    }

    private static func inline(_ node: Node, links: Bool, skipWhitespace: inout Bool) -> InlineContent {
        switch typeName(of: node) {
        case "text":
            var text = literal(of: node)
            if skipWhitespace {
                skipWhitespace = false
                text = text.replacingOccurrences(of: "^\\s+", with: "", options: .regularExpression)
            }
            return wrap { text }
        case "softbreak":
            if skipWhitespace {
                skipWhitespace = false
                return wrap {}
            }
            return wrap { SoftBreak() }
        case "linebreak":
            return wrap { LineBreak() }
        case "code":
            return wrap { Code(literal(of: node)) }
        case "html_inline":
            let raw = literal(of: node)
            if isBreakTag(raw) {
                skipWhitespace = true
                return wrap { LineBreak() }
            }
            return wrap { raw }
        case "emph":
            let inner = inlines(of: node, links: links, skipWhitespace: &skipWhitespace)
            return wrap { Emphasis { inner } }
        case "strong":
            let inner = inlines(of: node, links: links, skipWhitespace: &skipWhitespace)
            return wrap { Strong { inner } }
        case "strikethrough":
            let inner = inlines(of: node, links: links, skipWhitespace: &skipWhitespace)
            return wrap { Strikethrough { inner } }
        case "link":
            let destination = cmark_node_get_url(node).map(String.init(cString:)) ?? ""
            let inner = inlines(of: node, links: links, skipWhitespace: &skipWhitespace)
            if links, let url = URL(string: destination), of(url, person: "_") != .nothing {
                return wrap { InlineLink(destination: url) { inner } }
            }
            return inner
        case "image":
            if let source = cmark_node_get_url(node).map(String.init(cString:)), let url = URL(string: source) {
                return wrap { InlineImage(source: url) }
            }
            return wrap {}
        default:
            return wrap {}
        }
    }

    /// Matches MarkdownUI's `HTMLTag` / `TextInlineRenderer` check for `<br>` tags
    /// (including attributed forms like `<br class="line">`).
    private static let breakTagExpression = try! NSRegularExpression(pattern: #"<\/?([a-zA-Z0-9]+)[^>]*>"#)

    private static func isBreakTag(_ html: String) -> Bool {
        let range = NSRange(html.startIndex..., in: html)
        guard let match = breakTagExpression.firstMatch(in: html, range: range),
              let nameRange = Range(match.range(at: 1), in: html)
        else { return false }
        return html[nameRange].lowercased() == "br"
    }
}
