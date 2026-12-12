import Foundation
import Network
import SwiftUI
import Synchronization
import Testing
import UIKit
import WebKit
@testable import Rufi

/// A visual drawn from the pages the chat keeps (VisualPages), in the
/// card's real web view: WebKit enforces the visual's policy from the kept
/// headers alone, and a card loads only the two kept pages.
@MainActor
@Suite(.serialized)
struct VisualPagesTests {
    /// The door's two pages as it serves them (ios-fixtures.test.ts).
    private static func served() throws -> [String: VisualPages.Page] {
        struct Served: Decodable {
            let headers: [String: String]
            let body: String
        }
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/visual-pages.json")
        let pages = try JSONDecoder().decode([String: Served].self, from: Data(contentsOf: file))
        return pages.mapValues { VisualPages.Page(headers: $0.headers, body: Data($0.body.utf8)) }
    }

    private static func pages() throws -> VisualPages {
        let pages = try served()
        return VisualPages { path in
            guard let page = pages[path] else { throw URLError(.fileDoesNotExist) }
            return page
        }
    }

    @Test func theVisualsPolicyHoldsFromTheKeptHeadersAlone() async throws {
        let outside = try await Outside()
        let card = try await Card(pages: Self.pages())
        try await card.until("its height") { card.heights.last == 120 }

        // An opaque origin: nothing of the card page, cookies or storage.
        // WebKit refuses the cookie on a card's first load, and on later
        // ones reads none; either way the one it set never comes back.
        let reach = try #require(try await card.inFrame(Card.reach) as? [String: String])
        #expect(reach.filter { $0.key != "cookie" } == ["origin": "null", "parent": "refused", "storage": "refused"])
        #expect(["refused", ""].contains(reach["cookie"]))
        let said = try await card.probe(Probe.allCases, outside: outside, own: Self.ownHash())
        #expect(said == ["ran": "no", "handler": "no"])
        #expect(outside.reached == Outside.Reached(connections: 0, paths: []))
    }

    /// The hash of the visual page's own script, which its policy allows.
    private static func ownHash() throws -> String {
        let policy = try #require(try served()["/visual-frame.html"]?.headers["content-security-policy"])
        let hash = try #require(policy.firstMatch(of: /'(sha256-[^']+)'/))
        return String(hash.1)
    }

    @Test func aCardLoadsOnlyTheTwoKeptPages() {
        let at = { (text: String) in URL(string: text) }
        #expect(VisualCard.loads(at("rufi-visual://card/visual-card.html"), mainFrame: true))
        #expect(VisualCard.loads(at("rufi-visual://card/visual-frame.html"), mainFrame: false))
        #expect(VisualCard.loads(at("about:blank"), mainFrame: false))
        #expect(!VisualCard.loads(at("rufi-visual://card/visual-frame.html"), mainFrame: true))
        #expect(!VisualCard.loads(at("rufi-visual://card/visual-frame.html?hba1c=6.4"), mainFrame: false))
        #expect(!VisualCard.loads(at("rufi-visual://elsewhere/visual-frame.html"), mainFrame: false))
        #expect(!VisualCard.loads(at("https://mac.tailnet.test/visual-frame.html"), mainFrame: false))
        #expect(!VisualCard.loads(at("data:text/html,hi"), mainFrame: false))
    }

    @Test func interactiveCardEnablesZoomWhileInlineCardStaysFixed() throws {
        let pages = try Self.pages()
        let inlineCard = CardView(html: "<p>Inline</p>", theme: Card.light, pages: pages) { _ in } broke: {} ended: {}
        let inlineView = CardView.made(inlineCard.makeCoordinator())
        #expect(!inlineView.scrollView.isScrollEnabled)

        let expandedCard = CardView(html: "<p>Expanded</p>", theme: Card.light, pages: pages, interactive: true) { _ in } broke: {} ended: {}
        let expandedView = CardView.made(expandedCard.makeCoordinator())
        #expect(expandedView.scrollView.isScrollEnabled)
        #expect(expandedView.scrollView.minimumZoomScale == 1.0)
        #expect(expandedView.scrollView.maximumZoomScale == 3.0)
    }

    @Test func iosFramedThemeSuppressesRufiCardBorderRadiusAndInnerScroll() async throws {
        let html = #"<div id="card" class="rufi-card" style="height:1000px">Single layer</div>"#
        let framedTheme: [String: Any] = [
            "scheme": "light",
            "fontSize": "17px",
            "framed": "ios",
            "variables": ["--ink": "#2e2e32", "--muted": "#6c6c75", "--line": "#e5e7eb"],
        ]
        let card = try await Card(pages: Self.pages(), html: html, theme: framedTheme)
        try await card.until("its height") { !card.heights.isEmpty }
        let style = try #require(try await card.inFrame("""
            const el = document.getElementById("card");
            const cs = getComputedStyle(el);
            return {
                framed: document.documentElement.dataset.framed ?? "",
                borderWidth: cs.borderTopWidth,
                radius: cs.borderTopLeftRadius,
                htmlOverflow: getComputedStyle(document.documentElement).overflow,
                bodyOverflow: getComputedStyle(document.body).overflow
            };
            """) as? [String: String])
        #expect(style["framed"] == "ios")
        #expect(style["borderWidth"] == "0px")
        #expect(style["radius"] == "0px")
        #expect(style["htmlOverflow"] == "hidden")
        #expect(style["bodyOverflow"] == "hidden")
        #expect((card.heights.last ?? 0) >= 1000)
        #expect(VisualCard.height(card.heights.last ?? 0) == (card.heights.last ?? 0).rounded(.up))
        #expect(VisualCard.height(3000) == VisualCard.maxInlineSnapshotHeight)
        #expect(VisualCard.maxInlineSnapshotHeight == 2400)
    }

    @Test func snapshotCacheKeyIsolatesInputsAndClampsUpTo2400Pt() {
        let asha = ChatTests.pairing(person: "asha")
        let ravi = ChatTests.pairing(person: "ravi")

        let base = VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 358.2, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        )
        let sameRoundedWidth = VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 358.4, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        )
        #expect(base == sameRoundedWidth)

        // Changing HTML, width, color scheme, Dynamic Type, scale, or pairing produces a distinct key.
        #expect(base != VisualSnapshotter.cacheKey(
            html: "<div>updated</div>", width: 358, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        ))
        #expect(base != VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 390, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        ))
        #expect(base != VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 358, colorScheme: .dark,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        ))
        #expect(base != VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 358, colorScheme: .light,
            dynamicTypeSize: .xxLarge, displayScale: 3, pairing: asha
        ))
        #expect(base != VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 358, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 2, pairing: asha
        ))
        #expect(base != VisualSnapshotter.cacheKey(
            html: "<div>chart</div>", width: 358, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: ravi
        ))

        // Height clamps cleanly up to 2400pt without the old 800pt cutoff.
        #expect(VisualCard.height(1200) == 1200)
        #expect(VisualCard.height(2400) == 2400)
        #expect(VisualCard.height(2800) == 2400)
    }

    @Test func snapshotDiskCacheIsolatesPairingsAndWipesOnClear() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-snap-cache-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = ChatTests.pairing(person: "asha")
        let ravi = ChatTests.pairing(person: "ravi")
        let key = VisualSnapshotter.cacheKey(
            html: "<p>Asha chart</p>", width: 358, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        )
        let bytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

        cache.saveSnapshotData(bytes, forKey: key, for: asha)
        #expect(cache.loadSnapshotData(forKey: key, for: asha) == bytes)

        // Reading as another pairing is strictly read-only: returns nil without mutating Asha's disk scope.
        #expect(cache.loadSnapshotData(forKey: key, for: ravi) == nil)
        #expect(cache.loadSnapshotData(forKey: key, for: asha) == bytes)

        // Writing for the new pairing prunes foreign pairing scopes.
        let raviKey = VisualSnapshotter.cacheKey(
            html: "<p>Ravi chart</p>", width: 358, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: ravi
        )
        cache.saveSnapshotData(bytes, forKey: raviKey, for: ravi)
        #expect(cache.loadSnapshotData(forKey: raviKey, for: ravi) == bytes)
        #expect(cache.loadSnapshotData(forKey: key, for: asha) == nil)

        // A late detached write whose generation predates `clear()` never resurrects data or deletes new data.
        let beforeClear = cache.currentSnapshotGeneration()
        cache.clear()
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(cache.saveSnapshotData(bytes, forKey: raviKey, for: ravi, expectedGeneration: beforeClear) == false)
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(cache.loadSnapshotData(forKey: raviKey, for: ravi) == nil)

        // Bounded LRU disk eviction removes oldest snapshots once count cap is exceeded.
        let afterClear = cache.currentSnapshotGeneration()
        for i in 0..<4 {
            #expect(cache.saveSnapshotData(
                Data(repeating: UInt8(i), count: 16),
                forKey: "snap-\(i)",
                for: asha,
                expectedGeneration: afterClear,
                maxCount: 2,
                maxBytes: 1024
            ))
            Thread.sleep(forTimeInterval: 0.01)
        }
        #expect(cache.loadSnapshotData(forKey: "snap-0", for: asha) == nil)
        #expect(cache.loadSnapshotData(forKey: "snap-1", for: asha) == nil)
        #expect(cache.loadSnapshotData(forKey: "snap-2", for: asha) != nil)
        #expect(cache.loadSnapshotData(forKey: "snap-3", for: asha) != nil)
    }

    @Test func offscreenSnapshotterCapturesRetinaImageAndClearsMemoryOnUnpair() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-snap-render-\(UUID())")
        defer {
            VisualSnapshotter.shared.clearMemory()
            try? FileManager.default.removeItem(at: folder)
        }
        let cache = ChatCache(folder: folder)
        let asha = ChatTests.pairing(person: "asha")
        let html = #"<div class="rufi-card" style="height:220px">Scorecard</div>"#
        let theme: [String: Any] = [
            "scheme": "light",
            "fontSize": "17px",
            "framed": "ios",
            "variables": ["--ink": "#2e2e32", "--card-bg": "#ffffff", "--line": "#e5e7eb"],
        ]
        let pages = try Self.pages()
        let result = try await VisualSnapshotter.shared.snapshot(
            html: html,
            theme: theme,
            pages: pages,
            width: 358,
            colorScheme: .light,
            dynamicTypeSize: .large,
            displayScale: 3,
            cache: cache,
            pairing: asha
        )
        let image = try #require(result.image)
        #expect(result.height >= 220)
        #expect(!result.broken)
        #expect(image.size.width > 300)
        #expect(image.size.height >= 220)

        let key = VisualSnapshotter.cacheKey(
            html: html, width: 358, colorScheme: .light,
            dynamicTypeSize: .large, displayScale: 3, pairing: asha
        )
        #expect(VisualSnapshotter.shared.cachedMemory(forKey: key)?.image != nil)

        VisualSnapshotter.shared.clearMemory()
        #expect(VisualSnapshotter.shared.cachedMemory(forKey: key) == nil)
    }

    @Test func resolvedHeightGuardsAgainstCachedZeroCollapseAndSubPointJitter() throws {
        // First measurement adopts and persists positive heights.
        let first = try #require(VisualCard.resolvedHeight(said: 420, current: nil, cached: nil))
        #expect(first.height == 420)
        #expect(first.persist == true)

        // Transient 0 while remounting a cached card (before first settled paint) is ignored.
        #expect(VisualCard.resolvedHeight(said: 0, current: nil, cached: 420) == nil)
        // Once mounted, a settled 0 (e.g. dark:hidden empty visual) surfaces the warning without overwriting cache.
        let settledEmpty = try #require(VisualCard.resolvedHeight(said: 0, current: 420, cached: 420))
        #expect(settledEmpty.height == 0)
        #expect(settledEmpty.persist == false)

        // <= 1pt jitter keeps the existing stable baseline and avoids redundant cache writes.
        let jitter = try #require(VisualCard.resolvedHeight(said: 420.4, current: nil, cached: 420))
        #expect(jitter.height == 420)
        #expect(jitter.persist == false)

        // Meaningful layout change (> 1pt) updates and persists.
        let resized = try #require(VisualCard.resolvedHeight(said: 460, current: 420, cached: 420))
        #expect(resized.height == 460)
        #expect(resized.persist == true)

        // Genuinely empty uncached visual reports 0 without persisting 0 into the cache.
        let empty = try #require(VisualCard.resolvedHeight(said: 0, current: nil, cached: nil))
        #expect(empty.height == 0)
        #expect(empty.persist == false)
    }

    @Test func offlineFallbackServesCachedPagesWhenFetchIsUnreachable() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-cache-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = ChatTests.pairing()
        let served = try Self.served()

        let online = VisualPages(cache: cache, pairing: asha) { path in
            guard let page = served[path] else { throw URLError(.fileDoesNotExist) }
            return page
        }
        let card = try await online.page("/visual-card.html")
        let frame = try await online.page("/visual-frame.html")

        // Offline fallback serves exact cached pages on `.unreachable` and refreshes after `resetFallbacks()`.
        var calls = 0
        var fresh = false
        let updatedCard = VisualPages.Page(headers: card.headers, body: Data("<!-- refreshed -->".utf8))
        let offline = VisualPages(cache: cache, pairing: asha) { path in
            calls += 1
            if fresh { return path == "/visual-card.html" ? updatedCard : frame }
            throw Door.Problem.unreachable
        }
        offline.preferDisk = { !fresh }
        #expect(try await offline.page("/visual-card.html") == card)
        #expect(try await offline.page("/visual-frame.html") == frame)
        #expect(calls == 0)

        fresh = true
        offline.resetFallbacks()
        #expect(try await offline.page("/visual-card.html") == updatedCard)
        #expect(calls == 1)

        // Definitive door refusals never fall back to disk.
        let refused = VisualPages(cache: cache, pairing: asha) { _ in throw Door.Problem.refused("No") }
        await #expect(throws: Door.Problem.refused("No")) {
            _ = try await refused.page("/visual-card.html")
        }

        // Another pairing cannot read Asha's cached visual pages and clears the mismatched file.
        let other = VisualPages(cache: cache, pairing: ChatTests.pairing(person: "ravi")) { _ in throw Door.Problem.unreachable }
        await #expect(throws: Door.Problem.unreachable) {
            _ = try await other.page("/visual-card.html")
        }
        #expect(cache.loadVisual(named: "visual-card.html.json", for: asha) == nil)
    }

    @Test func invalidatedFetchNeverResurrectsCacheOrPoisonsReplacement() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-cache-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = ChatTests.pairing()
        let served = try Self.served()
        let (entered, enter) = AsyncStream<Void>.makeStream()
        let (release, resume) = AsyncStream<Void>.makeStream()

        let old = VisualPages(cache: cache, pairing: asha) { path in
            enter.yield()
            enter.finish()
            var wait = release.makeAsyncIterator()
            _ = await wait.next()
            return try #require(served[path])
        }

        let inFlight = Task { try await old.page("/visual-card.html") }
        var started = entered.makeAsyncIterator()
        _ = await started.next()

        old.invalidate()
        cache.clear()
        resume.yield()
        resume.finish()

        await #expect(throws: CancellationError.self) {
            _ = try await inFlight.value
        }
        #expect(!FileManager.default.fileExists(atPath: folder.path))

        let replacement = VisualPages(cache: cache, pairing: asha) { _ in throw Door.Problem.unreachable }
        await #expect(throws: Door.Problem.unreachable) {
            _ = try await replacement.page("/visual-card.html")
        }
    }
}

/// What the test puts into the visual's frame, past its markup guard.
private enum Probe: String, CaseIterable {
    /// A script element of the visual's own, and an event handler.
    case inline, handler
    /// A fetch and a picture from the outside server.
    case network
    /// A script file named by the hash the first policy allows.
    case file
}

/// A card's real web view on `pages`, in a window, with the frame of its
/// visual at hand for the test.
@MainActor
private final class Card: NSObject {
    static let light: [String: Any] = ["scheme": "light", "fontSize": "17px", "variables": ["--ink": "#111111"]]
    static let visual = #"<div id="drawn" style="height:120px">Drawn</div>"#
    static let reach = """
        const tried = (what) => { try { return String(what()); } catch { return "refused"; } };
        return { origin: self.origin, parent: tried(() => window.parent.document.title),
                 cookie: tried(() => { document.cookie = "kept=hba1c"; return document.cookie; }),
                 storage: tried(() => localStorage.length) };
        """

    private(set) var heights: [Double] = []
    private(set) var broken = false
    private(set) var ended = false
    private var coordinator: CardView.Coordinator!
    private var view: WKWebView!
    private var window: UIWindow!
    /// The visual's frame, as its page told the test's own world.
    private var frame: WKFrameInfo?

    init(pages: VisualPages, html: String = Card.visual, theme: [String: Any] = Card.light) async throws {
        super.init()
        coordinator = card(pages: pages, html: html, theme: theme).makeCoordinator()
        view = CardView.made(coordinator)
        let world = WKContentWorld.world(name: "gate")
        view.configuration.userContentController.add(Told(self), contentWorld: world, name: "gate")
        view.configuration.userContentController.addUserScript(WKUserScript(
            source: "window.webkit.messageHandlers.gate.postMessage('here')",
            injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: world))
        // Only now the card loads, so its frame's first document has the script.
        view.load(URLRequest(url: VisualPages.card))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        view.frame = window.bounds
        window.addSubview(view)
        window.isHidden = false
        try await until("the visual's frame") { frame != nil }
    }

    isolated deinit {
        window?.isHidden = true
    }

    private func card(pages: VisualPages, html: String, theme: [String: Any]) -> CardView {
        CardView(html: html, theme: theme, pages: pages) { [weak self] in
            self?.heights.append($0)
        } broke: { [weak self] in
            self?.broken = true
        } ended: { [weak self] in
            self?.ended = true
        }
    }

    /// The visual's frame said it is there.
    func told(_ message: WKScriptMessage) {
        if !message.frameInfo.isMainFrame { frame = message.frameInfo }
    }

    /// Holds the card weakly, as the card's own relay does: the web view
    /// keeps its handlers, so the card goes when the test is done with it.
    private final class Told: NSObject, WKScriptMessageHandler {
        weak var card: Card?

        init(_ card: Card) {
            self.card = card
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            card?.told(message)
        }
    }

    /// Runs `body` in the visual's frame, as its page's own script would.
    func inFrame(_ body: String, _ arguments: [String: Any] = [:]) async throws -> Any? {
        let script = body.contains("return") ? body : "return \(body)"
        return try await view.callAsyncJavaScript(script, arguments: arguments, in: frame, contentWorld: .page)
    }

    /// Puts `probes` into the visual, waits a second, and says whether its
    /// script and its handler ran.
    func probe(_ probes: [Probe], outside: Outside, own: String) async throws -> [String: String]? {
        try await inFrame("""
            const add = (html) => document.body.insertAdjacentHTML("beforeend", html);
            if (probes.includes("inline")) {
              const script = document.createElement("script");
              script.textContent = 'document.body.dataset.ran = "yes"';
              document.body.append(script);
            }
            if (probes.includes("handler")) {
              add('<img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onload="document.body.dataset.handler = \\'yes\\'">');
            }
            if (probes.includes("network")) {
              fetch(out + "/fetch").catch(() => {});
              add('<img alt="" src="' + out + '/picture.png">');
            }
            if (probes.includes("file")) {
              const file = document.createElement("script");
              file.src = out + "/active.js";
              file.integrity = own;
              file.crossOrigin = "anonymous";
              document.body.append(file);
            }
            await new Promise((done) => setTimeout(done, 1000));
            return { ran: document.body.dataset.ran ?? "no", handler: document.body.dataset.handler ?? "no" };
            """, ["probes": probes.map(\.rawValue), "out": outside.address, "own": own]) as? [String: String]
    }

    /// Waits up to 30 seconds for `done`: a first web view on a cold
    /// Simulator starts WebKit's processes.
    func until(_ what: String, _ done: () async throws -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(30)
        while try await !done() {
            guard ContinuousClock.now < end else {
                throw Waited(what: what, heights: heights, frame: frame != nil, broken: broken, ended: ended)
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    /// What the card had when a wait ran out.
    struct Waited: Error {
        let what: String
        let heights: [Double]
        let frame: Bool
        let broken: Bool
        let ended: Bool
    }
}

/// A server on this Mac that counts every connection, even one that never
/// sends a request, and the paths asked for; it answers each with "out".
nonisolated private final class Outside: Sendable {
    struct Reached: Equatable {
        var connections = 0
        var paths: [String] = []
    }

    /// What reached it, shared with its handlers.
    private final class Tally: Sendable {
        let state = Mutex(Reached())
    }

    private let listener: NWListener
    private let tally = Tally()
    let address: String

    var reached: Reached { tally.state.withLock { $0 } }

    init() async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        let queue = DispatchQueue(label: "outside")
        let tally = tally
        listener.newConnectionHandler = { connection in
            tally.state.withLock { $0.connections += 1 }
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
                let line = data.flatMap { String(data: $0, encoding: .utf8) }?.split(separator: "\r\n").first
                if let path = line?.split(separator: " ").dropFirst().first {
                    tally.state.withLock { $0.paths.append(String(path)) }
                }
                let answer = "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\nout"
                connection.send(content: Data(answer.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { done in
            let once = Mutex(false)
            listener.stateUpdateHandler = { update in
                let first = once.withLock { told in
                    defer { told = true }
                    return !told
                }
                switch update {
                case .ready where first: done.resume(returning: listener.port?.rawValue ?? 0)
                case let .failed(error) where first: done.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        address = "http://127.0.0.1:\(port)"
    }

    deinit {
        listener.cancel()
    }
}
