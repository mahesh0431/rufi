import cmark_gfm
import cmark_gfm_extensions
import Foundation
import UIKit

/// Fast native `NSAttributedString` Markdown renderer powered by `cmark_gfm`
/// for reusable `UITextView` chat cells. Complex blocks (GFM tables, fenced
/// code blocks, tasklists) defer to `MarkdownUI` so layout stays identical.
@MainActor
enum MarkdownAttributedRenderer {
    private static let cache: NSCache<NSString, NSAttributedString> = {
        let cache = NSCache<NSString, NSAttributedString>()
        cache.countLimit = 256
        cache.totalCostLimit = 4 * 1024 * 1024
        return cache
    }()

    private static let nativeCapabilityCache: NSCache<NSString, NSNumber> = {
        let cache = NSCache<NSString, NSNumber>()
        cache.countLimit = 256
        return cache
    }()

    private struct HeightCacheKey: Hashable {
        let text: String
        let width: Int
        let fontSizeTenths: Int
        let contentSizeCategory: UIContentSizeCategory
        let links: Bool
    }

    private struct FontSet {
        let regular: UIFont
        let bold: UIFont
        let italic: UIFont
        let boldItalic: UIFont
        let mono: UIFont
        let thematicBreak: UIFont

        static func make(fontSize: CGFloat) -> FontSet {
            let regular = UIFont.systemFont(ofSize: fontSize, weight: .regular)
            let bold = UIFont.systemFont(ofSize: fontSize, weight: .semibold)
            let italic: UIFont = {
                var traits = regular.fontDescriptor.symbolicTraits
                traits.insert(.traitItalic)
                if let descriptor = regular.fontDescriptor.withSymbolicTraits(traits) {
                    return UIFont(descriptor: descriptor, size: fontSize)
                }
                return regular
            }()
            let boldItalic: UIFont = {
                var traits = bold.fontDescriptor.symbolicTraits
                traits.insert([.traitItalic, .traitBold])
                if let descriptor = bold.fontDescriptor.withSymbolicTraits(traits) {
                    return UIFont(descriptor: descriptor, size: fontSize)
                }
                return bold
            }()
            return FontSet(
                regular: regular,
                bold: bold,
                italic: italic,
                boldItalic: boldItalic,
                mono: UIFont.monospacedSystemFont(ofSize: fontSize * 0.85, weight: .regular),
                thematicBreak: UIFont.systemFont(ofSize: max(10, fontSize * 0.65), weight: .ultraLight)
            )
        }
    }

    struct RenderedTable {
        struct Row {
            let isHeader: Bool
            let cells: [NSAttributedString]
        }

        let alignments: [NSTextAlignment]
        let rows: [Row]
        let columnWidths: [CGFloat]
        let rowHeights: [CGFloat]
        let totalWidth: CGFloat
        let totalHeight: CGFloat
    }

    private struct TableCacheKey: Hashable {
        let markdown: String
        let dark: Bool
        let fontSizeTenths: Int
    }

    private struct TableHeightCacheKey: Hashable {
        let markdown: String
        let fontSizeTenths: Int
    }

    private static var heightCache: [HeightCacheKey: CGFloat] = [:]
    private static let maxHeightCacheEntries = 512
    private static var tableCache: [TableCacheKey: RenderedTable] = [:]
    private static var tableHeightCache: [TableHeightCacheKey: CGFloat] = [:]
    private static var standaloneCodeCache: [String: String?] = [:]
    private static var nativeTableCapabilityCache: [String: Bool] = [:]
    private static let maxBlockCacheEntries = 256
    private static var fontSetCache: [Int: FontSet] = [:]

    static var cachedHeightCount: Int { heightCache.count }

    /// Clears all static Markdown parse, render, and measurement caches.
    static func clearCaches() {
        cache.removeAllObjects()
        nativeCapabilityCache.removeAllObjects()
        heightCache.removeAll(keepingCapacity: false)
        tableCache.removeAll(keepingCapacity: false)
        tableHeightCache.removeAll(keepingCapacity: false)
        standaloneCodeCache.removeAll(keepingCapacity: false)
        nativeTableCapabilityCache.removeAll(keepingCapacity: false)
    }

    private static let syntaxExtensions: [UnsafeMutablePointer<cmark_syntax_extension>] = {
        cmark_gfm_core_extensions_ensure_registered()
        let names = ["autolink", "strikethrough", "tagfilter", "tasklist", "table"]
        return names.compactMap { name in
            cmark_find_syntax_extension(name)
        }
    }()

    private static let breakTagExpression = try! NSRegularExpression(pattern: #"<\/?([a-zA-Z0-9]+)[^>]*>"#)

    /// Lightweight reusable TextKit 1 layout engine matching `NativeMarkdownCell`'s
    /// `UITextView(usingTextLayoutManager: false)` setup with zero `UIView` overhead.
    private static let measuringTextStorage = NSTextStorage()
    private static let measuringLayoutManager: NSLayoutManager = {
        let manager = NSLayoutManager()
        manager.usesFontLeading = true
        measuringTextStorage.addLayoutManager(manager)
        return manager
    }()
    private static let measuringTextContainer: NSTextContainer = {
        let container = NSTextContainer(size: .zero)
        container.lineFragmentPadding = 0
        container.maximumNumberOfLines = 0
        container.widthTracksTextView = false
        container.heightTracksTextView = false
        measuringLayoutManager.addTextContainer(container)
        return container
    }()

    /// True when `markdown` contains only constructs rendered natively via `UITextView`
    /// (paragraphs, headings, emphasis, strikethrough, inline code, bullet/numbered lists,
    /// blockquotes, thematic breaks, and links). Returns false for tables, code blocks,
    /// tasklists, and `rufi-visual` fences so `MarkdownUI` handles them.
    static func canRenderNatively(_ markdown: String) -> Bool {
        guard !markdown.isEmpty else { return true }
        if markdown.contains("rufi-visual") { return false }
        let key = markdown as NSString
        if let cached = nativeCapabilityCache.object(forKey: key) {
            return cached.boolValue
        }
        guard let document = parseDocument(markdown) else {
            return false
        }
        defer { cmark_node_free(document) }
        let native = !containsComplexNode(document)
        nativeCapabilityCache.setObject(NSNumber(value: native), forKey: key)
        return native
    }

    /// Renders `markdown` into a cached `NSAttributedString` styled with Rufi's
    /// exact `Theme`, Dynamic Type font size, and `ReplyLink` allowlist.
    static func render(
        _ markdown: String,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        person: String,
        links: Bool = true
    ) -> NSAttributedString {
        let sizeTenths = Int((fontSize * 10).rounded())
        let cacheKey = "\(dark ? "D" : "L")|\(sizeTenths)|\(links ? "1" : "0")|\(person)|\(markdown)" as NSString
        if let cached = cache.object(forKey: cacheKey) {
            return cached
        }
        let built = buildAttributedString(
            markdown,
            theme: theme,
            dark: dark,
            fontSize: fontSize,
            person: person,
            links: links
        )
        cache.setObject(built, forKey: cacheKey, cost: max(1, markdown.utf8.count * 2))
        return built
    }

    /// Measures and caches exact rendered height for `markdown` at `width`.
    /// Keyed by `(text, width, fontSize, contentSizeCategory)` because height is
    /// invariant across light and dark mode; cache hits skip rendering and TextKit work.
    static func measureHeight(
        text: String,
        width: CGFloat,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        contentSizeCategory: UIContentSizeCategory,
        person: String,
        links: Bool = true
    ) -> CGFloat {
        guard width > 0, !text.isEmpty else { return 0 }
        let widthToken = Int((width * 100).rounded())
        let sizeTenths = Int((fontSize * 10).rounded())
        let key = HeightCacheKey(
            text: text,
            width: widthToken,
            fontSizeTenths: sizeTenths,
            contentSizeCategory: contentSizeCategory,
            links: links
        )
        if let cached = heightCache[key] {
            return cached
        }
        let attributed = render(
            text,
            theme: theme,
            dark: dark,
            fontSize: fontSize,
            person: person,
            links: links
        )
        let measured = measure(attributed, width: width)
        if heightCache.count >= maxHeightCacheEntries {
            heightCache.removeAll(keepingCapacity: true)
        }
        heightCache[key] = measured
        return measured
    }

    /// Measures exact rendered height for `attributed` at `width` via TextKit 1
    /// `NSLayoutManager` matching `NativeMarkdownCell` to the pixel.
    static func measure(_ attributed: NSAttributedString, width: CGFloat) -> CGFloat {
        guard width > 0, attributed.length > 0 else { return 0 }
        measuringTextContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude)
        measuringTextStorage.setAttributedString(attributed)
        measuringLayoutManager.ensureLayout(for: measuringTextContainer)
        let used = measuringLayoutManager.usedRect(for: measuringTextContainer)
        return max(1, used.height.rounded(.up))
    }

    /// Returns the raw code content when `markdown` is a single standalone non-visual
    /// fenced code block (matching `CodeBlock` in `ReplyView.swift`), otherwise `nil`.
    static func standaloneCodeBlock(from markdown: String) -> String? {
        guard !markdown.isEmpty,
              !markdown.contains("rufi-visual"),
              markdown.contains("```") || markdown.contains("~~~") else {
            return nil
        }
        if let cached = standaloneCodeCache[markdown] {
            return cached
        }
        let extracted: String? = {
            guard let document = parseDocument(markdown) else { return nil }
            defer { cmark_node_free(document) }
            guard let first = cmark_node_first_child(document),
                  cmark_node_next(first) == nil,
                  typeName(of: first) == "code_block" else {
                return nil
            }
            let info = cmark_node_get_fence_info(first).map(String.init(cString:))
            guard !Visuals.isVisual(info) else { return nil }
            var code = literal(of: first)
            if code.hasSuffix("\n") {
                code.removeLast()
            }
            return code
        }()
        if standaloneCodeCache.count >= maxBlockCacheEntries {
            standaloneCodeCache.removeAll(keepingCapacity: true)
        }
        standaloneCodeCache[markdown] = extracted
        return extracted
    }

    /// True when `markdown` is a single standalone GFM table with no clickable links
    /// inside cells (so `MarkdownTableCell` renders it natively with exact visual parity).
    static func canRenderTableNatively(_ markdown: String) -> Bool {
        guard !markdown.isEmpty, markdown.contains("|") else { return false }
        if let cached = nativeTableCapabilityCache[markdown] {
            return cached
        }
        let native: Bool = {
            guard let document = parseDocument(markdown) else { return false }
            defer { cmark_node_free(document) }
            guard let first = cmark_node_first_child(document),
                  cmark_node_next(first) == nil,
                  typeName(of: first) == "table",
                  cmark_gfm_extensions_get_table_columns(first) > 0,
                  !containsNode(named: "link", in: first) else {
                return false
            }
            return true
        }()
        if nativeTableCapabilityCache.count >= maxBlockCacheEntries {
            nativeTableCapabilityCache.removeAll(keepingCapacity: true)
        }
        nativeTableCapabilityCache[markdown] = native
        return native
    }

    /// Renders and caches a standalone GFM table with exact column widths and row heights.
    static func renderTable(
        _ markdown: String,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        person: String
    ) -> RenderedTable? {
        let sizeTenths = Int((fontSize * 10).rounded())
        let key = TableCacheKey(markdown: markdown, dark: dark, fontSizeTenths: sizeTenths)
        if let cached = tableCache[key] {
            return cached
        }
        guard let document = parseDocument(markdown) else { return nil }
        defer { cmark_node_free(document) }
        guard let tableNode = cmark_node_first_child(document),
              cmark_node_next(tableNode) == nil,
              typeName(of: tableNode) == "table" else {
            return nil
        }
        let colCount = Int(cmark_gfm_extensions_get_table_columns(tableNode))
        guard colCount > 0 else { return nil }

        var alignments = Array(repeating: NSTextAlignment.left, count: colCount)
        if let rawAlignments = cmark_gfm_extensions_get_table_alignments(tableNode) {
            for col in 0..<colCount {
                switch rawAlignments[col] {
                case UInt8(ascii: "r"): alignments[col] = .right
                case UInt8(ascii: "c"): alignments[col] = .center
                default: alignments[col] = .left
                }
            }
        }

        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let baseStyle = StyleContext(
            fontSize: fontSize,
            fonts: fontSet(for: fontSize),
            inkColor: theme.uiInk.resolvedColor(with: traits),
            mutedColor: theme.uiMuted.resolvedColor(with: traits),
            sideColor: theme.uiSide.resolvedColor(with: traits),
            accentInkColor: theme.uiAccentInk.resolvedColor(with: traits),
            separatorColor: UIColor.separator.resolvedColor(with: traits),
            person: person,
            links: false
        )

        let horizontalCellPad: CGFloat = 8
        let verticalCellPad: CGFloat = 5
        let maxCellTextWidth: CGFloat = 260
        let borderThickness: CGFloat = 0.5

        var rows: [RenderedTable.Row] = []
        var colTextWidths = Array(repeating: CGFloat(24), count: colCount)

        for rowNode in children(of: tableNode) {
            let isHeader = cmark_gfm_extensions_get_table_row_is_header(rowNode) != 0
            var rowStyle = baseStyle
            rowStyle.bold = isHeader
            var cells: [NSAttributedString] = []
            cells.reserveCapacity(colCount)
            let cellNodes = children(of: rowNode)
            for col in 0..<colCount {
                let output = NSMutableAttributedString()
                if col < cellNodes.count {
                    var skipWhitespace = false
                    appendInlines(of: cellNodes[col], to: output, style: rowStyle, skipWhitespace: &skipWhitespace)
                }
                if output.length > 0 {
                    let rect = output.boundingRect(
                        with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude),
                        options: [.usesLineFragmentOrigin, .usesFontLeading],
                        context: nil
                    )
                    let textW = min(maxCellTextWidth, ceil(rect.width) + 2)
                    if textW > colTextWidths[col] {
                        colTextWidths[col] = textW
                    }
                }
                cells.append(output)
            }
            rows.append(RenderedTable.Row(isHeader: isHeader, cells: cells))
        }
        guard !rows.isEmpty else { return nil }

        let columnWidths = colTextWidths.map { $0 + horizontalCellPad * 2 }
        let minLineHeight = ceil(baseStyle.fonts.regular.lineHeight)
        var rowHeights: [CGFloat] = []
        rowHeights.reserveCapacity(rows.count)
        for row in rows {
            var maxH = minLineHeight
            for col in 0..<colCount {
                let cell = row.cells[col]
                guard cell.length > 0 else { continue }
                let rect = cell.boundingRect(
                    with: CGSize(width: colTextWidths[col], height: CGFloat.greatestFiniteMagnitude),
                    options: [.usesLineFragmentOrigin, .usesFontLeading],
                    context: nil
                )
                let h = ceil(rect.height)
                if h > maxH { maxH = h }
            }
            rowHeights.append(maxH + verticalCellPad * 2)
        }

        let totalWidth = columnWidths.reduce(0, +)
        let totalHeight = ceil(rowHeights.reduce(0, +) + CGFloat(rows.count + 1) * borderThickness)
        let rendered = RenderedTable(
            alignments: alignments,
            rows: rows,
            columnWidths: columnWidths,
            rowHeights: rowHeights,
            totalWidth: totalWidth,
            totalHeight: totalHeight
        )
        if tableCache.count >= maxBlockCacheEntries {
            tableCache.removeAll(keepingCapacity: true)
        }
        tableCache[key] = rendered

        let heightKey = TableHeightCacheKey(markdown: markdown, fontSizeTenths: sizeTenths)
        if tableHeightCache.count >= maxHeightCacheEntries {
            tableHeightCache.removeAll(keepingCapacity: true)
        }
        tableHeightCache[heightKey] = totalHeight
        return rendered
    }

    static func measureTableHeight(
        _ markdown: String,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        person: String
    ) -> CGFloat {
        let sizeTenths = Int((fontSize * 10).rounded())
        let heightKey = TableHeightCacheKey(markdown: markdown, fontSizeTenths: sizeTenths)
        if let cached = tableHeightCache[heightKey] {
            return cached
        }
        return renderTable(markdown, theme: theme, dark: dark, fontSize: fontSize, person: person)?.totalHeight ?? 44
    }

    /// Clears cached attributed strings and measured heights (useful for memory pressure or tests).
    static func clearCache() {
        cache.removeAllObjects()
        nativeCapabilityCache.removeAllObjects()
        heightCache.removeAll(keepingCapacity: true)
        tableCache.removeAll(keepingCapacity: true)
        tableHeightCache.removeAll(keepingCapacity: true)
        standaloneCodeCache.removeAll(keepingCapacity: true)
        nativeTableCapabilityCache.removeAll(keepingCapacity: true)
        measuringTextStorage.setAttributedString(NSAttributedString())
    }

    // MARK: - AST Parsing & Rendering

    private typealias Node = UnsafeMutablePointer<cmark_node>

    private struct StyleContext {
        let fontSize: CGFloat
        let fonts: FontSet
        let inkColor: UIColor
        let mutedColor: UIColor
        let sideColor: UIColor
        let accentInkColor: UIColor
        let separatorColor: UIColor
        let person: String
        let links: Bool

        var bold = false
        var italic = false
        var strikethrough = false
        var blockquoteDepth = 0
        var linkURL: URL?

        func resolvedFont() -> UIFont {
            switch (bold, italic) {
            case (false, false): fonts.regular
            case (true, false): fonts.bold
            case (false, true): fonts.italic
            case (true, true): fonts.boldItalic
            }
        }

        func inlineAttributes() -> [NSAttributedString.Key: Any] {
            var attrs: [NSAttributedString.Key: Any] = [
                .font: resolvedFont(),
                .foregroundColor: linkURL != nil ? accentInkColor : (blockquoteDepth > 0 ? mutedColor : inkColor),
            ]
            if strikethrough {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let linkURL {
                attrs[.link] = linkURL
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            }
            return attrs
        }

        func codeAttributes() -> [NSAttributedString.Key: Any] {
            var attrs: [NSAttributedString.Key: Any] = [
                .font: fonts.mono,
                .foregroundColor: linkURL != nil ? accentInkColor : (blockquoteDepth > 0 ? mutedColor : inkColor),
                .backgroundColor: sideColor,
            ]
            if strikethrough {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let linkURL {
                attrs[.link] = linkURL
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            }
            return attrs
        }
    }

    private static func fontSet(for fontSize: CGFloat) -> FontSet {
        let key = Int((fontSize * 10).rounded())
        if let cached = fontSetCache[key] {
            return cached
        }
        let built = FontSet.make(fontSize: fontSize)
        if fontSetCache.count >= 32 {
            fontSetCache.removeAll(keepingCapacity: true)
        }
        fontSetCache[key] = built
        return built
    }

    private static func parseDocument(_ markdown: String) -> Node? {
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else { return nil }
        defer { cmark_parser_free(parser) }
        for syntax in syntaxExtensions {
            cmark_parser_attach_syntax_extension(parser, syntax)
        }
        cmark_parser_feed(parser, markdown, markdown.utf8.count)
        return cmark_parser_finish(parser)
    }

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

    private static func containsComplexNode(_ node: Node) -> Bool {
        let name = typeName(of: node)
        if name == "table" || name == "code_block" || name == "tasklist" {
            return true
        }
        var child = cmark_node_first_child(node)
        while let current = child {
            if containsComplexNode(current) { return true }
            child = cmark_node_next(current)
        }
        return false
    }

    private static func containsNode(named target: String, in node: Node) -> Bool {
        if typeName(of: node) == target {
            return true
        }
        var child = cmark_node_first_child(node)
        while let current = child {
            if containsNode(named: target, in: current) { return true }
            child = cmark_node_next(current)
        }
        return false
    }

    private static func buildAttributedString(
        _ markdown: String,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        person: String,
        links: Bool
    ) -> NSAttributedString {
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let style = StyleContext(
            fontSize: fontSize,
            fonts: fontSet(for: fontSize),
            inkColor: theme.uiInk.resolvedColor(with: traits),
            mutedColor: theme.uiMuted.resolvedColor(with: traits),
            sideColor: theme.uiSide.resolvedColor(with: traits),
            accentInkColor: theme.uiAccentInk.resolvedColor(with: traits),
            separatorColor: UIColor.separator.resolvedColor(with: traits),
            person: person,
            links: links
        )
        guard let document = parseDocument(markdown) else {
            return NSAttributedString(string: markdown, attributes: style.inlineAttributes())
        }
        defer { cmark_node_free(document) }

        let output = NSMutableAttributedString()
        appendBlocks(of: document, to: output, style: style, listDepth: 0)
        trimTrailingNewlines(output)
        clearFinalParagraphSpacing(output)
        return output
    }

    private static func appendBlocks(
        of parent: Node,
        to output: NSMutableAttributedString,
        style: StyleContext,
        listDepth: Int
    ) {
        let nodes = children(of: parent)
        for node in nodes {
            appendBlock(node, to: output, style: style, listDepth: listDepth)
        }
    }

    private static func appendBlock(
        _ node: Node,
        to output: NSMutableAttributedString,
        style: StyleContext,
        listDepth: Int
    ) {
        let name = typeName(of: node)
        switch name {
        case "paragraph":
            let start = output.length
            var skipWhitespace = false
            if style.blockquoteDepth > 0 {
                appendBlockquoteBar(to: output, style: style)
            }
            appendInlines(of: node, to: output, style: style, skipWhitespace: &skipWhitespace)
            if output.length > start {
                output.append(NSAttributedString(string: "\n", attributes: style.inlineAttributes()))
                let paragraphStyle = makeParagraphStyle(
                    fontSize: style.fontSize,
                    spacingBefore: 0,
                    spacingAfter: 8,
                    indent: CGFloat(style.blockquoteDepth) * 14 + CGFloat(listDepth) * 18
                )
                output.addAttribute(.paragraphStyle, value: paragraphStyle, range: NSRange(location: start, length: output.length - start))
            }

        case "heading":
            var headingStyle = style
            headingStyle.bold = true
            let start = output.length
            var skipWhitespace = false
            if headingStyle.blockquoteDepth > 0 {
                appendBlockquoteBar(to: output, style: headingStyle)
            }
            appendInlines(of: node, to: output, style: headingStyle, skipWhitespace: &skipWhitespace)
            if output.length > start {
                let isFirst = start == 0
                output.append(NSAttributedString(string: "\n", attributes: headingStyle.inlineAttributes()))
                let paragraphStyle = makeParagraphStyle(
                    fontSize: headingStyle.fontSize,
                    spacingBefore: isFirst ? 0 : 12,
                    spacingAfter: 4,
                    indent: CGFloat(headingStyle.blockquoteDepth) * 14 + CGFloat(listDepth) * 18
                )
                output.addAttribute(.paragraphStyle, value: paragraphStyle, range: NSRange(location: start, length: output.length - start))
            }

        case "list":
            let items = children(of: node)
            let isOrdered = cmark_node_get_list_type(node) == CMARK_ORDERED_LIST
            let startNumber = max(1, Int(cmark_node_get_list_start(node)))
            let tight = cmark_node_get_list_tight(node) != 0
            for (index, item) in items.enumerated() {
                let marker = isOrdered ? "\(startNumber + index)." : "•"
                let isLastItem = index == items.count - 1
                appendListItem(
                    item,
                    marker: marker,
                    to: output,
                    style: style,
                    listDepth: listDepth,
                    spacingAfter: isLastItem ? 8 : (tight ? 3 : 6)
                )
            }

        case "block_quote":
            var quoted = style
            quoted.blockquoteDepth += 1
            appendBlocks(of: node, to: output, style: quoted, listDepth: listDepth)

        case "thematic_break":
            let paragraphStyle = makeParagraphStyle(fontSize: style.fontSize, spacingBefore: 4, spacingAfter: 8, indent: 0)
            let rule = NSAttributedString(
                string: "────────────────────\n",
                attributes: [
                    .font: style.fonts.thematicBreak,
                    .foregroundColor: style.separatorColor,
                    .paragraphStyle: paragraphStyle,
                ]
            )
            output.append(rule)

        case "html_block":
            let raw = literal(of: node).trimmingCharacters(in: .newlines)
            guard !raw.isEmpty else { return }
            let paragraphStyle = makeParagraphStyle(fontSize: style.fontSize, spacingBefore: 0, spacingAfter: 8, indent: 0)
            var attrs = style.inlineAttributes()
            attrs[.paragraphStyle] = paragraphStyle
            output.append(NSAttributedString(string: raw + "\n", attributes: attrs))

        default:
            break
        }
    }

    private static func appendListItem(
        _ item: Node,
        marker: String,
        to output: NSMutableAttributedString,
        style: StyleContext,
        listDepth: Int,
        spacingAfter: CGFloat
    ) {
        let blocks = children(of: item)
        let baseIndent = CGFloat(style.blockquoteDepth) * 14 + CGFloat(listDepth) * 18
        let markerWidth: CGFloat = marker.count > 2 ? 26 : 18
        let textIndent = baseIndent + markerWidth
        var wroteMarker = false

        for (blockIndex, child) in blocks.enumerated() {
            let childName = typeName(of: child)
            if childName == "paragraph" {
                let start = output.length
                if !wroteMarker {
                    wroteMarker = true
                    var markerAttrs = style.inlineAttributes()
                    markerAttrs[.foregroundColor] = style.mutedColor
                    output.append(NSAttributedString(string: "\(marker)\t", attributes: markerAttrs))
                }
                var skipWhitespace = false
                appendInlines(of: child, to: output, style: style, skipWhitespace: &skipWhitespace)
                output.append(NSAttributedString(string: "\n", attributes: style.inlineAttributes()))
                let paragraphStyle = NSMutableParagraphStyle()
                paragraphStyle.lineSpacing = style.fontSize * 0.15
                paragraphStyle.paragraphSpacing = (blockIndex == blocks.count - 1) ? spacingAfter : 4
                paragraphStyle.firstLineHeadIndent = blockIndex == 0 ? baseIndent : textIndent
                paragraphStyle.headIndent = textIndent
                paragraphStyle.tabStops = [NSTextTab(textAlignment: .left, location: textIndent)]
                output.addAttribute(.paragraphStyle, value: paragraphStyle, range: NSRange(location: start, length: output.length - start))
            } else {
                appendBlock(child, to: output, style: style, listDepth: listDepth + 1)
            }
        }
    }

    private static func appendBlockquoteBar(to output: NSMutableAttributedString, style: StyleContext) {
        let bar = NSAttributedString(
            string: "│ ",
            attributes: [
                .font: style.fonts.bold,
                .foregroundColor: style.separatorColor,
            ]
        )
        output.append(bar)
    }

    private static func appendInlines(
        of parent: Node,
        to output: NSMutableAttributedString,
        style: StyleContext,
        skipWhitespace: inout Bool
    ) {
        for node in children(of: parent) {
            appendInline(node, to: output, style: style, skipWhitespace: &skipWhitespace)
        }
    }

    private static func appendInline(
        _ node: Node,
        to output: NSMutableAttributedString,
        style: StyleContext,
        skipWhitespace: inout Bool
    ) {
        switch typeName(of: node) {
        case "text":
            var text = literal(of: node)
            if skipWhitespace {
                skipWhitespace = false
                text = text.replacingOccurrences(of: "^\\s+", with: "", options: .regularExpression)
            }
            guard !text.isEmpty else { return }
            output.append(NSAttributedString(string: text, attributes: style.inlineAttributes()))

        case "softbreak":
            if skipWhitespace {
                skipWhitespace = false
                return
            }
            output.append(NSAttributedString(string: " ", attributes: style.inlineAttributes()))

        case "linebreak":
            output.append(NSAttributedString(string: "\n", attributes: style.inlineAttributes()))

        case "code":
            let text = literal(of: node)
            guard !text.isEmpty else { return }
            output.append(NSAttributedString(string: text, attributes: style.codeAttributes()))

        case "html_inline":
            let raw = literal(of: node)
            if isBreakTag(raw) {
                skipWhitespace = true
                output.append(NSAttributedString(string: "\n", attributes: style.inlineAttributes()))
            } else if !raw.isEmpty {
                output.append(NSAttributedString(string: raw, attributes: style.inlineAttributes()))
            }

        case "emph":
            var next = style
            next.italic = true
            appendInlines(of: node, to: output, style: next, skipWhitespace: &skipWhitespace)

        case "strong":
            var next = style
            next.bold = true
            appendInlines(of: node, to: output, style: next, skipWhitespace: &skipWhitespace)

        case "strikethrough":
            var next = style
            next.strikethrough = true
            appendInlines(of: node, to: output, style: next, skipWhitespace: &skipWhitespace)

        case "link":
            let destination = cmark_node_get_url(node).map(String.init(cString:)) ?? ""
            var next = style
            if style.links,
               let url = URL(string: destination),
               ReplyLink.of(url, person: style.person) != .nothing {
                next.linkURL = url
            }
            appendInlines(of: node, to: output, style: next, skipWhitespace: &skipWhitespace)

        case "image":
            // Replies show no external images.
            break

        default:
            break
        }
    }

    private static func makeParagraphStyle(
        fontSize: CGFloat,
        spacingBefore: CGFloat,
        spacingAfter: CGFloat,
        indent: CGFloat
    ) -> NSMutableParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = fontSize * 0.15
        style.paragraphSpacingBefore = spacingBefore
        style.paragraphSpacing = spacingAfter
        style.firstLineHeadIndent = indent
        style.headIndent = indent
        return style
    }

    private static func trimTrailingNewlines(_ attributed: NSMutableAttributedString) {
        while attributed.length > 0 {
            let last = attributed.mutableString.character(at: attributed.length - 1)
            if last == 0x0A || last == 0x0D {
                attributed.deleteCharacters(in: NSRange(location: attributed.length - 1, length: 1))
            } else {
                break
            }
        }
    }

    private static func clearFinalParagraphSpacing(_ attributed: NSMutableAttributedString) {
        guard attributed.length > 0 else { return }
        let nsString = attributed.string as NSString
        let lastRange = nsString.paragraphRange(for: NSRange(location: attributed.length - 1, length: 0))
        guard lastRange.location != NSNotFound, lastRange.length > 0 else { return }
        if let existing = attributed.attribute(.paragraphStyle, at: lastRange.location, effectiveRange: nil) as? NSParagraphStyle,
           let copy = existing.mutableCopy() as? NSMutableParagraphStyle {
            copy.paragraphSpacing = 0
            attributed.addAttribute(.paragraphStyle, value: copy, range: lastRange)
        }
    }

    private static func isBreakTag(_ html: String) -> Bool {
        let range = NSRange(html.startIndex..., in: html)
        guard let match = breakTagExpression.firstMatch(in: html, range: range),
              let nameRange = Range(match.range(at: 1), in: html)
        else { return false }
        return html[nameRange].lowercased() == "br"
    }
}
