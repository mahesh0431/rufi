import Foundation
import MarkdownUI
import Testing
@testable import Rufi

/// Reply links stay within the paired person's pages, an unknown question card
/// kind still reads as its words, and a late answer after unpairing keeps nothing.
@MainActor
struct ChatTests {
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

    /// Mac-only settings links, mailto/email autolinks and other unsupported
    /// links render as plain text while supported links, adjacent formatting
    /// and fenced visual blocks stay intact without re-parsing.
    @Test func unsupportedLinksRenderAsPlainTextWhileSupportedLinksStayClickable() {
        let visualBody = "<p>Chart</p>\n~~~\n<p>After</p>"
        let input = """
        Open [Settings › Chat](rufi:/settings/chat) or [**Settings › Sign-in**](rufi:/settings/sign-in).
        Not clickable: [hello@example.com](mailto:hello@example.com), clinic@example.com, [Scan](file:///Users/asha/scan.png), and [Escape](rufi:/../ravi/chat).
        Adjacent italics: _one_*two*.
        Clickable: [Report](rufi:/documents/doc-1), [Condition](rufi:/record/condition?open=cond-1), [Query](https://example.com/a?x=1&amp;amp;y=2), [Plain HTTP](http://example.com/info).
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
        #expect(!html.contains(#"href="mailto:hello@example.com""#))
        #expect(!html.contains(#"href="mailto:clinic@example.com""#))
        #expect(!html.contains(#"href="file:///Users/asha/scan.png""#))
        #expect(!html.contains(#"href="rufi:/../ravi/chat""#))
        #expect(html.contains("Settings › Chat"))
        #expect(html.contains("<strong>Settings › Sign-in</strong>"))
        #expect(html.contains("hello@example.com"))
        #expect(html.contains("clinic@example.com"))
        #expect(html.contains("Scan"))
        #expect(html.contains("Escape"))
        #expect(original.contains("<em>one</em><em>two</em>"))
        #expect(html.contains("<em>one</em><em>two</em>"))
        #expect(html.contains(#"<a href="rufi:/documents/doc-1">Report</a>"#))
        #expect(html.contains(#"<a href="rufi:/record/condition?open=cond-1">Condition</a>"#))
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
