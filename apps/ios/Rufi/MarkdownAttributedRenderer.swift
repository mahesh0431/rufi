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

    private static let breakTagExpression = try! NSRegularExpression(pattern: #"<\/?([a-zA-Z0-9]+)[^>]*>"#)

    /// Reusable offscreen `UITextView` matching `NativeMarkdownCell`'s exact TextKit
    /// setup so layout height measurement matches rendered height to the pixel.
    private static let measuringTextView: UITextView = {
        let view = UITextView(frame: .zero)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = false
        return view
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

    /// Measures exact rendered height for `attributed` at `width` in `< 0.3 ms`.
    static func measure(_ attributed: NSAttributedString, width: CGFloat) -> CGFloat {
        guard width > 0, attributed.length > 0 else { return 0 }
        let view = measuringTextView
        view.attributedText = attributed
        let size = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return max(1, size.height.rounded(.up))
    }

    /// Clears cached attributed strings (useful for memory pressure or tests).
    static func clearCache() {
        cache.removeAllObjects()
        nativeCapabilityCache.removeAllObjects()
    }

    // MARK: - AST Parsing & Rendering

    private typealias Node = UnsafeMutablePointer<cmark_node>

    private struct StyleContext {
        let fontSize: CGFloat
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
            let weight: UIFont.Weight = bold ? .semibold : .regular
            let base = UIFont.systemFont(ofSize: fontSize, weight: weight)
            guard italic else { return base }
            var traits = base.fontDescriptor.symbolicTraits
            traits.insert(.traitItalic)
            if bold { traits.insert(.traitBold) }
            if let descriptor = base.fontDescriptor.withSymbolicTraits(traits) {
                return UIFont(descriptor: descriptor, size: fontSize)
            }
            return base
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
                .font: UIFont.monospacedSystemFont(ofSize: fontSize * 0.85, weight: .regular),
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

    private static func parseDocument(_ markdown: String) -> Node? {
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else { return nil }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let syntax = cmark_find_syntax_extension(name) {
                cmark_parser_attach_syntax_extension(parser, syntax)
            }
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
                    .font: UIFont.systemFont(ofSize: max(10, style.fontSize * 0.65), weight: .ultraLight),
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
                .font: UIFont.systemFont(ofSize: style.fontSize, weight: .semibold),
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
