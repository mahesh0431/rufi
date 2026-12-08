import Foundation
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

    static let visit = #"{"kind":"choice","key":"Next visit","details":"- Dr Rao, City Clinic\n- Tue 20 Oct, 10:00","question":"Book this visit?","answers":[{"label":"Book"},{"label":"Not now"}]}"#

    /// A question entry with `card`, as the Mac's stream gives it.
    static func card(_ card: String, id: String = "q-visit", seq: Int = 3) throws -> Entry {
        let json = #"{"id":""# + id + #"","seq":"# + String(seq) + #","turnId":null,"kind":"question","text":"**Next visit**\n\nBook this visit?","activity":null,"detail":null,"status":null,"createdAt":"2026-10-10T09:00:00Z","updatedAt":"2026-10-10T09:00:00Z","card":"# + card + #"}"#
        return try JSONDecoder().decode(Entry.self, from: Data(json.utf8))
    }
}
