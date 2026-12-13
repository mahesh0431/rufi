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
    init() {
        Door.standIn = StandInDoor.self
    }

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
        #expect(VisualCard.height(3000) == VisualCard.maxInlineHeight)
        #expect(VisualCard.maxInlineHeight == 2400)
    }

    @Test func heightKeyIsolatesInputsAndClampsUpTo2400Pt() {
        let base = VisualCard.heightKey(
            html: "<div>chart</div>", width: 358.2, dark: false, contentSizeCategory: .large
        )
        let sameRoundedWidth = VisualCard.heightKey(
            html: "<div>chart</div>", width: 358.4, dark: false, contentSizeCategory: .large
        )
        #expect(base == sameRoundedWidth)

        // Changing HTML, width, color scheme, or Dynamic Type produces a distinct key.
        #expect(base != VisualCard.heightKey(
            html: "<div>updated</div>", width: 358, dark: false, contentSizeCategory: .large
        ))
        #expect(base != VisualCard.heightKey(
            html: "<div>chart</div>", width: 390, dark: false, contentSizeCategory: .large
        ))
        #expect(base != VisualCard.heightKey(
            html: "<div>chart</div>", width: 358, dark: true, contentSizeCategory: .large
        ))
        #expect(base != VisualCard.heightKey(
            html: "<div>chart</div>", width: 358, dark: false, contentSizeCategory: .extraExtraLarge
        ))

        // Height clamps cleanly up to 2400pt without the old 800pt cutoff.
        #expect(VisualCard.height(1200) == 1200)
        #expect(VisualCard.height(2400) == 2400)
        #expect(VisualCard.height(2800) == 2400)
    }

    @Test func liveVisualPoolReusesControllersEvictsLRUAndWipesOnClear() async throws {
        let pages = try Self.pages()
        _ = await pages.warm()
        let pool = LiveVisualPool(capacity: 3)
        defer { pool.clear() }
        let asha = ChatTests.pairing(person: "asha")
        let ravi = ChatTests.pairing(person: "ravi")

        let k1 = LiveVisualPool.key(pairing: asha, visualKey: "e-1:0", html: "<div>one</div>")
        let k2 = LiveVisualPool.key(pairing: asha, visualKey: "e-2:0", html: "<div>two</div>")
        let k3 = LiveVisualPool.key(pairing: asha, visualKey: "e-3:0", html: "<div>three</div>")
        let k4 = LiveVisualPool.key(pairing: asha, visualKey: "e-4:0", html: "<div>four</div>")
        let raviK1 = LiveVisualPool.key(pairing: ravi, visualKey: "e-1:0", html: "<div>one</div>")
        #expect(k1 != raviK1)

        let c1 = pool.acquire(key: k1, html: "<div>one</div>", theme: Card.light, pages: pages)
        let c2 = pool.acquire(key: k2, html: "<div>two</div>", theme: Card.light, pages: pages)
        let c3 = pool.acquire(key: k3, html: "<div>three</div>", theme: Card.light, pages: pages)
        #expect(pool.count == 3)

        // Hit reuse returns the exact same live controller instance without recreation.
        let c1Again = pool.acquire(key: k1, html: "<div>one</div>", theme: Card.light, pages: pages)
        #expect(c1Again === c1)
        #expect(c1.webView.scrollView.isScrollEnabled == false)

        // Prefer evicting detached offscreen views before attached visible views,
        // recycling the idle same-pairing controller in-place without allocating a new WKWebView.
        let host = UIView(frame: CGRect(x: 0, y: 0, width: 358, height: 200))
        host.addSubview(c2.webView)
        let c4 = pool.acquire(key: k4, html: "<div>four</div>", theme: Card.light, pages: pages)
        #expect(c4 === c3)
        #expect(pool.count == 3)
        #expect(pool.contains(k1))
        #expect(pool.contains(k2))
        #expect(!pool.contains(k3))
        #expect(pool.contains(k4))
        c2.webView.removeFromSuperview()

        // Complete wipe on clear() guarantees pairing isolation and removes views.
        pool.clear()
        #expect(pool.count == 0)
        #expect(!pool.contains(k1))
        #expect(!pool.contains(k2))
        #expect(!pool.contains(k4))
    }

    @Test func liveVisualPoolCapacityOneNeverEvictsAcquiringOrAttachedController() throws {
        let pages = try Self.pages()
        let pool = LiveVisualPool(capacity: 1)
        defer { pool.clear() }
        let asha = ChatTests.pairing(person: "asha")

        let kA = LiveVisualPool.key(pairing: asha, visualKey: "e-1:0", html: "<div>A</div>")
        let kB = LiveVisualPool.key(pairing: asha, visualKey: "e-2:0", html: "<div>B</div>")

        let cA = pool.acquire(key: kA, html: "<div>A</div>", theme: Card.light, pages: pages)
        let host = UIView(frame: CGRect(x: 0, y: 0, width: 358, height: 200))
        host.addSubview(cA.webView)

        let cB = pool.acquire(key: kB, html: "<div>B</div>", theme: Card.light, pages: pages)
        #expect(!cA.isTornDown)
        #expect(!cB.isTornDown)
        #expect(pool.contains(kA))
        #expect(pool.contains(kB))

        // Releasing A detaches it and lets the bounded warm cache evict A while B stays live.
        cA.webView.removeFromSuperview()
        let ownerB = ObjectIdentifier(UIView())
        cB.claim(owner: ownerB)
        pool.release(cA, owner: ObjectIdentifier(host))
        pool.evictDetached()
        #expect(!pool.contains(kA))
        #expect(pool.contains(kB))
        #expect(!cB.isTornDown)
    }

    @Test func concurrentVisualOwnersKeepSeparateControllersAndProtectCallbacks() throws {
        let pages = try Self.pages()
        let pool = LiveVisualPool(capacity: 4)
        defer { pool.clear() }
        let asha = ChatTests.pairing(person: "asha")
        let key = LiveVisualPool.key(pairing: asha, visualKey: "e-dup:0", html: "<div>same</div>")

        let host1 = UIView()
        let host2 = UIView()
        let owner1 = ObjectIdentifier(host1)
        let owner2 = ObjectIdentifier(host2)

        let c1 = pool.acquire(key: key, html: "<div>same</div>", theme: Card.light, pages: pages, owner: owner1)
        var c1Heights: [Double] = []
        c1.bindCallbacks(owner: owner1, onHeight: { c1Heights.append($0) }, onBroken: {}, onFailed: {})

        let c2 = pool.acquire(key: key, html: "<div>same</div>", theme: Card.light, pages: pages, owner: owner2)
        var c2Heights: [Double] = []
        c2.bindCallbacks(owner: owner2, onHeight: { c2Heights.append($0) }, onBroken: {}, onFailed: {})

        // Concurrent second owner never steals the first owner's live WKWebView.
        #expect(c1 !== c2)
        #expect(c1.ownerContainer == owner1)
        #expect(c2.ownerContainer == owner2)

        // Detaching owner1 never clears owner2's callbacks or tears down c2.
        pool.release(c1, owner: owner1)
        #expect(c1.ownerContainer == nil)
        #expect(c2.ownerContainer == owner2)
        #expect(!c2.isTornDown)
        c2.onHeight?(240)
        #expect(c2Heights == [240])
        #expect(c1Heights.isEmpty)

        // Stale detach from an earlier owner after reuse never clears the new owner's callbacks.
        let reused = pool.acquire(key: key, html: "<div>same</div>", theme: Card.light, pages: pages, owner: owner2)
        #expect(reused === c1)
        reused.bindCallbacks(owner: owner2, onHeight: { c2Heights.append($0) }, onBroken: {}, onFailed: {})
        reused.detach(from: owner1)
        #expect(reused.ownerContainer == owner2)
        reused.onHeight?(300)
        #expect(c2Heights == [240, 300])

        pool.release(c2, owner: owner2)
        #expect(c2.isTornDown)

        // Repeated LiveVisualCellView.configure calls on a concurrent second owner keep the
        // exact same controller and WKWebView identity across width/theme changes with zero allocations.
        let cellPairing = ChatTests.pairing(person: "asha", folder: "folder-concurrent-\(UUID().uuidString)")
        let cellPairingKey = LiveVisualPool.pairingKey(for: cellPairing)
        LiveVisualPool.shared.clear(pairing: cellPairing)
        defer { LiveVisualPool.shared.clear(pairing: cellPairing) }
        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-concurrent-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let servedPages = try Self.served()
        if let cardPage = servedPages["/visual-card.html"] {
            cache.saveVisual(cardPage, named: "visual-card.html.json", for: cellPairing)
        }
        if let framePage = servedPages["/visual-frame.html"] {
            cache.saveVisual(framePage, named: "visual-frame.html.json", for: cellPairing)
        }
        let pending = Pending(file: PendingTests.file())
        let chat = ChatModel(
            door: Door(origin: cellPairing.origin, key: "a-key"),
            person: cellPairing.person.id,
            pending: pending,
            cache: cache,
            pairing: cellPairing
        )
        chat.pages.preferDisk = { true }
        defer { chat.end() }

        let html = #"<div class="p-2 [&>tr]:border-b" style="height:140px">Concurrent</div>"#
        let cell1 = LiveVisualCellView(frame: CGRect(x: 0, y: 0, width: 358, height: 200))
        let cell2 = LiveVisualCellView(frame: CGRect(x: 0, y: 0, width: 358, height: 200))
        defer {
            cell1.detach()
            cell2.detach()
        }

        cell1.configure(
            html: html,
            visualKey: "e-dup-cell:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 0,
            chat: chat,
            onExpand: {},
            onHeightChange: { _ in }
        )
        let cell1Controller = try #require(cell1.currentController)

        let createdBeforeCell2 = LiveVisualController.createdCountByPairing[cellPairingKey, default: 0]
        var cell2ReportedHeights: [CGFloat] = []
        cell2.configure(
            html: html,
            visualKey: "e-dup-cell:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 0,
            chat: chat,
            onExpand: {},
            onHeightChange: { cell2ReportedHeights.append($0) }
        )
        let cell2Controller = try #require(cell2.currentController)
        let cell2WebView = cell2Controller.webView
        #expect(cell2Controller !== cell1Controller)
        #expect(cell2WebView !== cell1Controller.webView)
        #expect(LiveVisualController.createdCountByPairing[cellPairingKey, default: 0] == createdBeforeCell2 + 1)

        // Repeated reconfigurations (same width, changed width, changed theme & font size)
        // retain the exact same controller and WKWebView without allocating overflow replacements.
        let countAfterInitialCell2 = LiveVisualController.createdCountByPairing[cellPairingKey, default: 0]
        var latestCell2Heights: [CGFloat] = []
        for (width, dark, fontSize) in [(CGFloat(358), false, CGFloat(17)), (CGFloat(390), false, CGFloat(17)), (CGFloat(408), true, CGFloat(19))] {
            cell2.configure(
                html: html,
                visualKey: "e-dup-cell:0",
                width: width,
                theme: Theme(),
                dark: dark,
                fontSize: fontSize,
                contentSizeCategory: .large,
                reaches: 0,
                chat: chat,
                onExpand: {},
                onHeightChange: { latestCell2Heights.append($0) }
            )
            #expect(cell2.currentController === cell2Controller)
            #expect(cell2.currentController?.webView === cell2WebView)
            #expect(LiveVisualController.createdCountByPairing[cellPairingKey, default: 0] == countAfterInitialCell2)
        }

        // Callbacks remain bound to the latest reconfiguration and survive cell1 detaching.
        cell1.detach()
        #expect(!cell2Controller.isTornDown)
        cell2Controller.onHeight?(260)
        #expect(latestCell2Heights.last == LiveVisualCellView.totalHeight(forWebHeight: 260))

        cell2.detach()
        #expect(cell2Controller.isTornDown)
    }

    @Test func loadTimeoutFiresBeforeDidFinishAndBrokenWarningDoesNotCancelPendingHeightTimeout() async throws {
        let asha = ChatTests.pairing(person: "asha")
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        window.isHidden = false
        defer { window.isHidden = true }

        // (a) Navigation that stalls before didFinish still times out and fails cleanly.
        let stalledPages = VisualPages { _ in
            try await Task.sleep(for: .seconds(60))
            throw CancellationError()
        }
        let stalledKey = LiveVisualPool.key(pairing: asha, visualKey: "e-stalled:0", html: "<div>stalled</div>")
        let stalledController = LiveVisualController(
            key: stalledKey,
            html: "<div>stalled</div>",
            theme: Card.light,
            pages: stalledPages,
            firstResultTimeout: .milliseconds(250)
        )
        defer {
            stalledController.tearDown()
            stalledPages.invalidate()
        }
        var stalledFailed = false
        stalledController.onFailed = { stalledFailed = true }
        stalledController.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 160)
        window.addSubview(stalledController.webView)
        stalledController.startLoading()

        let stalledDeadline = ContinuousClock.now + .seconds(10)
        while !stalledController.hasFailed, ContinuousClock.now < stalledDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect(stalledController.hasFailed)
        #expect(stalledFailed)
        #expect(!stalledController.isReady)
        stalledController.webView.removeFromSuperview()

        // (b) Receiving `rufi-visual-broken` with no height does NOT cancel the pending height timeout.
        let brokenOnlyHTML = """
        <!doctype html>
        <html>
        <body>
        <script>
        window.rufiCard = {
            show() {
                window.webkit.messageHandlers.card.postMessage({ type: "rufi-visual-broken" });
            },
            theme() {}
        };
        </script>
        </body>
        </html>
        """
        let brokenOnlyPages = VisualPages { path in
            guard path == "/visual-card.html" else { throw URLError(.fileDoesNotExist) }
            return VisualPages.Page(
                headers: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"],
                body: Data(brokenOnlyHTML.utf8)
            )
        }
        let brokenKey = LiveVisualPool.key(pairing: asha, visualKey: "e-broken-no-height:0", html: "<div>broken</div>")
        let brokenController = LiveVisualController(
            key: brokenKey,
            html: "<div>broken</div>",
            theme: Card.light,
            pages: brokenOnlyPages,
            firstResultTimeout: .seconds(4)
        )
        defer {
            brokenController.tearDown()
            brokenOnlyPages.invalidate()
        }
        var brokenFired = false
        var brokenTimedOut = false
        brokenController.onBroken = { brokenFired = true }
        brokenController.onFailed = { brokenTimedOut = true }
        brokenController.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 160)
        window.addSubview(brokenController.webView)
        brokenController.startLoading()

        let brokenMessageDeadline = ContinuousClock.now + .seconds(10)
        while !brokenController.isBroken, ContinuousClock.now < brokenMessageDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect(brokenController.isBroken)
        #expect(brokenFired)
        #expect(brokenController.measuredHeight == nil)
        #expect(!brokenController.hasFailed)

        let brokenDeadline = ContinuousClock.now + .seconds(10)
        while !brokenController.hasFailed, ContinuousClock.now < brokenDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect(brokenController.hasFailed)
        #expect(brokenTimedOut)
    }

    @Test func failedPrefetchedVisualAutoRetriesOnReconnectAndRecoversHeight() async throws {
        let pairing = ChatTests.pairing(person: "asha", folder: "folder-prefetch-retry-\(UUID().uuidString)")
        LiveVisualPool.shared.clear(pairing: pairing)
        defer { LiveVisualPool.shared.clear(pairing: pairing) }

        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-prefetch-retry-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let pending = Pending(file: PendingTests.file())
        let testHost = "prefetch-retry-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: testHost) { _ in (503, "") }
        defer { StandInDoor.unregister(host: testHost) }
        let chat = ChatModel(
            door: Door(origin: URL(string: "http://\(testHost)")!, key: "a-key"),
            person: pairing.person.id,
            pending: pending,
            cache: cache,
            pairing: pairing
        )
        defer { chat.end() }

        let html = #"<div style="height:260px">Prefetched</div>"#
        let key = LiveVisualPool.key(pairing: pairing, visualKey: "e-prefetch:0", html: html)
        let heightKey = VisualCard.heightKey(html: html, width: 358, dark: false, contentSizeCategory: .large)
        chat.heights[heightKey] = 260

        // Warm at reaches = 0 while offline and no disk visual pages exist: load fails.
        let warmed = LiveVisualPool.shared.warmIfRoom(
            key: key,
            html: html,
            theme: Card.light,
            pages: chat.pages,
            reaches: 0
        )
        #expect(warmed)

        let cell = LiveVisualCellView(frame: CGRect(x: 0, y: 0, width: 358, height: 296))
        defer { cell.detach() }

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        window.addSubview(cell)
        window.isHidden = false
        defer { window.isHidden = true }

        var reportedHeights: [CGFloat] = []
        cell.configure(
            html: html,
            visualKey: "e-prefetch:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 0,
            chat: chat,
            onExpand: {},
            onHeightChange: { reportedHeights.append($0) }
        )
        let controller = try #require(cell.currentController)

        let failDeadline = ContinuousClock.now + .seconds(10)
        while !controller.hasFailed, ContinuousClock.now < failDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect(controller.hasFailed)
        #expect(controller.attemptReaches == 0)
        let failedTotal = LiveVisualCellView.totalHeight(forWebHeight: 0, failed: true)
        let failReportDeadline = ContinuousClock.now + .seconds(2)
        while reportedHeights.last != failedTotal, ContinuousClock.now < failReportDeadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(reportedHeights.last == failedTotal)

        // Now visual pages become available and reconnect bumps reaches to 1.
        let served = try Self.served()
        if let cardPage = served["/visual-card.html"] {
            cache.saveVisual(cardPage, named: "visual-card.html.json", for: pairing)
        }
        if let framePage = served["/visual-frame.html"] {
            cache.saveVisual(framePage, named: "visual-frame.html.json", for: pairing)
        }
        chat.pages.preferDisk = { true }
        chat.pages.resetFallbacks()

        cell.configure(
            html: html,
            visualKey: "e-prefetch:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 1,
            chat: chat,
            onExpand: {},
            onHeightChange: { reportedHeights.append($0) }
        )
        #expect(controller.attemptReaches == 1)
        #expect(!controller.hasFailed)

        let recoverDeadline = ContinuousClock.now + .seconds(10)
        while controller.measuredHeight == nil, ContinuousClock.now < recoverDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect((controller.measuredHeight ?? 0) >= 250)
        let recoveredTotal = LiveVisualCellView.totalHeight(forWebHeight: 260)
        let reportDeadline = ContinuousClock.now + .seconds(2)
        while (reportedHeights.last ?? 0) < recoveredTotal - 1, ContinuousClock.now < reportDeadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect((reportedHeights.last ?? 0) >= recoveredTotal - 1)
    }

    @Test func reusedCellReportsWarmedHeightForDifferentEqualHeightVisual() async throws {
        let pairing = ChatTests.pairing(person: "asha", folder: "folder-reuse-equal-\(UUID().uuidString)")
        LiveVisualPool.shared.clear(pairing: pairing)
        defer { LiveVisualPool.shared.clear(pairing: pairing) }

        let folder = FileManager.default.temporaryDirectory.appending(path: "visual-reuse-equal-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let served = try Self.served()
        if let cardPage = served["/visual-card.html"] {
            cache.saveVisual(cardPage, named: "visual-card.html.json", for: pairing)
        }
        if let framePage = served["/visual-frame.html"] {
            cache.saveVisual(framePage, named: "visual-frame.html.json", for: pairing)
        }
        let pending = Pending(file: PendingTests.file())
        let chat = ChatModel(
            door: Door(origin: pairing.origin, key: "a-key"),
            person: pairing.person.id,
            pending: pending,
            cache: cache,
            pairing: pairing
        )
        chat.pages.preferDisk = { true }
        defer { chat.end() }

        let htmlA = #"<div style="height:300px">Chart A</div>"#
        let htmlB = #"<div style="height:300px">Chart B</div>"#

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.isHidden = false
        defer { window.isHidden = true }

        // Pre-warm Chart B in the pool before reusing the cell, keeping chat.heights empty for B.
        let keyB = LiveVisualPool.key(pairing: pairing, visualKey: "e-b:0", html: htmlB)
        let ctrlB = LiveVisualPool.shared.acquire(key: keyB, html: htmlB, theme: Card.light, pages: chat.pages, owner: nil, reaches: 0)
        ctrlB.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 160)
        window.addSubview(ctrlB.webView)
        let warmDeadline = ContinuousClock.now + .seconds(10)
        while ctrlB.measuredHeight == nil, ContinuousClock.now < warmDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        let heightB = try #require(ctrlB.measuredHeight)
        #expect(heightB >= 295)
        ctrlB.webView.removeFromSuperview()

        // Configure the cell with Chart A (same ~300pt height), let it report, then detach & reuse for Chart B.
        let cell = LiveVisualCellView(frame: CGRect(x: 0, y: 0, width: 358, height: 360))
        window.addSubview(cell)
        defer { cell.detach() }

        var reportedA: [CGFloat] = []
        cell.configure(
            html: htmlA,
            visualKey: "e-a:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 0,
            chat: chat,
            onExpand: {},
            onHeightChange: { reportedA.append($0) }
        )
        let deadlineA = ContinuousClock.now + .seconds(10)
        while reportedA.isEmpty, ContinuousClock.now < deadlineA {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect(!reportedA.isEmpty)

        // Reuse the same cell for Chart B (which already has measuredHeight == ~300pt, not yet in chat.heights).
        cell.detach()
        var reportedB: [CGFloat] = []
        cell.configure(
            html: htmlB,
            visualKey: "e-b:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 0,
            chat: chat,
            onExpand: {},
            onHeightChange: { reportedB.append($0) }
        )
        let expectedTotalB = LiveVisualCellView.totalHeight(forWebHeight: CGFloat(VisualCard.height(heightB)))
        let deadlineB = ContinuousClock.now + .seconds(3)
        while reportedB.last != expectedTotalB, ContinuousClock.now < deadlineB {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(reportedB.last == expectedTotalB)
    }

    @Test func missingInnerFrameTimesOutToFailedAndSettledZeroSurfacesEmptyReload() async throws {
        let served = try Self.served()
        let cardOnly = VisualPages { path in
            if path == "/visual-card.html", let page = served[path] {
                return page
            }
            throw Door.Problem.unreachable
        }
        let asha = ChatTests.pairing(person: "asha")
        let key = LiveVisualPool.key(pairing: asha, visualKey: "e-timeout:0", html: "<div>missing frame</div>")
        let controller = LiveVisualController(
            key: key,
            html: "<div>missing frame</div>",
            theme: Card.light,
            pages: cardOnly,
            firstResultTimeout: .milliseconds(250)
        )
        defer { controller.tearDown() }

        var failedFired = false
        controller.onFailed = { failedFired = true }

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        controller.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 160)
        window.addSubview(controller.webView)
        window.isHidden = false
        defer { window.isHidden = true }

        controller.startLoading()
        let deadline = ContinuousClock.now + .seconds(15)
        while !controller.hasFailed, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(controller.hasFailed)
        #expect(failedFired)

        // Cached positive height followed by a sole settled 0 surfaces the empty-visual Reload state without overwriting cache.
        let pending = Pending(file: PendingTests.file())
        let chat = ChatModel(door: Door(origin: asha.origin, key: "a-key"), person: asha.person.id, pending: pending, pairing: asha)
        defer { chat.end() }
        let html = "<div>empty</div>"
        let heightKey = VisualCard.heightKey(html: html, width: 358, dark: false, contentSizeCategory: .large)
        chat.heights[heightKey] = 420

        let cellView = LiveVisualCellView(frame: CGRect(x: 0, y: 0, width: 358, height: 460))
        cellView.zeroSettleDelay = .milliseconds(50)
        defer {
            cellView.detach()
            LiveVisualPool.shared.clear(pairing: asha)
        }
        cellView.configure(
            html: html,
            visualKey: "e-zero:0",
            width: 358,
            theme: Theme(),
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            reaches: 0,
            chat: chat,
            onExpand: {},
            onHeightChange: { _ in }
        )
        cellView.applyMeasuredHeight(0, notifyLayout: true)
        #expect(!cellView.isEmptyVisual)

        let zeroDeadline = ContinuousClock.now + .seconds(2)
        while !cellView.isEmptyVisual, ContinuousClock.now < zeroDeadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(cellView.isEmptyVisual)
        #expect(chat.heights[heightKey] == 420)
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

    @Test func samePairingLRUEvictionRecyclesControllerInPlaceWhileCrossPairingTearsDown() async throws {
        let pages = try Self.pages()
        let pool = LiveVisualPool(capacity: 2)
        defer { pool.clear() }

        let asha = ChatTests.pairing(person: "asha", folder: "recycle-asha-\(UUID().uuidString)")
        let ravi = ChatTests.pairing(person: "ravi", folder: "recycle-ravi-\(UUID().uuidString)")
        let ashaKey = LiveVisualPool.pairingKey(for: asha)
        let raviKey = LiveVisualPool.pairingKey(for: ravi)

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.isHidden = false
        defer { window.isHidden = true }

        let html1 = #"<div style="height:140px">Visual One</div>"#
        let html2 = #"<div style="height:220px">Visual Two</div>"#
        let html3 = #"<div style="height:310px">Visual Three</div>"#

        let k1 = LiveVisualPool.key(pairing: asha, visualKey: "e-r1:0", html: html1)
        let k2 = LiveVisualPool.key(pairing: asha, visualKey: "e-r2:0", html: html2)
        let k3 = LiveVisualPool.key(pairing: asha, visualKey: "e-r3:0", html: html3)

        let c1 = pool.acquire(key: k1, html: html1, theme: Card.light, pages: pages)
        c1.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 160)
        window.addSubview(c1.webView)
        let load1Deadline = ContinuousClock.now + .seconds(15)
        while c1.measuredHeight == nil || !c1.cardLoaded, ContinuousClock.now < load1Deadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect((c1.measuredHeight ?? 0) >= 135)

        let c2 = pool.acquire(key: k2, html: html2, theme: Card.light, pages: pages)
        c2.webView.frame = CGRect(x: 0, y: 200, width: 358, height: 220)
        window.addSubview(c2.webView)
        #expect(pool.count == 2)

        // Detach c1 so it is the oldest idle LRU candidate while c2 remains attached.
        c1.webView.removeFromSuperview()
        let c1ID = ObjectIdentifier(c1)
        let c1WebViewID = ObjectIdentifier(c1.webView)
        let createdAtCapacity = LiveVisualController.createdCountByPairing[ashaKey, default: 0]

        // Acquiring a 3rd visual for the same pairing recycles c1 in-place with zero extra allocations.
        let c3 = pool.acquire(key: k3, html: html3, theme: Card.light, pages: pages)
        #expect(ObjectIdentifier(c3) == c1ID)
        #expect(ObjectIdentifier(c3.webView) == c1WebViewID)
        #expect(LiveVisualController.createdCountByPairing[ashaKey, default: 0] == createdAtCapacity)
        #expect(c3.key == k3)
        #expect(c3.measuredHeight == nil)
        #expect(!c3.isBroken)
        #expect(!c3.hasFailed)
        #expect(c3.recycleCount == 1)
        #expect(!pool.contains(k1))
        #expect(pool.contains(k2))
        #expect(pool.contains(k3))

        c3.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 320)
        window.addSubview(c3.webView)
        let load3Deadline = ContinuousClock.now + .seconds(15)
        while c3.measuredHeight == nil, ContinuousClock.now < load3Deadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect((c3.measuredHeight ?? 0) >= 305)

        // Cross-pairing eviction NEVER recycles another pairing's controller: it tears down and allocates fresh.
        c2.webView.removeFromSuperview()
        c3.webView.removeFromSuperview()
        let raviBefore = LiveVisualController.createdCountByPairing[raviKey, default: 0]
        let raviK1 = LiveVisualPool.key(pairing: ravi, visualKey: "e-ravi:0", html: html1)
        let raviCtrl = pool.acquire(key: raviK1, html: html1, theme: Card.light, pages: pages)
        #expect(ObjectIdentifier(raviCtrl) != ObjectIdentifier(c2))
        #expect(ObjectIdentifier(raviCtrl) != ObjectIdentifier(c3))
        #expect(c2.isTornDown)
        #expect(!raviCtrl.isTornDown)
        #expect(LiveVisualController.createdCountByPairing[raviKey, default: 0] == raviBefore + 1)
    }

    @Test func legacyWrapperIsRetiredInsteadOfRecycled() async throws {
        let legacyCardHTML = #"<!doctype html><html><body><script>window.rufiCard={show(){},theme(){}};</script></body></html>"#
        let legacyPages = VisualPages { path in
            let body = path == VisualPages.card.path() ? Data(legacyCardHTML.utf8) : Data("<!doctype html><html></html>".utf8)
            return VisualPages.Page(headers: ["Content-Type": "text/html; charset=utf-8"], body: body)
        }
        _ = await legacyPages.warm()
        #expect(!legacyPages.cardSupportsTokenizedReplacement)

        let pool = LiveVisualPool(capacity: 1)
        defer { pool.clear() }
        let asha = ChatTests.pairing(person: "asha", folder: "legacy-card-\(UUID().uuidString)")
        let k1 = LiveVisualPool.key(pairing: asha, visualKey: "e-1:0", html: "<div>A</div>")
        let k2 = LiveVisualPool.key(pairing: asha, visualKey: "e-2:0", html: "<div>B</div>")

        let c1 = pool.acquire(key: k1, html: "<div>A</div>", theme: Card.light, pages: legacyPages)
        #expect(!c1.supportsTokenizedReplacement)
        let c2 = pool.acquire(key: k2, html: "<div>B</div>", theme: Card.light, pages: legacyPages)
        #expect(ObjectIdentifier(c2) != ObjectIdentifier(c1))
        #expect(c1.isTornDown)
        #expect(!c2.isTornDown)
    }

    @Test func standbyPrewarmIsClaimedByFirstVisualAndWipedOnClearAndMemoryWarning() async throws {
        let pages = try Self.pages()
        let pool = LiveVisualPool(capacity: 4)
        defer { pool.clear() }

        let asha = ChatTests.pairing(person: "asha", folder: "standby-asha-\(UUID().uuidString)")
        let ravi = ChatTests.pairing(person: "ravi", folder: "standby-ravi-\(UUID().uuidString)")
        let ashaKey = LiveVisualPool.pairingKey(for: asha)

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        window.isHidden = false
        defer { window.isHidden = true }

        #expect(pool.prewarmStandby(pairing: asha, pages: pages))
        #expect(!pool.prewarmStandby(pairing: asha, pages: pages))
        #expect(pool.hasStandby(for: asha))
        #expect(pool.count == 0)

        let createdAfterStandby = LiveVisualController.createdCountByPairing[ashaKey, default: 0]
        let html = #"<div style="height:180px">First Visual</div>"#
        let k1 = LiveVisualPool.key(pairing: asha, visualKey: "e-first:0", html: html)
        let claimed = pool.acquire(key: k1, html: html, theme: Card.light, pages: pages)

        // Claiming the standby incurs zero cold WKWebView creation at visual-close time.
        #expect(LiveVisualController.createdCountByPairing[ashaKey, default: 0] == createdAfterStandby)
        #expect(!pool.hasStandby(for: asha))
        #expect(!claimed.isStandby)
        #expect(claimed.recycleCount == 1)
        #expect(pool.count == 1)

        claimed.webView.frame = CGRect(x: 0, y: 0, width: 358, height: 200)
        window.addSubview(claimed.webView)
        let loadDeadline = ContinuousClock.now + .seconds(15)
        while claimed.measuredHeight == nil, ContinuousClock.now < loadDeadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        #expect((claimed.measuredHeight ?? 0) >= 175)
        claimed.webView.removeFromSuperview()

        // Pairing-scoped clear wipes only that pairing's standby; memory warning wipes all standbys.
        #expect(pool.prewarmStandby(pairing: asha, pages: pages))
        #expect(pool.prewarmStandby(pairing: ravi, pages: pages))
        #expect(pool.hasStandby(for: asha))
        #expect(pool.hasStandby(for: ravi))

        pool.clear(pairing: asha)
        #expect(!pool.hasStandby(for: asha))
        #expect(pool.hasStandby(for: ravi))

        pool.evictDetached()
        #expect(!pool.hasStandby(for: ravi))
    }

    @Test func visualActionValidatesAllowlistedRoutesRejectsHostileURLsAndSanitizesPrompts() {
        // Accepted routes resolve strictly within the active person's native pages.
        #expect(VisualAction.openPath(for: "rufi:/tests/tst-hba1c", person: "asha") == "/people/asha/tests/tst-hba1c")
        #expect(VisualAction.openPath(for: "rufi:/tests/tst-hba1c?open=res-a5", person: "asha") == "/people/asha/tests/tst-hba1c?open=res-a5")
        #expect(VisualAction.openPath(for: "rufi:/documents", person: "asha") == "/people/asha/documents")
        #expect(VisualAction.openPath(for: "rufi:/documents/doc-asha-aug", person: "asha") == "/people/asha/documents/doc-asha-aug")
        #expect(VisualAction.openPath(for: "rufi:/visits/vis-a1", person: "asha") == "/people/asha/visits/vis-a1")
        #expect(VisualAction.openPath(for: "rufi:/record/lab_result", person: "asha") == "/people/asha/record/lab_result")
        #expect(VisualAction.openPath(for: "rufi:/record/condition?open=cond-a1", person: "asha") == "/people/asha/record/condition?open=cond-a1")
        #expect(VisualAction.openPath(for: "rufi:/follow-ups", person: "asha") == "/people/asha/follow-ups")

        // Rejected vectors: external schemes, cross-person paths, traversal, query/hash tricks, Mac-only settings.
        let rejected = [
            "",
            "   ",
            "https://evil.example/tests/tst-hba1c",
            "http://127.0.0.1:4312/api/people",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "RUFI:/tests/tst-hba1c",
            "rufi://tests/tst-hba1c",
            "rufi:/people/ravi/tests/tst-hba1c",
            "rufi:/chat",
            "rufi:/api/people",
            "rufi:/settings",
            "rufi:/settings/profile",
            "rufi:/tests/..",
            "rufi:/tests/../people/ravi/tests/tst-1",
            "rufi:/tests/%2e%2e/people/ravi/tests/tst-1",
            "rufi:/tests/%252e%252e/people/ravi/tests/tst-1",
            "rufi:/tests/a%2fb",
            "rufi:/tests/a%5cb",
            "rufi:/tests/tst-hba1c?hba1c=6.4",
            "rufi:/tests/tst-hba1c?settings=data",
            "rufi:/tests/tst-hba1c#top",
            "rufi:/documents/doc-1?open=1",
            "rufi:/tests/tst-hba1c\nfoo",
            "rufi:/tests",
            "rufi:/tests/a/b",
            "rufi:/visits",
            "rufi:/record",
            "rufi:/follow-ups/extra",
        ]
        for raw in rejected {
            #expect(VisualAction.openPath(for: raw, person: "asha") == nil, "Expected rejection for \(raw)")
        }

        // Prompt sanitizer trims, collapses whitespace, strips control/bidi chars, caps at 240 scalars, and rejects empty.
        #expect(VisualAction.askPrompt(for: "  Compare\nLDL\tand ApoB  ") == "Compare LDL and ApoB")
        #expect(VisualAction.askPrompt(for: "Explain \u{0000}HbA1c\u{0007} trend") == "Explain HbA1c trend")
        #expect(VisualAction.askPrompt(for: "\u{202E}") == nil)
        #expect(VisualAction.askPrompt(for: "\u{200B}\u{2066}\u{FEFF}") == nil)
        #expect(VisualAction.askPrompt(for: "Check \u{202E}L\u{0085}DL") == "Check LDL")
        #expect(VisualAction.askPrompt(for: String(repeating: "a", count: 300)) == String(repeating: "a", count: 240))
        #expect(VisualAction.askPrompt(for: "  \n\t\u{0000} ") == nil)
    }

    @Test func askFromVisualPrefillsComposerWithoutAutoSending() async throws {
        let pairing = ChatTests.pairing(person: "asha", folder: "folder-visual-ask-\(UUID().uuidString)")
        let testHost = "visual-ask-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: testHost) { req in
            if req.url?.path.hasSuffix("/chat/draft") == true {
                return (200, #"{"text":"","refs":[]}"#)
            }
            return (200, #"{}"#)
        }
        defer { StandInDoor.unregister(host: testHost) }

        let pending = Pending(file: PendingTests.file())
        let chat = ChatModel(
            door: Door(origin: URL(string: "https://\(testHost)")!, key: "a-key"),
            person: pairing.person.id,
            pending: pending,
            pairing: pairing
        )
        defer { chat.end() }

        await chat.load()
        #expect(chat.loaded)
        #expect(chat.text.isEmpty)
        #expect(chat.sends == 0)

        // Pre-fill when empty: sets text, bumps asked + focusComposer, never auto-sends.
        #expect(chat.askFromVisual("  Ask about\nLDL vs ApoB  "))
        #expect(chat.text == "Ask about LDL vs ApoB")
        #expect(chat.asked == 1)
        #expect(chat.focusComposer == 1)
        #expect(chat.sends == 0)
        #expect(pending.messages.isEmpty)

        // Pre-fill when non-empty: appends cleanly after blank line, never auto-sends.
        #expect(chat.askFromVisual("Check triglycerides too"))
        #expect(chat.text == "Ask about LDL vs ApoB\n\nCheck triglycerides too")
        #expect(chat.asked == 2)
        #expect(chat.focusComposer == 2)
        #expect(chat.sends == 0)
        #expect(pending.messages.isEmpty)

        // Empty or control-only prompts are ignored without touching composer state.
        #expect(!chat.askFromVisual("   \n\u{0000} "))
        #expect(chat.asked == 2)
        #expect(chat.focusComposer == 2)
    }

    @Test func interactiveVisualClicksBridgeThroughSandboxedFrameAndStripHostileAttributes() async throws {
        let html = """
        <div class="rufi-card" style="height:140px">
          <button id="open-btn" data-rufi-open="rufi:/tests/tst-hba1c">Open HbA1c</button>
          <div id="ask-div" data-rufi-ask="  Explain\nHbA1c  ">Ask about HbA1c</div>
          <button id="bad-open" data-rufi-open="https://evil.example/steal">Hostile</button>
          <button id="bad-person" data-rufi-open="rufi:/people/ravi/tests/tst-hba1c">Cross-person</button>
        </div>
        """
        let card = try await Card(pages: Self.pages(), html: html)
        try await card.until("its height") { !card.heights.isEmpty }

        // Sanitizer preserved valid interactive controls (with role/tabindex on non-button) and stripped hostile ones.
        let attrs = try #require(try await card.inFrame("""
            const g = (id, attr) => document.getElementById(id)?.getAttribute(attr) ?? "";
            return {
                open: g("open-btn", "data-rufi-open"),
                ask: g("ask-div", "data-rufi-ask"),
                askRole: g("ask-div", "role"),
                askTab: g("ask-div", "tabindex"),
                badOpen: g("bad-open", "data-rufi-open"),
                badPerson: g("bad-person", "data-rufi-open")
            };
            """) as? [String: String])
        #expect(attrs["open"] == "rufi:/tests/tst-hba1c")
        #expect(attrs["ask"] == "Explain HbA1c")
        #expect(attrs["askRole"] == "button")
        #expect(attrs["askTab"] == "0")
        #expect(attrs["badOpen"] == "")
        #expect(attrs["badPerson"] == "")

        // Click hostile buttons first: zero callbacks fire.
        _ = try await card.inFrame("""
            document.getElementById("bad-open").click();
            document.getElementById("bad-person").click();
            return true;
            """)
        try await Task.sleep(for: .milliseconds(100))
        #expect(card.opened.isEmpty)
        #expect(card.asked.isEmpty)

        // Click valid open and ask controls: callbacks receive validated payloads.
        _ = try await card.inFrame("""
            document.getElementById("open-btn").click();
            document.getElementById("ask-div").click();
            return true;
            """)
        try await card.until("open and ask actions") { !card.opened.isEmpty && !card.asked.isEmpty }
        #expect(card.opened == ["rufi:/tests/tst-hba1c"])
        #expect(card.asked == ["Explain HbA1c"])
        #expect(VisualAction.openPath(for: card.opened[0], person: "asha") == "/people/asha/tests/tst-hba1c")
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
    private(set) var opened: [String] = []
    private(set) var asked: [String] = []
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
        CardView(
            html: html,
            theme: theme,
            pages: pages,
            onOpen: { [weak self] in
                self?.opened.append($0)
            },
            onAsk: { [weak self] in
                self?.asked.append($0)
            }
        ) { [weak self] in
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
