import CryptoKit
import SwiftUI
import UIKit
import WebKit

/// A visual in a reply, rendered offscreen as a cached Retina snapshot so the
/// scrolling chat stays free of live `WKWebView`s. Tapping the snapshot or its
/// expand button opens the live interactive WebKit bottom sheet.
struct VisualCard: View {
    let html: String
    /// Its entry and place in the reply: where its height is kept.
    let key: String
    let chat: ChatModel
    @Environment(Theme.self) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.displayScale) private var displayScale
    @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 17

    @State private var width: CGFloat = VisualSnapshotter.shared.lastKnownWidth
    @State private var loaded: LoadedSnapshot?
    @State private var failed = false
    /// Goes up at Reload: clears cache and re-renders.
    @State private var loads = 0
    /// Live interactive visual bottom sheet.
    @State private var expanded = false

    private struct LoadedSnapshot {
        let cacheKey: String
        let result: VisualSnapshotResult
    }

    /// Its height until the visual says, and the most an inline snapshot takes.
    static let waiting = 160.0
    static let maxInlineSnapshotHeight = 2400.0
    static let tallest = maxInlineSnapshotHeight

    private struct RenderTaskID: Equatable {
        let cacheKey: String?
        let loads: Int
    }

    var body: some View {
        let resolvedWidth = width > 0 ? width : VisualSnapshotter.shared.lastKnownWidth
        let cacheKey = resolvedWidth > 0 ? VisualSnapshotter.cacheKey(
            html: html,
            width: resolvedWidth,
            colorScheme: scheme,
            dynamicTypeSize: dynamicTypeSize,
            displayScale: displayScale,
            pairing: chat.pairing
        ) : nil
        let memoryHit = cacheKey.flatMap { VisualSnapshotter.shared.cachedMemory(forKey: $0) }
        let activeResult: VisualSnapshotResult? = if let cacheKey {
            if let loaded, loaded.cacheKey == cacheKey {
                loaded.result
            } else {
                memoryHit
            }
        } else {
            nil
        }
        let rememberedHeight = chat.heights[key]
        let isEmptyVisual = activeResult != nil && activeResult?.image == nil && (activeResult?.height ?? 0) <= 0
        let canExpand = !failed && !isEmptyVisual && (activeResult?.image != nil || (rememberedHeight ?? 0) > 0)

        VStack(alignment: .leading, spacing: 4) {
            if failed {
                HStack(spacing: 8) {
                    Text("Can't show this visual").foregroundStyle(.secondary)
                    Button("Reload", systemImage: "arrow.clockwise") {
                        reload(cacheKey: cacheKey)
                    }
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity, minHeight: 64)
                .background(theme.card, in: .rect(cornerRadius: 16))
                .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
            } else {
                if !isEmptyVisual {
                    HStack {
                        Spacer()
                        if canExpand {
                            Button {
                                expanded = true
                            } label: {
                                Image(systemName: "arrow.up.left.and.arrow.down.right")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(theme.muted)
                                    .frame(width: 32, height: 24)
                                    .background(theme.card, in: .capsule)
                                    .overlay { Capsule().strokeBorder(theme.hairline, lineWidth: 0.75) }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Expand visual")
                        } else {
                            Color.clear.frame(width: 32, height: 24)
                        }
                    }
                }

                if let result = activeResult, let image = result.image {
                    let fixedHeight = result.height > 0 ? result.height : Double(image.size.height)
                    Button {
                        expanded = true
                    } label: {
                        Image(uiImage: image)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(maxWidth: .infinity)
                            .frame(height: fixedHeight)
                            .clipShape(.rect(cornerRadius: 16))
                            .clipped()
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Visual chart or diagram. Double-tap to expand.")
                } else if !isEmptyVisual {
                    let placeholderHeight = rememberedHeight.map { Self.height($0) } ?? Self.waiting
                    ZStack {
                        RoundedRectangle(cornerRadius: 16)
                            .fill(theme.card)
                        ProgressView()
                            .tint(theme.muted)
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: max(64, placeholderHeight))
                    .accessibilityLabel("Loading visual")
                }

                if activeResult?.broken == true || isEmptyVisual {
                    HStack(spacing: 8) {
                        Text("Part of this visual didn't load")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        if isEmptyVisual {
                            Button("Reload", systemImage: "arrow.clockwise") {
                                reload(cacheKey: cacheKey)
                            }
                            .font(.footnote)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { measured in
            guard measured > 0 else { return }
            if width != measured { width = measured }
            VisualSnapshotter.shared.recordWidth(measured)
        }
        .padding(.bottom, 8)
        .onChange(of: chat.reaches) { _, _ in
            if failed {
                loads += 1
            }
        }
        .task(id: RenderTaskID(cacheKey: cacheKey, loads: loads)) {
            guard let cacheKey, resolvedWidth > 0 else { return }
            if let memoryHit = VisualSnapshotter.shared.cachedMemory(forKey: cacheKey) {
                loaded = LoadedSnapshot(cacheKey: cacheKey, result: memoryHit)
                failed = false
                if let next = Self.resolvedHeight(said: memoryHit.height, current: nil, cached: chat.heights[key]),
                   next.persist {
                    chat.rememberHeight(next.height, for: key)
                }
                return
            }
            failed = false
            let visualTheme = theme.visual(dark: scheme == .dark, fontSize: fontSize, framed: true)
            do {
                let result = try await VisualSnapshotter.shared.snapshot(
                    html: html,
                    theme: visualTheme,
                    pages: chat.pages,
                    width: resolvedWidth,
                    colorScheme: scheme,
                    dynamicTypeSize: dynamicTypeSize,
                    displayScale: displayScale,
                    cache: chat.cache,
                    pairing: chat.pairing
                )
                guard !Task.isCancelled else { return }
                loaded = LoadedSnapshot(cacheKey: cacheKey, result: result)
                failed = false
                if let next = Self.resolvedHeight(said: result.height, current: nil, cached: chat.heights[key]),
                   next.persist {
                    chat.rememberHeight(next.height, for: key)
                }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                failed = true
            }
        }
        .sheet(isPresented: $expanded) {
            ExpandedVisualSheet(html: html, pages: chat.pages)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    private func reload(cacheKey: String?) {
        if let cacheKey {
            VisualSnapshotter.shared.invalidate(key: cacheKey, cache: chat.cache, pairing: chat.pairing)
        }
        loaded = nil
        failed = false
        loads += 1
    }

    /// The height a visual says, as the inline snapshot takes it: whole points, at most 2400.
    static func height(_ said: Double) -> Double {
        min(maxInlineSnapshotHeight, max(0, said.rounded(.up)))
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

/// Output of rendering one visual offscreen.
struct VisualSnapshotResult {
    let image: UIImage?
    let height: Double
    let broken: Bool
}

/// Shared offscreen WebKit snapshotter: reuses one hidden `WKWebView` with a
/// serial render queue, a pixel-bounded `NSCache`, and pairing-scoped PNG
/// caching via `ChatCache`.
@MainActor
final class VisualSnapshotter: NSObject, WKNavigationDelegate, WKUIDelegate {
    static let shared = VisualSnapshotter()

    enum SnapshotError: Error {
        case navigationFailed
        case timedOut
        case processTerminated
    }

    private final class CachedSnapshot: NSObject {
        let result: VisualSnapshotResult

        init(_ result: VisualSnapshotResult) {
            self.result = result
        }
    }

    private struct RenderJob {
        let cacheKey: String
        let html: String
        let theme: [String: Any]
        let pages: VisualPages
        let width: CGFloat
        let displayScale: CGFloat
        let cache: ChatCache?
        let pairing: Pairing?
        let cacheGeneration: Int?
        let generation: Int

        var waiterKey: WaiterKey {
            WaiterKey(generation: generation, cacheKey: cacheKey)
        }
    }

    private struct WaiterKey: Hashable {
        let generation: Int
        let cacheKey: String
    }

    private enum HeightEvent {
        case height(Double)
        case broken
        case failed
        case terminated
    }

    /// Forwards `rufi-visual://` requests to whichever `VisualPages` owns the active job.
    private final class SchemeProxy: NSObject, WKURLSchemeHandler {
        weak var current: VisualPages?
        private var owners: [ObjectIdentifier: VisualPages] = [:]

        func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
            guard let pages = current else {
                task.didFailWithError(URLError(.cancelled))
                return
            }
            owners[ObjectIdentifier(task)] = pages
            pages.webView(webView, start: task)
        }

        func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
            let id = ObjectIdentifier(task)
            let owner = owners.removeValue(forKey: id) ?? current
            owner?.webView(webView, stop: task)
        }

        func reset() {
            current = nil
            owners.removeAll()
        }
    }

    /// Holds the snapshotter weakly: the web view keeps its script message handlers.
    private final class MessageRelay: NSObject, WKScriptMessageHandler {
        weak var owner: VisualSnapshotter?

        init(_ owner: VisualSnapshotter) {
            self.owner = owner
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            owner?.received(message)
        }
    }

    private static let store = WKWebsiteDataStore.nonPersistent()
    private static let memoryBudgetBytes = 40 * 1024 * 1024
    private static let settleTimeout: Duration = .seconds(3)
    private static let navigationTimeout: Duration = .seconds(10)
    private static let captureTimeout: Duration = .seconds(3)

    private let memoryCache: NSCache<NSString, CachedSnapshot> = {
        let cache = NSCache<NSString, CachedSnapshot>()
        cache.totalCostLimit = VisualSnapshotter.memoryBudgetBytes
        cache.countLimit = 80
        return cache
    }()

    /// Last measured chat card width so remounted rows hit memory cache on frame 0.
    private(set) var lastKnownWidth: CGFloat = 0

    private let schemeProxy = SchemeProxy()
    private var webView: WKWebView?
    private var hostWindow: UIWindow?
    private var generation = 0
    private var queue: [RenderJob] = []
    private var waiters: [WaiterKey: [CheckedContinuation<VisualSnapshotResult, any Error>]] = [:]
    private var processing = false

    // Active render job callbacks.
    private var onNavFinish: ((Result<Void, any Error>) -> Void)?
    private var onCaptureAbort: ((any Error) -> Void)?
    private var eventContinuation: AsyncStream<HeightEvent>.Continuation?

    override init() {
        super.init()
    }

    func recordWidth(_ width: CGFloat) {
        guard width > 0 else { return }
        lastKnownWidth = width
    }

    /// Deterministic SHA-256 cache key scoped by visual HTML, rounded width,
    /// appearance, Dynamic Type size, display scale, and pairing identity.
    static func cacheKey(
        html: String,
        width: CGFloat,
        colorScheme: ColorScheme,
        dynamicTypeSize: DynamicTypeSize,
        displayScale: CGFloat = 3,
        pairing: Pairing? = nil
    ) -> String {
        let roundedWidthPt = Int(width.rounded())
        let colorSchemeRaw = colorScheme == .dark ? "dark" : "light"
        let dynamicTypeCategoryName = String(describing: dynamicTypeSize)
        let scaleKey = Int((displayScale * 100).rounded())
        let pairingScope = pairing.map { "\($0.app)|\($0.person.id)|\($0.folder)" } ?? "ephemeral"
        let raw = "v1\0\(pairingScope)\0\(roundedWidthPt)\0\(scaleKey)\0\(colorSchemeRaw)\0\(dynamicTypeCategoryName)\0\(html)"
        let digest = SHA256.hash(data: Data(raw.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// Synchronous O(1) memory cache lookup for zero-flash `LazyVStack` remounts.
    func cachedMemory(forKey key: String) -> VisualSnapshotResult? {
        memoryCache.object(forKey: key as NSString)?.result
    }

    /// Removes one key from memory and pairing-scoped disk cache (used by Reload).
    func invalidate(key: String, cache: ChatCache?, pairing: Pairing?) {
        memoryCache.removeObject(forKey: key as NSString)
        if let cache, let pairing {
            cache.removeSnapshot(forKey: key, for: pairing)
        }
    }

    /// Wipes all in-memory snapshots and cancels pending render waiters (called on unpair).
    func clearMemory() {
        generation += 1
        memoryCache.removeAllObjects()
        queue.removeAll()
        let pending = waiters
        waiters.removeAll()
        for group in pending.values {
            for continuation in group {
                continuation.resume(throwing: CancellationError())
            }
        }
        onNavFinish?(.failure(CancellationError()))
        onNavFinish = nil
        onCaptureAbort?(CancellationError())
        onCaptureAbort = nil
        eventContinuation?.yield(.failed)
        eventContinuation?.finish()
        eventContinuation = nil
        tearDownWebView()
        schemeProxy.reset()
        hostWindow?.isHidden = true
    }

    /// Returns a Retina snapshot from memory cache, pairing-scoped disk cache, or
    /// the serial offscreen `WKWebView` renderer.
    func snapshot(
        html: String,
        theme: [String: Any],
        pages: VisualPages,
        width: CGFloat,
        colorScheme: ColorScheme,
        dynamicTypeSize: DynamicTypeSize,
        displayScale: CGFloat,
        cache: ChatCache?,
        pairing: Pairing?
    ) async throws -> VisualSnapshotResult {
        let key = Self.cacheKey(
            html: html,
            width: width,
            colorScheme: colorScheme,
            dynamicTypeSize: dynamicTypeSize,
            displayScale: displayScale,
            pairing: pairing
        )
        let run = generation

        // 1. Memory cache hit (0ms).
        if let hit = cachedMemory(forKey: key) {
            return hit
        }

        // 2. Pairing-scoped disk cache hit (decoded off the main actor).
        if let cache, let pairing {
            let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
                guard let data = cache.loadSnapshotData(forKey: key, for: pairing) else { return nil }
                return UIImage(data: data, scale: max(1, displayScale))
            }.value
            guard generation == run else { throw CancellationError() }
            if let decoded {
                let result = VisualSnapshotResult(image: decoded, height: Double(decoded.size.height), broken: false)
                storeInMemory(result, forKey: key)
                return result
            }
        }

        // 3. Offscreen WebKit render (coalesced per generation + cache key, serialized across queue).
        let job = RenderJob(
            cacheKey: key,
            html: html,
            theme: theme,
            pages: pages,
            width: width,
            displayScale: max(1, displayScale),
            cache: cache,
            pairing: pairing,
            cacheGeneration: cache?.currentSnapshotGeneration(),
            generation: run
        )
        return try await enqueue(job)
    }

    private func enqueue(_ job: RenderJob) async throws -> VisualSnapshotResult {
        try await withCheckedThrowingContinuation { continuation in
            let waiterKey = job.waiterKey
            if waiters[waiterKey] != nil {
                waiters[waiterKey]?.append(continuation)
            } else {
                waiters[waiterKey] = [continuation]
                queue.append(job)
            }
            if !processing {
                processing = true
                Task { [weak self] in
                    await self?.drainQueue()
                }
            }
        }
    }

    private func drainQueue() async {
        while !queue.isEmpty {
            let job = queue.removeFirst()
            let waiterKey = job.waiterKey
            guard job.generation == generation else {
                resumeWaiters(for: waiterKey, with: .failure(CancellationError()))
                continue
            }
            if let hit = cachedMemory(forKey: job.cacheKey) {
                resumeWaiters(for: waiterKey, with: .success(hit))
                continue
            }
            do {
                let result = try await renderWithRetry(job)
                guard job.generation == generation else {
                    resumeWaiters(for: waiterKey, with: .failure(CancellationError()))
                    continue
                }
                storeInMemory(result, forKey: job.cacheKey)
                if !result.broken, let image = result.image, let cache = job.cache, let pairing = job.pairing {
                    let key = job.cacheKey
                    let expectedGeneration = job.cacheGeneration
                    Task.detached(priority: .utility) {
                        if let png = image.pngData() {
                            cache.saveSnapshotData(
                                png,
                                forKey: key,
                                for: pairing,
                                expectedGeneration: expectedGeneration
                            )
                        }
                    }
                }
                resumeWaiters(for: waiterKey, with: .success(result))
            } catch {
                resumeWaiters(for: waiterKey, with: .failure(error))
            }
        }
        schemeProxy.reset()
        hostWindow?.isHidden = true
        processing = false
    }

    private func resumeWaiters(for key: WaiterKey, with result: Result<VisualSnapshotResult, any Error>) {
        guard let list = waiters.removeValue(forKey: key) else { return }
        for continuation in list {
            continuation.resume(with: result)
        }
    }

    private func storeInMemory(_ result: VisualSnapshotResult, forKey key: String) {
        let cost: Int = if let image = result.image {
            max(1, Int(image.size.width * image.scale * image.size.height * image.scale * 4))
        } else {
            1
        }
        memoryCache.setObject(CachedSnapshot(result), forKey: key as NSString, cost: cost)
    }

    private func renderWithRetry(_ job: RenderJob) async throws -> VisualSnapshotResult {
        do {
            return try await renderOnce(job)
        } catch SnapshotError.processTerminated {
            tearDownWebView()
            guard job.generation == generation else { throw CancellationError() }
            return try await renderOnce(job)
        }
    }

    private func renderOnce(_ job: RenderJob) async throws -> VisualSnapshotResult {
        let view = ensureWebView()
        resizeHost(width: job.width, height: 100, webView: view)
        schemeProxy.current = job.pages
        defer { schemeProxy.reset() }

        // 1. Load visual-card.html cleanly (resets iframe listener for each visual).
        try await loadCardPage(in: view)
        guard job.generation == generation else { throw CancellationError() }

        // 2. Inject visual HTML and theme with `framed: "ios"`, then await settled height.
        let (stream, continuation) = AsyncStream<HeightEvent>.makeStream()
        eventContinuation = continuation
        defer {
            eventContinuation?.finish()
            eventContinuation = nil
        }

        _ = try? await view.callAsyncJavaScript(
            "rufiCard.show(html, theme)",
            arguments: ["html": job.html, "theme": job.theme],
            in: nil,
            contentWorld: .page
        )

        var latestHeight: Double?
        var broken = false
        var failedNav = false
        var terminated = false
        var settleTask: Task<Void, Never>?

        let deadlineTask = Task { [weak self] in
            try? await Task.sleep(for: Self.settleTimeout)
            guard !Task.isCancelled else { return }
            self?.eventContinuation?.finish()
        }
        defer {
            deadlineTask.cancel()
            settleTask?.cancel()
        }

        for await event in stream {
            switch event {
            case let .height(h):
                latestHeight = h
                settleTask?.cancel()
                let quiet: Duration = h > 0 ? .milliseconds(120) : .milliseconds(250)
                settleTask = Task { [weak self] in
                    try? await Task.sleep(for: quiet)
                    guard !Task.isCancelled else { return }
                    self?.eventContinuation?.finish()
                }
            case .broken:
                broken = true
            case .failed:
                failedNav = true
                continuation.finish()
            case .terminated:
                terminated = true
                continuation.finish()
            }
        }

        guard job.generation == generation else { throw CancellationError() }
        if terminated { throw SnapshotError.processTerminated }
        if failedNav { throw SnapshotError.navigationFailed }
        guard let measured = latestHeight else { throw SnapshotError.timedOut }

        let finalHeight = VisualCard.height(measured)
        if finalHeight <= 0 {
            return VisualSnapshotResult(image: nil, height: 0, broken: broken)
        }

        // 3. Resize offscreen WebView to full clamped height and capture with a hard deadline
        // so background suspension or a stalled WebKit process never blocks the serial queue.
        resizeHost(width: job.width, height: finalHeight, webView: view)
        do {
            let image = try await settleAndCapture(in: view, width: job.width, height: finalHeight)
            guard job.generation == generation else { throw CancellationError() }
            return VisualSnapshotResult(image: image, height: finalHeight, broken: broken)
        } catch {
            tearDownWebView()
            throw error
        }
    }

    private func settleAndCapture(in view: WKWebView, width: CGFloat, height: CGFloat) async throws -> UIImage {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UIImage, any Error>) in
            var settled = false
            let finish: (Result<UIImage, any Error>) -> Void = { [weak self] result in
                guard !settled else { return }
                settled = true
                self?.onCaptureAbort = nil
                continuation.resume(with: result)
            }
            let timeout = Task {
                try? await Task.sleep(for: Self.captureTimeout)
                guard !Task.isCancelled else { return }
                finish(.failure(SnapshotError.timedOut))
            }
            onCaptureAbort = { error in
                timeout.cancel()
                finish(.failure(error))
            }
            Task { @MainActor in
                view.layoutIfNeeded()
                _ = try? await view.callAsyncJavaScript(
                    "await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
                    arguments: [:],
                    in: nil,
                    contentWorld: .page
                )
                guard !settled else { return }
                let config = WKSnapshotConfiguration()
                config.rect = CGRect(x: 0, y: 0, width: width, height: height)
                config.snapshotWidth = NSNumber(value: Double(width))
                config.afterScreenUpdates = true
                do {
                    let image = try await view.takeSnapshot(configuration: config)
                    timeout.cancel()
                    finish(.success(image))
                } catch {
                    timeout.cancel()
                    finish(.failure(error))
                }
            }
        }
    }

    private func loadCardPage(in view: WKWebView) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            var settled = false
            let finish: (Result<Void, any Error>) -> Void = { [weak self] result in
                guard !settled else { return }
                settled = true
                self?.onNavFinish = nil
                continuation.resume(with: result)
            }
            let timeout = Task {
                try? await Task.sleep(for: Self.navigationTimeout)
                guard !Task.isCancelled else { return }
                finish(.failure(SnapshotError.timedOut))
            }
            onNavFinish = { result in
                timeout.cancel()
                finish(result)
            }
            view.stopLoading()
            view.load(URLRequest(url: VisualPages.card))
        }
    }

    private func ensureWebView() -> WKWebView {
        if let webView { return webView }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = Self.store
        configuration.dataDetectorTypes = []
        configuration.setURLSchemeHandler(schemeProxy, forURLScheme: VisualPages.scheme)
        configuration.userContentController.add(MessageRelay(self), contentWorld: .page, name: "card")
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 358, height: 100), configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.navigationDelegate = self
        view.uiDelegate = self
        self.webView = view
        return view
    }

    private func tearDownWebView() {
        if let webView {
            webView.configuration.userContentController.removeScriptMessageHandler(forName: "card", contentWorld: .page)
            webView.stopLoading()
            webView.removeFromSuperview()
        }
        webView = nil
        schemeProxy.reset()
    }

    private func resizeHost(width: CGFloat, height: CGFloat, webView: WKWebView) {
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        if hostWindow == nil,
           let scene = UIApplication.shared.connectedScenes
               .compactMap({ $0 as? UIWindowScene })
               .first(where: { $0.activationState == .foregroundActive })
               ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            let window = UIWindow(windowScene: scene)
            window.windowLevel = UIWindow.Level(rawValue: -1000)
            window.backgroundColor = .clear
            window.isUserInteractionEnabled = false
            window.accessibilityElementsHidden = true
            hostWindow = window
        }
        if let hostWindow {
            if webView.superview !== hostWindow {
                hostWindow.addSubview(webView)
            }
            hostWindow.frame = bounds
            webView.frame = bounds
            hostWindow.isHidden = false
        } else {
            webView.frame = bounds
        }
        webView.layoutIfNeeded()
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        onNavFinish?(.success(()))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        onNavFinish?(.failure(SnapshotError.navigationFailed))
        eventContinuation?.yield(.failed)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        onNavFinish?(.failure(SnapshotError.navigationFailed))
        eventContinuation?.yield(.failed)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        onNavFinish?(.failure(SnapshotError.processTerminated))
        eventContinuation?.yield(.terminated)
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

    private func received(_ message: WKScriptMessage) {
        let from = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, from.protocol == VisualPages.scheme,
              from.host == VisualPages.card.host(), from.port == 0,
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "rufi-visual-height":
            eventContinuation?.yield(.height((body["height"] as? NSNumber)?.doubleValue ?? 0))
        case "rufi-visual-broken":
            eventContinuation?.yield(.broken)
        default:
            break
        }
    }
}

/// Draggable zoomable visual sheet using the same sandboxed `VisualPages`
/// handler, non-persistent data store, and navigation gate as inline cards.
private struct ExpandedVisualSheet: View {
    let html: String
    let pages: VisualPages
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

        init(_ card: CardView) {
            self.card = card
            self.lastZoomTrigger = card.zoomTrigger
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            if card.interactive {
                webView.scrollView.minimumZoomScale = 1.0
                webView.scrollView.maximumZoomScale = 3.0
            }
            shown = try? JSONSerialization.data(withJSONObject: card.theme)
            webView.callAsyncJavaScript("rufiCard.show(html, theme)", arguments: ["html": card.html, "theme": card.theme],
                                        in: nil, in: .page, completionHandler: nil)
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
            ready = false
            card.ended()
        }

        /// WebKit ended the card's process (memory): it loads once more.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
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
            case "rufi-visual-height": card.measured((body["height"] as? NSNumber)?.doubleValue ?? 0)
            case "rufi-visual-broken": card.broke()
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
            "--page": hex(UIColor(page)), "--surface": hex(UIColor(surface)), "--side": hex(UIColor(side)),
            "--card-bg": hex(UIColor(card)), "--line": hex(.separator), "--ink": hex(UIColor(ink)),
            "--muted": hex(UIColor(muted)), "--accent": hex(UIColor(accent)),
            "--accent-soft": hex(UIColor(accentSoft)), "--accent-ink": hex(UIColor(accentInk)),
            "--on-accent": hex(UIColor(onAccent)), "--font-ui": "-apple-system, system-ui, sans-serif",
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
