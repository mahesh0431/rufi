import Foundation
import MarkdownUI
import SwiftUI
import Testing
import UIKit
@testable import Rufi

/// Reply links stay within the paired person's pages, an unknown question card
/// kind still reads as its words, and a late answer after unpairing keeps nothing.
@MainActor
@Suite(.serialized)
struct ChatTests {
    init() {
        Door.standIn = StandInDoor.self
    }

    private func withChatWindow(_ check: (Shell, ChatUICollectionView, ChatCollectionView.Coordinator, [UIView]) async throws -> Void) async throws {
        let host = "motion-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: host) { _ in (200, #"{"text":"","refs":[]}"#) }
        defer { StandInDoor.unregister(host: host) }
        let pairing = Pairing(origin: URL(string: "https://\(host)")!, app: "app-asha",
                              person: .init(id: "asha", name: "Asha Fictional"), mac: "Mac", folder: "motion")
        let shell = Shell(pairing: pairing, key: "a-key", theme: Theme(),
                          pending: Pending(file: PendingTests.file()), outbox: Outbox(file: PendingTests.file()),
                          cache: nil, seen: { false }, refresh: {}, unpaired: {})
        shell.openChat()
        let chat = shell.chat
        defer { chat.end() }
        await chat.load()
        let entries = (1...40).map { Self.entry(id: "m-\($0)", seq: Double($0), kind: "message", text: "Message \($0)") }
        chat.take(.snapshot(Self.page(entries: entries, turns: [], before: nil)))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previous = scene.keyWindow
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ShellTabLayout(shell: shell) {
            NavigationStack {
                ChatView(shell: shell, chat: chat).toolbar(.hidden, for: .navigationBar)
            }
        }.environment(shell.theme))
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previous?.makeKey()
        }
        try await Task.sleep(for: .milliseconds(150))
        func views(_ root: UIView) -> [UIView] { [root] + root.subviews.flatMap { views($0) } }
        let all = views(window)
        let collection = try #require(all.compactMap { $0 as? ChatUICollectionView }.first)
        let coordinator = try #require(collection.delegate as? ChatCollectionView.Coordinator)
        coordinator.reduceMotionEnabledProvider = { false }
        try await check(shell, collection, coordinator, all)
    }

    @Test func reselectingRufiAtRootFollowsLatestAndPushedStackOnlyPops() async throws {
        try await withChatWindow { shell, collection, coordinator, _ in
            coordinator.reduceMotionEnabledProvider = { true }
            let minOffsetY = -collection.contentInset.top
            #expect(collection.contentOffset.y > minOffsetY + 100)
            #expect(coordinator.isPinned)

            coordinator.scrollViewWillBeginDragging(collection)
            collection.contentOffset.y = minOffsetY
            coordinator.scrollViewDidEndDragging(collection, willDecelerate: false)
            #expect(!coordinator.isPinned)

            // A pushed detail only pops, keeping the reader's place.
            await shell.go("/people/asha/documents/doc-1")
            #expect(shell.navigator.stack(for: .rufi).count == 1)
            let offsetBeforePop = collection.contentOffset.y
            shell.select(.rufi)
            try await Task.sleep(for: .milliseconds(60))
            #expect(shell.navigator.stack(for: .rufi).isEmpty)
            #expect(shell.rootReselections[.rufi] == nil)
            #expect(abs(collection.contentOffset.y - offsetBeforePop) < 1)

            #expect(!coordinator.isPinned)
            @MainActor func bottom() -> CGFloat {
                collection.contentSize.height - collection.bounds.height + collection.contentInset.bottom
            }
            shell.select(.rufi)
            try await Task.sleep(for: .milliseconds(80))
            #expect(shell.rootReselections[.rufi] == 1)
            #expect(coordinator.isPinned)
            #expect(abs(collection.contentOffset.y - bottom()) < 1)

            let previousBottom = bottom()
            let nextEntry = Self.entry(id: "m-41", seq: 41, kind: "reply", text: "New reply")
            shell.chat.take(.update(revision: 2, entries: [nextEntry], turns: [], chat: nil))
            try await Task.sleep(for: .milliseconds(80))
            #expect(bottom() > previousBottom)
            #expect(coordinator.isPinned)
            #expect(abs(collection.contentOffset.y - bottom()) < 1)
        }
    }

    /// Rufi ducks behind its question on `false`, and rises again on `true`.
    @Test func scrollingUpToReadSaysTheChatNoLongerFollows() async throws {
        try await withChatWindow { _, collection, coordinator, _ in
            var told: [Bool] = []
            coordinator.parent.onFollowing = { told.append($0) }
            let end = collection.contentOffset.y
            coordinator.scrollViewWillBeginDragging(collection)
            collection.contentOffset.y = end - 300
            coordinator.scrollViewDidEndDragging(collection, willDecelerate: false)
            try await Task.sleep(for: .milliseconds(40))
            #expect(told == [false])

            coordinator.scrollViewWillBeginDragging(collection)
            collection.contentOffset.y = end
            coordinator.scrollViewDidEndDragging(collection, willDecelerate: false)
            try await Task.sleep(for: .milliseconds(40))
            #expect(told == [false, true])
        }
    }

    @Test func keyboardTracksComposerWithoutReversing() async throws {
        try await withChatWindow { shell, collection, coordinator, views in
            // A real input view makes UIKit drive the keyboard transition even
            // when the Simulator is connected to a hardware keyboard.
            let field = try #require(views.first { ($0 as? UITextView)?.isEditable == true || $0 is UITextField })
            let keyboard = UIInputView(frame: CGRect(x: 0, y: 0, width: 390, height: 310), inputViewStyle: .keyboard)
            (field as? UITextView)?.inputView = keyboard
            (field as? UITextField)?.inputView = keyboard
            for pinned in [true, false] {
                if !pinned {
                    coordinator.scrollViewWillBeginDragging(collection)
                    collection.contentOffset.y -= 500
                    coordinator.scrollViewDidEndDragging(collection, willDecelerate: false)
                    try await Task.sleep(for: .milliseconds(60))
                }
                #expect(coordinator.isPinned == pinned)
                for opening in [true, false] {
                    let inset = collection.contentInset.bottom
                    let start = collection.contentOffset.y
                    let path = try #require(collection.indexPathsForVisibleItems.max())
                    let cell = try #require(collection.cellForItem(at: path))
                    var offsets = [start]
                    var bottomEdges = [cell.frame.maxY - start]
                    if opening {
                        #expect(field.becomeFirstResponder())
                    } else {
                        shell.dismissKeyboard()
                    }
                    let began = CACurrentMediaTime()
                    let deadline = began + 3.0
                    while CACurrentMediaTime() < deadline {
                        try await Task.sleep(for: .milliseconds(8))
                        let moved = opening ? collection.contentInset.bottom > inset : collection.contentInset.bottom < inset
                        if let y = collection.layer.presentation()?.bounds.minY {
                            offsets.append(y)
                            bottomEdges.append(cell.frame.maxY - y)
                            if moved,
                               shell.composerFocused == opening,
                               CACurrentMediaTime() - began >= 0.4,
                               abs(y - collection.contentOffset.y) < 0.5,
                               collection.layer.animation(forKey: "bounds.origin") == nil {
                                break
                            }
                        }
                    }
                    let change = collection.contentInset.bottom - inset
                    #expect(opening ? change > 0 : change < 0)
                    #expect(shell.composerFocused == opening)
                    let expected = start + (opening || pinned ? change : 0)
                    #expect(abs(collection.contentOffset.y - expected) < 0.5)
                    #expect(abs((offsets.last ?? start) - expected) < 0.5)
                    #expect(zip(offsets, offsets.dropFirst()).allSatisfy { opening ? $1 >= $0 : $1 <= $0 })
                    #expect(zip(bottomEdges, bottomEdges.dropFirst()).allSatisfy { opening ? $1 <= $0 : $1 >= $0 })
                    if opening || pinned {
                        #expect(offsets.contains { abs($0 - start) > 1 && abs($0 - expected) > 1 })
                    }
                }
            }
        }
    }

    @Test func onlyLocalComposerSendsEnterOnceAndRespectReduceMotion() async throws {
        try await withChatWindow { shell, collection, coordinator, _ in
            let chat = shell.chat
            let layout = try #require(coordinator.layout)
            @MainActor func bubble(_ id: ChatCollectionRow.ID) throws -> UICollectionViewCell {
                let item = layout.indexByID[id]
                let index = try #require(item)
                return try #require(collection.cellForItem(at: IndexPath(item: index, section: 0)))
            }
            let history = try bubble(.line(.entry("m-40")))
            #expect(history.layer.animation(forKey: "transform") == nil)
            let start = collection.contentOffset.y
            chat.typed("First message")
            chat.send()
            let id = try #require(chat.composerMessageID)
            let deadline = ContinuousClock.now + .milliseconds(500)
            var sent: UICollectionViewCell?
            var presentation: CALayer?
            while ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(25))
                if let cell = try? bubble(.outgoing(id)), let layer = cell.layer.presentation() {
                    sent = cell
                    presentation = layer
                    break
                }
            }
            let sentCell = try #require(sent)
            let visible = try #require(presentation)
            #expect(visible.transform.m42 > 0)
            #expect(visible.transform.m11 < 1)
            #expect(visible.opacity < 1)
            #expect(collection.contentOffset.y > start)
            #expect(collection.layer.animation(forKey: "bounds.origin") != nil)
            let spring = try #require(sentCell.layer.animation(forKey: "transform"))
            let echo = Self.entry(id: id, seq: 41, kind: "message", text: "First message")
            chat.take(.update(revision: 2, entries: [echo], turns: [], chat: nil))
            try await Task.sleep(for: .milliseconds(50))
            let confirmed = try bubble(.line(.entry(id)))
            let continued = try #require(confirmed.layer.animation(forKey: "transform"))
            #expect(continued.beginTime == spring.beginTime)
            #expect(continued.beginTime > 0)
            #expect(confirmed.transform == .identity && confirmed.alpha == 1)

            coordinator.reduceMotionEnabledProvider = { true }
            chat.typed("Second message")
            chat.send()
            let secondID = try #require(chat.composerMessageID)
            try await Task.sleep(for: .milliseconds(60))
            let second = try bubble(.outgoing(secondID))
            #expect(second.layer.animation(forKey: "transform") == nil)
            #expect(second.transform == .identity && second.alpha == 1)

            coordinator.reduceMotionEnabledProvider = { false }
            chat.typed("One more")
            chat.send()
            let thirdID = try #require(chat.composerMessageID)
            try await Task.sleep(for: .milliseconds(60))
            let reused = try bubble(.outgoing(thirdID))
            #expect(reused.layer.animation(forKey: "transform") != nil)
            reused.prepareForReuse()
            #expect(reused.layer.animation(forKey: "transform") == nil)
            #expect(reused.layer.animation(forKey: "opacity") == nil)
            #expect(reused.transform == .identity && reused.alpha == 1)
        }
    }

    @Test func hostedRowTracksCellUnderTopSafeArea() throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        host.additionalSafeAreaInsets.top = 59 - host.view.safeAreaInsets.top
        host.view.layoutIfNeeded()

        let cell = HostedRowCell(frame: CGRect(x: 0, y: 15, width: 358, height: 124))
        let probe = UIView()
        cell.contentConfiguration = UIHostingConfiguration {
            HostedRowTopAligner(
                content: HostedRowTopProbe(probe: probe)
                    .frame(height: 124)
                    .fixedSize(horizontal: false, vertical: true)
            )
        }
        .margins(.all, 0)
        host.view.addSubview(cell)

        // A shorter cell must still clip from the bottom only.
        for height: CGFloat in [124, 80] {
            cell.frame.size.height = height
            cell.layoutIfNeeded()
            #expect(abs(cell.safeAreaInsets.top - 44) < 0.5)
            let rect = probe.convert(probe.bounds, to: cell.contentView)
            #expect(abs(rect.minY) < 0.5)
            #expect(abs(rect.height - 124) < 0.5)
        }
    }

    @Test func aReplysLinksOpenOnlyThePersonsPages() throws {
        let link = { (address: String) throws in ReplyLink.of(try #require(URL(string: address)), person: "asha") }
        #expect(try link("rufi:/tests/tst-hba1c") == .page("/people/asha/tests/tst-hba1c"))
        #expect(try link("rufi:/record/condition?open=cond-a1") == .page("/people/asha/record/condition?open=cond-a1"))
        #expect(try link("rufi:/briefs/brief-a1") == .page("/people/asha/briefs/brief-a1"))
        #expect(try link("rufi:/record/result?open=res-a1") == .page("/people/asha/record/result?open=res-a1"))
        #expect(try link("rufi:/record/result") == .page("/people/asha/record/result"))
        #expect(try link("rufi:/conversations/c-1") == .page("/people/asha/conversations/c-1"))
        #expect(try link("https://example.com/hba1c") == .web)
        // Mac-only pages (Settings, Help), unknown pages, traversal, and files open nothing.
        #expect(try link("rufi:/settings/chat") == .nothing)
        #expect(try link("rufi:/help") == .nothing)
        #expect(try link("rufi:/help/iphone") == .nothing)
        #expect(try link("rufi:/unknown/page") == .nothing)
        #expect(try link("rufi:/../ravi/chat") == .nothing)
        #expect(try link("rufi:/%2e%2e/ravi/chat") == .nothing)
        #expect(try link("rufi://ravi/chat") == .nothing)
        #expect(try link("file:///Users/asha/scan.png") == .nothing)
        #expect(try link("mailto:clinic@example.com") == .nothing)
        // Native routing for briefs, legacy aliases, and rejections.
        #expect(NativePage.of("/people/asha/briefs/brief-a1", person: "asha") == .brief("brief-a1"))
        #expect(NativePage.of("/people/asha/record/result?open=res-a1", person: "asha") == .row(kind: "result", id: "res-a1"))
        #expect(NativePage.of("/people/asha/record/result", person: "asha") == .labResults)
        #expect(NativePage.of("/people/asha/conversations/c-1", person: "asha") == .chat)
        #expect(NativePage.of("/people/asha/documents/doc-1", person: "asha") == .document("doc-1", page: nil))
        #expect(NativePage.of("/people/asha/documents/doc-1?page=4", person: "asha") == .document("doc-1", page: 4))
        #expect(NativePage.of("/help", person: "asha") == nil)
        #expect(NativePage.of("/people/asha/unknown", person: "asha") == nil)
        // Someone else's page is never Asha's.
        #expect(NativePage.of("/people/ravi/record/condition", person: "asha") == nil)
        #expect(NativePage.of("/people/ravi/briefs/brief-r1", person: "asha") == nil)
    }

    /// Mac-only settings links, mailto/email autolinks and other unsupported
    /// links render as plain text while supported links, adjacent formatting
    /// and fenced visual blocks stay intact without re-parsing.
    @Test func unsupportedLinksRenderAsPlainTextWhileSupportedLinksStayClickable() {
        let visualBody = "<p>Chart</p>\n~~~\n<p>After</p>"
        let input = """
        Open [Settings › Chat](rufi:/settings/chat) or [**Settings › Sign-in**](rufi:/settings/sign-in) or [Help](rufi:/help/iphone) or [Missing](rufi:/nowhere).
        Not clickable: [hello@example.com](mailto:hello@example.com), clinic@example.com, [Scan](file:///Users/asha/scan.png), and [Escape](rufi:/../ravi/chat).
        Adjacent italics: _one_*two*.
        Clickable: [Report](rufi:/documents/doc-1), [Brief](rufi:/briefs/brief-a1), [Condition](rufi:/record/condition?open=cond-1), [Query](https://example.com/a?x=1&amp;amp;y=2), [Plain HTTP](http://example.com/info).
        Code stays: `[Settings](rufi:/settings/chat)`
        Breaks: first<br class="line">  second<br>  third

        ~~~~rufi-visual `meta`
        \(visualBody)
        ~~~~
        """
        let original = MarkdownContent(input).renderHTML()
        let html = ReplyLink.markdownContent(for: input).renderHTML()
        #expect(!html.contains(#"href="rufi:/settings/chat""#))
        #expect(!html.contains(#"href="rufi:/settings/sign-in""#))
        #expect(!html.contains(#"href="rufi:/help/iphone""#))
        #expect(!html.contains(#"href="rufi:/nowhere""#))
        #expect(!html.contains(#"href="mailto:hello@example.com""#))
        #expect(!html.contains(#"href="mailto:clinic@example.com""#))
        #expect(!html.contains(#"href="file:///Users/asha/scan.png""#))
        #expect(!html.contains(#"href="rufi:/../ravi/chat""#))
        #expect(html.contains("Settings › Chat"))
        #expect(html.contains("<strong>Settings › Sign-in</strong>"))
        #expect(html.contains("Help"))
        #expect(html.contains("Missing"))
        #expect(html.contains("hello@example.com"))
        #expect(html.contains("clinic@example.com"))
        #expect(html.contains("Scan"))
        #expect(html.contains("Escape"))
        #expect(original.contains("<em>one</em><em>two</em>"))
        #expect(html.contains("<em>one</em><em>two</em>"))
        #expect(html.contains(#"<a href="rufi:/documents/doc-1">Report</a>"#))
        #expect(html.contains(#"<a href="rufi:/briefs/brief-a1">Brief</a>"#))
        #expect(html.contains(#"<a href="rufi:/record/condition?open=cond-1">Condition</a>"#))

        // Brief body parity (`links: false`): every link unwraps to plain text.
        let briefHtml = ReplyLink.markdownContent(
            for: "See [**Report**](rufi:/documents/doc-1) and [Example](https://example.com).",
            links: false
        ).renderHTML()
        #expect(!briefHtml.contains("<a "))
        #expect(briefHtml.contains("<strong>Report</strong>"))
        #expect(briefHtml.contains("Example"))
        #expect(html.contains(#"<a href="https://example.com/a?x=1&amp;amp;y=2">Query</a>"#))
        #expect(original.contains(#"<a href="https://example.com/a?x=1&amp;amp;y=2">Query</a>"#))
        #expect(html.contains(#"<a href="http://example.com/info">Plain HTTP</a>"#))
        #expect(html.contains("<code>[Settings](rufi:/settings/chat)</code>"))
        #expect(html.contains("Breaks: first<br />\nsecond<br />\nthird"))
        #expect(!html.contains(#"class="line""#))
        #expect(html.contains("&lt;p&gt;Chart&lt;/p&gt;\n~~~\n&lt;p&gt;After&lt;/p&gt;"))
        #expect(Visuals.scan(input) == [Visuals.Block(html: visualBody, whole: true)])

        let breakTable = """
        Open [Settings](rufi:/settings/chat)

        | Note |
        | --- |
        | first<br class="line">  second<br>  third |
        """
        let expectedBreakTable = MarkdownContent {
            Paragraph {
                "Open "
                "Settings"
            }
            TextTable(["row"]) {
                TextTableColumn(title: { "Note" }) { _ in
                    "first"
                    LineBreak()
                    "second"
                    LineBreak()
                    "third"
                }
            }
        }
        #expect(ReplyLink.markdownContent(for: breakTable) == expectedBreakTable)
    }

    /// A card of a kind the iPhone doesn't draw reads as its words: the
    /// chat around it still reads.
    @Test func aCardOfAKindTheIPhoneDoesntDrawShowsItsWords() throws {
        let later = try Self.card(#"{"kind":"date","key":"Next scan","question":"Which day suits you?"}"#)
        #expect(later.kind == "question" && later.question == nil)
        #expect(later.text.hasPrefix("**Next visit**"))
    }

    /// An answer is the pairing's own: a tap after its pairing ended keeps
    /// nothing.
    @Test func aLateAnswerNeverGoesToTheNextPairing() throws {
        let pending = Pending(file: PendingTests.file())
        let card = try Self.card(Self.visit)
        let chat = ChatModel(door: Door(origin: URL(string: "https://chat.test")!, key: "a-key"), person: "asha",
                             pending: pending)
        chat.take(.update(revision: 1, entries: [card], turns: [], chat: nil))
        #expect(chat.openQuestion?.id == card.id)
        pending.clear()
        chat.answer(0, on: card)
        #expect(pending.messages.isEmpty)
    }

    @Test func chatCacheRoundTripsExcludesBackupsAndIsolatesPairings() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "chat-cache-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = Self.pairing()
        let known = try Self.card(Self.visit, id: "q-known", seq: 2)
        let unknown = try Self.card(#"{"kind":"date","key":"Next scan","question":"Which day?"}"#, id: "q-unknown", seq: 3)
        let page = Self.page(entries: [Self.entry(id: "m-1", seq: 1, kind: "message", text: "Hello"), known, unknown],
                             turns: [Self.turn(id: "t-1", status: "completed")], before: 1)

        cache.save(page, for: asha)
        #expect(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)

        let loaded = try #require(cache.load(for: asha))
        #expect(loaded.revision == page.revision)
        #expect(loaded.chat == page.chat)
        #expect(loaded.turns == page.turns)
        #expect(loaded.before == page.before)
        #expect(loaded.entries.map(\.id) == ["m-1", "q-known", "q-unknown"])
        #expect(loaded.entries[1].question == known.question)
        #expect(loaded.entries[2].question == nil)

        for other in [Self.pairing(app: "app-other"), Self.pairing(person: "ravi"), Self.pairing(folder: "folder-other")] {
            cache.save(page, for: asha)
            #expect(cache.load(for: other) == nil)
            #expect(cache.load(for: asha) == nil)
        }

        cache.saveHeights(["entry-1:0": 264, "entry-2:0": 312], for: asha)
        #expect(cache.loadHeights(for: asha) == ["entry-1:0": 264, "entry-2:0": 312])
        #expect(cache.loadHeights(for: Self.pairing(person: "ravi")).isEmpty)
        #expect(cache.loadHeights(for: asha).isEmpty)
    }

    @Test func offlineColdOpenShowsCachedChatReadOnlyAndUnpairWipesWithoutResurrection() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "chat-cache-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let pending = Pending(file: PendingTests.file())
        let asha = Self.pairing()
        let question = try Self.card(Self.visit, id: "q-visit", seq: 2)
        let page = Self.page(entries: [Self.entry(id: "m-1", seq: 1, kind: "message", text: "How is my HbA1c?"), question],
                             turns: [], before: nil)
        cache.save(page, for: asha)

        let chat = ChatModel(door: Door(origin: asha.origin, key: "a-key"), person: asha.person.id,
                             pending: pending, cache: cache, pairing: asha)
        #expect(!chat.transcript.lines().isEmpty)
        #expect(chat.status == .loading && !chat.loaded && chat.readOnly)
        #expect(chat.openQuestion?.id == question.id)

        // Cached question card cannot be answered until the live stream syncs.
        chat.answer(0, on: question)
        #expect(pending.messages.isEmpty)

        // Live snapshot opens and arms a streaming save; unpair wipes without resurrecting the file.
        chat.take(.snapshot(page))
        #expect(chat.status == .open && !chat.readOnly)
        chat.take(.update(revision: 2, entries: [], turns: [Self.turn(id: "t-live", status: "running")], chat: nil))
        chat.end()
        cache.clear()
        chat.close()
        chat.take(.update(revision: 3, entries: [], turns: [Self.turn(id: "t-live", status: "completed")], chat: nil))
        #expect(cache.load(for: asha) == nil)
        #expect(!FileManager.default.fileExists(atPath: folder.path))
    }

    @Test func waitingRowHidesSendOnSignedOutAndOffersSignInOnlyForCodex() {
        let codexHold = QueueItem(id: "q-1", origin: "person", text: "Check labs", state: "waiting",
                                  held: "signed_out", heldText: Words.codexSignedOut, holdId: nil, refs: [])
        let claudeHold = QueueItem(id: "q-2", origin: "person", text: "Check labs", state: "waiting",
                                   held: "signed_out", heldText: Words.claudeSignedOut, holdId: nil, refs: [])
        let failedHold = QueueItem(id: "q-3", origin: "person", text: "Check labs", state: "waiting",
                                   held: "failed", heldText: "Network error", holdId: nil, refs: [])

        #expect(WaitingRow.isCodexSignedOutHold(codexHold, chatModel: "gpt-6-astra"))
        #expect(!WaitingRow.isCodexSignedOutHold(claudeHold, chatModel: "gpt-6-astra"))
        #expect(WaitingRow.actions(codexHold, running: false, canSignInCodex: true) == [.signIn, .edit, .remove])
        #expect(WaitingRow.actions(claudeHold, running: false, canSignInCodex: false) == [.edit, .remove])
        #expect(WaitingRow.actions(failedHold, running: false, canSignInCodex: false) == [.send, .edit, .remove])
    }

    @Test func structuredHeldProviderDrivesSignInRegardlessOfErrorWording() async throws {
        // 1) Queue decoding and holds: structured heldProvider wins over arbitrary or misleading text,
        //    while older Macs omitting heldProvider still decode and fall back cleanly.
        let decodedQueue = try JSONDecoder().decode(Queue.self, from: Data("""
        {"items":[
          {"id":"q-codex","origin":"person","text":"Check labs","state":"waiting","held":"signed_out","heldText":"Bitte anmelden","heldProvider":"codex","holdId":null,"refs":[]},
          {"id":"q-claude","origin":"person","text":"Check labs","state":"waiting","held":"signed_out","heldText":"You're signed out. Sign in with ChatGPT to chat.","heldProvider":"claude","holdId":null,"refs":[]},
          {"id":"q-ag","origin":"person","text":"Check labs","state":"waiting","held":"signed_out","heldText":"Non-English notice","heldProvider":"antigravity","holdId":null,"refs":[]},
          {"id":"q-legacy","origin":"person","text":"Check labs","state":"waiting","held":"signed_out","heldText":"You're signed out. Sign in with ChatGPT to chat.","holdId":null,"refs":[]}
        ]}
        """.utf8))
        #expect(decodedQueue.items.map(\.heldProvider) == ["codex", "claude", "antigravity", nil])
        #expect(WaitingRow.isCodexSignedOutHold(decodedQueue.items[0], chatModel: "claude-opus-5-5"))
        #expect(!WaitingRow.isCodexSignedOutHold(decodedQueue.items[1], chatModel: "gpt-6-astra"))
        #expect(!WaitingRow.isCodexSignedOutHold(decodedQueue.items[2], chatModel: "gpt-6-astra"))
        #expect(WaitingRow.isCodexSignedOutHold(decodedQueue.items[3], chatModel: "claude-opus-5-5"))

        #expect(Words.signedOutProvider(of: "Bitte anmelden", provider: "codex") == "codex")
        #expect(Words.signedOutProvider(of: Words.codexSignedOut, provider: "claude") == "claude")
        #expect(Words.signedOutProvider(of: "Arbitrary text", provider: "antigravity") == "antigravity")
        #expect(Words.isCodexSignedOut("Bitte anmelden", provider: "codex"))
        #expect(!Words.isCodexSignedOut(Words.codexSignedOut, provider: "claude"))
        #expect(!Words.isCodexSignedOut("Arbitrary text", provider: "antigravity"))

        // 2) Direct HTTP 409 chat send and question answer refusals with structured heldProvider.
        let host = "held-provider-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var refusalPayload = #"{"error":"Bitte anmelden","heldProvider":"codex"}"#
        let statusPayload = #"{"codex":{"state":"signed_in","account":"asha@example.com","text":null},"claude":{"state":"signed_in","account":null,"text":null},"antigravity":{"state":"signed_out","account":null,"text":null}}"#
        StandInDoor.register(host: host) { request in
            lock.withLock {
                switch (request.httpMethod, request.url?.path()) {
                case ("GET", "/api/status"):
                    return (200, statusPayload)
                case ("GET", "/api/people/asha/chat/draft"), ("PUT", "/api/people/asha/chat/draft"):
                    return (200, #"{"text":"","refs":[]}"#)
                case ("GET", "/api/people/asha/chat/queue"), ("GET", "/api/people/asha/chat/agents"):
                    return (200, #"{"items":[]}"#)
                case ("POST", "/api/people/asha/chat/messages"):
                    return (409, refusalPayload)
                default:
                    return (200, #"{}"#)
                }
            }
        }
        defer { StandInDoor.unregister(host: host) }

        let door = Door(origin: URL(string: "https://\(host)")!, key: "a-key")
        let pending = Pending(file: PendingTests.file())
        let chat = ChatModel(door: door, person: "asha", pending: pending)
        await chat.readStatus()
        #expect(chat.signedIn.contains("codex"))
        #expect(chat.signedIn.contains("claude"))
        await chat.load()

        // Codex refusal with non-English text marks Codex signed out, enables Sign in, and clears once signed back in.
        chat.typed("Check my HbA1c")
        chat.send()
        for _ in 0..<50 {
            if chat.said != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(chat.said == "Bitte anmelden")
        #expect(chat.saidProvider == "codex")
        #expect(chat.canSignInCodex)
        #expect(!chat.signedIn.contains("codex"))

        await chat.readStatus(confirmed: ["codex"])
        #expect(chat.said == nil)
        #expect(chat.saidProvider == nil)
        #expect(!chat.canSignInCodex)

        // Claude refusal with misleading ChatGPT text marks Claude signed out and does NOT offer ChatGPT Sign In.
        lock.withLock {
            refusalPayload = #"{"error":"You're signed out. Sign in with ChatGPT to chat.","heldProvider":"claude"}"#
        }
        chat.typed("Try again on Claude")
        chat.send()
        for _ in 0..<50 {
            if chat.said != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(chat.saidProvider == "claude")
        #expect(!chat.canSignInCodex)
        #expect(!chat.signedIn.contains("claude"))

        // Question panel refusal with structured heldProvider "codex" and non-English text.
        let questionPending = Pending(file: PendingTests.file())
        let quote = Chip(ref: Pointer(type: "question", id: "q-locale", answer: nil),
                         label: "HbA1c", detail: "Rufi AI's question")
        try questionPending.add("Save it", refs: [quote], kind: nil)
        _ = try await questionPending.send(for: questionPending.generation) { (_: PendingMessage) async throws(Door.Problem) in
            throw Door.Problem.signedOut("Anmeldung erforderlich", provider: "codex")
        }
        #expect(questionPending.messages.first?.refused == "Anmeldung erforderlich")
        #expect(questionPending.messages.first?.refusedProvider == "codex")

        let questionChat = ChatModel(door: door, person: "asha", pending: questionPending)
        await questionChat.load()
        #expect(!questionChat.signedIn.contains("codex"))
        #expect(questionChat.answerLine(for: "q-locale") == "Anmeldung erforderlich")
        #expect(questionChat.canSignInCodexAnswer(for: "q-locale"))

        await questionChat.readStatus(confirmed: ["codex"])
        #expect(questionChat.answerLine(for: "q-locale") == nil)
        #expect(!questionChat.canSignInCodexAnswer(for: "q-locale"))
    }

    @Test func signInModelPollsToDoneCancelsMidStartAndIsolatesPairings() async throws {
        let lock = NSLock()
        let pairing = Self.pairing()

        // 1) Polls waiting -> done, calls onDone once, and disappear() after done does NOT cancel.
        let doneHost = "signin-flow-\(UUID().uuidString.lowercased()).test"
        nonisolated(unsafe) var cancels = 0
        StandInDoor.register(host: doneHost) { request in
            lock.withLock {
                switch (request.httpMethod, request.url?.path()) {
                case ("POST", "/api/signin"):
                    return (200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-1234","error":null}"#)
                case ("GET", "/api/signin"):
                    return (200, #"{"provider":"codex","state":"done","link":null,"code":null,"error":null}"#)
                case ("POST", "/api/signin/cancel"):
                    cancels += 1
                    return (200, #"{"provider":null,"state":"idle","link":null,"code":null,"error":null}"#)
                default:
                    return (404, #"{"error":"Not found."}"#)
                }
            }
        }
        defer { StandInDoor.unregister(host: doneHost) }

        var doneCount = 0
        let doneModel = SignInModel(
            door: Door(origin: URL(string: "https://\(doneHost)")!, key: "a-key"),
            pairing: pairing,
            isCurrent: { true },
            pollInterval: .milliseconds(20),
            onDone: { doneCount += 1 }
        )
        await doneModel.start()
        #expect(doneModel.phase == .waiting(link: "https://auth.openai.com/codex/device", code: "FICT-1234"))
        for _ in 0..<50 where doneModel.phase != .done {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(doneModel.phase == .done)
        #expect(doneModel.shouldDismiss)
        #expect(doneCount == 1)
        doneModel.disappear()
        try await Task.sleep(for: .milliseconds(50))
        #expect(lock.withLock { cancels } == 0)

        // 2) Delayed-start cancel: dismissing while POST /api/signin is still awaiting the Mac
        // cancels the admitted waiting attempt once the response arrives.
        let delayedHost = "signin-delayed-\(UUID().uuidString.lowercased()).test"
        nonisolated(unsafe) var releaseStart: (@Sendable (Int, String) -> Void)?
        nonisolated(unsafe) var delayedCancelCalled = false
        StandInDoor.registerAsync(host: delayedHost) { request, reply in
            switch (request.httpMethod, request.url?.path()) {
            case ("POST", "/api/signin"):
                lock.withLock { releaseStart = reply }
            case ("POST", "/api/signin/cancel"):
                lock.withLock { delayedCancelCalled = true }
                reply(200, #"{"provider":null,"state":"idle","link":null,"code":null,"error":null}"#)
            default:
                reply(404, #"{"error":"Not found."}"#)
            }
        }
        defer { StandInDoor.unregister(host: delayedHost) }

        let delayedModel = SignInModel(
            door: Door(origin: URL(string: "https://\(delayedHost)")!, key: "a-key"),
            pairing: pairing,
            isCurrent: { true },
            pollInterval: .seconds(60)
        )
        delayedModel.beginStart()
        for _ in 0..<50 where lock.withLock({ releaseStart == nil }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(lock.withLock { releaseStart != nil })
        delayedModel.disappear()
        let finishStart = lock.withLock { releaseStart }
        finishStart?(200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-5678","error":null}"#)
        for _ in 0..<50 where !lock.withLock({ delayedCancelCalled }) {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(lock.withLock { delayedCancelCalled })

        // 3) Pairing isolation: hold an in-flight poll until the pairing ends, then release "done"
        // and verify neither onDone nor cancelSignIn fires.
        let isoHost = "signin-iso-\(UUID().uuidString.lowercased()).test"
        nonisolated(unsafe) var releasePoll: (@Sendable (Int, String) -> Void)?
        nonisolated(unsafe) var isoCancelCalled = false
        StandInDoor.registerAsync(host: isoHost) { request, reply in
            switch (request.httpMethod, request.url?.path()) {
            case ("POST", "/api/signin"):
                reply(200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-9999","error":null}"#)
            case ("GET", "/api/signin"):
                lock.withLock { releasePoll = reply }
            case ("POST", "/api/signin/cancel"):
                lock.withLock { isoCancelCalled = true }
                reply(200, #"{"provider":null,"state":"idle","link":null,"code":null,"error":null}"#)
            default:
                reply(404, #"{"error":"Not found."}"#)
            }
        }
        defer { StandInDoor.unregister(host: isoHost) }

        var staleDone = false
        var current = true
        let isolatedModel = SignInModel(
            door: Door(origin: URL(string: "https://\(isoHost)")!, key: "a-key"),
            pairing: pairing,
            isCurrent: { current },
            pollInterval: .milliseconds(15),
            onDone: { staleDone = true }
        )
        await isolatedModel.start()
        for _ in 0..<50 where lock.withLock({ releasePoll == nil }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(lock.withLock { releasePoll != nil })
        current = false
        let finishPoll = lock.withLock { releasePoll }
        finishPoll?(200, #"{"provider":"codex","state":"done","link":null,"code":null,"error":null}"#)
        try await Task.sleep(for: .milliseconds(60))
        isolatedModel.disappear()
        try await Task.sleep(for: .milliseconds(40))
        #expect(!staleDone)
        #expect(!lock.withLock { isoCancelCalled })
    }

    @Test func statusStoreDropsOutOfOrderOlderResponseAndReconcilesSignedOutImmediately() async throws {
        let host = "status-order-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var readCount = 0
        nonisolated(unsafe) var releaseFirst: (@Sendable (Int, String) -> Void)?
        nonisolated(unsafe) var releaseThird: (@Sendable (Int, String) -> Void)?
        let signedOutBody = #"{"codex":{"state":"signed_out","account":null,"text":null},"claude":{"state":"signed_in","account":null,"text":null},"antigravity":{"state":"signed_out","account":null,"text":null}}"#
        let signedInBody = #"{"codex":{"state":"signed_in","account":"asha@example.com","text":null},"claude":{"state":"signed_in","account":null,"text":null},"antigravity":{"state":"signed_out","account":null,"text":null}}"#

        StandInDoor.registerAsync(host: host) { request, reply in
            guard request.url?.path() == "/api/status" else {
                reply(404, #"{"error":"Not found."}"#)
                return
            }
            let n = lock.withLock { () -> Int in
                readCount += 1
                return readCount
            }
            if n == 1 {
                lock.withLock { releaseFirst = reply }
            } else if n == 2 {
                reply(200, signedInBody)
            } else if n == 3 {
                lock.withLock { releaseThird = reply }
            } else {
                reply(200, signedInBody)
            }
        }
        defer { StandInDoor.unregister(host: host) }

        let chat = ChatModel(
            door: Door(origin: URL(string: "https://\(host)")!, key: "a-key"),
            person: "asha",
            pending: Pending(file: PendingTests.file())
        )

        // Start read #1 (will return delayed signed_out) and wait until it is in flight.
        let firstTask = Task { await chat.readStatus() }
        for _ in 0..<50 where lock.withLock({ releaseFirst == nil }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        // Start read #2 (returns signed_in immediately).
        await chat.readStatus()
        #expect(chat.signedIn == ["codex", "claude"])

        // Release older read #1 with signed_out: NewestRead must drop it.
        let finishFirst = lock.withLock { releaseFirst }
        finishFirst?(200, signedOutBody)
        await firstTask.value
        #expect(chat.signedIn == ["codex", "claude"])

        // Start read #3 (will return stale signed_in), reconcile signed_out immediately,
        // then release read #3: invalidation must drop the stale signed_in response.
        let thirdTask = Task { await chat.readStatus() }
        for _ in 0..<50 where lock.withLock({ releaseThird == nil }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        chat.providers.markSignedOut("codex")
        #expect(chat.signedIn == ["claude"])
        let finishThird = lock.withLock { releaseThird }
        finishThird?(200, signedInBody)
        await thirdTask.value
        #expect(chat.signedIn == ["claude"])

        // Confirm recovery first, then simulate a Codex turn ending with endReason == "sign_in":
        // an unconfirmed cached signed_in status read started AFTER the turn must keep Codex
        // signed out until recovery is confirmed.
        await chat.readStatus(confirmed: ["codex"])
        #expect(chat.signedIn == ["codex", "claude"])
        let expiredTurn = Turn(
            id: "t-expired", model: "gpt-6-astra", effort: "medium", before: nil,
            status: "failed", endReason: "sign_in",
            endText: "You're signed out. Sign in with ChatGPT to chat.",
            resetsAt: nil, startedAt: "2026-10-10T09:00:00Z",
            endedAt: "2026-10-10T09:00:05Z", stepsGone: nil
        )
        chat.take(.update(
            revision: 2, entries: [], turns: [expiredTurn],
            chat: ChatInfo(model: "gpt-6-astra", effort: "medium", context: nil)
        ))
        #expect(chat.signedIn == ["claude"])
        await chat.readStatus()
        #expect(chat.signedIn == ["claude"])
        await chat.readStatus(confirmed: ["codex"])
        #expect(chat.signedIn == ["codex", "claude"])
    }

    /// A signed-in status refresh arriving before the draft and transcript load
    /// must hide an obsolete Codex notice without removing the durable refused
    /// answer, so a closed question's words and quote still restore to the box.
    @Test func signedInStatusPreservesDurableRefusedQuestionAnswerUntilRestored() async throws {
        let host = "question-preserve-\(UUID().uuidString.lowercased()).test"
        let signedInBody = #"{"codex":{"state":"signed_in","account":"asha@example.com","text":null},"claude":{"state":"signed_in","account":null,"text":null},"antigravity":{"state":"signed_out","account":null,"text":null}}"#
        StandInDoor.register(host: host) { request in
            switch (request.httpMethod, request.url?.path()) {
            case ("GET", "/api/status"):
                return (200, signedInBody)
            case ("GET", "/api/people/asha/chat/draft"), ("PUT", "/api/people/asha/chat/draft"):
                return (200, #"{"text":"","refs":[]}"#)
            case ("GET", "/api/people/asha/chat/queue"), ("GET", "/api/people/asha/chat/agents"):
                return (200, #"{"items":[]}"#)
            default:
                return (200, #"{}"#)
            }
        }
        defer { StandInDoor.unregister(host: host) }

        let pending = Pending(file: PendingTests.file())
        let quote = Chip(ref: Pointer(type: "question", id: "q-visit", answer: nil), label: "Next visit", detail: "Rufi AI's question")
        try pending.add("Book Tuesday morning", refs: [quote], kind: nil)
        _ = try await pending.send(for: pending.generation) { (_: PendingMessage) async throws(Door.Problem) in
            throw Door.Problem.refused("You're signed out. Sign in with ChatGPT to chat.")
        }
        #expect(pending.messages.first?.refused == "You're signed out. Sign in with ChatGPT to chat.")

        let chat = ChatModel(
            door: Door(origin: URL(string: "https://\(host)")!, key: "a-key"),
            person: "asha",
            pending: pending
        )
        // Status arrives signed_in before draft and transcript load: notice hides, record stays durable.
        await chat.readStatus(confirmed: ["codex"])
        #expect(chat.answerLine(for: "q-visit") == nil)
        #expect(pending.messages.count == 1)

        // Draft + snapshot arrive with q-visit already closed (answered on the Mac): words & quote restore.
        await chat.load()
        chat.take(.snapshot(Self.page(entries: [Self.entry(id: "m-1", seq: 1, kind: "message", text: "Done on Mac")], turns: [], before: nil)))
        #expect(chat.text.contains("Book Tuesday morning"))
        #expect(chat.chips.contains { $0.ref == quote.ref })
    }

    @Test func olderPageDoesNotAdvanceStreamRevisionCursor() {
        var transcript = Transcript()
        let chat = ChatInfo(model: "gpt-6-astra", effort: "medium", context: nil)
        let latest = ChatPage(
            revision: 20,
            chat: chat,
            entries: [Self.entry(id: "e-2", seq: 2, kind: "reply", text: "Hello")],
            turns: [],
            before: 2
        )
        transcript.apply(.snapshot(latest))
        #expect(transcript.streamRevision == 20)

        let older = ChatPage(
            revision: 21,
            chat: chat,
            entries: [Self.entry(id: "e-1", seq: 1, kind: "message", text: "Earlier")],
            turns: [],
            before: nil
        )
        transcript.addOlder(older, window: transcript.window)
        #expect(transcript.streamRevision == 20)
        #expect(transcript.page()?.revision == 20)

        transcript.apply(.delta(revision: 21, entryId: "e-2", text: " world", updatedAt: "2026-10-10T09:00:02Z", status: "done"))
        #expect(transcript.streamRevision == 21)
        #expect(transcript.entries["e-2"]?.text == "Hello world")
        #expect(transcript.entries["e-2"]?.status == "done")
    }

    @Test func characterReferenceEmailAutolinkRespectsAllowlistAndDisabledLinks() {
        let input = "Contact nurse&#64;example.com"
        let withLinks = ReplyLink.markdownContent(for: input, links: true).renderHTML()
        let withoutLinks = ReplyLink.markdownContent(for: input, links: false).renderHTML()
        #expect(!withLinks.contains("<a "))
        #expect(!withLinks.contains("mailto:"))
        #expect(withLinks.contains("nurse@example.com"))
        #expect(!withoutLinks.contains("<a "))
        #expect(!withoutLinks.contains("mailto:"))
        #expect(withoutLinks.contains("nurse@example.com"))
    }

    @Test func splitBlocksPreservesNestedVisualsIndentedCodeBlocksAndMultilineRefs() {
        let nestedVisual = """
        - Item one

          ```rufi-visual
          <div>chart</div>
          ```

        After list.
        """
        let nestedSplit = ReplyFlow.splitBlocks(nestedVisual)
        #expect(nestedSplit.completed.count == 1)
        #expect(nestedSplit.completed[0].contains("- Item one"))
        #expect(nestedSplit.completed[0].contains("```rufi-visual"))
        #expect(nestedSplit.live == "After list.")

        let indentedCode = """
            line one

            line two

        After code.
        """
        let codeSplit = ReplyFlow.splitBlocks(indentedCode)
        #expect(codeSplit.completed.count == 1)
        #expect(codeSplit.completed[0].contains("line one"))
        #expect(codeSplit.completed[0].contains("line two"))
        #expect(codeSplit.live == "After code.")

        let multilineRef = """
        See [the
        link].

        [the
        link]: https://example.com
        """
        let refSplit = ReplyFlow.splitBlocks(multilineRef)
        #expect(refSplit.completed.isEmpty)
        #expect(refSplit.live == multilineRef)
    }

    @Test func finishedBlocksShowsClosedVisualImmediatelyAndHandlesCRLFAndBareCR() {
        let closedVisual = """
        Summary first.

        ```rufi-visual
        <div>chart</div>
        ```
        """
        #expect(ReplyFlow.finishedBlocks(closedVisual) == closedVisual)
        let closedSplit = ReplyFlow.splitBlocks(closedVisual)
        #expect(closedSplit.completed.count == 2)
        #expect(closedSplit.live.isEmpty)

        let onlyClosedVisual = "```rufi-visual\n<div>solo</div>\n```"
        #expect(ReplyFlow.finishedBlocks(onlyClosedVisual) == onlyClosedVisual)

        let openVisual = "Summary first.\n\n```rufi-visual\n<div>still streaming"
        #expect(ReplyFlow.finishedBlocks(openVisual) == "Summary first.")
        let openSplit = ReplyFlow.splitBlocks(openVisual)
        #expect(openSplit.completed == ["Summary first."])
        #expect(openSplit.live == "```rufi-visual\n<div>still streaming")

        let crlf = "First paragraph.\r\n\r\nSecond in progress"
        #expect(ReplyFlow.finishedBlocks(crlf) == "First paragraph.")
        let crlfSplit = ReplyFlow.splitBlocks(crlf)
        #expect(crlfSplit.completed == ["First paragraph."])
        #expect(crlfSplit.live == "Second in progress")

        let crlfVisual = "```rufi-visual\r\n<div>crlf chart</div>\r\n```"
        #expect(ReplyFlow.finishedBlocks(crlfVisual) == crlfVisual)

        let bareCR = "First paragraph.\r\rSecond paragraph."
        #expect(ReplyFlow.finishedBlocks(bareCR) == "First paragraph.")
        let crSplit = ReplyFlow.splitBlocks(bareCR)
        #expect(crSplit.completed == ["First paragraph."])
        #expect(crSplit.live == "Second paragraph.")
    }

    @Test func friendlyStepMapsRawToolsAndPathsToPlainEnglish() {
        #expect(Words.friendlyStep(text: "rufi.get_device_trends", detail: #"{"metric":"sleep"}"#, activity: "tool", status: "done")
            == "Checked health device trends")
        #expect(Words.friendlyStep(text: "mcp__rufi__get_device_window", detail: nil, activity: "tool", status: "done")
            == "Checked health device details")
        #expect(Words.friendlyStep(text: "rufi.get_device_readings", detail: nil, activity: "tool", status: "done")
            == "Checked health device readings")
        #expect(Words.friendlyStep(text: "rufi.query_health_data", detail: nil, activity: "tool", status: "done")
            == "Queried health data")
        #expect(Words.friendlyStep(text: "Checking 2025 creatinine trend", detail: #"{"kind":"result"}"#, activity: "tool", status: "running")
            == "Checking 2025 creatinine trend")
        #expect(Words.friendlyStep(text: "Searched: HbA1c reference range", detail: nil, activity: "web_search", status: "done")
            == "Searched: HbA1c reference range")
        #expect(Words.friendlyStep(text: "rufi.get_records", detail: nil, activity: "tool", status: "done")
            == "Checked health record")
        #expect(Words.friendlyStep(text: "rufi.get_overview", detail: nil, activity: "tool", status: "done")
            == "Checked health record")
        #expect(Words.friendlyStep(text: "rufi.save_changes", detail: nil, activity: "tool", status: "done")
            == "Updated health record")
        #expect(Words.friendlyStep(text: "rufi.save_changes", detail: nil, activity: "tool", status: "running")
            == "Updating health record")
        #expect(Words.friendlyStep(text: "rufi.save_changes", detail: nil, activity: "tool", status: "failed")
            == "Couldn't update health record")
        #expect(Words.friendlyStep(text: "mcp__rufi__save_changes", detail: nil, activity: "tool", status: "failed")
            == "Couldn't update health record")
        #expect(Words.friendlyStep(text: "rufi.log_dose", detail: nil, activity: "tool", status: "done")
            == "Logged medicine dose")
        #expect(Words.friendlyStep(text: "rufi.log_dose", detail: nil, activity: "tool", status: "running")
            == "Logging medicine dose")
        #expect(Words.friendlyStep(text: "rufi.log_dose", detail: nil, activity: "tool", status: "failed")
            == "Couldn't log medicine dose")

        // Commands never substring-match Rufi tool names like `save_changes`.
        #expect(Words.friendlyStep(text: "cat ./tools/save_changes.ts", detail: "exit 0", activity: "command", status: "done")
            == "Ran analysis")
        #expect(Words.friendlyStep(text: "cat ./tools/save_changes.ts", detail: nil, activity: "command", status: "running")
            == "Running analysis")
        #expect(Words.friendlyStep(text: "cat ./tools/save_changes.ts", detail: "exit 1", activity: "command", status: "failed")
            == "Analysis failed")
        #expect(Words.friendlyStep(text: "python3 -c 'import json; print(1)'", detail: "exit 0", activity: "command", status: "done")
            == "Ran analysis")

        // Exact structured Rufi tool slugs only: non-Rufi or lookalike slugs never claim record writes.
        #expect(Words.friendlyStep(text: "other.save_changes", detail: nil, activity: "tool", status: "done")
            != "Updated health record")
        #expect(Words.friendlyStep(text: "rufi.save_changes_extra", detail: nil, activity: "tool", status: "done")
            != "Updated health record")

        // Entry and Step overloads forward `status` into the compact Activity label.
        let failedSave = Entry(
            id: "e-save", seq: 10, turnId: "t-1", kind: "activity", text: "rufi.save_changes",
            activity: "tool", detail: nil, status: "failed",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        #expect(Words.friendlyStep(failedSave) == "Couldn't update health record")
        #expect(Words.friendlyStep(Step(failedSave)) == "Couldn't update health record")

        #expect(Words.friendlyStep(text: "File ../antigravity/tools/get_device_trends.json", detail: nil, activity: nil)
            == "Checked tools")
        #expect(Words.friendlyStep(text: "ToolSearch", detail: "save_changes", activity: "other", status: "running")
            == "Checking tools")
        #expect(Words.friendlyStep(text: "tool_search", detail: "save_changes", activity: "other", status: "done")
            == "Checked tools")
        #expect(Words.isInternalPlumbing(kind: "activity", activity: "other", text: "ToolSearch", detail: "save_changes"))
        #expect(Words.isInternalPlumbing(kind: "activity", activity: nil, text: "tool_search", detail: "save_changes"))
        #expect(!Words.isInternalPlumbing(kind: "activity", activity: "other", text: "Read work/glucose-schema.json", detail: nil))
        #expect(!Words.isInternalPlumbing(kind: "activity", activity: "other", text: "Read", detail: "/Users/asha/.rufi/work/glucose-schema.json"))
        #expect(Words.friendlyStep(text: "Read work/glucose-schema.json", detail: nil, activity: "other", status: "done")
            == "Read file")
        #expect(Words.friendlyStep(text: "HbA1c reference range", detail: nil, activity: "web_search", status: "done")
            == "Searched: HbA1c reference range")
        #expect(Words.friendlyStep(text: "HbA1c reference range", detail: nil, activity: "web_search", status: "running")
            == "Searching: HbA1c reference range")
        #expect(Words.friendlyStep(text: "HbA1c reference range", detail: nil, activity: "web_search", status: "failed")
            == "Search failed: HbA1c reference range")
        #expect(Words.friendlyStep(text: "Comparing 7-day sleep average", detail: nil, activity: "note")
            == "Comparing 7-day sleep average")

        // Short model names for the floating composer pill.
        #expect(Words.shortModel("gemini-4-neon") == "Neon")
        #expect(Words.shortModel("gpt-6-astra") == "Astra")
        #expect(Words.shortModel("claude-opus-5-5") == "Opus")
        #expect(Words.shortModel("custom-model") == "custom-model")

        // My Health, legacy Browse, Signals, Visit briefs, Apple Health, and Profile routes stay person-scoped.
        #expect(NativePage.of(Navigator.myHealthPath("asha"), person: "asha") == .browse)
        #expect(NativePage.of(Navigator.browsePath("asha"), person: "asha") == .browse)
        #expect(NativePage.of(Navigator.signalsPath("asha"), person: "asha") == .signals)
        #expect(
            NativePage.of(Navigator.signalPath("asha", metric: "blood_pressure", producer: "com.omron"), person: "asha")
                == .signalDetail("blood_pressure", sourceId: nil, producerId: "com.omron")
        )
        #expect(
            NativePage.of(Navigator.signalPath("asha", metric: "workout", source: "src-1"), person: "asha")
                == .signalDetail("workout", sourceId: "src-1", producerId: nil)
        )
        #expect(NativePage.of("/people/asha/signals/not_a_metric", person: "asha") == nil)
        #expect(NativePage.of(Navigator.signalPath("ravi", metric: "blood_pressure"), person: "asha") == nil)
        #expect(NativePage.of(Navigator.briefsPath("asha"), person: "asha") == .briefs)
        #expect(NativePage.of(Navigator.healthPath("asha"), person: "asha") == .health)
        #expect(NativePage.of(Navigator.profilePath("asha"), person: "asha") == .profile)
        #expect(NativePage.of(Navigator.myHealthPath("ravi"), person: "asha") == nil)
        #expect(NativePage.of(Navigator.browsePath("ravi"), person: "asha") == nil)
        #expect(NativePage.of(Navigator.signalsPath("ravi"), person: "asha") == nil)
        #expect(NativePage.of(Navigator.briefsPath("ravi"), person: "asha") == nil)
    }

    @Test func unpinnedAnchorPreservesFinalOlderPageAndCoastingResizes() throws {
        let asha = Self.pairing()
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        func makeRows(
            includeEarlier: Bool,
            dayId: String,
            entries: [(id: String, text: String)]
        ) -> [ChatCollectionRow] {
            var rows: [ChatCollectionRow] = []
            if includeEarlier {
                rows.append(ChatCollectionRow(id: .earlier, signature: 1, payload: .earlier(.idle)))
            }
            rows.append(ChatCollectionRow(id: .line(.day(dayId)), signature: dayId.hashValue, payload: .line(.day(dayId))))
            for item in entries {
                rows.append(ChatCollectionRow(
                    id: .replyBlock(entryId: item.id, blockIndex: 0),
                    signature: item.text.hashValue,
                    payload: .nativeMarkdown(entryId: item.id, blockIndex: 0, text: item.text)
                ))
            }
            return rows
        }

        func makeView(rows: [ChatCollectionRow], canLoadOlder: Bool) -> ChatCollectionView {
            ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: ChatBottomKey(lastLine: nil, lastLineLength: 0, outgoingIDs: [], starting: false),
                canLoadOlder: canLoadOlder,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
        }

        // (a) Final older page: [Earlier, Day(B), B, ...] -> [Day(A), A, B, ...] where B stays at index 2.
        let fillerText = String(repeating: "Steady daily health notes across the week. ", count: 6)
        let initialEntries = [
            (id: "b", text: "Anchor message B that stays at index 2 after final older load."),
            (id: "c", text: fillerText),
            (id: "d", text: fillerText),
            (id: "e", text: fillerText),
            (id: "f", text: fillerText),
        ]
        let initialRows = makeRows(includeEarlier: true, dayId: "b", entries: initialEntries)
        let firstView = makeView(rows: initialRows, canLoadOlder: true)
        let coordinator = firstView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 420)
        coordinator.applyUpdate(firstView)
        let layout = try #require(coordinator.layout)

        // Unpin near the top so B is visible at index 2.
        coordinator.scrollViewWillBeginDragging(collectionView)
        collectionView.contentOffset = CGPoint(x: 0, y: -40)
        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: false)
        #expect(!coordinator.isPinned)

        let bID = ChatCollectionRow.ID.replyBlock(entryId: "b", blockIndex: 0)
        #expect(layout.indexByID[bID] == 2)
        let bFrameBefore = try #require(layout.frame(for: bID))
        let bScreenYBefore = bFrameBefore.minY - collectionView.contentOffset.y

        let finalPageEntries = [(id: "a", text: fillerText)] + initialEntries
        let finalPageRows = makeRows(includeEarlier: false, dayId: "a", entries: finalPageEntries)
        coordinator.applyUpdate(makeView(rows: finalPageRows, canLoadOlder: false))

        #expect(layout.indexByID[bID] == 2)
        let bFrameAfter = try #require(layout.frame(for: bID))
        #expect(bFrameAfter.minY > bFrameBefore.minY)
        let bScreenYAfter = bFrameAfter.minY - collectionView.contentOffset.y
        #expect(abs(bScreenYAfter - bScreenYBefore) < 0.01)

        // (b) Above-viewport height change while coasting preserves visible anchor with 0.0 pt drift.
        let cID = ChatCollectionRow.ID.replyBlock(entryId: "c", blockIndex: 0)
        let cFrameBeforeCoast = try #require(layout.frame(for: cID))
        coordinator.scrollViewWillBeginDragging(collectionView)
        collectionView.contentOffset = CGPoint(x: 0, y: cFrameBeforeCoast.minY - 59)
        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: true)
        #expect(coordinator.isUserDragging)
        #expect(!coordinator.isPinned)

        let cScreenYBeforeCoast = cFrameBeforeCoast.minY - collectionView.contentOffset.y
        let grownAEntries = [(id: "a", text: fillerText + "\n\n" + fillerText + "\n\n" + fillerText)] + initialEntries
        let grownARows = makeRows(includeEarlier: false, dayId: "a", entries: grownAEntries)
        coordinator.applyUpdate(makeView(rows: grownARows, canLoadOlder: false))

        let cFrameAfterCoast = try #require(layout.frame(for: cID))
        #expect(cFrameAfterCoast.minY > cFrameBeforeCoast.minY)
        let cScreenYAfterCoast = cFrameAfterCoast.minY - collectionView.contentOffset.y
        #expect(abs(cScreenYAfterCoast - cScreenYBeforeCoast) < 0.01)

        // Direct asynchronous height report for an above-viewport row while coasting also holds 0.0 pt drift.
        let aID = ChatCollectionRow.ID.replyBlock(entryId: "a", blockIndex: 0)
        let aRow = try #require(grownARows.first { $0.id == aID })
        let aHeightBefore = try #require(layout.frame(for: aID)).height
        let widthToken = Int(layout.contentWidth.rounded())
        coordinator.handleRowHeightChange(aID, signature: aRow.signature, width: widthToken, newHeight: aHeightBefore + 90)
        let cFrameAfterAsync = try #require(layout.frame(for: cID))
        #expect(abs((cFrameAfterAsync.minY - collectionView.contentOffset.y) - cScreenYBeforeCoast) < 0.01)
    }

    @Test func pinnedBottomReconcilesOnNoStepStreamingWholeReplyBoundsChangeAndDropsStaleHeights() throws {
        let asha = Self.pairing()
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        func makeView(
            transcript: Transcript,
            rows: [ChatCollectionRow],
            bottomKey: ChatBottomKey
        ) -> ChatCollectionView {
            ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
        }

        // (a) No-step running turn: `.activity` stays pinned above the streaming reply while the reply grows.
        let filler = String(repeating: "Long steady clinical summary paragraph covering recent trends. ", count: 6)
        let initialEntries = [
            Self.entry(id: "m-1", seq: 1, kind: "message", text: filler),
            Self.entry(id: "m-2", seq: 2, kind: "message", text: filler),
            Entry(
                id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "First paragraph.",
                activity: nil, detail: nil, status: "running",
                createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:01Z",
                refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
            ),
        ]
        shell.chat.take(.snapshot(Self.page(entries: initialEntries, turns: [Self.turn(id: "t-1", status: "running")], before: nil)))
        let lines1 = shell.chat.transcript.lines()
        let activityIdx1 = try #require(lines1.firstIndex(of: .activity("t-1")))
        let replyIdx1 = try #require(lines1.firstIndex(of: .entry("r-1")))
        #expect(activityIdx1 < replyIdx1)
        let rows1 = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines1, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: "t-1"
        )
        let key1 = ChatView.bottomKey(transcript: shell.chat.transcript, lines: lines1, outgoing: [], starting: false)

        let view1 = makeView(transcript: shell.chat.transcript, rows: rows1, bottomKey: key1)
        let coordinator = view1.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 360)
        coordinator.applyUpdate(view1)
        let layout = try #require(coordinator.layout)
        #expect(coordinator.isPinned)

        let maxOffsetBefore = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)
        #expect(abs(collectionView.contentOffset.y - maxOffsetBefore) <= 1)

        // Grow the streaming reply by several paragraphs while `.activity("t-1")` remains pinned above it.
        let longStreamingReply = Array(repeating: filler, count: 4).joined(separator: "\n\n")
        shell.chat.take(.update(
            revision: 2,
            entries: [Entry(
                id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: longStreamingReply,
                activity: nil, detail: nil, status: "running",
                createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:02Z",
                refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
            )],
            turns: [Self.turn(id: "t-1", status: "running")],
            chat: nil
        ))
        let lines2 = shell.chat.transcript.lines()
        let rows2 = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines2, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: "t-1"
        )
        let key2 = ChatView.bottomKey(transcript: shell.chat.transcript, lines: lines2, outgoing: [], starting: false)
        #expect(key2 != key1)
        coordinator.applyUpdate(makeView(transcript: shell.chat.transcript, rows: rows2, bottomKey: key2))

        let maxOffsetAfterStream = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)
        #expect(maxOffsetAfterStream > maxOffsetBefore)
        #expect(abs(collectionView.contentOffset.y - maxOffsetAfterStream) <= 1)

        // (b) Whole Reply status-only transition (streaming -> status == "done" while turn is still running).
        shell.chat.apply(Door.Settings(colour: "sage", activity: "working", whileReplying: "steer", replyFlow: "whole"))
        let stepEntry = Entry(
            id: "s-2", seq: 4, turnId: "t-2", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:01:00Z", updatedAt: "2026-10-10T09:01:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let wholeStreaming = Entry(
            id: "r-2", seq: 5, turnId: "t-2", kind: "reply", text: longStreamingReply,
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:01:02Z", updatedAt: "2026-10-10T09:01:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(
            revision: 3,
            entries: [stepEntry, wholeStreaming],
            turns: [Self.turn(id: "t-1", status: "completed"), Self.turn(id: "t-2", status: "running")],
            chat: nil
        ))
        let lines3 = shell.chat.transcript.lines()
        let rows3 = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines3, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: "t-2",
            replyFlow: shell.chat.replyFlow
        )
        #expect(!rows3.contains {
            if case .replyBlock(entryId: "r-2", _) = $0.id { return true }
            if case .line(.entry("r-2")) = $0.id { return true }
            return false
        })
        let key3 = ChatView.bottomKey(
            transcript: shell.chat.transcript, lines: lines3, outgoing: [], starting: false,
            live: true, replyFlow: shell.chat.replyFlow
        )
        coordinator.applyUpdate(makeView(transcript: shell.chat.transcript, rows: rows3, bottomKey: key3))
        let heightBeforeStatusFlip = layout.contentSize.height

        let wholeDone = Entry(
            id: "r-2", seq: 5, turnId: "t-2", kind: "reply", text: longStreamingReply,
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:01:02Z", updatedAt: "2026-10-10T09:01:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(revision: 4, entries: [wholeDone], turns: [], chat: nil))
        let lines4 = shell.chat.transcript.lines()
        let rows4 = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines4, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: "t-2",
            replyFlow: shell.chat.replyFlow
        )
        let key4 = ChatView.bottomKey(
            transcript: shell.chat.transcript, lines: lines4, outgoing: [], starting: false,
            live: true, replyFlow: shell.chat.replyFlow
        )
        #expect(ChatBottomKey.advanced(from: key3, to: key4))
        coordinator.applyUpdate(makeView(transcript: shell.chat.transcript, rows: rows4, bottomKey: key4))

        #expect(layout.contentSize.height > heightBeforeStatusFlip)
        let maxOffsetAfterWhole = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)
        #expect(abs(collectionView.contentOffset.y - maxOffsetAfterWhole) <= 1)

        // (c) Bounds height change while pinned reconciles cleanly to the new bottom.
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 260)
        coordinator.handleBoundsChange()
        let maxOffsetAfterBounds = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)
        #expect(abs(collectionView.contentOffset.y - maxOffsetAfterBounds) <= 1)

        // (d) Stale async height report with mismatched signature or width is dropped cleanly.
        let targetRow = try #require(rows4.last)
        let heightBeforeStale = try #require(layout.frame(for: targetRow.id)).height
        let currentWidth = Int(layout.contentWidth.rounded())
        coordinator.handleRowHeightChange(targetRow.id, signature: targetRow.signature ^ 0x5555, width: currentWidth, newHeight: heightBeforeStale + 200)
        coordinator.handleRowHeightChange(targetRow.id, signature: targetRow.signature, width: currentWidth + 20, newHeight: heightBeforeStale + 200)
        #expect(layout.frame(for: targetRow.id)?.height == heightBeforeStale)
    }

    @Test func outgoingDeduplicatesByIdWhenOutboxCleanupFailsAfterAcceptance() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "outbox-fail-\(UUID())")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.path)
            try? FileManager.default.removeItem(at: dir)
        }
        let pendingFile = dir.appending(path: "pending-messages.json")
        let pending = Pending(file: pendingFile)
        let sent = try pending.add("How is my cholesterol?")

        let host = "outbox-dedup-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: host) { request in
            switch (request.httpMethod, request.url?.path()) {
            case ("GET", "/api/people/asha/chat/draft"):
                return (200, #"{"text":"","refs":[]}"#)
            case ("POST", "/api/people/asha/chat/messages"):
                return (200, #"{"id":"\#(sent.id)"}"#)
            default:
                return (404, #"{"error":"Not found."}"#)
            }
        }
        defer { StandInDoor.unregister(host: host) }

        let chat = ChatModel(door: Door(origin: URL(string: "https://\(host)")!, key: "a-key"), person: "asha", pending: pending)
        defer { chat.end() }

        // Make the outbox directory read-only so Pending's post-send atomic rewrite fails.
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: dir.path)

        await chat.load()
        #expect(pending.messages.map(\.id) == [sent.id])
        #expect(chat.outgoing.count == 1)
        #expect(chat.outgoing.first?.id == sent.id)
        #expect(chat.outgoing.first?.state == .sent)

        // Retrying delivery still keeps a single accepted representation without duplicating IDs.
        await chat.deliver()
        #expect(pending.messages.map(\.id) == [sent.id])
        #expect(chat.outgoing.count == 1)
        #expect(chat.outgoing.first?.state == .sent)
    }

    @Test func stepsByTurnGroupsVisibleStepsInSinglePassAndDuplicateVisualsGetDistinctTags() {
        var transcript = Transcript()
        let s1 = Entry(
            id: "s-1", seq: 1, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let s2 = Entry(
            id: "s-2", seq: 2, turnId: "t-2", kind: "activity", text: "rufi.get_overview",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:01:00Z", updatedAt: "2026-10-10T09:01:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let s3 = Entry(
            id: "s-3", seq: 3, turnId: "t-1", kind: "activity", text: "Checking trends",
            activity: "note", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        transcript.apply(.snapshot(Self.page(
            entries: [s1, s2, s3],
            turns: [Self.turn(id: "t-1", status: "completed"), Self.turn(id: "t-2", status: "completed")],
            before: nil
        )))
        let grouped = transcript.stepsByTurn()
        #expect(grouped["t-1"]?.map(\.id) == transcript.steps(of: "t-1").map(\.id))
        #expect(grouped["t-2"]?.map(\.id) == transcript.steps(of: "t-2").map(\.id))
        #expect(grouped["t-1"]?.map(\.id) == ["s-1", "s-3"])

        // Two identical visual fences in a whole Markdown document receive distinct occurrence tags.
        let duplicateVisualDoc = """
        See [report].

        ```rufi-visual
        <div>same chart</div>
        ```

        ```rufi-visual
        <div>same chart</div>
        ```

        [report]: https://example.com
        """
        #expect(ReplySplit.blocks(of: duplicateVisualDoc) == [.markdown(duplicateVisualDoc, visualOffset: 0)])
        let taggedHTML = ReplyLink.markdownContent(for: duplicateVisualDoc, tagVisuals: true).renderHTML()
        #expect(taggedHTML.contains("language-rufi-visual"))
        let content = ReplyLink.markdownContent(for: duplicateVisualDoc, tagVisuals: true)
        let expected = MarkdownContent {
            Paragraph {
                "See "
                InlineLink("report", destination: URL(string: "https://example.com")!)
                "."
            }
            MarkdownUI.CodeBlock(language: Visuals.taggedLanguage(for: 0), content: "<div>same chart</div>\n")
            MarkdownUI.CodeBlock(language: Visuals.taggedLanguage(for: 1), content: "<div>same chart</div>\n")
        }
        #expect(content == expected)
        #expect(Visuals.taggedIndex(of: Visuals.taggedLanguage(for: 0)) == 0)
        #expect(Visuals.taggedIndex(of: Visuals.taggedLanguage(for: 1)) == 1)
        #expect(Visuals.taggedIndex(of: "rufi-visual") == nil)
    }

    @Test func missingChatClearsHeightsAndIgnoresFutureHeightReports() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "missing-chat-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = Self.pairing()
        cache.saveHeights(["h-old": 300], for: asha)

        let host = "missing-chat-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: host) { _ in
            (404, #"{"error":"Not found."}"#)
        }
        defer { StandInDoor.unregister(host: host) }

        let pending = Pending(file: PendingTests.file())
        let chat = ChatModel(
            door: Door(origin: URL(string: "https://\(host)")!, key: "a-key"),
            person: "asha",
            pending: pending,
            cache: cache,
            pairing: asha
        )
        defer { chat.end() }
        #expect(chat.heights == ["h-old": 300])

        // Arm a debounced height save just before opening the 404 stream.
        chat.rememberHeight(410, for: "h-pending")
        chat.open()

        let deadline = ContinuousClock.now + .seconds(5)
        while chat.status != .missing, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(chat.status == .missing)
        #expect(chat.heights.isEmpty)

        // Future height reports and close flushes are ignored once status is `.missing`.
        chat.rememberHeight(520, for: "h-after")
        chat.close()
        #expect(chat.heights.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(cache.loadHeights(for: asha).isEmpty)
    }

    @Test func chatAnchorMathPreservesZeroDriftAcrossResizesPrependAndKeyboard() {
        // 1) Above-viewport row growth shifts contentOffset.y by exact +deltaHeight (0.0pt visible drift).
        let aboveBeforeY: CGFloat = 600
        let topInset: CGFloat = 59
        let landmarkContentY: CGFloat = 720 // visible at 720 - 600 = 120pt
        let delta: CGFloat = 185.5
        let adjustedAbove = ChatAnchorMath.adjustedOffsetForRowHeightChange(
            currentOffsetY: aboveBeforeY,
            topInset: topInset,
            viewportHeight: 852,
            contentHeightBefore: 2400,
            changedRowMaxYBefore: 420,
            deltaHeight: delta
        )
        #expect(adjustedAbove == aboveBeforeY + delta)
        #expect((landmarkContentY + delta) - adjustedAbove == landmarkContentY - aboveBeforeY)

        // 2) Below-viewport or in-viewport row growth leaves contentOffset.y untouched.
        let adjustedBelow = ChatAnchorMath.adjustedOffsetForRowHeightChange(
            currentOffsetY: aboveBeforeY,
            topInset: topInset,
            viewportHeight: 852,
            contentHeightBefore: 2400,
            changedRowMaxYBefore: 900,
            deltaHeight: 240
        )
        #expect(adjustedBelow == aboveBeforeY)

        // 3) Prepending older history preserves exact fractional pixel position of the anchor row.
        let beforeOffset: CGFloat = 12.375
        let anchorBefore: CGFloat = 48.25
        let anchorAfter: CGFloat = 916.75
        let prependedOffset = ChatAnchorMath.adjustedOffsetForPrepend(
            anchorTopBefore: anchorBefore,
            anchorTopAfter: anchorAfter,
            currentOffsetY: beforeOffset
        )
        #expect(prependedOffset == 880.875)
        #expect((anchorAfter - prependedOffset) == (anchorBefore - beforeOffset))

        // 4) Keyboard shrink: pinned stays locked to bottom; unpinned shifts UP by shrink delta and clamps.
        let pinnedOnOpen = ChatAnchorMath.adjustedOffsetForViewportShrink(
            currentOffsetY: 1268,
            topInset: 59,
            bottomInsetBefore: 120,
            bottomInsetAfter: 420,
            contentHeight: 2000,
            viewportHeight: 852,
            pinned: true
        )
        #expect(pinnedOnOpen == CGFloat(1568))

        let pinnedOnClose = ChatAnchorMath.adjustedOffsetForViewportShrink(
            currentOffsetY: pinnedOnOpen,
            topInset: 59,
            bottomInsetBefore: 420,
            bottomInsetAfter: 120,
            contentHeight: 2000,
            viewportHeight: 852,
            pinned: true
        )
        #expect(pinnedOnClose == CGFloat(1268))

        let unpinnedOnOpen = ChatAnchorMath.adjustedOffsetForViewportShrink(
            currentOffsetY: 341,
            topInset: 59,
            bottomInsetBefore: 120,
            bottomInsetAfter: 420,
            contentHeight: 2000,
            viewportHeight: 852,
            pinned: false
        )
        #expect(unpinnedOnOpen == CGFloat(641))

        // Unpinned near bottom clamps cleanly to maxOffsetY without overscrolling.
        let unpinnedClamped = ChatAnchorMath.adjustedOffsetForViewportShrink(
            currentOffsetY: 100,
            topInset: 59,
            bottomInsetBefore: 120,
            bottomInsetAfter: 420,
            contentHeight: 600,
            viewportHeight: 852,
            pinned: false
        )
        #expect(unpinnedClamped == CGFloat(168))

        // Unpinned when keyboard closes stays put unless overscrolled past the new bottom.
        let unpinnedOnClose = ChatAnchorMath.adjustedOffsetForViewportShrink(
            currentOffsetY: 641,
            topInset: 59,
            bottomInsetBefore: 420,
            bottomInsetAfter: 120,
            contentHeight: 2000,
            viewportHeight: 852,
            pinned: false
        )
        #expect(unpinnedOnClose == CGFloat(641))
    }

    @Test func replySplitHandlesTailwindVariantsInsideVisualsLongProseAndOutsideLinkRefs() {
        // Tailwind arbitrary variants (`[&>tr]:border-b`) inside a rufi-visual fence must NOT abort splitting.
        let withTailwind = """
        Here is your lipid breakdown:

        ```rufi-visual
        <table class="w-full [&>tr]:border-b [&_td:last-child]:text-right">
          <tr><td>LDL</td><td>98</td></tr>
        </table>
        ```

        Follow up in 3 months.
        """
        let tailwindBlocks = ReplySplit.blocks(of: withTailwind)
        #expect(tailwindBlocks.count == 3)
        #expect(tailwindBlocks[0] == .markdown("Here is your lipid breakdown:", visualOffset: 0))
        if case let .visual(html, index) = tailwindBlocks[1] {
            #expect(index == 0)
            #expect(html.contains("[&>tr]:border-b"))
        } else {
            Issue.record("Expected standalone .visual block for Tailwind visual")
        }
        #expect(tailwindBlocks[2] == .markdown("Follow up in 3 months.", visualOffset: 1))

        // Long Markdown-only prose replies split cleanly into granular chunks + standalone tables/code blocks.
        let paragraph = String(repeating: "Your fasting glucose and HbA1c readings stayed steady over the past quarter. ", count: 4)
        let longProse = """
        \(paragraph)

        \(paragraph)

        | Test | Value |
        | --- | --- |
        | HbA1c | 5.6 % |

        \(paragraph)

        ```json
        {"status": "steady"}
        ```

        \(paragraph)
        """
        let proseBlocks = ReplySplit.blocks(of: longProse)
        #expect(proseBlocks.count >= 5)
        #expect(proseBlocks.contains { block in
            if case let .markdown(text, _) = block { return text.contains("| HbA1c | 5.6 % |") }
            return false
        })
        #expect(proseBlocks.contains { block in
            if case let .markdown(text, _) = block { return text.contains("```json") }
            return false
        })

        // Multiline Markdown link reference definitions outside fenced blocks still keep the reply whole.
        let multilineRef = """
        Read [the
        report].

        ```rufi-visual
        <div class="[&>p]:mt-2">Chart</div>
        ```

        [the
        report]: https://example.com
        """
        #expect(ReplySplit.blocks(of: multilineRef) == [.markdown(multilineRef, visualOffset: 0)])
    }

    @Test func wordsInstantParsesFractionalAndWholeSecondISO8601Timestamps() throws {
        let fractional = try #require(Words.instant("2026-10-10T09:30:15.000Z"))
        let whole = try #require(Words.instant("2026-10-10T09:30:15Z"))
        #expect(abs(fractional.timeIntervalSince(whole)) < 0.001)

        let millis = try #require(Words.instant("2026-10-10T09:30:15.500Z"))
        #expect(abs(millis.timeIntervalSince(whole) - 0.5) < 0.001)

        let offset = try #require(Words.instant("2026-10-10T15:00:15.000+05:30"))
        #expect(abs(offset.timeIntervalSince(whole)) < 0.001)

        #expect(Words.instant("not-a-timestamp") == nil)
    }

    @Test func markdownAttributedRendererStylesProseAndEnforcesLinkSafety() {
        let theme = Rufi.Theme()
        let markdown = """
        ## Lab Summary

        Your **HbA1c** and _fasting glucose_ look `steady`.

        - See [Report](rufi:/documents/doc-1)
        - Reference [Clinic](https://example.com/labs)
        - Blocked [Settings](rufi:/settings/chat), [Escape](rufi:/../ravi/chat), [Mail](mailto:a@example.com), [File](file:///tmp/x)
        """
        #expect(MarkdownAttributedRenderer.canRenderNatively(markdown))
        #expect(!MarkdownAttributedRenderer.canRenderNatively("| A | B |\n| - | - |\n| 1 | 2 |"))
        #expect(!MarkdownAttributedRenderer.canRenderNatively("```swift\nlet x = 1\n```"))

        let attributed = MarkdownAttributedRenderer.render(
            markdown,
            theme: theme,
            dark: false,
            fontSize: 17,
            person: "asha"
        )
        let plain = attributed.string
        #expect(plain.contains("Lab Summary"))
        #expect(plain.contains("HbA1c"))
        #expect(plain.contains("fasting glucose"))
        #expect(plain.contains("steady"))
        #expect(plain.contains("•\tSee Report"))

        // Collect all `.link` attributes in the rendered NSAttributedString.
        var renderedLinks: [(text: String, url: URL)] = []
        attributed.enumerateAttribute(.link, in: NSRange(location: 0, length: attributed.length)) { value, range, _ in
            if let url = value as? URL {
                renderedLinks.append(((plain as NSString).substring(with: range), url))
            }
        }
        #expect(renderedLinks.count == 2)
        #expect(renderedLinks.contains { $0.text == "Report" && $0.url.absoluteString == "rufi:/documents/doc-1" })
        #expect(renderedLinks.contains { $0.text == "Clinic" && $0.url.absoluteString == "https://example.com/labs" })

        // Disallowed links appear as plain text with zero `.link` attribute.
        #expect(plain.contains("Settings"))
        #expect(plain.contains("Escape"))
        #expect(plain.contains("Mail"))
        #expect(plain.contains("File"))

        // Bold & inline code attributes are applied and height measures cleanly.
        let hba1cRange = (plain as NSString).range(of: "HbA1c")
        let hba1cFont = attributed.attribute(.font, at: hba1cRange.location, effectiveRange: nil) as? UIFont
        #expect(hba1cFont != nil)
        let codeRange = (plain as NSString).range(of: "steady")
        let codeBg = attributed.attribute(.backgroundColor, at: codeRange.location, effectiveRange: nil) as? UIColor
        #expect(codeBg != nil)
        #expect(MarkdownAttributedRenderer.measure(attributed, width: 358) > 40)

        // When links == false, zero links are clickable.
        let noLinks = MarkdownAttributedRenderer.render(
            markdown,
            theme: theme,
            dark: true,
            fontSize: 17,
            person: "asha",
            links: false
        )
        var disabledLinkCount = 0
        noLinks.enumerateAttribute(.link, in: NSRange(location: 0, length: noLinks.length)) { value, _, _ in
            if value != nil { disabledLinkCount += 1 }
        }
        #expect(disabledLinkCount == 0)
    }

    @Test func chatCacheGenerationGuardPreventsDetachedResurrectionAfterClear() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "chat-cache-gen-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = Self.pairing()
        let page = Self.page(entries: [Self.entry(id: "m-1", seq: 1, kind: "message", text: "Hello")], turns: [], before: nil)

        let beforeClear = cache.currentGeneration()
        cache.clear()
        let afterClear = cache.currentGeneration()
        #expect(afterClear > beforeClear)

        // Stale generation writes (from detached background tasks queued before clear) are dropped cleanly.
        #expect(cache.save(page, for: asha, expectedGeneration: beforeClear) == false)
        #expect(cache.saveHeights(["h-1": 320], for: asha, expectedGeneration: beforeClear) == false)
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(cache.load(for: asha) == nil)
        #expect(cache.loadHeights(for: asha).isEmpty)

        // Fresh generation writes succeed normally.
        #expect(cache.save(page, for: asha, expectedGeneration: afterClear) == true)
        #expect(cache.saveHeights(["h-1": 320], for: asha, expectedGeneration: afterClear) == true)
        #expect(cache.load(for: asha)?.entries.map(\.id) == ["m-1"])
        #expect(cache.loadHeights(for: asha) == ["h-1": 320])

        // Monotonic per-file sequence rejects an older snapshot that finishes encoding after a newer one.
        let olderPage = Self.page(entries: [Self.entry(id: "m-partial", seq: 1, kind: "reply", text: "Partial")], turns: [], before: nil)
        let newerPage = Self.page(entries: [Self.entry(id: "m-final", seq: 2, kind: "reply", text: "Completed")], turns: [], before: nil)
        let olderSeq = cache.nextChatSequence()
        let newerSeq = cache.nextChatSequence()
        #expect(newerSeq > olderSeq)
        #expect(cache.save(newerPage, for: asha, expectedGeneration: afterClear, sequence: newerSeq) == true)
        #expect(cache.save(olderPage, for: asha, expectedGeneration: afterClear, sequence: olderSeq) == false)
        #expect(cache.load(for: asha)?.entries.map(\.id) == ["m-final"])

        let olderHeightsSeq = cache.nextHeightsSequence()
        let newerHeightsSeq = cache.nextHeightsSequence()
        #expect(cache.saveHeights(["h-1": 480], for: asha, expectedGeneration: afterClear, sequence: newerHeightsSeq) == true)
        #expect(cache.saveHeights(["h-1": 160], for: asha, expectedGeneration: afterClear, sequence: olderHeightsSeq) == false)
        #expect(cache.loadHeights(for: asha) == ["h-1": 480])
    }

    @Test func pickerModelsHidesSignedOutProvidersExceptActiveSelection() {
        // Only Antigravity signed in, new chat: shows only Antigravity models.
        let onlyAntigravity = ChatBoxView.pickerModels(signedIn: ["antigravity"], currentModel: nil)
        #expect(onlyAntigravity == [
            .init(id: "gemini-4-carbon", name: "Gemini 4 Carbon", available: true),
            .init(id: "gemini-4-neon", name: "Gemini 4 Neon", available: true),
        ])

        // Only Antigravity signed in, chat previously used Claude Opus: keeps only Opus disabled + Antigravity enabled.
        let activeSignedOut = ChatBoxView.pickerModels(signedIn: ["antigravity"], currentModel: "claude-opus-5-5")
        #expect(activeSignedOut == [
            .init(id: "claude-opus-5-5", name: "Claude Opus 5.5", available: false),
            .init(id: "gemini-4-carbon", name: "Gemini 4 Carbon", available: true),
            .init(id: "gemini-4-neon", name: "Gemini 4 Neon", available: true),
        ])

        // Nothing signed in, no model chosen: empty list (menu falls back to Sign in with ChatGPT).
        #expect(ChatBoxView.pickerModels(signedIn: [], currentModel: nil).isEmpty)

        // Nothing signed in, chat had an active model: shows only that disabled model.
        #expect(ChatBoxView.pickerModels(signedIn: [], currentModel: "gpt-6-astra") == [
            .init(id: "gpt-6-astra", name: "GPT-6-Astra", available: false),
        ])
    }

    @Test func completedVisualRepliesSplitIntoIndependentRowsWhileStreamingStaysWhole() {
        let multiVisual = """
        Here is your sleep summary.

        ## Nightly Trend

        ```rufi-visual
        <div>chart-one</div>
        ```

        And your resting heart rate:

        ```rufi-visual
        <div>chart-two</div>
        ```

        Everything looks steady.
        """
        let blocks = ReplySplit.blocks(of: multiVisual)
        #expect(blocks == [
            .markdown("Here is your sleep summary.\n\n## Nightly Trend", visualOffset: 0),
            .visual(html: "<div>chart-one</div>", visualIndex: 0),
            .markdown("And your resting heart rate:", visualOffset: 1),
            .visual(html: "<div>chart-two</div>", visualIndex: 1),
            .markdown("Everything looks steady.", visualOffset: 2),
        ])

        // Reference links stay whole so CommonMark definitions never detach from references.
        let withRef = """
        See [report].

        ```rufi-visual
        <div>ref-chart</div>
        ```

        [report]: https://example.com
        """
        #expect(ReplySplit.blocks(of: withRef) == [.markdown(withRef, visualOffset: 0)])

        // Completed reply splits into all 5 rows; streaming reply splits finished blocks
        // in `.paragraphs` mode, stays `.line` in `.words` mode, and hides in `.whole` mode.
        var transcript = Transcript()
        let doneReply = Entry(
            id: "r-done", seq: 2, turnId: "t-done", kind: "reply", text: multiVisual,
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let liveReply = Entry(
            id: "r-live", seq: 3, turnId: "t-live", kind: "reply", text: multiVisual,
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:01:00Z", updatedAt: "2026-10-10T09:01:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        transcript.apply(.snapshot(Self.page(
            entries: [Self.entry(id: "m-1", seq: 1, kind: "message", text: "Show trends"), doneReply, liveReply],
            turns: [Self.turn(id: "t-done", status: "completed"), Self.turn(id: "t-live", status: "running")],
            before: nil
        )))
        let lines = transcript.lines()

        let paragraphRows = ChatView.transcriptRows(for: transcript, lines: lines, live: true, replyFlow: .paragraphs)
        let doneRows = paragraphRows.filter {
            if case .replyBlock(entryId: "r-done", _, _) = $0 { return true }
            return false
        }
        let liveParagraphRows = paragraphRows.filter {
            if case .replyBlock(entryId: "r-live", _, _) = $0 { return true }
            return false
        }
        #expect(doneRows.count == 5)
        #expect(liveParagraphRows.count == 4)
        #expect(paragraphRows.contains(.line(.entry("m-1"))))
        #expect(!paragraphRows.contains(.line(.entry("r-live"))))
        #expect(!paragraphRows.contains(.line(.entry("r-done"))))

        let wordRows = ChatView.transcriptRows(for: transcript, lines: lines, live: true, replyFlow: .words)
        #expect(wordRows.contains(.line(.entry("r-live"))))

        let wholeRows = ChatView.transcriptRows(for: transcript, lines: lines, live: true, replyFlow: .whole)
        #expect(!wholeRows.contains {
            switch $0 {
            case .line(.entry("r-live")), .replyBlock(entryId: "r-live", _, _), .streamingVisualPlaceholder(entryId: "r-live"):
                return true
            default:
                return false
            }
        })
    }

    @Test func paragraphStreamingAvoidsChurnDuringMidParagraphAndOpenVisualDeltas() throws {
        // Fence-aware open visual detection.
        #expect(!ReplyFlow.hasOpenVisualFence(in: "Plain text without fences"))
        #expect(!ReplyFlow.hasOpenVisualFence(in: "```swift\n// mentions rufi-visual\nlet x = 1\n```"))
        #expect(!ReplyFlow.hasOpenVisualFence(in: "Intro.\n\n```rufi-visual\n<div>done</div>\n```"))
        #expect(ReplyFlow.hasOpenVisualFence(in: "Intro.\n\n```rufi-visual\n<div>still streaming"))
        #expect(!ReplyFlow.hasOpenVisualFence(in: "Intro.\n\n```rufi-visual\n<div>done</div>\n```\n\nTrailing prose"))

        // Link reference definition outside fences keeps finished prose visible on the hosted ReplyView path.
        let withOutsideRef = "See [labs].\n\nSecond paragraph.\n\n[labs]: https://example.com"
        #expect(ReplyFlow.finishedBlocks(withOutsideRef) == "See [labs].")
        let withRefAndTrailing = withOutsideRef + "\n\nThird paragraph."
        #expect(ReplyFlow.finishedBlocks(withRefAndTrailing) == withOutsideRef)

        var transcript = Transcript()
        let step = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let replyStart = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your labs",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        transcript.apply(.snapshot(Self.page(
            entries: [Self.entry(id: "m-1", seq: 1, kind: "message", text: "How are my labs?"), step, replyStart],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )))

        func snapshotState(live: Bool = true, replyFlow: ReplyFlow = .paragraphs) -> (
            rows: [ChatCollectionRow],
            signatures: [(ChatCollectionRow.ID, Int)],
            bottomKey: ChatBottomKey
        ) {
            let lines = transcript.lines()
            let rows = ChatView.collectionRows(
                transcript: transcript,
                lines: lines,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: live,
                activitySetting: "working",
                clockKey: "t-1",
                replyFlow: replyFlow
            )
            let bottomKey = ChatView.bottomKey(
                transcript: transcript,
                lines: lines,
                outgoing: [],
                starting: false,
                live: live,
                replyFlow: replyFlow
            )
            return (rows, rows.map { ($0.id, $0.signature) }, bottomKey)
        }

        // 1) Mid-paragraph deltas in the first unfinished paragraph emit zero reply rows and zero churn.
        let s1 = snapshotState()
        #expect(!s1.rows.contains {
            switch $0.id {
            case .replyBlock(entryId: "r-1", _), .streamingVisualPlaceholder(entryId: "r-1"), .line(.entry("r-1")):
                return true
            default:
                return false
            }
        })
        transcript.apply(.delta(revision: 2, entryId: "r-1", text: " look steady this quarter.", updatedAt: "2026-10-10T09:00:03Z", status: "running"))
        let s2 = snapshotState()
        #expect(s2.signatures.map(\.0) == s1.signatures.map(\.0))
        #expect(s2.signatures.map(\.1) == s1.signatures.map(\.1))
        #expect(s2.bottomKey == s1.bottomKey)

        // 2) Finishing paragraph 1 and streaming tokens inside paragraph 2 emits block 0 once, then zero churn.
        transcript.apply(.delta(revision: 3, entryId: "r-1", text: "\n\nHere", updatedAt: "2026-10-10T09:00:04Z", status: "running"))
        let p1Done = snapshotState()
        #expect(ChatBottomKey.advanced(from: s2.bottomKey, to: p1Done.bottomKey))
        let p1Block = try #require(p1Done.rows.first { $0.id == .replyBlock(entryId: "r-1", blockIndex: 0) })
        if case let .nativeMarkdown(_, _, text) = p1Block.payload {
            #expect(text == "Your labs look steady this quarter.")
        } else {
            Issue.record("Expected nativeMarkdown row for finished paragraph 1")
        }

        transcript.apply(.delta(revision: 4, entryId: "r-1", text: " is your HbA1c chart", updatedAt: "2026-10-10T09:00:05Z", status: "running"))
        let p2Mid1 = snapshotState()
        transcript.apply(.delta(revision: 5, entryId: "r-1", text: " over the past year:", updatedAt: "2026-10-10T09:00:06Z", status: "running"))
        let p2Mid2 = snapshotState()
        #expect(p2Mid1.signatures.map(\.0) == p1Done.signatures.map(\.0))
        #expect(p2Mid1.signatures.map(\.1) == p1Done.signatures.map(\.1))
        #expect(p2Mid2.signatures.map(\.0) == p1Done.signatures.map(\.0))
        #expect(p2Mid2.signatures.map(\.1) == p1Done.signatures.map(\.1))
        #expect(p2Mid1.bottomKey == p1Done.bottomKey)
        #expect(p2Mid2.bottomKey == p1Done.bottomKey)

        // 3) Opening a `rufi-visual` fence emits one constant-signature placeholder row; streaming HTML tokens causes zero churn.
        transcript.apply(.delta(revision: 6, entryId: "r-1", text: "\n\n```rufi-visual\n<div class=\"p-3\">", updatedAt: "2026-10-10T09:00:07Z", status: "running"))
        let openVis1 = snapshotState()
        #expect(ChatBottomKey.advanced(from: p2Mid2.bottomKey, to: openVis1.bottomKey))
        #expect(openVis1.rows.dropLast().last?.id == .streamingVisualPlaceholder(entryId: "r-1"))
        #expect(openVis1.rows.last?.id == .streamingTail(turnId: "t-1"))

        for (offset, chunk) in ["<canvas id=\"c\"></canvas>", "<script>const pts=[5.7,5.6];</script>", "<span>5.6%</span>"].enumerated() {
            transcript.apply(.delta(
                revision: 7 + offset,
                entryId: "r-1",
                text: chunk,
                updatedAt: "2026-10-10T09:00:0\(8 + offset)Z",
                status: "running"
            ))
            let openVisNext = snapshotState()
            #expect(openVisNext.signatures.map(\.0) == openVis1.signatures.map(\.0))
            #expect(openVisNext.signatures.map(\.1) == openVis1.signatures.map(\.1))
            #expect(openVisNext.bottomKey == openVis1.bottomKey)
        }

        // Verify pure UIKit placeholder height (VisualCard.waiting + 8 = 168pt) with zero hosted height measurements for reply rows.
        let asha = Self.pairing()
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: Pending(file: PendingTests.file()),
            outbox: Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json")),
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }
        let placeholderView = ChatCollectionView(
            shell: shell,
            chat: shell.chat,
            sheet: false,
            rows: openVis1.rows,
            bottomKey: openVis1.bottomKey,
            canLoadOlder: false,
            topInset: 59,
            bottomInset: 100,
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            onOpenStep: { _ in },
            onOpenQuestion: { _ in },
            onExpandVisual: { _ in }
        )
        let coordinator = placeholderView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        coordinator.applyUpdate(placeholderView)
        let layout = try #require(coordinator.layout)
        #expect(layout.frame(for: .streamingVisualPlaceholder(entryId: "r-1"))?.height == CGFloat(VisualCard.waiting) + 8)

        // 4) Closing the visual fence replaces the placeholder with a native `.visual` row while preserving earlier blocks.
        transcript.apply(.delta(revision: 10, entryId: "r-1", text: "</div>\n```", updatedAt: "2026-10-10T09:00:12Z", status: "running"))
        let closedVis = snapshotState()
        #expect(ChatBottomKey.advanced(from: openVis1.bottomKey, to: closedVis.bottomKey))
        #expect(!closedVis.rows.contains { $0.id == .streamingVisualPlaceholder(entryId: "r-1") })
        let visualRow = try #require(closedVis.rows.first {
            if case .visual(entryId: "r-1", _, _, _) = $0.payload { return true }
            return false
        })
        let textRowBeforeDone = try #require(closedVis.rows.first { $0.id == .replyBlock(entryId: "r-1", blockIndex: 0) })

        // 5) Streaming a trailing paragraph and then completing the reply preserves earlier `.replyBlock` IDs & signatures verbatim.
        transcript.apply(.delta(revision: 11, entryId: "r-1", text: "\n\nKeep up the routine.", updatedAt: "2026-10-10T09:00:13Z", status: "running"))
        let beforeFinish = snapshotState()
        #expect(beforeFinish.signatures.map(\.0) == closedVis.signatures.map(\.0))
        #expect(beforeFinish.signatures.map(\.1) == closedVis.signatures.map(\.1))

        // Cached offline (`!live`) view never hides the trailing non-visual partial sentence.
        let cachedOffline = snapshotState(live: false)
        #expect(cachedOffline.rows.contains {
            if case let .nativeMarkdown(entryId: "r-1", _, text) = $0.payload {
                return text == "Keep up the routine."
            }
            return false
        })

        // `.whole` mode emits zero rows while streaming and keeps bottomKey length at 0.
        let wholeStreaming = snapshotState(live: true, replyFlow: .whole)
        #expect(!wholeStreaming.rows.contains {
            switch $0.id {
            case .replyBlock(entryId: "r-1", _), .streamingVisualPlaceholder(entryId: "r-1"), .line(.entry("r-1")):
                return true
            default:
                return false
            }
        })
        #expect(wholeStreaming.bottomKey.lastLineLength == 0)

        // Completing the reply preserves earlier block IDs & signatures (including the live `.visual` row).
        transcript.apply(.delta(revision: 12, entryId: "r-1", text: "", updatedAt: "2026-10-10T09:00:14Z", status: "done"))
        let finished = snapshotState()
        let textRowAfterDone = try #require(finished.rows.first { $0.id == textRowBeforeDone.id })
        let visualRowAfterDone = try #require(finished.rows.first { $0.id == visualRow.id })
        #expect(textRowAfterDone.signature == textRowBeforeDone.signature)
        #expect(visualRowAfterDone.signature == visualRow.signature)
        #expect(finished.rows.contains {
            if case let .nativeMarkdown(entryId: "r-1", _, text) = $0.payload {
                return text == "Keep up the routine."
            }
            return false
        })

        // `.whole` mode expands cleanly on completion to the exact same rows.
        let wholeFinished = snapshotState(live: true, replyFlow: .whole)
        #expect(wholeFinished.signatures.map(\.0) == finished.signatures.map(\.0))
        #expect(wholeFinished.signatures.map(\.1) == finished.signatures.map(\.1))
    }

    @Test func replyFlowSplitBlocksIgnoresTailwindVariantsInsideFencedVisuals() {
        let base = """
        Here is your panel summary.

        ```rufi-visual
        <table class="w-full [&>tr]:border-b [&_td:last-child]:text-right">
          <tr><td>LDL</td><td>96</td></tr>
        </table>
        ```

        Next section:

        ```rufi-visual
        <div class="p-3">Streaming chart
        """
        let split1 = ReplyFlow.splitBlocks(base)
        #expect(split1.completed.count == 3)
        #expect(split1.completed[0] == "Here is your panel summary.")
        #expect(split1.completed[1].contains("[&>tr]:border-b"))
        #expect(split1.completed[2] == "Next section:")
        #expect(split1.live.contains("Streaming chart"))

        // Appending deltas inside the trailing open visual preserves earlier completed blocks verbatim.
        let split2 = ReplyFlow.splitBlocks(base + "\n<span>More data</span>")
        #expect(split2.completed == split1.completed)
        #expect(split2.live.contains("More data"))

        // A real link reference definition outside fenced blocks still falls back to a single block.
        let withOutsideRef = """
        See [labs].

        ```rufi-visual
        <div class="[&>tr]:border-b">Chart</div>
        ```

        [labs]: https://example.com
        """
        let refSplit = ReplyFlow.splitBlocks(withOutsideRef)
        #expect(refSplit.completed.isEmpty)
        #expect(refSplit.live == withOutsideRef)
    }

    @Test func reconnectReachesBumpPreservesMeasuredHostHeightsAndVisibleCells() async throws {
        let host = "reconnect-heights-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: host) { request in
            switch (request.httpMethod, request.url?.path()) {
            case ("GET", "/api/people/asha/chat/stream"):
                return (200, #"{"type":"caught_up","revision":1}"# + "\n")
            case ("GET", "/api/people/asha/chat/draft"):
                return (200, #"{"text":"","refs":[]}"#)
            case ("GET", "/api/people/asha/chat/queue"):
                return (200, #"{"items":[]}"#)
            case ("GET", "/api/people/asha/chat/agents"):
                return (200, #"{"agents":[]}"#)
            default:
                return (200, #"{}"#)
            }
        }
        defer { StandInDoor.unregister(host: host) }

        let asha = Pairing(
            origin: URL(string: "https://\(host)")!,
            app: "app-asha",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Asha's Mac",
            folder: "folder-reconnect"
        )
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer {
            shell.chat.end()
            LiveVisualPool.shared.clear(pairing: asha)
        }

        let entries = [
            Entry(
                id: "m-1", seq: 1, turnId: nil, kind: "message", text: "Show my report",
                activity: nil, detail: nil, status: nil,
                createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
                refs: [Chip(type: "document", id: "doc-1", label: "Lab Report")],
                link: nil, agent: nil, from: nil, card: nil, answer: nil
            ),
            Entry(
                id: "rc-1", seq: 2, turnId: "t-1", kind: "receipt",
                text: "**Saved** HbA1c 5.6%",
                activity: nil, detail: nil, status: "done",
                createdAt: "2026-10-10T09:00:05Z", updatedAt: "2026-10-10T09:00:05Z",
                refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
            ),
        ]
        shell.chat.take(.snapshot(Self.page(entries: entries, turns: [Self.turn(id: "t-1", status: "completed")], before: nil)))
        let lines = shell.chat.transcript.lines()
        let rows = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: nil
        )
        let bottomKey = ChatView.bottomKey(transcript: shell.chat.transcript, lines: lines, outgoing: [], starting: false)

        func makeView() -> ChatCollectionView {
            ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
        }

        let firstView = makeView()
        let coordinator = firstView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        coordinator.applyUpdate(firstView)

        let cachedBefore = coordinator.cachedHostedHeightCount
        #expect(cachedBefore >= 2)
        let visibleBefore = Set(collectionView.indexPathsForVisibleItems)

        // Open the stream against StandInDoor so `chat.reaches` increments through production code.
        shell.chat.open()
        let deadline = ContinuousClock.now + .seconds(5)
        while shell.chat.reaches == 0, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        shell.chat.close()
        #expect(shell.chat.reaches >= 1)

        coordinator.applyUpdate(makeView())
        #expect(coordinator.cachedHostedHeightCount == cachedBefore)
        #expect(Set(collectionView.indexPathsForVisibleItems) == visibleBefore)
    }

    @Test func cachedStreamingReplyColdOpenAndLiveDeltasMountExactVisualControllersWithoutFreezing() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "cold-open-stream-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = ChatCache(folder: folder)
        let asha = Self.pairing(folder: "folder-cold-open-\(UUID().uuidString)")
        let pairingKey = LiveVisualPool.pairingKey(for: asha)
        LiveVisualPool.shared.clear(pairing: asha)
        defer { LiveVisualPool.shared.clear(pairing: asha) }

        // Seed fixture visual pages into ChatCache so cold-open serves real visual-card/frame HTML from disk.
        struct ServedPage: Decodable {
            let headers: [String: String]
            let body: String
        }
        let fixtureURL = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/visual-pages.json")
        let fixturePages = try JSONDecoder().decode([String: ServedPage].self, from: Data(contentsOf: fixtureURL))
        let cardFixture = try #require(fixturePages["/visual-card.html"])
        let frameFixture = try #require(fixturePages["/visual-frame.html"])
        cache.saveVisual(
            VisualPages.Page(headers: cardFixture.headers, body: Data(cardFixture.body.utf8)),
            named: "visual-card.html.json",
            for: asha
        )
        cache.saveVisual(
            VisualPages.Page(headers: frameFixture.headers, body: Data(frameFixture.body.utf8)),
            named: "visual-frame.html.json",
            for: asha
        )

        let streamingText = """
        Section 1 summary.

        ```rufi-visual
        <div id="v1" style="height:80px">Visual One</div>
        ```

        Section 2 lipid table:

        ```rufi-visual
        <table id="v2" class="w-full [&>tr]:border-b" style="height:96px"><tr><td>LDL</td><td>98</td></tr></table>
        ```

        Section 3 trend:

        ```rufi-visual
        <div id="v3" style="height:112px">Visual Three</div>
        ```

        Section 4 in progress:

        ```rufi-visual
        <div id="v4" style="height:88px">Streaming Fourth
        """

        let cachedPage = Self.page(
            entries: [
                Self.entry(id: "m-1", seq: 1, kind: "message", text: "Show my latest labs"),
                Entry(
                    id: "r-stream", seq: 2, turnId: "t-stream", kind: "reply", text: streamingText,
                    activity: nil, detail: nil, status: "running",
                    createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:05Z",
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ),
            ],
            turns: [Self.turn(id: "t-stream", status: "running")],
            before: nil
        )
        cache.save(cachedPage, for: asha)

        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: cache,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }
        #expect(shell.chat.cached == true)
        #expect(shell.chat.transcript.streaming(try #require(shell.chat.transcript.entries["r-stream"])))

        let createdStart = LiveVisualController.createdCountByPairing[pairingKey, default: 0]
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let host = UIHostingController(rootView: ChatView(shell: shell, chat: shell.chat).environment(shell.theme))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.rootViewController = nil
            window.isHidden = true
        }

        let layoutStart = ContinuousClock.now
        window.layoutIfNeeded()
        let firstLayoutDuration = ContinuousClock.now - layoutStart
        #expect(firstLayoutDuration < .seconds(10))

        // Wait for all 3 closed visuals to render and report positive measured heights.
        let measureDeadline = ContinuousClock.now + .seconds(20)
        while shell.chat.heights.count < 3, ContinuousClock.now < measureDeadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(shell.chat.heights.count == 3)
        #expect(shell.chat.heights.values.allSatisfy { $0 > 0 })
        #expect(LiveVisualController.createdCountByPairing[pairingKey, default: 0] - createdStart == 3)

        func mountedVisualControllers(in root: UIView) -> [ObjectIdentifier] {
            var ids: [ObjectIdentifier] = []
            var queue: [UIView] = [root]
            while !queue.isEmpty {
                let view = queue.removeFirst()
                if let cell = view as? LiveVisualCellView, let ctrl = cell.currentController {
                    ids.append(ObjectIdentifier(ctrl))
                }
                queue.append(contentsOf: view.subviews)
            }
            return ids
        }

        let initialControllerIDs = Set(mountedVisualControllers(in: window))
        #expect(initialControllerIDs.count == 3)

        // Switch to live word-flow streaming and deliver 5 live deltas: 4 inside the open 4th fence,
        // then a 5th delta closing the 4th fence.
        shell.chat.pages.preferDisk = { true }
        shell.chat.apply(Door.Settings(colour: "sage", activity: "working", whileReplying: "steer", replyFlow: "words"))
        shell.chat.take(.caughtUp(revision: 1))

        let openDeltas = [
            " <span>part 1</span>",
            " <span>part 2</span>",
            " <span>part 3</span>",
            " <span>part 4</span>",
        ]
        for (offset, chunk) in openDeltas.enumerated() {
            shell.chat.take(.delta(
                revision: 2 + offset,
                entryId: "r-stream",
                text: chunk,
                updatedAt: "2026-10-10T09:00:0\(6 + offset)Z",
                status: "running"
            ))
            try await Task.sleep(for: .milliseconds(80))
            window.layoutIfNeeded()
        }

        // All 3 earlier closed visuals keep their exact controller identities with zero extra allocations.
        #expect(LiveVisualController.createdCountByPairing[pairingKey, default: 0] - createdStart == 3)
        #expect(Set(mountedVisualControllers(in: window)) == initialControllerIDs)

        // 5th delta closes the 4th rufi-visual fence.
        shell.chat.take(.delta(
            revision: 6,
            entryId: "r-stream",
            text: "</div>\n```\n\nAll four sections ready.",
            updatedAt: "2026-10-10T09:00:12Z",
            status: "running"
        ))

        let fourthDeadline = ContinuousClock.now + .seconds(20)
        while shell.chat.heights.count < 4, ContinuousClock.now < fourthDeadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(shell.chat.heights.count == 4)
        #expect(LiveVisualController.createdCountByPairing[pairingKey, default: 0] - createdStart == 4)
        let finalControllerIDs = Set(mountedVisualControllers(in: window))
        #expect(initialControllerIDs.isSubset(of: finalControllerIDs))
        #expect(finalControllerIDs.count == 4)
    }

    @Test func activityStaysPinnedAboveReplyAndDefaultsCollapsed() throws {
        // Default collapsed for working/hidden; only expanded by default when the Mac setting is "shown".
        #expect(!ActivityView.defaultUnfolded(shown: "working"))
        #expect(!ActivityView.defaultUnfolded(shown: "hidden"))
        #expect(ActivityView.defaultUnfolded(shown: "shown"))

        var transcript = Transcript()
        let userMsg = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Check my sleep",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let step = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let replyRunning = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your sleep averaged 7h 15m.",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )

        // 1) Running with only the user message: Activity sits right after the user message.
        transcript.apply(.snapshot(Self.page(entries: [userMsg], turns: [Self.turn(id: "t-1", status: "running")], before: nil)))
        #expect(transcript.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1")])

        // 2) Step + streaming reply arrive: Activity sits between user message and reply.
        transcript.apply(.update(revision: 2, entries: [step, replyRunning], turns: [Self.turn(id: "t-1", status: "running")], chat: nil))
        #expect(transcript.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-1")])

        // 3) Turn finishes: Activity stays in the exact same position above the reply (never jumps below).
        let replyDone = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your sleep averaged 7h 15m.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        transcript.apply(.update(revision: 3, entries: [replyDone], turns: [Self.turn(id: "t-1", status: "completed")], chat: nil))
        #expect(transcript.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-1")])

        // 4) Pruned steps (`stepsGone == true`) also stay pinned above the reply.
        var pruned = Transcript()
        let goneTurn = Turn(
            id: "t-gone", model: "gpt-6-astra", effort: "medium", before: nil, status: "completed",
            endReason: nil, endText: nil, resetsAt: nil, startedAt: "2026-10-10T09:00:00Z",
            endedAt: "2026-10-10T09:00:05Z", stepsGone: true
        )
        let goneUser = Entry(
            id: "u-g", seq: 1, turnId: "t-gone", kind: "message", text: "Older check",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let goneReply = Entry(
            id: "r-g", seq: 2, turnId: "t-gone", kind: "reply", text: "Done.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        pruned.apply(.snapshot(Self.page(entries: [goneUser, goneReply], turns: [goneTurn], before: nil)))
        #expect(pruned.lines() == [.day("u-g"), .entry("u-g"), .activity("t-gone"), .entry("r-g")])
    }

    @Test func intermediateRepliesFoldIntoActivityWhileSingleShotAndFinalStayOutside() {
        // 1) [user, reply1, toolStep, reply2]: reply1 folds into Activity in order; only reply2 stays outside.
        var multiStep = Transcript()
        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Check my labs",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reply1 = Entry(
            id: "r-1", seq: 2, turnId: "t-1", kind: "reply", text: "Let me check your lab results.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let step = Entry(
            id: "s-1", seq: 3, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reply2 = Entry(
            id: "r-2", seq: 4, turnId: "t-1", kind: "reply", text: "Your TSH is 4.6 mIU/L.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:04Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        multiStep.apply(.snapshot(Self.page(
            entries: [user, reply1, step, reply2],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(multiStep.foldedReplyIDs() == ["r-1"])
        #expect(multiStep.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-2")])
        #expect(multiStep.steps(of: "t-1").map(\.id) == ["r-1", "s-1"])
        #expect(multiStep.stepsByTurn()["t-1"]?.map(\.id) == ["r-1", "s-1"])
        #expect(Words.friendlyStep(reply1) == "Let me check your lab results.")

        // 2) [user, reply1] (single-shot): reply1 stays outside with no Activity row.
        var singleShot = Transcript()
        singleShot.apply(.snapshot(Self.page(
            entries: [user, reply1],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(singleShot.foldedReplyIDs().isEmpty)
        #expect(singleShot.lines() == [.day("u-1"), .entry("u-1"), .entry("r-1")])
        #expect(singleShot.steps(of: "t-1").isEmpty)

        // 3) [user, step1, reply1]: reply1 stays outside cleanly below Activity.
        var stepThenReply = Transcript()
        let stepFirst = Entry(
            id: "s-first", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let finalReply = Entry(
            id: "r-final", seq: 3, turnId: "t-1", kind: "reply", text: "All good.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        stepThenReply.apply(.snapshot(Self.page(
            entries: [user, stepFirst, finalReply],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(stepThenReply.foldedReplyIDs().isEmpty)
        #expect(stepThenReply.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-final")])
        #expect(stepThenReply.steps(of: "t-1").map(\.id) == ["s-first"])
    }

    @Test func internalSchemaAndSkillPlumbingReadsStayHiddenAndSkipEmptyActivity() {
        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Hi",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let schemaRead = Entry(
            id: "p-1", seq: 2, turnId: "t-1", kind: "activity",
            text: "File ../antigravity/tools/get_device_trends.json",
            activity: "other", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let skillRead = Entry(
            id: "p-2", seq: 3, turnId: "t-1", kind: "activity",
            text: "Read /app/skills/reading-the-record/SKILL.md",
            activity: "other", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let skillStep = Entry(
            id: "p-3", seq: 4, turnId: "t-1", kind: "activity",
            text: "Skill", activity: "other", detail: "reading-the-record", status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let realTool = Entry(
            id: "s-1", seq: 5, turnId: "t-1", kind: "activity",
            text: "rufi.get_records", activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:04Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let normalFileRead = Entry(
            id: "f-1", seq: 6, turnId: "t-1", kind: "activity",
            text: "Read /work/notes.txt", activity: "other", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:05Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reply = Entry(
            id: "r-1", seq: 7, turnId: "t-1", kind: "reply", text: "Hello!",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:06Z", updatedAt: "2026-10-10T09:00:06Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )

        #expect(!schemaRead.shows)
        #expect(!skillRead.shows)
        #expect(!skillStep.shows)
        #expect(realTool.shows)
        #expect(normalFileRead.shows)

        // Completed turn with ONLY plumbing steps omits the Activity row completely.
        var onlyPlumbing = Transcript()
        onlyPlumbing.apply(.snapshot(Self.page(
            entries: [user, schemaRead, skillRead, skillStep, reply],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(onlyPlumbing.steps(of: "t-1").isEmpty)
        #expect(onlyPlumbing.stepsByTurn()["t-1"] == nil)
        #expect(onlyPlumbing.lines() == [.day("u-1"), .entry("u-1"), .entry("r-1")])

        // Mixed turn hides plumbing while keeping real steps visible in Activity.
        var mixed = Transcript()
        mixed.apply(.snapshot(Self.page(
            entries: [user, schemaRead, realTool, normalFileRead, reply],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(mixed.steps(of: "t-1").map(\.id) == ["s-1", "f-1"])
        #expect(mixed.stepsByTurn()["t-1"]?.map(\.id) == ["s-1", "f-1"])
        #expect(mixed.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-1")])

        // Trailing hidden plumbing or blank reasoning AFTER the only reply never folds the answer.
        let trailingSkill = Entry(
            id: "k-after", seq: 8, turnId: "t-1", kind: "activity",
            text: "Read /skills/health/SKILL.md", activity: "other", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:07Z", updatedAt: "2026-10-10T09:00:07Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let trailingBlank = Entry(
            id: "b-after", seq: 9, turnId: "t-1", kind: "reasoning",
            text: "  ", activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:08Z", updatedAt: "2026-10-10T09:00:08Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        var afterOnly = Transcript()
        afterOnly.apply(.snapshot(Self.page(
            entries: [user, reply, trailingSkill, trailingBlank],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(afterOnly.foldedReplyIDs().isEmpty)
        #expect(afterOnly.lines() == [.day("u-1"), .entry("u-1"), .entry("r-1")])

        // Fractional server step seq (1.000003) created after intro reply (seq 2) folds chronologically.
        let intro = Entry(
            id: "r-intro", seq: 2, turnId: "t-1", kind: "reply", text: "Let me check.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let fractionalStep = Entry(
            id: "s-frac", seq: 1.000003, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let finalAnswer = Entry(
            id: "r-final", seq: 3, turnId: "t-1", kind: "reply", text: "All clear.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:04Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        var fractional = Transcript()
        fractional.apply(.snapshot(Self.page(
            entries: [user, fractionalStep, intro],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )))
        #expect(fractional.foldedReplyIDs() == ["r-intro"])
        #expect(fractional.steps(of: "t-1").map(\.id) == ["r-intro", "s-frac"])
        fractional.apply(.update(
            revision: 2,
            entries: [finalAnswer],
            turns: [Self.turn(id: "t-1", status: "completed")],
            chat: nil
        ))
        #expect(fractional.foldedReplyIDs() == ["r-intro"])
        #expect(fractional.steps(of: "t-1").map(\.id) == ["r-intro", "s-frac"])
        #expect(fractional.lines() == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-final")])

        // Question card protects the reply immediately before it.
        let question = Entry(
            id: "q-1", seq: 3, turnId: "t-1", kind: "question", text: "Which clinic?",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let afterQ = Entry(
            id: "r-afterq", seq: 4, turnId: "t-1", kind: "reply", text: "ok: saved",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        var withQ = Transcript()
        withQ.apply(.snapshot(Self.page(
            entries: [user, intro, question, afterQ],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )))
        #expect(withQ.foldedReplyIDs().isEmpty)
        #expect(withQ.lines() == [.day("u-1"), .entry("u-1"), .entry("r-intro"), .entry("q-1"), .entry("r-afterq")])
    }

    @Test @MainActor func cellKindSwitchFromNativeToHostedOnCompletionReloadsVisibleCell() throws {
        let asha = Self.pairing()
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let step = Entry(
            id: "s-1", seq: 1, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let textWithIndentedCode = "Here is the sample.\n\n    sample output"
        let streaming = Entry(
            id: "r-1", seq: 2, turnId: "t-1", kind: "reply", text: textWithIndentedCode,
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.snapshot(Self.page(
            entries: [step, streaming],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )))

        func makeView(rows: [ChatCollectionRow], bottomKey: ChatBottomKey) -> ChatCollectionView {
            ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
        }

        let lines1 = shell.chat.transcript.lines()
        let rows1 = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines1, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: "t-1", replyFlow: .paragraphs
        )
        let key1 = ChatView.bottomKey(
            transcript: shell.chat.transcript, lines: lines1, outgoing: [], starting: false,
            live: true, replyFlow: .paragraphs
        )
        // While streaming, block 0 is nativeMarkdown ("Here is the sample.").
        let targetID: ChatCollectionRow.ID = .replyBlock(entryId: "r-1", blockIndex: 0)
        let blockRow1 = try #require(rows1.first { $0.id == targetID })
        #expect(blockRow1.payload.cellKind == .nativeMarkdown)

        let view1 = makeView(rows: rows1, bottomKey: key1)
        let coordinator = view1.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        coordinator.applyUpdate(view1)
        collectionView.layoutIfNeeded()
        let blockIdx = try #require(rows1.firstIndex { $0.id == targetID })
        let cellBefore = try #require(collectionView.cellForItem(at: IndexPath(item: blockIdx, section: 0)))
        #expect(String(describing: type(of: cellBefore)) == "NativeMarkdownCell")

        // When the reply completes (while turn is still running), the short reply merges prose + indented code
        // into a single hosted block with identical row IDs (including `.streamingTail`), exercising cellKind switch.
        let completed = Entry(
            id: "r-1", seq: 2, turnId: "t-1", kind: "reply", text: textWithIndentedCode,
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(
            revision: 2,
            entries: [completed],
            turns: [],
            chat: nil
        ))
        let linesMid = shell.chat.transcript.lines()
        let rowsMid = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: linesMid, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: "t-1", replyFlow: .paragraphs
        )
        let keyMid = ChatView.bottomKey(
            transcript: shell.chat.transcript, lines: linesMid, outgoing: [], starting: false,
            live: true, replyFlow: .paragraphs
        )
        let blockRowMid = try #require(rowsMid.first { $0.id == targetID })
        #expect(blockRowMid.payload.cellKind == .hosted)
        #expect(rows1.map(\.id) == rowsMid.map(\.id))

        coordinator.applyUpdate(makeView(rows: rowsMid, bottomKey: keyMid))
        collectionView.layoutIfNeeded()
        let cellAfter = try #require(collectionView.cellForItem(at: IndexPath(item: blockIdx, section: 0)))
        #expect(String(describing: type(of: cellAfter)) == "HostedRowCell")

        // When the turn completes, `.streamingTail` vanishes cleanly and the hosted cell stays intact.
        shell.chat.take(.update(
            revision: 3,
            entries: [],
            turns: [Self.turn(id: "t-1", status: "completed")],
            chat: nil
        ))
        let lines2 = shell.chat.transcript.lines()
        let rows2 = ChatView.collectionRows(
            transcript: shell.chat.transcript, lines: lines2, outgoing: [],
            canLoadOlder: false, olderStatus: .idle, startingSince: nil,
            away: false, live: true, activitySetting: "working", clockKey: nil, replyFlow: .paragraphs
        )
        let key2 = ChatView.bottomKey(
            transcript: shell.chat.transcript, lines: lines2, outgoing: [], starting: false,
            live: true, replyFlow: .paragraphs
        )
        #expect(rows1.last?.id == .streamingTail(turnId: "t-1"))
        #expect(rows1.dropLast().map(\.id) == rows2.map(\.id))
        coordinator.applyUpdate(makeView(rows: rows2, bottomKey: key2))
        collectionView.layoutIfNeeded()
        let cellCompleted = try #require(collectionView.cellForItem(at: IndexPath(item: blockIdx, section: 0)))
        #expect(String(describing: type(of: cellCompleted)) == "HostedRowCell")
    }

    @Test @MainActor func expandedActivityKeepsGrownHeightWithoutOverlappingAdjacentRow() throws {
        let asha = Self.pairing()
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: asha,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Check my sleep and labs",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let step1 = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reply = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your HbA1c is steady at 5.6%.\n\nChecking sleep next",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.snapshot(Self.page(
            entries: [user, step1, reply],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )))

        var toggles: [String: (running: Bool, open: Bool)] = [:]

        func buildView() -> (ChatCollectionView, [ChatCollectionRow]) {
            let lines = shell.chat.transcript.lines()
            let rows = ChatView.collectionRows(
                transcript: shell.chat.transcript,
                lines: lines,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                activityToggles: toggles,
                clockKey: shell.chat.transcript.running?.id,
                replyFlow: .paragraphs
            )
            let bottomKey = ChatView.bottomKey(
                transcript: shell.chat.transcript,
                lines: lines,
                outgoing: [],
                starting: false,
                live: true,
                replyFlow: .paragraphs
            )
            let view = ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in },
                activityToggles: toggles,
                onToggleActivity: { id, running, open in
                    toggles[id] = (running: running, open: open)
                }
            )
            return (view, rows)
        }

        let activityID: ChatCollectionRow.ID = .line(.activity("t-1"))
        let replyID: ChatCollectionRow.ID = .replyBlock(entryId: "r-1", blockIndex: 0)

        let (initialView, initialRows) = buildView()
        let coordinator = initialView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        coordinator.applyUpdate(initialView)
        collectionView.layoutIfNeeded()
        let layout = try #require(coordinator.layout)

        let activityIndex = try #require(initialRows.firstIndex { $0.id == activityID })
        let activityCell = try #require(collectionView.cellForItem(at: IndexPath(item: activityIndex, section: 0)))
        #expect(activityCell.clipsToBounds)

        let collapsedFrame = try #require(layout.frame(for: activityID))
        let replyFrame0 = try #require(layout.frame(for: replyID))
        #expect(collapsedFrame.maxY + ChatTranscriptLayout.rowSpacing <= replyFrame0.minY + 0.5)

        // Expand Activity while running: height grows and pushes the adjacent reply down cleanly.
        toggles["t-1"] = (running: true, open: true)
        let (expandedView, expandedRows) = buildView()
        coordinator.applyUpdate(expandedView)
        collectionView.layoutIfNeeded()

        let expandedFrame1 = try #require(layout.frame(for: activityID))
        let replyFrame1 = try #require(layout.frame(for: replyID))
        #expect(expandedFrame1.height > collapsedFrame.height + 10)
        #expect(expandedFrame1.maxY + ChatTranscriptLayout.rowSpacing <= replyFrame1.minY + 0.5)

        // Two more steps arrive while running & expanded: Activity must grow, never collapse to ~24pt or overlap.
        let step2 = Entry(
            id: "s-2", seq: 2.1, turnId: "t-1", kind: "activity", text: "rufi.get_device_trends",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02.1Z", updatedAt: "2026-10-10T09:00:02.2Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let step3 = Entry(
            id: "s-3", seq: 2.2, turnId: "t-1", kind: "reasoning", text: "**Comparing weekly sleep**\nLooking at 7-day averages.",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:02.5Z", updatedAt: "2026-10-10T09:00:02.6Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(
            revision: 2,
            entries: [step2, step3],
            turns: [Self.turn(id: "t-1", status: "running")],
            chat: nil
        ))
        #expect(shell.chat.transcript.steps(of: "t-1").count == 3)
        let (grownView, grownRows) = buildView()
        let sig1 = try #require(expandedRows.first { $0.id == activityID }).signature
        let sig2 = try #require(grownRows.first { $0.id == activityID }).signature
        #expect(sig1 != sig2)
        coordinator.applyUpdate(grownView)
        collectionView.layoutIfNeeded()

        let expandedFrame2 = try #require(layout.frame(for: activityID))
        let replyFrame2 = try #require(layout.frame(for: replyID))
        #expect(expandedFrame2.height > expandedFrame1.height + 20)
        #expect(expandedFrame2.maxY + ChatTranscriptLayout.rowSpacing <= replyFrame2.minY + 0.5)

        // Turn completes: lifted toggle resets automatically when running flips true -> false.
        #expect(!ActivityView.isUnfolded(turnId: "t-1", running: false, shown: "working", toggles: toggles))
        let doneReply = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your HbA1c is steady at 5.6%.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(
            revision: 3,
            entries: [doneReply],
            turns: [Self.turn(id: "t-1", status: "completed")],
            chat: nil
        ))
        let (finishedView, _) = buildView()
        coordinator.applyUpdate(finishedView)
        collectionView.layoutIfNeeded()

        let finishedFrame = try #require(layout.frame(for: activityID))
        let replyFrame3 = try #require(layout.frame(for: replyID))
        #expect(finishedFrame.height < expandedFrame2.height)
        #expect(finishedFrame.maxY + ChatTranscriptLayout.rowSpacing <= replyFrame3.minY + 0.5)
    }

    @Test func collapsedActivitySignatureIgnoresReasoningBodyDeltas() throws {
        var transcript = Transcript()
        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Review labs",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reasoning = Entry(
            id: "rs-1", seq: 2, turnId: "t-1", kind: "reasoning",
            text: "**Reviewing lab trends**\nChecking HbA1c",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        transcript.apply(.snapshot(Self.page(
            entries: [user, reasoning],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )))

        func activitySignature(toggles: [String: (running: Bool, open: Bool)] = [:]) throws -> Int {
            let lines = transcript.lines()
            let rows = ChatView.collectionRows(
                transcript: transcript,
                lines: lines,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                activityToggles: toggles,
                clockKey: "t-1"
            )
            return try #require(rows.first { $0.id == .line(.activity("t-1")) }).signature
        }

        let initialSig = try activitySignature()

        // Body-only reasoning deltas that keep Words.heading(text) identical must not change signature.
        transcript.apply(.delta(
            revision: 2, entryId: "rs-1", text: " from March and October.",
            updatedAt: "2026-10-10T09:00:02Z", status: "running"
        ))
        #expect(try activitySignature() == initialSig)

        transcript.apply(.delta(
            revision: 3, entryId: "rs-1", text: " Values stayed within target.",
            updatedAt: "2026-10-10T09:00:03Z", status: "running"
        ))
        #expect(try activitySignature() == initialSig)

        // Toggling expanded changes the signature so layout re-measures.
        let expandedSig = try activitySignature(toggles: ["t-1": (running: true, open: true)])
        #expect(expandedSig != initialSig)

        // Adding a new step changes the collapsed signature to reflect the latest displayed summary.
        let tool = Entry(
            id: "s-2", seq: 3, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:04Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        transcript.apply(.update(
            revision: 4, entries: [tool], turns: [Self.turn(id: "t-1", status: "running")], chat: nil
        ))
        #expect(try activitySignature() != initialSig)
    }

    @Test @MainActor func replySplitCachesLinkRefRepliesAndChatModelBatchFlushPreservesExactTranscript() async throws {
        // 1) ReplySplit caches both link-reference replies and Tailwind visual replies cleanly.
        let linkRefReply = """
        See [labs] for the full panel.

        ```rufi-visual
        <table class="w-full [&>tr]:border-b"><tr><td>HbA1c</td><td>5.6%</td></tr></table>
        ```

        [labs]: https://example.com/labs
        """
        let firstRefBlocks = ReplySplit.blocks(of: linkRefReply)
        let cachedRefBlocks = ReplySplit.blocks(of: linkRefReply)
        #expect(firstRefBlocks == [.markdown(linkRefReply, visualOffset: 0)])
        #expect(cachedRefBlocks == firstRefBlocks)

        let visualReply = """
        Recent lipid summary:

        ```rufi-visual
        <table class="w-full [&>tr]:border-b"><tr><td>LDL</td><td>94</td></tr></table>
        ```
        """
        let firstVisualBlocks = ReplySplit.blocks(of: visualReply)
        let cachedVisualBlocks = ReplySplit.blocks(of: visualReply)
        #expect(firstVisualBlocks.count == 2)
        #expect(cachedVisualBlocks == firstVisualBlocks)

        // 2) ChatModel coalesced buffering & batch flushes match synchronous take(_:first:) identically.
        let door = Door(origin: URL(string: "https://chat-batch.test")!, key: "a-key")
        let batched = ChatModel(door: door, person: "asha", pending: Pending(file: PendingTests.file()))
        let direct = ChatModel(door: door, person: "asha", pending: Pending(file: PendingTests.file()))
        defer {
            batched.end()
            direct.end()
        }

        let replyStart = Entry(
            id: "r-1", seq: 1, turnId: "t-1", kind: "reply", text: "",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let opening = StreamLine.snapshot(Self.page(
            entries: [replyStart],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        ))
        batched.take(opening, first: true)
        direct.take(opening, first: true)

        // Rapid non-terminal update + small deltas buffer until a boundary or timer flush.
        let step = Entry(
            id: "rs-1", seq: 0.5, turnId: "t-1", kind: "reasoning", text: "**Checking trends**",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T08:59:59Z", updatedAt: "2026-10-10T08:59:59Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let burst: [StreamLine] = [
            .update(revision: 2, entries: [step], turns: [], chat: nil),
            .delta(revision: 3, entryId: "rs-1", text: "\nComparing", updatedAt: "2026-10-10T09:00:01Z", status: "running"),
            .delta(revision: 4, entryId: "r-1", text: "Steady", updatedAt: "2026-10-10T09:00:02Z", status: "running"),
        ]
        for line in burst {
            batched.enqueueStreamLine(line)
            direct.take(line, first: false)
        }
        // Still buffered before paragraph boundary / 120ms timer.
        #expect(batched.transcript.entries["r-1"]?.text == "")

        // Paragraph boundary flushes the whole batch immediately.
        let paraBoundary = StreamLine.delta(
            revision: 5, entryId: "r-1", text: " results.\n\n",
            updatedAt: "2026-10-10T09:00:03Z", status: "running"
        )
        batched.enqueueStreamLine(paraBoundary)
        direct.take(paraBoundary, first: false)
        #expect(batched.transcript == direct.transcript)

        // Buffered deltas without boundaries flush via the ~120ms coalescing timer.
        let trailing1 = StreamLine.delta(
            revision: 6, entryId: "r-1", text: "Next ",
            updatedAt: "2026-10-10T09:00:04Z", status: "running"
        )
        let trailing2 = StreamLine.delta(
            revision: 7, entryId: "r-1", text: "check in June.",
            updatedAt: "2026-10-10T09:00:05Z", status: "running"
        )
        for line in [trailing1, trailing2] {
            batched.enqueueStreamLine(line)
            direct.take(line, first: false)
        }
        let deadline = ContinuousClock.now + .seconds(2)
        while batched.transcript != direct.transcript, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(batched.transcript == direct.transcript)

        // Terminal update flushes any earlier buffered delta in order before completing the turn.
        let lastChunk = StreamLine.delta(
            revision: 8, entryId: "r-1", text: " All clear.",
            updatedAt: "2026-10-10T09:00:06Z", status: "running"
        )
        let finishTurn = StreamLine.update(
            revision: 9,
            entries: [],
            turns: [Self.turn(id: "t-1", status: "completed")],
            chat: nil
        )
        batched.enqueueStreamLine(lastChunk)
        direct.take(lastChunk, first: false)
        batched.enqueueStreamLine(finishTurn)
        direct.take(finishTurn, first: false)
        #expect(batched.transcript == direct.transcript)
        #expect(batched.transcript.running == nil)
    }

    @Test func dayComponentsCacheHonorsCalendarAndTimeZoneChanges() throws {
        // 2026-12-01T20:00:00Z is Dec 1 in UTC, but Dec 2 in Asia/Kolkata (+05:30).
        let iso = "2026-12-01T20:00:00.000Z"
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = try #require(TimeZone(identifier: "UTC"))
        var kolkata = Calendar(identifier: .gregorian)
        kolkata.timeZone = try #require(TimeZone(identifier: "Asia/Kolkata"))
        var buddhistUTC = Calendar(identifier: .buddhist)
        buddhistUTC.timeZone = try #require(TimeZone(identifier: "UTC"))

        let utcParts = try #require(Words.dayComponents(for: iso, calendar: utc))
        let kolkataParts = try #require(Words.dayComponents(for: iso, calendar: kolkata))
        let buddhistParts = try #require(Words.dayComponents(for: iso, calendar: buddhistUTC))

        #expect(utcParts.year == 2026 && utcParts.month == 12 && utcParts.day == 1)
        #expect(kolkataParts.year == 2026 && kolkataParts.month == 12 && kolkataParts.day == 2)
        #expect(buddhistParts.year == 2569 && buddhistParts.month == 12 && buddhistParts.day == 1)
        // Repeated lookups stay identical across timezones and invalid strings.
        #expect(Words.dayComponents(for: iso, calendar: utc) == utcParts)
        #expect(Words.dayComponents(for: iso, calendar: kolkata) == kolkataParts)
        #expect(Words.dayComponents(for: "not-an-iso", calendar: utc) == nil)
    }

    @Test @MainActor func chatModelIncrementalProjectionAndRowCacheMatchUncachedAcrossAllMutations() throws {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = try #require(TimeZone(identifier: "UTC"))
        var kolkata = Calendar(identifier: .gregorian)
        kolkata.timeZone = try #require(TimeZone(identifier: "Asia/Kolkata"))

        let door = Door(origin: URL(string: "https://chat-proj-cache.test")!, key: "a-key")
        let chat = ChatModel(door: door, person: "asha", pending: Pending(file: PendingTests.file()))
        defer { chat.end() }

        func verifyMatchesUncached(
            calendar: Calendar = utc,
            activityToggles: [String: (running: Bool, open: Bool)] = [:],
            canLoadOlder: Bool = false
        ) {
            let cachedProj = chat.projection(calendar: calendar)
            let freshProj = chat.transcript.projected(calendar: calendar)
            #expect(cachedProj == freshProj)
            #expect(cachedProj.lines == chat.transcript.lines(calendar: calendar))
            #expect(cachedProj.stepsByTurn == chat.transcript.stepsByTurn())
            #expect(cachedProj.foldedReplyIDs == chat.transcript.foldedReplyIDs())

            let clockKey = chat.clock?.key ?? chat.transcript.running?.id
            let clockSince = chat.clock?.since
            let cachedRows = chat.collectionRows(
                projection: cachedProj,
                calendar: calendar,
                outgoing: chat.outgoing,
                canLoadOlder: canLoadOlder,
                olderStatus: chat.older,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: chat.activity,
                activityToggles: activityToggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: chat.replyFlow
            )
            let freshRows = ChatView.collectionRows(
                transcript: chat.transcript,
                lines: freshProj.lines,
                stepsByTurn: freshProj.stepsByTurn,
                outgoing: chat.outgoing,
                canLoadOlder: canLoadOlder,
                olderStatus: chat.older,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: chat.activity,
                activityToggles: activityToggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: chat.replyFlow
            )
            #expect(cachedRows.map(\.id) == freshRows.map(\.id))
            #expect(cachedRows.map(\.signature) == freshRows.map(\.signature))
            for (lhs, rhs) in zip(cachedRows, freshRows) {
                if case let .activity(lTurn, lSteps, lRun, lOpen, _) = lhs.payload,
                   case let .activity(rTurn, rSteps, rRun, rOpen, _) = rhs.payload {
                    #expect(lTurn == rTurn)
                    #expect(lSteps == rSteps)
                    #expect(lRun == rRun)
                    #expect(lOpen == rOpen)
                }
            }
        }

        // 1) Opening snapshot spanning midnight UTC with a running turn.
        let m1 = Entry(
            id: "m-1", seq: 1, turnId: "t-1", kind: "message", text: "Hello",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-12-01T20:00:00.000Z", updatedAt: "2026-12-01T20:00:00.000Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let r1 = Entry(
            id: "r-1", seq: 2, turnId: "t-1", kind: "reply", text: "Done reply.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-12-01T20:01:00.000Z", updatedAt: "2026-12-01T20:01:00.000Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let m2 = Entry(
            id: "m-2", seq: 3, turnId: "t-2", kind: "message", text: "Next check",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-12-02T00:05:00.000Z", updatedAt: "2026-12-02T00:05:00.000Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let r2 = Entry(
            id: "r-2", seq: 4, turnId: "t-2", kind: "reply", text: "",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-12-02T00:06:00.000Z", updatedAt: "2026-12-02T00:06:00.000Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let t1 = Turn(
            id: "t-1", model: "gpt-6-astra", effort: "medium", before: nil, status: "completed",
            endReason: nil, endText: nil, resetsAt: nil,
            startedAt: "2026-12-01T20:00:00.000Z", endedAt: "2026-12-01T20:01:00.000Z", stepsGone: nil
        )
        let t2 = Turn(
            id: "t-2", model: "gpt-6-astra", effort: "medium", before: nil, status: "running",
            endReason: nil, endText: nil, resetsAt: nil,
            startedAt: "2026-12-02T00:05:00.000Z", endedAt: nil, stepsGone: nil
        )
        chat.take(.snapshot(Self.page(entries: [m1, r1, m2, r2], turns: [t1, t2], before: 1)), first: true)
        verifyMatchesUncached(calendar: utc, canLoadOlder: true)
        // Quiet repeat & timezone change (Dec 1 20:00Z + Dec 2 00:05Z are same day in Asia/Kolkata!).
        verifyMatchesUncached(calendar: utc, canLoadOlder: true)
        verifyMatchesUncached(calendar: kolkata, canLoadOlder: true)
        #expect(chat.projection(calendar: utc).lines.filter { if case .day = $0 { return true }; return false }.count == 2)
        #expect(chat.projection(calendar: kolkata).lines.filter { if case .day = $0 { return true }; return false }.count == 1)

        // 2) Blank reasoning -> non-blank reasoning (structural transition) -> body-only update -> heading change.
        let blankThink = Entry(
            id: "t-2.aQ", seq: 3.5, turnId: "t-2", kind: "reasoning", text: "   ",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-12-02T00:05:10.000Z", updatedAt: "2026-12-02T00:05:10.000Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 2, entries: [blankThink], turns: [], chat: nil), first: false)
        verifyMatchesUncached()
        #expect(chat.steps(for: "t-2").isEmpty)

        var thinkPhase1 = blankThink
        thinkPhase1.text = "**Checking labs**\nFirst detail"
        thinkPhase1.updatedAt = "2026-12-02T00:05:15.000Z"
        chat.take(.update(revision: 3, entries: [thinkPhase1], turns: [], chat: nil), first: false)
        verifyMatchesUncached()
        #expect(chat.steps(for: "t-2").count == 1)

        var thinkBodyOnly = thinkPhase1
        thinkBodyOnly.text += "\nMore detail under same heading"
        thinkBodyOnly.updatedAt = "2026-12-02T00:05:20.000Z"
        let structBeforeBody = chat.transcript.structureVersion
        chat.take(.update(revision: 4, entries: [thinkBodyOnly], turns: [], chat: nil), first: false)
        #expect(chat.transcript.structureVersion == structBeforeBody)
        verifyMatchesUncached()
        verifyMatchesUncached(activityToggles: ["t-2": (running: true, open: true)])

        var thinkPhase2 = thinkBodyOnly
        thinkPhase2.text += "\n\n**Summarizing trends**\nWrapping up"
        thinkPhase2.updatedAt = "2026-12-02T00:05:25.000Z"
        chat.take(.update(revision: 5, entries: [thinkPhase2], turns: [], chat: nil), first: false)
        #expect(chat.transcript.structureVersion == structBeforeBody)
        verifyMatchesUncached()
        verifyMatchesUncached(activityToggles: ["t-2": (running: true, open: true)])

        // 3) Streaming reply deltas (content-only edits growing paragraph rows at the tail).
        let structBeforeDelta = chat.transcript.structureVersion
        chat.take(.delta(revision: 6, entryId: "r-2", text: "First paragraph.\n\n", updatedAt: "2026-12-02T00:06:05.000Z", status: "running"), first: false)
        #expect(chat.transcript.structureVersion == structBeforeDelta)
        verifyMatchesUncached()

        chat.take(.delta(revision: 7, entryId: "r-2", text: "Second paragraph.\n\n```rufi-visual\n<div>chart</div>", updatedAt: "2026-12-02T00:06:10.000Z", status: "running"), first: false)
        verifyMatchesUncached()

        chat.take(.delta(revision: 8, entryId: "r-2", text: "\n```", updatedAt: "2026-12-02T00:06:15.000Z", status: "done"), first: false)
        verifyMatchesUncached()

        // 4) Turn completion updates structure & cached Activity row.
        let t2Done = Turn(
            id: "t-2", model: "gpt-6-astra", effort: "medium", before: nil, status: "completed",
            endReason: nil, endText: nil, resetsAt: nil,
            startedAt: "2026-12-02T00:05:00.000Z", endedAt: "2026-12-02T00:06:15.000Z", stepsGone: nil
        )
        chat.take(.update(revision: 9, entries: [], turns: [t2Done], chat: nil), first: false)
        #expect(chat.transcript.structureVersion > structBeforeDelta)
        verifyMatchesUncached()
    }

    @Test @MainActor func pureAppendInsertsNewReplyBlocksInSyncWithCollectionView() throws {
        let pairing = Self.pairing(folder: "pure-append-test")
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: PendingTests.file())
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let msg = Entry(
            id: "m-1", seq: 1, turnId: "t-1", kind: "message", text: "Show trend summary",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reply = Entry(
            id: "r-1", seq: 2, turnId: "t-1", kind: "reply", text: "First paragraph.\n\nSecond paragraph still writing",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.snapshot(Self.page(entries: [msg, reply], turns: [Self.turn(id: "t-1", status: "running")], before: nil)), first: true)

        func buildView() -> (ChatCollectionView, [ChatCollectionRow]) {
            let proj = shell.chat.projection()
            let rows = shell.chat.collectionRows(
                projection: proj,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                clockKey: shell.chat.clock?.key,
                clockSince: shell.chat.clock?.since,
                replyFlow: .paragraphs
            )
            let bottomKey = ChatView.bottomKey(
                transcript: shell.chat.transcript,
                lines: proj.lines,
                stepsByTurn: proj.stepsByTurn,
                outgoing: [],
                starting: false,
                live: true,
                replyFlow: .paragraphs
            )
            let view = ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
            return (view, rows)
        }

        let (initialView, initialRows) = buildView()
        let coordinator = initialView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        coordinator.applyUpdate(initialView)
        collectionView.layoutIfNeeded()
        let layout = try #require(coordinator.layout)

        #expect(collectionView.numberOfItems(inSection: 0) == initialRows.count)
        #expect(layout.rowIDs.count == initialRows.count)

        // Append enough text to finish additional prose blocks (triggers pureAppend).
        let longChunk = "\n\n" + String(repeating: "Fictional steady trend note for paragraph two. ", count: 14) + "\n\nTrailing block"
        shell.chat.take(.delta(revision: 2, entryId: "r-1", text: longChunk, updatedAt: "2026-10-10T09:00:02Z", status: "running"), first: false)
        let (appendedView, appendedRows) = buildView()
        #expect(appendedRows.count > initialRows.count)
        coordinator.applyUpdate(appendedView)
        collectionView.layoutIfNeeded()

        #expect(collectionView.numberOfItems(inSection: 0) == appendedRows.count)
        #expect(layout.rowIDs == appendedRows.map(\.id))
        for i in 1..<layout.frames.count {
            #expect(layout.frames[i - 1].maxY + ChatTranscriptLayout.rowSpacing <= layout.frames[i].minY + 0.5)
        }
    }

    @Test @MainActor func rowCacheShiftsTrailingEmptyRangesWhenEarlierEntryGrows() throws {
        let pairing = Self.pairing(folder: "trailing-empty-range")
        let chat = ChatModel(
            door: Door(origin: pairing.origin, key: "a-key"),
            person: pairing.person.id,
            pending: Pending(file: PendingTests.file()),
            cache: nil,
            pairing: pairing
        )
        defer { chat.end() }

        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Check options",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let fallbackQuestion = Entry(
            id: "q-1", seq: 2, turnId: "t-1", kind: "question", text: "Short fallback",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let unfinishedReply = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Still typing first line",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.snapshot(Self.page(entries: [user, fallbackQuestion, unfinishedReply], turns: [Self.turn(id: "t-1", status: "running")], before: nil)), first: true)

        func cachedRows() -> [ChatCollectionRow] {
            let proj = chat.projection()
            return chat.collectionRows(
                projection: proj, outgoing: [], canLoadOlder: false, olderStatus: .idle,
                startingSince: nil, away: false, live: true, activitySetting: "working",
                clockKey: "t-1", clockSince: nil, replyFlow: .paragraphs
            )
        }
        func freshRows() -> [ChatCollectionRow] {
            let proj = chat.transcript.projected()
            return ChatView.collectionRows(
                transcript: chat.transcript, lines: proj.lines, stepsByTurn: proj.stepsByTurn,
                outgoing: [], canLoadOlder: false, olderStatus: .idle, startingSince: nil,
                away: false, live: true, activitySetting: "working", clockKey: "t-1", replyFlow: .paragraphs
            )
        }

        // Prime cache: q-1 has 1 block, r-1 is trailing with 0 rendered rows.
        #expect(cachedRows().map(\.id) == freshRows().map(\.id))

        // Grow q-1 from 1 block to 2 blocks while r-1 still has 0 rendered rows.
        let expandedQuestion = Entry(
            id: "q-1", seq: 2, turnId: "t-1", kind: "question",
            text: "First block.\n\n```rufi-visual\n<div>card</div>\n```",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 2, entries: [expandedQuestion], turns: [], chat: nil), first: false)
        #expect(cachedRows().map(\.id) == freshRows().map(\.id))

        // Now r-1 finishes its first paragraph: it must appear AFTER both q-1 blocks, never spliced between them.
        chat.take(.delta(revision: 3, entryId: "r-1", text: ".\n\nNext line", updatedAt: "2026-10-10T09:00:04Z", status: "running"), first: false)
        let afterGrow = cachedRows()
        let expected = freshRows()
        #expect(afterGrow.map(\.id) == expected.map(\.id))
        #expect(afterGrow.dropLast().last?.id == .replyBlock(entryId: "r-1", blockIndex: 0))
        #expect(afterGrow.last?.id == .streamingTail(turnId: "t-1"))
    }

    @Test func negligibleHeightsFastRejectBurstsCoalesceAndDragPausesVisualPrefetch() throws {
        let pairing = Self.pairing(person: "asha", folder: "height-coalesce-\(UUID().uuidString)")
        LiveVisualPool.shared.clear(pairing: pairing)
        defer { LiveVisualPool.shared.clear(pairing: pairing) }

        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let filler = String(repeating: "Steady fictional check-in paragraph covering weekly markers. ", count: 5)
        let entries: [Entry] = [
            Self.entry(id: "r-1", seq: 1, kind: "reply", text: filler),
            Self.entry(id: "r-2", seq: 2, kind: "reply", text: filler),
            Self.entry(id: "r-3", seq: 3, kind: "reply", text: filler),
            Self.entry(id: "r-4", seq: 4, kind: "reply", text: filler),
            Self.entry(id: "r-5", seq: 5, kind: "reply", text: filler),
            Self.entry(id: "v-1", seq: 6, kind: "reply", text: "```rufi-visual\n<div style=\"height:150px\">One</div>\n```"),
            Self.entry(id: "v-2", seq: 7, kind: "reply", text: "```rufi-visual\n<div style=\"height:170px\">Two</div>\n```"),
        ]
        shell.chat.take(.snapshot(Self.page(entries: entries, turns: [], before: nil)), first: false)
        let proj = shell.chat.projection()
        let rows = shell.chat.collectionRows(
            projection: proj,
            outgoing: [],
            canLoadOlder: false,
            olderStatus: .idle,
            startingSince: nil,
            away: false,
            live: true,
            activitySetting: "working",
            clockKey: nil,
            clockSince: nil,
            replyFlow: .paragraphs
        )
        let bottomKey = ChatView.bottomKey(transcript: shell.chat.transcript, lines: proj.lines, outgoing: [], starting: false)

        let view = ChatCollectionView(
            shell: shell,
            chat: shell.chat,
            sheet: false,
            rows: rows,
            bottomKey: bottomKey,
            canLoadOlder: false,
            topInset: 59,
            bottomInset: 100,
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            onOpenStep: { _ in },
            onOpenQuestion: { _ in },
            onExpandVisual: { _ in }
        )
        let coordinator = view.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 320)
        coordinator.applyUpdate(view)
        let layout = try #require(coordinator.layout)

        // Position unpinned on r-4 so r-1, r-2, r-3 sit strictly above the visible viewport.
        let r1 = try #require(rows.first { $0.id == .replyBlock(entryId: "r-1", blockIndex: 0) })
        let r2 = try #require(rows.first { $0.id == .replyBlock(entryId: "r-2", blockIndex: 0) })
        let r3 = try #require(rows.first { $0.id == .replyBlock(entryId: "r-3", blockIndex: 0) })
        let r4ID = ChatCollectionRow.ID.replyBlock(entryId: "r-4", blockIndex: 0)
        let r4FrameBefore = try #require(layout.frame(for: r4ID))
        coordinator.scrollViewWillBeginDragging(collectionView)
        collectionView.contentOffset = CGPoint(x: 0, y: r4FrameBefore.minY - 59)
        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: false)
        #expect(!coordinator.isPinned)
        let r4ScreenYBefore = r4FrameBefore.minY - collectionView.contentOffset.y

        let widthToken = Int(layout.contentWidth.rounded())
        let h1 = try #require(layout.frame(for: r1.id)).height
        let h2 = try #require(layout.frame(for: r2.id)).height
        let h3 = try #require(layout.frame(for: r3.id)).height

        // (a) Negligible height jitter (<= 0.5 pt) is fast-rejected with 0 layout passes.
        coordinator.handleRowHeightChange(r1.id, signature: r1.signature, width: widthToken, newHeight: h1 + 0.4)
        coordinator.enqueueRowHeightChange(r2.id, signature: r2.signature, width: widthToken, newHeight: h2 + 0.3)
        coordinator.flushPendingHeightChanges()
        #expect(coordinator.heightLayoutPassCount == 0)

        // (a2) Returning to committed height within the same tick cancels the queued intermediate height.
        coordinator.enqueueRowHeightChange(r1.id, signature: r1.signature, width: widthToken, newHeight: h1 + 120)
        coordinator.enqueueRowHeightChange(r1.id, signature: r1.signature, width: widthToken, newHeight: h1)
        coordinator.flushPendingHeightChanges()
        #expect(coordinator.heightLayoutPassCount == 0)
        #expect(layout.frame(for: r1.id)?.height == h1)

        // (b) Burst of 3 above-viewport height callbacks coalesces into ONE layout pass with 0.0 pt anchor drift.
        coordinator.enqueueRowHeightChange(r1.id, signature: r1.signature, width: widthToken, newHeight: h1 + 40)
        coordinator.enqueueRowHeightChange(r2.id, signature: r2.signature, width: widthToken, newHeight: h2 + 60)
        coordinator.enqueueRowHeightChange(r3.id, signature: r3.signature, width: widthToken, newHeight: h3 + 30)
        coordinator.flushPendingHeightChanges()
        #expect(coordinator.heightLayoutPassCount == 1)
        #expect(layout.frame(for: r1.id)?.height == h1 + 40)
        #expect(layout.frame(for: r2.id)?.height == h2 + 60)
        #expect(layout.frame(for: r3.id)?.height == h3 + 30)
        let r4FrameAfter = try #require(layout.frame(for: r4ID))
        #expect(abs((r4FrameAfter.minY - collectionView.contentOffset.y) - r4ScreenYBefore) < 0.01)

        // (c) Prefetch skips visuals while actively dragging and warms at most 1 visual per calm batch.
        let visualIndices = rows.enumerated().compactMap { index, row -> IndexPath? in
            if case .visual = row.payload { return IndexPath(item: index, section: 0) }
            return nil
        }
        #expect(visualIndices.count == 2)
        let pairingKey = LiveVisualPool.pairingKey(for: pairing)
        let createdBeforeDragPrefetch = LiveVisualController.createdCountByPairing[pairingKey, default: 0]
        coordinator.scrollViewWillBeginDragging(collectionView)
        coordinator.collectionView(collectionView, prefetchItemsAt: visualIndices)
        #expect(LiveVisualController.createdCountByPairing[pairingKey, default: 0] == createdBeforeDragPrefetch)

        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: false)
        coordinator.collectionView(collectionView, prefetchItemsAt: visualIndices)
        #expect(LiveVisualController.createdCountByPairing[pairingKey, default: 0] == createdBeforeDragPrefetch + 1)
    }

    @Test func pureUIKitCellsRenderSizeAndToggleCollapsedActivity() throws {
        let pairing = Self.pairing(person: "asha", folder: "uikit-cells-\(UUID().uuidString)")
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message",
            text: "How did my fictional weekly walk average compare to last month?",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let step = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_device_trends",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let reply = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply",
            text: "Your fictional weekly average was steady at **7,400 steps**.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:05Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.snapshot(Self.page(
            entries: [user, step, reply],
            turns: [Self.turn(id: "t-1", status: "completed")],
            before: nil
        )), first: false)

        var toggles: [String: (running: Bool, open: Bool)] = [:]
        func buildView(dark: Bool = false, category: UIContentSizeCategory = .large) -> (ChatCollectionView, [ChatCollectionRow]) {
            let proj = shell.chat.projection()
            let rows = shell.chat.collectionRows(
                projection: proj,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                activityToggles: toggles,
                clockKey: nil,
                clockSince: nil,
                replyFlow: .paragraphs
            )
            let bottomKey = ChatView.bottomKey(transcript: shell.chat.transcript, lines: proj.lines, outgoing: [], starting: false)
            let view = ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: dark,
                fontSize: 17,
                contentSizeCategory: category,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in },
                activityToggles: toggles,
                onToggleActivity: { id, running, open in
                    toggles[id] = (running: running, open: open)
                }
            )
            return (view, rows)
        }

        let (initialView, initialRows) = buildView()
        let coordinator = initialView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        coordinator.applyUpdate(initialView)
        collectionView.layoutIfNeeded()
        let layout = try #require(coordinator.layout)

        // All 4 rows are pure UIKit (zero hosted heights measured!).
        #expect(coordinator.cachedHostedHeightCount == 0)

        let dayIdx = try #require(initialRows.firstIndex { $0.id == .line(.day("u-1")) })
        let msgIdx = try #require(initialRows.firstIndex { $0.id == .line(.entry("u-1")) })
        let actIdx = try #require(initialRows.firstIndex { $0.id == .line(.activity("t-1")) })
        let repIdx = try #require(initialRows.firstIndex { $0.id == .replyBlock(entryId: "r-1", blockIndex: 0) })

        let dayCell = try #require(collectionView.cellForItem(at: IndexPath(item: dayIdx, section: 0)) as? DayDividerCell)
        #expect(dayCell.label.text == Words.dayLine(user.createdAt))
        #expect(layout.frame(for: .line(.day("u-1")))?.height == DayDividerCell.height(contentSizeCategory: .large))

        let bubbleCell = try #require(collectionView.cellForItem(at: IndexPath(item: msgIdx, section: 0)) as? PlainMessageBubbleCell)
        #expect(bubbleCell.textView.text == user.text)
        let bubbleFrame = try #require(layout.frame(for: .line(.entry("u-1"))))
        let fittedBubbleTextHeight = bubbleCell.textView.sizeThatFits(
            CGSize(width: bubbleCell.textView.bounds.width, height: .greatestFiniteMagnitude)
        ).height
        #expect(bubbleFrame.height >= fittedBubbleTextHeight + PlainMessageBubbleCell.verticalPadding * 2 - 1)

        let collapsedCell = try #require(collectionView.cellForItem(at: IndexPath(item: actIdx, section: 0)) as? CollapsedActivityCell)
        #expect(collapsedCell.labelText?.contains("Activity") == true)
        let collapsedFrame = try #require(layout.frame(for: .line(.activity("t-1"))))
        #expect(collapsedFrame.height == CollapsedActivityCell.height(contentSizeCategory: .large))

        #expect(collectionView.cellForItem(at: IndexPath(item: repIdx, section: 0)) is NativeMarkdownCell)

        // Tapping CollapsedActivityCell flips it cleanly to expanded HostedRowCell.
        collapsedCell.triggerTap()
        #expect(toggles["t-1"]?.running == false)
        #expect(toggles["t-1"]?.open == true)

        let (expandedView, expandedRows) = buildView()
        #expect(expandedRows[actIdx].payload.cellKind == .hosted)
        coordinator.applyUpdate(expandedView)
        collectionView.layoutIfNeeded()
        #expect(collectionView.cellForItem(at: IndexPath(item: actIdx, section: 0)) is HostedRowCell)
        let expandedFrame = try #require(layout.frame(for: .line(.activity("t-1"))))
        #expect(expandedFrame.height > collapsedFrame.height + 10)

        // Toggling back flips seamlessly to CollapsedActivityCell.
        toggles["t-1"] = (running: false, open: false)
        let (recollapsedView, recollapsedRows) = buildView()
        #expect(recollapsedRows[actIdx].payload.cellKind == .collapsedActivity)
        coordinator.applyUpdate(recollapsedView)
        collectionView.layoutIfNeeded()
        #expect(collectionView.cellForItem(at: IndexPath(item: actIdx, section: 0)) is CollapsedActivityCell)
        #expect(layout.frame(for: .line(.activity("t-1")))?.height == collapsedFrame.height)
    }

    @Test func messagesWithChipsQuotesOrPendingCaptionStayOnHostedRowCell() throws {
        let pairing = Self.pairing(person: "asha", folder: "hosted-routing-\(UUID().uuidString)")
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let plainMsg = Entry(
            id: "m-plain", seq: 1, turnId: nil, kind: "message", text: "Plain hello",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let plainSteer = Entry(
            id: "m-steer", seq: 2, turnId: nil, kind: "steer", text: "Focus on sleep first",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:01:00Z", updatedAt: "2026-10-10T09:01:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let docChipMsg = Entry(
            id: "m-chip", seq: 3, turnId: nil, kind: "message", text: "Read this lab report",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:02:00Z", updatedAt: "2026-10-10T09:02:00Z",
            refs: [Chip(type: "document", id: "doc-1", label: "Lab Report")],
            link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let quoteMsg = Entry(
            id: "m-quote", seq: 4, turnId: nil, kind: "message", text: "Book",
            activity: nil, detail: nil, status: nil,
            createdAt: "2026-10-10T09:03:00Z", updatedAt: "2026-10-10T09:03:00Z",
            refs: [Chip(type: "question", id: "q-1", label: "Next visit")],
            link: nil, agent: nil, from: nil, card: nil, answer: nil
        )

        shell.chat.take(.snapshot(Self.page(
            entries: [plainMsg, plainSteer, docChipMsg, quoteMsg],
            turns: [],
            before: nil
        )), first: false)

        let pendingOutgoing = ChatModel.Outgoing(id: "out-pending", text: "Waiting offline", chips: [], state: .pending)
        let plainOutgoing = ChatModel.Outgoing(id: "out-plain", text: "Sending now", chips: [], state: .sent)
        let chippedOutgoing = ChatModel.Outgoing(
            id: "out-chip",
            text: "Attached file",
            chips: [Chip(type: "document", id: "doc-2", label: "Scan")],
            state: .sent
        )

        let proj = shell.chat.projection()
        let rows = shell.chat.collectionRows(
            projection: proj,
            outgoing: [pendingOutgoing, plainOutgoing, chippedOutgoing],
            canLoadOlder: false,
            olderStatus: .idle,
            startingSince: nil,
            away: true,
            live: false,
            activitySetting: "working",
            clockKey: nil,
            clockSince: nil,
            replyFlow: .paragraphs
        )

        func cellKind(for id: ChatCollectionRow.ID) throws -> ChatCollectionRow.Payload.CellKind {
            try #require(rows.first { $0.id == id }).payload.cellKind
        }

        #expect(try cellKind(for: .line(.entry("m-plain"))) == .plainMessageBubble)
        #expect(try cellKind(for: .line(.entry("m-steer"))) == .plainMessageBubble)
        #expect(try cellKind(for: .line(.entry("m-chip"))) == .hosted)
        #expect(try cellKind(for: .line(.entry("m-quote"))) == .hosted)
        #expect(try cellKind(for: .outgoing("out-pending")) == .hosted)
        #expect(try cellKind(for: .outgoing("out-plain")) == .plainMessageBubble)
        #expect(try cellKind(for: .outgoing("out-chip")) == .hosted)
    }

    @Test func nativeMarkdownHeightCacheAndCellRedundantConfigureSkip() throws {
        MarkdownAttributedRenderer.clearCache()
        let theme = Rufi.Theme()
        let width: CGFloat = 358
        let samples = [
            "Single fictional summary sentence.",
            "### Weekly Overview\n\nFirst fictional paragraph with **bold**, *italic*, and `inline_code`.\n\n- Bullet one with [link](https://example.com)\n- Bullet two wrapping cleanly across lines to check TextKit parity.\n\n> Quoted fictional baseline note.",
            "1. First ordered marker check\n2. Second ordered marker check\n3. Third ordered marker check",
        ]

        // Verify exact height parity between NSLayoutManager measurement and NativeMarkdownCell's UITextView,
        // and verify height cache hits across light <-> dark toggles.
        let cell = NativeMarkdownCell(frame: CGRect(x: 0, y: 0, width: width, height: 100))
        for sample in samples {
            let lightHeight = MarkdownAttributedRenderer.measureHeight(
                text: sample,
                width: width,
                theme: theme,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                person: "asha"
            )
            let cacheCountAfterLight = MarkdownAttributedRenderer.cachedHeightCount
            let darkHeight = MarkdownAttributedRenderer.measureHeight(
                text: sample,
                width: width,
                theme: theme,
                dark: true,
                fontSize: 17,
                contentSizeCategory: .large,
                person: "asha"
            )
            #expect(lightHeight == darkHeight)
            #expect(MarkdownAttributedRenderer.cachedHeightCount == cacheCountAfterLight)

            cell.configure(text: sample, theme: theme, dark: false, fontSize: 17, person: "asha", onFollowPath: { _ in })
            let fitted = cell.textView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height.rounded(.up)
            #expect(lightHeight >= fitted)
            #expect(abs(lightHeight - fitted) <= 1)
        }

        // Verify NativeMarkdownCell skips redundant attributedText assignment when (text, dark, fontSize, person) match.
        let repeatText = samples[1]
        let repeatCell = NativeMarkdownCell(frame: CGRect(x: 0, y: 0, width: width, height: 100))
        repeatCell.configure(text: repeatText, theme: theme, dark: false, fontSize: 17, person: "asha", onFollowPath: { _ in })
        #expect(repeatCell.attributedTextAssignCount == 1)
        repeatCell.configure(text: repeatText, theme: theme, dark: false, fontSize: 17, person: "asha", onFollowPath: { _ in })
        #expect(repeatCell.attributedTextAssignCount == 1)
        repeatCell.configure(text: repeatText, theme: theme, dark: true, fontSize: 17, person: "asha", onFollowPath: { _ in })
        #expect(repeatCell.attributedTextAssignCount == 2)

        // Verify standalone fenced code blocks and link-free GFM tables route natively and size cleanly,
        // while tables containing clickable links stay on HostedRowCell.
        let codeMarkdown = "```json\n{\n  \"steps\": 7400,\n  \"status\": \"steady\"\n}\n```"
        let extractedCode = try #require(MarkdownAttributedRenderer.standaloneCodeBlock(from: codeMarkdown))
        #expect(extractedCode.contains("\"steps\": 7400"))
        let codeSize = CodeBlockCell.measureSize(code: extractedCode, fontSize: 17)
        let codeCell = CodeBlockCell(frame: CGRect(x: 0, y: 0, width: width, height: codeSize.height))
        codeCell.configure(code: extractedCode, contentSize: codeSize, theme: theme, dark: false, fontSize: 17)
        codeCell.layoutIfNeeded()
        let fittedCodeH = codeCell.textView.sizeThatFits(
            CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        ).height
        #expect(codeSize.height >= fittedCodeH + CodeBlockCell.padding * 2 - 1)

        let plainTable = "| Metric | Value |\n|---|---:|\n| Resting | 60 |\n| Sleep | 7.5h |"
        #expect(MarkdownAttributedRenderer.canRenderTableNatively(plainTable))
        let tableLight = try #require(MarkdownAttributedRenderer.renderTable(
            plainTable, theme: theme, dark: false, fontSize: 17, person: "asha"
        ))
        let tableDarkHeight = MarkdownAttributedRenderer.measureTableHeight(
            plainTable, theme: theme, dark: true, fontSize: 17, person: "asha"
        )
        #expect(tableLight.rows.count == 3)
        #expect(tableLight.alignments == [.left, .right])
        #expect(tableLight.totalHeight == tableDarkHeight)

        let linkedTable = "| Metric | Source |\n|---|---|\n| Labs | [Report](https://example.com) |"
        #expect(!MarkdownAttributedRenderer.canRenderTableNatively(linkedTable))
    }

    @Test func prependPaginationWithPureUIKitCellsPreservesZeroAnchorDrift() async throws {
        let host = "uikit-prepend-\(UUID().uuidString.lowercased()).test"
        let pairing = Pairing(
            origin: URL(string: "https://\(host)")!,
            app: "app-asha",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Asha's Mac",
            folder: "uikit-prepend-\(UUID().uuidString)"
        )
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        func makeTurns(range: ClosedRange<Int>, dayPrefix: String) -> ([Entry], [Turn]) {
            var entries: [Entry] = []
            var turns: [Turn] = []
            for t in range {
                let tid = "t-\(t)"
                let seq = Double((t - 1) * 3 + 1)
                let minute = String(format: "%02d", t % 60)
                let ts = "\(dayPrefix)T09:\(minute):00Z"
                entries.append(Entry(
                    id: "u-\(t)", seq: seq, turnId: tid, kind: "message",
                    text: "Fictional message #\(t) checking weekly walking and hydration rhythm.",
                    activity: nil, detail: nil, status: nil,
                    createdAt: ts, updatedAt: ts,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: "s-\(t)", seq: seq + 1, turnId: tid, kind: "activity",
                    text: "rufi.get_records turn_\(t)",
                    activity: "tool", detail: nil, status: "done",
                    createdAt: ts, updatedAt: ts,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: "r-\(t)", seq: seq + 2, turnId: tid, kind: "reply",
                    text: "Fictional summary #\(t): steady cadence logged across the window.\n\nFollow-up observation #\(t) stays on track.",
                    activity: nil, detail: nil, status: "done",
                    createdAt: ts, updatedAt: ts,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                turns.append(Self.turn(id: tid, status: "completed"))
            }
            return (entries, turns)
        }

        let (newerEntries, newerTurns) = makeTurns(range: 11...20, dayPrefix: "2026-10-12")
        let (olderEntries, olderTurns) = makeTurns(range: 1...10, dayPrefix: "2026-10-11")
        let olderPage = Self.page(entries: olderEntries, turns: olderTurns, before: nil)
        let olderJSON = String(decoding: try JSONEncoder().encode(olderPage), as: UTF8.self)
        StandInDoor.register(host: host) { _ in (200, olderJSON) }
        defer { StandInDoor.unregister(host: host) }
        shell.chat.take(.snapshot(Self.page(entries: newerEntries, turns: newerTurns, before: 31)), first: false)

        func buildView(canLoadOlder: Bool) -> (ChatCollectionView, [ChatCollectionRow]) {
            let proj = shell.chat.projection()
            let rows = shell.chat.collectionRows(
                projection: proj,
                outgoing: [],
                canLoadOlder: canLoadOlder,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                clockKey: nil,
                clockSince: nil,
                replyFlow: .paragraphs
            )
            let bottomKey = ChatView.bottomKey(transcript: shell.chat.transcript, lines: proj.lines, outgoing: [], starting: false)
            let view = ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: canLoadOlder,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
            return (view, rows)
        }

        let (initialView, initialRows) = buildView(canLoadOlder: true)
        let coordinator = initialView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        coordinator.applyUpdate(initialView)
        collectionView.layoutIfNeeded()
        let layout = try #require(coordinator.layout)

        // Unpin in the middle of the newer page.
        let midY = max(-59, (layout.contentSize.height - collectionView.bounds.height) * 0.5)
        coordinator.scrollViewWillBeginDragging(collectionView)
        collectionView.contentOffset = CGPoint(x: 0, y: midY)
        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: false)
        collectionView.layoutIfNeeded()
        #expect(!coordinator.isPinned)

        let visibleTopY = collectionView.contentOffset.y + 59
        let anchorRow = try #require(initialRows.first { row in
            guard row.isContentAnchor, let frame = layout.frame(for: row.id) else { return false }
            return frame.maxY >= visibleTopY
        })
        let anchorFrameBefore = try #require(layout.frame(for: anchorRow.id))
        let screenYBefore = anchorFrameBefore.minY - collectionView.contentOffset.y

        // Prepend the older page through production ChatModel.loadOlder()
        // (day divider + 10 plain messages + 10 collapsed activities + 10 replies).
        await shell.chat.loadOlder()
        #expect(shell.chat.transcript.entries.count == 60)

        let (prependedView, prependedRows) = buildView(canLoadOlder: false)
        coordinator.applyUpdate(prependedView)
        collectionView.layoutIfNeeded()

        // Confirm pure UIKit cell kinds across prepended rows and 0.00 px anchor drift.
        #expect(prependedRows.contains { $0.payload.cellKind == .dayDivider })
        #expect(prependedRows.contains { $0.payload.cellKind == .plainMessageBubble })
        #expect(prependedRows.contains { $0.payload.cellKind == .collapsedActivity })
        #expect(coordinator.cachedHostedHeightCount == 0)

        let anchorFrameAfter = try #require(layout.frame(for: anchorRow.id))
        let screenYAfter = anchorFrameAfter.minY - collectionView.contentOffset.y
        let driftPx3x = abs(screenYAfter - screenYBefore) * 3.0
        #expect(driftPx3x < 0.01)
    }

    @Test @MainActor func nativeTableSelectableScrollsToTopFalseAndRTLMirroring() throws {
        let theme = Rufi.Theme()

        // 1. Native table cells stay selectable for Copy, preserve horizontal offset on theme switch,
        //    and both nested horizontal scrollers disable scrollsToTop.
        let md = """
        | Metric | Value | Notes |
        | :--- | ---: | :--- |
        | Sleep | 7.5h | Consistent bedtime across the week |
        | HRV | 58 ms | Steady overnight recovery |
        """
        let lightTable = try #require(
            MarkdownAttributedRenderer.renderTable(md, theme: theme, dark: false, fontSize: 17, person: "asha")
        )
        let darkTable = try #require(
            MarkdownAttributedRenderer.renderTable(md, theme: theme, dark: true, fontSize: 17, person: "asha")
        )
        let tableCell = MarkdownTableCell(frame: CGRect(x: 0, y: 0, width: 220, height: lightTable.totalHeight))
        #expect(tableCell.scrollView.scrollsToTop == false)
        tableCell.configure(text: md, table: lightTable, dark: false, fontSize: 17)
        tableCell.layoutIfNeeded()

        let visibleCells = tableCell.cellTextViews.filter { !$0.isHidden }
        #expect(visibleCells.count == 9)
        for view in visibleCells {
            #expect(view.isSelectable == true)
            #expect(view.isEditable == false)
        }
        #expect(visibleCells.contains { $0.text == "7.5h" })

        tableCell.scrollView.contentOffset = CGPoint(x: 42, y: 0)
        // Switching theme on the same table preserves horizontal reading offset.
        tableCell.configure(text: md, table: darkTable, dark: true, fontSize: 17)
        #expect(abs(tableCell.scrollView.contentOffset.x - 42) < 0.5)

        // Reuse resets horizontal scroll offset.
        tableCell.prepareForReuse()
        #expect(tableCell.scrollView.contentOffset == .zero)

        let codeCell = CodeBlockCell(frame: CGRect(x: 0, y: 0, width: 220, height: 60))
        #expect(codeCell.scrollView.scrollsToTop == false)

        // 2. RTL layout mirrors plain bubbles, collapsed activity headers, and table columns.
        let rtlWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: max(358, lightTable.totalWidth), height: 400))
        rtlWindow.traitOverrides.layoutDirection = .rightToLeft

        let rtlBubble = PlainMessageBubbleCell(frame: CGRect(x: 0, y: 0, width: 358, height: 44))
        rtlWindow.addSubview(rtlBubble)
        rtlBubble.updateTraitsIfNeeded()
        let bubbleSize = PlainMessageBubbleCell.measureSize(text: "Short", contentWidth: 358, contentSizeCategory: .large)
        rtlBubble.configure(text: "Short", bubbleSize: bubbleSize, theme: theme, dark: false, contentSizeCategory: .large)
        rtlBubble.layoutIfNeeded()
        #expect(rtlBubble.bubbleView.frame.minX == 0)

        let rtlActivity = CollapsedActivityCell(frame: CGRect(x: 0, y: 50, width: 358, height: 28))
        rtlWindow.addSubview(rtlActivity)
        rtlActivity.updateTraitsIfNeeded()
        rtlActivity.configure(label: "Worked for 4s", dark: false, contentSizeCategory: .large, onTap: {})
        rtlActivity.setNeedsLayout()
        rtlActivity.layoutIfNeeded()
        #expect(rtlActivity.chevronFrameInContent.minX > rtlActivity.titleFrameInContent.maxX)

        let rtlTable = MarkdownTableCell(frame: CGRect(x: 0, y: 90, width: lightTable.totalWidth, height: lightTable.totalHeight))
        rtlWindow.addSubview(rtlTable)
        rtlTable.updateTraitsIfNeeded()
        rtlTable.configure(text: md, table: lightTable, dark: false, fontSize: 17)
        rtlTable.setNeedsLayout()
        rtlTable.layoutIfNeeded()
        #expect(rtlTable.cellTextViews[0].frame.minX > rtlTable.cellTextViews[2].frame.minX)
        #expect(rtlTable.cellTextViews[0].textAlignment == .right)
        #expect(rtlTable.cellTextViews[1].textAlignment == .left)

        // 3. Independent light vs dark height parity + narrow accessibility-size emoji/long-token height check.
        let sample = "🩺 UnbrokenToken_2026_FictionalSummary_ABCDEFGHIJKLMN with **bold** and `code`."
        let narrowWidth: CGFloat = 210
        let lightAttr = MarkdownAttributedRenderer.render(sample, theme: theme, dark: false, fontSize: 23, person: "asha")
        let darkAttr = MarkdownAttributedRenderer.render(sample, theme: theme, dark: true, fontSize: 23, person: "asha")
        let lightMeasured = MarkdownAttributedRenderer.measure(lightAttr, width: narrowWidth)
        let darkMeasured = MarkdownAttributedRenderer.measure(darkAttr, width: narrowWidth)
        #expect(abs(lightMeasured - darkMeasured) <= 1.0)

        let cell = NativeMarkdownCell(frame: CGRect(x: 0, y: 0, width: narrowWidth, height: lightMeasured))
        cell.configure(text: sample, theme: theme, dark: true, fontSize: 23, person: "asha", onFollowPath: { _ in })
        let tvFit = cell.textView.sizeThatFits(CGSize(width: narrowWidth, height: .greatestFiniteMagnitude)).height.rounded(.up)
        #expect(darkMeasured >= tvFit)
    }

    @Test @MainActor func streamingTailRowVisibilityLabelsZeroChurnAndCompletion() throws {
        let pairing = Self.pairing(folder: "streaming-tail-\(UUID().uuidString)")
        let chat = ChatModel(
            door: Door(origin: pairing.origin, key: "a-key"),
            person: pairing.person.id,
            pending: Pending(file: PendingTests.file()),
            cache: nil,
            pairing: pairing
        )
        defer { chat.end() }

        func buildRows(live: Bool = true, replyFlow: ReplyFlow = .paragraphs) -> [ChatCollectionRow] {
            let proj = chat.projection()
            let cached = chat.collectionRows(
                projection: proj,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: !live,
                live: live,
                activitySetting: "working",
                clockKey: "t-1",
                clockSince: nil,
                replyFlow: replyFlow
            )
            let fresh = ChatView.collectionRows(
                transcript: chat.transcript,
                lines: proj.lines,
                stepsByTurn: proj.stepsByTurn,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: !live,
                live: live,
                activitySetting: "working",
                clockKey: "t-1",
                replyFlow: replyFlow
            )
            #expect(cached.map(\.id) == fresh.map(\.id))
            #expect(cached.map(\.signature) == fresh.map(\.signature))
            return cached
        }

        func tailRow(in rows: [ChatCollectionRow]) -> (row: ChatCollectionRow, label: String)? {
            guard let row = rows.first(where: { $0.id == .streamingTail(turnId: "t-1") }),
                  case let .streamingTail(label) = row.payload else {
                return nil
            }
            return (row, label)
        }

        // 1) Running turn with only Activity (no visible reply yet) -> no tail row.
        let msg = Entry(
            id: "m-1", seq: 1, turnId: "t-1", kind: "message", text: "Check my labs",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let toolRunning = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.snapshot(Self.page(entries: [msg, toolRunning], turns: [Self.turn(id: "t-1", status: "running")], before: nil)), first: true)
        #expect(tailRow(in: buildRows()) == nil)

        // 2) First unfinished paragraph in `.paragraphs` mode -> still no tail row.
        let toolDone = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let replyStart = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your TSH is 4.6 mIU/L.",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 2, entries: [toolDone, replyStart], turns: [], chat: nil), first: false)
        #expect(tailRow(in: buildRows(replyFlow: .paragraphs)) == nil)
        #expect(tailRow(in: buildRows(replyFlow: .whole)) == nil)
        #expect(tailRow(in: buildRows(live: false)) == nil)
        // Word-by-word mode renders visible words immediately, so tail shows "Writing…".
        #expect(tailRow(in: buildRows(replyFlow: .words))?.label == "Writing…")

        // 3) Finishing paragraph 1 emits `.streamingTail` with "Writing…"; mid-paragraph deltas keep an identical signature (zero churn).
        chat.take(.delta(revision: 3, entryId: "r-1", text: "\n\nNext", updatedAt: "2026-10-10T09:00:04Z", status: "running"), first: false)
        let firstTail = try #require(tailRow(in: buildRows()))
        #expect(firstTail.label == "Writing…")
        #expect(firstTail.row.payload.cellKind == .streamingTail)
        #expect(firstTail.row.isContentAnchor == false)
        #expect(tailRow(in: buildRows(replyFlow: .whole)) == nil)
        #expect(tailRow(in: buildRows(live: false)) == nil)

        chat.take(.delta(revision: 4, entryId: "r-1", text: " paragraph tokens", updatedAt: "2026-10-10T09:00:05Z", status: "running"), first: false)
        let midDeltaTail = try #require(tailRow(in: buildRows()))
        #expect(midDeltaTail.label == "Writing…")
        #expect(midDeltaTail.row.signature == firstTail.row.signature)

        // 4) A running reasoning or tool step alongside the visible reply switches the tail to "Working · <step>".
        let runningReasoning = Entry(
            id: "s-2", seq: 2.5, turnId: "t-1", kind: "reasoning",
            text: "**Comparing thyroid trends**\nChecking last year's panel.",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:06Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 5, entries: [runningReasoning], turns: [], chat: nil), first: false)
        let reasoningTail = try #require(tailRow(in: buildRows()))
        #expect(reasoningTail.label == "Working · Comparing thyroid trends")
        #expect(reasoningTail.row.signature != firstTail.row.signature)

        // Running tool step replaces with friendly tool text.
        let runningTool = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:07Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let doneReasoning = Entry(
            id: "s-2", seq: 2.5, turnId: "t-1", kind: "reasoning",
            text: "**Comparing thyroid trends**\nChecking last year's panel.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:07Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 6, entries: [runningTool, doneReasoning], turns: [], chat: nil), first: false)
        #expect(tailRow(in: buildRows())?.label == "Working · Checking health record")

        // Empty step summary falls back cleanly to "Working…".
        let emptyStep = Entry(
            id: "s-1", seq: 2, turnId: "t-1", kind: "activity", text: "   ",
            activity: "note", detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:08Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 7, entries: [emptyStep], turns: [], chat: nil), first: false)
        #expect(tailRow(in: buildRows())?.label == "Working…")

        // 5) Turn completion removes the tail row immediately.
        let doneReply = Entry(
            id: "r-1", seq: 3, turnId: "t-1", kind: "reply", text: "Your TSH is 4.6 mIU/L.\n\nNext paragraph tokens.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:09Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 8, entries: [doneReply], turns: [Self.turn(id: "t-1", status: "completed")], chat: nil), first: false)
        #expect(tailRow(in: buildRows()) == nil)
    }

    @Test @MainActor func streamingTailCellLayoutRTLAndPulseLifecycle() throws {
        let theme = Rufi.Theme()
        let rowHeight = StreamingTailCell.height(contentSizeCategory: .large)
        #expect(rowHeight == CollapsedActivityCell.height(contentSizeCategory: .large))

        // LTR layout & accessibility before window attachment.
        let ltrWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 358, height: 120))
        let cell = StreamingTailCell(frame: CGRect(x: 0, y: 0, width: 358, height: rowHeight))
        cell.configure(label: "Writing…", theme: theme, dark: false, contentSizeCategory: .large)
        #expect(cell.isAccessibilityElement == true)
        #expect(cell.accessibilityLabel == "Writing…")
        #expect(cell.labelText == "Writing…")
        // Not attached to a window yet -> no running animation.
        #expect(cell.isPulseAnimating == false)

        // Attaching to window starts GPU opacity pulse (unless Reduce Motion is on).
        ltrWindow.addSubview(cell)
        cell.setNeedsLayout()
        cell.layoutIfNeeded()
        #expect(cell.dotFrameInContent.size == CGSize(width: StreamingTailCell.dotDiameter, height: StreamingTailCell.dotDiameter))
        #expect(cell.dotFrameInContent.maxX < cell.titleFrameInContent.minX)
        #expect(cell.titleLabel.textAlignment == .left)
        #expect(cell.isPulseAnimating == !UIAccessibility.isReduceMotionEnabled)

        // prepareForReuse stops the animation cleanly.
        cell.prepareForReuse()
        #expect(cell.isPulseAnimating == false)

        // Re-configuring with the same label while still attached resumes the pulse cleanly.
        cell.configure(label: "Writing…", theme: theme, dark: false, contentSizeCategory: .large)
        #expect(cell.isPulseAnimating == !UIAccessibility.isReduceMotionEnabled)

        // Removing from window stops the animation cleanly.
        cell.removeFromSuperview()
        #expect(cell.isPulseAnimating == false)

        // RTL layout mirrors dot to the right and label to its left.
        let rtlWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 358, height: 120))
        rtlWindow.traitOverrides.layoutDirection = .rightToLeft
        let rtlCell = StreamingTailCell(frame: CGRect(x: 0, y: 0, width: 358, height: rowHeight))
        rtlWindow.addSubview(rtlCell)
        rtlCell.updateTraitsIfNeeded()
        rtlCell.configure(label: "Working · Checking health record", theme: theme, dark: true, contentSizeCategory: .large)
        rtlCell.setNeedsLayout()
        rtlCell.layoutIfNeeded()
        #expect(rtlCell.accessibilityLabel == "Working · Checking health record")
        #expect(rtlCell.dotFrameInContent.minX > rtlCell.titleFrameInContent.maxX)
        #expect(rtlCell.titleLabel.textAlignment == .right)
        #expect(rtlCell.isPulseAnimating == !UIAccessibility.isReduceMotionEnabled)

        rtlCell.removeFromSuperview()
        #expect(rtlCell.isPulseAnimating == false)
    }

    @Test @MainActor func visualLoadingCardShowsLoadingAndStopsShimmerOffscreen() {
        let theme = Rufi.Theme()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 358, height: 220))
        let card = VisualLoadingCardView(cornerRadius: 16)
        card.frame = CGRect(x: 0, y: 0, width: 358, height: 160)
        card.applyTheme(theme, dark: false)
        card.setAnimating(true)

        #expect(card.label.text == "Loading…")
        #expect(card.accessibilityLabel == "Loading")
        // Offscreen -> no running animation yet.
        #expect(card.isShimmerAnimating == false)

        window.addSubview(card)
        card.setNeedsLayout()
        card.layoutIfNeeded()
        #expect(card.isShimmerAnimating == !UIAccessibility.isReduceMotionEnabled)

        // Repeated layouts and setAnimating(true) at the same width keep the sweep continuous.
        let initialAnim = card.currentShimmerAnimation
        card.setAnimating(true)
        card.setNeedsLayout()
        card.layoutIfNeeded()
        if !UIAccessibility.isReduceMotionEnabled {
            #expect(card.currentShimmerAnimation === initialAnim)
        }

        card.isHidden = true
        #expect(card.isShimmerAnimating == false)

        card.isHidden = false
        #expect(card.isShimmerAnimating == !UIAccessibility.isReduceMotionEnabled)

        card.removeFromSuperview()
        #expect(card.isShimmerAnimating == false)
    }

    @Test func gelScrollSpringMathZeroOvershootRetargetShrinkAndSettle() {
        var spring = GelScrollSpring()
        #expect(spring.omega == 18.0)
        #expect(!spring.isActive)

        // 172 pt chart arrival from rest: monotonic, zero overshoot, ~95% at 264 ms.
        let start = 100.0
        let target = 272.0
        #expect(spring.retarget(to: target, currentOffset: start) == .chasing)
        #expect(spring.isActive)

        let dt = 1.0 / 120.0
        var prev = spring.position
        var deltaAt50 = 0.0
        var deltaAt100 = 0.0
        var deltaAt264 = 0.0
        var settled = false

        for i in 1...120 {
            let (pos, done) = spring.step(dt: dt)
            #expect(pos >= prev)
            #expect(pos <= target)
            prev = pos
            let ms = Double(i) * dt * 1000.0
            if abs(ms - 50.0) < 4.5 { deltaAt50 = pos - start }
            if abs(ms - 100.0) < 4.5 { deltaAt100 = pos - start }
            if abs(ms - 264.0) < 4.5 { deltaAt264 = pos - start }
            if done {
                settled = true
                break
            }
        }
        #expect(deltaAt50 > 36.0 && deltaAt50 < 43.0)
        #expect(deltaAt100 > 88.0 && deltaAt100 < 96.0)
        #expect(deltaAt264 / 172.0 > 0.94 && deltaAt264 / 172.0 < 0.965)
        #expect(settled)
        #expect(!spring.isActive)
        #expect(spring.position == target)
        #expect(spring.velocity == 0)

        // Retarget velocity continuity on growth, and velocity clamp on nearer target.
        var burst = GelScrollSpring()
        #expect(burst.retarget(to: 500.0, currentOffset: 0.0) == .chasing)
        for _ in 0..<10 {
            _ = burst.step(dt: dt)
        }
        let vBefore = burst.velocity
        #expect(vBefore > 100.0)
        #expect(burst.retarget(to: 750.0, currentOffset: burst.position) == .chasing)
        #expect(burst.velocity == vBefore)

        let nearerTarget = burst.position + 10.0
        #expect(burst.retarget(to: nearerTarget, currentOffset: burst.position) == .chasing)
        #expect(burst.velocity <= burst.omega * 10.0 + 1e-9)
        for _ in 0..<120 {
            let (pos, done) = burst.step(dt: dt)
            #expect(pos <= nearerTarget)
            if done { break }
        }
        #expect(burst.position == nearerTarget)
        #expect(!burst.isActive)

        // Shrink below current position accepts clamped offset immediately and clears velocity.
        var shrink = GelScrollSpring()
        #expect(shrink.retarget(to: 400.0, currentOffset: 100.0) == .chasing)
        for _ in 0..<12 {
            _ = shrink.step(dt: dt)
        }
        let posBeforeShrink = shrink.position
        #expect(posBeforeShrink > 150.0)
        #expect(shrink.retarget(to: 120.0, currentOffset: posBeforeShrink) == .snapped(120.0))
        #expect(!shrink.isActive)
        #expect(shrink.position == 120.0)
        #expect(shrink.velocity == 0.0)

        // Suspension dt clamp prevents huge replay jumps.
        var suspended = GelScrollSpring()
        #expect(suspended.retarget(to: 500.0, currentOffset: 0.0) == .chasing)
        let (afterPause, doneAfterPause) = suspended.step(dt: 5.0)
        #expect(!doneAfterPause)
        #expect(afterPause < 150.0)
        #expect(suspended.tailYieldOffset > 0.0 && suspended.tailYieldOffset <= 3.0)
    }

    @Test @MainActor func gelFlowLiveChaseTouchInterruptionPrependReduceMotionAndProMotionPlist() async throws {
        // 1. ProMotion 120 Hz plist key is enabled in the built app bundle.
        #expect(Bundle.main.object(forInfoDictionaryKey: "CADisableMinimumFrameDurationOnPhone") as? Bool == true)

        let host = "gel-flow-\(UUID().uuidString.lowercased()).test"
        let pairing = Self.pairing(folder: "gel-flow-\(UUID().uuidString)")
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let filler = String(repeating: "Steady daily fictional summary line covering recent walks and sleep. ", count: 6)
        var initialEntries: [Entry] = []
        var initialTurns: [Turn] = []
        for idx in 1...6 {
            let tid = "t-\(idx)"
            initialTurns.append(Self.turn(id: tid, status: "completed"))
            initialEntries.append(Entry(
                id: "m-\(idx)", seq: Double(idx * 2 - 1), turnId: tid, kind: "message", text: "Check day \(idx)",
                activity: nil, detail: nil, status: "done",
                createdAt: "2026-10-12T09:0\(idx):00Z", updatedAt: "2026-10-12T09:0\(idx):00Z",
                refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
            ))
            initialEntries.append(Entry(
                id: "r-\(idx)", seq: Double(idx * 2), turnId: tid, kind: "reply", text: filler,
                activity: nil, detail: nil, status: "done",
                createdAt: "2026-10-12T09:0\(idx):05Z", updatedAt: "2026-10-12T09:0\(idx):05Z",
                refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
            ))
        }
        // Live turn t-7 with first finished paragraph so `.streamingTail("t-7")` is mounted.
        initialTurns.append(Self.turn(id: "t-7", status: "running"))
        initialEntries.append(Entry(
            id: "m-7", seq: 13, turnId: "t-7", kind: "message", text: "Show weekly trend",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-12T09:07:00Z", updatedAt: "2026-10-12T09:07:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        ))
        initialEntries.append(Entry(
            id: "r-7", seq: 14, turnId: "t-7", kind: "reply", text: "First live paragraph.\n\nDraft",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-12T09:07:01Z", updatedAt: "2026-10-12T09:07:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        ))

        shell.chat.take(.snapshot(Self.page(entries: initialEntries, turns: initialTurns, before: 1)), first: false)

        func makeView(canLoadOlder: Bool = true) -> (ChatCollectionView, [ChatCollectionRow]) {
            let proj = shell.chat.projection()
            let rows = shell.chat.collectionRows(
                projection: proj,
                outgoing: [],
                canLoadOlder: canLoadOlder,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                clockKey: shell.chat.transcript.running?.id,
                clockSince: nil,
                replyFlow: .paragraphs
            )
            let bottomKey = ChatView.bottomKey(
                transcript: shell.chat.transcript,
                lines: proj.lines,
                stepsByTurn: proj.stepsByTurn,
                outgoing: [],
                starting: false,
                live: true,
                replyFlow: .paragraphs
            )
            let view = ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: canLoadOlder,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in }
            )
            return (view, rows)
        }

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
        let (initialView, _) = makeView()
        let coordinator = initialView.makeCoordinator()
        var reduceMotionEnabled = false
        coordinator.reduceMotionEnabledProvider = { reduceMotionEnabled }
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        window.addSubview(collectionView)
        window.makeKeyAndVisible()
        defer {
            coordinator.tearDown()
            collectionView.removeFromSuperview()
        }

        // Verify passive TouchDownObserverGestureRecognizer configuration.
        let touchObserver = try #require(coordinator.touchDownObserver)
        #expect(touchObserver.cancelsTouchesInView == false)
        #expect(touchObserver.delaysTouchesBegan == false)
        #expect(touchObserver.delaysTouchesEnded == false)
        #expect(coordinator.gestureRecognizer(touchObserver, shouldRecognizeSimultaneouslyWith: collectionView.panGestureRecognizer))

        // 2. Cold open snaps immediately with zero Gel chase.
        coordinator.applyUpdate(initialView)
        collectionView.layoutIfNeeded()
        let layout = try #require(coordinator.layout)
        let maxAfterColdOpen = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)
        #expect(!coordinator.isGelChaseActive)
        #expect(!coordinator.isDisplayLinkRunning)
        #expect(abs(collectionView.contentOffset.y - maxAfterColdOpen) <= 1.0)

        // 3. Live paragraph + placeholder arrival triggers Gel chase and floating tail continuity.
        let grownReply = Entry(
            id: "r-7", seq: 14, turnId: "t-7", kind: "reply",
            text: "First live paragraph.\n\nSecond paragraph confirming steady walking pace across the week.\n\n```rufi-visual\n<div>streaming",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-12T09:07:01Z", updatedAt: "2026-10-12T09:07:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(revision: 2, entries: [grownReply], turns: [], chat: nil), first: false)
        let (liveView, _) = makeView()
        coordinator.applyUpdate(liveView)

        let maxAfterGrow = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)
        #expect(maxAfterGrow > maxAfterColdOpen + 150)
        #expect(coordinator.isGelChaseActive)
        #expect(coordinator.isDisplayLinkRunning)
        #expect(coordinator.isFloatingTailVisible)
        // Offset did not snap in one frame.
        #expect(collectionView.contentOffset.y < maxAfterGrow - 100)

        // Duplicate update mid-chase does NOT snap to bottom.
        coordinator.applyUpdate(liveView)
        #expect(coordinator.isGelChaseActive)
        #expect(collectionView.contentOffset.y < maxAfterGrow - 100)

        // Step one 120 Hz tick: moves monotonically without snapping.
        coordinator.stepGelChase(dt: 1.0 / 120.0)
        let midOffset = collectionView.contentOffset.y
        #expect(midOffset > maxAfterColdOpen)
        #expect(midOffset < maxAfterGrow)

        // 4. Stationary touch-down cancels the active chase, freezes offset & floating tail, and keeps clean tap pinned.
        coordinator.handleTouchDown()
        #expect(!coordinator.isGelChaseActive)
        #expect(!coordinator.isDisplayLinkRunning)
        #expect(coordinator.isFloatingTailVisible)
        #expect(abs(collectionView.contentOffset.y - midOffset) < 0.01)
        #expect(coordinator.isPinned)

        // Duplicate update during stationary hold does NOT snap or hide the frozen floating tail.
        coordinator.applyUpdate(liveView)
        #expect(!coordinator.isGelChaseActive)
        #expect(coordinator.isFloatingTailVisible)

        // Stationary tap release resumes smoothly toward bottom while remaining pinned.
        coordinator.handleTouchUp()
        #expect(coordinator.isPinned)
        #expect(coordinator.isGelChaseActive)

        // A real drag immediately releases the floating tail copy.
        coordinator.scrollViewWillBeginDragging(collectionView)
        #expect(!coordinator.isFloatingTailVisible)
        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: false)
        // Re-pin & re-trigger a fresh live paragraph for the Reduce Motion check below.
        let bonusReply = Entry(
            id: "r-7", seq: 14, turnId: "t-7", kind: "reply",
            text: "First live paragraph.\n\nSecond paragraph confirming steady walking pace across the week.\n\nBonus paragraph before reduce motion check.\n\nDraft",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-12T09:07:01Z", updatedAt: "2026-10-12T09:07:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(revision: 3, entries: [bonusReply], turns: [], chat: nil), first: false)
        collectionView.contentOffset = CGPoint(x: 0, y: maxAfterGrow)
        coordinator.scrollViewDidEndDecelerating(collectionView)
        let (preRMView, _) = makeView()
        coordinator.applyUpdate(preRMView)
        let maxAfterBonus = max(-59, layout.contentSize.height - collectionView.bounds.height + 100)

        // 5. Mid-flight Reduce Motion immediately stops chase and snaps following view to bottom.
        reduceMotionEnabled = true
        coordinator.handleReduceMotionChanged()
        #expect(!coordinator.isGelChaseActive)
        #expect(!coordinator.isDisplayLinkRunning)
        #expect(!coordinator.isFloatingTailVisible)
        #expect(abs(collectionView.contentOffset.y - maxAfterBonus) <= 1.0)

        // With Reduce Motion enabled, further live growth snaps immediately with zero chase.
        let thirdParagraphReply = Entry(
            id: "r-7", seq: 14, turnId: "t-7", kind: "reply",
            text: "First live paragraph.\n\nSecond paragraph confirming steady walking pace across the week.\n\nBonus paragraph before reduce motion check.\n\nThird paragraph under reduce motion.\n\nDraft",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-12T09:07:01Z", updatedAt: "2026-10-12T09:07:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(revision: 4, entries: [thirdParagraphReply], turns: [], chat: nil), first: false)
        let (rmView, _) = makeView()
        coordinator.applyUpdate(rmView)
        #expect(!coordinator.isGelChaseActive)
        #expect(!coordinator.isDisplayLinkRunning)

        // 5b. Pinned reader + delayed loadOlder prepend preserves exact surviving anchor (0.00 px drift).
        reduceMotionEnabled = false
        let pinnedVisibleTop = collectionView.contentOffset.y + 59
        let (_, pinnedRowsBefore) = makeView()
        let pinnedAnchorRow = try #require(pinnedRowsBefore.first { row in
            guard row.isContentAnchor, let frame = layout.frame(for: row.id) else { return false }
            return frame.maxY >= pinnedVisibleTop
        })
        let pinnedAnchorBefore = try #require(layout.frame(for: pinnedAnchorRow.id))
        let pinnedScreenYBefore = pinnedAnchorBefore.minY - collectionView.contentOffset.y
        let pinnedOlderEntry = Entry(
            id: "r-pinned-old", seq: -1, turnId: "t-pinned-old", kind: "reply", text: filler,
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-11T08:00:00Z", updatedAt: "2026-10-11T08:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let pinnedOlderPage = Self.page(
            entries: [pinnedOlderEntry],
            turns: [Self.turn(id: "t-pinned-old", status: "completed")],
            before: nil
        )
        var pinnedTranscript = shell.chat.transcript
        pinnedTranscript.addOlder(pinnedOlderPage, window: pinnedTranscript.window)
        let pinnedPrependedRows = ChatView.collectionRows(
            transcript: pinnedTranscript,
            lines: pinnedTranscript.lines(),
            stepsByTurn: pinnedTranscript.stepsByTurn(),
            outgoing: [],
            canLoadOlder: false,
            olderStatus: .idle,
            startingSince: nil,
            away: false,
            live: true,
            activitySetting: "working",
            clockKey: nil,
            clockSince: nil,
            replyFlow: .paragraphs
        )
        let pinnedPrependedView = ChatCollectionView(
            shell: shell,
            chat: shell.chat,
            sheet: false,
            rows: pinnedPrependedRows,
            bottomKey: rmView.bottomKey,
            canLoadOlder: false,
            topInset: 59,
            bottomInset: 100,
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            onOpenStep: { _ in },
            onOpenQuestion: { _ in },
            onExpandVisual: { _ in }
        )
        coordinator.applyUpdate(pinnedPrependedView)
        let pinnedAnchorAfter = try #require(layout.frame(for: pinnedAnchorRow.id))
        let pinnedScreenYAfter = pinnedAnchorAfter.minY - collectionView.contentOffset.y
        #expect(!coordinator.isGelChaseActive)
        #expect(abs(pinnedScreenYAfter - pinnedScreenYBefore) * 3.0 < 0.01)
        // Restore baseline rows before step 6 unpinned prepend test.
        coordinator.applyUpdate(rmView)

        // 6. Unpinned reader + loadOlder prepend: zero chase, 0.00 px anchor drift, and Reduce Motion never repositions an unpinned reader.
        reduceMotionEnabled = false
        let midY = max(-59, (layout.contentSize.height - collectionView.bounds.height) * 0.4)
        coordinator.scrollViewWillBeginDragging(collectionView)
        collectionView.contentOffset = CGPoint(x: 0, y: midY)
        coordinator.scrollViewDidEndDragging(collectionView, willDecelerate: false)
        collectionView.layoutIfNeeded()
        #expect(!coordinator.isPinned)

        let unpinnedOffsetBeforeRM = collectionView.contentOffset.y
        reduceMotionEnabled = true
        coordinator.handleReduceMotionChanged()
        #expect(abs(collectionView.contentOffset.y - unpinnedOffsetBeforeRM) < 0.01)
        reduceMotionEnabled = false

        let visibleTopY = collectionView.contentOffset.y + 59
        let (_, currentRows) = makeView()
        let anchorRow = try #require(currentRows.first { row in
            guard row.isContentAnchor, let frame = layout.frame(for: row.id) else { return false }
            return frame.maxY >= visibleTopY
        })
        let anchorFrameBefore = try #require(layout.frame(for: anchorRow.id))
        let screenYBefore = anchorFrameBefore.minY - collectionView.contentOffset.y

        let olderEntry = Entry(
            id: "r-0", seq: 0, turnId: "t-0", kind: "reply", text: filler + "\n\n" + filler,
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-11T09:00:00Z", updatedAt: "2026-10-11T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let olderPage = Self.page(entries: [olderEntry], turns: [Self.turn(id: "t-0", status: "completed")], before: nil)
        let olderJSON = String(decoding: try JSONEncoder().encode(olderPage), as: UTF8.self)
        StandInDoor.register(host: host) { _ in (200, olderJSON) }
        defer { StandInDoor.unregister(host: host) }

        // Direct transcript prepend via addOlder preserves 0.00 px drift and starts no chase.
        let prependedShell = shell
        let olderWindow = prependedShell.chat.transcript.window
        var nextTranscript = prependedShell.chat.transcript
        nextTranscript.addOlder(olderPage, window: olderWindow)
        let olderProj = nextTranscript.lines()
        let olderSteps = nextTranscript.stepsByTurn()
        let prependedRows = ChatView.collectionRows(
            transcript: nextTranscript,
            lines: olderProj,
            stepsByTurn: olderSteps,
            outgoing: [],
            canLoadOlder: false,
            olderStatus: .idle,
            startingSince: nil,
            away: false,
            live: true,
            activitySetting: "working",
            clockKey: "t-7",
            replyFlow: .paragraphs
        )
        let prependedView = ChatCollectionView(
            shell: shell,
            chat: shell.chat,
            sheet: false,
            rows: prependedRows,
            bottomKey: ChatView.bottomKey(
                transcript: nextTranscript,
                lines: olderProj,
                stepsByTurn: olderSteps,
                outgoing: [],
                starting: false,
                live: true,
                replyFlow: .paragraphs
            ),
            canLoadOlder: false,
            topInset: 59,
            bottomInset: 100,
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            onOpenStep: { _ in },
            onOpenQuestion: { _ in },
            onExpandVisual: { _ in }
        )
        coordinator.applyUpdate(prependedView)
        collectionView.layoutIfNeeded()
        #expect(!coordinator.isGelChaseActive)
        #expect(!coordinator.isDisplayLinkRunning)

        let anchorFrameAfter = try #require(layout.frame(for: anchorRow.id))
        let screenYAfter = anchorFrameAfter.minY - collectionView.contentOffset.y
        let driftPx3x = abs(screenYAfter - screenYBefore) * 3.0
        #expect(driftPx3x < 0.01)
    }

    @Test func midTurnSteerBoundarySegmentsActivityPreservesPreSteerReplyAndPatchesCache() throws {
        let door = Door(origin: URL(string: "https://chat-steer-seg.test")!, key: "a-key")
        let chat = ChatModel(door: door, person: "asha", pending: Pending(file: PendingTests.file()))
        defer { chat.end() }

        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Add vitamin D",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let preStep = Entry(
            id: "s-1", seq: 1.000001, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let preReply = Entry(
            id: "r-1", seq: 2, turnId: "t-1", kind: "reply", text: "Should I save Vitamin D as daily?",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let steer = Entry(
            id: "u-2", seq: 3, turnId: "t-1", kind: "steer", text: "Yes, save as daily",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )

        func verifyCachedMatchesFresh(
            toggles: [String: (running: Bool, open: Bool)] = [:]
        ) -> [ChatCollectionRow] {
            let cachedProj = chat.projection()
            let freshProj = chat.transcript.projected()
            #expect(cachedProj == freshProj)
            let clockKey = chat.clock?.key ?? chat.transcript.running?.id
            let clockSince = chat.clock?.since
            let cachedRows = chat.collectionRows(
                projection: cachedProj,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                activityToggles: toggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: .paragraphs
            )
            let freshRows = ChatView.collectionRows(
                transcript: chat.transcript,
                lines: freshProj.lines,
                stepsByTurn: freshProj.stepsByTurn,
                latestActivityKeyByTurn: freshProj.latestActivityKeyByTurn,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                activityToggles: toggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: .paragraphs
            )
            #expect(cachedRows.map(\.id) == freshRows.map(\.id))
            #expect(cachedRows.map(\.signature) == freshRows.map(\.signature))
            return cachedRows
        }

        // 1) Steer arrives while turn is still running (before post-steer steps):
        // segment 0 settles above pre-steer reply; segment 1 starts running below steer.
        chat.take(.snapshot(Self.page(
            entries: [user, preStep, preReply, steer],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )), first: false)
        let proj1 = chat.projection()
        #expect(proj1.foldedReplyIDs.isEmpty)
        #expect(proj1.lines == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-1"), .entry("u-2"), .activity("t-1#1")])
        #expect(proj1.stepsByTurn["t-1"]?.map(\.id) == ["s-1"])
        #expect(proj1.stepsByTurn["t-1#1"] == nil)
        #expect(proj1.latestActivityKeyByTurn["t-1"] == "t-1#1")

        let rows1 = verifyCachedMatchesFresh()
        let seg0Row1 = try #require(rows1.first { $0.id == .line(.activity("t-1")) })
        let seg1Row1 = try #require(rows1.first { $0.id == .line(.activity("t-1#1")) })
        if case let .collapsedActivity(turnId, label) = seg0Row1.payload {
            #expect(turnId == "t-1")
            #expect(label == "Activity · 1 step")
        } else {
            Issue.record("Expected settled segment 0 to collapse to CollapsedActivityCell")
        }
        if case let .activity(_, steps, running, _, _) = seg1Row1.payload {
            #expect(steps.isEmpty)
            #expect(running)
        } else {
            Issue.record("Expected latest segment 1 to remain running")
        }
        #expect(!rows1.contains { $0.id == .streamingTail(turnId: "t-1") })

        // 2) Post-steer thinking + tool steps arrive with server fractional seq anchored to opening seq 1:
        // pre-steer reply MUST NOT fold, and post-steer steps MUST stay below u-2 in segment 1.
        let postThink = Entry(
            id: "th-2", seq: 1.000002, turnId: "t-1", kind: "reasoning",
            text: "**User confirmation received**\nSaving daily dose.",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:04Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let postStep = Entry(
            id: "s-2", seq: 1.000003, turnId: "t-1", kind: "activity", text: "rufi.save_records",
            activity: "tool", detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:05Z", updatedAt: "2026-10-10T09:00:05Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 2, entries: [postThink, postStep], turns: [], chat: nil), first: false)
        let proj2 = chat.projection()
        #expect(proj2.foldedReplyIDs.isEmpty)
        #expect(proj2.lines == [.day("u-1"), .entry("u-1"), .activity("t-1"), .entry("r-1"), .entry("u-2"), .activity("t-1#1")])
        #expect(proj2.stepsByTurn["t-1"]?.map(\.id) == ["s-1"])
        #expect(proj2.stepsByTurn["t-1#1"]?.map(\.id) == ["th-2", "s-2"])
        #expect(proj2.activityKeyByEntryID["th-2"] == "t-1#1")
        #expect(proj2.activityKeyByEntryID["s-2"] == "t-1#1")
        let rows2 = verifyCachedMatchesFresh()
        #expect(!rows2.contains { $0.id == .streamingTail(turnId: "t-1") })

        // 3) In-place content-only delta on segment 1's reasoning step patches ChatProjectionCache cleanly.
        let structVersionBeforeDelta = chat.transcript.structureVersion
        chat.take(.delta(
            revision: 3,
            entryId: "th-2",
            text: "\n**Confirmed dosage**",
            updatedAt: "2026-10-10T09:00:05Z",
            status: "done"
        ), first: false)
        #expect(chat.transcript.structureVersion == structVersionBeforeDelta)
        let proj3 = chat.projection()
        #expect(proj3.stepsByTurn["t-1#1"]?.first?.text.contains("Confirmed dosage") == true)
        _ = verifyCachedMatchesFresh(toggles: ["t-1#1": (running: true, open: true)])

        // 4) Segment 1 streams a visible reply -> streamingTail appears at bottom with "Writing…".
        let postStepDone = Entry(
            id: "s-2", seq: 1.000003, turnId: "t-1", kind: "activity", text: "rufi.save_records",
            activity: "tool", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:05Z", updatedAt: "2026-10-10T09:00:06Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let postReplyRunning = Entry(
            id: "r-2", seq: 4, turnId: "t-1", kind: "reply", text: "Saved Vitamin D daily.\n\nNext line",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:06Z", updatedAt: "2026-10-10T09:00:06Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(revision: 4, entries: [postStepDone, postReplyRunning], turns: [], chat: nil), first: false)
        let rows4 = verifyCachedMatchesFresh()
        let tailRow = try #require(rows4.last)
        #expect(tailRow.id == .streamingTail(turnId: "t-1"))
        if case let .streamingTail(label) = tailRow.payload {
            #expect(label == "Writing…")
        } else {
            Issue.record("Expected streamingTail payload")
        }

        // 5) Turn completes -> both segments settle as collapsedActivity, tail vanishes.
        let postReplyDone = Entry(
            id: "r-2", seq: 4, turnId: "t-1", kind: "reply", text: "Saved Vitamin D daily.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:06Z", updatedAt: "2026-10-10T09:00:07Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        chat.take(.update(
            revision: 5,
            entries: [postReplyDone],
            turns: [Self.turn(id: "t-1", status: "completed")],
            chat: nil
        ), first: false)
        let rows5 = verifyCachedMatchesFresh()
        #expect(!rows5.contains { $0.id == .streamingTail(turnId: "t-1") })
        let settled0 = try #require(rows5.first { $0.id == .line(.activity("t-1")) })
        let settled1 = try #require(rows5.first { $0.id == .line(.activity("t-1#1")) })
        #expect(settled0.payload.cellKind == .collapsedActivity)
        #expect(settled1.payload.cellKind == .collapsedActivity)

        // 6) Pruned steps (`stepsGone == true`) show only on segment 0, never duplicated on segment 1.
        var prunedSteered = Transcript()
        let goneTurn = Turn(
            id: "t-gone", model: "gpt-6-astra", effort: "medium", before: nil, status: "completed",
            endReason: nil, endText: nil, resetsAt: nil, startedAt: "2026-10-10T09:00:00Z",
            endedAt: "2026-10-10T09:00:05Z", stepsGone: true
        )
        let gUser = Entry(
            id: "gu-1", seq: 1, turnId: "t-gone", kind: "message", text: "Check labs",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let gReply1 = Entry(
            id: "gr-1", seq: 2, turnId: "t-gone", kind: "reply", text: "Include thyroid?",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let gSteer = Entry(
            id: "gu-2", seq: 3, turnId: "t-gone", kind: "steer", text: "Yes",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let gReply2 = Entry(
            id: "gr-2", seq: 4, turnId: "t-gone", kind: "reply", text: "TSH is 4.6 mIU/L.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        prunedSteered.apply(.snapshot(Self.page(entries: [gUser, gReply1, gSteer, gReply2], turns: [goneTurn], before: nil)))
        #expect(prunedSteered.lines() == [.day("gu-1"), .entry("gu-1"), .activity("t-gone"), .entry("gr-1"), .entry("gu-2"), .entry("gr-2")])
    }

    @Test func hostedRowCellStaysTopAlignedWhenOversizedAndCachesLiveFlushedHeight() throws {
        let pairing = Self.pairing(person: "asha", folder: "hosted-top-align-\(UUID().uuidString)")
        let pending = Pending(file: PendingTests.file())
        let outbox = Outbox(file: FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID()).json"))
        let shell = Shell(
            pairing: pairing,
            key: "a-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { false },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let user = Entry(
            id: "u-1", seq: 1, turnId: "t-1", kind: "message", text: "Review my weekly labs",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let think = Entry(
            id: "th-1", seq: 1.000001, turnId: "t-1", kind: "reasoning",
            text: "**Checking recent thyroid and iron markers**\nComparing fictional baselines.",
            activity: nil, detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:01Z", updatedAt: "2026-10-10T09:00:01Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let note = Entry(
            id: "n-1", seq: 1.000002, turnId: "t-1", kind: "activity",
            text: "First checking fictional lab notes.\n\nSecond comparing historical ranges across three recent panels so nothing is missed.",
            activity: "note", detail: nil, status: "done",
            createdAt: "2026-10-10T09:00:02Z", updatedAt: "2026-10-10T09:00:02Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        let tool = Entry(
            id: "s-1", seq: 1.000003, turnId: "t-1", kind: "activity", text: "rufi.get_records",
            activity: "tool", detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:03Z", updatedAt: "2026-10-10T09:00:03Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.snapshot(Self.page(
            entries: [user, think, note, tool],
            turns: [Self.turn(id: "t-1", status: "running")],
            before: nil
        )), first: false)

        let toggles: [String: (running: Bool, open: Bool)] = ["t-1": (running: true, open: true)]
        func makeView() -> (ChatCollectionView, [ChatCollectionRow]) {
            let proj = shell.chat.projection()
            let rows = shell.chat.collectionRows(
                projection: proj,
                outgoing: [],
                canLoadOlder: false,
                olderStatus: .idle,
                startingSince: nil,
                away: false,
                live: true,
                activitySetting: "working",
                activityToggles: toggles,
                clockKey: "t-1",
                clockSince: Words.instant("2026-10-10T09:00:00Z"),
                replyFlow: .paragraphs
            )
            let bottomKey = ChatView.bottomKey(
                transcript: shell.chat.transcript,
                lines: proj.lines,
                stepsByTurn: proj.stepsByTurn,
                outgoing: [],
                starting: false
            )
            let view = ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: false,
                topInset: 59,
                bottomInset: 100,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in },
                activityToggles: toggles
            )
            return (view, rows)
        }

        let (initialView, initialRows) = makeView()
        let coordinator = initialView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
        window.addSubview(collectionView)
        collectionView.frame = window.bounds
        coordinator.applyUpdate(initialView)
        collectionView.layoutIfNeeded()
        let layout = try #require(coordinator.layout)

        let activityID = ChatCollectionRow.ID.line(.activity("t-1"))
        let actIdx = try #require(initialRows.firstIndex { $0.id == activityID })
        let activityRow = initialRows[actIdx]
        #expect(activityRow.payload.cellKind == .hosted)

        // 1) Offscreen measureHostedRow returns exact finite intrinsic height (never unbounded).
        let measuredFrame = try #require(layout.frame(for: activityID))
        #expect(measuredFrame.height > 40)
        #expect(measuredFrame.height < 1000)

        // 2) HostedRowTopAligner measures exact intrinsic height when isMeasuringRow == true,
        // and pins oversized content to topLeading (minY == 0, never negative) when mounted in a shorter cell.
        let sizer = UIHostingController(
            rootView: HostedRowTopAligner(
                content: Color.clear
                    .frame(maxWidth: .infinity)
                    .frame(height: 140)
                    .fixedSize(horizontal: false, vertical: true)
            )
            .environment(\.isMeasuringRow, true)
        )
        sizer.safeAreaRegions = []
        let exactFit = sizer.sizeThatFits(in: CGSize(width: 358, height: CGFloat.greatestFiniteMagnitude))
        #expect(abs(exactFit.height - 140) < 0.5)

        let probe = UIView()
        let mountedHost = UIHostingController(
            rootView: HostedRowTopAligner(
                content: HostedRowTopProbe(probe: probe)
                    .frame(maxWidth: .infinity)
                    .frame(height: 140)
                    .fixedSize(horizontal: false, vertical: true)
            )
        )
        mountedHost.safeAreaRegions = []
        let clipContainer = UIView(frame: CGRect(x: 0, y: 0, width: 358, height: 40))
        clipContainer.clipsToBounds = true
        mountedHost.view.frame = clipContainer.bounds
        clipContainer.addSubview(mountedHost.view)
        window.addSubview(clipContainer)
        clipContainer.setNeedsLayout()
        clipContainer.layoutIfNeeded()
        mountedHost.view.setNeedsLayout()
        mountedHost.view.layoutIfNeeded()
        let probeRect = probe.convert(probe.bounds, to: clipContainer)
        #expect(abs(probeRect.minY) < 0.5)
        #expect(abs(probeRect.height - 140) < 0.5)
        clipContainer.removeFromSuperview()

        let hostedCell = try #require(collectionView.cellForItem(at: IndexPath(item: actIdx, section: 0)) as? HostedRowCell)
        hostedCell.frame = CGRect(x: measuredFrame.minX, y: measuredFrame.minY, width: measuredFrame.width, height: 32)
        hostedCell.setNeedsLayout()
        hostedCell.layoutIfNeeded()
        for subview in hostedCell.contentView.subviews {
            let rectInCell = subview.convert(subview.bounds, to: hostedCell.contentView)
            #expect(rectInCell.minY >= -0.5)
        }

        // 3) Flushing a live rendered height change updates BOTH layout and measuredHostHeights cache,
        // so subsequent updates at the same (id, signature, width) never snap back to the smaller estimate.
        let widthToken = Int(layout.contentWidth.rounded())
        let liveHeight = measuredFrame.height + 48
        coordinator.enqueueRowHeightChange(activityID, signature: activityRow.signature, width: widthToken, newHeight: liveHeight)
        coordinator.flushPendingHeightChanges()
        #expect(layout.frame(for: activityID)?.height == liveHeight)
        #expect(coordinator.cachedHostedHeight(for: activityID, signature: activityRow.signature, width: widthToken) == liveHeight)

        // Re-applying with an appended sibling row preserves the cached live height for the unchanged Activity row.
        let siblingReply = Entry(
            id: "r-sib", seq: 2, turnId: "t-1", kind: "reply", text: "Done checking.\n\nSummary follows.",
            activity: nil, detail: nil, status: "running",
            createdAt: "2026-10-10T09:00:04Z", updatedAt: "2026-10-10T09:00:04Z",
            refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
        )
        shell.chat.take(.update(revision: 2, entries: [siblingReply], turns: [], chat: nil), first: false)
        let (nextView, _) = makeView()
        coordinator.applyUpdate(nextView)
        collectionView.layoutIfNeeded()
        #expect(layout.frame(for: activityID)?.height == liveHeight)
    }

    @Test func structuredReceiptDecodesBackwardCompatiblyFiltersPathsAndFoldsPastFourRows() throws {
        // 1) Structured receipt decodes cleanly from wire JSON.
        let structuredJSON = """
        {
          "id": "rcpt-1",
          "seq": 10,
          "turnId": "t-1",
          "kind": "receipt",
          "text": "**Saved**\\n\\n- Added medicine use **Vitamin D 10,000 IU**",
          "activity": null,
          "detail": null,
          "status": null,
          "createdAt": "2026-10-10T09:00:00Z",
          "updatedAt": "2026-10-10T09:00:00Z",
          "receipt": {
            "title": "Saved from annual-labs.pdf",
            "by": "Lab helper",
            "items": [
              {
                "action": "add",
                "category": "Lab result",
                "label": "HbA1c 6.4 %",
                "detail": "measured 10 Oct 2026",
                "source": "p. 1",
                "path": "/tests/tst-hba1c?open=res-1"
              },
              {
                "action": "change",
                "category": "Medicine",
                "label": "Magnesium",
                "detail": "status current → paused",
                "path": "/record/medicine_use?open=med-1"
              },
              {
                "action": "remove",
                "category": "Allergy",
                "label": "Penicillin"
              }
            ]
          }
        }
        """
        let decoded = try JSONDecoder().decode(Entry.self, from: Data(structuredJSON.utf8))
        let receipt = try #require(decoded.receipt)
        #expect(receipt.title == "Saved from annual-labs.pdf")
        #expect(receipt.by == "Lab helper")
        #expect(receipt.items.count == 3)
        #expect(receipt.items[0].actionLabel == "Added")
        #expect(receipt.items[0].metaLine == "measured 10 Oct 2026 · p. 1")
        #expect(receipt.items[1].actionLabel == "Changed")
        #expect(receipt.items[2].actionLabel == "Removed")
        #expect(receipt.items[2].metaLine == nil)

        // 2) Legacy receipt JSON without `receipt` decodes cleanly with nil receipt.
        let legacyJSON = """
        {
          "id": "rcpt-legacy",
          "seq": 11,
          "turnId": null,
          "kind": "receipt",
          "text": "**Saved**\\n\\n- Added condition **Migraine**",
          "activity": null,
          "detail": null,
          "status": null,
          "createdAt": "2026-10-10T09:01:00Z",
          "updatedAt": "2026-10-10T09:01:00Z"
        }
        """
        let legacy = try JSONDecoder().decode(Entry.self, from: Data(legacyJSON.utf8))
        #expect(legacy.receipt == nil)
        #expect(legacy.text.contains("Migraine"))

        // 2b) Malformed receipt payload falls back to nil receipt without failing ChatPage or StreamLine.update decoding.
        let malformedPageJSON = """
        {
          "revision": 2,
          "chat": {"model": "gpt-6-astra", "effort": "medium"},
          "entries": [
            {
              "id": "msg-ok",
              "seq": 1,
              "turnId": null,
              "kind": "message",
              "text": "Save this",
              "createdAt": "2026-10-10T09:00:00Z",
              "updatedAt": "2026-10-10T09:00:00Z"
            },
            {
              "id": "rcpt-bad",
              "seq": 2,
              "turnId": null,
              "kind": "receipt",
              "text": "**Saved**\\n\\n- Added medicine **Vitamin D3**",
              "createdAt": "2026-10-10T09:01:00Z",
              "updatedAt": "2026-10-10T09:01:00Z",
              "receipt": {"title": "Saved", "items": [{"action": "add", "category": "Medicine", "path": 123}]}
            }
          ],
          "turns": [],
          "before": null
        }
        """
        let decodedPage = try JSONDecoder().decode(ChatPage.self, from: Data(malformedPageJSON.utf8))
        #expect(decodedPage.entries.count == 2)
        #expect(decodedPage.entries[1].receipt == nil)
        #expect(decodedPage.entries[1].text.contains("Vitamin D3"))

        let malformedUpdateJSON = """
        {
          "type": "update",
          "revision": 3,
          "entries": [
            {
              "id": "rcpt-bad-2",
              "seq": 3,
              "turnId": null,
              "kind": "receipt",
              "text": "**Saved**\\n\\n- Added condition **Asthma**",
              "createdAt": "2026-10-10T09:02:00Z",
              "updatedAt": "2026-10-10T09:02:00Z",
              "receipt": {"title": "Saved", "items": [{"action": "add", "category": "Condition"}]}
            }
          ],
          "turns": []
        }
        """
        let decodedLine = try JSONDecoder().decode(StreamLine.self, from: Data(malformedUpdateJSON.utf8))
        if case let .update(_, entries, _, _) = decodedLine {
            #expect(entries.count == 1)
            #expect(entries[0].receipt == nil)
            #expect(entries[0].text.contains("Asthma"))
        } else {
            Issue.record("Expected StreamLine.update")
        }

        // 3) Path resolution only allows in-app `.page` routes scoped to the active person (never `.web` or Mac-only Settings).
        #expect(ReceiptItem.pagePath(for: "/tests/tst-hba1c?open=res-1", person: "asha")
            == "/people/asha/tests/tst-hba1c?open=res-1")
        #expect(ReceiptItem.pagePath(for: "/record/medicine_use?open=med-1", person: "asha")
            == "/people/asha/record/medicine_use?open=med-1")
        #expect(ReceiptItem.pagePath(for: "/record/measurement?open=res-2", person: "asha")
            == "/people/asha/record/measurement?open=res-2")
        #expect(ReceiptItem.pagePath(for: "/visits/vis-1", person: "asha")
            == "/people/asha/visits/vis-1")
        #expect(ReceiptItem.pagePath(for: "/follow-ups?open=fu-1", person: "asha")
            == "/people/asha/follow-ups?open=fu-1")
        #expect(ReceiptItem.pagePath(for: "/record/allergy", person: "asha")
            == "/people/asha/record/allergy")
        #expect(ReceiptItem.pagePath(for: "/tests/tst-hba1c", person: "asha")
            == "/people/asha/tests/tst-hba1c")

        let blockedPaths: [String?] = [
            nil,
            "",
            "/settings/profile",
            "https://evil.example/tests/1",
            "http://127.0.0.1/api/people",
            "//evil.example/tests/1",
            "/../ravi/record/allergy",
            "/%2e%2e/ravi/record/allergy",
            "/record\\allergy",
            "/unknown/route",
        ]
        for raw in blockedPaths {
            #expect(ReceiptItem.pagePath(for: raw, person: "asha") == nil)
        }

        // 4) Collapse/expand folds past 4 rows and reveals all rows when expanded.
        let sixItems = (1...6).map { i in
            ReceiptItem(action: "add", category: "Lab result", label: "Marker \(i)", path: "/tests/tst-\(i)?open=res-\(i)")
        }
        let largeReceipt = ReceiptData(title: "Saved from panel.pdf", items: sixItems)
        #expect(ReceiptView.visibleItems(for: largeReceipt, expanded: false).count == 4)
        #expect(ReceiptView.visibleItems(for: largeReceipt, expanded: false).map(\.label)
            == ["Marker 1", "Marker 2", "Marker 3", "Marker 4"])
        #expect(ReceiptView.visibleItems(for: largeReceipt, expanded: true).count == 6)

        // 5) Collection row signature reflects structured receipt changes.
        let baseRow = ChatView.rows(forEntry: legacy, isStreaming: false, live: true, replyFlow: .paragraphs).first
        var withReceipt = legacy
        withReceipt.receipt = largeReceipt
        let structuredRow = ChatView.rows(forEntry: withReceipt, isStreaming: false, live: true, replyFlow: .paragraphs).first
        #expect(baseRow?.signature != structuredRow?.signature)
    }

    static let visit = #"{"kind":"choice","key":"Next visit","details":"- Dr Rao, City Clinic\n- Tue 20 Oct, 10:00","question":"Book this visit?","answers":[{"label":"Book"},{"label":"Not now"}]}"#

    static func pairing(app: String = "app-asha", person: String = "asha", folder: String = "folder-1") -> Pairing {
        Pairing(origin: URL(string: "https://chat.test")!, app: app,
                person: .init(id: person, name: "Asha Fictional"), mac: "Asha's Mac", folder: folder)
    }

    static func page(entries: [Entry], turns: [Turn], before: Int?) -> ChatPage {
        ChatPage(revision: 1, chat: ChatInfo(model: "gpt-6-astra", effort: "medium", context: .init(tokens: 1200, window: 200_000)),
                 entries: entries, turns: turns, before: before)
    }

    static func entry(id: String, seq: Double, kind: String, text: String) -> Entry {
        Entry(id: id, seq: seq, turnId: nil, kind: kind, text: text, activity: nil, detail: nil, status: nil,
              createdAt: "2026-10-10T09:00:00Z", updatedAt: "2026-10-10T09:00:00Z", refs: nil, link: nil,
              agent: nil, from: nil, card: nil, answer: nil)
    }

    static func turn(id: String, status: String) -> Turn {
        Turn(id: id, model: "gpt-6-astra", effort: "medium", before: nil, status: status, endReason: nil,
             endText: nil, resetsAt: nil, startedAt: "2026-10-10T09:00:00Z",
             endedAt: status == "running" ? nil : "2026-10-10T09:00:05Z", stepsGone: nil)
    }

    /// A question entry with `card`, as the Mac's stream gives it.
    static func card(_ card: String, id: String = "q-visit", seq: Int = 3) throws -> Entry {
        let json = #"{"id":""# + id + #"","seq":"# + String(seq) + #","turnId":null,"kind":"question","text":"**Next visit**\n\nBook this visit?","activity":null,"detail":null,"status":null,"createdAt":"2026-10-10T09:00:00Z","updatedAt":"2026-10-10T09:00:00Z","card":"# + card + #"}"#
        return try JSONDecoder().decode(Entry.self, from: Data(json.utf8))
    }
}

private struct HostedRowTopProbe: UIViewRepresentable {
    let probe: UIView
    func makeUIView(context: Context) -> UIView { probe }
    func updateUIView(_ uiView: UIView, context: Context) {}
}
