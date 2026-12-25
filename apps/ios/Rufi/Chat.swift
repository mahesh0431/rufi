import Foundation

// The chat as the routes under /api/people/<person>/chat answer it
// (@rufi/contracts: Page, Entry, Turn, StreamLine, Draft, Queue), and the
// transcript the stream builds from them, as apps/web/src/transcript-state.ts
// holds it. Only the fields the iPhone shows; a literal set decodes as a String.

/// What a chip points at: a document, a draft item, a saved record, a
/// report or a question card.
nonisolated struct Pointer: Codable, Equatable, Hashable, Sendable {
    let type: String
    let id: String
    /// A record's kind.
    var kind: String?
    /// Retry: Send reads again the pages its reading couldn't read.
    var readAgain: Bool?
    /// A question card's answer a click chose, by its place: only an
    /// unchanged click has one.
    var answer: Int?

    /// One chip per thing: a record's kind is part of it.
    var key: String { type == "record" ? "record:\(kind ?? ""):\(id)" : "\(type):\(id)" }
}

/// A chip as the Mac names it: what it points at, its name, and where it is from.
nonisolated struct Chip: Codable, Equatable, Sendable {
    let ref: Pointer
    let label: String
    let detail: String
    /// Its document was deleted after it was sent.
    var deleted: Bool?
}

extension Chip {
    /// A chip a page puts in the box: the Mac names it when the box is kept.
    init(type: String, id: String, readAgain: Bool = false, label: String) {
        self.init(ref: Pointer(type: type, id: id, readAgain: readAgain ? true : nil), label: label, detail: "")
    }

    /// A saved record's chip: its kind is part of what it points at.
    init(record kind: String, id: String, label: String) {
        self.init(ref: Pointer(type: "record", id: id, kind: kind), label: label, detail: "")
    }
}

/// The box's text and chips as the Mac keeps them; the last save wins.
nonisolated struct Draft: Decodable, Equatable, Sendable {
    let text: String
    let refs: [Chip]
}

/// The chat's model and effort, and how much of the AI's memory it uses.
nonisolated struct ChatInfo: Codable, Equatable, Sendable {
    struct Context: Codable, Equatable, Sendable {
        let tokens: Int
        let window: Int
    }

    let model: String?
    let effort: String
    let context: Context?
}

/// A question card Rufi AI asked with (docs/adr/0036): the words Rufi draws it from.
nonisolated struct QuestionCard: Codable, Equatable, Sendable {
    let kind: String
    /// What it is about, a few words.
    let key: String
    /// What the person approves, in Markdown.
    let details: String?
    let question: String
    let answers: [Answer]

    /// One answer: what the person taps, a short line under it when the
    /// label alone isn't enough, and whether Rufi AI recommends it.
    nonisolated struct Answer: Codable, Equatable, Sendable {
        let label: String
        let description: String?
        let recommended: Bool?
    }
}

/// An entry's card as it came: one of a kind the iPhone draws, else none,
/// and the chat shows the card's text. A kind added later never stops the
/// iPhone reading the chat.
nonisolated struct CardWords: Codable, Equatable, Sendable {
    let drawn: QuestionCard?

    init(from decoder: any Decoder) throws {
        let card = try? QuestionCard(from: decoder)
        drawn = card?.kind == "choice" ? card : nil
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        if let drawn {
            try container.encode(drawn)
        } else {
            try container.encodeNil()
        }
    }
}

/// The first answer that reached Rufi AI: its message and the answer's place.
nonisolated struct CardAnswer: Codable, Equatable, Sendable {
    let message: String
    let index: Int
}

/// One saved record change in a structured receipt card.
nonisolated struct ReceiptItem: Codable, Equatable, Hashable, Sendable {
    /// add, change, remove, restore, link or unlink.
    let action: String
    /// Generic short category noun (e.g. "Medicine", "Lab result", "Condition").
    let category: String
    /// Primary record label (e.g. "Vitamin D3 10,000 IU", "HbA1c 6.4 %").
    let label: String
    /// A result by its test, its value with its unit, and the lab's flag;
    /// absent for other records and from older Macs.
    var name: String?
    var value: String?
    var flag: String?
    /// Optional compact detail string (e.g. "directions daily · start 12 Dec 2026").
    let detail: String?
    /// Optional source caption (e.g. "Your message" or "Sunrise Labs, p. 2").
    let source: String?
    /// Optional in-app Rufi path (e.g. "/tests/tst-hba1c?open=res-1").
    let path: String?

    init(
        action: String,
        category: String,
        label: String,
        detail: String? = nil,
        source: String? = nil,
        path: String? = nil,
        name: String? = nil,
        value: String? = nil,
        flag: String? = nil
    ) {
        self.action = action
        self.category = category
        self.label = label
        self.name = name
        self.value = value
        self.flag = flag
        self.detail = detail
        self.source = source
        self.path = path
    }

    /// Resolves an optional in-app Rufi path strictly via `ReplyLink.of`,
    /// accepting only `.page(path)` (never `.web` or `.nothing`).
    @MainActor
    static func pagePath(for rawPath: String?, person: String) -> String? {
        guard let rawPath,
              rawPath.hasPrefix("/"),
              !rawPath.hasPrefix("//"),
              !rawPath.contains("\\"),
              let url = URL(string: "rufi:\(rawPath)") else {
            return nil
        }
        guard case let .page(path) = ReplyLink.of(url, person: person) else {
            return nil
        }
        return path
    }

    /// What was done, when it isn't an add: the card is what was saved, so
    /// only another change is named.
    var actionLabel: String? {
        switch action {
        case "add": nil
        case "change": "Changed"
        case "remove": "Removed"
        case "restore": "Restored"
        case "link": "Linked"
        case "unlink": "Unlinked"
        default: action.capitalized
        }
    }

    /// Combined muted detail and source caption, or nil when both are empty.
    var metaLine: String? {
        let parts = [detail, source].compactMap { value -> String? in
            guard let value, !value.isEmpty else { return nil }
            return value
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// Structured receipt payload for a save entry; absent on older Macs or non-structured receipts.
nonisolated struct ReceiptData: Codable, Equatable, Hashable, Sendable {
    let title: String
    let by: String?
    let items: [ReceiptItem]

    init(title: String, by: String? = nil, items: [ReceiptItem]) {
        self.title = title
        self.by = by
        self.items = items
    }
}

/// One item of the transcript, in order by `seq`.
nonisolated struct Entry: Codable, Equatable, Identifiable, Sendable {
    struct Link: Codable, Equatable, Sendable {
        let document: String
        /// open or retry.
        let action: String
    }

    struct From: Codable, Equatable, Sendable {
        let title: String
        let about: String
    }

    let id: String
    let seq: Double
    let turnId: String?
    /// message, steer, activity, reply, reasoning, receipt, event, brief, agent or question.
    let kind: String
    var text: String
    let activity: String?
    let detail: String?
    /// running, done, failed or stopped.
    var status: String?
    let createdAt: String
    var updatedAt: String
    let refs: [Chip]?
    let link: Link?
    let agent: String?
    let from: From?
    /// A question: its card as Rufi AI gave it.
    var card: CardWords?
    /// A question: the answer that reached Rufi AI first.
    var answer: CardAnswer?
    /// A save receipt's structured payload; nil on older Macs or non-structured receipts.
    var receipt: ReceiptData? = nil
    var proposal: HomeLayoutProposal?

    private enum CodingKeys: String, CodingKey {
        case id, seq, turnId, kind, text, activity, detail, status
        case createdAt, updatedAt, refs, link, agent, from, card, answer, receipt, proposal
    }

    init(
        id: String,
        seq: Double,
        turnId: String?,
        kind: String,
        text: String,
        activity: String?,
        detail: String?,
        status: String?,
        createdAt: String,
        updatedAt: String,
        refs: [Chip]?,
        link: Link?,
        agent: String?,
        from: From?,
        card: CardWords?,
        answer: CardAnswer?,
        receipt: ReceiptData? = nil
    ) {
        self.id = id
        self.seq = seq
        self.turnId = turnId
        self.kind = kind
        self.text = text
        self.activity = activity
        self.detail = detail
        self.status = status
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.refs = refs
        self.link = link
        self.agent = agent
        self.from = from
        self.card = card
        self.answer = answer
        self.receipt = receipt
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        seq = try c.decode(Double.self, forKey: .seq)
        turnId = try c.decodeIfPresent(String.self, forKey: .turnId)
        kind = try c.decode(String.self, forKey: .kind)
        text = try c.decode(String.self, forKey: .text)
        activity = try c.decodeIfPresent(String.self, forKey: .activity)
        detail = try c.decodeIfPresent(String.self, forKey: .detail)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        updatedAt = try c.decode(String.self, forKey: .updatedAt)
        refs = try c.decodeIfPresent([Chip].self, forKey: .refs)
        link = try c.decodeIfPresent(Link.self, forKey: .link)
        agent = try c.decodeIfPresent(String.self, forKey: .agent)
        from = try c.decodeIfPresent(From.self, forKey: .from)
        card = try c.decodeIfPresent(CardWords.self, forKey: .card)
        answer = try c.decodeIfPresent(CardAnswer.self, forKey: .answer)
        // A newer card format can fall back to the entry text without losing the page.
        proposal = try? c.decodeIfPresent(HomeLayoutProposal.self, forKey: .proposal)
        receipt = (try? c.decodeIfPresent(ReceiptData.self, forKey: .receipt)) ?? nil
    }

    /// A question card the iPhone draws.
    var question: QuestionCard? { kind == "question" ? card?.drawn : nil }

    /// Part of its reply's Activity: thinking, notes and steps; not a
    /// compaction, or a picture the reply shows.
    var inActivity: Bool {
        kind == "reasoning"
            || (kind == "activity" && activity != "compaction" && !(activity == "picture" && status == "done" && detail != nil))
    }

    /// Shown in its Activity: a thinking step with words, or any other step
    /// except internal tool-schema or skill-file plumbing reads.
    var shows: Bool {
        if kind == "reasoning" {
            return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return !Words.isInternalPlumbing(kind: kind, activity: activity, text: text, detail: detail)
    }
}

/// One reply the AI ran: how it went, and how it ended.
nonisolated struct Turn: Codable, Equatable, Identifiable, Sendable {
    struct RanOn: Codable, Equatable, Sendable {
        let model: String
        let effort: String?
    }

    let id: String
    let model: String
    let effort: String?
    let before: RanOn?
    /// running, completed, interrupted or failed.
    let status: String
    let endReason: String?
    let endText: String?
    let resetsAt: String?
    let startedAt: String
    let endedAt: String?

    var running: Bool { status == "running" }
    /// It ended without completing: it says how.
    var cut: Bool { status != "running" && status != "completed" }
    /// It ran on another model or effort than the reply before it.
    var modelChanged: Bool {
        guard let before else { return false }
        return before.model != model || (before.effort != nil && effort != nil && before.effort != effort)
    }
}

/// A page of the transcript, each of its turns whole.
nonisolated struct ChatPage: Codable, Equatable, Sendable {
    let revision: Int
    let chat: ChatInfo
    let entries: [Entry]
    let turns: [Turn]
    /// The next older page holds the entries before this seq; none: the chat's start.
    let before: Int?
}

/// One line of the chat's stream.
nonisolated enum StreamLine: Decodable, Equatable, Sendable {
    case snapshot(ChatPage)
    case update(revision: Int, entries: [Entry], turns: [Turn], chat: ChatInfo?)
    case delta(revision: Int, entryId: String, text: String, updatedAt: String, status: String?)
    case caughtUp(revision: Int)
    /// The queue, the documents, the sub-agents or the dose log changed.
    case queue, documents, agents, doses, ping
    case homeLayout(personId: String, revision: Int)
    /// A line this app doesn't know: a newer Mac's.
    case other

    private enum Keys: String, CodingKey {
        case type, revision, entries, turns, chat, entryId, text, updatedAt, status, personId
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        switch try container.decode(String.self, forKey: .type) {
        case "snapshot": self = .snapshot(try ChatPage(from: decoder))
        case "update":
            self = .update(revision: try container.decode(Int.self, forKey: .revision),
                           entries: try container.decode([Entry].self, forKey: .entries),
                           turns: try container.decode([Turn].self, forKey: .turns),
                           chat: try container.decodeIfPresent(ChatInfo.self, forKey: .chat))
        case "delta":
            self = .delta(revision: try container.decode(Int.self, forKey: .revision),
                          entryId: try container.decode(String.self, forKey: .entryId),
                          text: try container.decode(String.self, forKey: .text),
                          updatedAt: try container.decode(String.self, forKey: .updatedAt),
                          status: try container.decodeIfPresent(String.self, forKey: .status))
        case "caught_up":
            self = .caughtUp(revision: try container.decode(Int.self, forKey: .revision))
        case "queue": self = .queue
        case "documents": self = .documents
        case "agents": self = .agents
        case "home_layout":
            self = .homeLayout(personId: try container.decode(String.self, forKey: .personId),
                               revision: try container.decode(Int.self, forKey: .revision))
        case "doses": self = .doses
        case "ping": self = .ping
        default: self = .other
        }
    }
}

/// One row of what waits to go to the AI.
nonisolated struct QueueItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    /// person or rufi.
    let origin: String
    let text: String
    /// waiting or handing_over.
    let state: String
    /// Why it doesn't go by itself: signed_out, restored, failed, stopped
    /// or open_failed; none: it goes in turn.
    let held: String?
    let heldText: String?
    /// Which provider a `signed_out` hold waits on; absent from older Macs.
    let heldProvider: String?
    /// Which open_failed hold it is: the person's choice names it.
    let holdId: String?
    let refs: [Chip]

    init(id: String, origin: String, text: String, state: String, held: String?, heldText: String?,
         heldProvider: String? = nil, holdId: String?, refs: [Chip]) {
        self.id = id
        self.origin = origin
        self.text = text
        self.state = state
        self.held = held
        self.heldText = heldText
        self.heldProvider = heldProvider
        self.holdId = holdId
        self.refs = refs
    }
}

nonisolated struct Queue: Decodable, Equatable, Sendable {
    let items: [QueueItem]
}

/// A sub-agent of the chat, as its line shows it.
nonisolated struct SubAgent: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    /// The name the agent that started it gave it.
    let title: String
    /// idle, running, continuing, waiting, done, stopped or failed.
    let status: String
    /// What it waits for, while it waits: asked (its parent's answer) or signed_out.
    let waiting: String?
    /// Its latest result's start: its last answer, or why it stopped or failed.
    let result: String?
    /// The agent that started it; none: Rufi AI's own.
    let parent: String?
    /// When its turn now began, while it works.
    let since: String?
    let model: String
    let effort: String

    /// At work: before its first turn, running, or going on after a restart.
    var working: Bool { status == "idle" || status == "running" || status == "continuing" }
}

nonisolated struct SubAgents: Decodable, Equatable, Sendable {
    let agents: [SubAgent]
}

/// A sub-agent's latest lines, and whether it has earlier ones.
nonisolated struct AgentLog: Decodable, Equatable, Sendable {
    /// One line of its Activity: a message it took (`from` whom), its
    /// answer (reply), a note or step (activity), its thinking, a question
    /// it asked, how a turn ended (end), or another model (model).
    struct Line: Decodable, Equatable, Identifiable, Sendable {
        struct Changed: Decodable, Equatable, Sendable {
            let from: Turn.RanOn
            let to: Turn.RanOn
        }

        let id: String
        let kind: String
        let changed: Changed?
        let text: String
        let from: String?
        let activity: String?
        let detail: String?
        let status: String?
        let updatedAt: String
        /// The sub-agent this step started.
        let agent: String?
    }

    let lines: [Line]
    let earlier: Bool
}

/// The transcript: the latest page and the older pages read since. Each
/// entry and turn keeps the chat's revision it was read at, so a read that
/// comes late never replaces a newer one.
nonisolated struct Transcript: Equatable, Sendable {
    /// Entry modified by an in-place content edit (text/status/updatedAt/answer)
    /// without altering transcript ordering or structural visibility.
    struct ContentEdit: Sendable {
        var version: UInt64
        let entryId: String
    }

    /// Single-pass projection of the transcript: visible lines, grouped Activity
    /// steps per turn segment, folded intermediate reply IDs, and O(1) segment
    /// lookup maps for incremental caching.
    struct Projection: Equatable, Sendable {
        let lines: [Line]
        let stepsByTurn: [String: [Entry]]
        let foldedReplyIDs: Set<String>
        /// Latest Activity segment key for each turn (`turnId` when unsteered,
        /// or `"\(turnId)#\(k)"` when mid-turn steers split the turn).
        let latestActivityKeyByTurn: [String: String]
        /// Maps each visible Activity step / folded reply ID to its segment key
        /// (`turnId` or `"\(turnId)#\(k)"`) for O(1) incremental cache patching.
        let activityKeyByEntryID: [String: String]
    }

    private static let maxTrackedContentEdits = 64

    /// Last revision received on the live stream (never advanced by older pages).
    private(set) var streamRevision = 0
    var revision: Int { streamRevision }
    private(set) var chat: ChatInfo?
    private(set) var entries: [String: Entry] = [:]
    /// Entry ids, in order.
    private(set) var order: [String] = []
    private(set) var turns: [String: Turn] = [:]
    private var seen: [String: Int] = [:]
    /// The next older page holds the entries before this seq; none: the start.
    private(set) var before: Int?
    /// One more with each snapshot: an older page asked for before it is dropped.
    private(set) var window = 0
    /// Monotonic counter incremented on every mutation to `entries`, `order`, or `turns`.
    private(set) var mutationVersion: UInt64 = 0
    /// Monotonic counter incremented whenever transcript structure (ordering, turn
    /// membership, visibility, or compaction state) changes.
    private(set) var structureVersion: UInt64 = 0
    /// Bounded log of entry IDs touched by content-only edits since `structureVersion`.
    private(set) var recentContentEdits: [ContentEdit] = []

    static func == (lhs: Transcript, rhs: Transcript) -> Bool {
        lhs.streamRevision == rhs.streamRevision
            && lhs.chat == rhs.chat
            && lhs.entries == rhs.entries
            && lhs.order == rhs.order
            && lhs.turns == rhs.turns
            && lhs.seen == rhs.seen
            && lhs.before == rhs.before
            && lhs.window == rhs.window
    }

    /// A stream line: a snapshot replaces it all; an update replaces
    /// entries and turns by id.
    mutating func apply(_ line: StreamLine) {
        switch line {
        case let .snapshot(page):
            streamRevision = page.revision
            chat = page.chat
            entries = Dictionary(page.entries.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
            order = Self.ordered(Array(entries.values))
            turns = Dictionary(page.turns.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
            seen = Dictionary((page.entries.map(\.id) + page.turns.map(\.id)).map { ($0, page.revision) },
                              uniquingKeysWith: { $1 })
            before = page.before
            window += 1
            mutationVersion &+= 1
            structureVersion &+= 1
            recentContentEdits.removeAll(keepingCapacity: true)
        case let .update(revision, entries, turns, chat):
            streamRevision = max(streamRevision, revision)
            merge(entries, turns, revision)
            if let chat { self.chat = chat }
        case let .delta(revision, entryId, text, updatedAt, status):
            streamRevision = max(streamRevision, revision)
            guard (seen[entryId] ?? -1) < revision, var entry = entries[entryId] else { return }
            let oldInActivity = entry.inActivity
            let oldShows = entry.shows
            let oldStatus = entry.status
            entry.text += text
            entry.updatedAt = updatedAt
            if let status { entry.status = status }
            entries[entryId] = entry
            seen[entryId] = revision
            mutationVersion &+= 1
            let sameStructure = oldInActivity == entry.inActivity
                && oldShows == entry.shows
                && (entry.activity != "compaction" || oldStatus == entry.status)
            if sameStructure {
                recordContentEdits([entryId])
            } else {
                structureVersion &+= 1
                recentContentEdits.removeAll(keepingCapacity: true)
            }
        case let .caughtUp(revision):
            streamRevision = max(streamRevision, revision)
        default:
            break
        }
    }

    /// An older page asked for in `window`; after a reconnect it changes nothing.
    /// Never advances `streamRevision`, so reconnects still replay newer live lines.
    mutating func addOlder(_ page: ChatPage, window: Int) {
        guard window == self.window else { return }
        merge(page.entries, page.turns, page.revision)
        before = page.before
    }

    /// The current transcript as one page, for caching on this iPhone.
    func page() -> ChatPage? {
        guard let chat else { return nil }
        return ChatPage(
            revision: streamRevision,
            chat: chat,
            entries: order.compactMap { entries[$0] },
            turns: turns.values.sorted { $0.startedAt < $1.startedAt },
            before: before
        )
    }

    private mutating func merge(_ entries: [Entry], _ turns: [Turn], _ revision: Int) {
        let known = seen
        let fresh = { (id: String) in (known[id] ?? -1) <= revision }
        var added = false
        var structureChanged = false
        var contentEditedIDs: [String] = []
        for entry in entries where fresh(entry.id) {
            if let existing = self.entries[entry.id] {
                if existing != entry {
                    let sameStructure = existing.seq == entry.seq
                        && existing.turnId == entry.turnId
                        && existing.kind == entry.kind
                        && existing.activity == entry.activity
                        && existing.detail == entry.detail
                        && existing.createdAt == entry.createdAt
                        && existing.inActivity == entry.inActivity
                        && existing.shows == entry.shows
                        && (existing.activity != "compaction" || existing.status == entry.status)
                    if sameStructure {
                        contentEditedIDs.append(entry.id)
                    } else {
                        structureChanged = true
                    }
                }
            } else {
                added = true
                structureChanged = true
            }
            self.entries[entry.id] = entry
            seen[entry.id] = revision
        }
        for turn in turns where fresh(turn.id) {
            if self.turns[turn.id] != turn {
                structureChanged = true
            }
            self.turns[turn.id] = turn
            seen[turn.id] = revision
        }
        if added { order = Self.ordered(Array(self.entries.values)) }
        if structureChanged {
            mutationVersion &+= 1
            structureVersion &+= 1
            recentContentEdits.removeAll(keepingCapacity: true)
        } else if !contentEditedIDs.isEmpty {
            mutationVersion &+= 1
            recordContentEdits(contentEditedIDs)
        }
    }

    private mutating func recordContentEdits(_ entryIDs: [String]) {
        for entryId in entryIDs {
            if let index = recentContentEdits.lastIndex(where: { $0.entryId == entryId }) {
                recentContentEdits[index].version = mutationVersion
            } else if recentContentEdits.count < Self.maxTrackedContentEdits {
                recentContentEdits.append(ContentEdit(version: mutationVersion, entryId: entryId))
            } else {
                structureVersion &+= 1
                recentContentEdits.removeAll(keepingCapacity: true)
                return
            }
        }
    }

    private static func ordered(_ entries: [Entry]) -> [String] {
        entries.sorted { $0.seq < $1.seq }.map(\.id)
    }

    /// The reply running now.
    var running: Turn? { turns.values.first(where: \.running) }

    /// One line the transcript shows.
    enum Line: Hashable, Sendable {
        /// A day's line, before an entry.
        case day(String)
        /// The model or effort changed for a turn.
        case model(String)
        case compacting(String)
        case compacted(String)
        case entry(String)
        /// A turn's Activity.
        case activity(String)
        /// How a turn ended.
        case ending(String)
    }

    /// Activity key for a turn's chronological segment: segment 0 keeps bare
    /// `turnId` for full compatibility with normal turns; later segments after
    /// a mid-turn `steer` (or non-opening `message`) use `"\(turnId)#\(k)"`.
    static func activitySegmentKey(turnId: String, segment: Int) -> String {
        segment == 0 ? turnId : "\(turnId)#\(segment)"
    }

    /// The underlying turn ID of an Activity segment key (`turnId` or `"\(turnId)#k"`).
    static func activityTurnID(for key: String) -> String {
        guard let hash = key.firstIndex(of: "#") else { return key }
        return String(key[..<hash])
    }

    /// The 0-based segment index of an Activity segment key (`turnId` -> 0).
    static func activitySegmentIndex(for key: String) -> Int {
        guard let hash = key.firstIndex(of: "#") else { return 0 }
        let suffix = key[key.index(after: hash)...]
        guard let parsed = Int(suffix), parsed >= 0 else { return 0 }
        return parsed
    }

    /// Chronological order for entries within a turn: `createdAt` first (so
    /// steps with fractional server `seq` values still sort after the text
    /// that preceded them), breaking ties by `seq`.
    private static func isEarlier(_ a: Entry, _ b: Entry) -> Bool {
        if a.createdAt != b.createdAt { return a.createdAt < b.createdAt }
        return a.seq < b.seq
    }

    private struct TurnSegment {
        let index: Int
        let key: String
        let splitEntryId: String?
        var entries: [Entry]
    }

    private struct TurnActivitySummary {
        let folded: Set<String>
        let stepsByTurn: [String: [Entry]]
        let latestActivityKeyByTurn: [String: String]
        let activityKeyByEntryID: [String: String]
        let segmentsByTurn: [String: [TurnSegment]]
        let first: [String: String]
        let last: [String: String]
        let firstWorkSeg0: [String: String]
    }

    /// Groups entries by turn in a single pass, splits each turn into
    /// chronological segments at mid-turn `steer` / `message` boundaries,
    /// computes folded intermediate replies per segment without crossing
    /// `question` / `steer` / `message` boundaries, and groups visible Activity
    /// steps by segment key.
    private func summarizeTurnActivity() -> TurnActivitySummary {
        var byTurn: [String: [Entry]] = [:]
        byTurn.reserveCapacity(turns.count)
        var first: [String: String] = [:]
        first.reserveCapacity(turns.count)
        var last: [String: String] = [:]
        last.reserveCapacity(turns.count)

        for id in order {
            guard let entry = entries[id], let turn = entry.turnId else { continue }
            if first[turn] == nil { first[turn] = id }
            last[turn] = id
            byTurn[turn, default: []].append(entry)
        }

        var folded: Set<String> = []
        var stepsByTurn: [String: [Entry]] = [:]
        stepsByTurn.reserveCapacity(turns.count)
        var latestActivityKeyByTurn: [String: String] = [:]
        latestActivityKeyByTurn.reserveCapacity(turns.count)
        var activityKeyByEntryID: [String: String] = [:]
        var segmentsByTurn: [String: [TurnSegment]] = [:]
        segmentsByTurn.reserveCapacity(turns.count)
        var firstWorkSeg0: [String: String] = [:]
        firstWorkSeg0.reserveCapacity(turns.count)

        for (turnId, seqList) in byTurn {
            var list = seqList
            if list.count >= 2 {
                var needsSort = false
                for i in 1..<list.count where Self.isEarlier(list[i], list[i - 1]) {
                    needsSort = true
                    break
                }
                if needsSort {
                    list.sort(by: Self.isEarlier)
                }
            }

            var segments: [TurnSegment] = [
                TurnSegment(
                    index: 0,
                    key: Self.activitySegmentKey(turnId: turnId, segment: 0),
                    splitEntryId: nil,
                    entries: []
                )
            ]
            var seenWork = false
            for (i, entry) in list.enumerated() {
                if i > 0, entry.kind == "steer" || (entry.kind == "message" && seenWork) {
                    let segIndex = segments.count
                    segments.append(
                        TurnSegment(
                            index: segIndex,
                            key: Self.activitySegmentKey(turnId: turnId, segment: segIndex),
                            splitEntryId: entry.id,
                            entries: [entry]
                        )
                    )
                } else {
                    segments[segments.count - 1].entries.append(entry)
                }
                if entry.kind != "message" && entry.kind != "steer" {
                    seenWork = true
                }
            }
            segmentsByTurn[turnId] = segments
            latestActivityKeyByTurn[turnId] = segments[segments.count - 1].key

            if segments.count == 1 {
                if let work = seqList.first(where: { $0.kind != "message" && $0.kind != "steer" }) {
                    firstWorkSeg0[turnId] = work.id
                }
            } else {
                let seg0IDs = Set(segments[0].entries.map(\.id))
                if let work = seqList.first(where: { seg0IDs.contains($0.id) && $0.kind != "message" && $0.kind != "steer" }) {
                    firstWorkSeg0[turnId] = work.id
                }
            }

            let turn = turns[turnId]
            let lastSegmentIndex = segments.count - 1
            for segment in segments {
                if let turn {
                    let segRunning = turn.running && segment.index == lastSegmentIndex
                    var seenLaterReply = false
                    var seenLaterStep = false
                    for entry in segment.entries.reversed() {
                        if entry.kind == "question" || entry.kind == "steer" || entry.kind == "message" {
                            seenLaterReply = false
                            seenLaterStep = false
                            continue
                        }
                        if entry.kind == "reply" {
                            if seenLaterReply || (segRunning && seenLaterStep) {
                                folded.insert(entry.id)
                            }
                            seenLaterReply = true
                        } else if entry.inActivity, entry.shows {
                            seenLaterStep = true
                        }
                    }
                }
                var steps: [Entry] = []
                for entry in segment.entries where (entry.inActivity || folded.contains(entry.id)) && entry.shows {
                    steps.append(entry)
                    activityKeyByEntryID[entry.id] = segment.key
                }
                if !steps.isEmpty {
                    stepsByTurn[segment.key] = steps
                }
            }
        }

        return TurnActivitySummary(
            folded: folded,
            stepsByTurn: stepsByTurn,
            latestActivityKeyByTurn: latestActivityKeyByTurn,
            activityKeyByEntryID: activityKeyByEntryID,
            segmentsByTurn: segmentsByTurn,
            first: first,
            last: last,
            firstWorkSeg0: firstWorkSeg0
        )
    }

    /// Computes visible transcript lines, per-segment Activity steps, folded
    /// intermediate reply IDs, and O(1) lookup maps in a single pass.
    func projected(calendar: Calendar = .current) -> Projection {
        let summary = summarizeTurnActivity()
        let folded = summary.folded
        let stepsByTurn = summary.stepsByTurn

        var before: [String: [Line]] = [:]
        // "": before them all.
        var after: [String: [Line]] = [:]
        let sortedTurns = turns.count <= 1
            ? Array(turns.values)
            : turns.values.sorted(by: { $0.startedAt < $1.startedAt })

        for turn in sortedTurns {
            guard let opens = summary.first[turn.id], let closes = summary.last[turn.id] else {
                // Nothing of it was stored: its lines go where it started.
                let at = order.last { (entries[$0]?.createdAt ?? "") <= turn.startedAt } ?? ""
                if turn.modelChanged { after[at, default: []].append(.model(turn.id)) }
                if turn.running { after[at, default: []].append(.activity(turn.id)) }
                if turn.cut { after[at, default: []].append(.ending(turn.id)) }
                continue
            }
            if turn.modelChanged { before[opens, default: []].append(.model(turn.id)) }
            let segments = summary.segmentsByTurn[turn.id] ?? []
            let lastSegmentIndex = max(0, segments.count - 1)
            for segment in segments {
                let isFirst = segment.index == 0
                let isLatest = segment.index == lastSegmentIndex
                let segRunning = turn.running && isLatest
                let hasActivity = stepsByTurn[segment.key] != nil || segRunning
                guard hasActivity else { continue }
                if isFirst {
                    if let work = summary.firstWorkSeg0[turn.id] {
                        before[work, default: []].append(.activity(segment.key))
                    } else if segRunning {
                        after[closes, default: []].append(.activity(segment.key))
                    }
                } else if let splitEntryId = segment.splitEntryId {
                    // Anchor post-steer segment Activity strictly below its steer bubble
                    // even when server steps carry fractional seq values anchored to turn start.
                    after[splitEntryId, default: []].append(.activity(segment.key))
                }
            }
            if turn.cut { after[closes, default: []].append(.ending(turn.id)) }
        }

        var shown = after[""] ?? []
        shown.reserveCapacity(order.count)
        var day: DateComponents?
        for id in order {
            guard let entry = entries[id] else { continue }
            if let prefix = before[id] { shown.append(contentsOf: prefix) }
            // A step or folded intermediate reply of a turn shows in its Activity.
            let isActivity = entry.inActivity || folded.contains(id)
            if !(isActivity && entry.turnId.flatMap { turns[$0] } != nil) {
                let today = Words.dayComponents(for: entry.createdAt, calendar: calendar)
                if today != day { shown.append(.day(id)) }
                day = today
                if entry.activity == "compaction" {
                    // One cut (a Stop, a crash) shows nothing.
                    if entry.status == "running" { shown.append(.compacting(id)) }
                    if entry.status == "done" { shown.append(.compacted(id)) }
                } else {
                    shown.append(.entry(id))
                }
            }
            if let suffix = after[id] { shown.append(contentsOf: suffix) }
        }

        return Projection(
            lines: shown,
            stepsByTurn: stepsByTurn,
            foldedReplyIDs: folded,
            latestActivityKeyByTurn: summary.latestActivityKeyByTurn,
            activityKeyByEntryID: summary.activityKeyByEntryID
        )
    }

    /// Reply entries in a turn that are followed chronologically in the same
    /// turn by a visible Activity step or another reply, so they fold into
    /// that turn's Activity. Preserves replies directly before a question card
    /// and ignores hidden plumbing / blank reasoning entries.
    func foldedReplyIDs() -> Set<String> {
        summarizeTurnActivity().folded
    }

    /// What it shows, in order: a turn's Activity always sits above its work
    /// (never jumping below the reply when the turn ends), or right after its
    /// last line before any work has started while running.
    func lines(calendar: Calendar = .current) -> [Line] {
        projected(calendar: calendar).lines
    }

    /// A turn's steps its Activity shows, in chronological order.
    func steps(of turn: String) -> [Entry] {
        summarizeTurnActivity().stepsByTurn[turn] ?? []
    }

    /// All visible Activity steps grouped by `turnId` in chronological order.
    func stepsByTurn() -> [String: [Entry]] {
        summarizeTurnActivity().stepsByTurn
    }

    /// A reply still coming: its turn runs, and it isn't whole yet.
    func streaming(_ entry: Entry) -> Bool {
        entry.status != "done" && entry.turnId.flatMap { turns[$0] }?.running == true
    }
}
