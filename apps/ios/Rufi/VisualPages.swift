import Foundation
import WebKit

/// The two pages a reply's visual draws in (ADR 0034), the door's card page
/// and the visual's own, kept for the pairing's chat in this app run. Each is
/// fetched from the door once, when a card first needs it, and kept with
/// its headers, its policy among them; a page that didn't come is asked for
/// again by the next card. A card's web view loads them from here, on
/// Rufi's own scheme, as the door served them: so a reply's visual draws
/// without asking the Mac again, and while it can't be reached.
final class VisualPages: NSObject, WKURLSchemeHandler {
    /// A page as the door served it.
    nonisolated struct Page: Codable, Equatable, Sendable {
        let headers: [String: String]
        let body: Data
    }

    static let scheme = "rufi-visual"
    /// The card page; the frame it holds is at its own path, beside it.
    static let card = URL(string: "\(scheme)://card/visual-card.html")!
    static let frame = URL(string: "\(scheme)://card/visual-frame.html")!

    /// When true, prefer an already-cached disk copy immediately instead of
    /// waiting on a dead network fetch.
    var preferDisk: () -> Bool = { false }

    private let fetch: (String) async throws -> Page
    private let cache: ChatCache?
    private let pairing: Pairing?
    private var kept: [String: Task<Page, any Error>] = [:]
    /// Paths served from disk fallback rather than a live fetch in this session.
    private var fallbacks: Set<String> = []
    /// Whether the served `visual-card.html` wrapper supports tokenized in-place iframe replacement.
    private(set) var cardSupportsTokenizedReplacement = false
    /// Incremented on invalidation so in-flight fetches never write after clear.
    private var generation = 0
    private var ended = false
    /// The web view's requests not answered yet and not stopped.
    private var waiting: Set<ObjectIdentifier> = []

    /// Pages that `fetch` gives, by their path on the door; when `cache` and
    /// `pairing` are set, each fetched page is kept scoped to `pairing` so
    /// visuals still draw offline.
    init(cache: ChatCache? = nil, pairing: Pairing? = nil, fetch: @escaping (String) async throws -> Page) {
        self.cache = cache
        self.pairing = pairing
        self.fetch = fetch
    }

    convenience init(door: Door, cache: ChatCache? = nil, pairing: Pairing? = nil) {
        self.init(cache: cache, pairing: pairing) { try await door.page($0) }
    }

    /// Ends this pairing's page fetches: cancels in-flight fetches and ensures
    /// none that finishes late writes to disk or populates `kept`.
    func invalidate() {
        generation += 1
        ended = true
        for task in kept.values { task.cancel() }
        kept.removeAll()
        fallbacks.removeAll()
        cardSupportsTokenizedReplacement = false
    }

    /// Drops disk-fallback entries so the next visual load fetches fresh pages
    /// from the Mac once reconnected.
    func resetFallbacks() {
        for path in fallbacks {
            kept[path] = nil
            if path == Self.card.path() {
                cardSupportsTokenizedReplacement = false
            }
        }
        fallbacks.removeAll()
    }

    private func inspectCapabilities(_ page: Page, for path: String) {
        guard path == Self.card.path() else { return }
        let html = String(decoding: page.body, as: UTF8.self)
        cardSupportsTokenizedReplacement = html.contains("frame.replaceWith(") && html.contains("payload.token")
    }

    /// Pre-fetches the card and frame pages once so the first visual in chat
    /// draws immediately without a blank network wait.
    @discardableResult
    func warm() async -> Bool {
        guard !ended else { return false }
        async let card: Page? = try? await page(Self.card.path())
        async let frame: Page? = try? await page(Self.frame.path())
        let (loadedCard, loadedFrame) = await (card, frame)
        return loadedCard != nil && loadedFrame != nil
    }

    /// The page at `path`: the one kept, or the door's (kept on disk too),
    /// falling back to disk while Rufi can't be reached. Cards asking at once
    /// share one fetch.
    func page(_ path: String) async throws -> Page {
        guard !ended else { throw CancellationError() }
        if let task = kept[path] {
            return try await task.value
        }
        if preferDisk(), let cached = load(for: path) {
            fallbacks.insert(path)
            inspectCapabilities(cached, for: path)
            let task = Task<Page, any Error> { cached }
            kept[path] = task
            return cached
        }
        let run = generation
        let task = Task {
            do {
                let page = try await fetch(path)
                guard !ended, generation == run, !Task.isCancelled else { throw CancellationError() }
                save(page, for: path)
                inspectCapabilities(page, for: path)
                return page
            } catch {
                guard !ended, generation == run, !Task.isCancelled else { throw CancellationError() }
                if (error as? Door.Problem) == .unreachable, let cached = load(for: path) {
                    fallbacks.insert(path)
                    inspectCapabilities(cached, for: path)
                    return cached
                }
                throw error
            }
        }
        kept[path] = task
        do {
            return try await task.value
        } catch {
            if kept[path] == task { kept[path] = nil }
            throw error
        }
    }

    private func cacheName(for path: String) -> String? {
        path == Self.card.path() ? "visual-card.html.json"
            : path == Self.frame.path() ? "visual-frame.html.json"
            : nil
    }

    private func save(_ page: Page, for path: String) {
        guard let cache, let pairing, let name = cacheName(for: path) else { return }
        cache.saveVisual(page, named: name, for: pairing)
    }

    private func load(for path: String) -> Page? {
        guard let cache, let pairing, let name = cacheName(for: path) else { return nil }
        return cache.loadVisual(named: name, for: pairing)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        waiting.insert(id)
        Task {
            // Only the two pages: the card's and, in its frame, the visual's.
            guard let url = task.request.url, url == Self.card || url == Self.frame else {
                guard waiting.remove(id) != nil else { return }
                task.didFailWithError(URLError(.fileDoesNotExist))
                return
            }
            do {
                let page = try await page(url.path())
                guard waiting.remove(id) != nil else { return }
                task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                headerFields: page.headers)!)
                task.didReceive(page.body)
                task.didFinish()
            } catch {
                guard waiting.remove(id) != nil else { return }
                task.didFailWithError(error)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        waiting.remove(ObjectIdentifier(task))
    }
}
