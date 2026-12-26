import SwiftUI
import WidgetKit

/// Focus (Tab 1): today and what is coming up: Today's doses, Needs you,
/// Coming up, the Signals card or pinned signals, and Recent saves. Earlier
/// days are in My Health › Signals.
struct TodayScreen: View {
    let shell: Shell

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    private var overviewAt: Date { shell.pages[.overview]?.at ?? .now }
    @State private var editing = false
    @State private var adding = false
    @State private var customizing: HomeBlock?
    @State private var pendingReveal: String?
    @State private var highlighted: String?
    @State private var offlineResize = false

    // Haptic choreography triggers
    @State private var editEnteredTrigger = 0
    @State private var dragLiftTrigger = 0
    @State private var dragSwapTrigger = 0
    @State private var resizeTrigger = 0
    @State private var removeTrigger = 0
    @State private var settleTrigger = 0

    // Live 120 Hz drag & layout state
    @State private var gridWidth: CGFloat = 0
    @State private var measuredHeights: [String: CGFloat] = [:]
    @State private var dragSession: FocusDragSession?
    @State private var settling: FocusDragSession?

    // Scroll & edge auto-scroll state
    @State private var scrollPosition = ScrollPosition(edge: .top)
    @State private var scrollMetrics = ScrollMetrics.zero
    /// Pulled down to refresh, until the page is read.
    @State private var refreshing = false
    @State private var autoScrollTask: Task<Void, Never>?
    @State private var autoScrollSessionToken: UUID?
    @State private var autoScrollDriverID: UUID?

    private var now: Date { shell.clock }

    private var history: HealthHistory { shell.history }
    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }

    private struct ScrollMetrics: Equatable {
        let offsetY: CGFloat
        let viewportHeight: CGFloat
        let contentHeight: CGFloat
        static let zero = ScrollMetrics(offsetY: 0, viewportHeight: 0, contentHeight: 0)
    }

    private var signals: FocusSignals? {
        guard let device = shell.device, let zone = TimeZone(identifier: device.overview.reportingZone),
              device.focus.today == HealthDates.localDate(of: now, in: zone) else { return nil }
        return device.focus
    }
    private var day: DaySummary? { history.daysByDate[HealthDates.localDate(of: now, in: history.zone)] }

    private static let focusSpring = Animation.spring(response: 0.36, dampingFraction: 0.82)
    private static let resizeSpring = Animation.spring(response: 0.38, dampingFraction: 0.82)
    private static let swapSpring = Animation.spring(response: 0.32, dampingFraction: 0.80)

    var body: some View {
        Group {
            if let shown = shell.overview, let home = shell.home {
                VStack(spacing: 0) {
                    topBar
                    if shell.homeNoticeFor == nil, let notice = shell.homeNotice {
                        Text(notice)
                            .font(.footnote)
                            .foregroundStyle(theme.ink)
                            .padding(.top, 2)
                            .padding(.bottom, 4)
                            .transition(.opacity)
                    }
                    if shell.away && (editing || offlineResize) {
                        Text("Connect to edit Focus")
                            .font(.footnote)
                            .foregroundStyle(theme.muted)
                            .padding(.top, 2)
                            .padding(.bottom, 4)
                            .transition(.opacity)
                    }
                    ScrollView {
                        dashboard(shown, home: home)
                            .padding(.horizontal, FocusTileMetrics.gridHorizontalPadding)
                            .padding(.top, FocusTileMetrics.gridTopPadding)
                            .padding(.bottom, 24)
                    }
                    .coordinateSpace(name: "focus-viewport")
                    .scrollPosition($scrollPosition)
                    .scrollDisabled(dragSession != nil)
                    .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
                        ScrollMetrics(
                            offsetY: geo.contentOffset.y + geo.contentInsets.top,
                            viewportHeight: geo.containerSize.height,
                            contentHeight: geo.contentSize.height
                        )
                    } action: { _, next in
                        let offsetChanged = abs(scrollMetrics.offsetY - next.offsetY) > 0.25
                        scrollMetrics = next
                        if offsetChanged, dragSession != nil {
                            evaluateLiveSwapAtObservedScroll()
                        }
                    }
                    .onChange(of: shell.rootReselections[.focus]) { _, _ in
                        withAnimation(.snappy(duration: 0.3)) {
                            scrollPosition.scrollTo(edge: .top)
                        }
                    }
                }
                .sheet(isPresented: $adding, onDismiss: revealAddedCard) {
                    FocusGallery(shell: shell) { block in
                        pendingReveal = visible(block, in: shown) ? block.id : nil
                        adding = false
                    }
                }
                .sheet(item: $customizing) { block in
                    FocusWidgetSheet(shell: shell, block: block) { _ in customizing = nil }
                }
                .sensoryFeedback(.impact(weight: .medium), trigger: editEnteredTrigger)
                .sensoryFeedback(.impact(weight: .medium), trigger: dragLiftTrigger)
                .sensoryFeedback(.selection, trigger: dragSwapTrigger)
                .sensoryFeedback(.impact(weight: .light), trigger: resizeTrigger)
                .sensoryFeedback(.impact(flexibility: .rigid), trigger: removeTrigger)
                .sensoryFeedback(.impact(flexibility: .soft), trigger: settleTrigger)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    header.padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 6)
                    Waiting(shell: shell, problem: shell.pageProblems[.overview] ?? shell.pageProblems[.home])
                        .themed(theme)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .task(id: settling?.token) {
            // The drop can have zero travel while a previous slot swap is still animating.
            guard let session = settling else { return }
            do { try await Task.sleep(for: .milliseconds(480)) } catch { return }
            if settling === session { settling = nil }
        }
        .task(id: highlighted) {
            guard highlighted != nil else { return }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { highlighted = nil }
        }
        .onChange(of: shell.homeNotice) { _, notice in
            if notice != nil {
                pendingReveal = nil
                highlighted = nil
            }
        }
        .onChange(of: shell.away) { _, away in
            if away {
                cancelActiveDrag()
            } else {
                offlineResize = false
            }
        }
        .onChange(of: shell.home?.revision) { _, newRevision in
            if let session = dragSession, session.isInvalidated(byLiveRevision: newRevision) {
                cancelActiveDrag()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                cancelActiveDrag()
            }
        }
        .onDisappear {
            pendingReveal = nil
            highlighted = nil
            cancelActiveDrag()
            settling = nil
        }
        .refreshable {
            let slide = reduceMotion ? nil : Self.focusSpring
            withAnimation(slide) { refreshing = true }
            await shell.refreshPages()
            withAnimation(slide) { refreshing = false }
        }
        // The page makes room, so Rufi hangs over no words.
        .offset(y: pulled * 86)
        .overlay(alignment: .top) {
            HangingRufi(down: reduceMotion ? 1 : pulled)
                .opacity(reduceMotion && !refreshing ? 0 : 1)
                .animation(reduceMotion ? .easeOut(duration: 0.2) : nil, value: refreshing)
                .ignoresSafeArea(edges: .top)
        }
        .background(theme.canvas)
        .toolbar(.hidden, for: .navigationBar)
    }

    /// How far Rufi hangs down, 0 to 1: with the finger, and all the way
    /// while the page refreshes. With Reduce Motion nothing follows the
    /// finger or slides: he fades in while it refreshes.
    private var pulled: CGFloat {
        if refreshing { return 1 }
        guard dragSession == nil, !reduceMotion else { return 0 }
        return min(1, max(0, -scrollMetrics.offsetY / 110))
    }

    private func revealAddedCard() {
        guard let id = pendingReveal else { return }
        // A look change can leave the chosen tile anywhere in the grid.
        withAnimation(reduceMotion ? nil : Self.focusSpring) {
            pendingReveal = nil
            highlighted = id
            scrollPosition.scrollTo(id: id, anchor: .center)
        }
    }

    private func enterEditing() {
        guard !editing else { return }
        editEnteredTrigger += 1
        withAnimation(Self.focusSpring) {
            editing = true
        }
    }

    private func finishEditing(haptic: Bool = true) {
        cancelActiveDrag()
        settling = nil
        pendingReveal = nil
        highlighted = nil
        if haptic && editing { settleTrigger += 1 }
        withAnimation(Self.focusSpring) {
            editing = false
            offlineResize = false
        }
        shell.clearFocusNotice()
    }

    private func save(_ layout: HomeLayout, home: HomeLayoutState) {
        shell.saveHome(layout, baseRevision: home.revision)
    }

    private func change(_ block: HomeBlock, size: FocusSize? = nil, look: WidgetVisualStyle? = nil) {
        guard !shell.away else { offlineResize = true; return }
        guard let home = shell.home, home.layout.blocks.contains(block) else { return }
        let next = home.layout.setting(block, size: size ?? block.focusSize, look: look ?? block.look)
        guard next != home.layout else { return }
        resizeTrigger += 1
        withAnimation(reduceMotion ? nil : Self.resizeSpring) { save(next, home: home) }
    }

    /// Fixed-height top bar so entering/exiting edit mode crossfades smoothly with 0 pt vertical shift.
    private var topBar: some View {
        ZStack {
            if editing {
                editControls
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else {
                header
                    .transition(.opacity.combined(with: .scale(scale: 0.98)))
            }
        }
        .frame(maxWidth: .infinity, minHeight: 56, maxHeight: 56)
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 4)
        .animation(Self.focusSpring, value: editing)
    }

    private var editControls: some View {
        HStack {
            Button("Add", systemImage: "plus") { adding = true }
                .buttonStyle(.bordered)
            Spacer()
            Button("Done") { finishEditing() }
                .foregroundStyle(theme.onAccent)
                .buttonStyle(.borderedProminent)
        }
        .buttonBorderShape(.capsule)
        .font(.subheadline.weight(.semibold))
        .tint(theme.accent)
        .disabled(shell.homeBusy)
    }

    @ViewBuilder private func focusActions(_ block: HomeBlock) -> some View {
        if !block.sizes.isEmpty {
            Picker("Size", selection: Binding(get: { block.focusSize }, set: { change(block, size: $0) })) {
                ForEach(block.sizes, id: \.self) { Text($0.title).tag($0) }
            }
            .pickerStyle(.inline)
            .disabled(shell.homeBusy)
        }
        if block.widgetKind != nil {
            Picker("Style", selection: Binding(get: { block.look }, set: { change(block, look: $0) })) {
                ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag($0) }
            }
            .pickerStyle(.inline)
            .disabled(shell.homeBusy)
        }
        Button("Customize…", systemImage: "slider.horizontal.3") { customizing = block }
        Button("Remove", systemImage: "minus.circle", role: .destructive) {
            guard !shell.away else { offlineResize = true; return }
            if let home = shell.home {
                save(HomeLayout(blocks: home.layout.blocks.filter { $0.id != block.id }), home: home)
            }
        }
        .disabled(shell.homeBusy)
    }

    private func visible(_ block: HomeBlock, in shown: Overview) -> Bool {
        switch block.kind {
        // The Signals card waits for something to show; a widget is as added.
        case "widget": !block.isOwnSignals || SignalsCard.has(history, now: now)
        case "doses": !(shell.currentToday?.doses.isEmpty ?? true)
        case "needs": !shown.needsYou.documents.isEmpty || shown.needsYou.followUps.contains { $0.state != "coming_up" }
        case "upcoming": !shown.needsYou.upcoming.isEmpty
        case "recent": !shown.recent.isEmpty
        case "signal": block.when != "available" || signals?.sample(block.id) != nil || bento(block) != nil
        default: false
        }
    }

    private func hasSavedClinicalRecords(in shown: Overview) -> Bool {
        shown.tiles.contains { $0.count > 0 || $0.noneKnown != nil }
            || shown.openFollowUps > 0
            || (shell.currentToday?.upcoming ?? false)
    }

    private var hasSyncedSignals: Bool {
        history.hasAnyData
            || history.lastSyncAt != nil
            || (signals?.metrics.contains { $0.latest != nil } ?? false)
    }

    private func slotFrames(for blocks: [HomeBlock]) -> [CGRect] {
        let items: [FocusGridGeometry.Item] = blocks.map { block in
            let height = measuredHeights[block.id] ?? FocusTileMetrics.compactHeight
            return FocusGridGeometry.Item(isCompact: block.compact, height: height)
        }
        return FocusGridGeometry.layout(items: items, width: gridWidth).frames
    }

    private func beginDrag(blockId: String, visibleBlocks: [HomeBlock], home: HomeLayoutState) -> UUID? {
        guard editing, !shell.homeBusy, !shell.away, dragSession == nil else { return nil }
        let session = FocusDragSession(blockId: blockId, home: home, visibleBlocks: visibleBlocks)
        settling = nil
        dragLiftTrigger += 1
        withAnimation(.spring(response: 0.28, dampingFraction: 0.8)) {
            dragSession = session
        }
        return session.token
    }

    private func updateDrag(token: UUID, startViewportPoint: CGPoint, viewportPoint: CGPoint) {
        guard let session = dragSession, session.token == token else { return }
        let frames = slotFrames(for: session.order)
        let swapped = session.updateMove(
            startViewportPoint: startViewportPoint,
            viewportPoint: viewportPoint,
            frames: frames,
            scrollOffsetY: scrollMetrics.offsetY,
            now: Date.timeIntervalSinceReferenceDate
        )
        if swapped { dragSwapTrigger += 1 }
        updateAutoScroll(viewportY: viewportPoint.y, owner: token)
    }

    private func evaluateLiveSwapAtObservedScroll() {
        guard let session = dragSession else { return }
        let frames = slotFrames(for: session.order)
        let swapped = session.evaluateSwap(frames: frames, scrollOffsetY: scrollMetrics.offsetY)
        if swapped { dragSwapTrigger += 1 }
    }

    private func commitDrag(token: UUID, finalViewportPoint: CGPoint?, home: HomeLayoutState) {
        stopAutoScroll()
        guard let session = dragSession, session.token == token else { return }

        if session.resolveFinalDrop(
            finalViewportPoint: finalViewportPoint,
            framesProvider: { slotFrames(for: $0) },
            scrollOffsetY: scrollMetrics.offsetY,
            now: Date.timeIntervalSinceReferenceDate
        ) {
            dragSwapTrigger += 1
        }

        if let plan = session.commitPlan(currentRevision: home.revision), !shell.away, !shell.homeBusy {
            shell.saveHome(plan.layout, baseRevision: plan.baseRevision)
        }
        settleTrigger += 1
        settle(session)
    }

    private func cancelActiveDrag(matching token: UUID? = nil) {
        if let token, dragSession?.token != token { return }
        stopAutoScroll()
        if let session = dragSession { settle(session) }
    }

    private func settle(_ session: FocusDragSession) {
        withAnimation(reduceMotion ? nil : Self.focusSpring) {
            settling = reduceMotion ? nil : session
            dragSession = nil
        }
    }

    private func stopAutoScroll() {
        autoScrollTask?.cancel()
        autoScrollTask = nil
        autoScrollSessionToken = nil
        autoScrollDriverID = nil
    }

    private func updateAutoScroll(viewportY: CGFloat, owner: UUID) {
        let maxScrollY = max(0, scrollMetrics.contentHeight - scrollMetrics.viewportHeight)
        guard dragSession?.token == owner, maxScrollY > 8, scrollMetrics.viewportHeight > 0 else {
            stopAutoScroll()
            return
        }
        let edgeZone: CGFloat = 64
        let nearTop = viewportY < edgeZone && scrollMetrics.offsetY > 1
        let nearBottom = viewportY > scrollMetrics.viewportHeight - edgeZone && scrollMetrics.offsetY < maxScrollY - 1
        guard nearTop || nearBottom else {
            stopAutoScroll()
            return
        }

        if autoScrollTask == nil || autoScrollSessionToken != owner {
            autoScrollTask?.cancel()
            let driverID = UUID()
            autoScrollSessionToken = owner
            autoScrollDriverID = driverID
            autoScrollTask = Task { @MainActor in
                defer {
                    if autoScrollDriverID == driverID {
                        autoScrollTask = nil
                        autoScrollSessionToken = nil
                        autoScrollDriverID = nil
                    }
                }
                while !Task.isCancelled, let session = dragSession, session.token == owner {
                    let currentMax = max(0, scrollMetrics.contentHeight - scrollMetrics.viewportHeight)
                    guard let finger = session.viewportFinger, currentMax > 8 else { break }
                    let step: CGFloat
                    if finger.y < edgeZone && scrollMetrics.offsetY > 1 {
                        let factor = max(0, min(1, (edgeZone - finger.y) / edgeZone))
                        step = -(4 + factor * 10)
                    } else if finger.y > scrollMetrics.viewportHeight - edgeZone && scrollMetrics.offsetY < currentMax - 1 {
                        let factor = max(0, min(1, (finger.y - (scrollMetrics.viewportHeight - edgeZone)) / edgeZone))
                        step = 4 + factor * 10
                    } else {
                        break
                    }
                    let targetY = max(0, min(currentMax, scrollMetrics.offsetY + step))
                    if abs(targetY - scrollMetrics.offsetY) < 0.25 { break }
                    scrollPosition.scrollTo(y: targetY)
                    try? await Task.sleep(for: .milliseconds(16))
                }
            }
        }
    }

    @ViewBuilder private func dashboard(_ shown: Overview, home: HomeLayoutState) -> some View {
        let layout = shell.pendingLayout ?? home.layout
        let visibleBlocks = layout.blocks.filter { editing || visible($0, in: shown) }
        let displayedBlocks = dragSession?.order ?? visibleBlocks
        // Keep this offset on the grid item so it shares the slot's spring.
        let correction = dragSession?.slotCorrection(in: slotFrames(for: displayedBlocks))
            ?? settling?.settleCorrection ?? .zero

        if displayedBlocks.isEmpty {
            if shell.currentToday == nil {
                Waiting(shell: shell, problem: shell.pageProblems[.today]).themed(theme).frame(height: 280)
            } else if !shell.nothingWaiting {
                EmptyView()
            } else if !editing && home.isDefault && !hasSyncedSignals && !hasSavedClinicalRecords(in: shown) {
                emptyFirstRunCard
            } else {
                Text("Nothing waiting today").font(.subheadline).foregroundStyle(theme.muted)
            }
        } else {
            FocusGridLayout() {
                ForEach(Array(displayedBlocks.enumerated()), id: \.element.id) { index, block in
                    let isDragged = dragSession?.blockId == block.id
                    let isSettling = settling?.blockId == block.id
                    FocusEditableTile(
                        block: block,
                        index: index,
                        totalCount: displayedBlocks.count,
                        editing: editing,
                        busy: shell.homeBusy || shell.away,
                        drag: isDragged ? dragSession : (isSettling ? settling : nil),
                        settling: isSettling,
                        highlighted: highlighted == block.id,
                        activeDragToken: dragSession?.token,
                        theme: theme,
                        remove: {
                            removeTrigger += 1
                            withAnimation(Self.focusSpring) {
                                save(HomeLayout(blocks: home.layout.blocks.filter { $0.id != block.id }), home: home)
                            }
                        },
                        customize: { customizing = block },
                        accessibleMove: { destination in
                            var moved = visibleBlocks
                            guard let source = moved.firstIndex(where: { $0.id == block.id }),
                                  moved.indices.contains(destination),
                                  source != destination
                            else { return }
                            let item = moved.remove(at: source)
                            moved.insert(item, at: destination)
                            dragSwapTrigger += 1
                            withAnimation(Self.focusSpring) {
                                save(home.layout.reordering(moved), home: home)
                            }
                        },
                        onDragLift: {
                            beginDrag(blockId: block.id, visibleBlocks: visibleBlocks, home: home)
                        },
                        onDragMove: { token, startViewportPoint, viewportPoint in
                            updateDrag(token: token, startViewportPoint: startViewportPoint, viewportPoint: viewportPoint)
                        },
                        onDragCommit: { token, finalViewportPoint in
                            commitDrag(token: token, finalViewportPoint: finalViewportPoint, home: home)
                        },
                        onDragCancel: { token in
                            cancelActiveDrag(matching: token)
                        }
                    ) {
                        card(block, shown: shown)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(.rect(cornerRadius: FocusTileMetrics.cornerRadius))
                            .contextMenu { if !editing { focusActions(block) } }
                    }
                    .onGeometryChange(for: CGFloat.self) { proxy in
                        proxy.size.height
                    } action: { height in
                        if abs((measuredHeights[block.id] ?? 0) - height) > 0.5 {
                            measuredHeights[block.id] = height
                        }
                    }
                    .id(block.id)
                    .scaleEffect(pendingReveal == block.id && !reduceMotion ? 0.9 : 1)
                    .layoutValue(key: FocusBlockCompactKey.self, value: block.compact)
                    .transition(
                        .asymmetric(
                            insertion: .scale(scale: 0.88).combined(with: .opacity),
                            removal: .scale(scale: 0.72).combined(with: .opacity)
                        )
                    )
                    .offset(isDragged || isSettling ? correction : .zero)
                    .zIndex(isDragged ? 100 : (isSettling ? 90 : 2))
                }
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.width
            } action: { width in
                if abs(gridWidth - width) > 0.5 {
                    gridWidth = width
                }
            }
            .scrollTargetLayout()
            .animation(reduceMotion ? nil : (dragSession != nil ? Self.swapSpring : Self.focusSpring), value: displayedBlocks)
        }
    }

    @ViewBuilder private func card(_ block: HomeBlock, shown: Overview) -> some View {
        if editing && !visible(block, in: shown) {
            VStack(spacing: 5) {
                Text(block.title).font(.headline)
                Text("When available").font(.caption).foregroundStyle(theme.muted)
            }
            .frame(maxWidth: .infinity, minHeight: block.compact ? FocusTileMetrics.compactHeight : 86)
            .focusCard(theme)
        } else if block.isOwnDoses {
            if let today = shell.currentToday { DosesCard(shell: shell, today: today) }
        } else if block.isOwnSignals {
            SignalsCard(shell: shell)
        } else if let subject = block.widgetKind {
            FocusWidgetCard(shell: shell, subject: subject, style: block.look, family: block.focusSize.family)
        } else {
            standardCard(block, shown: shown)
        }
    }

    @ViewBuilder private func standardCard(_ block: HomeBlock, shown: Overview) -> some View {
        switch block.kind {
        case "widget":
            LabeledContent(block.title, value: "iPhone widget")
                .padding().focusCard(theme)
        case "needs":
            needsYouCard(block: block, documents: shown.needsYou.documents,
                         followUps: shown.needsYou.followUps.filter { $0.state != "coming_up" })
        case "upcoming":
            comingUpCard(block: block, items: shown.needsYou.upcoming)
        case "recent": recentCard(shown.recent)
        case "signal": signalCard(block)
        default: EmptyView()
        }
    }

    // MARK: - Header

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Focus")
                    .font(.system(size: 32, weight: .bold))
                    .foregroundStyle(theme.ink)
                HStack(spacing: 5) {
                    Text(Words.shortToday(now))
                    Text("·")
                    SyncCaption(shell: shell)
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(theme.muted)
                .lineLimit(1)
            }
            Spacer(minLength: 8)
            if shell.home != nil && shell.overview != nil {
                Button { enterEditing() } label: {
                    Image(systemName: "pencil")
                        .font(.title3)
                        .foregroundStyle(theme.muted.opacity(0.5))
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Edit Focus")
            }
        }
        .padding(.horizontal, 2)
    }

    // MARK: - Empty First-Run State

    private var emptyFirstRunCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Nothing waiting today")
                .font(.headline)
                .foregroundStyle(theme.ink)
            Text("Tell Rufi something or add a document to start your health record.")
                .font(.subheadline)
                .foregroundStyle(theme.muted)
            HStack(spacing: 10) {
                Button {
                    shell.openChat(focus: true)
                } label: {
                    Label("Tell Rufi", systemImage: "bubble.left.and.bubble.right")
                        .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)

                Button {
                    go(Place.documents.path(person))
                } label: {
                    Label("Documents", systemImage: "doc.text")
                        .font(.subheadline.weight(.medium))
                }
                .buttonStyle(.bordered)
            }
            .padding(.top, 2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18)
        .focusCard(theme)
    }

    // MARK: - Today's signals

    private func bento(_ block: HomeBlock) -> HealthBentoMetric? {
        guard let metric = HealthBentoMetric.allCases.first(where: { $0.deviceMetricKey == block.id }) else { return nil }
        return day?.value(for: metric) == nil ? nil : metric
    }

    @ViewBuilder private func signalCard(_ block: HomeBlock) -> some View {
        if let metric = bento(block), let day {
            Button {
                shell.openMetric(
                    metric,
                    grain: .day,
                    day: day.localDate,
                    week: history.weeks.last?.id ?? "",
                    month: history.months.last?.id ?? ""
                )
            } label: {
                HealthBentoCardView(
                    display: history.bentoDisplay(for: metric, day: day),
                    theme: theme,
                    dark: colorScheme == .dark,
                    wide: !block.compact,
                    editing: editing
                )
            }
            .buttonStyle(.plain)
        } else {
            Button {
                if let metricKey = block.metric, SignalCatalogItem.byKey(metricKey) != nil {
                    go(Navigator.signalPath(person, metric: metricKey))
                } else {
                    shell.openSignals()
                }
            } label: {
                FocusSignalTile(block: block, signals: signals, theme: theme, editing: editing)
            }
            .buttonStyle(.plain)
        }
    }

    private func cardTitle(_ title: String) -> some View {
        Text(title).font(.headline).foregroundStyle(theme.ink).accessibilityAddTraits(.isHeader)
    }

    // MARK: - Needs You Card

    private func needsYouCard(block: HomeBlock, documents: [Overview.Waiting], followUps: [Overview.Need]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            cardTitle("Needs you").padding(.bottom, 6)
            ForEach(Array(documents.enumerated()), id: \.element.id) { index, waiting in
                let document = shell.document(waiting.id)
                let name = document?.name ?? waiting.name
                if index > 0 { rowDivider }
                FocusRow(title: name, detail: Words.waits(waiting, date: document?.date, now: now)) {
                    RowIcon(symbol: document?.isPhoto == true ? "photo" : "doc.text")
                } open: { go("/people/\(person)/documents/\(waiting.id)") }
                .contextMenu {
                    Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([Chip(type: "document", id: waiting.id, label: name)]) } }
                    focusActions(block)
                }
            }
            ForEach(Array(followUps.enumerated()), id: \.element.followUp.id) { index, need in
                let title = need.followUp.title ?? ""
                if index > 0 || !documents.isEmpty { rowDivider }
                FocusRow(title: title, detail: Words.needs(need, now: overviewAt)) {
                    RowIcon(symbol: "clock")
                } open: { go("/people/\(person)/follow-ups?open=\(need.followUp.id)") }
                .contextMenu {
                    Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([Chip(record: "follow_up", id: need.followUp.id, label: title)]) } }
                    focusActions(block)
                }
            }
        }
        .padding(16)
        .focusCard(theme)
    }

    private var rowDivider: some View { Divider().padding(.leading, 46) }

    // MARK: - Coming Up Card

    private func comingUpCard(block: HomeBlock, items: [RecordRow]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                cardTitle("Coming up")
                Spacer()
                Button("All") { go(Place.followUps.path(person)) }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.accentInk)
            }
            .padding(.bottom, 6)
            ForEach(Array(items.enumerated()), id: \.element.id) { index, row in
                let visit = row.kind == "visit"
                let words = visit ? Words.visitWords(row, now: overviewAt)
                    : (title: row.title ?? "", detail: Words.needs(.init(state: "coming_up", followUp: row), now: overviewAt))
                if index > 0 { rowDivider }
                FocusRow(title: words.title, detail: words.detail) {
                    if visit, let date = row.date { DateIcon(date: date.date) } else { RowIcon(symbol: "clock") }
                } open: { go(visit ? "/people/\(person)/visits/\(row.id)" : "/people/\(person)/follow-ups?open=\(row.id)") }
                .contextMenu {
                    Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([Chip(record: row.kind, id: row.id, label: words.title)]) } }
                    focusActions(block)
                }
            }
        }
        .padding(16)
        .focusCard(theme)
    }

    // MARK: - Recent Saves Card

    private func recentCard(_ changes: [Overview.Change]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Recent saves")
                .font(.headline)
                .foregroundStyle(theme.ink)
            ForEach(Array(changes.enumerated()), id: \.element.id) { index, change in
                if index > 0 { Divider() }
                TodayRecentRow(change: change, now: now)
            }
        }
        .padding(16)
        .focusCard(theme)
    }

    private func go(_ path: String) {
        Task { await shell.go(path) }
    }
}

// MARK: - Shared Synced Metric Card & Sparklines (Used by Focus & Signals)

struct HealthBentoCardView: View {
    let display: BentoCardDisplay
    let theme: Theme
    let dark: Bool
    var previewDate: String?
    var wide = false
    var editing = false

    var body: some View {
        FocusSignalCardView(
            title: display.metric.title,
            symbol: display.metric.symbol,
            tint: display.metric.color(dark: dark),
            primaryValue: display.primaryValue,
            unit: display.unit,
            subtitle: previewDate ?? display.subtitle,
            badge: previewDate == nil ? display.badge : nil,
            sparkline: display.sparkline,
            usesLineChart: display.metric.usesLineChart,
            highlightIndex: display.highlightIndex,
            wide: wide,
            showChevron: previewDate == nil,
            editing: editing,
            theme: theme
        )
    }
}

struct MiniBarSparkline: View {
    let values: [Double?]
    let color: Color
    let highlightIndex: Int?

    var body: some View {
        Canvas { context, size in
            let count = values.count
            guard count > 0, size.width > 0, size.height > 0 else { return }
            let gap: CGFloat = 4
            let barWidth = max(3, (size.width - gap * CGFloat(count - 1)) / CGFloat(count))

            guard values.contains(where: { $0 != nil }) else {
                for idx in 0..<count {
                    let x = CGFloat(idx) * (barWidth + gap)
                    let rect = CGRect(x: x, y: size.height - 4, width: barWidth, height: 4)
                    context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(color.opacity(0.14)))
                }
                return
            }

            // Drawn from zero, as the same days are in a widget.
            let paths = SparkPaths(values, in: size, mode: "bars", spacing: gap, highlight: highlightIndex)
            context.fill(paths.bars, with: .color(color.opacity(0.34)))
            context.fill(paths.accent, with: .color(color.opacity(0.96)))
            context.stroke(paths.ticks, with: .color(color.opacity(0.5)), lineWidth: 1.5)
            context.fill(paths.gaps, with: .color(color.opacity(0.4)))
        }
        .accessibilityHidden(true)
    }
}

struct MiniLineSparkline: View {
    let values: [Double?]
    let color: Color
    let cardFill: Color

    var body: some View {
        Canvas { context, size in
            guard size.width > 0, size.height > 0 else { return }
            let measured = values.compactMap { $0 }
            guard !measured.isEmpty else {
                var base = Path()
                base.move(to: CGPoint(x: 4, y: size.height - 6))
                base.addLine(to: CGPoint(x: size.width - 4, y: size.height - 6))
                context.stroke(base, with: .color(color.opacity(0.18)), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                return
            }

            let minVal = (measured.min() ?? 0) - 1.5
            let maxVal = (measured.max() ?? 1) + 1.5
            let span = max(1.0, maxVal - minVal)
            let lastIndex = values.lastIndex { $0 != nil }
            for run in values.indices.split(whereSeparator: { values[$0] == nil }) {
                let points = run.compactMap { index -> CGPoint? in
                    guard let value = values[index] else { return nil }
                    let x = values.count == 1 ? size.width / 2
                        : 4 + CGFloat(index) / CGFloat(values.count - 1) * (size.width - 8)
                    let y = size.height - 5 - CGFloat((value - minVal) / span) * (size.height - 10)
                    return CGPoint(x: x, y: y)
                }
                guard let first = points.first, let last = points.last else { continue }
                if points.count > 1 {
                    var line = Path()
                    line.addLines(points)
                    var area = line
                    area.addLine(to: CGPoint(x: last.x, y: size.height))
                    area.addLine(to: CGPoint(x: first.x, y: size.height))
                    area.closeSubpath()
                    context.fill(area, with: .color(color.opacity(0.12)))
                    context.stroke(line, with: .color(color), style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                }
                if points.count == 1 || run.last == lastIndex {
                    let dot = Path(ellipseIn: CGRect(x: last.x - 3.2, y: last.y - 3.2, width: 6.4, height: 6.4))
                    context.fill(dot, with: .color(cardFill))
                    context.stroke(dot, with: .color(color), lineWidth: 2)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// Soft pastel-tinted rounded-square SF Symbol badge shared by Focus & My Health.
struct IconBadge: View {
    let symbol: String
    let tint: Color
    var size: CGFloat = 30

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.48, weight: .semibold))
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(tint.opacity(0.14), in: .rect(cornerRadius: 8))
    }
}

// MARK: - Focus Subcomponents

extension Today.Dose.Shown {
    /// Taken, on this iPhone or already on the Mac.
    var isTaken: Bool {
        switch self {
        case let .pending(log): log.state == .taken
        case let .logged(log): log.state == "taken"
        case .open: false
        }
    }
}

/// Today's doses, on Focus and Medicines. As tall as what it holds: the
/// doses still to take first, by time, then each one done on a quiet line.
struct DosesCard: View {
    let shell: Shell
    let today: Today
    /// Why the last log couldn't be kept, in a few words.
    @State private var problem: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let theme = shell.theme
        let doses = today.doses.map { ($0, $0.shown(day: today.day, pairing: shell.pairing, outbox: shell.outbox)) }
        let open = doses.filter { $0.1.0 == .open }
        let done = doses.filter { $0.1.0 != .open }
        let taken = done.count { $0.1.0.isTaken }
        let log = { (dose: Today.Dose, state: UnsentLog.State) in
            guard !today.isOver(at: .now) else { return }
            withAnimation(reduceMotion ? nil : .snappy) { problem = nil }
            Task { problem = await shell.log(state, medicine: dose.medicine, doseAt: "\(today.day)T\(dose.at)") }
        }
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("Today's doses").font(.headline).foregroundStyle(theme.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                HStack(spacing: 3) {
                    ForEach(0..<doses.count, id: \.self) { index in
                        if index < taken { Circle().fill(theme.accent) } else { Circle().strokeBorder(theme.markInk, lineWidth: 1) }
                    }
                    .frame(width: 8, height: 8)
                }
                .accessibilityHidden(true)
                Text("\(taken) of \(doses.count)").font(.footnote.monospacedDigit()).foregroundStyle(theme.muted)
                    .accessibilityLabel("\(taken) of \(doses.count) taken")
            }
            .padding(.bottom, 4)
            if let problem {
                Text(problem).font(.footnote).foregroundStyle(theme.muted).padding(.vertical, 4)
            }
            ForEach(Array(open.enumerated()), id: \.element.0.key) { index, item in
                OpenDoseRow(shell: shell, dose: item.0, refused: item.1.refused,
                            showsTime: index == 0 || open[index - 1].0.at != item.0.at) { log(item.0, $0) }
            }
            if !open.isEmpty, !done.isEmpty { Divider().padding(.vertical, 6) }
            ForEach(done, id: \.0.key) { item in
                DoneDoseRow(shell: shell, dose: item.0, shown: item.1.0) { log(item.0, .cleared) }
            }
        }
        .padding(16)
        .focusCard(theme)
    }
}

/// A dose still to take: its everyday name in full, how much, and Take. Skip
/// is under touch and hold, and on the medicine's page.
private struct OpenDoseRow: View {
    let shell: Shell
    let dose: Today.Dose
    let refused: String?
    /// The first of the doses at its time says the time.
    let showsTime: Bool
    let log: (UnsentLog.State) -> Void
    @State private var haptic = 0
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let medicine = dose.medicine
        let large = size.isAccessibilitySize
        let layout = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        layout {
            if showsTime || !large {
                Text(dose.at)
                    .font(.body.weight(.semibold).monospacedDigit())
                    .foregroundStyle(shell.theme.ink)
                    .opacity(showsTime ? 1 : 0)
                    .frame(minWidth: 50, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(medicine.display_name ?? medicine.name ?? "").font(.body.weight(.semibold)).foregroundStyle(shell.theme.ink)
                let much = Words.much(medicine)
                if !much.isEmpty { Text(much).font(.subheadline).foregroundStyle(shell.theme.muted) }
                if let refused { Text(refused).font(.footnote).foregroundStyle(shell.theme.muted) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                haptic += 1
                log(.taken)
            } label: {
                Text("Take").font(.subheadline.weight(.semibold))
                    .foregroundStyle(shell.theme.accentInk)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 34)
                    .background(shell.theme.accentSoft, in: .capsule)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(.vertical, -5)
            .accessibilityLabel("Take \(medicine.display_name ?? medicine.name ?? "")")
        }
        .padding(.vertical, 8)
        .contentShape(.rect)
        .contextMenu {
            Button("Skip", systemImage: "forward") { log(.skipped) }
            Button("Open medicine", systemImage: "pills") { open() }
        }
        .accessibilityAction(named: "Skip") { log(.skipped) }
        .accessibilityAction(named: "Open medicine") { open() }
        .sensoryFeedback(.success, trigger: haptic)
    }

    private func open() {
        Task { await shell.go("/people/\(shell.pairing.person.id)/record/medicine_use?open=\(dose.medicine.id)") }
    }
}

/// A dose done, on one quiet line. Its mark opens Undo.
private struct DoneDoseRow: View {
    let shell: Shell
    let dose: Today.Dose
    let shown: Today.Dose.Shown
    let undo: () -> Void

    var body: some View {
        let words = words
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(words.time).monospacedDigit().frame(minWidth: 50, alignment: .leading)
            Text(dose.medicine.display_name ?? dose.medicine.name ?? "")
                .frame(maxWidth: .infinity, alignment: .leading)
            Menu {
                if canUndo { Button("Undo", systemImage: "arrow.uturn.backward", action: undo) }
                Button("Open medicine", systemImage: "pills") {
                    Task { await shell.go("/people/\(shell.pairing.person.id)/record/medicine_use?open=\(dose.medicine.id)") }
                }
            } label: {
                HStack(spacing: 4) {
                    if let note = words.note { Text(note) }
                    if shown.isTaken { Image(systemName: "checkmark").fontWeight(.semibold) }
                }
                .foregroundStyle(shell.theme.muted)
                .frame(minWidth: 44, minHeight: 36, alignment: .trailing)
                .contentShape(.rect)
            }
            .accessibilityLabel(words.note ?? "Taken")
        }
        .font(.subheadline)
        .foregroundStyle(shell.theme.muted)
    }

    private var canUndo: Bool { if case .logged = shown { true } else { false } }

    private var words: (time: String, note: String?) {
        switch shown {
        case let .logged(log): log.state == "taken" ? (log.takenAt.map { Words.clock($0) } ?? dose.at, nil) : (dose.at, "Skipped")
        case let .pending(log): (dose.at, log.state == .taken ? "Pending" : "\(Words.unsent(log)) · Pending")
        case .open: (dose.at, nil)
        }
    }
}

/// A row in a Focus card: a small picture, what it is and one quiet line.
private struct FocusRow<Icon: View>: View {
    let title: String
    let detail: String
    @ViewBuilder let icon: Icon
    let open: () -> Void
    @Environment(Theme.self) private var theme

    var body: some View {
        Opens(open: open) {
            HStack(spacing: 12) {
                icon.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body.weight(.medium)).foregroundStyle(theme.ink)
                    if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(theme.muted) }
                }
                .multilineTextAlignment(.leading)
            }
            .padding(.vertical, 8)
        }
    }
}

struct RowIcon: View {
    let symbol: String
    @Environment(Theme.self) private var theme

    var body: some View {
        Image(systemName: symbol).font(.system(size: 15)).foregroundStyle(theme.muted)
            .frame(width: 34, height: 34)
            .background(theme.band, in: .rect(cornerRadius: 9))
    }
}

/// A day as a small calendar leaf: "DEC 29".
private struct DateIcon: View {
    let date: String
    @Environment(Theme.self) private var theme

    var body: some View {
        let parts = Words.monthDay(String(date.prefix(10))).split(separator: " ")
        VStack(spacing: -1) {
            Text(parts.last?.uppercased() ?? "").font(.system(size: 9, weight: .semibold)).foregroundStyle(theme.muted)
            Text(parts.first ?? "").font(.system(size: 15, weight: .bold)).foregroundStyle(theme.ink)
        }
        .frame(width: 34, height: 34)
        .background(theme.band, in: .rect(cornerRadius: 9))
    }
}

private struct TodayRecentRow: View {
    let change: Overview.Change
    let now: Date
    @Environment(Theme.self) private var theme
    @State private var open = false

    var body: some View {
        Button {
            withAnimation(.snappy) { open.toggle() }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Words.summary(change.receipt))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(theme.ink)
                            .lineLimit(2)
                        Text(Words.savedAt(change.at, now: now))
                            .font(.caption)
                            .foregroundStyle(theme.muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                if open {
                    Text(Words.markdown(change.receipt))
                        .font(.subheadline)
                        .foregroundStyle(theme.ink)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

private struct FocusWidgetCard: View {
    let shell: Shell
    let subject: RufiWidgetKind
    let style: WidgetVisualStyle
    let family: WidgetFamily
    @State private var ui = WidgetUIStateSnapshot()
    @State private var problem: String?
    @State private var logged = 0
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let spec = subject.design(family, style: style).flatMap { WidgetSpecLibrary.specs[$0] } ?? .unavailable
        let snapshot = WidgetSnapshotPublisher.projection(shell, now: shell.clock)
        let providers = (snapshot?.providers(at: shell.clock) ?? [:]).merging(family.rufiFlags) { _, flag in flag }
        let widget = RufiWidgetView(spec: spec, providers: providers, localState: ui.state(for: spec, on: snapshot?.day),
            mode: .inApp(focus: true) { action in
                if action.kind == "local" {
                    withAnimation(.snappy) {
                        try? ui.apply(action, to: spec, providers: providers, accessibility: typeSize.isAccessibilitySize, focus: true)
                    }
                } else if let snapshot {
                    Task { problem = await shell.logFocusDose(action, snapshot: snapshot) { logged += 1 } }
                }
            }, contentMargin: WidgetFamily.rufiMargin)
            .frame(height: family == .systemLarge ? FocusTileMetrics.largeHeight : FocusTileMetrics.compactHeight)
            .clipShape(.rect(cornerRadius: FocusTileMetrics.cornerRadius, style: .continuous))
            .overlay { if style == .minimal { FocusHairline(theme: shell.theme) } }
            .sensoryFeedback(.success, trigger: logged)
            .environment(\.openURL, OpenURLAction { url in
                guard let route = WidgetRoute(incoming: url) else { return .discarded }
                Task { await shell.openWidgetRoute(route) }
                return .handled
            })
        if subject == .sleep, let route = spec.widgetURL {
            Button { Task { await shell.openWidgetRoute(route) } } label: { widget }
                .buttonStyle(.plain)
        } else {
            widget
        }
        if let problem { Text(problem).font(.footnote) }
    }
}

extension Shell {
    /// `kept` runs once the log is safe on this iPhone, before it is sent.
    func logFocusDose(_ action: WidgetAction, snapshot: RufiWidgetSnapshot, now: Date = .now,
                      kept: () -> Void = {}) async -> String? {
        guard !ended, pairing.widgetScope == snapshot.ownerScope,
              let today = today?.on(now), today.day == snapshot.day, today.zone == snapshot.zone,
              let shown = snapshot.doses?.first(where: { $0.id == action.payload && $0.action == action }) else { return nil }
        let matches = today.doses.filter { $0.medicine.id == shown.medicineId && $0.at == shown.time }
        guard matches.count == 1, let dose = matches.first,
              (dose.medicine.display_name ?? dose.medicine.name) == shown.name, dose.medicine.strength == shown.strength,
              dose.medicine.amount == shown.amount else { return nil }
        let state: UnsentLog.State
        switch (action.value, dose.shown(day: today.day, pairing: pairing, outbox: outbox).0) {
        case ("taken", .open): state = .taken
        case ("cleared", .logged(let log)) where log.state == "taken": state = .cleared
        default: return nil
        }
        return await log(state, medicine: dose.medicine, doseAt: today.day + "T" + dose.at,
                         holding: HeldDose(id: shown.id, day: today.day, from: now), kept: kept)
    }
}
