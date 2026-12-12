import Foundation
import MarkdownUI
import Testing
import UIKit
@testable import Rufi

/// Reply links stay within the paired person's pages, an unknown question card
/// kind still reads as its words, and a late answer after unpairing keeps nothing.
@MainActor
struct ChatTests {
    init() {
        Door.standIn = StandInDoor.self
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
            == "Checked Apple Health trends")
        #expect(Words.friendlyStep(text: "mcp__rufi__get_device_window", detail: nil, activity: "tool", status: "done")
            == "Checked Apple Health details")
        #expect(Words.friendlyStep(text: "rufi.get_device_readings", detail: nil, activity: "tool", status: "done")
            == "Checked Apple Health readings")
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

        // Browse, Apple Health, and Profile routes stay person-scoped.
        #expect(NativePage.of(Navigator.browsePath("asha"), person: "asha") == .browse)
        #expect(NativePage.of(Navigator.healthPath("asha"), person: "asha") == .health)
        #expect(NativePage.of(Navigator.profilePath("asha"), person: "asha") == .profile)
        #expect(NativePage.of(Navigator.browsePath("ravi"), person: "asha") == nil)
    }

    @Test func olderLoadAnchorSurvivesSameDayPrepend() {
        var transcript = Transcript()
        transcript.apply(.snapshot(Self.page(
            entries: [Self.entry(id: "e-2", seq: 2, kind: "message", text: "Second")],
            turns: [],
            before: 2
        )))
        let before = transcript.lines()
        let anchor = ChatView.olderLoadAnchor(in: before)
        #expect(anchor == .entry("e-2"))

        // Prepend an earlier entry from the same day: `.day("e-2")` disappears and becomes `.day("e-1")`.
        transcript.addOlder(Self.page(
            entries: [Self.entry(id: "e-1", seq: 1, kind: "message", text: "First")],
            turns: [],
            before: nil
        ), window: transcript.window)
        let after = transcript.lines()
        #expect(before.first == .day("e-2"))
        #expect(after.first == .day("e-1"))
        #expect(after.contains(.entry("e-2")))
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

        // Completed reply splits in transcriptRows; streaming reply stays a single `.line`.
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
        let rows = ChatView.transcriptRows(for: transcript, lines: lines)

        let doneRows = rows.filter {
            if case .replyBlock(entryId: "r-done", _, _) = $0 { return true }
            return false
        }
        #expect(doneRows.count == 5)
        #expect(rows.contains(.line(.entry("m-1"))))
        #expect(rows.contains(.line(.entry("r-live"))))
        #expect(!rows.contains(.line(.entry("r-done"))))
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
