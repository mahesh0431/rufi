import Foundation
import Observation

/// The person's chat, as the iPhone holds it: the transcript the stream
/// keeps current, what waits to go to the AI, and the box. The box's rules
/// are the Mac's (apps/web/src/draft.ts): its draft is kept on the Mac a
/// moment after typing stops, and the last save wins. Every send goes
/// through `Pending`: kept on the iPhone with its own id first, then sent
/// until the Mac answers, so a send while Rufi can't be reached and any
/// other are one path, and the Mac takes each once.
@Observable
final class ChatModel {
    enum Status: Equatable {
        case loading, open
        /// The person has no chat.
        case missing
    }

    enum Older: Equatable {
        case idle, loading, failed
    }

    /// What the stream said changed, for the pages drawn elsewhere.
    enum Change {
        /// Rufi saved to the record (a receipt), or the chat opened again:
        /// every page reads again, and the reminders follow.
        case saved
        case documents
        /// The dose log: Today reads again, and the reminders follow.
        case doses
        case homeLayout
    }

    /// An agent's sheet: which agent, and the name it was opened by.
    struct OpenAgent: Identifiable, Equatable {
        let id: String
        let title: String
    }

    /// A message of the person's not in the transcript yet: kept on the
    /// iPhone, taken by the Mac, or waiting in the Mac's queue.
    struct Outgoing: Identifiable, Equatable {
        enum State: Equatable {
            /// On the iPhone until the Mac takes it.
            case pending
            /// The Mac took it, or gives it to the AI now.
            case sent
        }

        let id: String
        let text: String
        let chips: [Chip]
        let state: State
    }

    private let door: Door
    private let person: String
    let pending: Pending
    let cache: ChatCache?
    let pairing: Pairing?
    /// Rufi couldn't be reached, or answered again.
    @ObservationIgnored var lost: () -> Void = {}
    @ObservationIgnored var reached: () -> Void = {}
    @ObservationIgnored var unpaired: () -> Void = {}
    @ObservationIgnored var changed: (Change) -> Void = { _ in }

    private(set) var transcript = Transcript()
    private(set) var status = Status.loading
    /// Loaded from the local cache before the live stream opened.
    private(set) var cached = false
    /// Showing cached chat before the live stream opens: read-only until synced.
    var readOnly: Bool { cached && status != .open }
    private(set) var older = Older.idle
    private(set) var queue: [QueueItem] = []
    /// Why the queue couldn't be read, or a change to it didn't go.
    private(set) var queueProblem: String?
    /// The chat's sub-agents, oldest first.
    private(set) var agents: [SubAgent] = []
    /// Goes up when the agents read again: an open agent's Activity follows.
    private(set) var agentReads = 0
    /// Each agent's Activity as last read, by the agent: a line opened from
    /// it follows it.
    private(set) var logs: [String: AgentLog] = [:]
    /// The agent whose sheet is open, by the name it was opened by.
    var openAgent: OpenAgent?
    /// Taken by the Mac, not in the transcript or the queue yet.
    private(set) var accepted: [PendingMessage] = []
    /// Goes up at each send: the transcript goes to its end.
    private(set) var sends = 0
    /// Only a successful send from this composer gets a bubble entrance.
    private(set) var composerMessageID: String?
    /// Goes up each time the stream opens: a card that couldn't load tries again.
    private(set) var reaches = 0
    /// Rufi can't be reached: a message kept says Pending.
    var away = false
    /// When the working line's clock started, and for what: a reply, or "starting".
    private(set) var clock: (key: String, since: Date)?

    /// The Mac's settings the chat follows.
    private(set) var activity = "working"
    private(set) var whileReplying = "steer"
    /// How a reply shows while it is written.
    private(set) var replyFlow = ReplyFlow.paragraphs
    /// Provider sign-in status, shared with This iPhone (`NewestRead` ordered).
    let providers: ProviderStatusStore
    /// Which providers are signed in on the Mac: codex, claude, antigravity.
    var signedIn: Set<String> { providers.signedIn }

    /// A visual's height as last drawn, by its entry and place, so a card
    /// drawn again is its height at once.
    @ObservationIgnored var heights: [String: Double] = [:]
    /// The two pages its visuals draw in, kept for this chat.
    @ObservationIgnored let pages: VisualPages

    // The box.
    private(set) var text = ""
    private(set) var chips: [Chip] = []
    /// Its draft has been read: until then it can't be typed in.
    private(set) var loaded = false
    /// The last save didn't keep it: "Not saved", with Retry.
    private(set) var failed = false
    /// The box's line: why a save, an add or a send didn't go.
    var notice: String?
    /// Why a refused message is back in the box: until the box changes.
    private(set) var said: String?
    /// Which provider was signed out when `said` was refused, when known.
    private(set) var saidProvider: String?
    /// Goes up when a page puts something in the box: it lights.
    private(set) var asked = 0
    /// Goes up when a visual asks to focus the chat composer.
    private(set) var focusComposer = 0
    /// Keeps an `Ask Rufi` focus request alive until the composer becomes editable.
    private(set) var pendingComposerFocus = false

    /// Requests keyboard focus on the chat composer after switching into Rufi.
    func requestComposerFocus() {
        pendingComposerFocus = true
        focusComposer += 1
    }

    func consumeComposerFocus() {
        pendingComposerFocus = false
    }

    func clearPendingComposerFocus() {
        pendingComposerFocus = false
    }
    /// The draft as the Mac last kept it.
    @ObservationIgnored private var kept: Draft?
    /// Refused messages whose words are back in the box: they leave
    /// `pending` once the box's draft holds them.
    @ObservationIgnored private var restoring: Set<String> = []

    @ObservationIgnored private var stream: Task<Void, Never>?
    /// The stream gave its page and is open.
    @ObservationIgnored private var connected = false
    @ObservationIgnored private var pause: Task<Void, Never>?
    @ObservationIgnored private var saves: Task<Void, Never>?
    @ObservationIgnored private var queueReads = 0
    @ObservationIgnored private var delivering = false
    /// The draft's first read: one at a time, whatever the stream does.
    @ObservationIgnored private var loading: Task<Void, Never>?
    /// The pairing this chat is for (the outbox's generation then): only
    /// it sends the messages kept on the iPhone.
    @ObservationIgnored private let generation: Int
    /// Its pairing ended: it does nothing more.
    @ObservationIgnored private var ended = false
    /// Waiting to write the cache while a reply streams.
    @ObservationIgnored private var cacheSave: Task<Void, Never>?
    /// Debounced persistence of measured visual card heights.
    @ObservationIgnored private var heightsSave: Task<Void, Never>?
    /// True once `pages.warm()` has been kicked off for this session.
    @ObservationIgnored private var warmedVisuals = false
    /// Brief background grace timer before closing the live stream.
    @ObservationIgnored private var closeTask: Task<Void, Never>?
    /// True once the initial open has synced queue/agents/stream in this session.
    @ObservationIgnored private var initialSyncDone = false
    /// Buffered rapid stream lines coalesced during active generation.
    @ObservationIgnored private var streamBuffer: [StreamLine] = []
    /// Short timer (~120ms) flushing `streamBuffer` in one batch.
    @ObservationIgnored private var streamFlushTask: Task<Void, Never>?
    /// Memoized transcript projection and incremental row cache.
    @ObservationIgnored private let projectionCache = ChatProjectionCache()

    private static let streamCoalesceDelay: Duration = .milliseconds(120)

    static let maxText = 10_000
    static let maxChips = 100

    init(door: Door, person: String, pending: Pending, cache: ChatCache? = nil, pairing: Pairing? = nil,
         providers: ProviderStatusStore? = nil) {
        self.door = door
        self.person = person
        self.pending = pending
        self.cache = cache
        self.pairing = pairing
        self.providers = providers ?? ProviderStatusStore(door: door)
        generation = pending.generation
        pages = VisualPages(door: door, cache: cache, pairing: pairing)
        if let cache, let pairing {
            heights = cache.loadHeights(for: pairing)
            if let page = cache.load(for: pairing) {
                transcript.apply(.snapshot(page))
                cached = true
            }
        }
        pages.preferDisk = { [weak self] in
            guard let self else { return false }
            return self.readOnly || self.away
        }
    }

    // MARK: - The stream

    /// Opens the stream and reads the box, unless already open. Queue and agents
    /// refresh on each stream connection's opening transcript line, and
    /// settings/provider status are coordinated by `Shell`.
    func open() {
        cancelScheduledClose()
        guard stream == nil, !ended else { return }
        stream = Task { await run() }
        if !loaded, loading == nil {
            loading = Task {
                await load()
                if !Task.isCancelled { loading = nil }
            }
        }
    }

    /// Schedules closing the stream after a brief background grace period so
    /// quick app switches don't tear down and rebuild the stream.
    func scheduleClose(after delay: Duration = .seconds(5)) {
        guard !ended else { return }
        flushStreamBuffer()
        if status == .open { saveCache(now: true) }
        saveHeights(now: true)
        closeTask?.cancel()
        closeTask = Task {
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            closeTask = nil
            close()
        }
    }

    /// Cancels a pending background grace close when returning to foreground.
    func cancelScheduledClose() {
        closeTask?.cancel()
        closeTask = nil
    }

    /// Its pairing ended: the stream, the draft's read and the saves stop,
    /// and nothing it was waiting for acts any more.
    func end() {
        ended = true
        cancelStreamFlush()
        providers.end()
        cacheSave?.cancel()
        cacheSave = nil
        heightsSave?.cancel()
        heightsSave = nil
        pages.invalidate()
        projectionCache.reset()
        LiveVisualPool.shared.clear(pairing: pairing)
        close()
        loading?.cancel()
        pause?.cancel()
        saves?.cancel()
        lost = {}
        reached = {}
        unpaired = {}
        changed = { _ in }
    }

    /// Closes the stream immediately: background grace elapsed, door problem, or unpaired.
    func close() {
        cancelScheduledClose()
        if ended {
            cancelStreamFlush()
        } else {
            flushStreamBuffer()
        }
        if !ended, status == .open { saveCache(now: true) }
        if !ended { saveHeights(now: true) }
        stream?.cancel()
        stream = nil
        loading?.cancel()
        loading = nil
        connected = false
    }

    /// Connects again now, unless the stream is still open: Rufi is back.
    func reconnect() {
        guard !ended else { return }
        cancelScheduledClose()
        if !connected {
            close()
            open()
        }
    }

    /// Reads the stream until it ends, then connects again after a wait
    /// that doubles from half a second to ten, and starts again once a page came.
    private func run() async {
        var wait = 0.5
        while !Task.isCancelled {
            do {
                let since = transcript.streamRevision > 0 ? transcript.streamRevision : nil
                guard let lines = try await door.chatLines(for: person, since: since) else {
                    cancelStreamFlush()
                    transcript = Transcript()
                    projectionCache.reset()
                    status = .missing
                    cached = false
                    cacheSave?.cancel()
                    cacheSave = nil
                    heightsSave?.cancel()
                    heightsSave = nil
                    heights = [:]
                    pages.invalidate()
                    LiveVisualPool.shared.clear(pairing: pairing)
                    cache?.clear()
                    return
                }
                try await read(lines) {
                    wait = 0.5
                    connected = true
                    reaches += 1
                    reached()
                }
            } catch .unpaired {
                connected = false
                unpaired()
                return
            } catch .unreachable {
                connected = false
                if !Task.isCancelled { lost() }
            } catch {
                // Rufi answered with a problem: ask again after the wait.
            }
            connected = false
            try? await Task.sleep(for: .seconds(wait))
            wait = min(wait * 2, 10)
        }
    }

    /// Takes each decoded line as it comes; the initial snapshot or catch-up calls `opened`.
    private func read(_ lines: AsyncThrowingStream<StreamLine, any Error>, opened: () -> Void) async throws(Door.Problem) {
        defer {
            if ended {
                cancelStreamFlush()
            } else {
                flushStreamBuffer()
            }
        }
        do {
            var hasOpened = false
            for try await line in lines {
                guard !ended, !Task.isCancelled else { return }
                var isFirst = false
                if !hasOpened {
                    switch line {
                    case .snapshot, .caughtUp, .update:
                        hasOpened = true
                        isFirst = true
                        opened()
                    default:
                        break
                    }
                }
                if isFirst || !hasOpened {
                    flushStreamBuffer()
                    take(line, first: isFirst)
                } else {
                    enqueueStreamLine(line)
                }
            }
        } catch {
            throw .unreachable
        }
    }

    /// Routes a post-open stream line through the coalescing buffer when safe,
    /// flushing immediately on paragraph/fence/completion boundaries or terminal events.
    func enqueueStreamLine(_ line: StreamLine) {
        guard !ended else { return }
        switch line {
        case let .delta(_, _, text, _, deltaStatus):
            streamBuffer.append(line)
            if deltaStatus == "done"
                || text.contains("\n\n")
                || text.contains("\r\n\r\n")
                || text.contains("```")
                || text.contains("~~~") {
                flushStreamBuffer()
            } else {
                scheduleStreamFlush()
            }
        case let .update(_, entries, turns, _):
            let canCoalesce = status == .open
                && transcript.running != nil
                && !turns.contains(where: { $0.status != "running" })
                && !entries.contains(where: { $0.kind == "receipt" || $0.kind == "question" })
            if canCoalesce {
                streamBuffer.append(line)
                scheduleStreamFlush()
            } else {
                flushStreamBuffer()
                take(line, first: false)
            }
        case .ping, .other:
            break
        case .snapshot, .caughtUp, .queue, .agents, .documents, .doses, .homeLayout:
            flushStreamBuffer()
            take(line, first: false)
        }
    }

    private func scheduleStreamFlush() {
        guard streamFlushTask == nil else { return }
        streamFlushTask = Task { [weak self] in
            try? await Task.sleep(for: Self.streamCoalesceDelay)
            guard !Task.isCancelled, let self, !self.ended else { return }
            self.streamFlushTask = nil
            self.flushStreamBuffer()
        }
    }

    /// Cancels any pending coalescing timer and applies all buffered lines in one batch.
    func flushStreamBuffer() {
        streamFlushTask?.cancel()
        streamFlushTask = nil
        guard !streamBuffer.isEmpty, !ended else {
            streamBuffer.removeAll(keepingCapacity: false)
            return
        }
        let batch = streamBuffer
        streamBuffer.removeAll(keepingCapacity: true)
        applyBatch(batch)
    }

    private func cancelStreamFlush() {
        streamFlushTask?.cancel()
        streamFlushTask = nil
        streamBuffer.removeAll(keepingCapacity: false)
    }

    private func applyBatch(_ lines: [StreamLine]) {
        guard !lines.isEmpty, !ended else { return }
        var next = transcript
        var hasSavedReceipt = false
        var signedOutTurns: [Turn] = []
        var completedTurns: [Turn] = []
        for line in lines {
            next.apply(line)
            if case let .update(_, entries, turns, _) = line {
                if entries.contains(where: { $0.kind == "receipt" || $0.kind == "brief" }) {
                    hasSavedReceipt = true
                }
                for turn in turns {
                    if turn.endReason == "sign_in" {
                        signedOutTurns.append(turn)
                    }
                    if turn.status == "completed" {
                        completedTurns.append(turn)
                    }
                }
            }
        }
        transcript = next
        if status == .open { saveCache(now: transcript.running == nil) }
        if hasSavedReceipt { changed(.saved) }
        for turn in signedOutTurns {
            reconcileSignedOut(turn.endText, fallbackModel: turn.model)
        }
        for turn in completedTurns {
            providers.confirmWorking(Words.provider(of: turn.model))
        }
        settle()
    }

    /// One line of the stream. `first` is true for the opening transcript line
    /// of a new stream connection (after the server has subscribed).
    func take(_ line: StreamLine, first: Bool = false) {
        if first { changed(.homeLayout) }
        switch line {
        case .snapshot:
            transcript.apply(line)
            let wasSynced = initialSyncDone
            initialSyncDone = true
            status = .open
            cached = false
            older = .idle
            pages.resetFallbacks()
            saveCache(now: true)
            if first {
                warmVisualsIfNeeded()
                Task { await readQueue() }
                Task { await readAgents() }
            }
            if wasSynced {
                changed(.saved)
            }
            // Rufi is there again: what it couldn't keep, it keeps now.
            if failed { save() }
        case .caughtUp:
            transcript.apply(line)
            let wasSynced = initialSyncDone
            initialSyncDone = true
            if status != .open {
                status = .open
                cached = false
                older = .idle
                pages.resetFallbacks()
            }
            if first {
                warmVisualsIfNeeded()
                Task { await readQueue() }
                Task { await readAgents() }
                if wasSynced { changed(.saved) }
            }
            if failed { save() }
        case let .update(_, entries, turns, _):
            transcript.apply(line)
            let wasSynced = initialSyncDone
            let wasOpening = status != .open
            if wasOpening {
                initialSyncDone = true
                status = .open
                cached = false
                older = .idle
                pages.resetFallbacks()
            }
            if status == .open { saveCache(now: transcript.running == nil) }
            if first {
                warmVisualsIfNeeded()
                Task { await readQueue() }
                Task { await readAgents() }
            }
            if entries.contains(where: { $0.kind == "receipt" || $0.kind == "brief" }) || (first && wasSynced) {
                changed(.saved)
            }
            if (wasOpening || first), failed { save() }
            let signedOutTurns = turns.filter { $0.endReason == "sign_in" }
            if !signedOutTurns.isEmpty {
                for turn in signedOutTurns {
                    reconcileSignedOut(turn.endText, fallbackModel: turn.model)
                }
            }
            for turn in turns where turn.status == "completed" {
                providers.confirmWorking(Words.provider(of: turn.model))
            }
        case .delta:
            transcript.apply(line)
            if status == .open { saveCache(now: transcript.running == nil) }
        case .queue:
            Task { await readQueue() }
        case .agents:
            Task { await readAgents() }
        case .documents:
            changed(.documents)
        case let .homeLayout(personId, _):
            if personId == person { changed(.homeLayout) }
        case .doses:
            changed(.doses)
        case .ping, .other:
            return
        }
        settle()
    }

    /// Records a measured visual card height and persists it scoped to this pairing.
    func rememberHeight(_ height: Double, for key: String) {
        guard !ended, status != .missing, heights[key] != height else { return }
        heights[key] = height
        saveHeights(now: false)
    }

    /// Pre-fetches the visual wrapper pages and pre-warms one pairing-scoped blank
    /// standby `WKWebView` so the first live visual doesn't pay cold WebContent startup mid-stream.
    func warmVisuals() async {
        guard !ended else { return }
        let ready = await pages.warm()
        guard ready, !ended else { return }
        LiveVisualPool.shared.prewarmStandby(pairing: pairing, pages: pages)
    }

    private func warmVisualsIfNeeded() {
        guard !ended, !warmedVisuals else { return }
        warmedVisuals = true
        Task { await warmVisuals() }
    }

    private func saveHeights(now: Bool) {
        guard !ended, status != .missing, !heights.isEmpty, let cache, let pairing else { return }
        if now {
            heightsSave?.cancel()
            heightsSave = nil
            let snapshot = heights
            let expectedGeneration = cache.currentGeneration()
            let sequence = cache.nextHeightsSequence()
            Task.detached(priority: .utility) {
                cache.saveHeights(snapshot, for: pairing, expectedGeneration: expectedGeneration, sequence: sequence)
            }
            return
        }
        guard heightsSave == nil else { return }
        heightsSave = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            heightsSave = nil
            guard !ended, status != .missing, !heights.isEmpty else { return }
            let snapshot = heights
            let expectedGeneration = cache.currentGeneration()
            let sequence = cache.nextHeightsSequence()
            Task.detached(priority: .utility) {
                cache.saveHeights(snapshot, for: pairing, expectedGeneration: expectedGeneration, sequence: sequence)
            }
        }
    }

    /// Writes the current transcript to the cache off the main actor: at once
    /// when idle or closing, or after a brief pause while a reply streams.
    private func saveCache(now: Bool) {
        guard !ended, status == .open, let cache, let pairing else { return }
        if now {
            cacheSave?.cancel()
            cacheSave = nil
            guard let page = transcript.page() else { return }
            let expectedGeneration = cache.currentGeneration()
            let sequence = cache.nextChatSequence()
            Task.detached(priority: .utility) {
                cache.save(page, for: pairing, expectedGeneration: expectedGeneration, sequence: sequence)
            }
            return
        }
        guard cacheSave == nil else { return }
        cacheSave = Task {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            cacheSave = nil
            guard !ended, status == .open, let page = transcript.page() else { return }
            let expectedGeneration = cache.currentGeneration()
            let sequence = cache.nextChatSequence()
            Task.detached(priority: .utility) {
                cache.save(page, for: pairing, expectedGeneration: expectedGeneration, sequence: sequence)
            }
        }
    }

    /// Reads what waits; only the last read started is kept.
    private func readQueue() async {
        guard !ended else { return }
        queueReads += 1
        let read = queueReads
        do throws(Door.Problem) {
            let answer: Queue = try await door.read("chat/queue", for: person)
            guard !ended, read == queueReads else { return }
            let hadSignedOut = queue.contains(where: { $0.held == "signed_out" })
            queue = answer.items
            queueProblem = nil
            settle()
            reconcileQueueSignIn(items: answer.items, hadSignedOut: hadSignedOut)
        } catch {
            if !ended, read == queueReads, error != .unreachable { queueProblem = error.shown }
        }
    }

    private func readAgents() async {
        guard !ended, let answer: SubAgents = try? await door.read("chat/agents", for: person), !ended else { return }
        agents = answer.agents
        agentReads += 1
    }

    // MARK: - What waits

    /// What waits to go to the AI, in order: the person's messages and
    /// Rufi's notes, not those being given to the AI now or in the chat.
    var waiting: [QueueItem] {
        let going = Set(goingNow.map(\.id))
        return queue.filter { !going.contains($0.id) && transcript.entries[$0.id] == nil }
    }

    /// The person's messages being given to the AI now: shown in the chat as sent.
    private var goingNow: [QueueItem] {
        let idle = transcript.running == nil
        let first = queue.first { $0.state == "waiting" && $0.held == nil }
        return queue.filter { item in
            item.origin == "person" && item.held == nil && transcript.entries[item.id] == nil
                && (item.state == "handing_over" || (idle && item.id == first?.id))
        }
    }

    /// Changes what waits: a waiting message into the running reply
    /// (steer), sent now (send), edited, removed, or put in another order;
    /// the queue comes back as it is then. A message the person sends
    /// takes the chat to its end. True once Rufi took the change.
    @discardableResult
    func change(_ method: String, _ path: String = "", body: (any Encodable & Sendable)? = nil, sends: Bool = false) async
        -> Bool {
        queueProblem = nil
        if sends { self.sends += 1 }
        do throws(Door.Problem) {
            let answer = try await door.queue(method, path, body: body, for: person)
            queueReads += 1
            let hadSignedOut = queue.contains(where: { $0.held == "signed_out" })
            queue = answer.items
            settle()
            reconcileQueueSignIn(items: answer.items, hadSignedOut: hadSignedOut)
            return true
        } catch .unpaired {
            unpaired()
        } catch let .signedOut(words, provider) {
            providers.markSignedOut(provider)
            queueProblem = words
        } catch {
            queueProblem = error.shown ?? "Can't reach Rufi"
        }
        return false
    }

    /// Puts the waiting rows in the order `ids` gives; it shows at once, and
    /// goes back if Rufi refuses it.
    func reorder(_ ids: [String]) async {
        let before = queue
        var moved = ids.compactMap { id in queue.first { $0.id == id } }.makeIterator()
        queue = queue.map { $0.state == "waiting" ? (moved.next() ?? $0) : $0 }
        if await !change("PUT", body: ["ids": ids]) { queue = before }
    }

    /// The path of one waiting row, under the queue.
    static func one(_ item: QueueItem) -> String {
        "/\(item.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-_."))) ?? "")"
    }

    /// Stops an agent and the agents it started.
    func stop(agent: String) async throws(Door.Problem) {
        try await door.stop(agent: agent, for: person)
    }

    /// An agent's latest `last` lines, kept as its Activity now.
    func log(of agent: String, last: Int) async throws(Door.Problem) -> AgentLog {
        let log: AgentLog = try await door.read("chat/agents/log", for: person,
                                                query: ["agent": agent, "last": String(last)])
        logs[agent] = log
        return log
    }

    func apply(_ settings: Door.Settings) {
        activity = settings.activity
        whileReplying = settings.whileReplying
        replyFlow = ReplyFlow(rawValue: settings.replyFlow) ?? .paragraphs
    }

    func readStatus(confirmed: Set<String> = []) async {
        guard !ended else { return }
        await providers.refresh(confirmed: confirmed)
        guard !ended else { return }
        if providers.signedIn.contains("codex") {
            clearCodexSignedOutNotices()
        }
    }

    private func reconcileSignedOut(_ text: String?, provider: String? = nil, fallbackModel: String? = nil) {
        let resolved = Words.signedOutProvider(of: text, provider: provider)
            ?? fallbackModel.map { Words.provider(of: $0) }
        if let resolved { providers.markSignedOut(resolved) }
    }

    private func reconcileQueueSignIn(items: [QueueItem], hadSignedOut: Bool) {
        let signedOutItems = items.filter { $0.held == "signed_out" }
        if !signedOutItems.isEmpty {
            for item in signedOutItems {
                reconcileSignedOut(item.heldText, provider: item.heldProvider, fallbackModel: transcript.chat?.model)
            }
        } else if hadSignedOut {
            // Re-read status normally without dropping the local signed-out
            // guard (e.g. if the user removed the held row or switched models).
            Task { await readStatus() }
        }
    }

    /// Clears obsolete transient Codex signed-out notices once Codex is
    /// confirmed signed in. Never deletes durable refused answers from `pending`
    /// so closed-question answers still restore safely via `placeRefusedAnswers()`.
    private func clearCodexSignedOutNotices() {
        if Words.isCodexSignedOut(said, provider: saidProvider) {
            said = nil
            saidProvider = nil
        }
        for (card, problem) in answerProblem where Words.isCodexSignedOut(problem) {
            answerProblem[card] = nil
        }
    }

    /// The page before the oldest read, when there is one and none is being read.
    func loadOlder() async {
        guard let before = transcript.before, older != .loading else { return }
        older = .loading
        let window = transcript.window
        do {
            let page: ChatPage = try await door.read("chat", for: person, query: ["before": String(before)])
            transcript.addOlder(page, window: window)
            older = .idle
        } catch {
            older = .failed
        }
    }

    /// A message taken drops out of `accepted` once the chat or the queue
    /// has it; the working clock follows.
    private func settle() {
        placeRefusedAnswers()
        if !accepted.isEmpty {
            let entries = transcript.entries
            let queued = queue.isEmpty ? Set<String>() : Set(queue.map(\.id))
            if accepted.contains(where: { entries[$0.id] != nil || queued.contains($0.id) }) {
                accepted.removeAll { entries[$0.id] != nil || queued.contains($0.id) }
            }
        }
        let key: String?
        let runningTurn = readOnly ? nil : transcript.running
        if let turn = runningTurn {
            key = turn.id
        } else if !accepted.isEmpty
                    || (!away && pending.messages.contains { !restoring.contains($0.id) && $0.refused == nil })
                    || queue.contains(where: { $0.held == nil }) {
            key = "starting"
        } else {
            key = nil
        }
        guard clock?.key != key else { return }
        guard let key else {
            clock = nil
            return
        }
        var since = Date.now
        if let turn = runningTurn {
            since = Words.instant(turn.startedAt) ?? .now
            // A reply that follows its own start keeps the start's time.
            if clock?.key == "starting", let started = clock?.since, started < since { since = started }
        }
        clock = (key, since)
    }

    /// Messages not in the transcript yet, in order: being given to the
    /// AI, taken, then kept on the iPhone. What waits in the Mac's queue
    /// shows in its list over the box. Deduplicated by message ID so an
    /// outbox cleanup failure after acceptance never creates duplicate rows
    /// while preserving the durable pending copy for retry.
    var outgoing: [Outgoing] {
        if queue.isEmpty && accepted.isEmpty && pending.messages.isEmpty { return [] }
        let entries = transcript.entries
        let queuedIds = queue.isEmpty ? Set<String>() : Set(queue.map(\.id))
        var seen: Set<String> = []
        var result: [Outgoing] = []
        for item in goingNow where seen.insert(item.id).inserted {
            result.append(Outgoing(id: item.id, text: item.text, chips: item.refs, state: .sent))
        }
        for item in accepted where entries[item.id] == nil && !queuedIds.contains(item.id) && seen.insert(item.id).inserted {
            result.append(Outgoing(id: item.id, text: item.text, chips: item.refs ?? [], state: .sent))
        }
        for item in pending.messages
            where entries[item.id] == nil && !restoring.contains(item.id) && item.refused == nil
            && !queuedIds.contains(item.id) && seen.insert(item.id).inserted {
            result.append(Outgoing(id: item.id, text: item.text, chips: item.refs ?? [], state: .pending))
        }
        return result
    }

    /// A reply runs, or one is starting: the box's button is Stop when empty.
    var working: Bool { clock != nil }

    // MARK: - The box

    /// Reads the draft until it comes: a second, then longer, between tries.
    func load() async {
        var wait = 1.0
        while !loaded, !Task.isCancelled {
            do {
                let draft: Draft = try await door.read("chat/draft", for: person)
                // Only the box's first read sets it: never over words typed since.
                guard !loaded, !Task.isCancelled else { return }
                kept = draft
                text = draft.text
                chips = draft.refs.map(Self.boxed)
                loaded = true
                notice = nil
                // Refused before a restart: back in the box, never sent by itself.
                for message in pending.messages {
                    if let refused = message.refused { giveBack(message, refused: refused) }
                }
                await deliver()
                return
            } catch .unpaired {
                unpaired()
                return
            } catch {
                if error == .unreachable { lost() } else { notice = error.shown }
            }
            try? await Task.sleep(for: .seconds(wait))
            wait = min(wait * 2, 10)
        }
    }

    /// A chip as the box keeps it: what it points at, and its names.
    private static func boxed(_ chip: Chip) -> Chip {
        Chip(ref: chip.ref, label: chip.label, detail: chip.detail)
    }

    /// The person typed: kept on the Mac once they pause.
    func typed(_ text: String) {
        guard loaded, !readOnly, text != self.text else { return }
        self.text = text
        notice = nil
        said = nil
        saidProvider = nil
        pause?.cancel()
        pause = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            save()
        }
    }

    /// Keeps the box as the draft, after the saves before it; Retry too.
    /// A chat whose pairing ended never saves: not even one waiting its turn.
    func save(keepingNotice: Bool = false) {
        guard !ended else { return }
        pause?.cancel()
        let before = saves
        saves = Task {
            await before?.value
            guard !ended else { return }
            await keep(keepingNotice: keepingNotice)
        }
    }

    private func keep(keepingNotice: Bool) async {
        guard loaded, !ended, text.count <= Self.maxText, chips.count <= Self.maxChips else { return }
        let text = text
        let refs = chips.map(\.ref)
        // The refused messages whose words this save holds: only these leave the outbox when it is kept.
        let restored = restoring
        if !failed, let kept, kept.text == text, kept.refs.map(\.ref) == refs, restoring.isEmpty { return }
        do {
            let draft = try await door.save(draft: text, refs: refs, for: person)
            guard !ended else { return }
            kept = draft
            // The Mac's names for the chips still in the box.
            let named = Dictionary(draft.refs.map { ($0.ref.key, $0) }, uniquingKeysWith: { $1 })
            chips = chips.map { chip in named[chip.ref.key].map { Chip(ref: chip.ref, label: $0.label, detail: $0.detail) } ?? chip }
            failed = false
            if !keepingNotice { notice = nil }
            if !restored.isEmpty, draft.text == text {
                pending.remove(restored)
                restoring.subtract(restored)
            }
        } catch .unpaired {
            unpaired()
        } catch {
            failed = true
            if error == .unreachable { lost() } else { notice = error.shown }
        }
    }

    /// The box has words or chips, within what can be kept.
    var hasText: Bool {
        (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !chips.isEmpty)
            && text.count <= Self.maxText && chips.count <= Self.maxChips
    }

    /// Send: kept on the iPhone first, then sent; the box empties at once.
    func send() {
        guard loaded, !readOnly, hasText else { return }
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // While a reply runs: as the Mac's setting says.
        let kind = transcript.running == nil ? nil : whileReplying
        do {
            composerMessageID = try pending.add(words, refs: chips, kind: kind).id
        } catch {
            notice = "Rufi couldn't keep that. Try again."
            return
        }
        text = ""
        chips = []
        said = nil
        saidProvider = nil
        notice = nil
        sends += 1
        save()
        settle()
        Task { await deliver() }
    }

    // MARK: - The question panel

    /// Rufi AI's open question (docs/adr/0036): the newest card in the chat,
    /// when it is one the iPhone draws, no message of the person's came after
    /// it, and none on its way quotes it (kept here, taken, or waiting on the
    /// Mac). It shows as the question panel in the box's place.
    var openQuestion: Entry? {
        for id in transcript.order.reversed() {
            guard let entry = transcript.entries[id] else { continue }
            if entry.kind == "message" || entry.kind == "steer" { return nil }
            guard entry.kind == "question" else { continue }
            guard entry.question != nil else { return nil }
            let quotes = { (refs: [Chip]?) in refs?.contains { $0.ref.type == "question" && $0.ref.id == id } ?? false }
            let going = queue.contains { quotes($0.refs) } || accepted.contains { quotes($0.refs) }
                || pending.messages.contains { !restoring.contains($0.id) && $0.refused == nil && quotes($0.refs) }
            return going ? nil : entry
        }
        return nil
    }

    /// The question panel's own answer as typed, by card, until it is sent;
    /// also when it couldn't be kept in its file.
    private var ownAnswers: [String: String] = [:]
    /// Why an answer to a card couldn't be kept, by card: until it is sent again.
    private var answerProblem: [String: String] = [:]

    /// A refused answer to `card`, kept on the iPhone while its question is
    /// open: its words are the panel's own answer, and it is never sent by
    /// itself. Once the question has closed, it goes to the box.
    private func refusedAnswer(to card: String) -> PendingMessage? {
        pending.messages.first { message in
            message.refused != nil && !restoring.contains(message.id) && Self.quoted(message) == card
        }
    }

    /// The card a message's quote names, if it answers one.
    private static func quoted(_ message: PendingMessage) -> String? {
        message.refs?.first { $0.ref.type == "question" }?.ref.id
    }

    /// The question panel's own answer for `card`: what was typed, else a
    /// refused answer's words, else what was kept before a restart.
    func ownAnswer(for card: String) -> String {
        ownAnswers[card] ?? refusedAnswer(to: card)?.text ?? (pending.own?.card == card ? pending.own?.text : nil) ?? ""
    }

    /// The person typed in the panel's own answer: it is kept on the
    /// iPhone, in its file, also through a restart; a refused answer's in
    /// the refused message itself.
    func typeOwn(_ text: String, for card: String) {
        ownAnswers[card] = text
        do {
            if let refused = refusedAnswer(to: card) {
                try pending.reword(refused.id, text)
            } else {
                try pending.keep(own: text, for: card)
            }
        } catch {
            answerProblem[card] = "Rufi couldn't keep that. Try again."
        }
    }

    /// The panel's line: why its answer came back, or couldn't be kept.
    /// Hides an obsolete Codex signed-out notice once Codex is confirmed signed in
    /// while leaving the durable refused answer intact in `pending`.
    func answerLine(for card: String) -> String? {
        if let problem = answerProblem[card] { return problem }
        guard let message = refusedAnswer(to: card), let refused = message.refused else { return nil }
        if Words.isCodexSignedOut(refused, provider: message.refusedProvider),
           providers.signedIn.contains("codex") {
            return nil
        }
        return refused
    }

    /// Whether the question panel's current refusal is a Codex signed-out refusal.
    func canSignInCodexAnswer(for card: String) -> Bool {
        if let problem = answerProblem[card] { return Words.isCodexSignedOut(problem) }
        guard let message = refusedAnswer(to: card), let refused = message.refused else { return false }
        if Words.isCodexSignedOut(refused, provider: message.refusedProvider),
           providers.signedIn.contains("codex") {
            return false
        }
        return Words.isCodexSignedOut(refused, provider: message.refusedProvider)
    }

    /// Refused answers whose question isn't open any more go to the box,
    /// with their quote, as any refused message does: their words can be
    /// changed and sent there. Only once the chat and the draft are read.
    private func placeRefusedAnswers() {
        guard status == .open, loaded else { return }
        let hasCandidate = pending.messages.contains { message in
            message.refused != nil && !restoring.contains(message.id) && Self.quoted(message) != nil
        }
        guard hasCandidate else { return }
        let open = openQuestion?.id
        for message in pending.messages where message.refused != nil && !restoring.contains(message.id) {
            if let card = Self.quoted(message), card != open, let refused = message.refused {
                toBox(message, refused: refused)
            }
        }
    }

    /// An answer to the open question (docs/adr/0036): a tap on its answer
    /// `index`, or with no index the person's own words. It is the person's
    /// message, quoting the card (with the answer a tap chose), kept on the
    /// iPhone first as a send from the box is; the box keeps its words and
    /// chips. Once, while the card is open; only for this chat's pairing.
    func answer(_ index: Int?, own: String = "", on card: Entry) {
        guard !ended, !readOnly, generation == pending.generation, let question = card.question,
              openQuestion?.id == card.id else { return }
        let words: String
        if let index {
            guard question.answers.indices.contains(index) else { return }
            words = question.answers[index].label
        } else {
            words = own.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty, words.count <= Self.maxText else { return }
        }
        let quote = Chip(ref: Pointer(type: "question", id: card.id, answer: index), label: question.key,
                         detail: "Rufi AI's question")
        let kind = transcript.running == nil ? nil : whileReplying
        do {
            try pending.add(words, refs: [quote], kind: kind)
        } catch {
            answerProblem[card.id] = "Rufi couldn't keep that. Try again."
            return
        }
        // A refused answer to it, its words in the panel, has gone again.
        if let refused = refusedAnswer(to: card.id) { pending.remove([refused.id]) }
        ownAnswers[card.id] = nil
        if pending.own?.card == card.id { try? pending.keep(own: "", for: card.id) }
        answerProblem[card.id] = nil
        sends += 1
        settle()
        Task { await deliver() }
    }

    /// Sends what waits on the iPhone, in order. One the Mac took shows as
    /// sent until the chat has it; one it refused comes back into the box,
    /// with its words.
    func deliver() async {
        guard loaded, !delivering, !ended else { return }
        delivering = true
        defer { delivering = false }
        do {
            let back = try await pending.send(for: generation, skipping: restoring) { message throws(Door.Problem) in
                do throws(Door.Problem) {
                    try await door.send(message, for: person)
                } catch {
                    if error == .unreachable { lost() }
                    throw error
                }
                if !accepted.contains(where: { $0.id == message.id }) {
                    accepted.append(message)
                }
            }
            for (message, refused) in back { giveBack(message, refused: refused) }
        } catch {
            unpaired()
        }
        settle()
    }

    /// A message the Mac refused: its words and chips back in the box, with
    /// the Mac's line; it stays on the iPhone until the draft holds it.
    private func giveBack(_ message: PendingMessage, refused: String) {
        if let provider = Words.signedOutProvider(of: refused, provider: message.refusedProvider) {
            providers.markSignedOut(provider)
        }
        // An answer to a question card stays kept on the iPhone, its words
        // the panel's own answer while its question is open; else the box's.
        if Self.quoted(message) != nil {
            placeRefusedAnswers()
            return
        }
        toBox(message, refused: refused)
    }

    /// A refused message's words and chips into the box, with the Mac's line.
    private func toBox(_ message: PendingMessage, refused: String) {
        guard restoring.insert(message.id).inserted else { return }
        text = text.isEmpty ? message.text : text + "\n\n" + message.text
        merge(message.refs ?? [])
        said = refused
        saidProvider = message.refusedProvider
        save(keepingNotice: true)
    }

    /// Stop: the reply ends with "Stopped."
    func stop() async {
        guard !readOnly else { return }
        do {
            try await door.stop(for: person)
        } catch .unpaired {
            unpaired()
        } catch {
            if error == .unreachable { lost() } else { notice = error.shown }
        }
    }

    /// The model or the effort, from the next reply.
    func choose(_ field: String, _ value: String) async {
        do {
            try await door.choose(field, value, for: person)
        } catch .unpaired {
            unpaired()
        } catch {
            if error == .unreachable { lost() } else { notice = error.shown }
        }
    }

    /// Words and chips from a page or an add, after what is typed; a chip
    /// already there stays, but a document to read again replaces it. Kept
    /// at once. Refused, with the box's line, until its draft is read.
    @discardableResult
    func append(_ words: String = "", _ added: [Chip]) -> Bool {
        guard loaded, !readOnly else {
            notice = "The chat box is still loading. Add this again in a moment."
            return false
        }
        if !words.isEmpty {
            let typed = text.replacing(/\s+$/, with: "")
            text = typed.isEmpty ? words : typed + "\n\n" + words
        }
        merge(added)
        asked += 1
        save()
        return true
    }

    /// Pre-fills the chat composer from a visual's `data-rufi-ask` control
    /// (never auto-sending) and requests focus so the person can edit or send.
    @discardableResult
    func askFromVisual(_ rawPrompt: String) -> Bool {
        // Leave the hidden regular draft untouched while an open question card owns the input.
        guard openQuestion == nil else { return false }
        guard let prompt = VisualAction.askPrompt(for: rawPrompt) else { return false }
        guard append(prompt, []) else { return false }
        focusComposer += 1
        return true
    }

    private func merge(_ added: [Chip]) {
        for chip in added {
            if let at = chips.firstIndex(where: { $0.ref.key == chip.ref.key }) {
                if chip.ref.type == "document", chip.ref.readAgain == true { chips[at] = chip }
            } else {
                chips.append(chip)
            }
        }
    }

    /// Files added from the paperclip: their chips go in the box; a file
    /// already added says so.
    func added(_ answer: Added) {
        let names = answer.already.map(\.name)
        guard append("", (answer.added + answer.already.map(\.documentId)).map { Chip(type: "document", id: $0, label: "") })
        else { return }
        if !names.isEmpty {
            notice = "\(names.joined(separator: ", ")) \(names.count == 1 ? "was" : "were") already added: the chip is the document you have."
        }
    }

    /// Takes a chip out. A file added from the box and never sent leaves Rufi
    /// first; one already sent stays in Rufi.
    func remove(_ chip: Chip) async {
        guard loaded, !readOnly else { return }
        if chip.ref.type == "document" {
            do {
                try await door.unsent(chip.ref.id, for: person)
            } catch .unpaired {
                unpaired()
                return
            } catch {
                if error == .unreachable { lost() } else { notice = error.shown }
                return
            }
        }
        chips.removeAll { $0.ref.key == chip.ref.key }
        save()
    }

    /// The box's line, the first that applies.
    var line: String? {
        if text.count > Self.maxText {
            return "Too long to keep or send: at most 10,000 characters, and this is \(text.count.formatted(.number.locale(Locale(identifier: "en"))))."
        }
        if chips.count > Self.maxChips {
            return "Too many added to keep or send: at most 100, and this has \(chips.count). Take some out."
        }
        return notice ?? said ?? (failed ? "Not saved" : nil)
    }

    /// The line is "Not saved": Retry keeps the box again.
    var retry: Bool { line == "Not saved" }

    /// The line is Codex's signed-out refusal: Sign in opens the device-code sheet.
    var canSignInCodex: Bool {
        let provider = (notice == nil && text.count <= Self.maxText && chips.count <= Self.maxChips)
            ? saidProvider : nil
        return Words.isCodexSignedOut(line, provider: provider)
    }

    // MARK: - Memoized Projection & Row Cache

    /// Single-pass transcript projection cached across unchanged ticks and
    /// incrementally patched across in-place content edits.
    func projection(calendar: Calendar = .current) -> Transcript.Projection {
        projectionCache.projection(for: transcript, calendar: calendar)
    }

    /// Pre-grouped visible Activity steps for `turnId` from the cached projection.
    func steps(for turnId: String, calendar: Calendar = .current) -> [Entry] {
        projection(calendar: calendar).stepsByTurn[turnId] ?? []
    }

    /// Flat `ChatCollectionRow` models cached across unchanged ticks and
    /// incrementally updated for streaming deltas and thinking updates.
    func collectionRows(
        projection: Transcript.Projection? = nil,
        calendar: Calendar = .current,
        outgoing: [ChatModel.Outgoing],
        canLoadOlder: Bool,
        olderStatus: ChatModel.Older,
        startingSince: Date?,
        away: Bool,
        live: Bool,
        activitySetting: String,
        activityToggles: [String: (running: Bool, open: Bool)] = [:],
        clockKey: String?,
        clockSince: Date? = nil,
        replyFlow: ReplyFlow = .paragraphs
    ) -> [ChatCollectionRow] {
        let activeProjection = projection ?? self.projection(calendar: calendar)
        return projectionCache.collectionRows(
            transcript: transcript,
            projection: activeProjection,
            calendar: calendar,
            outgoing: outgoing,
            canLoadOlder: canLoadOlder,
            olderStatus: olderStatus,
            startingSince: startingSince,
            away: away,
            live: live,
            activitySetting: activitySetting,
            activityToggles: activityToggles,
            clockKey: clockKey,
            clockSince: clockSince,
            replyFlow: replyFlow
        )
    }
}

/// Memoizes `Transcript.Projection` and flat `[ChatCollectionRow]` models for one
/// `ChatModel`, providing O(1) reuse on quiet updates, O(1) patching on streaming
/// content deltas / thinking updates, and bounded per-entry / per-activity row
/// reuse across structural updates (reconnect, pagination, Activity toggle).
@MainActor
final class ChatProjectionCache {
    private static let maxRowCacheEntries = 512

    private struct CalendarKey: Equatable {
        let identifier: Calendar.Identifier
        let timeZoneIdentifier: String

        init(_ calendar: Calendar) {
            self.identifier = calendar.identifier
            self.timeZoneIdentifier = calendar.timeZone.identifier
        }
    }

    private struct ActivityToggleState: Equatable {
        let running: Bool
        let open: Bool
    }

    private struct BaseRowsKey: Equatable {
        let window: Int
        let structureVersion: UInt64
        let calendar: CalendarKey
        let live: Bool
        let activitySetting: String
        let activityToggles: [String: ActivityToggleState]
        let clockKey: String?
        let clockSinceSeconds: Double?
        let replyFlow: ReplyFlow
    }

    private struct WrapperKey: Equatable {
        let outgoing: [ChatModel.Outgoing]
        let canLoadOlder: Bool
        let olderStatus: ChatModel.Older
        let startingSinceSeconds: Double?
        let away: Bool
    }

    private struct CachedEntryRows {
        let entry: Entry
        let isStreaming: Bool
        let live: Bool
        let replyFlow: ReplyFlow
        let rows: [ChatCollectionRow]
    }

    private struct CachedActivityRow {
        let turn: Turn
        let steps: [Entry]
        let running: Bool
        let unfolded: Bool
        let live: Bool
        let clockActive: Bool
        let showDuration: Bool
        let sinceSeconds: Double?
        let row: ChatCollectionRow
    }

    // Projection cache state.
    private var cachedProjection: Transcript.Projection?
    private var projWindow = -1
    private var projStructureVersion: UInt64 = .max
    private var projMutationVersion: UInt64 = .max
    private var projCalendarKey: CalendarKey?

    // Incremental base-row and full-row cache state.
    private var baseRows: [ChatCollectionRow] = []
    private var lineRowRanges: [Range<Int>] = []
    private var lineIndexByEntryID: [String: Int] = [:]
    private var lineIndexByActivityKey: [String: Int] = [:]
    private var baseRowsKey: BaseRowsKey?
    private var baseMutationVersion: UInt64 = .max

    private var cachedFullRows: [ChatCollectionRow]?
    private var lastWrapperKey: WrapperKey?

    // Bounded per-entry and per-turn row caches reused across structural rebuilds.
    private var entryRowCache: [String: CachedEntryRows] = [:]
    private var activityRowCache: [String: CachedActivityRow] = [:]

    func reset() {
        cachedProjection = nil
        projWindow = -1
        projStructureVersion = .max
        projMutationVersion = .max
        projCalendarKey = nil

        baseRows.removeAll(keepingCapacity: false)
        lineRowRanges.removeAll(keepingCapacity: false)
        lineIndexByEntryID.removeAll(keepingCapacity: false)
        lineIndexByActivityKey.removeAll(keepingCapacity: false)
        baseRowsKey = nil
        baseMutationVersion = .max

        cachedFullRows = nil
        lastWrapperKey = nil

        entryRowCache.removeAll(keepingCapacity: false)
        activityRowCache.removeAll(keepingCapacity: false)
    }

    func projection(for transcript: Transcript, calendar: Calendar) -> Transcript.Projection {
        let calKey = CalendarKey(calendar)
        if let cached = cachedProjection,
           projWindow == transcript.window,
           projStructureVersion == transcript.structureVersion,
           projMutationVersion == transcript.mutationVersion,
           projCalendarKey == calKey {
            return cached
        }

        if let cached = cachedProjection,
           projWindow == transcript.window,
           projStructureVersion == transcript.structureVersion,
           projCalendarKey == calKey,
           transcript.mutationVersion > projMutationVersion {
            var stepsByTurn = cached.stepsByTurn
            var stepsChanged = false
            for edit in transcript.recentContentEdits where edit.version > projMutationVersion {
                guard let entry = transcript.entries[edit.entryId],
                      let turnId = entry.turnId,
                      entry.inActivity || cached.foldedReplyIDs.contains(edit.entryId),
                      entry.shows else { continue }
                let activityKey = cached.activityKeyByEntryID[edit.entryId] ?? turnId
                if var list = stepsByTurn[activityKey],
                   let idx = list.firstIndex(where: { $0.id == edit.entryId }) {
                    list[idx] = entry
                    stepsByTurn[activityKey] = list
                    stepsChanged = true
                }
            }
            let next = stepsChanged
                ? Transcript.Projection(
                    lines: cached.lines,
                    stepsByTurn: stepsByTurn,
                    foldedReplyIDs: cached.foldedReplyIDs,
                    latestActivityKeyByTurn: cached.latestActivityKeyByTurn,
                    activityKeyByEntryID: cached.activityKeyByEntryID
                )
                : cached
            cachedProjection = next
            projMutationVersion = transcript.mutationVersion
            return next
        }

        let fresh = transcript.projected(calendar: calendar)
        cachedProjection = fresh
        projWindow = transcript.window
        projStructureVersion = transcript.structureVersion
        projMutationVersion = transcript.mutationVersion
        projCalendarKey = calKey
        return fresh
    }

    func collectionRows(
        transcript: Transcript,
        projection: Transcript.Projection,
        calendar: Calendar,
        outgoing: [ChatModel.Outgoing],
        canLoadOlder: Bool,
        olderStatus: ChatModel.Older,
        startingSince: Date?,
        away: Bool,
        live: Bool,
        activitySetting: String,
        activityToggles: [String: (running: Bool, open: Bool)],
        clockKey: String?,
        clockSince: Date?,
        replyFlow: ReplyFlow
    ) -> [ChatCollectionRow] {
        let toggleStates: [String: ActivityToggleState] = activityToggles.isEmpty
            ? [:]
            : activityToggles.mapValues { ActivityToggleState(running: $0.running, open: $0.open) }
        let activityClockSinceSeconds: Double? = (clockKey != nil && clockKey != "starting")
            ? clockSince?.timeIntervalSinceReferenceDate
            : nil
        let baseKey = BaseRowsKey(
            window: transcript.window,
            structureVersion: transcript.structureVersion,
            calendar: CalendarKey(calendar),
            live: live,
            activitySetting: activitySetting,
            activityToggles: toggleStates,
            clockKey: clockKey,
            clockSinceSeconds: activityClockSinceSeconds,
            replyFlow: replyFlow
        )
        let wrapperKey = WrapperKey(
            outgoing: outgoing,
            canLoadOlder: canLoadOlder,
            olderStatus: olderStatus,
            startingSinceSeconds: startingSince?.timeIntervalSinceReferenceDate,
            away: away
        )

        // Fast path 1: nothing changed since the previous build.
        if let cachedFullRows,
           baseRowsKey == baseKey,
           baseMutationVersion == transcript.mutationVersion,
           lastWrapperKey == wrapperKey {
            return cachedFullRows
        }

        // Fast path 2: structure & view settings unchanged; patch only dirty entries/activities.
        if baseRowsKey == baseKey,
           lineRowRanges.count == projection.lines.count,
           transcript.mutationVersion >= baseMutationVersion {
            if transcript.mutationVersion > baseMutationVersion {
                for edit in transcript.recentContentEdits where edit.version > baseMutationVersion {
                    patchDirtyEntry(
                        entryId: edit.entryId,
                        transcript: transcript,
                        projection: projection,
                        live: live,
                        activitySetting: activitySetting,
                        activityToggles: activityToggles,
                        clockKey: clockKey,
                        clockSince: clockSince,
                        replyFlow: replyFlow
                    )
                }
                baseMutationVersion = transcript.mutationVersion
            }
            let full = wrapRows(
                baseRows,
                transcript: transcript,
                stepsByTurn: projection.stepsByTurn,
                latestActivityKeyByTurn: projection.latestActivityKeyByTurn,
                live: live,
                replyFlow: replyFlow,
                outgoing: outgoing,
                canLoadOlder: canLoadOlder,
                olderStatus: olderStatus,
                startingSince: startingSince,
                away: away
            )
            cachedFullRows = full
            lastWrapperKey = wrapperKey
            return full
        }

        // Full base-row rebuild, reusing per-entry and per-activity row caches for untouched items.
        rebuildBaseRows(
            transcript: transcript,
            projection: projection,
            live: live,
            activitySetting: activitySetting,
            activityToggles: activityToggles,
            clockKey: clockKey,
            clockSince: clockSince,
            replyFlow: replyFlow
        )
        baseRowsKey = baseKey
        baseMutationVersion = transcript.mutationVersion

        let full = wrapRows(
            baseRows,
            transcript: transcript,
            stepsByTurn: projection.stepsByTurn,
            latestActivityKeyByTurn: projection.latestActivityKeyByTurn,
            live: live,
            replyFlow: replyFlow,
            outgoing: outgoing,
            canLoadOlder: canLoadOlder,
            olderStatus: olderStatus,
            startingSince: startingSince,
            away: away
        )
        cachedFullRows = full
        lastWrapperKey = wrapperKey
        return full
    }

    private func patchDirtyEntry(
        entryId: String,
        transcript: Transcript,
        projection: Transcript.Projection,
        live: Bool,
        activitySetting: String,
        activityToggles: [String: (running: Bool, open: Bool)],
        clockKey: String?,
        clockSince: Date?,
        replyFlow: ReplyFlow
    ) {
        if let lineIndex = lineIndexByEntryID[entryId],
           let entry = transcript.entries[entryId] {
            let isStreaming = transcript.streaming(entry)
            let newRows = ChatView.rows(
                forEntry: entry,
                isStreaming: isStreaming,
                live: live,
                replyFlow: replyFlow
            )
            entryRowCache[entryId] = CachedEntryRows(
                entry: entry,
                isStreaming: isStreaming,
                live: live,
                replyFlow: replyFlow,
                rows: newRows
            )
            let oldRange = lineRowRanges[lineIndex]
            let delta = newRows.count - oldRange.count
            if lineIndex == lineRowRanges.count - 1, oldRange.upperBound == baseRows.count {
                baseRows.removeLast(oldRange.count)
                baseRows.append(contentsOf: newRows)
                lineRowRanges[lineIndex] = oldRange.lowerBound..<(oldRange.lowerBound + newRows.count)
            } else {
                baseRows.replaceSubrange(oldRange, with: newRows)
                lineRowRanges[lineIndex] = oldRange.lowerBound..<(oldRange.lowerBound + newRows.count)
                if delta != 0 {
                    for i in (lineIndex + 1)..<lineRowRanges.count {
                        let range = lineRowRanges[i]
                        lineRowRanges[i] = (range.lowerBound + delta)..<(range.upperBound + delta)
                    }
                }
            }
            return
        }

        if let entry = transcript.entries[entryId],
           let turnId = entry.turnId {
            let activityKey = projection.activityKeyByEntryID[entryId] ?? turnId
            if let lineIndex = lineIndexByActivityKey[activityKey],
               let turn = transcript.turns[turnId] {
                let latestKey = projection.latestActivityKeyByTurn[turnId] ?? turnId
                let running = live && turn.running && latestKey == activityKey
                let showDuration = latestKey == turnId
                let unfolded = ActivityView.isUnfolded(
                    turnId: activityKey,
                    running: running,
                    shown: activitySetting,
                    toggles: activityToggles
                )
                let steps = projection.stepsByTurn[activityKey] ?? []
                let clockActive = running && clockKey == turnId
                let since = clockActive ? clockSince : nil
                let updated = ChatView.activityRow(
                    activityKey: activityKey,
                    turn: turn,
                    steps: steps,
                    running: running,
                    unfolded: unfolded,
                    live: live,
                    clockActive: clockActive,
                    since: since,
                    showDuration: showDuration
                )
                activityRowCache[activityKey] = CachedActivityRow(
                    turn: turn,
                    steps: steps,
                    running: running,
                    unfolded: unfolded,
                    live: live,
                    clockActive: clockActive,
                    showDuration: showDuration,
                    sinceSeconds: (running && clockActive) ? since?.timeIntervalSinceReferenceDate : nil,
                    row: updated
                )
                let rowIndex = lineRowRanges[lineIndex].lowerBound
                baseRows[rowIndex] = updated
            }
        }
    }

    private func rebuildBaseRows(
        transcript: Transcript,
        projection: Transcript.Projection,
        live: Bool,
        activitySetting: String,
        activityToggles: [String: (running: Bool, open: Bool)],
        clockKey: String?,
        clockSince: Date?,
        replyFlow: ReplyFlow
    ) {
        let lines = projection.lines
        let stepsByTurn = projection.stepsByTurn

        baseRows.removeAll(keepingCapacity: true)
        baseRows.reserveCapacity(lines.count)
        lineRowRanges.removeAll(keepingCapacity: true)
        lineRowRanges.reserveCapacity(lines.count)
        lineIndexByEntryID.removeAll(keepingCapacity: true)
        lineIndexByActivityKey.removeAll(keepingCapacity: true)

        for (lineIndex, line) in lines.enumerated() {
            let start = baseRows.count
            switch line {
            case let .entry(id):
                lineIndexByEntryID[id] = lineIndex
                if let entry = transcript.entries[id] {
                    let isStreaming = transcript.streaming(entry)
                    if let cached = entryRowCache[id],
                       cached.entry == entry,
                       cached.isStreaming == isStreaming,
                       cached.live == live,
                       cached.replyFlow == replyFlow {
                        baseRows.append(contentsOf: cached.rows)
                    } else {
                        let built = ChatView.rows(
                            forEntry: entry,
                            isStreaming: isStreaming,
                            live: live,
                            replyFlow: replyFlow
                        )
                        entryRowCache[id] = CachedEntryRows(
                            entry: entry,
                            isStreaming: isStreaming,
                            live: live,
                            replyFlow: replyFlow,
                            rows: built
                        )
                        baseRows.append(contentsOf: built)
                    }
                } else {
                    baseRows.append(ChatView.staticLineRow(line, transcript: transcript))
                }

            case let .activity(activityKey):
                lineIndexByActivityKey[activityKey] = lineIndex
                let turnId = Transcript.activityTurnID(for: activityKey)
                if let turn = transcript.turns[turnId] {
                    let latestKey = projection.latestActivityKeyByTurn[turnId] ?? turnId
                    let running = live && turn.running && latestKey == activityKey
                    let showDuration = latestKey == turnId
                    let unfolded = ActivityView.isUnfolded(
                        turnId: activityKey,
                        running: running,
                        shown: activitySetting,
                        toggles: activityToggles
                    )
                    let steps = stepsByTurn[activityKey] ?? []
                    let clockActive = running && clockKey == turnId
                    let since = clockActive ? clockSince : nil
                    let sinceSeconds = (running && clockActive) ? since?.timeIntervalSinceReferenceDate : nil
                    if let cached = activityRowCache[activityKey],
                       cached.turn == turn,
                       cached.steps == steps,
                       cached.running == running,
                       cached.unfolded == unfolded,
                       cached.live == live,
                       cached.clockActive == clockActive,
                       cached.showDuration == showDuration,
                       cached.sinceSeconds == sinceSeconds {
                        baseRows.append(cached.row)
                    } else {
                        let built = ChatView.activityRow(
                            activityKey: activityKey,
                            turn: turn,
                            steps: steps,
                            running: running,
                            unfolded: unfolded,
                            live: live,
                            clockActive: clockActive,
                            since: since,
                            showDuration: showDuration
                        )
                        activityRowCache[activityKey] = CachedActivityRow(
                            turn: turn,
                            steps: steps,
                            running: running,
                            unfolded: unfolded,
                            live: live,
                            clockActive: clockActive,
                            showDuration: showDuration,
                            sinceSeconds: sinceSeconds,
                            row: built
                        )
                        baseRows.append(built)
                    }
                } else {
                    baseRows.append(ChatView.staticLineRow(line, transcript: transcript))
                }

            case .day, .model, .compacting, .compacted, .ending:
                baseRows.append(ChatView.staticLineRow(line, transcript: transcript))
            }
            lineRowRanges.append(start..<baseRows.count)
        }

        if entryRowCache.count > Self.maxRowCacheEntries {
            entryRowCache = entryRowCache.filter { transcript.entries[$0.key] != nil }
            if entryRowCache.count > Self.maxRowCacheEntries {
                entryRowCache.removeAll(keepingCapacity: true)
            }
        }
        if activityRowCache.count > Self.maxRowCacheEntries {
            activityRowCache = activityRowCache.filter { transcript.turns[Transcript.activityTurnID(for: $0.key)] != nil }
            if activityRowCache.count > Self.maxRowCacheEntries {
                activityRowCache.removeAll(keepingCapacity: true)
            }
        }
    }

    private func wrapRows(
        _ base: [ChatCollectionRow],
        transcript: Transcript,
        stepsByTurn: [String: [Entry]],
        latestActivityKeyByTurn: [String: String],
        live: Bool,
        replyFlow: ReplyFlow,
        outgoing: [ChatModel.Outgoing],
        canLoadOlder: Bool,
        olderStatus: ChatModel.Older,
        startingSince: Date?,
        away: Bool
    ) -> [ChatCollectionRow] {
        let tail = ChatView.streamingTailPlacement(
            in: base,
            transcript: transcript,
            stepsByTurn: stepsByTurn,
            latestActivityKeyByTurn: latestActivityKeyByTurn,
            live: live,
            replyFlow: replyFlow
        )
        if tail == nil && !canLoadOlder && outgoing.isEmpty && startingSince == nil {
            return base
        }
        var result: [ChatCollectionRow] = []
        result.reserveCapacity(base.count + outgoing.count + 3)
        if canLoadOlder {
            result.append(ChatView.earlierRow(status: olderStatus))
        }
        if let tail {
            result.append(contentsOf: base[...tail.insertAfterIndex])
            result.append(tail.row)
            let nextIndex = tail.insertAfterIndex + 1
            if nextIndex < base.count {
                result.append(contentsOf: base[nextIndex...])
            }
        } else {
            result.append(contentsOf: base)
        }
        for message in outgoing {
            result.append(ChatView.outgoingRow(message, away: away))
        }
        if let startingSince {
            result.append(ChatView.startingRow(since: startingSince))
        }
        return result
    }
}
