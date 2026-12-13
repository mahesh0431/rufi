import CryptoKit
import SwiftUI
import UIKit
import WebKit

extension EnvironmentValues {
    @Entry var visualOpen: (String) -> Void = { _ in }
    @Entry var visualAsk: (String) -> Void = { _ in }
}

/// Validation and routing helpers for declarative visual actions
/// (`data-rufi-open` and `data-rufi-ask`) received from a sandboxed visual card.
enum VisualAction: Equatable, Sendable {
    static let maxOpenLength = 256
    static let maxAskLength = 240

    private static let allowedPrefixes: Set<String> = [
        "tests", "documents", "visits", "record", "follow-ups", "settings",
    ]
    private static let queryAllowedPrefixes: Set<String> = [
        "record", "tests", "follow-ups",
    ]
    private static let allowedSettingsGroups: Set<String> = [
        "general", "ai", "iphone", "data", "sign-in", "profile", "appearance", "chat", "advanced",
    ]
    private static let openRouteRegex = try! NSRegularExpression(
        pattern: #"^rufi:/(?:(?:tests|visits|record)/[A-Za-z0-9._~:@!$&'()*+,;=%-]+|documents(?:/[A-Za-z0-9._~:@!$&'()*+,;=%-]+)?|follow-ups|settings(?:/(general|ai|iphone|data|sign-in|profile|appearance|chat|advanced))?)$"#
    )
    private static let openQueryRegex = try! NSRegularExpression(
        pattern: #"^open=[A-Za-z0-9._-]+(?:&kind=[a-z_]+)?$"#
    )

    private static func isForbiddenScalar(_ scalar: Unicode.Scalar) -> Bool {
        let v = scalar.value
        return v <= 0x1F
            || (v >= 0x7F && v <= 0x9F)
            || v == 0x061C
            || v == 0x200E
            || v == 0x200F
            || (v >= 0x200B && v <= 0x200D)
            || (v >= 0x202A && v <= 0x202E)
            || v == 0x2060
            || (v >= 0x2066 && v <= 0x2069)
            || v == 0xFEFF
    }

    private static func hasControlChar(_ text: String) -> Bool {
        text.unicodeScalars.contains(where: isForbiddenScalar)
    }

    private static func matches(_ regex: NSRegularExpression, _ text: String) -> Bool {
        let range = NSRange(text.startIndex..., in: text)
        return regex.firstMatch(in: text, range: range) != nil
    }

    /// Validates a `data-rufi-open` URL against the strict Rufi in-app allowlist.
    static func validateOpenURL(_ raw: String) -> String? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty,
              value.count <= maxOpenLength,
              !hasControlChar(value),
              !value.contains("#"),
              !value.contains(".."),
              value.hasPrefix("rufi:/"),
              !value.hasPrefix("rufi://") else { return nil }

        let pathPart: String
        let queryPart: String?
        if let qIndex = value.firstIndex(of: "?") {
            pathPart = String(value[..<qIndex])
            queryPart = String(value[value.index(after: qIndex)...])
        } else {
            pathPart = value
            queryPart = nil
        }
        guard !pathPart.contains("//"), matches(openRouteRegex, pathPart) else { return nil }

        let segments = pathPart.dropFirst("rufi:/".count)
            .split(separator: "/", omittingEmptySubsequences: false)
            .map(String.init)
        guard let prefix = segments.first, allowedPrefixes.contains(prefix) else { return nil }
        if prefix == "settings" {
            if segments.count > 2 { return nil }
            if segments.count == 2, !allowedSettingsGroups.contains(segments[1]) { return nil }
        }
        if let queryPart {
            guard queryAllowedPrefixes.contains(prefix), matches(openQueryRegex, queryPart) else { return nil }
        }

        for seg in segments {
            guard !seg.isEmpty, seg != ".", seg != ".." else { return nil }
            guard let decoded = seg.removingPercentEncoding,
                  !decoded.isEmpty,
                  decoded != ".",
                  decoded != "..",
                  !decoded.contains(".."),
                  !decoded.contains("/"),
                  !decoded.contains("\\"),
                  !hasControlChar(decoded) else { return nil }
            if decoded.contains("%") {
                guard let twice = decoded.removingPercentEncoding,
                      !twice.isEmpty,
                      twice != ".",
                      twice != "..",
                      !twice.contains(".."),
                      !twice.contains("/"),
                      !twice.contains("\\"),
                      !hasControlChar(twice) else { return nil }
            }
        }
        return value
    }

    /// Validates a `data-rufi-open` URL and resolves it to an in-app page path
    /// strictly scoped to `person`. Never returns `.web` external URLs.
    static func openPath(for raw: String, person: String) -> String? {
        guard let validated = validateOpenURL(raw), let url = URL(string: validated) else { return nil }
        guard case let .page(path) = ReplyLink.of(url, person: person) else { return nil }
        return path
    }

    /// Sanitizes a `data-rufi-ask` follow-up prompt (trimmed, control chars
    /// stripped, whitespace normalized, capped at 240 characters).
    static func askPrompt(for raw: String) -> String? {
        var normalized = ""
        normalized.reserveCapacity(min(raw.count, maxAskLength))
        for scalar in raw.unicodeScalars {
            if scalar == "\r" || scalar == "\n" || scalar == "\t" {
                normalized.append(" ")
            } else if !isForbiddenScalar(scalar) {
                normalized.unicodeScalars.append(scalar)
            }
        }
        let collapsed = normalized
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
        guard !collapsed.isEmpty else { return nil }
        let scalars = collapsed.unicodeScalars.prefix(maxAskLength)
        let capped = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        return capped.isEmpty ? nil : capped
    }
}

/// A visual in a reply: crisp, live, interactive `WKWebView` hosted via
/// `LiveVisualPool` so scrolling back and forth re-attaches the already-rendered
/// view in `< 0.5 ms` with zero reload or blurry PNG snapshots. Tapping `⤢`
/// opens `ExpandedVisualSheet` for full-screen pinch-zoom and scrolling.
struct VisualCard: View {
    let html: String
    /// Its entry and place in the reply (`entryId:visualIndex`).
    let key: String
    let chat: ChatModel
    @Environment(Theme.self) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isMeasuringRow) private var isMeasuringRow
    @Environment(\.measuringRowWidth) private var measuringRowWidth
    @Environment(\.visualOpen) private var visualOpen
    @Environment(\.visualAsk) private var visualAsk
    @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 17

    @State private var width: CGFloat = 0
    @State private var height: CGFloat?
    @State private var expanded = false

    /// Its height until the visual says, and the most an inline visual takes.
    static let waiting = 160.0
    static let maxInlineHeight = 2400.0
    static let tallest = maxInlineHeight

    var body: some View {
        let dark = scheme == .dark
        let category = UIContentSizeCategory(dynamicTypeSize)
        let proposedMeasureWidth = isMeasuringRow ? measuringRowWidth.flatMap { $0 > 0 ? $0 : nil } : nil
        let effectiveWidth = proposedMeasureWidth ?? (width > 0 ? width : 358)
        let heightKey = Self.heightKey(html: html, width: effectiveWidth, dark: dark, contentSizeCategory: category)
        let remembered = chat.heights[heightKey].map { Self.height($0) }
        let displayHeight = height ?? LiveVisualCellView.totalHeight(forWebHeight: remembered ?? Self.waiting)

        if isMeasuringRow {
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: displayHeight)
        } else {
            LiveVisualRepresentable(
                html: html,
                visualKey: key,
                width: effectiveWidth,
                theme: theme,
                dark: dark,
                fontSize: fontSize,
                contentSizeCategory: category,
                reaches: chat.reaches,
                chat: chat,
                onExpand: { expanded = true },
                onOpen: visualOpen,
                onAsk: visualAsk,
                onHeightChange: { next in
                    if height == nil || abs((height ?? 0) - next) > 1 {
                        height = next
                    }
                }
            )
            .frame(maxWidth: .infinity)
            .frame(height: displayHeight)
            .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { measured in
                if measured > 0, width != measured {
                    width = measured
                }
            }
            .sheet(isPresented: $expanded) {
                ExpandedVisualSheet(html: html, pages: chat.pages, onOpen: visualOpen, onAsk: visualAsk)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
            .onChange(of: chat.status) { _, next in
                if next == .missing {
                    expanded = false
                }
            }
        }
    }

    /// Deterministic hash key for persisting inline visual heights across
    /// width, colour scheme, Dynamic Type size, and HTML revision.
    static func heightKey(
        html: String,
        width: CGFloat,
        dark: Bool,
        contentSizeCategory: UIContentSizeCategory
    ) -> String {
        let roundedWidthPt = Int(width.rounded())
        let colorSchemeRaw = dark ? "dark" : "light"
        let dynamicTypeCategoryName = contentSizeCategory.rawValue
        let raw = "h1\0\(roundedWidthPt)\0\(colorSchemeRaw)\0\(dynamicTypeCategoryName)\0\(html)"
        let digest = SHA256.hash(data: Data(raw.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// The height a visual says, as the inline view takes it: whole points, at most 2400.
    static func height(_ said: Double) -> Double {
        min(maxInlineHeight, max(0, said.rounded(.up)))
    }

    /// Resolves a measured height while guarding against transient `0` collapses
    /// during cold remount of a cached card and `<= 1pt` layout jitter. Once mounted
    /// (`current != nil`), a settled `0` is accepted so an empty visual surfaces its
    /// warning instead of holding a stale blank frame.
    static func resolvedHeight(said: Double, current: Double?, cached: Double?) -> (height: Double, persist: Bool)? {
        let drawn = Self.height(said)
        let existing = current ?? cached
        if drawn == 0 {
            if current == nil, let cached, cached > 0 {
                return nil
            }
            return (0, false)
        }
        if let existing, abs(drawn - existing) <= 1 {
            return (existing, false)
        }
        return (drawn, drawn > 0)
    }

    /// Whether a navigation in a card loads: the card page itself, and in
    /// its frame the visual's page, both kept; nothing else.
    static func loads(_ url: URL?, mainFrame: Bool) -> Bool {
        guard let url else { return false }
        if !mainFrame, url.absoluteString == "about:blank" { return true }
        return url == (mainFrame ? VisualPages.card : VisualPages.frame)
    }
}

/// Bridges `LiveVisualCellView` into SwiftUI (used by streaming `MarkdownBlockView`).
private struct LiveVisualRepresentable: UIViewRepresentable {
    let html: String
    let visualKey: String
    let width: CGFloat
    let theme: Theme
    let dark: Bool
    let fontSize: CGFloat
    let contentSizeCategory: UIContentSizeCategory
    let reaches: Int
    let chat: ChatModel
    let onExpand: () -> Void
    let onOpen: (String) -> Void
    let onAsk: (String) -> Void
    let onHeightChange: (CGFloat) -> Void

    func makeUIView(context: Context) -> LiveVisualCellView {
        LiveVisualCellView()
    }

    func updateUIView(_ uiView: LiveVisualCellView, context: Context) {
        uiView.configure(
            html: html,
            visualKey: visualKey,
            width: width,
            theme: theme,
            dark: dark,
            fontSize: fontSize,
            contentSizeCategory: contentSizeCategory,
            reaches: reaches,
            chat: chat,
            onExpand: onExpand,
            onOpen: onOpen,
            onAsk: onAsk,
            onHeightChange: onHeightChange
        )
    }

    static func dismantleUIView(_ uiView: LiveVisualCellView, coordinator: ()) {
        uiView.detach()
    }
}

/// Bounded LRU pool of live, interactive inline `WKWebView` controllers keyed by
/// `(pairingKey, visualKey, htmlHash)` so scrolling back and forth across visuals
/// re-attaches already-rendered WebViews instantaneously without reload or flash.
@MainActor
final class LiveVisualPool {
    static let shared = LiveVisualPool(capacity: 8)
    static let defaultCapacity = 8

    struct Key: Hashable, Sendable {
        let pairingKey: String
        let visualKey: String
        let htmlHash: String
    }

    private final class WeakController {
        weak var value: LiveVisualController?

        init(_ value: LiveVisualController) {
            self.value = value
        }
    }

    let capacity: Int
    private var entries: [Key: LiveVisualController] = [:]
    /// Oldest (least recently used) at index 0; newest at end.
    private var order: [Key] = []
    /// At most one pre-warmed blank standby controller per `pairingKey`,
    /// strictly isolated by pairing and wiped on `clear(pairing:)`, `clear()`, and memory warnings.
    private var standbyByPairing: [String: LiveVisualController] = [:]
    /// Dedicated controllers created for concurrent owners of the same key;
    /// tracked weakly so `clear()` still tears them down without retaining them.
    private var overflowControllers: [WeakController] = []
    private var memoryObserver: (any NSObjectProtocol)?

    init(capacity: Int = LiveVisualPool.defaultCapacity) {
        self.capacity = max(1, capacity)
        memoryObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.evictDetached()
            }
        }
    }

    isolated deinit {
        if let memoryObserver {
            NotificationCenter.default.removeObserver(memoryObserver)
        }
        clear()
    }

    var count: Int { entries.count }

    static func pairingKey(for pairing: Pairing?) -> String {
        pairing.map { "\($0.app)|\($0.person.id)|\($0.folder)" } ?? "ephemeral"
    }

    private static let htmlHashCache: NSCache<NSString, NSString> = {
        let cache = NSCache<NSString, NSString>()
        cache.countLimit = 128
        return cache
    }()

    static func htmlHash(of html: String) -> String {
        let cacheKey = html as NSString
        if let cached = htmlHashCache.object(forKey: cacheKey) {
            return cached as String
        }
        let digest = SHA256.hash(data: Data(html.utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        htmlHashCache.setObject(hex as NSString, forKey: cacheKey)
        return hex
    }

    static func key(pairing: Pairing?, visualKey: String, html: String) -> Key {
        Key(
            pairingKey: pairingKey(for: pairing),
            visualKey: visualKey,
            htmlHash: htmlHash(of: html)
        )
    }

    func contains(_ key: Key) -> Bool {
        entries[key] != nil
    }

    func hasStandby(for pairing: Pairing?) -> Bool {
        let pairingKey = Self.pairingKey(for: pairing)
        guard let standby = standbyByPairing[pairingKey] else { return false }
        return !standby.isTornDown
    }

    /// Pre-warms one blank `WKWebView` per pairing with `VisualPages.card` loaded
    /// so the first visual closing mid-stream claims a warm controller in-place
    /// without a cold WebContent process spin-up stall.
    @discardableResult
    func prewarmStandby(pairing: Pairing?, pages: VisualPages) -> Bool {
        let pairingKey = Self.pairingKey(for: pairing)
        if let existing = standbyByPairing[pairingKey], !existing.isTornDown {
            return false
        }
        guard entries.count < capacity else { return false }
        let standbyKey = Key(pairingKey: pairingKey, visualKey: "__standby__", htmlHash: "")
        let controller = LiveVisualController(standbyKey: standbyKey, pages: pages)
        standbyByPairing[pairingKey] = controller
        controller.startStandbyLoad()
        return true
    }

    /// Pre-warms an upcoming visual only when the pool has capacity headroom,
    /// leaving `ownerContainer = nil` so the visible cell claims the loaded
    /// `WKWebView` without evicting any attached or cached controller.
    @discardableResult
    func warmIfRoom(
        key: Key,
        html: String,
        theme: [String: Any],
        pages: VisualPages,
        reaches: Int? = nil
    ) -> Bool {
        if let existing = entries[key], !existing.isTornDown {
            touch(key)
            return false
        }
        guard entries.count < capacity else { return false }
        let controller: LiveVisualController
        if let standby = claimStandby(for: key.pairingKey, pages: pages) {
            standby.recycle(key: key, html: html, theme: theme, reaches: reaches)
            controller = standby
        } else {
            controller = LiveVisualController(
                key: key,
                html: html,
                theme: theme,
                pages: pages
            )
            controller.startLoading(reaches: reaches)
        }
        entries[key] = controller
        order.removeAll { $0 == key }
        order.append(key)
        return true
    }

    /// Returns an existing warm controller (re-theming in-place without reload),
    /// claims a pre-warmed same-pairing standby, recycles an evicted idle same-pairing
    /// controller in-place when at capacity, or allocates a fresh controller.
    /// Never evicts currently attached controllers or recycles across pairings.
    func acquire(
        key: Key,
        html: String,
        theme: [String: Any],
        pages: VisualPages,
        owner: ObjectIdentifier? = nil,
        reaches: Int? = nil,
        firstResultTimeout: Duration = .seconds(4)
    ) -> LiveVisualController {
        if let existing = entries[key], !existing.isTornDown {
            if let owner, existing.isAttached, existing.ownerContainer != owner {
                overflowControllers.removeAll { $0.value == nil }
                let dedicated = LiveVisualController(
                    key: key,
                    html: html,
                    theme: theme,
                    pages: pages,
                    firstResultTimeout: firstResultTimeout
                )
                dedicated.claim(owner: owner)
                overflowControllers.append(WeakController(dedicated))
                dedicated.startLoading(reaches: reaches)
                return dedicated
            }
            touch(key)
            if let owner {
                existing.claim(owner: owner)
            }
            existing.updateTheme(theme)
            return existing
        }

        if let standby = claimStandby(for: key.pairingKey, pages: pages) {
            standby.recycle(
                key: key,
                html: html,
                theme: theme,
                reaches: reaches,
                firstResultTimeout: firstResultTimeout
            )
            if let owner {
                standby.claim(owner: owner)
            }
            entries[key] = standby
            order.removeAll { $0 == key }
            order.append(key)
            evictIfNeeded(excluding: key)
            return standby
        }

        if let recycled = popRecyclableVictim(for: key.pairingKey, pages: pages) {
            recycled.recycle(
                key: key,
                html: html,
                theme: theme,
                reaches: reaches,
                firstResultTimeout: firstResultTimeout
            )
            if let owner {
                recycled.claim(owner: owner)
            }
            entries[key] = recycled
            order.removeAll { $0 == key }
            order.append(key)
            evictIfNeeded(excluding: key)
            return recycled
        }

        let controller = LiveVisualController(
            key: key,
            html: html,
            theme: theme,
            pages: pages,
            firstResultTimeout: firstResultTimeout
        )
        if let owner {
            controller.claim(owner: owner)
        }
        entries[key] = controller
        order.removeAll { $0 == key }
        order.append(key)
        evictIfNeeded(excluding: key)
        controller.startLoading(reaches: reaches)
        return controller
    }

    /// Releases an owner's claim on `controller`, returning pooled controllers to the
    /// bounded detached warm cache and tearing down concurrent overflow controllers.
    func release(_ controller: LiveVisualController, owner: ObjectIdentifier) {
        controller.detach(from: owner)
        if entries[controller.key] === controller {
            if controller.isTornDown {
                entries.removeValue(forKey: controller.key)
                order.removeAll { $0 == controller.key }
            } else {
                touch(controller.key)
                evictIfNeeded(excluding: nil)
            }
        } else if !controller.isAttached {
            controller.tearDown()
            overflowControllers.removeAll { $0.value == nil || $0.value === controller }
        }
    }

    /// Removes and tears down a single controller (for explicit Reload).
    func invalidate(_ key: Key) {
        if let controller = entries.removeValue(forKey: key) {
            controller.tearDown()
        }
        order.removeAll { $0 == key }
    }

    /// Evicts detached (offscreen) and standby controllers on low-memory pressure.
    func evictDetached() {
        let standbys = Array(standbyByPairing.values)
        standbyByPairing.removeAll()
        for standby in standbys {
            standby.tearDown()
        }
        let detached = order.filter { key in
            guard let controller = entries[key] else { return true }
            return !controller.isAttached
        }
        for key in detached {
            invalidate(key)
        }
    }

    /// Tears down all pooled, standby, and active overflow `WKWebView`s for a specific pairing
    /// (or all controllers when `pairing == nil`).
    func clear(pairing: Pairing?) {
        guard let pairing else {
            clear()
            return
        }
        let targetKey = Self.pairingKey(for: pairing)
        if let standby = standbyByPairing.removeValue(forKey: targetKey) {
            standby.tearDown()
        }
        let matchingKeys = entries.keys.filter { $0.pairingKey == targetKey }
        for key in matchingKeys {
            if let controller = entries.removeValue(forKey: key) {
                controller.tearDown()
            }
        }
        order.removeAll { $0.pairingKey == targetKey }
        overflowControllers.removeAll { weakRef in
            guard let controller = weakRef.value else { return true }
            if controller.key.pairingKey == targetKey {
                controller.tearDown()
                return true
            }
            return false
        }
    }

    /// Tears down all pooled, standby, and active overflow `WKWebView`s immediately
    /// (called on unpair / chat end / missing chat).
    func clear() {
        let all = Array(entries.values) + Array(standbyByPairing.values) + overflowControllers.compactMap(\.value)
        entries.removeAll()
        order.removeAll()
        standbyByPairing.removeAll()
        overflowControllers.removeAll()
        Self.htmlHashCache.removeAllObjects()
        for controller in all {
            controller.tearDown()
        }
    }

    private func claimStandby(for pairingKey: String, pages: VisualPages) -> LiveVisualController? {
        guard let standby = standbyByPairing.removeValue(forKey: pairingKey) else { return nil }
        guard !standby.isTornDown else { return nil }
        guard standby.uses(pages: pages) else {
            standby.tearDown()
            return nil
        }
        return standby
    }

    /// Pops the oldest detached LRU controller ONLY if it belongs to `pairingKey` and uses
    /// the same `VisualPages` handler; foreign-pairing controllers are never recycled and
    /// are instead torn down by `evictIfNeeded`.
    private func popRecyclableVictim(for pairingKey: String, pages: VisualPages) -> LiveVisualController? {
        guard entries.count >= capacity else { return nil }
        guard let victimIndex = order.firstIndex(where: { key in
            guard let controller = entries[key] else { return true }
            return !controller.isAttached
        }) else {
            return nil
        }
        let victimKey = order[victimIndex]
        guard let victim = entries[victimKey] else {
            order.remove(at: victimIndex)
            return nil
        }
        guard victimKey.pairingKey == pairingKey,
              !victim.isTornDown,
              victim.uses(pages: pages),
              victim.supportsTokenizedReplacement else {
            return nil
        }
        order.remove(at: victimIndex)
        entries.removeValue(forKey: victimKey)
        return victim
    }

    private func touch(_ key: Key) {
        if let index = order.firstIndex(of: key) {
            order.remove(at: index)
        }
        order.append(key)
    }

    private func evictIfNeeded(excluding excludedKey: Key?) {
        while order.count > capacity {
            guard let victimIndex = order.firstIndex(where: { key in
                guard key != excludedKey else { return false }
                guard let controller = entries[key] else { return true }
                return !controller.isAttached
            }) else {
                break
            }
            let victimKey = order.remove(at: victimIndex)
            if let victim = entries.removeValue(forKey: victimKey) {
                victim.tearDown()
            }
        }
    }
}

/// Owns one live, sandboxed inline `WKWebView` in `LiveVisualPool`.
@MainActor
final class LiveVisualController: NSObject, WKNavigationDelegate, WKUIDelegate {
    private static let store = WKWebsiteDataStore.nonPersistent()
    /// Monotonic count of `LiveVisualController` allocations for diagnostics and regression tests.
    static var createdCount = 0
    /// Monotonic count of `LiveVisualController` allocations scoped by `pairingKey`.
    static var createdCountByPairing: [String: Int] = [:]

    private(set) var key: LiveVisualPool.Key
    private(set) var html: String
    let webView: WKWebView

    private(set) var isReady = false
    /// True once `VisualPages.card` has finished loading in `webView`, including blank standbys.
    private(set) var cardLoaded = false
    /// True while this controller is a pairing-scoped blank standby awaiting its first visual.
    private(set) var isStandby = false
    private(set) var measuredHeight: Double?
    private(set) var isBroken = false
    private(set) var hasFailed = false
    /// Stream connection count (`chat.reaches`) when the current load attempt started,
    /// persisted on the controller so prefetched or detached failures auto-retry once on reconnect.
    private(set) var attemptReaches: Int?
    private(set) var themeUpdateCount = 0
    private(set) var recycleCount = 0
    private(set) var ownerContainer: ObjectIdentifier?
    private(set) var isTornDown = false

    var isAttached: Bool {
        ownerContainer != nil || webView.superview != nil
    }

    var onHeight: ((Double) -> Void)?
    var onBroken: (() -> Void)?
    var onFailed: (() -> Void)?
    var onOpen: ((String) -> Void)?
    var onAsk: ((String) -> Void)?

    private weak var schemeHandler: VisualPages?
    private var firstResultTimeout: Duration
    private var latestTheme: [String: Any]
    private var shownThemeJSON: Data?
    private var restarted = false
    private var loadToken = 0
    private var requiresTokenMatch = false
    private var legacyWrapperDetected = false
    private var loadTimeoutTask: Task<Void, Never>?

    var supportsTokenizedReplacement: Bool {
        (schemeHandler?.cardSupportsTokenizedReplacement ?? false) && !legacyWrapperDetected
    }

    init(
        key: LiveVisualPool.Key,
        html: String,
        theme: [String: Any],
        pages: VisualPages,
        firstResultTimeout: Duration = .seconds(4)
    ) {
        self.key = key
        self.html = html
        self.latestTheme = theme
        self.schemeHandler = pages
        self.firstResultTimeout = firstResultTimeout
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = Self.store
        configuration.dataDetectorTypes = []
        configuration.setURLSchemeHandler(pages, forURLScheme: VisualPages.scheme)
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 358, height: VisualCard.waiting), configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        self.webView = view
        Self.createdCount += 1
        Self.createdCountByPairing[key.pairingKey, default: 0] += 1
        super.init()
        configuration.userContentController.add(Relay(self), contentWorld: .page, name: "card")
        view.navigationDelegate = self
        view.uiDelegate = self
    }

    convenience init(
        standbyKey: LiveVisualPool.Key,
        pages: VisualPages,
        firstResultTimeout: Duration = .seconds(4)
    ) {
        self.init(
            key: standbyKey,
            html: "",
            theme: [:],
            pages: pages,
            firstResultTimeout: firstResultTimeout
        )
        self.isStandby = true
    }

    func uses(pages: VisualPages) -> Bool {
        schemeHandler === pages
    }

    func startStandbyLoad() {
        guard !isTornDown else { return }
        loadToken += 1
        requiresTokenMatch = false
        cancelLoadTimeout()
        hasFailed = false
        isBroken = false
        isReady = false
        cardLoaded = false
        webView.stopLoading()
        webView.load(URLRequest(url: VisualPages.card, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    /// Reuses this warm `WKWebView` controller in-place for another visual belonging to the
    /// exact same pairing, resetting all per-visual state and swapping the inner sandboxed
    /// iframe cleanly via `rufiCard.show`.
    func recycle(
        key: LiveVisualPool.Key,
        html: String,
        theme: [String: Any],
        reaches: Int? = nil,
        firstResultTimeout: Duration = .seconds(4)
    ) {
        guard !isTornDown else { return }
        precondition(key.pairingKey == self.key.pairingKey, "LiveVisualController cannot be recycled across pairings")
        let wasStandby = isStandby
        let wasFailed = hasFailed
        let hadLoadedCard = cardLoaded && webView.url == VisualPages.card
        let wasLoadingCard = !hadLoadedCard && !wasFailed && webView.isLoading

        self.key = key
        self.html = html
        self.latestTheme = theme
        self.firstResultTimeout = firstResultTimeout
        self.isStandby = false
        self.requiresTokenMatch = !wasStandby
        self.recycleCount += 1

        cancelLoadTimeout()
        measuredHeight = nil
        isBroken = false
        hasFailed = false
        restarted = false
        shownThemeJSON = nil
        attemptReaches = reaches
        ownerContainer = nil
        detachCallbacks()
        if webView.superview != nil {
            webView.removeFromSuperview()
        }
        loadToken += 1

        if hadLoadedCard {
            showInWebView(isRecycle: !wasStandby)
        } else if wasLoadingCard {
            isReady = false
            armLoadTimeout()
        } else {
            startLoading(reaches: reaches)
        }
    }

    func claim(owner: ObjectIdentifier) {
        guard !isTornDown else { return }
        ownerContainer = owner
    }

    func bindCallbacks(
        owner: ObjectIdentifier,
        onHeight: @escaping (Double) -> Void,
        onBroken: @escaping () -> Void,
        onFailed: @escaping () -> Void,
        onOpen: ((String) -> Void)? = nil,
        onAsk: ((String) -> Void)? = nil
    ) {
        guard !isTornDown, ownerContainer == nil || ownerContainer == owner else { return }
        ownerContainer = owner
        self.onHeight = onHeight
        self.onBroken = onBroken
        self.onFailed = onFailed
        self.onOpen = onOpen
        self.onAsk = onAsk
    }

    func detach(from owner: ObjectIdentifier) {
        guard ownerContainer == owner else { return }
        ownerContainer = nil
        detachCallbacks()
        webView.removeFromSuperview()
    }

    func startLoading(reaches: Int? = nil) {
        guard !isTornDown else { return }
        if let reaches {
            attemptReaches = reaches
        }
        loadToken += 1
        requiresTokenMatch = false
        cancelLoadTimeout()
        hasFailed = false
        isBroken = false
        isReady = false
        cardLoaded = false
        armLoadTimeout()
        webView.stopLoading()
        webView.load(URLRequest(url: VisualPages.card, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    /// Repaints the live visual in-place when light/dark mode or font size changes,
    /// without reloading the page or losing Chart.js interactivity.
    func updateTheme(_ theme: [String: Any]) {
        guard !isTornDown else { return }
        latestTheme = theme
        guard isReady, let json = Self.canonicalJSON(theme), json != shownThemeJSON else { return }
        shownThemeJSON = json
        themeUpdateCount += 1
        webView.callAsyncJavaScript(
            "rufiCard.theme(theme)",
            arguments: ["theme": theme],
            in: nil,
            in: .page,
            completionHandler: nil
        )
    }

    func reload(reaches: Int? = nil) {
        guard !isTornDown else { return }
        restarted = false
        measuredHeight = nil
        shownThemeJSON = nil
        startLoading(reaches: reaches)
    }

    func detachCallbacks() {
        onHeight = nil
        onBroken = nil
        onFailed = nil
        onOpen = nil
        onAsk = nil
    }

    func tearDown() {
        guard !isTornDown else { return }
        isTornDown = true
        loadToken += 1
        requiresTokenMatch = false
        cancelLoadTimeout()
        ownerContainer = nil
        detachCallbacks()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "card", contentWorld: .page)
        webView.stopLoading()
        webView.removeFromSuperview()
    }

    private func armLoadTimeout() {
        cancelLoadTimeout()
        let token = loadToken
        let timeout = firstResultTimeout
        loadTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: timeout)
            guard let self, !Task.isCancelled, !self.isTornDown, self.loadToken == token else { return }
            guard self.measuredHeight == nil, !self.hasFailed else { return }
            self.loadTimeoutTask = nil
            self.isReady = false
            self.hasFailed = true
            self.onFailed?()
        }
    }

    private func cancelLoadTimeout() {
        loadTimeoutTask?.cancel()
        loadTimeoutTask = nil
    }

    private func showInWebView(isRecycle: Bool) {
        guard !isTornDown else { return }
        isReady = true
        hasFailed = false
        shownThemeJSON = Self.canonicalJSON(latestTheme)
        let token = loadToken
        armLoadTimeout()
        webView.callAsyncJavaScript(
            "return typeof rufiCard !== 'undefined' && rufiCard.show(html, theme, token) === true",
            arguments: ["html": html, "theme": latestTheme, "token": token],
            in: nil,
            in: .page
        ) { [weak self] result in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown, self.loadToken == token else { return }
                switch result {
                case let .success(value):
                    if (value as? Bool) != true {
                        self.legacyWrapperDetected = true
                        if isRecycle, self.measuredHeight == nil {
                            self.startLoading(reaches: self.attemptReaches)
                        }
                    }
                case .failure:
                    guard !self.hasFailed else { return }
                    self.cancelLoadTimeout()
                    self.isReady = false
                    self.hasFailed = true
                    self.onFailed?()
                }
            }
        }
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !isTornDown, webView.url == VisualPages.card else { return }
        cardLoaded = true
        hasFailed = false
        if isStandby {
            return
        }
        showInWebView(isRecycle: false)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let frame = action.targetFrame else { return .cancel }
        return VisualCard.loads(action.request.url, mainFrame: frame.isMainFrame) ? .allow : .cancel
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        guard !isTornDown else { return }
        cancelLoadTimeout()
        cardLoaded = false
        isReady = false
        hasFailed = true
        if !isStandby {
            onFailed?()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        guard !isTornDown else { return }
        cancelLoadTimeout()
        cardLoaded = false
        isReady = false
        hasFailed = true
        if !isStandby {
            onFailed?()
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !isTornDown else { return }
        cancelLoadTimeout()
        loadToken += 1
        cardLoaded = false
        isReady = false
        measuredHeight = nil
        shownThemeJSON = nil
        if isStandby {
            return
        }
        if restarted {
            hasFailed = true
            onFailed?()
        } else {
            restarted = true
            armLoadTimeout()
            webView.load(URLRequest(url: VisualPages.card))
        }
    }

    private func received(_ message: WKScriptMessage) {
        guard !isTornDown, !isStandby else { return }
        let from = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, from.protocol == VisualPages.scheme,
              from.host == VisualPages.card.host(), from.port == 0,
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        let incomingToken = (body["token"] as? NSNumber)?.intValue
        if requiresTokenMatch {
            guard incomingToken == loadToken else { return }
        } else if let incomingToken, incomingToken != loadToken {
            return
        }
        switch type {
        case "rufi-visual-height":
            cancelLoadTimeout()
            let height = (body["height"] as? NSNumber)?.doubleValue ?? 0
            measuredHeight = height
            onHeight?(height)
        case "rufi-visual-broken":
            if measuredHeight != nil {
                cancelLoadTimeout()
            }
            isBroken = true
            onBroken?()
        case "rufi-open":
            if let url = body["url"] as? String, let validated = VisualAction.validateOpenURL(url) {
                onOpen?(validated)
            }
        case "rufi-ask":
            if let prompt = body["prompt"] as? String, let sanitized = VisualAction.askPrompt(for: prompt) {
                onAsk?(sanitized)
            }
        default:
            break
        }
    }

    private static func canonicalJSON(_ object: [String: Any]) -> Data? {
        try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }

    private final class Relay: NSObject, WKScriptMessageHandler {
        weak var controller: LiveVisualController?

        init(_ controller: LiveVisualController) {
            self.controller = controller
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            self.controller?.received(message)
        }
    }
}

/// Soft shimmer loading card shared by generating (`StreamingVisualPlaceholderCell`)
/// and loading (`LiveVisualCellView`) HTML visuals. Runs purely on CoreAnimation's
/// GPU render server and disables motion automatically when Reduce Motion is enabled.
@MainActor
final class VisualLoadingCardView: UIView {
    private static let shimmerAnimationKey = "rufi.visual.shimmer"

    private let shimmerLayer = CAGradientLayer()
    let label = UILabel()
    private var wantsAnimating = false
    private var activeTheme: Theme?
    private var activeDark: Bool?
    private var activeShimmerTravel: CGFloat?
    private nonisolated(unsafe) var reduceMotionObserver: NSObjectProtocol?

    var isShimmerAnimating: Bool {
        shimmerLayer.animation(forKey: Self.shimmerAnimationKey) != nil
    }

    var currentShimmerAnimation: CAAnimation? {
        shimmerLayer.animation(forKey: Self.shimmerAnimationKey)
    }

    init(cornerRadius: CGFloat = 16) {
        super.init(frame: .zero)
        layer.cornerRadius = cornerRadius
        layer.cornerCurve = .continuous
        layer.borderWidth = 0.5
        clipsToBounds = true
        isAccessibilityElement = true
        accessibilityLabel = "Loading"

        shimmerLayer.startPoint = CGPoint(x: 0, y: 0.45)
        shimmerLayer.endPoint = CGPoint(x: 1, y: 0.55)
        shimmerLayer.locations = [0.0, 0.5, 1.0]
        layer.addSublayer(shimmerLayer)

        label.text = "Loading…"
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textAlignment = .center
        label.isAccessibilityElement = false
        addSubview(label)

        applyAppearance()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _: UITraitCollection) in
            self.applyAppearance()
        }
        reduceMotionObserver = NotificationCenter.default.addObserver(
            forName: UIAccessibility.reduceMotionStatusDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.updateShimmer()
            }
        }
    }

    deinit {
        if let observer = reduceMotionObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isHidden: Bool {
        didSet {
            updateShimmer()
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateShimmer()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let bandWidth = max(140, bounds.width * 0.75)
        shimmerLayer.frame = CGRect(x: -bandWidth, y: 0, width: bandWidth, height: bounds.height)
        CATransaction.commit()

        let fit = label.sizeThatFits(CGSize(width: max(0, bounds.width - 24), height: bounds.height))
        let w = min(max(0, bounds.width - 24), ceil(fit.width))
        let h = min(bounds.height, ceil(fit.height))
        label.frame = CGRect(
            x: floor((bounds.width - w) * 0.5),
            y: floor((bounds.height - h) * 0.5),
            width: w,
            height: h
        )
        updateShimmer()
    }

    func applyTheme(_ theme: Theme?, dark: Bool? = nil) {
        activeTheme = theme
        activeDark = dark
        applyAppearance()
    }

    func setAnimating(_ animating: Bool) {
        wantsAnimating = animating
        updateShimmer()
    }

    private func applyAppearance() {
        let styleTraits: UITraitCollection = if let activeDark {
            UITraitCollection(userInterfaceStyle: activeDark ? .dark : .light)
        } else {
            traitCollection
        }
        let isDark = styleTraits.userInterfaceStyle == .dark
        if let theme = activeTheme {
            backgroundColor = theme.uiCard.resolvedColor(with: styleTraits)
            layer.borderColor = theme.uiHairline.resolvedColor(with: styleTraits).cgColor
            label.textColor = theme.uiMuted.resolvedColor(with: styleTraits)
        } else {
            backgroundColor = UIColor.quaternarySystemFill.resolvedColor(with: styleTraits)
            layer.borderColor = UIColor.separator.withAlphaComponent(0.35).resolvedColor(with: styleTraits).cgColor
            label.textColor = UIColor.secondaryLabel.resolvedColor(with: styleTraits)
        }
        let peak = isDark
            ? UIColor.white.withAlphaComponent(0.08).cgColor
            : UIColor.white.withAlphaComponent(0.55).cgColor
        let clear = UIColor.white.withAlphaComponent(0.0).cgColor
        shimmerLayer.colors = [clear, peak, clear]
    }

    private func updateShimmer() {
        let shouldAnimate = wantsAnimating
            && !isHidden
            && window != nil
            && bounds.width > 0
            && !UIAccessibility.isReduceMotionEnabled
        if shouldAnimate {
            let bandWidth = max(140, bounds.width * 0.75)
            let travel = bounds.width + bandWidth
            shimmerLayer.isHidden = false
            if shimmerLayer.animation(forKey: Self.shimmerAnimationKey) != nil,
               let currentTravel = activeShimmerTravel,
               abs(currentTravel - travel) <= 0.5 {
                return
            }
            activeShimmerTravel = travel
            let anim = CABasicAnimation(keyPath: "transform.translation.x")
            anim.fromValue = 0
            anim.toValue = travel
            anim.duration = 1.6
            anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            anim.repeatCount = .infinity
            anim.isRemovedOnCompletion = false
            shimmerLayer.add(anim, forKey: Self.shimmerAnimationKey)
        } else {
            activeShimmerTravel = nil
            shimmerLayer.removeAnimation(forKey: Self.shimmerAnimationKey)
            shimmerLayer.isHidden = true
        }
    }
}

/// SwiftUI bridge around `VisualLoadingCardView` for hosted streaming replies (e.g. Word by word).
struct VisualLoadingCard: View {
    @Environment(Theme.self) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.isMeasuringRow) private var isMeasuringRow

    var body: some View {
        if isMeasuringRow {
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: VisualCard.waiting)
        } else {
            Representable(theme: theme, dark: scheme == .dark)
                .frame(maxWidth: .infinity)
                .frame(height: VisualCard.waiting)
        }
    }

    private struct Representable: UIViewRepresentable {
        let theme: Theme
        let dark: Bool

        func makeUIView(context: Context) -> VisualLoadingCardView {
            let view = VisualLoadingCardView(cornerRadius: 16)
            view.applyTheme(theme, dark: dark)
            view.setAnimating(true)
            return view
        }

        func updateUIView(_ uiView: VisualLoadingCardView, context: Context) {
            uiView.applyTheme(theme, dark: dark)
            uiView.setAnimating(true)
        }
    }
}

/// Reusable UIKit visual container for `UICollectionView` cells and SwiftUI streaming rows.
/// Always reserves its compact 24pt top expand strip so showing/hiding `⤢` never shifts height.
@MainActor
final class LiveVisualCellView: UIView {
    static let headerHeight: CGFloat = 24
    static let headerSpacing: CGFloat = 4
    static let footerSpacing: CGFloat = 4
    static let footerHeight: CGFloat = 22
    static let bottomPadding: CGFloat = 8
    static let failedHeight: CGFloat = 64

    static func totalHeight(forWebHeight webHeight: CGFloat, showFooter: Bool = false, failed: Bool = false) -> CGFloat {
        if failed {
            return failedHeight + bottomPadding
        }
        let clamped = CGFloat(VisualCard.height(Double(webHeight)))
        let footer = showFooter ? (footerSpacing + footerHeight) : 0
        return headerHeight + headerSpacing + clamped + footer + bottomPadding
    }

    private let expandButton = UIButton(type: .system)
    private let webContainer = UIView()
    private let placeholderView = VisualLoadingCardView(cornerRadius: 16)

    private let failedView = UIView()
    private let failedStack = UIStackView()
    private let failedLabel = UILabel()
    private let failedReloadButton = UIButton(type: .system)

    private let footerStack = UIStackView()
    private let footerLabel = UILabel()
    private let footerReloadButton = UIButton(type: .system)

    private var controller: LiveVisualController?
    private var poolKey: LiveVisualPool.Key?
    private var heightKey: String?
    private weak var chat: ChatModel?
    private var activeWebHeight: Double?
    private var currentReportedTotalHeight: CGFloat = 0
    private(set) var isEmptyVisual = false
    private var onExpand: (() -> Void)?
    private var onOpen: ((String) -> Void)?
    private var onAsk: ((String) -> Void)?
    private var onHeightChange: ((CGFloat) -> Void)?
    private var currentTheme: Theme?
    private var currentDark: Bool?
    private var zeroSettleTask: Task<Void, Never>?
    private var placeholderFadeToken = 0
    private var isFadingPlaceholder = false
    private nonisolated(unsafe) var reduceMotionObserver: NSObjectProtocol?
    var zeroSettleDelay: Duration = .milliseconds(400)

    var isAttached: Bool { controller != nil }
    var currentController: LiveVisualController? { controller }
    var isPlaceholderVisible: Bool { !placeholderView.isHidden }
    var isPlaceholderFading: Bool { isFadingPlaceholder }
    private var ownerID: ObjectIdentifier { ObjectIdentifier(self) }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        setUpViews()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _: UITraitCollection) in
            if let theme = self.currentTheme {
                self.applyTheme(theme)
            }
        }
        reduceMotionObserver = NotificationCenter.default.addObserver(
            forName: UIAccessibility.reduceMotionStatusDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, UIAccessibility.isReduceMotionEnabled, self.isFadingPlaceholder else { return }
                self.cancelPlaceholderFade(resetAlpha: true)
                self.placeholderView.isHidden = true
                self.placeholderView.setAnimating(false)
            }
        }
    }

    deinit {
        if let observer = reduceMotionObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func setUpViews() {
        let symbolConfig = UIImage.SymbolConfiguration(pointSize: 11, weight: .semibold)
        expandButton.setImage(
            UIImage(systemName: "arrow.up.left.and.arrow.down.right", withConfiguration: symbolConfig),
            for: .normal
        )
        expandButton.layer.cornerRadius = Self.headerHeight / 2
        expandButton.layer.borderWidth = 0.75
        expandButton.accessibilityLabel = "Expand visual"
        expandButton.addTarget(self, action: #selector(expandTapped), for: .touchUpInside)
        addSubview(expandButton)

        webContainer.backgroundColor = .clear
        webContainer.layer.cornerRadius = 16
        webContainer.layer.cornerCurve = .continuous
        webContainer.clipsToBounds = true
        addSubview(webContainer)

        webContainer.addSubview(placeholderView)

        failedView.layer.cornerRadius = 16
        failedView.layer.cornerCurve = .continuous
        failedView.layer.borderWidth = 0.75
        failedView.isHidden = true

        failedLabel.text = "Can't show this visual"
        failedLabel.font = .preferredFont(forTextStyle: .subheadline)
        failedLabel.textColor = .secondaryLabel
        failedReloadButton.setTitle(" Reload", for: .normal)
        failedReloadButton.setImage(
            UIImage(systemName: "arrow.clockwise", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .medium)),
            for: .normal
        )
        failedReloadButton.titleLabel?.font = .preferredFont(forTextStyle: .subheadline)
        failedReloadButton.addTarget(self, action: #selector(reloadTapped), for: .touchUpInside)

        failedStack.axis = .horizontal
        failedStack.alignment = .center
        failedStack.spacing = 8
        failedStack.addArrangedSubview(failedLabel)
        failedStack.addArrangedSubview(failedReloadButton)
        failedView.addSubview(failedStack)
        addSubview(failedView)

        footerLabel.text = "Part of this visual didn't load"
        footerLabel.font = .preferredFont(forTextStyle: .footnote)
        footerLabel.textColor = .secondaryLabel
        footerReloadButton.setTitle(" Reload", for: .normal)
        footerReloadButton.setImage(
            UIImage(systemName: "arrow.clockwise", withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .medium)),
            for: .normal
        )
        footerReloadButton.titleLabel?.font = .preferredFont(forTextStyle: .footnote)
        footerReloadButton.addTarget(self, action: #selector(reloadTapped), for: .touchUpInside)

        footerStack.axis = .horizontal
        footerStack.alignment = .center
        footerStack.spacing = 8
        footerStack.isHidden = true
        footerStack.addArrangedSubview(footerLabel)
        footerStack.addArrangedSubview(footerReloadButton)
        addSubview(footerStack)
    }

    func configure(
        html: String,
        visualKey: String,
        width: CGFloat,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        contentSizeCategory: UIContentSizeCategory,
        reaches: Int,
        chat: ChatModel,
        onExpand: @escaping () -> Void,
        onOpen: ((String) -> Void)? = nil,
        onAsk: ((String) -> Void)? = nil,
        onHeightChange: @escaping (CGFloat) -> Void
    ) {
        self.chat = chat
        self.onExpand = onExpand
        self.onOpen = onOpen
        self.onAsk = onAsk
        self.onHeightChange = onHeightChange
        self.currentTheme = theme
        self.currentDark = dark
        applyTheme(theme)

        let nextPoolKey = LiveVisualPool.key(pairing: chat.pairing, visualKey: visualKey, html: html)
        let nextHeightKey = VisualCard.heightKey(
            html: html,
            width: width,
            dark: dark,
            contentSizeCategory: contentSizeCategory
        )
        let rowChanged = (self.poolKey != nextPoolKey || self.heightKey != nextHeightKey)
        let visualTheme = theme.visual(dark: dark, fontSize: fontSize, framed: true)
        let acquired: LiveVisualController
        if let existing = self.controller,
           self.poolKey == nextPoolKey,
           !existing.isTornDown,
           existing.ownerContainer == ownerID {
            acquired = existing
            existing.updateTheme(visualTheme)
        } else {
            let next = LiveVisualPool.shared.acquire(
                key: nextPoolKey,
                html: html,
                theme: visualTheme,
                pages: chat.pages,
                owner: ownerID,
                reaches: reaches
            )
            zeroSettleTask?.cancel()
            zeroSettleTask = nil
            if let previous = self.controller, previous !== next {
                LiveVisualPool.shared.release(previous, owner: ownerID)
            }
            self.controller = next
            self.activeWebHeight = nil
            self.isEmptyVisual = false
            acquired = next
        }
        self.poolKey = nextPoolKey
        self.heightKey = nextHeightKey
        if rowChanged {
            cancelPlaceholderFade(resetAlpha: true)
            let cached = chat.heights[nextHeightKey]
            let baselineWeb = cached.map { VisualCard.height($0) } ?? VisualCard.waiting
            currentReportedTotalHeight = Self.totalHeight(forWebHeight: CGFloat(baselineWeb))
        }

        attachWebView(of: acquired)
        bindCallbacks(of: acquired)

        if acquired.hasFailed, acquired.attemptReaches != reaches {
            cancelPlaceholderFade(resetAlpha: true)
            activeWebHeight = nil
            isEmptyVisual = false
            acquired.reload(reaches: reaches)
        }

        if let measured = acquired.measuredHeight {
            applyMeasuredHeight(measured, notifyLayout: true, deferHeightNotification: true, allowCrossfade: false)
        } else {
            handleStateChange(notifyLayout: true, deferHeightNotification: true, allowCrossfade: false)
        }
        setNeedsLayout()
    }

    /// Detaches from the reusable cell and returns the live `WKWebView` to `LiveVisualPool`.
    func detach() {
        zeroSettleTask?.cancel()
        zeroSettleTask = nil
        cancelPlaceholderFade(resetAlpha: true)
        if let controller {
            LiveVisualPool.shared.release(controller, owner: ownerID)
        }
        controller = nil
        poolKey = nil
        heightKey = nil
        chat = nil
        activeWebHeight = nil
        currentReportedTotalHeight = 0
        isEmptyVisual = false
        onExpand = nil
        onOpen = nil
        onAsk = nil
        onHeightChange = nil
        placeholderView.setAnimating(false)
    }

    private func attachWebView(of controller: LiveVisualController) {
        let webView = controller.webView
        if webView.superview !== webContainer {
            webContainer.insertSubview(webView, belowSubview: placeholderView)
        }
    }

    private func bindCallbacks(of controller: LiveVisualController) {
        controller.bindCallbacks(
            owner: ownerID,
            onHeight: { [weak self] said in
                self?.applyMeasuredHeight(said, notifyLayout: true)
            },
            onBroken: { [weak self] in
                self?.handleStateChange()
            },
            onFailed: { [weak self] in
                guard let self else { return }
                self.zeroSettleTask?.cancel()
                self.zeroSettleTask = nil
                self.handleStateChange()
            },
            onOpen: { [weak self] url in
                self?.onOpen?(url)
            },
            onAsk: { [weak self] prompt in
                self?.onAsk?(prompt)
            }
        )
    }

    func applyMeasuredHeight(
        _ said: Double,
        notifyLayout: Bool,
        deferHeightNotification: Bool = false,
        allowCrossfade: Bool = true
    ) {
        guard let heightKey, let chat else { return }
        let cached = chat.heights[heightKey]
        guard let resolved = VisualCard.resolvedHeight(said: said, current: activeWebHeight, cached: cached) else {
            scheduleZeroSettle(expectedController: controller)
            return
        }
        zeroSettleTask?.cancel()
        zeroSettleTask = nil
        activeWebHeight = resolved.height
        isEmptyVisual = resolved.height <= 0
        if resolved.persist {
            if deferHeightNotification {
                let keyToSave = heightKey
                let heightToSave = resolved.height
                Task { @MainActor [weak chat] in
                    chat?.rememberHeight(heightToSave, for: keyToSave)
                }
            } else {
                chat.rememberHeight(resolved.height, for: heightKey)
            }
        }
        handleStateChange(
            notifyLayout: notifyLayout,
            deferHeightNotification: deferHeightNotification,
            allowCrossfade: allowCrossfade
        )
    }

    private func scheduleZeroSettle(expectedController: LiveVisualController?) {
        guard zeroSettleTask == nil else { return }
        let delay = zeroSettleDelay
        zeroSettleTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled else { return }
            self.zeroSettleTask = nil
            guard let current = self.controller,
                  current === expectedController,
                  !current.hasFailed,
                  self.activeWebHeight == nil,
                  (current.measuredHeight ?? -1) <= 0 else { return }
            self.activeWebHeight = 0
            self.isEmptyVisual = true
            self.handleStateChange(notifyLayout: true)
        }
    }

    private func handleStateChange(
        notifyLayout: Bool = true,
        deferHeightNotification: Bool = false,
        allowCrossfade: Bool = false
    ) {
        updateStateViews(allowPlaceholderCrossfade: allowCrossfade)
        let nextTotal = computedTotalHeight()
        if notifyLayout, abs(nextTotal - currentReportedTotalHeight) > 1 {
            currentReportedTotalHeight = nextTotal
            if deferHeightNotification {
                let expectedPoolKey = poolKey
                let expectedHeightKey = heightKey
                Task { @MainActor [weak self] in
                    guard let self,
                          self.poolKey == expectedPoolKey,
                          self.heightKey == expectedHeightKey else { return }
                    self.onHeightChange?(self.currentReportedTotalHeight)
                }
            } else {
                onHeightChange?(nextTotal)
            }
        } else if currentReportedTotalHeight == 0 {
            currentReportedTotalHeight = nextTotal
        }
        setNeedsLayout()
    }

    private func computedTotalHeight() -> CGFloat {
        let failed = controller?.hasFailed ?? false
        if failed {
            return Self.totalHeight(forWebHeight: 0, showFooter: false, failed: true)
        }
        let showFooter = (controller?.isBroken ?? false) || isEmptyVisual
        let cached = heightKey.flatMap { chat?.heights[$0] }
        let webHeight: Double = if let activeWebHeight {
            activeWebHeight
        } else if let cached {
            VisualCard.height(cached)
        } else {
            VisualCard.waiting
        }
        return Self.totalHeight(forWebHeight: CGFloat(webHeight), showFooter: showFooter, failed: false)
    }

    private func cancelPlaceholderFade(resetAlpha: Bool) {
        placeholderFadeToken += 1
        isFadingPlaceholder = false
        placeholderView.layer.removeAllAnimations()
        if resetAlpha {
            placeholderView.alpha = 1
        }
    }

    private func updateStateViews(allowPlaceholderCrossfade: Bool = false) {
        let failed = controller?.hasFailed ?? false
        let broken = controller?.isBroken ?? false
        let hasPainted = (controller?.isReady ?? false) && activeWebHeight != nil
        let canExpand = !failed && !isEmptyVisual && (hasPainted || (heightKey.flatMap { chat?.heights[$0] } ?? 0) > 0)

        failedView.isHidden = !failed
        webContainer.isHidden = failed || isEmptyVisual
        expandButton.isHidden = failed || isEmptyVisual || !canExpand

        let showPlaceholder = !failed && !isEmptyVisual && !hasPainted
        if showPlaceholder {
            cancelPlaceholderFade(resetAlpha: true)
            placeholderView.isHidden = false
            placeholderView.setAnimating(true)
        } else if isFadingPlaceholder, hasPainted, !failed, !isEmptyVisual, !UIAccessibility.isReduceMotionEnabled {
            // Preserve an ongoing crossfade for the same painted visual across duplicate height callbacks.
        } else if allowPlaceholderCrossfade,
                  hasPainted,
                  !failed,
                  !isEmptyVisual,
                  !placeholderView.isHidden,
                  !isFadingPlaceholder,
                  !UIAccessibility.isReduceMotionEnabled,
                  window != nil {
            placeholderFadeToken += 1
            let token = placeholderFadeToken
            isFadingPlaceholder = true
            placeholderView.alpha = 1
            UIView.animate(
                withDuration: 0.20,
                delay: 0,
                options: [.curveEaseOut, .beginFromCurrentState, .allowUserInteraction],
                animations: {
                    self.placeholderView.alpha = 0
                },
                completion: { [weak self] _ in
                    guard let self, self.placeholderFadeToken == token else { return }
                    self.isFadingPlaceholder = false
                    self.placeholderView.isHidden = true
                    self.placeholderView.alpha = 1
                    self.placeholderView.setAnimating(false)
                }
            )
        } else {
            cancelPlaceholderFade(resetAlpha: true)
            placeholderView.isHidden = true
            placeholderView.setAnimating(false)
        }

        let showFooter = !failed && (broken || isEmptyVisual)
        footerStack.isHidden = !showFooter
        footerReloadButton.isHidden = !isEmptyVisual
    }

    private func applyTheme(_ theme: Theme) {
        expandButton.tintColor = theme.uiMuted
        expandButton.backgroundColor = theme.uiCard
        expandButton.layer.borderColor = theme.uiHairline.resolvedColor(with: traitCollection).cgColor
        placeholderView.applyTheme(theme, dark: currentDark)
        failedView.backgroundColor = theme.uiCard
        failedView.layer.borderColor = theme.uiHairline.resolvedColor(with: traitCollection).cgColor
        failedReloadButton.tintColor = theme.uiAccentInk
        footerReloadButton.tintColor = theme.uiAccentInk
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let width = bounds.width
        guard width > 0 else { return }

        if !failedView.isHidden {
            failedView.frame = CGRect(x: 0, y: 0, width: width, height: Self.failedHeight)
            let stackSize = failedStack.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
            failedStack.frame = CGRect(
                x: (width - stackSize.width) / 2,
                y: (Self.failedHeight - stackSize.height) / 2,
                width: stackSize.width,
                height: stackSize.height
            )
            return
        }

        let pillWidth: CGFloat = 32
        expandButton.frame = CGRect(
            x: max(0, width - pillWidth),
            y: 0,
            width: pillWidth,
            height: Self.headerHeight
        )

        let webTop = Self.headerHeight + Self.headerSpacing
        let showFooter = !footerStack.isHidden
        let footerBlock = showFooter ? (Self.footerSpacing + Self.footerHeight) : 0
        let availableWebHeight = max(0, bounds.height - webTop - footerBlock - Self.bottomPadding)

        webContainer.frame = CGRect(x: 0, y: webTop, width: width, height: availableWebHeight)
        placeholderView.frame = webContainer.bounds
        if let webView = controller?.webView, webView.superview === webContainer {
            if webView.frame != webContainer.bounds {
                webView.frame = webContainer.bounds
            }
        }

        if showFooter {
            let footerY = webTop + availableWebHeight + Self.footerSpacing
            let fit = footerStack.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
            footerStack.frame = CGRect(
                x: 0,
                y: footerY,
                width: min(width, fit.width),
                height: Self.footerHeight
            )
        }
    }

    @objc private func expandTapped() {
        onExpand?()
    }

    @objc private func reloadTapped() {
        guard let controller else { return }
        zeroSettleTask?.cancel()
        zeroSettleTask = nil
        activeWebHeight = nil
        isEmptyVisual = false
        controller.reload(reaches: chat?.reaches)
        handleStateChange(notifyLayout: true)
    }
}

/// Draggable zoomable visual sheet using the same sandboxed `VisualPages`
/// handler, non-persistent data store, and navigation gate as inline cards.
struct ExpandedVisualSheet: View {
    let html: String
    let pages: VisualPages
    var onOpen: ((String) -> Void)?
    var onAsk: ((String) -> Void)?
    @Environment(Theme.self) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 17
    @State private var zoomed = false
    @State private var zoomTrigger = 0
    @State private var broken = false
    @State private var failed = false
    @State private var loads = 0

    var body: some View {
        NavigationStack {
            Group {
                if failed {
                    VStack(spacing: 12) {
                        Text("Can't show this visual").foregroundStyle(theme.muted)
                        Button("Reload", systemImage: "arrow.clockwise") {
                            failed = false
                            loads += 1
                        }
                        .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    VStack(spacing: 0) {
                        CardView(
                            html: html,
                            theme: theme.visual(dark: scheme == .dark, fontSize: fontSize, framed: false),
                            pages: pages,
                            interactive: true,
                            zoomScale: zoomed ? 1.5 : 1.0,
                            zoomTrigger: zoomTrigger,
                            onZoomChange: { isZoomed in
                                if zoomed != isZoomed {
                                    zoomed = isZoomed
                                }
                            },
                            onOpen: { url in
                                onOpen?(url)
                            },
                            onAsk: { prompt in
                                onAsk?(prompt)
                            }
                        ) { _ in
                        } broke: {
                            broken = true
                        } ended: {
                            failed = true
                        }
                        .id(loads)
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                        if broken {
                            Text("Part of this visual didn't load")
                                .font(.footnote)
                                .foregroundStyle(theme.muted)
                                .padding(.vertical, 8)
                        }
                    }
                }
            }
            .background(theme.page)
            .navigationTitle("Visual")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(zoomed ? "1×" : "1.5×") {
                        zoomed.toggle()
                        zoomTrigger += 1
                    }
                    .accessibilityLabel(zoomed ? "Reset zoom to 1×" : "Zoom in to 1.5×")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .fontWeight(.semibold)
                }
            }
        }
        .foregroundStyle(theme.ink)
    }
}

/// The card's web view. All cards keep nothing: their data store is in memory.
struct CardView: UIViewRepresentable {
    let html: String
    let theme: [String: Any]
    let pages: VisualPages
    /// Expanded viewer enables pinch-zoom and scrolling; inline cards stay fixed.
    var interactive = false
    var zoomScale: CGFloat = 1.0
    var zoomTrigger = 0
    var onZoomChange: ((Bool) -> Void)?
    var onOpen: ((String) -> Void)?
    var onAsk: ((String) -> Void)?
    let measured: (Double) -> Void
    let broke: () -> Void
    let ended: () -> Void

    private static let store = WKWebsiteDataStore.nonPersistent()

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let view = Self.made(context.coordinator)
        view.load(URLRequest(url: VisualPages.card))
        return view
    }

    /// The card's web view for `coordinator`, before it loads the card page.
    static func made(_ coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = Self.store
        configuration.dataDetectorTypes = []
        configuration.setURLSchemeHandler(coordinator.card.pages, forURLScheme: VisualPages.scheme)
        configuration.userContentController.add(Relay(coordinator), contentWorld: .page, name: "card")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        if coordinator.card.interactive {
            view.scrollView.isScrollEnabled = true
            view.scrollView.bounces = true
            view.scrollView.bouncesZoom = true
            view.scrollView.minimumZoomScale = 1.0
            view.scrollView.maximumZoomScale = 3.0
            view.scrollView.pinchGestureRecognizer?.addTarget(
                coordinator,
                action: #selector(Coordinator.pinchChanged(_:))
            )
        } else {
            view.scrollView.isScrollEnabled = false
        }
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.navigationDelegate = coordinator
        view.uiDelegate = coordinator
        coordinator.view = view
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.card = self
        context.coordinator.themed()
        if interactive {
            context.coordinator.applyZoom(zoomScale, trigger: zoomTrigger)
        }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.cancelLoadTimeout()
        view.configuration.userContentController.removeScriptMessageHandler(forName: "card", contentWorld: .page)
        view.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var card: CardView
        weak var view: WKWebView?
        /// The theme the visual has, as JSON: a new one goes to it.
        private var shown: Data?
        private var ready = false
        private var restarted = false
        private var lastZoomTrigger = 0
        private var receivedResult = false
        private var loadToken = 0
        private var loadTimeoutTask: Task<Void, Never>?

        init(_ card: CardView) {
            self.card = card
            self.lastZoomTrigger = card.zoomTrigger
        }

        func cancelLoadTimeout() {
            loadTimeoutTask?.cancel()
            loadTimeoutTask = nil
        }

        private func armLoadTimeout() {
            cancelLoadTimeout()
            let token = loadToken
            loadTimeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(4))
                guard let self, !Task.isCancelled, self.loadToken == token, !self.receivedResult else { return }
                self.loadTimeoutTask = nil
                self.ready = false
                self.card.ended()
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            receivedResult = false
            loadToken += 1
            if card.interactive {
                webView.scrollView.minimumZoomScale = 1.0
                webView.scrollView.maximumZoomScale = 3.0
            }
            shown = try? JSONSerialization.data(withJSONObject: card.theme)
            let token = loadToken
            armLoadTimeout()
            webView.callAsyncJavaScript("rufiCard.show(html, theme)", arguments: ["html": card.html, "theme": card.theme],
                                        in: nil, in: .page) { [weak self] result in
                guard case .failure = result else { return }
                Task { @MainActor [weak self] in
                    guard let self, self.loadToken == token, !self.receivedResult else { return }
                    self.cancelLoadTimeout()
                    self.ready = false
                    self.card.ended()
                }
            }
        }

        func applyZoom(_ scale: CGFloat, trigger: Int) {
            guard trigger != lastZoomTrigger, let view else { return }
            lastZoomTrigger = trigger
            view.scrollView.minimumZoomScale = 1.0
            view.scrollView.maximumZoomScale = 3.0
            view.scrollView.setZoomScale(scale, animated: true)
        }

        @objc func pinchChanged(_ gesture: UIPinchGestureRecognizer) {
            guard let view else { return }
            switch gesture.state {
            case .changed, .ended, .cancelled:
                card.onZoomChange?(view.scrollView.zoomScale > 1.05)
            default:
                break
            }
        }

        /// The theme changed (light or dark, the text size): the visual takes it.
        func themed() {
            guard ready, let view, let json = try? JSONSerialization.data(withJSONObject: card.theme), json != shown
            else { return }
            shown = json
            view.callAsyncJavaScript("rufiCard.theme(theme)", arguments: ["theme": card.theme], in: nil, in: .page,
                                     completionHandler: nil)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let frame = action.targetFrame else { return .cancel }
            return VisualCard.loads(action.request.url, mainFrame: frame.isMainFrame) ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            nil
        }

        /// The card's pages didn't come (Rufi out of reach, not kept yet):
        /// it can't show the visual.
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
            cancelLoadTimeout()
            ready = false
            card.ended()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            cancelLoadTimeout()
            ready = false
            card.ended()
        }

        /// WebKit ended the card's process (memory): it loads once more.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            cancelLoadTimeout()
            loadToken += 1
            ready = false
            if restarted {
                card.ended()
            } else {
                restarted = true
                webView.load(URLRequest(url: VisualPages.card))
            }
        }

        /// The card page's two messages, from the card page alone.
        func received(_ message: WKScriptMessage) {
            let from = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, from.protocol == VisualPages.scheme,
                  from.host == VisualPages.card.host(), from.port == 0,
                  let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            switch type {
            case "rufi-visual-height":
                receivedResult = true
                cancelLoadTimeout()
                card.measured((body["height"] as? NSNumber)?.doubleValue ?? 0)
            case "rufi-visual-broken":
                receivedResult = true
                cancelLoadTimeout()
                card.broke()
            case "rufi-open":
                if let url = body["url"] as? String, let validated = VisualAction.validateOpenURL(url) {
                    card.onOpen?(validated)
                }
            case "rufi-ask":
                if let prompt = body["prompt"] as? String, let sanitized = VisualAction.askPrompt(for: prompt) {
                    card.onAsk?(sanitized)
                }
            default: break
            }
        }
    }

    /// Holds the coordinator weakly: the web view keeps its handlers.
    private final class Relay: NSObject, WKScriptMessageHandler {
        weak var coordinator: Coordinator?

        init(_ coordinator: Coordinator) {
            self.coordinator = coordinator
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            coordinator?.received(message)
        }
    }
}

extension Theme {
    /// The theme a visual takes (ADR 0034): light or dark, the chat's text
    /// size, and the colours as CSS variables, as the Mac sends them.
    func visual(dark: Bool, fontSize: CGFloat, framed: Bool = true) -> [String: Any] {
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let hex = { (colour: UIColor) -> String in
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            colour.resolvedColor(with: traits).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
            let byte = { (value: CGFloat) in Int((min(1, max(0, value)) * 255).rounded()) }
            // iOS's text and line colours see through a little.
            return alpha < 1 ? String(format: "rgba(%d, %d, %d, %.2f)", byte(red), byte(green), byte(blue), alpha)
                : String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
        }
        let charts = Self.chartHex(dark: dark)
        var variables: [String: String] = [
            "--page": hex(uiPage), "--surface": hex(uiSurface), "--side": hex(uiSide),
            "--card-bg": hex(uiCard), "--line": hex(.separator), "--ink": hex(uiInk),
            "--muted": hex(uiMuted), "--accent": hex(uiAccent),
            "--accent-soft": hex(uiAccentSoft), "--accent-ink": hex(uiAccentInk),
            "--on-accent": hex(uiOnAccent), "--font-ui": "-apple-system, system-ui, sans-serif",
        ]
        for (index, colour) in charts.enumerated() {
            variables["--chart-\(index + 1)"] = colour
        }
        var payload: [String: Any] = [
            "scheme": dark ? "dark" : "light",
            "fontSize": "\(Int(fontSize.rounded()))px",
            "variables": variables,
        ]
        if framed {
            payload["framed"] = "ios"
        }
        return payload
    }
}
