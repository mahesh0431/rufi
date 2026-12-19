import SwiftUI

/// The chat with Rufi, as the Mac's draws it: the transcript, the stream
/// keeping it current, and the box. On its own page, or as a sheet over
/// another page, where a link closes it and Back opens it again.
struct ChatView: View {
    let shell: Shell
    let chat: ChatModel
    /// Shown as a sheet over a page.
    var sheet = false

    /// Flat row rendered inside the upright `UICollectionView` transcript: ordinary
    /// lines stay as `.line`, while completed and paragraph-streamed replies expand
    /// into independent `.replyBlock` rows (plus a fixed-height placeholder while a
    /// `rufi-visual` fence is still open) so prose, tables, code blocks, and live
    /// visuals recycle cleanly.
    nonisolated enum TranscriptRow: Identifiable, Hashable, Sendable {
        enum ID: Hashable, Sendable {
            case line(Transcript.Line)
            case replyBlock(entryId: String, blockIndex: Int)
            case streamingVisualPlaceholder(entryId: String)
        }

        case line(Transcript.Line)
        case replyBlock(entryId: String, blockIndex: Int, block: ReplyBlock)
        case streamingVisualPlaceholder(entryId: String)

        var id: ID {
            switch self {
            case let .line(line): .line(line)
            case let .replyBlock(entryId, blockIndex, _): .replyBlock(entryId: entryId, blockIndex: blockIndex)
            case let .streamingVisualPlaceholder(entryId): .streamingVisualPlaceholder(entryId: entryId)
            }
        }
    }

    private struct ExpandedVisualItem: Identifiable {
        let id = UUID()
        let html: String
    }

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 17

    /// Measured safe area insets (top status bar + bottom composer/tab bar/keyboard).
    @State private var scrollInsets = EdgeInsets()
    /// A step opened: its details.
    @State private var opened: Step?
    /// A waiting message opened to edit: here, so it stays open if the
    /// list goes while its words aren't saved yet.
    @State private var editing: QueueItem?
    /// A message's quote opened: its card.
    @State private var quoted: Chip?
    /// ChatGPT device-code sign-in sheet.
    @State private var signingIn = false
    /// Expanded live interactive visual sheet.
    @State private var expandedVisual: ExpandedVisualItem?
    /// Per-turn Activity expand/collapse overrides, keyed by turn ID, matching
    /// running state so an override resets automatically when a turn finishes.
    @State private var activityToggles: [String: (running: Bool, open: Bool)] = [:]

    @Environment(\.chatKeyboardRaised) private var keyboardRaised

    var body: some View {
        let transcript = chat.transcript
        let projection = chat.projection()
        let lines = projection.lines
        let stepsByTurn = projection.stepsByTurn
        let outgoing = chat.outgoing
        let canLoadOlder = transcript.before != nil && chat.status == .open && !shell.away
        let live = chat.status == .open && !shell.away
        let collectionRows = chat.collectionRows(
            projection: projection,
            outgoing: outgoing,
            canLoadOlder: canLoadOlder,
            olderStatus: chat.older,
            startingSince: chat.clock?.key == "starting" ? (chat.clock?.since ?? .now) : nil,
            away: shell.away,
            live: live,
            activitySetting: chat.activity,
            activityToggles: activityToggles,
            clockKey: chat.clock?.key,
            clockSince: chat.clock?.since,
            replyFlow: chat.replyFlow
        )
        let bottomKey = Self.bottomKey(
            transcript: transcript,
            lines: lines,
            stepsByTurn: stepsByTurn,
            outgoing: outgoing,
            starting: chat.clock?.key == "starting",
            live: live,
            replyFlow: chat.replyFlow
        )
        let topInset = sheet ? scrollInsets.top : max(shell.topInset, scrollInsets.top)

        // Keep the tab bar in layout under the keyboard. Toggling its
        // visibility restores its inset a second time during dismissal.
        ZStack {
            ChatCollectionView(
                shell: shell,
                chat: chat,
                sheet: sheet,
                rows: collectionRows,
                bottomKey: bottomKey,
                sends: chat.sends,
                composerMessageID: chat.composerMessageID,
                canLoadOlder: canLoadOlder,
                topInset: topInset,
                bottomInset: scrollInsets.bottom,
                dark: colorScheme == .dark,
                fontSize: fontSize,
                contentSizeCategory: UIContentSizeCategory(dynamicTypeSize),
                onOpenStep: { step in
                    opened = chat.transcript.entries[step.id].map(Step.init) ?? step
                },
                onOpenQuestion: { quoted = $0 },
                onExpandVisual: { expandedVisual = ExpandedVisualItem(html: $0) },
                onOpenVisual: openFromVisual,
                onAskVisual: askFromVisual,
                activityToggles: activityToggles,
                onToggleActivity: { turnId, running, open in
                    activityToggles[turnId] = (running: running, open: open)
                }
            )
            .ignoresSafeArea()

            Color.clear
                .allowsHitTesting(false)
                .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { insets in
                    if scrollInsets != insets {
                        scrollInsets = insets
                    }
                }
        }
        .overlay(alignment: .top) {
            if !sheet {
                TopBlurVeil(pageColor: shell.theme.page, topInset: topInset)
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
            let showTabBar = !sheet && !keyboardRaised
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
                    ChatBoxView(shell: shell, chat: chat, keyboardRaised: keyboardRaised, signIn: { signingIn = true })
                }
            }
            .padding(.top, 4)
            .background(alignment: .bottom) {
                ComposerBlur(pageColor: shell.theme.page, withTabBar: showTabBar)
            }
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
        .environment(\.visualOpen, openFromVisual)
        .environment(\.visualAsk, askFromVisual)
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
        .sheet(item: $expandedVisual) { item in
            ExpandedVisualSheet(
                html: item.html,
                pages: chat.pages,
                onOpen: openFromVisual,
                onAsk: askFromVisual
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .onChange(of: chat.status) { _, next in
            if next == .missing {
                expandedVisual = nil
                activityToggles = [:]
            }
        }
        .environment(chat)
        .background(shell.theme.page)
    }

    private func openFromVisual(_ rawURL: String) {
        guard let path = VisualAction.openPath(for: rawURL, person: shell.pairing.person.id) else { return }
        expandedVisual = nil
        Task { await shell.follow(path, fromSheet: sheet) }
    }

    private func askFromVisual(_ rawPrompt: String) {
        guard chat.askFromVisual(rawPrompt) else { return }
        expandedVisual = nil
    }

    /// Expands completed replies and paragraph-streamed (or cached) replies into
    /// independent block rows (splitting visuals, tables, code blocks, and prose
    /// chunks) while keeping live `.words` streaming replies, link-reference
    /// fallbacks, and ordinary lines as `.line`.
    static func transcriptRows(
        for transcript: Transcript,
        lines: [Transcript.Line],
        live: Bool = true,
        replyFlow: ReplyFlow = .paragraphs
    ) -> [TranscriptRow] {
        var rows: [TranscriptRow] = []
        rows.reserveCapacity(lines.count)
        for line in lines {
            if case let .entry(id) = line,
               let entry = transcript.entries[id],
               (entry.kind == "reply" || (entry.kind == "question" && entry.question == nil)) {
                let isStreaming = entry.kind == "reply" && transcript.streaming(entry)
                if !isStreaming {
                    let blocks = ReplySplit.blocks(of: entry.text)
                    if !blocks.isEmpty {
                        for (index, block) in blocks.enumerated() {
                            rows.append(.replyBlock(entryId: id, blockIndex: index, block: block))
                        }
                        continue
                    }
                } else {
                    if live && replyFlow == .whole {
                        continue
                    }
                    if (!live || replyFlow == .paragraphs),
                       !ReplySplit.hasLinkReferenceDefinition(outsideFencesIn: entry.text) {
                        let openVisual = ReplyFlow.hasOpenVisualFence(in: entry.text)
                        let visibleText = (!live && !openVisual)
                            ? entry.text
                            : ReplyFlow.finishedBlocks(entry.text)
                        let blocks = ReplySplit.blocks(of: visibleText)
                        for (index, block) in blocks.enumerated() {
                            rows.append(.replyBlock(entryId: id, blockIndex: index, block: block))
                        }
                        if openVisual {
                            rows.append(.streamingVisualPlaceholder(entryId: id))
                        }
                        continue
                    }
                }
            }
            rows.append(.line(line))
        }
        return rows
    }

    /// Builds flat `ChatCollectionRow` models with stable content signatures so
    /// unchanged cells skip re-measurement and UIKit updates during streaming.
    static func collectionRows(
        transcript: Transcript,
        lines: [Transcript.Line],
        stepsByTurn: [String: [Entry]]? = nil,
        latestActivityKeyByTurn: [String: String]? = nil,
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
        let groupedSteps = stepsByTurn ?? transcript.stepsByTurn()
        let latestKeys: [String: String]
        if let latestActivityKeyByTurn {
            latestKeys = latestActivityKeyByTurn
        } else {
            var derived: [String: String] = [:]
            for line in lines {
                if case let .activity(activityKey) = line {
                    derived[Transcript.activityTurnID(for: activityKey)] = activityKey
                }
            }
            latestKeys = derived
        }
        var result: [ChatCollectionRow] = []
        result.reserveCapacity(lines.count + outgoing.count + 2)

        if canLoadOlder {
            result.append(earlierRow(status: olderStatus))
        }

        var baseRows: [ChatCollectionRow] = []
        baseRows.reserveCapacity(lines.count)
        for line in lines {
            baseRows.append(contentsOf: rows(
                forLine: line,
                transcript: transcript,
                stepsByTurn: groupedSteps,
                latestActivityKeyByTurn: latestKeys,
                live: live,
                activitySetting: activitySetting,
                activityToggles: activityToggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: replyFlow
            ))
        }

        if let tail = streamingTailPlacement(
            in: baseRows,
            transcript: transcript,
            stepsByTurn: groupedSteps,
            latestActivityKeyByTurn: latestKeys,
            live: live,
            replyFlow: replyFlow
        ) {
            baseRows.insert(tail.row, at: tail.insertAfterIndex + 1)
        }

        result.append(contentsOf: baseRows)

        for message in outgoing {
            result.append(outgoingRow(message, away: away))
        }

        if let startingSince {
            result.append(startingRow(since: startingSince))
        }

        return result
    }

    static func earlierRow(status: ChatModel.Older) -> ChatCollectionRow {
        var hasher = Hasher()
        hasher.combine(status)
        return ChatCollectionRow(id: .earlier, signature: hasher.finalize(), payload: .earlier(status))
    }

    static func outgoingRow(_ message: ChatModel.Outgoing, away: Bool) -> ChatCollectionRow {
        var hasher = Hasher()
        hasher.combine(message.text)
        hasher.combine(message.state)
        hasher.combine(away)
        for chip in message.chips {
            hasher.combine(chip.ref)
            hasher.combine(chip.label)
            hasher.combine(chip.deleted)
        }
        let isPlain = message.chips.isEmpty
            && !(message.state == .pending && away)
            && !message.text.isEmpty
        return ChatCollectionRow(
            id: .outgoing(message.id),
            signature: hasher.finalize(),
            payload: isPlain ? .plainMessageBubble(text: message.text) : .outgoing(message, away: away)
        )
    }

    static func startingRow(since: Date) -> ChatCollectionRow {
        var hasher = Hasher()
        hasher.combine(since.timeIntervalSinceReferenceDate)
        return ChatCollectionRow(id: .starting, signature: hasher.finalize(), payload: .starting(since))
    }

    static func streamingTailRow(turnId: String, label: String) -> ChatCollectionRow {
        var hasher = Hasher()
        hasher.combine(ChatCollectionRow.ID.streamingTail(turnId: turnId))
        hasher.combine(label)
        return ChatCollectionRow(
            id: .streamingTail(turnId: turnId),
            signature: hasher.finalize(),
            payload: .streamingTail(label: label)
        )
    }

    static func streamingTailLabel(steps: [Entry], lastVisibleReply: Entry) -> String {
        let nonReplySteps = steps.filter { $0.kind != "reply" }
        let activeStep: Entry?
        if let runningStep = nonReplySteps.last(where: { $0.status == "running" }) {
            activeStep = runningStep
        } else if let latestStep = nonReplySteps.last,
                  isChronologicallyAfter(latestStep, lastVisibleReply) {
            activeStep = latestStep
        } else {
            activeStep = nil
        }
        guard let activeStep else {
            return "Writing…"
        }
        let raw = activeStep.kind == "reasoning"
            ? Words.heading(activeStep.text)
            : Words.friendlyStep(activeStep)
        let summary = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return summary.isEmpty ? "Working…" : "Working · \(summary)"
    }

    private static func isChronologicallyAfter(_ a: Entry, _ b: Entry) -> Bool {
        if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
        return a.seq > b.seq
    }

    private static func isVisibleFallbackReply(
        _ entry: Entry,
        transcript: Transcript,
        replyFlow: ReplyFlow
    ) -> Bool {
        if transcript.streaming(entry) {
            switch replyFlow {
            case .whole:
                return false
            case .paragraphs:
                return !ReplyFlow.finishedBlocks(entry.text).isEmpty
            case .words:
                return ReplyFlow.wordsEnd(entry.text, upTo: entry.text.utf16.count) > 0
            }
        }
        return !entry.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func streamingTailPlacement(
        in baseRows: [ChatCollectionRow],
        transcript: Transcript,
        stepsByTurn: [String: [Entry]],
        latestActivityKeyByTurn: [String: String] = [:],
        live: Bool,
        replyFlow: ReplyFlow
    ) -> (insertAfterIndex: Int, row: ChatCollectionRow)? {
        guard live, let runningTurn = transcript.running else { return nil }
        let turnId = runningTurn.id
        var lastTurnRowIndex: Int?
        var lastVisibleReply: Entry?
        var detectedLatestActivityKey = latestActivityKeyByTurn[turnId]

        for (index, row) in baseRows.enumerated() {
            let rowTurnId: String?
            var visibleReplyEntry: Entry?

            switch row.id {
            case let .replyBlock(entryId, _):
                if let entry = transcript.entries[entryId] {
                    rowTurnId = entry.turnId
                    if entry.turnId == turnId {
                        visibleReplyEntry = entry
                    }
                } else {
                    rowTurnId = nil
                }
            case let .streamingVisualPlaceholder(entryId):
                if let entry = transcript.entries[entryId] {
                    rowTurnId = entry.turnId
                    if entry.turnId == turnId {
                        visibleReplyEntry = entry
                    }
                } else {
                    rowTurnId = nil
                }
            case let .line(line):
                switch line {
                case let .entry(entryId):
                    if let entry = transcript.entries[entryId] {
                        rowTurnId = entry.turnId
                        if entry.turnId == turnId {
                            if entry.kind == "steer" || (entry.kind == "message" && lastTurnRowIndex != nil) {
                                // New segment started by a mid-turn steer: only inspect visible replies after it.
                                lastVisibleReply = nil
                            } else if entry.kind == "reply",
                                      isVisibleFallbackReply(entry, transcript: transcript, replyFlow: replyFlow) {
                                visibleReplyEntry = entry
                            }
                        }
                    } else {
                        rowTurnId = nil
                    }
                case let .activity(activityKey):
                    let actTurnId = Transcript.activityTurnID(for: activityKey)
                    rowTurnId = actTurnId
                    if actTurnId == turnId, latestActivityKeyByTurn[turnId] == nil {
                        detectedLatestActivityKey = activityKey
                    }
                case let .model(id), let .ending(id):
                    rowTurnId = id
                case let .day(entryId), let .compacting(entryId), let .compacted(entryId):
                    rowTurnId = transcript.entries[entryId]?.turnId
                }
            case .earlier, .outgoing, .starting, .streamingTail:
                rowTurnId = nil
            }

            if rowTurnId == turnId {
                lastTurnRowIndex = index
            }
            if let entry = visibleReplyEntry {
                if let current = lastVisibleReply {
                    if !isChronologicallyAfter(current, entry) {
                        lastVisibleReply = entry
                    }
                } else {
                    lastVisibleReply = entry
                }
            }
        }

        guard let insertAfterIndex = lastTurnRowIndex, let lastVisibleReply else {
            return nil
        }
        let activeStepsKey = detectedLatestActivityKey ?? turnId
        let label = streamingTailLabel(
            steps: stepsByTurn[activeStepsKey] ?? [],
            lastVisibleReply: lastVisibleReply
        )
        return (insertAfterIndex, streamingTailRow(turnId: turnId, label: label))
    }

    static func rows(
        forLine line: Transcript.Line,
        transcript: Transcript,
        stepsByTurn: [String: [Entry]],
        latestActivityKeyByTurn: [String: String] = [:],
        live: Bool,
        activitySetting: String,
        activityToggles: [String: (running: Bool, open: Bool)],
        clockKey: String?,
        clockSince: Date?,
        replyFlow: ReplyFlow
    ) -> [ChatCollectionRow] {
        switch line {
        case let .entry(id):
            if let entry = transcript.entries[id] {
                return rows(
                    forEntry: entry,
                    isStreaming: transcript.streaming(entry),
                    live: live,
                    replyFlow: replyFlow
                )
            }
            return [staticLineRow(line, transcript: transcript)]
        case let .activity(activityKey):
            let turnId = Transcript.activityTurnID(for: activityKey)
            if let turn = transcript.turns[turnId] {
                let latestKey = latestActivityKeyByTurn[turnId] ?? turnId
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
                return [activityRow(
                    activityKey: activityKey,
                    turn: turn,
                    steps: steps,
                    running: running,
                    unfolded: unfolded,
                    live: live,
                    clockActive: clockActive,
                    since: since,
                    showDuration: showDuration
                )]
            }
            return [staticLineRow(line, transcript: transcript)]
        case .day, .model, .compacting, .compacted, .ending:
            return [staticLineRow(line, transcript: transcript)]
        }
    }

    static func rows(
        forEntry entry: Entry,
        isStreaming: Bool,
        live: Bool,
        replyFlow: ReplyFlow
    ) -> [ChatCollectionRow] {
        if entry.kind == "reply" || (entry.kind == "question" && entry.question == nil) {
            let streamingReply = entry.kind == "reply" && isStreaming
            if !streamingReply {
                let blocks = ReplySplit.blocks(of: entry.text)
                if !blocks.isEmpty {
                    return replyBlockRows(entryId: entry.id, blocks: blocks, openVisual: false)
                }
            } else {
                if live && replyFlow == .whole {
                    return []
                }
                if (!live || replyFlow == .paragraphs),
                   !ReplySplit.hasLinkReferenceDefinition(outsideFencesIn: entry.text) {
                    let openVisual = ReplyFlow.hasOpenVisualFence(in: entry.text)
                    let visibleText = (!live && !openVisual)
                        ? entry.text
                        : ReplyFlow.finishedBlocks(entry.text)
                    let blocks = ReplySplit.blocks(of: visibleText)
                    return replyBlockRows(entryId: entry.id, blocks: blocks, openVisual: openVisual)
                }
            }
        }
        let line = Transcript.Line.entry(entry.id)
        var hasher = Hasher()
        hasher.combine(line)
        hasher.combine(entry.kind)
        hasher.combine(entry.text)
        hasher.combine(entry.status)
        hasher.combine(entry.updatedAt)
        hasher.combine(isStreaming)
        hasher.combine(live)
        if isStreaming {
            hasher.combine(replyFlow)
        }
        if let refs = entry.refs {
            for chip in refs {
                hasher.combine(chip.ref)
                hasher.combine(chip.label)
                hasher.combine(chip.deleted)
            }
        }
        if let link = entry.link {
            hasher.combine(link.document)
            hasher.combine(link.action)
        }
        if let from = entry.from {
            hasher.combine(from.title)
            hasher.combine(from.about)
        }
        hasher.combine(entry.proposal)
        if let receipt = entry.receipt {
            hasher.combine(receipt)
        }
        if (entry.kind == "message" || entry.kind == "steer"),
           (entry.refs ?? []).isEmpty,
           !entry.text.isEmpty {
            return [ChatCollectionRow(
                id: .line(line),
                signature: hasher.finalize(),
                payload: .plainMessageBubble(text: entry.text)
            )]
        }
        return [ChatCollectionRow(id: .line(line), signature: hasher.finalize(), payload: .line(line))]
    }

    private static func replyBlockRows(
        entryId: String,
        blocks: [ReplyBlock],
        openVisual: Bool
    ) -> [ChatCollectionRow] {
        var rows: [ChatCollectionRow] = []
        rows.reserveCapacity(blocks.count + (openVisual ? 1 : 0))
        for (blockIndex, block) in blocks.enumerated() {
            let rowID = ChatCollectionRow.ID.replyBlock(entryId: entryId, blockIndex: blockIndex)
            switch block {
            case let .markdown(text, visualOffset):
                var hasher = Hasher()
                hasher.combine(text)
                hasher.combine(visualOffset)
                if MarkdownAttributedRenderer.canRenderNatively(text) {
                    rows.append(ChatCollectionRow(
                        id: rowID,
                        signature: hasher.finalize(),
                        payload: .nativeMarkdown(entryId: entryId, blockIndex: blockIndex, text: text)
                    ))
                } else if let code = MarkdownAttributedRenderer.standaloneCodeBlock(from: text) {
                    rows.append(ChatCollectionRow(
                        id: rowID,
                        signature: hasher.finalize(),
                        payload: .codeBlock(entryId: entryId, blockIndex: blockIndex, code: code)
                    ))
                } else if MarkdownAttributedRenderer.canRenderTableNatively(text) {
                    rows.append(ChatCollectionRow(
                        id: rowID,
                        signature: hasher.finalize(),
                        payload: .markdownTable(entryId: entryId, blockIndex: blockIndex, text: text)
                    ))
                } else {
                    rows.append(ChatCollectionRow(
                        id: rowID,
                        signature: hasher.finalize(),
                        payload: .complexMarkdown(entryId: entryId, blockIndex: blockIndex, text: text, visualOffset: visualOffset)
                    ))
                }
            case let .visual(html, visualIndex):
                var hasher = Hasher()
                hasher.combine(html)
                hasher.combine(visualIndex)
                rows.append(ChatCollectionRow(
                    id: rowID,
                    signature: hasher.finalize(),
                    payload: .visual(entryId: entryId, blockIndex: blockIndex, html: html, visualIndex: visualIndex)
                ))
            }
        }
        if openVisual {
            rows.append(ChatCollectionRow(
                id: .streamingVisualPlaceholder(entryId: entryId),
                signature: 1,
                payload: .streamingVisualPlaceholder(entryId: entryId)
            ))
        }
        return rows
    }

    static func activityRow(
        activityKey: String? = nil,
        turn: Turn,
        steps: [Entry],
        running: Bool,
        unfolded: Bool,
        live: Bool,
        clockActive: Bool,
        since: Date?,
        showDuration: Bool = true
    ) -> ChatCollectionRow {
        let key = activityKey ?? turn.id
        let isFirstSegment = Transcript.activitySegmentIndex(for: key) == 0
        let line = Transcript.Line.activity(key)
        var hasher = Hasher()
        hasher.combine(line)
        hasher.combine(unfolded)
        hasher.combine(running)
        hasher.combine(turn.status)
        hasher.combine(turn.endedAt)
        hasher.combine(isFirstSegment ? turn.stepsGone : nil)
        hasher.combine(live)
        hasher.combine(clockActive)
        hasher.combine(showDuration)
        if running, let since {
            hasher.combine(since.timeIntervalSinceReferenceDate)
        }
        hasher.combine(steps.count)
        let collapsedLabel: String?
        if !unfolded {
            if running {
                collapsedLabel = nil
                if let newest = steps.last {
                    let summary = newest.kind == "reasoning"
                        ? Words.heading(newest.text)
                        : Words.friendlyStep(newest)
                    hasher.combine(summary)
                }
            } else {
                let label = Words.activity(turn, steps: steps, includeDuration: showDuration)
                hasher.combine(label)
                collapsedLabel = steps.isEmpty ? nil : label
            }
        } else {
            collapsedLabel = nil
            if !running {
                hasher.combine(Words.activity(turn, steps: steps, includeDuration: showDuration))
            }
            for step in steps {
                hasher.combine(step.id)
                hasher.combine(step.kind)
                hasher.combine(step.status)
                if let agent = step.agent {
                    hasher.combine(agent)
                    hasher.combine(step.text)
                } else if step.kind == "reasoning" {
                    hasher.combine(Words.heading(step.text))
                } else if step.activity == "note" || step.kind == "reply" {
                    hasher.combine(step.text)
                } else {
                    hasher.combine(Words.friendlyStep(step))
                }
            }
        }
        let payload: ChatCollectionRow.Payload = if let collapsedLabel {
            .collapsedActivity(turnId: key, label: collapsedLabel)
        } else {
            .activity(turn: turn, steps: steps, running: running, unfolded: unfolded, since: since)
        }
        return ChatCollectionRow(
            id: .line(line),
            signature: hasher.finalize(),
            payload: payload
        )
    }

    static func staticLineRow(_ line: Transcript.Line, transcript: Transcript) -> ChatCollectionRow {
        var hasher = Hasher()
        hasher.combine(line)
        switch line {
        case let .day(id):
            if let entry = transcript.entries[id] {
                let words = Words.dayLine(entry.createdAt)
                hasher.combine(entry.createdAt)
                hasher.combine(words)
                return ChatCollectionRow(
                    id: .line(line),
                    signature: hasher.finalize(),
                    payload: .dayDivider(words: words)
                )
            }
        case let .model(id):
            if let turn = transcript.turns[id] {
                hasher.combine(turn.model)
                hasher.combine(turn.effort)
                hasher.combine(turn.before?.model)
                hasher.combine(turn.before?.effort)
            }
        case .compacting, .compacted, .entry, .activity:
            break
        case let .ending(id):
            if let turn = transcript.turns[id] {
                hasher.combine(turn.status)
                hasher.combine(turn.endReason)
                hasher.combine(turn.endText)
                hasher.combine(turn.resetsAt)
            }
        }
        return ChatCollectionRow(id: .line(line), signature: hasher.finalize(), payload: .line(line))
    }

    static func bottomKey(
        transcript: Transcript,
        lines: [Transcript.Line],
        stepsByTurn: [String: [Entry]]? = nil,
        outgoing: [ChatModel.Outgoing],
        starting: Bool,
        live: Bool = true,
        replyFlow: ReplyFlow = .paragraphs
    ) -> ChatBottomKey {
        let groupedSteps = stepsByTurn ?? transcript.stepsByTurn()
        let lastLine = lines.last
        let lastLineLength: Int
        switch lastLine {
        case let .entry(id):
            if let entry = transcript.entries[id] {
                if entry.kind == "reply", transcript.streaming(entry) {
                    if live && replyFlow == .whole {
                        lastLineLength = 0
                    } else if !live || replyFlow == .paragraphs {
                        if ReplySplit.hasLinkReferenceDefinition(outsideFencesIn: entry.text) {
                            lastLineLength = live ? ReplyFlow.finishedBlocks(entry.text).count : entry.text.count
                        } else {
                            let openVisual = ReplyFlow.hasOpenVisualFence(in: entry.text)
                            let visibleLength = (!live && !openVisual)
                                ? entry.text.count
                                : ReplyFlow.finishedBlocks(entry.text).count
                            lastLineLength = visibleLength + (openVisual ? 1 : 0)
                        }
                    } else {
                        lastLineLength = entry.text.count
                    }
                } else {
                    lastLineLength = entry.text.count
                }
            } else {
                lastLineLength = 0
            }
        case let .activity(id):
            lastLineLength = (groupedSteps[id] ?? []).reduce(0) { $0 + 1 + $1.text.count }
        default:
            lastLineLength = 0
        }
        return ChatBottomKey(
            lastLine: lastLine,
            lastLineLength: lastLineLength,
            outgoingIDs: outgoing.map(\.id),
            starting: starting
        )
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
struct LineView: View {
    let line: Transcript.Line
    let shell: Shell
    let chat: ChatModel
    let sheet: Bool
    var activitySteps: [Entry]? = nil
    var activityToggles: [String: (running: Bool, open: Bool)] = [:]
    var onToggleActivity: (String, Bool, Bool) -> Void = { _, _, _ in }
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
        case let .activity(activityKey):
            let turnId = Transcript.activityTurnID(for: activityKey)
            if let turn = transcript.turns[turnId] {
                let projection = chat.projection()
                let latestKey = projection.latestActivityKeyByTurn[turnId] ?? turnId
                let running = live && turn.running && latestKey == activityKey
                let showDuration = latestKey == turnId
                let unfolded = ActivityView.isUnfolded(
                    turnId: activityKey,
                    running: running,
                    shown: chat.activity,
                    toggles: activityToggles
                )
                ActivityView(turn: turn, steps: activitySteps ?? (projection.stepsByTurn[activityKey] ?? []),
                             running: running,
                             since: (running && chat.clock?.key == turnId) ? chat.clock?.since : nil,
                             unfolded: unfolded,
                             showStepsGone: Transcript.activitySegmentIndex(for: activityKey) == 0,
                             showDuration: showDuration,
                             onToggle: { onToggleActivity(activityKey, running, !unfolded) },
                             open: open)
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
        case "home_proposal":
            if let proposal = entry.proposal {
                FocusPreview(shell: shell, proposal: proposal)
            } else {
                Text(entry.text)
            }
        case "receipt":
            ReceiptView(
                text: entry.text,
                receipt: entry.receipt,
                personId: shell.pairing.person.id,
                onOpen: { path in
                    Task { await shell.follow(path, fromSheet: sheet) }
                }
            )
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

/// What Rufi saved: renders Concept B Crisp Record Card when structured
/// `ReceiptData` is present, and falls back to escaped Markdown for legacy
/// or non-structured receipts.
struct ReceiptView: View {
    static let collapsedRowLimit = 4

    let text: String
    let receipt: ReceiptData?
    let personId: String
    let onOpen: (String) -> Void
    @State private var unfolded = false
    @Environment(Theme.self) private var theme

    static func visibleItems(for receipt: ReceiptData, expanded: Bool) -> [ReceiptItem] {
        guard !expanded, receipt.items.count > collapsedRowLimit else {
            return receipt.items
        }
        return Array(receipt.items.prefix(collapsedRowLimit))
    }

    var body: some View {
        if let receipt, !receipt.items.isEmpty {
            structuredCard(receipt)
        } else {
            legacyMarkdownCard
        }
    }

    private func structuredCard(_ receipt: ReceiptData) -> some View {
        let shown = Self.visibleItems(for: receipt, expanded: unfolded)
        let hidden = max(0, receipt.items.count - shown.count)
        let collapsible = receipt.items.count > Self.collapsedRowLimit
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                ZStack {
                    Circle().fill(theme.accentSoft)
                    Image(systemName: "checkmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(theme.accentInk)
                }
                .frame(width: 18, height: 18)
                .accessibilityHidden(true)

                Text(receipt.title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.ink)
                    .lineLimit(2)

                if let by = receipt.by, !by.isEmpty {
                    Text("· \(by)")
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                if receipt.items.count > 1 {
                    Text("\(receipt.items.count) items")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(theme.muted)
                        .monospacedDigit()
                        .fixedSize()
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)

            Rectangle().fill(theme.hairline).frame(height: 0.5)

            ForEach(Array(shown.enumerated()), id: \.offset) { index, item in
                if index > 0 {
                    Rectangle().fill(theme.hairline).frame(height: 0.5)
                }
                receiptRow(item)
            }

            if collapsible {
                Rectangle().fill(theme.hairline).frame(height: 0.5)
                Button {
                    unfolded.toggle()
                } label: {
                    HStack {
                        Text(unfolded ? "Show less" : "Show \(hidden) more")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(theme.accentInk)
                        Spacer()
                        Image(systemName: unfolded ? "chevron.up" : "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(theme.accentInk)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.side, in: .rect(cornerRadius: 12))
        .clipShape(.rect(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(theme.hairline, lineWidth: 1)
        }
    }

    @ViewBuilder
    private func receiptRow(_ item: ReceiptItem) -> some View {
        let target = ReceiptItem.pagePath(for: item.path, person: personId)
        let rowBody = HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(item.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(item.category)
                            .font(.caption2)
                            .foregroundStyle(theme.muted)
                            .fixedSize()
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(item.category)
                            .font(.caption2)
                            .foregroundStyle(theme.muted)
                    }
                }
                if let meta = item.metaLine {
                    Text(meta)
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Text(item.actionLabel)
                .font(.caption2.weight(.medium))
                .foregroundStyle(theme.muted)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(theme.surface, in: .rect(cornerRadius: 6))
                .overlay {
                    RoundedRectangle(cornerRadius: 6)
                        .strokeBorder(theme.hairline, lineWidth: 0.5)
                }
                .fixedSize()

            if target != nil {
                Image(systemName: "chevron.forward")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(theme.muted)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .contentShape(.rect)

        if let target {
            Button {
                onOpen(target)
            } label: {
                rowBody
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
        } else {
            rowBody
                .accessibilityElement(children: .combine)
        }
    }

    private var legacyMarkdownCard: some View {
        let parts = text.components(separatedBy: "\n\n")
        let head = parts.first ?? ""
        let list = parts.dropFirst().joined(separator: "\n\n")
        let long = list.split(separator: "\n").count > 5
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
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
    @Environment(\.isMeasuringRow) private var isMeasuringRow

    var body: some View {
        if isMeasuringRow {
            content(now: .now)
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                content(now: context.date)
            }
        }
    }

    private func content(now: Date) -> some View {
        HStack(spacing: 8) {
            Image("Dog").resizable().scaledToFit().frame(width: 20, height: 20)
            let seconds = now.timeIntervalSince(since)
            Text(seconds >= 1 ? "Thinking · \(Words.clock(seconds))" : "Thinking")
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }
}

/// A reply's Activity: its thinking, notes and steps, folded to one calm line
/// by default (unless the Mac's setting is `shown` or the user taps to peek).
struct ActivityView: View {
    let turn: Turn
    let steps: [Entry]
    let running: Bool
    /// When its working clock started, when it is the one working.
    let since: Date?
    /// Whether the step list is expanded, lifted to `ChatView` so offscreen
    /// measurement and mounted cells always agree.
    let unfolded: Bool
    /// Only segment 0 of a turn shows the pruned-steps message.
    var showStepsGone: Bool = true
    /// Multi-segment turns omit total-turn duration on individual sub-segments.
    var showDuration: Bool = true
    let onToggle: () -> Void
    let open: (Step) -> Void
    @Environment(\.isMeasuringRow) private var isMeasuringRow

    static func defaultUnfolded(shown: String) -> Bool {
        shown == "shown"
    }

    static func isUnfolded(
        turnId: String,
        running: Bool,
        shown: String,
        toggles: [String: (running: Bool, open: Bool)]
    ) -> Bool {
        if let tapped = toggles[turnId], tapped.running == running {
            return tapped.open
        }
        return defaultUnfolded(shown: shown)
    }

    var body: some View {
        if running, steps.isEmpty {
            ThinkingLine(since: since ?? Words.instant(turn.startedAt) ?? .now)
        } else if steps.isEmpty {
            if showStepsGone, turn.stepsGone == true {
                Text("Activity is gone with the AI's working state.").font(.subheadline).foregroundStyle(.secondary)
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    onToggle()
                } label: {
                    if running, !isMeasuringRow {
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
        HStack(spacing: 6) {
            if running {
                Image("Dog").resizable().scaledToFit().frame(width: 20, height: 20)
            } else {
                Image(systemName: "chevron.right").rotationEffect(.degrees(unfolded ? 90 : 0))
                    .font(.caption.weight(.semibold))
            }
            Text(label(running: running, open: unfolded, now: now))
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
            if running, !unfolded, let newest = steps.last {
                let current = newest.kind == "reasoning" ? Words.heading(newest.text) : Words.friendlyStep(newest)
                if !current.isEmpty {
                    Text("· \(current)")
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            if running {
                Image(systemName: "chevron.right").rotationEffect(.degrees(unfolded ? 90 : 0))
                    .font(.caption2.weight(.semibold))
            }
        }
    }

    private func label(running: Bool, open: Bool, now: Date) -> String {
        guard running else { return Words.activity(turn, steps: steps, includeDuration: showDuration) }
        let start = since ?? Words.instant(turn.startedAt) ?? now
        if open {
            return ["Activity · working", Words.steps(steps.count), Words.clock(now.timeIntervalSince(start))]
                .joined(separator: " · ")
        }
        let elapsed = now.timeIntervalSince(start)
        return elapsed >= 1 ? "Working · \(Words.clock(elapsed))" : "Working"
    }
}

/// A step of an Activity, the chat's or an agent's, and where its details
/// are read when it opens.
struct Step: Identifiable, Equatable {
    let id: String
    /// activity, reasoning, or folded reply.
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
        } else if step.activity == "note" || step.kind == "reply" {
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

private struct FocusPreview: View {
    let shell: Shell
    let proposal: HomeLayoutProposal

    private var theme: Theme { shell.theme }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Focus layout preview", systemImage: "rectangle.grid.2x2")
                .font(.headline)
            ForEach(proposal.layout.blocks + proposal.diffSummary.removed) { block in
                Divider()
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(block.title).font(.subheadline.weight(.medium))
                        Spacer(minLength: 4)
                        if block.kind == "signal" {
                            chip(block.compact ? "Compact" : "Wide")
                        }
                    }
                    let changes = proposal.diffSummary.changes(for: block)
                    if !changes.isEmpty || block.when == "available" {
                        ViewThatFits(in: .horizontal) {
                            HStack { badges(block, changes: changes) }
                            VStack(alignment: .leading) { badges(block, changes: changes) }
                        }
                    }
                }
            }
            Divider()
            if shell.homeNoticeFor == proposal.id,
               proposal.state == "pending" || proposal.state == "applied",
               let notice = shell.homeNotice {
                Text(notice).font(.footnote).foregroundStyle(theme.muted)
            }
            actions.disabled(shell.homeBusy)
        }
        .padding(14)
        .foregroundStyle(theme.ink)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    @ViewBuilder private func badges(_ block: HomeBlock, changes: [String]) -> some View {
        if block.when == "available" { chip("If available") }
        ForEach(changes, id: \.self) { chip($0, change: true) }
    }

    private func chip(_ text: String, change: Bool = false) -> some View {
        Text(text).font(.caption.weight(.medium))
            .foregroundStyle(change ? theme.accentInk : theme.muted)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(change ? theme.accent.opacity(0.1) : theme.canvas, in: Capsule())
    }

    @ViewBuilder private var actions: some View {
        switch proposal.state {
        case "pending":
            if let home = shell.home, home.revision != proposal.baseRevision {
                if shell.homeNoticeFor != proposal.id || shell.homeNotice == nil {
                    Text("Focus changed — ask Rufi again").font(.footnote)
                }
            } else {
                HStack {
                    Button("Apply") { shell.applyHomeProposal(proposal.id) }
                        .buttonStyle(.borderedProminent).tint(theme.accent)
                    Button("Cancel") { shell.cancelHomeProposal(proposal.id) }
                        .buttonStyle(.bordered)
                }
            }
        case "applied":
            HStack {
                chip("Applied", change: true)
                if let revision = proposal.appliedRevision, let home = shell.home,
                   home.canUndo, revision == home.revision {
                    Button("Undo", systemImage: "arrow.uturn.backward") {
                        shell.undoHome(revision, proposal: proposal.id)
                    }
                    .buttonStyle(.borderless)
                }
            }
        default:
            Text(proposal.state == "cancelled" ? "Cancelled" : "Superseded")
                .font(.footnote).foregroundStyle(theme.muted)
        }
    }
}

/// Soften the transcript behind the composer without reserving any space.
private struct ComposerBlur: View {
    let pageColor: Color
    let withTabBar: Bool

    var body: some View {
        ZStack(alignment: .bottom) {
            Rectangle()
                .fill(withTabBar ? Material.regularMaterial : Material.ultraThinMaterial)
                .mask {
                    LinearGradient(
                        stops: [
                            .init(color: .clear, location: 0),
                            .init(color: .black.opacity(0.55), location: 0.32),
                            .init(color: .black.opacity(0.92), location: 0.68),
                            .init(color: .black, location: 1),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }

            LinearGradient(
                stops: withTabBar
                    ? [
                        .init(color: .clear, location: 0),
                        .init(color: pageColor.opacity(0.35), location: 0.28),
                        .init(color: pageColor.opacity(0.85), location: 0.58),
                        .init(color: pageColor.opacity(0.97), location: 0.88),
                        .init(color: pageColor, location: 1),
                    ]
                    : [
                        .init(color: .clear, location: 0),
                        .init(color: pageColor.opacity(0.22), location: 0.38),
                        .init(color: pageColor.opacity(0.75), location: 1),
                    ],
                startPoint: .top,
                endPoint: .bottom
            )
        }
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
}
