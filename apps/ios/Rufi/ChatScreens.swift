import SwiftUI

/// The chat with Rufi, as the Mac's draws it: the transcript, the stream
/// keeping it current, and the box. On its own page, or as a sheet over
/// another page, where a link closes it and Back opens it again.
struct ChatView: View {
    let shell: Shell
    let chat: ChatModel
    /// Shown as a sheet over a page.
    var sheet = false
    private nonisolated enum ScrollTarget: Hashable, Sendable {
        case line(Transcript.Line)
        case replyBlock(entryId: String, blockIndex: Int)
        case bottom
    }

    /// Flat row rendered inside `LazyVStack`: ordinary lines stay as `.line`,
    /// while completed replies containing top-level visuals expand into
    /// independent `.replyBlock` rows so tall replies recycle cleanly.
    nonisolated enum TranscriptRow: Identifiable, Hashable, Sendable {
        enum ID: Hashable, Sendable {
            case line(Transcript.Line)
            case replyBlock(entryId: String, blockIndex: Int)
        }

        case line(Transcript.Line)
        case replyBlock(entryId: String, blockIndex: Int, block: ReplyBlock)

        var id: ID {
            switch self {
            case let .line(line): .line(line)
            case let .replyBlock(entryId, blockIndex, _): .replyBlock(entryId: entryId, blockIndex: blockIndex)
            }
        }
    }

    @State private var position = ScrollPosition(idType: ScrollTarget.self)

    struct ScrollMetrics: Equatable {
        let contentHeight: CGFloat
        let visibleMinY: CGFloat
        let visibleHeight: CGFloat
        let visibleMaxY: CGFloat
        let contentOffsetY: CGFloat
        let topInset: CGFloat
        let bottomInset: CGFloat
        let topOffset: CGFloat

        var below: CGFloat { contentHeight - visibleMaxY }

        /// True when the viewport is scrolled below the end of the content into
        /// blank space (not merely because short content doesn't fill the screen).
        var isOverscrolledBelow: Bool {
            contentHeight > 0 && below < -2 && topOffset > max(0, contentHeight - visibleHeight) + 2
        }
    }

    enum KeyboardScrollDecision: Equatable {
        case none
        case unpin
        case scrollToBottom
        case shiftToY(CGFloat)
    }

    /// Identity and size of the bottommost transcript content, so only
    /// growth from the bottom triggers auto-scroll (never prepended history
    /// or a visual card resizing above).
    private struct BottomKey: Equatable {
        let lastLine: Transcript.Line?
        let lastLineLength: Int
        let outgoingIDs: [String]
        let starting: Bool
    }

    /// Non-observable tracker for per-frame scroll metrics so dragging never
    /// invalidates `ChatView.body`.
    private final class ScrollTracker {
        var below: CGFloat = 0
        var topOffset: CGFloat = 0
        var interactions = 0
    }

    /// The view follows the end as the chat grows: until the person
    /// scrolls up from it, and again when they come back to it or send.
    @State private var pinned = true
    /// The person is actively dragging or coasting through the transcript.
    @State private var userScrolling = false
    /// How far the end is below what shows, tracked without triggering body re-evals.
    @State private var scrollTracker = ScrollTracker()
    /// The bottommost content last seen.
    @State private var lastBottomKey: BottomKey?
    /// Armed only for the layout pass immediately following bottom growth.
    @State private var pendingBottomScroll = false
    @State private var pendingBottomScrollToken = 0
    /// A step opened: its details.
    @State private var opened: Step?
    /// A waiting message opened to edit: here, so it stays open if the
    /// list goes while its words aren't saved yet.
    @State private var editing: QueueItem?
    /// A message's quote opened: its card.
    @State private var quoted: Chip?
    /// ChatGPT device-code sign-in sheet.
    @State private var signingIn = false

    var body: some View {
        let transcript = chat.transcript
        let lines = transcript.lines()
        let rows = Self.transcriptRows(for: transcript, lines: lines)
        let outgoing = chat.outgoing
        let bottomKey = Self.bottomKey(
            transcript: transcript,
            lines: lines,
            outgoing: outgoing,
            starting: chat.clock?.key == "starting"
        )
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if transcript.before != nil, chat.status == .open, !shell.away { earlier }
                ForEach(rows) { row in
                    switch row {
                    case let .line(line):
                        LineView(line: line, shell: shell, chat: chat, sheet: sheet, open: { opened = $0 })
                            .id(ScrollTarget.line(line))
                    case let .replyBlock(entryId, blockIndex, block):
                        ReplyBlockRowView(entryId: entryId, block: block, chat: chat)
                            .id(
                                blockIndex == 0
                                    ? ScrollTarget.line(.entry(entryId))
                                    : ScrollTarget.replyBlock(entryId: entryId, blockIndex: blockIndex)
                            )
                    }
                }
                ForEach(outgoing) { message in
                    MessageBubble(text: message.text, chips: message.chips,
                                  caption: message.state == .pending && shell.away ? .pending : nil)
                        .equatable()
                }
                if chat.clock?.key == "starting" { ThinkingLine(since: chat.clock?.since ?? .now) }
                Color.clear.frame(height: 1).id(ScrollTarget.bottom)
            }
            .scrollTargetLayout()
            .padding(.horizontal, 16)
            .padding(.top, sheet ? 12 : 16)
            .padding(.bottom, 12)
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollPosition($position)
        .onAppear {
            if lastBottomKey == nil {
                lastBottomKey = bottomKey
            }
            if !lines.isEmpty, scrollTracker.interactions == 0 {
                scrollToBottom()
            }
        }
        .onChange(of: chat.status) { _, status in
            if status == .open, pinned, !userScrolling, scrollTracker.interactions == 0, !lines.isEmpty {
                scrollToBottom()
            }
        }
        .onChange(of: shell.composerFocused) { _, focused in
            if focused, pinned, !userScrolling {
                scrollToBottom()
            }
        }
        .onScrollGeometryChange(for: ScrollMetrics.self) {
            ScrollMetrics(
                contentHeight: $0.contentSize.height,
                visibleMinY: $0.visibleRect.minY,
                visibleHeight: $0.visibleRect.height,
                visibleMaxY: $0.visibleRect.maxY,
                contentOffsetY: $0.contentOffset.y,
                topInset: $0.contentInsets.top,
                bottomInset: $0.contentInsets.bottom,
                topOffset: $0.contentOffset.y + $0.contentInsets.top
            )
        } action: { was, now in
            scrollTracker.below = now.below
            scrollTracker.topOffset = now.topOffset
            let grew = now.contentHeight > was.contentHeight
            if userScrolling {
                if pinned { pinned = false }
                return
            }

            switch Self.keyboardScrollDecision(
                from: was,
                to: now,
                pinned: pinned,
                userScrolling: userScrolling,
                interactions: scrollTracker.interactions
            ) {
            case .scrollToBottom:
                scrollToBottom()
                return
            case let .shiftToY(targetY):
                scrollToY(targetY)
                return
            case .unpin:
                if pinned { pinned = false }
            case .none:
                break
            }

            guard grew else { return }
            let advanced = Self.bottomAdvanced(from: lastBottomKey, to: bottomKey)
            if advanced, lastBottomKey != bottomKey {
                lastBottomKey = bottomKey
            }
            if (advanced || pendingBottomScroll), pinned, !userScrolling {
                if pendingBottomScroll { pendingBottomScroll = false }
                scrollToBottom()
            }
        }
        .onScrollPhaseChange { _, phase in
            let scrolling = phase == .interacting || phase == .decelerating
            if userScrolling != scrolling { userScrolling = scrolling }
            if phase == .interacting {
                scrollTracker.interactions += 1
                if pinned { pinned = false }
                if pendingBottomScroll { pendingBottomScroll = false }
            } else if phase == .idle {
                let nextPinned = scrollTracker.below < 40
                if pinned != nextPinned { pinned = nextPinned }
            }
        }
        .onChange(of: bottomKey) { old, now in
            guard lastBottomKey != now else { return }
            let previous = lastBottomKey ?? old
            if Self.bottomAdvanced(from: previous, to: now), pinned, !userScrolling {
                armBottomScroll(for: now)
                scrollToBottom()
            } else {
                lastBottomKey = now
                if pendingBottomScroll { pendingBottomScroll = false }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .contentShape(Rectangle())
        .simultaneousGesture(
            TapGesture().onEnded {
                if shell.composerFocused {
                    shell.dismissKeyboard()
                }
            }
        )
        .overlay(alignment: .top) {
            if !sheet {
                TopBlurVeil(pageColor: shell.theme.page, topInset: shell.topInset)
            }
        }
        .overlay {
            switch chat.status {
            case .missing:
                ContentUnavailableView("There is no chat here.", systemImage: "bubble.left.and.exclamationmark.bubble.right")
            case .open where lines.isEmpty && outgoing.isEmpty && chat.clock == nil:
                VStack(spacing: 14) {
                    Image("Dog").resizable().scaledToFit().frame(width: 96).accessibilityLabel("Rufi")
                    Disclaimer()
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .padding(.horizontal, 28)
                }
            case .loading where lines.isEmpty && outgoing.isEmpty:
                if shell.away {
                    Image("Resting").resizable().scaledToFit().frame(width: 72).accessibilityLabel("Rufi, resting")
                } else {
                    ProgressView()
                }
            default:
                EmptyView()
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            let showTabBar = !sheet && !shell.composerFocused
            // Over the box: Rufi AI's agents at work, what waits, then the
            // pill while Rufi can't be reached. Progressive bottom blur softens
            // scrolling chat behind the composer and obscures content behind TabBar.
            VStack(spacing: 6) {
                AgentsAtWork(chat: chat)
                WaitingList(chat: chat, edit: { editing = $0 }, away: shell.away, signIn: { signingIn = true })
                ReachPill(shell: shell, syncing: chat.cached)
                // Rufi AI's open question takes the box's place.
                if let entry = chat.openQuestion, let card = entry.question {
                    QuestionPanelView(shell: shell, chat: chat, entry: entry, card: card,
                                      signIn: { signingIn = true }).id(entry.id)
                } else {
                    ChatBoxView(shell: shell, chat: chat, signIn: { signingIn = true })
                }
            }
            .padding(.top, 4)
            .padding(.bottom, showTabBar ? BottomTabBar.height : 0)
            .background(alignment: .bottom) {
                BottomBlurVeil(
                    pageColor: shell.theme.page,
                    indicator: shell.indicator,
                    mode: .chat(withTabBar: showTabBar)
                )
            }
        }
        .onChange(of: chat.sends) {
            pinned = true
            armBottomScroll(for: bottomKey)
            scrollToBottom()
        }
        .environment(\.openURL, OpenURLAction { url in
            switch ReplyLink.of(url, person: shell.pairing.person.id) {
            case .web: return .systemAction
            case let .page(path):
                Task { await shell.follow(path, fromSheet: sheet) }
                return .handled
            case .nothing: return .discarded
            }
        })
        .environment(\.openQuestion) { quoted = $0 }
        .sheet(isPresented: Binding { quoted != nil } set: { if !$0 { quoted = nil } }) {
            if let quoted { QuestionSheet(quote: quoted, chat: chat) }
        }
        .sheet(item: $opened) { StepDetails(step: $0, shell: shell) }
        .sheet(item: $editing) { EditWaiting(item: $0, chat: chat) }
        .sheet(item: Binding { chat.openAgent } set: { chat.openAgent = $0 }) {
            AgentSheet(open: $0, chat: chat, shell: shell)
        }
        .sheet(isPresented: $signingIn) {
            SignInSheet(shell: shell) {
                Task { await chat.readStatus(confirmed: ["codex"]) }
            }
        }
        .environment(chat)
        .background(shell.theme.page)
    }

    /// Above the oldest entry read: the page before it loads as it shows.
    private var earlier: some View {
        Group {
            switch chat.older {
            case .failed:
                HStack(spacing: 8) {
                    Text("Rufi couldn't load earlier messages.")
                    Button("Retry", systemImage: "arrow.clockwise") { Task { await loadEarlier() } }
                }
            default:
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("Loading earlier messages…")
                }
                .onAppear { Task { await loadEarlier() } }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity)
    }

    private func loadEarlier() async {
        let before = chat.transcript.lines()
        let anchor = Self.olderLoadAnchor(in: before)
        let sendsBefore = chat.sends
        let interactionsBefore = scrollTracker.interactions
        await chat.loadOlder()
        guard let anchor else { return }
        let after = chat.transcript.lines()
        guard Self.shouldRestoreOlderAnchor(
            before: before,
            after: after,
            anchor: anchor,
            pinned: pinned,
            userScrolling: userScrolling,
            sendsBefore: sendsBefore,
            sendsAfter: chat.sends,
            interactionsBefore: interactionsBefore,
            interactionsAfter: scrollTracker.interactions,
            topOffset: scrollTracker.topOffset
        ) else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            position.scrollTo(id: ScrollTarget.line(anchor), anchor: .top)
        }
    }

    private func scrollToBottom(animated: Bool = false) {
        if animated {
            position.scrollTo(id: ScrollTarget.bottom, anchor: .bottom)
        } else {
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                position.scrollTo(id: ScrollTarget.bottom, anchor: .bottom)
            }
        }
    }

    private func scrollToY(_ y: CGFloat) {
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            position.scrollTo(y: y)
        }
    }

    /// Decides how scroll position should respond to a non-user geometry change:
    /// - Viewport shrank from bottom (keyboard opened or composer expanded):
    ///   never unpin; keep pinned chats at the bottom, or shift unpinned history
    ///   up by the shrink delta so the keyboard doesn't cover what the user is reading.
    /// - Viewport grew from bottom (keyboard closed): never unpin; recover only if overscrolled.
    /// - Overscrolled past bottom or initial cold-open layout settle: re-anchor to bottom.
    /// - Upward scroll away from bottom (e.g., status-bar tap): unpin.
    static func keyboardScrollDecision(
        from was: ScrollMetrics,
        to now: ScrollMetrics,
        pinned: Bool,
        userScrolling: Bool,
        interactions: Int
    ) -> KeyboardScrollDecision {
        guard !userScrolling else { return .none }

        let viewportShrank = was.visibleHeight > 0
            && was.visibleHeight - now.visibleHeight > 1
            && abs(now.visibleMinY - was.visibleMinY) < 2
        if viewportShrank {
            if pinned {
                return .scrollToBottom
            }
            guard now.contentHeight > 0 else { return .none }
            let shrink = was.visibleHeight - now.visibleHeight
            let minOffsetY: CGFloat = 0
            let maxOffsetY = max(minOffsetY, now.contentHeight - now.visibleHeight)
            let targetY = min(maxOffsetY, max(minOffsetY, now.topOffset + shrink))
            return abs(targetY - now.topOffset) > 0.5 ? .shiftToY(targetY) : .none
        }

        let viewportGrew = was.visibleHeight > 0
            && now.visibleHeight - was.visibleHeight > 1
            && abs(now.visibleMinY - was.visibleMinY) < 2
        if viewportGrew {
            return now.isOverscrolledBelow ? .scrollToBottom : .none
        }

        if now.isOverscrolledBelow {
            return .scrollToBottom
        }

        let grew = now.contentHeight > was.contentHeight
        let scrolledUp = now.visibleMinY < was.visibleMinY - 1
        if scrolledUp, now.below >= 40 {
            return .unpin
        }

        if interactions == 0, pinned, now.contentHeight > 0, now.below > 2 {
            return .scrollToBottom
        }

        if !grew, now.below >= 40 {
            return .unpin
        }
        return .none
    }

    /// Expands completed replies into independent block rows (splitting visuals,
    /// tables, code blocks, and long prose chunks) while keeping streaming replies
    /// and ordinary lines unchanged.
    static func transcriptRows(for transcript: Transcript, lines: [Transcript.Line]) -> [TranscriptRow] {
        var rows: [TranscriptRow] = []
        rows.reserveCapacity(lines.count)
        for line in lines {
            if case let .entry(id) = line,
               let entry = transcript.entries[id],
               (entry.kind == "reply" || (entry.kind == "question" && entry.question == nil)),
               !transcript.streaming(entry) {
                let blocks = ReplySplit.blocks(of: entry.text)
                if !blocks.isEmpty {
                    for (index, block) in blocks.enumerated() {
                        rows.append(.replyBlock(entryId: id, blockIndex: index, block: block))
                    }
                    continue
                }
            }
            rows.append(.line(line))
        }
        return rows
    }

    /// Picks the first non-divider content line so prepending older same-day
    /// messages (which replaces the leading `.day` divider ID) preserves the anchor.
    static func olderLoadAnchor(in lines: [Transcript.Line]) -> Transcript.Line? {
        lines.first {
            if case .day = $0 { return false }
            return true
        }
    }

    /// Restores the pre-load anchor only when older lines were prepended above it
    /// and the reader stayed near the top without returning to bottom or sending.
    static func shouldRestoreOlderAnchor(
        before: [Transcript.Line],
        after: [Transcript.Line],
        anchor: Transcript.Line,
        pinned: Bool,
        userScrolling: Bool = false,
        sendsBefore: Int,
        sendsAfter: Int,
        interactionsBefore: Int = 0,
        interactionsAfter: Int = 0,
        topOffset: CGFloat
    ) -> Bool {
        guard !pinned, !userScrolling,
              sendsBefore == sendsAfter,
              interactionsBefore == interactionsAfter,
              topOffset <= 120
        else { return false }
        guard let oldIndex = before.firstIndex(of: anchor),
              let newIndex = after.firstIndex(of: anchor)
        else { return false }
        return newIndex > oldIndex
    }

    private func armBottomScroll(for key: BottomKey) {
        lastBottomKey = key
        pendingBottomScroll = true
        pendingBottomScrollToken += 1
        let token = pendingBottomScrollToken
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                if pendingBottomScrollToken == token {
                    pendingBottomScroll = false
                }
            }
        }
    }

    private static func bottomKey(
        transcript: Transcript,
        lines: [Transcript.Line],
        outgoing: [ChatModel.Outgoing],
        starting: Bool
    ) -> BottomKey {
        let lastLine = lines.last
        let lastLineLength: Int = switch lastLine {
        case let .entry(id):
            transcript.entries[id]?.text.count ?? 0
        case let .activity(id):
            transcript.steps(of: id).reduce(0) { $0 + 1 + $1.text.count }
        default:
            0
        }
        return BottomKey(
            lastLine: lastLine,
            lastLineLength: lastLineLength,
            outgoingIDs: outgoing.map(\.id),
            starting: starting
        )
    }

    private static func bottomAdvanced(from old: BottomKey?, to now: BottomKey) -> Bool {
        guard let old else { return false }
        return (now.lastLine != old.lastLine && now.lastLine != nil)
            || (now.lastLine == old.lastLine && now.lastLineLength > old.lastLineLength)
            || (now.outgoingIDs.last != old.outgoingIDs.last && !now.outgoingIDs.isEmpty)
            || (now.starting && !old.starting)
    }

}

/// Single-layer top blur + canvas fade strictly confined to the status bar /
/// Dynamic Island safe area (`0.0 pt` below `topInset`).
private struct TopBlurVeil: View {
    let pageColor: Color
    let topInset: CGFloat

    var body: some View {
        VStack(spacing: 0) {
            if topInset > 0 {
                Rectangle()
                    .fill(.ultraThinMaterial)
                    .overlay {
                        LinearGradient(
                            stops: [
                                .init(color: pageColor.opacity(0.84), location: 0),
                                .init(color: pageColor.opacity(0.45), location: 0.68),
                                .init(color: .clear, location: 1),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    }
                    .mask {
                        LinearGradient(
                            stops: [
                                .init(color: .black, location: 0),
                                .init(color: .black.opacity(0.88), location: 0.72),
                                .init(color: .clear, location: 1),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    }
                    .frame(height: max(0, topInset))
            }
            Spacer(minLength: 0)
        }
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }
}

/// One line of the transcript.
private struct LineView: View {
    let line: Transcript.Line
    let shell: Shell
    let chat: ChatModel
    let sheet: Bool
    let open: (Step) -> Void

    var body: some View {
        let transcript = chat.transcript
        let live = chat.status == .open && !shell.away
        switch line {
        case let .day(id):
            if let entry = transcript.entries[id] { DayLine(words: Words.dayLine(entry.createdAt)).equatable() }
        case let .model(id):
            if let turn = transcript.turns[id] { QuietLine(words: Words.modelChanged(turn)).equatable() }
        case .compacting:
            QuietLine(words: "Compacting chat history…").equatable()
        case .compacted:
            QuietLine(words: "Chat history compacted").equatable()
        case let .entry(id):
            if let entry = transcript.entries[id] {
                EntryView(entry: entry, shell: shell, chat: chat, live: live, sheet: sheet, open: open)
            }
        case let .activity(id):
            if let turn = transcript.turns[id] {
                ActivityView(turn: turn, steps: transcript.steps(of: id), running: live && turn.running,
                             since: chat.clock?.key == id ? chat.clock?.since : nil,
                             shown: chat.activity, open: open)
            }
        case let .ending(id):
            if let turn = transcript.turns[id] {
                Text(Words.ending(turn)).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }
}

/// One entry, by its kind.
private struct EntryView: View {
    let entry: Entry
    let shell: Shell
    let chat: ChatModel
    let live: Bool
    /// Shown as a sheet over a page: Open goes as a reply's links do.
    let sheet: Bool
    let open: (Step) -> Void

    var body: some View {
        switch entry.kind {
        case "message", "steer":
            MessageBubble(text: entry.text, chips: entry.refs ?? [], caption: nil).equatable()
        case "receipt":
            ReceiptView(text: entry.text)
        case "event":
            RufiLine(symbol: "bell", text: entry.text) {
                if let link = entry.link {
                    if link.action == "retry" {
                        Button("Retry", systemImage: "arrow.clockwise") {
                            Task { await shell.ask([Chip(type: "document", id: link.document, readAgain: true, label: "")]) }
                        }
                    } else {
                        Button("Open", systemImage: "arrow.up.right") {
                            Task { await shell.follow(shell.path("documents/\(link.document)"), fromSheet: sheet) }
                        }
                    }
                }
            }
        case "brief":
            RufiLine(symbol: "doc.text", text: entry.text) {
                Button("Open", systemImage: "arrow.up.right") {
                    Task { await shell.follow(shell.path("briefs/\(entry.id)"), fromSheet: sheet) }
                }
                .accessibilityLabel("Open \(entry.text)")
            }
        case "agent":
            AgentBubble(entry: entry, chat: chat)
        case "reply":
            ReplyView(entry: entry, streaming: chat.transcript.streaming(entry), animate: live, chat: chat)
        case "question":
            // The open card is the question panel; a quote opens any. A card
            // of a kind the iPhone doesn't draw shows its words.
            if entry.question == nil {
                ReplyView(entry: entry, streaming: false, chat: chat)
            }
        default:
            // A picture the AI made: its file is on the Mac only.
            if !(entry.activity == "picture" && entry.status == "done" && entry.detail != nil) {
                StepView(step: Step(entry), open: open)
            }
        }
    }
}

/// The person's message: their words as written, its chips above them.
struct MessageBubble: View, Equatable {
    enum Caption: Equatable {
        case pending
    }

    let text: String
    let chips: [Chip]
    let caption: Caption?
    @Environment(Theme.self) private var theme

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text && lhs.chips == rhs.chips && lhs.caption == rhs.caption
    }

    var body: some View {
        // An answer to a question card starts with the card's quote.
        let quotes = chips.filter { $0.ref.type == "question" }
        let added = chips.filter { $0.ref.type != "question" }
        VStack(alignment: .trailing, spacing: 4) {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(quotes.indices, id: \.self) { QuestionQuote(chip: quotes[$0]) }
                if !added.isEmpty {
                    FlowChips(chips: added)
                }
                if !text.isEmpty { Text(text).textSelection(.enabled) }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(theme.accentSoft, in: .rect(cornerRadius: 16))
            switch caption {
            case .pending: Label("Pending", systemImage: "clock").font(.caption).foregroundStyle(.secondary)
            case nil: EmptyView()
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
    }
}

/// A message's chips, as many to a line as fit.
private struct FlowChips: View {
    let chips: [Chip]

    var body: some View {
        // Wraps like words: one HStack per line would need measuring.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { ForEach(chips.indices, id: \.self) { ChipLabel(chip: chips[$0]) } }
            VStack(alignment: .leading, spacing: 6) { ForEach(chips.indices, id: \.self) { ChipLabel(chip: chips[$0]) } }
        }
    }
}

/// A chip: what it points at, its name, and when its document is gone.
struct ChipLabel: View {
    let chip: Chip

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: Self.symbol(chip.ref.type)).font(.footnote).foregroundStyle(.secondary)
            Text(chip.label.isEmpty ? "Adding…" : chip.label).font(.footnote).lineLimit(1)
                .frame(maxWidth: 220, alignment: .leading).fixedSize(horizontal: true, vertical: false)
            if chip.deleted == true {
                Text("· document deleted").font(.footnote).foregroundStyle(.secondary)
            } else if chip.ref.readAgain == true {
                Text("· read again").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(Color(.tertiarySystemFill), in: .rect(cornerRadius: 8))
        .opacity(chip.deleted == true ? 0.6 : 1)
    }

    static func symbol(_ type: String) -> String {
        switch type {
        case "document": "doc.text"
        case "draft_item": "flask"
        case "record": "waveform.path.ecg"
        case "question": "questionmark.bubble"
        default: "tablecells"
        }
    }
}

/// What Rufi saved, as it says it: a long list folds under its first line.
private struct ReceiptView: View {
    let text: String
    @State private var unfolded = false
    @Environment(Theme.self) private var theme

    var body: some View {
        let parts = text.components(separatedBy: "\n\n")
        let head = parts.first ?? ""
        let list = parts.dropFirst().joined(separator: "\n\n")
        let long = list.split(separator: "\n").count > 5
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "checkmark").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 4) {
                RufiMarkdown(text: long ? head : text)
                if long {
                    Button(head.firstMatch(of: /^\*\*(Set aside|Dismissed)\*\*/) != nil ? "Show the items" : "Show what was saved",
                           systemImage: unfolded ? "chevron.down" : "chevron.right") { unfolded.toggle() }
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    if unfolded { RufiMarkdown(text: list) }
                }
            }
        }
        // Rufi's own lines: their names aren't links.
        .environment(\.openURL, OpenURLAction { _ in .discarded })
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.side, in: .rect(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color(.separator), lineWidth: 0.5) }
    }
}

/// Rufi's own line, an event's or a visit brief's: never the person's words.
private struct RufiLine<Action: View>: View {
    let symbol: String
    let text: String
    @ViewBuilder let action: Action
    @Environment(Theme.self) private var theme

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text("Rufi").font(.caption).foregroundStyle(.secondary)
                Text(text)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            action.buttonStyle(.bordered).controlSize(.small)
        }
        .padding(12)
        .background(theme.side, in: .rect(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color(.separator), lineWidth: 0.5) }
    }
}

/// A message to Rufi AI from an agent it started, where Rufi AI took it:
/// under the agent's name, which opens its sheet. Its words as Markdown
/// without links; a long one shows a few lines first.
private struct AgentBubble: View {
    let entry: Entry
    let chat: ChatModel
    @Environment(Theme.self) private var theme
    @State private var all = false
    @State private var height: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var few: CGFloat = 92

    var body: some View {
        let title = entry.from?.title ?? ""
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if let agent = entry.agent { chat.openAgent = .init(id: agent, title: title) }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "cpu").accessibilityHidden(true)
                    Text(title).fontWeight(.medium).foregroundStyle(theme.ink)
                    if let about = entry.from?.about, about == "stopped" || about == "failed" { Text("· \(about)") }
                    if entry.from?.about == "signed_out" { Text("· signed out") }
                }
                .padding(.vertical, 4)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(.secondary)
            // Over the words: their text selection reaches up into this line.
            .zIndex(1)
            if !entry.text.isEmpty {
                RufiMarkdown(text: entry.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                    .frame(maxHeight: all ? nil : few, alignment: .top)
                    .clipped()
                if height > few + 1 {
                    Button(all ? "Show less" : "Show all", systemImage: "chevron.down") { all.toggle() }
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .buttonStyle(.plain)
                }
            }
        }
        .environment(\.openURL, OpenURLAction { _ in .discarded })
        .padding(12)
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Color(.separator), lineWidth: 0.5) }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
    }
}

/// A day's line: "Today", "Thu 8 Oct".
private struct DayLine: View, Equatable {
    let words: String

    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Color(.separator)).frame(height: 0.5)
            Text(words).font(.caption).foregroundStyle(.secondary).fixedSize()
            Rectangle().fill(Color(.separator)).frame(height: 0.5)
        }
    }
}

struct QuietLine: View, Equatable {
    let words: String

    var body: some View {
        Text(words).font(.caption).italic().foregroundStyle(.secondary).frame(maxWidth: .infinity)
    }
}

/// The dog thinking, and for how long: "Thinking · 0:12".
struct ThinkingLine: View {
    let since: Date

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            HStack(spacing: 8) {
                Image("Dog").resizable().scaledToFit().frame(width: 20, height: 20)
                let seconds = context.date.timeIntervalSince(since)
                Text(seconds >= 1 ? "Thinking · \(Words.clock(seconds))" : "Thinking")
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
    }
}

/// A reply's Activity: its thinking, notes and steps, folded as the Mac's
/// setting says (open while it works, unless hidden), or as tapped until
/// the reply ends.
private struct ActivityView: View {
    let turn: Turn
    let steps: [Entry]
    let running: Bool
    /// When its working clock started, when it is the one working.
    let since: Date?
    /// The Mac's setting: working, shown or hidden.
    let shown: String
    let open: (Step) -> Void
    /// Tapped, while the reply ran as it does now.
    @State private var tapped: (running: Bool, open: Bool)?

    var body: some View {
        let unfolded = tapped.flatMap { $0.running == running ? $0.open : nil }
            ?? (running ? shown != "hidden" : shown == "shown")
        if running, steps.isEmpty {
            ThinkingLine(since: since ?? Words.instant(turn.startedAt) ?? .now)
        } else if steps.isEmpty {
            if turn.stepsGone == true {
                Text("Activity is gone with the AI's working state.").font(.subheadline).foregroundStyle(.secondary)
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    tapped = (running, !unfolded)
                } label: {
                    if running {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            header(unfolded: unfolded, now: context.date)
                        }
                    } else {
                        header(unfolded: unfolded, now: .now)
                    }
                }
                .buttonStyle(.plain)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                if unfolded {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(steps) { StepView(step: Step($0), open: open) }
                    }
                    .padding(.leading, 12)
                }
            }
        }
    }

    private func header(unfolded: Bool, now: Date) -> some View {
        HStack(spacing: 8) {
            if running {
                Image("Dog").resizable().scaledToFit().frame(width: 20, height: 20)
            } else {
                Image(systemName: "chevron.right").rotationEffect(.degrees(unfolded ? 90 : 0))
                    .font(.caption.weight(.semibold))
            }
            Text(label(running: running, open: unfolded, now: now)).lineLimit(1)
            if running, !unfolded, let newest = steps.last {
                Text(newest.kind == "reasoning" ? Words.heading(newest.text) : Words.friendlyStep(newest))
                    .lineLimit(1).truncationMode(.tail)
                    .font(.subheadline)
            }
        }
    }

    private func label(running: Bool, open: Bool, now: Date) -> String {
        guard running else { return Words.activity(turn, steps: steps) }
        let start = since ?? Words.instant(turn.startedAt) ?? now
        return [open ? "Activity · working" : "Working", Words.steps(steps.count), Words.clock(now.timeIntervalSince(start))]
            .joined(separator: " · ")
    }
}

/// A step of an Activity, the chat's or an agent's, and where its details
/// are read when it opens.
struct Step: Identifiable, Equatable {
    let id: String
    /// activity or reasoning.
    let kind: String
    let text: String
    let activity: String?
    let detail: String?
    let status: String?
    let updatedAt: String
    /// The sub-agent this step started.
    let agent: String?
    let path: String
    let query: [String: String]
}

extension Step {
    init(_ entry: Entry) {
        self.init(id: entry.id, kind: entry.kind, text: entry.text, activity: entry.activity, detail: entry.detail,
                  status: entry.status, updatedAt: entry.updatedAt, agent: entry.agent,
                  path: "chat/entries/\(entry.id)", query: [:])
    }

    init(_ line: AgentLog.Line, of agent: String) {
        self.init(id: line.id, kind: line.kind, text: line.text, activity: line.activity, detail: line.detail,
                  status: line.status, updatedAt: line.updatedAt, agent: line.agent,
                  path: "chat/agents/step", query: ["agent": agent, "step": line.id])
    }
}

/// One step: the AI's thinking (its heading, which opens all of it), its
/// note, a helper it started, or what it did, which opens its details.
struct StepView: View {
    let step: Step
    let open: (Step) -> Void

    var body: some View {
        if let agent = step.agent {
            SubAgentLine(id: agent, reported: step.text, open: open).font(.subheadline)
        } else if step.kind == "reasoning" {
            // On a phone, all of it opens in a sheet, as an agent does,
            // rather than below its line.
            Button { open(step) } label: {
                HStack(spacing: 6) {
                    if step.status == "running" { ProgressView().controlSize(.mini) } else { Image(systemName: "brain") }
                    Text(Words.heading(step.text)).lineLimit(1)
                    Image(systemName: "chevron.right").font(.caption2)
                }
            }
            .buttonStyle(.plain)
            .font(.subheadline)
            .foregroundStyle(.secondary)
        } else if step.activity == "note" {
            RufiMarkdown(text: step.text, muted: true).padding(.leading, 19)
        } else {
            Button { open(step) } label: {
                HStack(spacing: 6) {
                    StatusSign(status: step.status)
                    Text(Words.friendlyStep(step)).lineLimit(1).truncationMode(.tail).font(.subheadline)
                }
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(step.status ?? "done"): \(Words.friendlyStep(step))")
        }
    }
}

/// The AI's thinking opened: all of its words, in the sheet an agent opens
/// in, kept current while the AI still thinks: Rufi AI's from the chat, an
/// agent's from its Activity as the agent's sheet reads it again.
private struct ThinkingSheet: View {
    let step: Step
    @Environment(ChatModel.self) private var chat

    var body: some View {
        let text = step.query["agent"].flatMap { agent in chat.logs[agent]?.lines.first { $0.id == step.id }?.text }
            ?? chat.transcript.entries[step.id]?.text ?? step.text
        ChatSheet(title: Words.heading(text)) {
            RufiMarkdown(text: text, muted: true)
        }
    }
}

/// A step's details, as the agent gave them, read when opened, in the sheet
/// an agent opens in; the AI's thinking opens as all of its words.
struct StepDetails: View {
    let step: Step
    let shell: Shell
    @State private var details: Any??
    @State private var problem: String?

    var body: some View {
        if step.kind == "reasoning" {
            ThinkingSheet(step: step)
        } else {
            detailSheet
        }
    }

    private var detailSheet: some View {
        ChatSheet(title: Words.step(step.text, step.detail)) {
            VStack(alignment: .leading, spacing: 14) {
                if let details {
                    if let item = details as? [String: Any] {
                        ForEach(Self.blocks(item), id: \.label) { DetailBlock(label: $0.label, text: $0.text) }
                        if let facts = Self.facts(item) { Text(facts).font(.footnote).foregroundStyle(.secondary) }
                    } else {
                        Text("Rufi kept no details for this step.").foregroundStyle(.secondary)
                    }
                } else if let problem {
                    HStack {
                        Text(problem)
                        Button("Retry", systemImage: "arrow.clockwise") { Task { await read() } }
                    }
                    .foregroundStyle(.secondary)
                } else {
                    ProgressView("Loading…").frame(maxWidth: .infinity)
                }
            }
            .task(id: step.updatedAt) { await read() }
        }
    }

    private func read() async {
        problem = nil
        struct Answer: Decodable { let details: JSON }
        do {
            let answer: Answer = try await shell.read(step.path, query: step.query)
            details = .some(answer.details.any)
        } catch {
            problem = error.shown ?? "Can't reach Rufi"
        }
    }

    /// The blocks a step's details show, as the Mac's do.
    static func blocks(_ item: [String: Any]) -> [(label: String, text: String)] {
        switch item["type"] as? String {
        case "commandExecution":
            return [("Command", item["command"] as? String ?? ""), ("Output", item["aggregatedOutput"] as? String ?? "")]
                .filter { !$0.1.isEmpty }
        case "mcpToolCall":
            let parts = ((item["result"] as? [String: Any])?["content"] as? [[String: Any]] ?? [])
                .filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }
            return [("Arguments", pretty(item["arguments"])), ("Result", parts.joined(separator: "\n\n")),
                    ("Error", (item["error"] as? [String: Any])?["message"] as? String ?? "")]
                .filter { !$0.1.isEmpty }
        default:
            return [("As the agent reported it", pretty(item))]
        }
    }

    /// A command's folder, exit code and time; a tool's time.
    static func facts(_ item: [String: Any]) -> String? {
        let took = (item["durationMs"] as? NSNumber).map { "Took \(Words.took($0.doubleValue / 1000))" }
        let facts: [String?] = switch item["type"] as? String {
        case "commandExecution":
            [(item["cwd"] as? String).map { "Folder: \($0)" }, (item["exitCode"] as? NSNumber).map { "Exit code: \($0)" }, took]
        case "mcpToolCall": [took]
        default: []
        }
        let shown = facts.compactMap { $0 }
        return shown.isEmpty ? nil : shown.joined(separator: " · ")
    }

    private static func pretty(_ value: Any?) -> String {
        guard let value, JSONSerialization.isValidJSONObject(value) || value is String || value is NSNumber else { return "" }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed])
        else { return "" }
        return String(decoding: data, as: UTF8.self)
    }
}

/// A block of a step's details: a label, and the text in a box; a long one
/// shows its first 12 lines until Show all.
private struct DetailBlock: View {
    let label: String
    let text: String
    @State private var all = false

    var body: some View {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption.weight(.medium))
            ScrollView(.horizontal) {
                Text(all || lines.count <= 12 ? text : lines.prefix(12).joined(separator: "\n"))
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .padding(8)
            }
            // Apart from the sheet's own background, light and dark, as a
            // system sheet's code is.
            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 8))
            if lines.count > 12 {
                Button(all ? "Show less" : "Show all \(lines.count) lines") { all.toggle() }.font(.caption)
            }
        }
    }
}

/// JSON as it came, for a step's details: the agent's own shape.
nonisolated enum JSON: Decodable, Sendable {
    case null, bool(Bool), number(Double), string(String), array([JSON]), object([String: JSON])

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let array = try? value.decode([JSON].self) { self = .array(array) }
        else { self = .object(try value.decode([String: JSON].self)) }
    }

    /// As JSONSerialization gives it; none for null.
    var any: Any? {
        switch self {
        case .null: nil
        case let .bool(value): value
        case let .number(value): NSNumber(value: value)
        case let .string(value): value
        case let .array(values): values.map { $0.any ?? NSNull() }
        case let .object(values): values.mapValues { $0.any ?? NSNull() }
        }
    }
}
