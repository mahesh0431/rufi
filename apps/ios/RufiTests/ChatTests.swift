import Foundation
import Testing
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
        #expect(try link("https://example.com/hba1c") == .web)
        // Settings are on the Mac; a path that leaves the person's pages, and a file, open nothing.
        #expect(try link("rufi:/settings/chat") == .nothing)
        #expect(try link("rufi:/../ravi/chat") == .nothing)
        #expect(try link("rufi:/%2e%2e/ravi/chat") == .nothing)
        #expect(try link("rufi://ravi/chat") == .nothing)
        #expect(try link("file:///Users/asha/scan.png") == .nothing)
        #expect(try link("mailto:clinic@example.com") == .nothing)
        // Someone else's page is never Asha's.
        #expect(NativePage.of("/people/ravi/record/condition", person: "asha") == nil)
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

    @Test func signInModelPollsToDoneCancelsOnDismissAndIsolatesPairings() async throws {
        // 1) Polls waiting -> done, calls onDone once, and disappear() after done does NOT cancel.
        let doneHost = "signin-flow-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var polls = 0
        nonisolated(unsafe) var cancels = 0
        StandInDoor.register(host: doneHost) { request in
            lock.withLock {
                switch (request.httpMethod, request.url?.path()) {
                case ("POST", "/api/signin"):
                    return (200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-1234","error":null}"#)
                case ("GET", "/api/signin"):
                    polls += 1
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
        let pairing = Self.pairing()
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

        // 2) Dismissing while waiting fires best-effort POST /api/signin/cancel.
        let cancelHost = "signin-dismiss-\(UUID().uuidString.lowercased()).test"
        nonisolated(unsafe) var cancelCalled = false
        StandInDoor.register(host: cancelHost) { request in
            lock.withLock {
                switch (request.httpMethod, request.url?.path()) {
                case ("POST", "/api/signin"):
                    return (200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-5678","error":null}"#)
                case ("POST", "/api/signin/cancel"):
                    cancelCalled = true
                    return (200, #"{"provider":null,"state":"idle","link":null,"code":null,"error":null}"#)
                default:
                    return (200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-5678","error":null}"#)
                }
            }
        }
        defer { StandInDoor.unregister(host: cancelHost) }

        let cancelModel = SignInModel(
            door: Door(origin: URL(string: "https://\(cancelHost)")!, key: "a-key"),
            pairing: pairing,
            isCurrent: { true },
            pollInterval: .seconds(60)
        )
        await cancelModel.start()
        cancelModel.disappear()
        for _ in 0..<50 where !lock.withLock({ cancelCalled }) {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(lock.withLock { cancelCalled })

        // 3) Pairing isolation: once pairing is no longer current, responses do not trigger onDone.
        var staleDone = false
        var current = true
        let isolatedModel = SignInModel(
            door: Door(origin: URL(string: "https://\(doneHost)")!, key: "a-key"),
            pairing: pairing,
            isCurrent: { current },
            pollInterval: .milliseconds(20),
            onDone: { staleDone = true }
        )
        await isolatedModel.start()
        current = false
        try await Task.sleep(for: .milliseconds(80))
        #expect(!staleDone)
    }

    @Test func chatModelRefreshesSignedInStatus() async {
        let host = "status-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var codexState = "signed_out"
        StandInDoor.register(host: host) { request in
            if request.url?.path() == "/api/status" {
                let state = lock.withLock { codexState }
                return (200, #"{"codex":{"state":"\#(state)","account":null,"text":null},"claude":{"state":"signed_in","account":null,"text":null},"antigravity":{"state":"signed_out","account":null,"text":null}}"#)
            }
            return (404, #"{"error":"Not found."}"#)
        }
        defer { StandInDoor.unregister(host: host) }

        let chat = ChatModel(
            door: Door(origin: URL(string: "https://\(host)")!, key: "a-key"),
            person: "asha",
            pending: Pending(file: PendingTests.file())
        )
        await chat.readStatus()
        #expect(chat.signedIn == ["claude"])

        lock.withLock { codexState = "signed_in" }
        await chat.readStatus()
        #expect(chat.signedIn == ["codex", "claude"])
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
