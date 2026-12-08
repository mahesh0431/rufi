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

    private let fetch: (String) async throws -> Page
    private let cacheFolder: URL?
    private var kept: [String: Task<Page, any Error>] = [:]
    /// The web view's requests not answered yet and not stopped.
    private var waiting: Set<ObjectIdentifier> = []

    /// Pages that `fetch` gives, by their path on the door; when `cacheFolder`
    /// is set, each fetched page is kept there so visuals still draw offline.
    init(cacheFolder: URL? = nil, fetch: @escaping (String) async throws -> Page) {
        self.cacheFolder = cacheFolder
        self.fetch = fetch
    }

    convenience init(door: Door, cacheFolder: URL? = nil) {
        self.init(cacheFolder: cacheFolder) { try await door.page($0) }
    }

    /// The page at `path`: the one kept, or the door's (kept on disk too),
    /// falling back to disk while Rufi can't be reached. Cards asking at once
    /// share one fetch.
    func page(_ path: String) async throws -> Page {
        let task = kept[path] ?? Task {
            do {
                let page = try await fetch(path)
                save(page, for: path)
                return page
            } catch {
                if let cached = load(for: path) { return cached }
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

    private func file(for path: String) -> URL? {
        guard let cacheFolder else { return nil }
        let name = path == Self.card.path() ? "visual-card.html.json"
            : path == Self.frame.path() ? "visual-frame.html.json"
            : nil
        return name.map { cacheFolder.appending(path: $0) }
    }

    private func save(_ page: Page, for path: String) {
        guard let file = file(for: path), let data = try? JSONEncoder().encode(page) else { return }
        try? ChatCache.write(data, to: file)
    }

    private func load(for path: String) -> Page? {
        guard let file = file(for: path), let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(Page.self, from: data)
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
