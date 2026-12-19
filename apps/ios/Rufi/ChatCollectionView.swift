import SwiftUI
import UIKit

extension EnvironmentValues {
    /// True while `ChatCollectionView` measures a hosted SwiftUI row offscreen.
    @Entry var isMeasuringRow = false
    /// Proposed content width while measuring a hosted SwiftUI row offscreen.
    @Entry var measuringRowWidth: CGFloat? = nil
}

/// Pure, deterministic scroll-anchor calculations for the upright `UICollectionView`
/// chat engine so resizing rows, prepending older history, and keyboard transitions
/// keep visible content locked with `0.0 pt` drift.
nonisolated enum ChatAnchorMath {
    /// Adjusts `contentOffset.y` when a row changes height by `deltaHeight`.
    /// When the resized row ends strictly above the viewport's visible top edge
    /// (`changedRowMaxYBefore <= currentOffsetY + topInset + 1`), shifts offset by
    /// `deltaHeight` so visible content moves by `0.0 pt`. Otherwise returns
    /// `currentOffsetY` untouched.
    static func adjustedOffsetForRowHeightChange(
        currentOffsetY: CGFloat,
        topInset: CGFloat,
        viewportHeight: CGFloat,
        contentHeightBefore: CGFloat,
        changedRowMaxYBefore: CGFloat,
        deltaHeight: CGFloat
    ) -> CGFloat {
        _ = viewportHeight
        _ = contentHeightBefore
        guard abs(deltaHeight) > 0.01 else { return currentOffsetY }
        if changedRowMaxYBefore <= currentOffsetY + topInset + 1 {
            return currentOffsetY + deltaHeight
        }
        return currentOffsetY
    }

    /// Adjusts `contentOffset.y` after prepending older rows above an anchor row
    /// so the anchor's exact fractional pixel position in the viewport is preserved.
    static func adjustedOffsetForPrepend(
        anchorTopBefore: CGFloat,
        anchorTopAfter: CGFloat,
        currentOffsetY: CGFloat
    ) -> CGFloat {
        currentOffsetY + (anchorTopAfter - anchorTopBefore)
    }

    /// Adjusts `contentOffset.y` when the bottom inset changes (keyboard opening/closing
    /// or composer resizing):
    /// - Pinned chats stay locked at the bottom (`maxOffsetY`).
    /// - Unpinned chats shift up by the shrink delta (clamped to `[minOffsetY, maxOffsetY]`)
    ///   so the keyboard never covers what the reader is viewing, and recover cleanly
    ///   from overscroll when the viewport grows again.
    static func adjustedOffsetForViewportShrink(
        currentOffsetY: CGFloat,
        topInset: CGFloat,
        bottomInsetBefore: CGFloat,
        bottomInsetAfter: CGFloat,
        contentHeight: CGFloat,
        viewportHeight: CGFloat,
        pinned: Bool
    ) -> CGFloat {
        let minOffsetY = -topInset
        let maxOffsetY = max(minOffsetY, contentHeight - viewportHeight + bottomInsetAfter)
        if pinned {
            return maxOffsetY
        }
        let delta = bottomInsetAfter - bottomInsetBefore
        if delta > 0 {
            return min(maxOffsetY, max(minOffsetY, currentOffsetY + delta))
        }
        if delta < 0 {
            return min(maxOffsetY, max(minOffsetY, currentOffsetY))
        }
        return currentOffsetY
    }
}

/// Critically damped scalar scroll spring (`ω = 18/s`, 264 ms to 95%, zero bounce)
/// for Gel Flow live streaming motion. Keeps a fractional accumulator independent
/// of pixel rounding, preserves velocity across growing targets, clamps velocity
/// against overshooting a nearer target, and accepts shrinks immediately.
nonisolated struct GelScrollSpring: Equatable, Sendable {
    static let defaultOmega: Double = 18.0
    static let settleDistance: Double = 0.25
    static let settleVelocity: Double = 5.0
    static let minDt: Double = 1.0 / 240.0
    static let maxDt: Double = 1.0 / 20.0

    let omega: Double
    private(set) var position: Double = 0
    private(set) var velocity: Double = 0
    private(set) var target: Double = 0
    private(set) var isActive: Bool = false

    init(omega: Double = Self.defaultOmega) {
        self.omega = omega
    }

    enum RetargetOutcome: Equatable, Sendable {
        case chasing
        case snapped(Double)
    }

    /// Starts or retargets the spring toward `newTarget` (absolute bottom offset).
    /// Returns `.snapped(newTarget)` when the target shrank below current position,
    /// did not grow, or is already within settle thresholds.
    @discardableResult
    mutating func retarget(to newTarget: Double, currentOffset: Double) -> RetargetOutcome {
        if !isActive {
            if newTarget <= currentOffset || abs(newTarget - currentOffset) < Self.settleDistance {
                position = newTarget
                velocity = 0
                target = newTarget
                isActive = false
                return .snapped(newTarget)
            }
            position = currentOffset
            velocity = 0
            target = newTarget
            isActive = true
            return .chasing
        }

        if newTarget <= position {
            position = newTarget
            velocity = 0
            target = newTarget
            isActive = false
            return .snapped(newTarget)
        }

        target = newTarget
        let d = position - target
        velocity = min(max(velocity, 0.0), -omega * d)
        if abs(target - position) < Self.settleDistance && abs(velocity) < Self.settleVelocity {
            position = target
            velocity = 0
            isActive = false
            return .snapped(target)
        }
        return .chasing
    }

    /// Advances the spring by `dt` seconds (clamped to `[1/240, 1/20]` so suspension
    /// never replays a giant jump). Returns the next fractional offset and whether
    /// the spring has settled on `target`.
    @discardableResult
    mutating func step(dt rawDt: Double) -> (position: Double, settled: Bool) {
        guard isActive else {
            return (position, true)
        }
        let dt = min(max(rawDt, Self.minDt), Self.maxDt)
        let d = position - target
        if d >= 0 {
            position = target
            velocity = 0
            isActive = false
            return (target, true)
        }
        velocity = min(max(velocity, 0.0), -omega * d)
        let b = velocity + omega * d
        let e = exp(-omega * dt)
        let nextX = target + (d + b * dt) * e
        let nextV = (velocity - omega * b * dt) * e
        position = min(target, nextX)
        velocity = max(0.0, nextV)
        if abs(target - position) < Self.settleDistance && abs(velocity) < Self.settleVelocity {
            position = target
            velocity = 0
            isActive = false
            return (target, true)
        }
        return (position, false)
    }

    /// Stops any active chase immediately, preserving `position` and clearing velocity.
    mutating func stop() {
        velocity = 0
        isActive = false
    }

    /// Subtle downward yield (`min(3, 0.003 * v) pt`) for the floating `Writing…` tail copy.
    var tailYieldOffset: Double {
        guard isActive else { return 0 }
        return min(3.0, max(0.0, 0.003 * velocity))
    }
}

/// Identity and size of the bottommost transcript content so only bottom growth
/// triggers auto-scroll while pinned.
struct ChatBottomKey: Equatable {
    let lastLine: Transcript.Line?
    let lastLineLength: Int
    let outgoingIDs: [String]
    let starting: Bool

    static func advanced(from old: ChatBottomKey?, to now: ChatBottomKey) -> Bool {
        guard let old else { return false }
        return (now.lastLine != old.lastLine && now.lastLine != nil)
            || (now.lastLine == old.lastLine && now.lastLineLength > old.lastLineLength)
            || (now.outgoingIDs.last != old.outgoingIDs.last && !now.outgoingIDs.isEmpty)
            || (now.starting && !old.starting)
    }
}

/// One flat row in the upright `UICollectionView` chat transcript.
struct ChatCollectionRow: Identifiable {
    enum ID: Hashable, Sendable {
        case earlier
        case line(Transcript.Line)
        case replyBlock(entryId: String, blockIndex: Int)
        case streamingVisualPlaceholder(entryId: String)
        case streamingTail(turnId: String)
        case outgoing(String)
        case starting
    }

    enum Payload {
        case earlier(ChatModel.Older)
        case dayDivider(words: String)
        case plainMessageBubble(text: String)
        case collapsedActivity(turnId: String, label: String)
        case nativeMarkdown(entryId: String, blockIndex: Int, text: String)
        case codeBlock(entryId: String, blockIndex: Int, code: String)
        case markdownTable(entryId: String, blockIndex: Int, text: String)
        case complexMarkdown(entryId: String, blockIndex: Int, text: String, visualOffset: Int)
        case visual(entryId: String, blockIndex: Int, html: String, visualIndex: Int)
        case streamingVisualPlaceholder(entryId: String)
        case streamingTail(label: String)
        case activity(turn: Turn, steps: [Entry], running: Bool, unfolded: Bool, since: Date?)
        case line(Transcript.Line)
        case outgoing(ChatModel.Outgoing, away: Bool)
        case starting(Date)

        enum CellKind: Equatable {
            case dayDivider
            case plainMessageBubble
            case collapsedActivity
            case nativeMarkdown
            case codeBlock
            case markdownTable
            case visual
            case streamingVisualPlaceholder
            case streamingTail
            case hosted
        }

        var cellKind: CellKind {
            switch self {
            case .dayDivider: .dayDivider
            case .plainMessageBubble: .plainMessageBubble
            case .collapsedActivity: .collapsedActivity
            case .nativeMarkdown: .nativeMarkdown
            case .codeBlock: .codeBlock
            case .markdownTable: .markdownTable
            case .visual: .visual
            case .streamingVisualPlaceholder: .streamingVisualPlaceholder
            case .streamingTail: .streamingTail
            case .earlier, .complexMarkdown, .activity, .line, .outgoing, .starting: .hosted
            }
        }
    }

    let id: ID
    /// Fingerprint of visible content so unchanged rows skip re-measurement and cell updates.
    let signature: Int
    let payload: Payload

    var isContentAnchor: Bool {
        switch id {
        case .earlier, .starting, .streamingTail:
            return false
        case let .line(line):
            if case .day = line { return false }
            return true
        case .replyBlock, .streamingVisualPlaceholder, .outgoing:
            return true
        }
    }
}

/// Explicit-frame vertical layout for the upright chat transcript.
/// Stores exact cached heights per row ID so scrolling never triggers self-sizing jumps.
@MainActor
final class ChatTranscriptLayout: UICollectionViewLayout {
    static let horizontalPadding: CGFloat = 16
    static let rowSpacing: CGFloat = 12
    static let bottomPadding: CGFloat = 12

    var topPadding: CGFloat = 16

    private(set) var rowIDs: [ChatCollectionRow.ID] = []
    private(set) var frames: [CGRect] = []
    private(set) var indexByID: [ChatCollectionRow.ID: Int] = [:]
    private(set) var heights: [ChatCollectionRow.ID: CGFloat] = [:]
    private var attributesCache: [UICollectionViewLayoutAttributes] = []
    private(set) var contentSize: CGSize = .zero
    private(set) var lastLayoutWidth: CGFloat = 0
    private var pendingUpdate: (rowIDs: [ChatCollectionRow.ID], updatedHeights: [ChatCollectionRow.ID: CGFloat], width: CGFloat)?

    var contentWidth: CGFloat {
        max(0, lastLayoutWidth - Self.horizontalPadding * 2)
    }

    func frame(for id: ChatCollectionRow.ID) -> CGRect? {
        guard let index = indexByID[id], index < frames.count else { return nil }
        return frames[index]
    }

    /// Stages a layout update to be committed in `prepare()` during
    /// `UICollectionView.performBatchUpdates`, keeping old layout attributes
    /// aligned with UIKit's pre-update data model until the insert commits.
    func stageUpdate(
        rowIDs: [ChatCollectionRow.ID],
        updatedHeights: [ChatCollectionRow.ID: CGFloat],
        width: CGFloat
    ) {
        pendingUpdate = (rowIDs, updatedHeights, width)
    }

    func commitPendingUpdateIfNeeded() {
        guard let pending = pendingUpdate else { return }
        pendingUpdate = nil
        applyUpdate(rowIDs: pending.rowIDs, updatedHeights: pending.updatedHeights, width: pending.width)
    }

    func update(
        rowIDs: [ChatCollectionRow.ID],
        updatedHeights: [ChatCollectionRow.ID: CGFloat],
        width: CGFloat
    ) {
        pendingUpdate = nil
        applyUpdate(rowIDs: rowIDs, updatedHeights: updatedHeights, width: width)
        invalidateLayout()
    }

    private func applyUpdate(
        rowIDs: [ChatCollectionRow.ID],
        updatedHeights: [ChatCollectionRow.ID: CGFloat],
        width: CGFloat
    ) {
        self.rowIDs = rowIDs
        self.lastLayoutWidth = width

        let activeSet = Set(rowIDs)
        var nextHeights: [ChatCollectionRow.ID: CGFloat] = [:]
        nextHeights.reserveCapacity(rowIDs.count)
        for id in activeSet {
            if let measured = updatedHeights[id] {
                nextHeights[id] = max(1, measured.rounded(.up))
            } else if let existing = heights[id] {
                nextHeights[id] = existing
            } else {
                nextHeights[id] = 44
            }
        }
        heights = nextHeights
        rebuildFrames()
    }

    override func prepare() {
        super.prepare()
        commitPendingUpdateIfNeeded()
    }

    @discardableResult
    func updateHeight(_ newHeight: CGFloat, for id: ChatCollectionRow.ID) -> (oldMaxY: CGFloat, delta: CGFloat)? {
        guard let index = indexByID[id], index < frames.count else { return nil }
        let clamped = max(1, newHeight.rounded(.up))
        let oldHeight = frames[index].height
        guard abs(clamped - oldHeight) > 1 else { return nil }
        let oldMaxY = frames[index].maxY
        let delta = clamped - oldHeight
        heights[id] = clamped
        frames[index].size.height = clamped
        attributesCache[index].frame = frames[index]
        if index + 1 < frames.count {
            for i in (index + 1)..<frames.count {
                frames[i].origin.y += delta
                attributesCache[i].frame = frames[i]
            }
        }
        contentSize.height = max(0, contentSize.height + delta)
        invalidateLayout()
        return (oldMaxY, delta)
    }

    /// Applies a batch of row height updates in a single forward frame shift
    /// and a single `invalidateLayout()` call.
    @discardableResult
    func updateHeights(_ updates: [ChatCollectionRow.ID: CGFloat]) -> (oldMaxY: CGFloat, delta: CGFloat)? {
        guard !updates.isEmpty, !frames.isEmpty else { return nil }
        var earliestIndex = Int.max
        var earliestOldMaxY: CGFloat = 0
        var totalDelta: CGFloat = 0
        var deltasByIndex: [Int: CGFloat] = [:]
        deltasByIndex.reserveCapacity(updates.count)

        for (id, newHeight) in updates {
            guard let index = indexByID[id], index < frames.count else { continue }
            let clamped = max(1, newHeight.rounded(.up))
            let oldHeight = frames[index].height
            guard abs(clamped - oldHeight) > 1 else { continue }
            let delta = clamped - oldHeight
            if index < earliestIndex {
                earliestIndex = index
                earliestOldMaxY = frames[index].maxY
            }
            heights[id] = clamped
            frames[index].size.height = clamped
            deltasByIndex[index] = delta
            totalDelta += delta
        }

        guard !deltasByIndex.isEmpty, earliestIndex < frames.count else { return nil }

        var runningShift: CGFloat = 0
        for i in earliestIndex..<frames.count {
            if runningShift != 0 {
                frames[i].origin.y += runningShift
            }
            attributesCache[i].frame = frames[i]
            if let delta = deltasByIndex[i] {
                runningShift += delta
            }
        }
        contentSize.height = max(0, contentSize.height + totalDelta)
        invalidateLayout()
        return (earliestOldMaxY, totalDelta)
    }

    private func rebuildFrames() {
        let itemWidth = max(0, lastLayoutWidth - Self.horizontalPadding * 2)
        frames.removeAll(keepingCapacity: true)
        indexByID.removeAll(keepingCapacity: true)
        attributesCache.removeAll(keepingCapacity: true)
        frames.reserveCapacity(rowIDs.count)
        attributesCache.reserveCapacity(rowIDs.count)

        var y = topPadding
        for (index, id) in rowIDs.enumerated() {
            let h = heights[id] ?? 44
            let frame = CGRect(x: Self.horizontalPadding, y: y, width: itemWidth, height: h)
            frames.append(frame)
            indexByID[id] = index
            let attrs = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: index, section: 0))
            attrs.frame = frame
            attributesCache.append(attrs)
            y += h + Self.rowSpacing
        }
        let totalHeight = rowIDs.isEmpty ? 0 : (y - Self.rowSpacing + Self.bottomPadding)
        contentSize = CGSize(width: lastLayoutWidth, height: totalHeight)
    }

    override var collectionViewContentSize: CGSize {
        contentSize
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        guard !frames.isEmpty else { return [] }
        // Binary search for the first frame whose maxY >= rect.minY.
        var low = 0
        var high = frames.count
        while low < high {
            let mid = (low + high) / 2
            if frames[mid].maxY < rect.minY {
                low = mid + 1
            } else {
                high = mid
            }
        }
        var result: [UICollectionViewLayoutAttributes] = []
        var i = low
        while i < frames.count, frames[i].minY <= rect.maxY {
            result.append(attributesCache[i])
            i += 1
        }
        return result
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard indexPath.section == 0, indexPath.item < attributesCache.count else { return nil }
        return attributesCache[indexPath.item]
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        abs(newBounds.width - lastLayoutWidth) > 0.5
    }
}

/// Upright UIKit `UICollectionView` chat engine replacing SwiftUI `ScrollView` + `LazyVStack`.
/// All scroll state lives in `Coordinator` so dragging and coasting trigger zero `ChatView.body` evaluations.
struct ChatCollectionView: UIViewRepresentable {
    let shell: Shell
    let chat: ChatModel
    let sheet: Bool
    let rows: [ChatCollectionRow]
    let bottomKey: ChatBottomKey
    // Capture the send event with its rows. Reading the observable model in
    // updateUIView can see a newer send before SwiftUI supplies its bubble.
    var sends = 0
    var composerMessageID: String?
    var scrollToTopTrigger = 0
    let canLoadOlder: Bool
    let topInset: CGFloat
    let bottomInset: CGFloat
    let dark: Bool
    let fontSize: CGFloat
    let contentSizeCategory: UIContentSizeCategory
    let onOpenStep: (Step) -> Void
    let onOpenQuestion: (Chip) -> Void
    let onExpandVisual: (String) -> Void
    var onOpenVisual: (String) -> Void = { _ in }
    var onAskVisual: (String) -> Void = { _ in }
    var activityToggles: [String: (running: Bool, open: Bool)] = [:]
    var onToggleActivity: (String, Bool, Bool) -> Void = { _, _, _ in }

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> ChatUICollectionView {
        context.coordinator.makeCollectionView()
    }

    func updateUIView(_ collectionView: ChatUICollectionView, context: Context) {
        context.coordinator.applyUpdate(self)
    }

    static func dismantleUIView(_ uiView: ChatUICollectionView, coordinator: Coordinator) {
        coordinator.tearDown()
    }

    // MARK: - Coordinator

    @MainActor
    final class Coordinator: NSObject, UICollectionViewDataSource, UICollectionViewDataSourcePrefetching, UICollectionViewDelegate, UIGestureRecognizerDelegate {
        private final class DisplayLinkProxy: NSObject {
            weak var coordinator: Coordinator?

            init(_ coordinator: Coordinator) {
                self.coordinator = coordinator
            }

            @objc func tick(_ link: CADisplayLink) {
                MainActor.assumeIsolated {
                    coordinator?.handleDisplayLinkTick(link)
                }
            }
        }

        private struct RowUpdateOutcome {
            let isLiveContinuation: Bool
            let isPrepend: Bool
        }

        var parent: ChatCollectionView
        weak var collectionView: ChatUICollectionView?
        weak var layout: ChatTranscriptLayout?

        private var rows: [ChatCollectionRow] = []
        private var signatureByID: [ChatCollectionRow.ID: Int] = [:]
        private var measuredHostHeights: [HostMeasureKey: CGFloat] = [:]

        var cachedHostedHeightCount: Int { measuredHostHeights.count }

        func cachedHostedHeight(for id: ChatCollectionRow.ID, signature: Int, width: Int) -> CGFloat? {
            measuredHostHeights[HostMeasureKey(id: id, signature: signature, width: width)]
        }

        // Scroll state owned strictly here (never SwiftUI @State).
        private(set) var isUserDragging = false
        private(set) var isPinned = true
        private(set) var isTouchDown = false
        private var interactions = 0
        private var lastBottomKey: ChatBottomKey?
        private var loadingOlder = false
        private var hasInitialScrolled = false
        private var lastSends: Int
        private var lastScrollToTop: Int
        private var lastReaches: Int
        private var lastComposerMessageID: String?
        private var lastLayoutWidth: CGFloat = 0
        private var lastTopInset: CGFloat = 0
        private var lastBottomInset: CGFloat = 0
        private var lastDark: Bool
        private var lastFontSize: CGFloat
        private var lastContentSizeCategory: UIContentSizeCategory
        private var lastTranscriptWindow: Int
        private var lastLiveTurnID: String?
        private var recentLiveTurnID: String?

        // Gel Flow streaming motion state (all owned here; zero SwiftUI writes per frame).
        private(set) var gelSpring = GelScrollSpring()
        private var displayLink: CADisplayLink?
        private var lastDisplayTargetTimestamp: CFTimeInterval?
        private var didDragSinceTouchDown = false
        private weak var backgroundTapGesture: UITapGestureRecognizer?
        private(set) weak var touchDownObserver: TouchDownObserverGestureRecognizer?
        private var floatingTailView: FloatingStreamingTailView?
        private weak var obscuredTailCell: StreamingTailCell?
        private nonisolated(unsafe) var reduceMotionObserver: NSObjectProtocol?
        /// Overridable in unit tests to verify OS Reduce Motion gating deterministically.
        var reduceMotionEnabledProvider: () -> Bool = { UIAccessibility.isReduceMotionEnabled }

        var isGelChaseActive: Bool { gelSpring.isActive }
        var isDisplayLinkRunning: Bool { displayLink != nil }
        var isFloatingTailVisible: Bool { floatingTailView?.isHidden == false }

        private var isUpdatingCollectionView = false
        private var pendingBoundsChange = false
        private var pendingHeightChanges: [ChatCollectionRow.ID: PendingHeightChange] = [:]
        private var heightFlushScheduled = false
        private(set) var heightLayoutPassCount = 0
        private let hostSizer = UIHostingController(rootView: AnyView(EmptyView()))

        private struct PendingHeightChange {
            let signature: Int
            let width: Int
            let height: CGFloat
        }

        private struct HostMeasureKey: Hashable {
            let id: ChatCollectionRow.ID
            let signature: Int
            let width: Int
        }

        init(_ parent: ChatCollectionView) {
            self.parent = parent
            self.lastSends = parent.sends
            self.lastScrollToTop = parent.scrollToTopTrigger
            self.lastComposerMessageID = parent.composerMessageID
            self.lastReaches = parent.chat.reaches
            self.lastDark = parent.dark
            self.lastFontSize = parent.fontSize
            self.lastContentSizeCategory = parent.contentSizeCategory
            self.lastTranscriptWindow = parent.chat.transcript.window
            super.init()
            hostSizer.safeAreaRegions = []
            reduceMotionObserver = NotificationCenter.default.addObserver(
                forName: UIAccessibility.reduceMotionStatusDidChangeNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.handleReduceMotionChanged()
                }
            }
        }

        deinit {
            if let observer = reduceMotionObserver {
                NotificationCenter.default.removeObserver(observer)
            }
        }

        func tearDown() {
            stopGelChase(hideOverlay: true)
            floatingTailView?.removeFromSuperview()
            floatingTailView = nil
        }

        func makeCollectionView() -> ChatUICollectionView {
            let layout = ChatTranscriptLayout()
            layout.topPadding = parent.sheet ? 12 : 16

            let collectionView = ChatUICollectionView(frame: .zero, collectionViewLayout: layout)
            collectionView.backgroundColor = .clear
            collectionView.alwaysBounceVertical = true
            collectionView.contentInsetAdjustmentBehavior = .never
            collectionView.keyboardDismissMode = .interactive
            collectionView.scrollsToTop = true
            collectionView.delaysContentTouches = false
            collectionView.dataSource = self
            collectionView.prefetchDataSource = self
            collectionView.delegate = self

            collectionView.register(DayDividerCell.self, forCellWithReuseIdentifier: DayDividerCell.reuseIdentifier)
            collectionView.register(PlainMessageBubbleCell.self, forCellWithReuseIdentifier: PlainMessageBubbleCell.reuseIdentifier)
            collectionView.register(CollapsedActivityCell.self, forCellWithReuseIdentifier: CollapsedActivityCell.reuseIdentifier)
            collectionView.register(NativeMarkdownCell.self, forCellWithReuseIdentifier: NativeMarkdownCell.reuseIdentifier)
            collectionView.register(CodeBlockCell.self, forCellWithReuseIdentifier: CodeBlockCell.reuseIdentifier)
            collectionView.register(MarkdownTableCell.self, forCellWithReuseIdentifier: MarkdownTableCell.reuseIdentifier)
            collectionView.register(LiveVisualCollectionCell.self, forCellWithReuseIdentifier: LiveVisualCollectionCell.reuseIdentifier)
            collectionView.register(
                StreamingVisualPlaceholderCell.self,
                forCellWithReuseIdentifier: StreamingVisualPlaceholderCell.reuseIdentifier
            )
            collectionView.register(StreamingTailCell.self, forCellWithReuseIdentifier: StreamingTailCell.reuseIdentifier)
            collectionView.register(HostedRowCell.self, forCellWithReuseIdentifier: HostedRowCell.reuseIdentifier)

            let tap = UITapGestureRecognizer(target: self, action: #selector(Coordinator.handleBackgroundTap))
            tap.cancelsTouchesInView = false
            tap.delegate = self
            collectionView.addGestureRecognizer(tap)
            self.backgroundTapGesture = tap

            let touchObserver = TouchDownObserverGestureRecognizer(target: nil, action: nil)
            touchObserver.delegate = self
            touchObserver.onTouchDown = { [weak self] in
                self?.handleTouchDown()
            }
            touchObserver.onTouchUp = { [weak self] in
                self?.handleTouchUp()
            }
            collectionView.addGestureRecognizer(touchObserver)
            self.touchDownObserver = touchObserver

            self.collectionView = collectionView
            self.layout = layout
            collectionView.onLayoutSizeChange = { [weak self] in
                self?.handleBoundsChange(fromLayoutSubviews: true)
            }
            collectionView.onWindowChange = { [weak self] hasWindow in
                if !hasWindow {
                    self?.stopGelChase(hideOverlay: true)
                }
            }
            return collectionView
        }

        func applyUpdate(_ next: ChatCollectionView) {
            parent = next
            guard let collectionView, let layout else { return }

            layout.topPadding = next.sheet ? 12 : 16

            let windowChanged = next.chat.transcript.window != lastTranscriptWindow
            if windowChanged {
                lastTranscriptWindow = next.chat.transcript.window
                lastLiveTurnID = nil
                recentLiveTurnID = nil
                stopGelChase(hideOverlay: true)
            }

            let environmentChanged = (next.dark != lastDark)
                || abs(next.fontSize - lastFontSize) > 0.1
                || (next.contentSizeCategory != lastContentSizeCategory)

            let reachesChanged = next.chat.reaches != lastReaches
            if reachesChanged {
                lastReaches = next.chat.reaches
            }

            if environmentChanged {
                lastDark = next.dark
                lastFontSize = next.fontSize
                lastContentSizeCategory = next.contentSizeCategory
                measuredHostHeights.removeAll(keepingCapacity: true)
                stopGelChase(hideOverlay: true)
            }

            let topChanged = abs(next.topInset - lastTopInset) > 0.5
            let bottomChanged = abs(next.bottomInset - lastBottomInset) > 0.5
            let prevBottomInset = lastBottomInset

            if topChanged || bottomChanged {
                lastTopInset = next.topInset
                lastBottomInset = next.bottomInset
                let insets = UIEdgeInsets(top: next.topInset, left: 0, bottom: next.bottomInset, right: 0)
                collectionView.contentInset = insets
                collectionView.verticalScrollIndicatorInsets = insets
                stopGelChase(hideOverlay: true)
            }

            let width = collectionView.bounds.width
            let contentHeightBefore = layout.contentSize.height
            let widthChanged = widthChangedSignificantly(width)
            if widthChanged {
                stopGelChase(hideOverlay: true)
            }
            let rowsChanged = environmentChanged
                || widthChanged
                || hasRowChanges(from: rows, to: next.rows)

            var rowOutcome = RowUpdateOutcome(isLiveContinuation: false, isPrepend: false)
            if rowsChanged, width > 0 {
                rowOutcome = applyRows(
                    next.rows,
                    width: width,
                    forceReloadAll: environmentChanged || widthChanged,
                    windowChanged: windowChanged
                )
            } else if width <= 0 {
                rows = next.rows
                signatureByID = Dictionary(next.rows.map { ($0.id, $0.signature) }, uniquingKeysWith: { _, latest in latest })
            }

            let isLiveConnection = next.chat.status == .open && !next.shell.away
            let currentLiveTurnID = isLiveConnection ? next.chat.transcript.running?.id : nil
            if let currentLiveTurnID {
                recentLiveTurnID = currentLiveTurnID
            } else if windowChanged || rowOutcome.isPrepend {
                recentLiveTurnID = nil
            }
            lastLiveTurnID = currentLiveTurnID

            if reachesChanged, !environmentChanged, width > 0 {
                reconfigureVisibleVisualsForReconnect(in: collectionView, width: width)
            }

            // Consume the local send once, even if its first row is already the echo.
            if next.sends != lastSends {
                lastSends = next.sends
                let id = next.composerMessageID
                let fromComposer = id != lastComposerMessageID
                lastComposerMessageID = id
                stopGelChase(hideOverlay: true)
                recentLiveTurnID = nil
                isPinned = true
                lastBottomKey = next.bottomKey
                if fromComposer, let id, collectionView.window != nil,
                   !reduceMotionEnabledProvider(),
                   let index = layout.indexByID[.outgoing(id)] ?? layout.indexByID[.line(.entry(id))] {
                    showSentMessage(at: index, in: collectionView, layout: layout)
                    hasInitialScrolled = true
                } else {
                    scrollToBottom(animated: hasInitialScrolled && !reduceMotionEnabledProvider())
                }
                return
            }

            // Active Rufi tab reselection at root scrolls smoothly to the earliest loaded message
            // and unpins so bottom-following does not immediately snap back down.
            if next.scrollToTopTrigger != lastScrollToTop {
                lastScrollToTop = next.scrollToTopTrigger
                scrollToTop(animated: hasInitialScrolled && !reduceMotionEnabledProvider())
                lastBottomKey = next.bottomKey
                return
            }

            // Cold open: synchronously jump straight to the bottom on first non-empty layout.
            if !hasInitialScrolled, !rows.isEmpty, collectionView.bounds.width > 0, collectionView.bounds.height > 0 {
                stopGelChase(hideOverlay: true)
                scrollToBottom(animated: false)
                hasInitialScrolled = true
                isPinned = true
                lastBottomKey = next.bottomKey
                return
            }

            // The measured safe area arrives inside UIKit's keyboard transaction.
            // Inherit its curve and duration for the offset as well as the inset.
            if bottomChanged, hasInitialScrolled, !isUserDragging {
                let target = ChatAnchorMath.adjustedOffsetForViewportShrink(
                    currentOffsetY: collectionView.contentOffset.y,
                    topInset: lastTopInset,
                    bottomInsetBefore: prevBottomInset,
                    bottomInsetAfter: lastBottomInset,
                    contentHeight: layout.contentSize.height,
                    viewportHeight: collectionView.bounds.height,
                    pinned: isPinned
                )
                if reduceMotionEnabledProvider() {
                    UIView.performWithoutAnimation { collectionView.contentOffset.y = target }
                } else {
                    collectionView.contentOffset.y = target
                }
                lastBottomKey = next.bottomKey
                return
            }

            if rowOutcome.isPrepend {
                stopGelChase(hideOverlay: true)
                lastBottomKey = next.bottomKey
                return
            }

            // While pinned and idle, reconcile to the actual new bottom through one decision:
            // eligible live-turn growth retargets the Gel spring; everything else snaps cleanly.
            let bottomAdvanced = ChatBottomKey.advanced(from: lastBottomKey, to: next.bottomKey)
            lastBottomKey = next.bottomKey
            let contentHeightChanged = abs(layout.contentSize.height - contentHeightBefore) > 0.5
            let preserveExistingChase = gelSpring.isActive
                && !windowChanged
                && !environmentChanged
                && !topChanged
                && !widthChanged
                && !rowOutcome.isPrepend
            let allowGelChase = rowOutcome.isLiveContinuation || preserveExistingChase

            if hasInitialScrolled, isPinned, !isUserDragging, !isTouchDown,
               contentHeightChanged || bottomAdvanced || rowsChanged || topChanged || gelSpring.isActive {
                reconcilePinnedBottom(allowGelChase: allowGelChase)
            } else if !gelSpring.isActive, !isTouchDown {
                hideFloatingTailOverlay()
            }
        }

        private func reconfigureVisibleVisualsForReconnect(in collectionView: ChatUICollectionView, width: CGFloat) {
            let contentWidth = max(0, width - ChatTranscriptLayout.horizontalPadding * 2)
            let wasUpdating = isUpdatingCollectionView
            isUpdatingCollectionView = true
            defer { isUpdatingCollectionView = wasUpdating }
            for indexPath in collectionView.indexPathsForVisibleItems {
                guard indexPath.section == 0, indexPath.item >= 0, indexPath.item < rows.count,
                      let visualCell = collectionView.cellForItem(at: indexPath) as? LiveVisualCollectionCell else { continue }
                configure(cell: visualCell, with: rows[indexPath.item], contentWidth: contentWidth)
            }
        }

        private func scheduleBoundsChange() {
            guard !pendingBoundsChange else { return }
            pendingBoundsChange = true
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.pendingBoundsChange = false
                self.handleBoundsChange(fromLayoutSubviews: false)
            }
        }

        func handleBoundsChange(fromLayoutSubviews: Bool = false) {
            guard let collectionView else { return }
            let width = collectionView.bounds.width
            guard width > 0 else { return }
            if isUpdatingCollectionView {
                scheduleBoundsChange()
                return
            }
            stopGelChase(hideOverlay: true)
            if widthChangedSignificantly(width), !rows.isEmpty {
                if fromLayoutSubviews, hasInitialScrolled {
                    scheduleBoundsChange()
                    return
                }
                measuredHostHeights.removeAll(keepingCapacity: true)
                _ = applyRows(rows, width: width, forceReloadAll: true, windowChanged: false)
            }
            if !hasInitialScrolled, !rows.isEmpty, collectionView.bounds.height > 0 {
                isUpdatingCollectionView = true
                defer { isUpdatingCollectionView = false }
                scrollToBottom(animated: false)
                hasInitialScrolled = true
                isPinned = true
                lastBottomKey = parent.bottomKey
            } else if hasInitialScrolled, isPinned, !isUserDragging, !isTouchDown, collectionView.bounds.height > 0 {
                isUpdatingCollectionView = true
                defer { isUpdatingCollectionView = false }
                scrollToBottom(animated: false)
            }
        }

        private func widthChangedSignificantly(_ width: CGFloat) -> Bool {
            width > 0 && abs(width - lastLayoutWidth) > 0.5
        }

        private func hasRowChanges(from old: [ChatCollectionRow], to new: [ChatCollectionRow]) -> Bool {
            guard old.count == new.count else { return true }
            for i in 0..<old.count {
                if old[i].id != new[i].id || old[i].signature != new[i].signature {
                    return true
                }
            }
            return false
        }

        private func rowTurnID(forID id: ChatCollectionRow.ID, in transcript: Transcript) -> String? {
            switch id {
            case let .replyBlock(entryId, _), let .streamingVisualPlaceholder(entryId):
                return transcript.entries[entryId]?.turnId
            case let .streamingTail(turnId):
                return turnId
            case let .line(line):
                switch line {
                case let .entry(entryId):
                    return transcript.entries[entryId]?.turnId
                case let .activity(activityKey):
                    return Transcript.activityTurnID(for: activityKey)
                case let .model(turnId), let .ending(turnId):
                    return turnId
                case let .day(entryId), let .compacting(entryId), let .compacted(entryId):
                    return transcript.entries[entryId]?.turnId
                }
            case .earlier, .outgoing, .starting:
                return nil
            }
        }

        private func isGeneralReloadLiveContinuation(
            oldRows: [ChatCollectionRow],
            nextRows: [ChatCollectionRow],
            oldTurnID: String,
            currentLiveTurnID: String?,
            transcript: Transcript
        ) -> Bool {
            guard currentLiveTurnID == oldTurnID || currentLiveTurnID == nil else { return false }
            let minCount = min(oldRows.count, nextRows.count)
            var diffIdx = 0
            while diffIdx < minCount,
                  oldRows[diffIdx].id == nextRows[diffIdx].id,
                  oldRows[diffIdx].payload.cellKind == nextRows[diffIdx].payload.cellKind {
                diffIdx += 1
            }
            if diffIdx == oldRows.count && diffIdx == nextRows.count {
                return false
            }
            for i in diffIdx..<oldRows.count {
                guard rowTurnID(forID: oldRows[i].id, in: transcript) == oldTurnID else {
                    return false
                }
            }
            for i in diffIdx..<nextRows.count {
                guard rowTurnID(forID: nextRows[i].id, in: transcript) == oldTurnID else {
                    return false
                }
            }
            return true
        }

        private func applyRows(
            _ nextRows: [ChatCollectionRow],
            width: CGFloat,
            forceReloadAll: Bool,
            windowChanged: Bool
        ) -> RowUpdateOutcome {
            guard let collectionView, let layout else {
                return RowUpdateOutcome(isLiveContinuation: false, isPrepend: false)
            }
            isUpdatingCollectionView = true
            defer { isUpdatingCollectionView = false }
            lastLayoutWidth = width
            let contentWidth = max(0, width - ChatTranscriptLayout.horizontalPadding * 2)

            let oldRows = rows
            let oldIDs = oldRows.map(\.id)
            let newIDs = nextRows.map(\.id)
            let survivingIDs = Set(newIDs)
            let transcript = parent.chat.transcript
            let isLiveConnection = parent.chat.status == .open && !parent.shell.away
            let currentLiveTurnID = isLiveConnection ? transcript.running?.id : nil

            // Prepend wins over any simultaneous append: never chase or animate entrance.
            let isPrepend: Bool = {
                guard !oldRows.isEmpty,
                      let firstOldAnchor = oldRows.first(where: { $0.isContentAnchor && survivingIDs.contains($0.id) }),
                      let newFirstAnchorIndex = newIDs.firstIndex(of: firstOldAnchor.id) else {
                    return false
                }
                let oldIDSet = Set(oldIDs)
                for i in 0..<newFirstAnchorIndex {
                    if nextRows[i].isContentAnchor && !oldIDSet.contains(nextRows[i].id) {
                        return true
                    }
                }
                return false
            }()
            if isPrepend {
                stopGelChase(hideOverlay: true)
            }

            // Capture one surviving visible row BEFORE any unpinned mutation so final older
            // pages, simultaneous appends, and above-viewport updates during drag/coast
            // keep exact viewport position with 0.0 pt drift independent of index direction.
            let currentOffsetY = collectionView.contentOffset.y
            let anchor = captureVisibleAnchor(
                in: oldRows,
                surviving: survivingIDs,
                layout: layout,
                visibleTopY: currentOffsetY + lastTopInset
            )

            // Measure only new or changed rows.
            var updatedHeights: [ChatCollectionRow.ID: CGFloat] = [:]
            var changedIndices: [Int] = []
            for (index, row) in nextRows.enumerated() {
                let needsMeasure = forceReloadAll
                    || signatureByID[row.id] != row.signature
                    || layout.heights[row.id] == nil
                if needsMeasure {
                    updatedHeights[row.id] = initialHeight(for: row, contentWidth: contentWidth)
                    changedIndices.append(index)
                }
            }

            let samePrefixCellKinds = zip(rows, nextRows).allSatisfy { $0.payload.cellKind == $1.payload.cellKind }
            let sameIDs = !forceReloadAll && (oldIDs == newIDs) && samePrefixCellKinds
            let pureAppend = !forceReloadAll
                && !oldIDs.isEmpty
                && newIDs.count > oldIDs.count
                && Array(newIDs.prefix(oldIDs.count)) == oldIDs
                && samePrefixCellKinds
                && layout.rowIDs == oldIDs
                && collectionView.numberOfItems(inSection: 0) == oldIDs.count
            let insertBeforeTail: Bool = {
                guard !forceReloadAll,
                      !pureAppend,
                      oldIDs.count >= 1,
                      newIDs.count > oldIDs.count,
                      let lastOld = oldIDs.last,
                      case .streamingTail = lastOld,
                      newIDs.last == lastOld,
                      layout.rowIDs == oldIDs,
                      collectionView.numberOfItems(inSection: 0) == oldIDs.count else {
                    return false
                }
                let prefixCount = oldIDs.count - 1
                guard Array(newIDs.prefix(prefixCount)) == Array(oldIDs.prefix(prefixCount)) else {
                    return false
                }
                return zip(rows.prefix(prefixCount), nextRows.prefix(prefixCount))
                    .allSatisfy { $0.payload.cellKind == $1.payload.cellKind }
            }()

            let nextSignatures = Dictionary(nextRows.map { ($0.id, $0.signature) }, uniquingKeysWith: { _, latest in latest })
            if !pendingHeightChanges.isEmpty {
                if forceReloadAll {
                    pendingHeightChanges.removeAll(keepingCapacity: true)
                } else {
                    pendingHeightChanges = pendingHeightChanges.filter { id, change in
                        nextSignatures[id] == change.signature
                    }
                }
            }

            let baseEligibleForContinuation = !forceReloadAll
                && !windowChanged
                && !isPrepend
                && hasInitialScrolled
                && !oldRows.isEmpty

            if sameIDs {
                rows = nextRows
                signatureByID = nextSignatures
                let isLiveContinuation: Bool = {
                    guard baseEligibleForContinuation,
                          let activeTurn = currentLiveTurnID ?? lastLiveTurnID,
                          lastLiveTurnID == activeTurn || currentLiveTurnID != nil else {
                        return false
                    }
                    return changedIndices.contains { rowTurnID(forID: nextRows[$0].id, in: transcript) == activeTurn }
                }()
                // Fast path: streaming delta or in-place update without reloadData().
                UIView.performWithoutAnimation {
                    for index in changedIndices {
                        let row = nextRows[index]
                        if let nextHeight = updatedHeights[row.id] {
                            layout.updateHeight(nextHeight, for: row.id)
                        }
                        let indexPath = IndexPath(item: index, section: 0)
                        if let cell = collectionView.cellForItem(at: indexPath) {
                            configure(cell: cell, with: row, contentWidth: contentWidth)
                        }
                    }
                    collectionView.layoutIfNeeded()
                    preserveUnpinnedAnchor(anchor, offsetBefore: currentOffsetY, in: collectionView, layout: layout)
                }
                return RowUpdateOutcome(isLiveContinuation: isLiveContinuation, isPrepend: false)
            }

            if pureAppend || insertBeforeTail {
                // Fast path: appending new messages/blocks (or splicing blocks right before
                // the live trailing `.streamingTail`) without disturbing mounted cells.
                let prefixCount = insertBeforeTail ? (oldIDs.count - 1) : oldIDs.count
                let insertEnd = insertBeforeTail ? (newIDs.count - 1) : newIDs.count
                let insertedRange = prefixCount..<insertEnd
                let insertedPaths = insertedRange.map { IndexPath(item: $0, section: 0) }
                let activeTurn = currentLiveTurnID ?? lastLiveTurnID
                let isLiveContinuation: Bool = {
                    guard baseEligibleForContinuation,
                          let activeTurn,
                          lastLiveTurnID == activeTurn || (lastLiveTurnID == nil && currentLiveTurnID != nil) else {
                        return false
                    }
                    return insertedRange.contains { rowTurnID(forID: nextRows[$0].id, in: transcript) == activeTurn }
                }()
                var emergentMarkdownIndices: [Int] = []
                if isLiveContinuation, let activeTurn {
                    for idx in insertedRange {
                        let row = nextRows[idx]
                        if case .nativeMarkdown = row.payload,
                           rowTurnID(forID: row.id, in: transcript) == activeTurn {
                            emergentMarkdownIndices.append(idx)
                        }
                    }
                }
                UIView.performWithoutAnimation {
                    collectionView.performBatchUpdates({
                        self.rows = nextRows
                        self.signatureByID = nextSignatures
                        layout.stageUpdate(rowIDs: newIDs, updatedHeights: updatedHeights, width: width)
                        collectionView.insertItems(at: insertedPaths)
                    })
                    layout.commitPendingUpdateIfNeeded()
                    // Also update any pre-existing visible rows (or the shifted tail) whose signature changed.
                    for index in changedIndices where index < prefixCount || (insertBeforeTail && index == newIDs.count - 1) {
                        let indexPath = IndexPath(item: index, section: 0)
                        if let cell = collectionView.cellForItem(at: indexPath) {
                            configure(cell: cell, with: nextRows[index], contentWidth: contentWidth)
                        }
                    }
                    collectionView.layoutIfNeeded()
                    preserveUnpinnedAnchor(anchor, offsetBefore: currentOffsetY, in: collectionView, layout: layout)
                }

                // One-shot additive CoreAnimation emergence on genuinely newly inserted visible
                // NativeMarkdownCell rows of the live turn (never offscreen, recycled, or non-prose).
                if !emergentMarkdownIndices.isEmpty,
                   isPinned,
                   !isUserDragging,
                   !isTouchDown,
                   !reduceMotionEnabledProvider(),
                   collectionView.window != nil {
                    let visibleTop = collectionView.contentOffset.y + lastTopInset
                    let visibleBottom = collectionView.contentOffset.y + collectionView.bounds.height - lastBottomInset
                    for idx in emergentMarkdownIndices {
                        let row = nextRows[idx]
                        guard let frame = layout.frame(for: row.id),
                              frame.minY < visibleBottom,
                              frame.maxY > visibleTop,
                              let mdCell = collectionView.cellForItem(at: IndexPath(item: idx, section: 0)) as? NativeMarkdownCell else {
                            continue
                        }
                        mdCell.playGelEmergence(reduceMotion: reduceMotionEnabledProvider())
                    }
                }
                return RowUpdateOutcome(isLiveContinuation: isLiveContinuation, isPrepend: false)
            }

            let generalLiveContinuation: Bool = {
                guard baseEligibleForContinuation, let oldTurn = lastLiveTurnID else { return false }
                return isGeneralReloadLiveContinuation(
                    oldRows: oldRows,
                    nextRows: nextRows,
                    oldTurnID: oldTurn,
                    currentLiveTurnID: currentLiveTurnID,
                    transcript: transcript
                )
            }()

            rows = nextRows
            signatureByID = nextSignatures

            // A fast echo replaces the pending row during its entrance. Carry
            // the running spring across the reload with its original start time.
            var entrance: [(String, CAAnimation)] = []
            if let id = lastComposerMessageID, !reduceMotionEnabledProvider(),
               let index = layout.indexByID[.outgoing(id)] ?? layout.indexByID[.line(.entry(id))],
               let cell = collectionView.cellForItem(at: IndexPath(item: index, section: 0)) {
                for key in ["transform", "opacity"] {
                    if let animation = cell.layer.animation(forKey: key)?.copy() as? CAAnimation {
                        animation.delegate = nil
                        entrance.append((key, animation))
                    }
                }
            }

            // General update or prepend (loadOlder / snapshot replacement / live completion).
            UIView.performWithoutAnimation {
                for cell in collectionView.visibleCells {
                    if let visualCell = cell as? LiveVisualCollectionCell {
                        visualCell.visualView.detach()
                    } else if let hostedCell = cell as? HostedRowCell,
                              let cellID = hostedCell.configuredID,
                              !survivingIDs.contains(cellID) {
                        hostedCell.releaseConfiguration()
                    }
                }
                layout.update(rowIDs: newIDs, updatedHeights: updatedHeights, width: width)
                collectionView.reloadData()
                if !hasInitialScrolled, !nextRows.isEmpty, collectionView.bounds.height > 0 {
                    let minOffsetY = -lastTopInset
                    let maxOffsetY = max(minOffsetY, layout.contentSize.height - collectionView.bounds.height + lastBottomInset)
                    collectionView.contentOffset = CGPoint(x: 0, y: maxOffsetY)
                } else if hasInitialScrolled, (!isPinned || isPrepend), let anchor, let newFrame = layout.frame(for: anchor.id) {
                    let delta = newFrame.minY - anchor.minY
                    if abs(delta) > 0.01 {
                        collectionView.contentOffset = CGPoint(x: 0, y: currentOffsetY + delta)
                    }
                }
                collectionView.layoutIfNeeded()
                preserveUnpinnedAnchor(
                    anchor,
                    offsetBefore: currentOffsetY,
                    in: collectionView,
                    layout: layout,
                    force: isPrepend
                )
            }
            if !entrance.isEmpty, let id = lastComposerMessageID,
               let index = layout.indexByID[.outgoing(id)] ?? layout.indexByID[.line(.entry(id))],
               let cell = collectionView.cellForItem(at: IndexPath(item: index, section: 0)) {
                for (key, animation) in entrance { cell.layer.add(animation, forKey: key) }
            }
            return RowUpdateOutcome(isLiveContinuation: generalLiveContinuation, isPrepend: isPrepend)
        }

        private func preserveUnpinnedAnchor(
            _ anchor: (id: ChatCollectionRow.ID, minY: CGFloat)?,
            offsetBefore: CGFloat,
            in collectionView: ChatUICollectionView,
            layout: ChatTranscriptLayout,
            force: Bool = false
        ) {
            guard hasInitialScrolled,
                  !isPinned || force,
                  let anchor,
                  let newFrame = layout.frame(for: anchor.id) else { return }
            let targetOffsetY = offsetBefore + (newFrame.minY - anchor.minY)
            if abs(collectionView.contentOffset.y - targetOffsetY) > 0.01 {
                collectionView.contentOffset = CGPoint(x: 0, y: targetOffsetY)
                collectionView.layoutIfNeeded()
            }
        }

        private func captureVisibleAnchor(
            in oldRows: [ChatCollectionRow],
            surviving: Set<ChatCollectionRow.ID>,
            layout: ChatTranscriptLayout,
            visibleTopY: CGFloat
        ) -> (id: ChatCollectionRow.ID, minY: CGFloat)? {
            guard !oldRows.isEmpty, !surviving.isEmpty else { return nil }
            for row in oldRows where row.isContentAnchor && surviving.contains(row.id) {
                if let frame = layout.frame(for: row.id), frame.maxY >= visibleTopY {
                    return (row.id, frame.minY)
                }
            }
            for row in oldRows where surviving.contains(row.id) {
                if let frame = layout.frame(for: row.id), frame.maxY >= visibleTopY {
                    return (row.id, frame.minY)
                }
            }
            for row in oldRows.reversed() where row.isContentAnchor && surviving.contains(row.id) {
                if let frame = layout.frame(for: row.id) {
                    return (row.id, frame.minY)
                }
            }
            return nil
        }

        private func initialHeight(for row: ChatCollectionRow, contentWidth: CGFloat) -> CGFloat {
            switch row.payload {
            case .earlier:
                return 24
            case .starting:
                return 24
            case .dayDivider:
                return DayDividerCell.height(contentSizeCategory: parent.contentSizeCategory)
            case let .plainMessageBubble(text):
                return PlainMessageBubbleCell.measureSize(
                    text: text,
                    contentWidth: contentWidth,
                    contentSizeCategory: parent.contentSizeCategory
                ).height
            case .collapsedActivity:
                return CollapsedActivityCell.height(contentSizeCategory: parent.contentSizeCategory)
            case let .nativeMarkdown(_, _, text):
                return MarkdownAttributedRenderer.measureHeight(
                    text: text,
                    width: contentWidth,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    fontSize: parent.fontSize,
                    contentSizeCategory: parent.contentSizeCategory,
                    person: parent.shell.pairing.person.id
                )
            case let .codeBlock(_, _, code):
                return CodeBlockCell.measureSize(code: code, fontSize: parent.fontSize).height
            case let .markdownTable(_, _, text):
                return MarkdownAttributedRenderer.measureTableHeight(
                    text,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    fontSize: parent.fontSize,
                    person: parent.shell.pairing.person.id
                )
            case let .visual(_, _, html, _):
                let heightKey = VisualCard.heightKey(
                    html: html,
                    width: contentWidth,
                    dark: parent.dark,
                    contentSizeCategory: parent.contentSizeCategory
                )
                let webHeight = parent.chat.heights[heightKey].map { VisualCard.height($0) } ?? VisualCard.waiting
                return LiveVisualCellView.totalHeight(forWebHeight: CGFloat(webHeight))
            case .streamingVisualPlaceholder:
                return StreamingVisualPlaceholderCell.totalHeight
            case .streamingTail:
                return StreamingTailCell.height(contentSizeCategory: parent.contentSizeCategory)
            case .complexMarkdown, .activity, .line, .outgoing:
                let key = HostMeasureKey(id: row.id, signature: row.signature, width: Int(contentWidth.rounded()))
                if let cached = measuredHostHeights[key] {
                    return cached
                }
                let measured = measureHostedRow(row, contentWidth: contentWidth)
                if measuredHostHeights.count > 512 {
                    measuredHostHeights.removeAll(keepingCapacity: true)
                }
                measuredHostHeights[key] = measured
                return measured
            }
        }

        private func measureHostedRow(_ row: ChatCollectionRow, contentWidth: CGFloat) -> CGFloat {
            guard contentWidth > 0 else { return 44 }
            defer { hostSizer.rootView = AnyView(EmptyView()) }
            let measureKey = HostMeasureKey(id: row.id, signature: row.signature, width: Int(contentWidth.rounded()))
            let view = makeHostedSwiftUIView(for: row, reportHeight: nil)
                .id(measureKey)
                .environment(\.isMeasuringRow, true)
                .environment(\.measuringRowWidth, contentWidth)
            hostSizer.rootView = AnyView(view)
            let fit = hostSizer.sizeThatFits(in: CGSize(width: contentWidth, height: CGFloat.greatestFiniteMagnitude))
            return max(16, fit.height.rounded(.up))
        }

        /// Allocation-free O(log N) visible anchor lookup for height updates where `rows` is unchanged.
        private func captureVisibleAnchor(
            in rows: [ChatCollectionRow],
            layout: ChatTranscriptLayout,
            visibleTopY: CGFloat
        ) -> (id: ChatCollectionRow.ID, minY: CGFloat)? {
            let frames = layout.frames
            let count = min(rows.count, frames.count)
            guard count > 0 else { return nil }
            var low = 0
            var high = count
            while low < high {
                let mid = (low + high) / 2
                if frames[mid].maxY < visibleTopY {
                    low = mid + 1
                } else {
                    high = mid
                }
            }
            if low < count {
                for i in low..<count where rows[i].isContentAnchor {
                    return (rows[i].id, frames[i].minY)
                }
                return (rows[low].id, frames[low].minY)
            }
            for i in stride(from: count - 1, through: 0, by: -1) where rows[i].isContentAnchor {
                return (rows[i].id, frames[i].minY)
            }
            return nil
        }

        private func isNegligibleHeightChange(_ newHeight: CGFloat, currentHeight: CGFloat) -> Bool {
            let clamped = max(1, newHeight.rounded(.up))
            return abs(newHeight - currentHeight) <= 0.5 || abs(clamped - currentHeight) <= 1
        }

        /// Fast-rejects negligible/stale row height callbacks in O(1) and coalesces
        /// same-tick bursts (e.g. multiple visuals settling together) into one layout pass.
        func enqueueRowHeightChange(_ id: ChatCollectionRow.ID, signature: Int, width: Int, newHeight: CGFloat) {
            guard let layout else { return }
            let currentWidth = Int(layout.contentWidth.rounded())
            guard signatureByID[id] == signature, currentWidth == width else { return }
            guard let currentHeight = layout.frame(for: id)?.height else { return }
            guard !isNegligibleHeightChange(newHeight, currentHeight: currentHeight) else {
                pendingHeightChanges.removeValue(forKey: id)
                return
            }

            pendingHeightChanges[id] = PendingHeightChange(signature: signature, width: width, height: newHeight)
            schedulePendingHeightFlush()
        }

        private func schedulePendingHeightFlush() {
            guard !heightFlushScheduled else { return }
            heightFlushScheduled = true
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    self?.flushPendingHeightChanges()
                }
            }
        }

        private func recordHostedHeightIfNeeded(
            _ height: CGFloat,
            id: ChatCollectionRow.ID,
            signature: Int,
            width: Int,
            in layout: ChatTranscriptLayout
        ) {
            guard let index = layout.indexByID[id], index < rows.count else { return }
            switch rows[index].payload {
            case .complexMarkdown, .activity, .line, .outgoing:
                let key = HostMeasureKey(id: id, signature: signature, width: width)
                if measuredHostHeights.count > 512 {
                    measuredHostHeights.removeAll(keepingCapacity: true)
                }
                measuredHostHeights[key] = height
            case .earlier, .dayDivider, .plainMessageBubble, .collapsedActivity, .nativeMarkdown,
                 .codeBlock, .markdownTable, .visual, .streamingVisualPlaceholder, .streamingTail, .starting:
                break
            }
        }

        func flushPendingHeightChanges() {
            heightFlushScheduled = false
            guard !pendingHeightChanges.isEmpty else { return }
            if isUpdatingCollectionView {
                schedulePendingHeightFlush()
                return
            }
            let batch = pendingHeightChanges
            pendingHeightChanges.removeAll(keepingCapacity: true)

            guard let collectionView, let layout else { return }
            let currentWidth = Int(layout.contentWidth.rounded())
            var validUpdates: [ChatCollectionRow.ID: CGFloat] = [:]
            validUpdates.reserveCapacity(batch.count)
            for (id, change) in batch {
                guard signatureByID[id] == change.signature,
                      currentWidth == change.width,
                      let currentHeight = layout.frame(for: id)?.height,
                      !isNegligibleHeightChange(change.height, currentHeight: currentHeight) else { continue }
                let clampedHeight = max(1, change.height.rounded(.up))
                validUpdates[id] = clampedHeight
                recordHostedHeightIfNeeded(
                    clampedHeight,
                    id: id,
                    signature: change.signature,
                    width: currentWidth,
                    in: layout
                )
            }
            guard !validUpdates.isEmpty else { return }

            let currentOffsetY = collectionView.contentOffset.y
            let anchor = captureVisibleAnchor(
                in: rows,
                layout: layout,
                visibleTopY: currentOffsetY + lastTopInset
            )
            guard let change = layout.updateHeights(validUpdates) else { return }
            applyRowHeightLayoutChange(
                change,
                updatedIDs: Array(validUpdates.keys),
                anchor: anchor,
                currentOffsetY: currentOffsetY,
                in: collectionView,
                layout: layout
            )
        }

        func handleRowHeightChange(_ id: ChatCollectionRow.ID, signature: Int, width: Int, newHeight: CGFloat) {
            if isUpdatingCollectionView {
                enqueueRowHeightChange(id, signature: signature, width: width, newHeight: newHeight)
                return
            }
            guard let collectionView, let layout else { return }
            let currentWidth = Int(layout.contentWidth.rounded())
            guard signatureByID[id] == signature, currentWidth == width else { return }
            guard let currentHeight = layout.frame(for: id)?.height else { return }
            guard !isNegligibleHeightChange(newHeight, currentHeight: currentHeight) else {
                pendingHeightChanges.removeValue(forKey: id)
                return
            }

            let clampedHeight = max(1, newHeight.rounded(.up))
            recordHostedHeightIfNeeded(
                clampedHeight,
                id: id,
                signature: signature,
                width: currentWidth,
                in: layout
            )

            let currentOffsetY = collectionView.contentOffset.y
            let anchor = captureVisibleAnchor(
                in: rows,
                layout: layout,
                visibleTopY: currentOffsetY + lastTopInset
            )

            guard let change = layout.updateHeight(clampedHeight, for: id) else { return }
            applyRowHeightLayoutChange(
                change,
                updatedIDs: [id],
                anchor: anchor,
                currentOffsetY: currentOffsetY,
                in: collectionView,
                layout: layout
            )
        }

        private func applyRowHeightLayoutChange(
            _ change: (oldMaxY: CGFloat, delta: CGFloat),
            updatedIDs: [ChatCollectionRow.ID],
            anchor: (id: ChatCollectionRow.ID, minY: CGFloat)?,
            currentOffsetY: CGFloat,
            in collectionView: ChatUICollectionView,
            layout: ChatTranscriptLayout
        ) {
            isUpdatingCollectionView = true
            defer { isUpdatingCollectionView = false }
            heightLayoutPassCount += 1

            if hasInitialScrolled, isPinned, !isUserDragging, !isTouchDown {
                let transcript = parent.chat.transcript
                let isLiveResize = gelSpring.isActive || updatedIDs.contains { id in
                    guard let turnID = rowTurnID(forID: id, in: transcript) else { return false }
                    return turnID == lastLiveTurnID || turnID == recentLiveTurnID
                }
                UIView.performWithoutAnimation {
                    collectionView.layoutIfNeeded()
                }
                reconcilePinnedBottom(allowGelChase: isLiveResize)
                return
            }

            UIView.performWithoutAnimation {
                collectionView.layoutIfNeeded()
                if hasInitialScrolled, !isPinned {
                    if let anchor, let newFrame = layout.frame(for: anchor.id) {
                        let delta = newFrame.minY - anchor.minY
                        if abs(delta) > 0.01 {
                            collectionView.contentOffset = CGPoint(x: 0, y: currentOffsetY + delta)
                            collectionView.layoutIfNeeded()
                        }
                    } else {
                        let targetY = ChatAnchorMath.adjustedOffsetForRowHeightChange(
                            currentOffsetY: currentOffsetY,
                            topInset: lastTopInset,
                            viewportHeight: collectionView.bounds.height,
                            contentHeightBefore: layout.contentSize.height - change.delta,
                            changedRowMaxYBefore: change.oldMaxY,
                            deltaHeight: change.delta
                        )
                        if abs(targetY - currentOffsetY) > 0.01 {
                            collectionView.contentOffset = CGPoint(x: 0, y: targetY)
                            collectionView.layoutIfNeeded()
                        }
                    }
                }
            }
        }

        // MARK: - Gel Flow Spring Chase & Floating Tail Continuity

        private func bottomOffsetY(in collectionView: ChatUICollectionView, layout: ChatTranscriptLayout) -> CGFloat {
            let minOffsetY = -lastTopInset
            return max(minOffsetY, layout.contentSize.height - collectionView.bounds.height + lastBottomInset)
        }

        private func reconcilePinnedBottom(allowGelChase: Bool) {
            guard let collectionView, let layout,
                  hasInitialScrolled, isPinned, !isUserDragging, !isTouchDown else { return }
            let targetY = bottomOffsetY(in: collectionView, layout: layout)
            let canAnimate = allowGelChase
                && !reduceMotionEnabledProvider()
                && collectionView.window != nil

            if gelSpring.isActive {
                if !canAnimate {
                    stopGelChase(hideOverlay: true)
                    scrollToBottom(animated: false)
                    return
                }
                switch gelSpring.retarget(to: Double(targetY), currentOffset: Double(collectionView.contentOffset.y)) {
                case .chasing:
                    ensureDisplayLinkRunning()
                    updateFloatingTailOverlay(in: collectionView, layout: layout)
                case let .snapped(snappedY):
                    stopGelChase(hideOverlay: true)
                    applySnappedOffset(CGFloat(snappedY), in: collectionView)
                }
                return
            }

            let currentY = Double(collectionView.contentOffset.y)
            let target = Double(targetY)
            if canAnimate, target > currentY + GelScrollSpring.settleDistance {
                switch gelSpring.retarget(to: target, currentOffset: currentY) {
                case .chasing:
                    ensureDisplayLinkRunning()
                    updateFloatingTailOverlay(in: collectionView, layout: layout)
                case let .snapped(snappedY):
                    stopGelChase(hideOverlay: true)
                    applySnappedOffset(CGFloat(snappedY), in: collectionView)
                }
            } else {
                stopGelChase(hideOverlay: true)
                scrollToBottom(animated: false)
            }
        }

        private func applySnappedOffset(_ y: CGFloat, in collectionView: ChatUICollectionView) {
            if abs(y - collectionView.contentOffset.y) <= 0.25 {
                return
            }
            UIView.performWithoutAnimation {
                collectionView.setContentOffset(CGPoint(x: 0, y: y), animated: false)
                collectionView.layoutIfNeeded()
            }
        }

        private func ensureDisplayLinkRunning() {
            guard displayLink == nil else { return }
            let link = CADisplayLink(target: DisplayLinkProxy(self), selector: #selector(DisplayLinkProxy.tick(_:)))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            displayLink = link
            lastDisplayTargetTimestamp = nil
        }

        private func stopGelChase(hideOverlay: Bool) {
            gelSpring.stop()
            displayLink?.invalidate()
            displayLink = nil
            lastDisplayTargetTimestamp = nil
            if hideOverlay {
                hideFloatingTailOverlay()
            }
        }

        private func handleDisplayLinkTick(_ link: CADisplayLink) {
            let dt: Double
            if let lastTarget = lastDisplayTargetTimestamp {
                dt = link.targetTimestamp - lastTarget
            } else {
                let firstInterval = link.targetTimestamp - link.timestamp
                dt = firstInterval > 0 ? firstInterval : (link.duration > 0 ? link.duration : 1.0 / 60.0)
            }
            lastDisplayTargetTimestamp = link.targetTimestamp
            stepGelChase(dt: dt)
        }

        /// Advances the Gel scroll spring by one tick (`dt` seconds). Writes ONLY
        /// `setContentOffset(..., animated: false)` with zero layout invalidation.
        func stepGelChase(dt: Double) {
            guard let collectionView, let layout, gelSpring.isActive else {
                stopGelChase(hideOverlay: true)
                return
            }
            guard collectionView.window != nil,
                  isPinned,
                  !isUserDragging,
                  !isTouchDown,
                  !collectionView.isTracking,
                  !collectionView.isDragging,
                  !collectionView.isDecelerating,
                  !reduceMotionEnabledProvider() else {
                stopGelChase(hideOverlay: true)
                return
            }

            let (nextY, settled) = gelSpring.step(dt: dt)
            let wasUpdating = isUpdatingCollectionView
            isUpdatingCollectionView = true
            collectionView.setContentOffset(CGPoint(x: 0, y: CGFloat(nextY)), animated: false)
            isUpdatingCollectionView = wasUpdating

            if settled {
                stopGelChase(hideOverlay: true)
            } else {
                updateFloatingTailOverlay(in: collectionView, layout: layout)
            }
        }

        private func updateFloatingTailOverlay(in collectionView: ChatUICollectionView, layout: ChatTranscriptLayout) {
            guard gelSpring.isActive,
                  !reduceMotionEnabledProvider(),
                  let lastRow = rows.last,
                  case let .streamingTail(label) = lastRow.payload,
                  let tailFrame = layout.frame(for: lastRow.id) else {
                hideFloatingTailOverlay()
                return
            }

            let visibleHeight = collectionView.bounds.height - lastTopInset - lastBottomInset
            guard layout.contentSize.height > visibleHeight + 1 else {
                hideFloatingTailOverlay()
                return
            }

            let viewportBottomY = collectionView.contentOffset.y + collectionView.bounds.height - lastBottomInset
            let anchoredY = viewportBottomY - ChatTranscriptLayout.bottomPadding - tailFrame.height
            guard tailFrame.minY > anchoredY + 0.5 else {
                hideFloatingTailOverlay()
                return
            }

            let overlay: FloatingStreamingTailView
            if let existing = floatingTailView {
                overlay = existing
            } else {
                let created = FloatingStreamingTailView()
                collectionView.addSubview(created)
                floatingTailView = created
                overlay = created
            }

            overlay.configure(
                label: label,
                theme: parent.shell.theme,
                dark: parent.dark,
                contentSizeCategory: parent.contentSizeCategory,
                horizontalInset: ChatTranscriptLayout.horizontalPadding,
                rowHeight: tailFrame.height
            )
            overlay.isHidden = false
            overlay.frame = CGRect(
                x: 0,
                y: anchoredY,
                width: collectionView.bounds.width,
                height: tailFrame.height + ChatTranscriptLayout.bottomPadding
            )
            overlay.setYieldOffset(CGFloat(gelSpring.tailYieldOffset))
            overlay.updatePulseAnimation(reduceMotion: reduceMotionEnabledProvider())

            // Obscure the real cell's visual content while the anchored copy stands in
            // so no duplicate tail peeks behind the translucent bottom composer veil.
            let tailIndexPath = IndexPath(item: rows.count - 1, section: 0)
            let realCell = collectionView.cellForItem(at: tailIndexPath) as? StreamingTailCell
            if obscuredTailCell !== realCell {
                obscuredTailCell?.contentView.alpha = 1
                obscuredTailCell = realCell
            }
            obscuredTailCell?.contentView.alpha = 0
        }

        private func hideFloatingTailOverlay() {
            obscuredTailCell?.contentView.alpha = 1
            obscuredTailCell = nil
            guard let overlay = floatingTailView else { return }
            overlay.setYieldOffset(0)
            overlay.stopPulseAnimation()
            overlay.isHidden = true
        }

        func handleTouchDown() {
            isTouchDown = true
            didDragSinceTouchDown = false
            // Freeze offset and any visible floating tail copy through a stationary hold.
            stopGelChase(hideOverlay: false)
            floatingTailView?.setYieldOffset(0)
        }

        func handleTouchUp() {
            isTouchDown = false
            guard !didDragSinceTouchDown,
                  !isUserDragging,
                  let collectionView,
                  let layout,
                  !collectionView.isDragging,
                  !collectionView.isDecelerating,
                  hasInitialScrolled,
                  isPinned else {
                hideFloatingTailOverlay()
                return
            }
            let targetY = bottomOffsetY(in: collectionView, layout: layout)
            if Double(targetY) > Double(collectionView.contentOffset.y) + GelScrollSpring.settleDistance {
                let canChase = (lastLiveTurnID != nil || recentLiveTurnID != nil)
                reconcilePinnedBottom(allowGelChase: canChase)
            } else {
                hideFloatingTailOverlay()
            }
        }

        func handleReduceMotionChanged() {
            guard reduceMotionEnabledProvider() else { return }
            let wasChasing = gelSpring.isActive
            stopGelChase(hideOverlay: true)
            if let collectionView {
                for cell in collectionView.visibleCells {
                    if let markdownCell = cell as? NativeMarkdownCell {
                        markdownCell.clearGelEmergence()
                    }
                }
            }
            if wasChasing,
               hasInitialScrolled,
               isPinned,
               !isUserDragging,
               !isTouchDown {
                scrollToBottom(animated: false)
            }
        }

        private func showSentMessage(at index: Int, in collectionView: ChatUICollectionView, layout: ChatTranscriptLayout) {
            let target = bottomOffsetY(in: collectionView, layout: layout)
            UIView.animate(withDuration: 0.28, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0,
                           options: [.allowUserInteraction, .beginFromCurrentState]) {
                collectionView.contentOffset.y = target
                collectionView.layoutIfNeeded()
                guard let cell = collectionView.cellForItem(at: IndexPath(item: index, section: 0)) else { return }
                UIView.performWithoutAnimation {
                    cell.transform = CGAffineTransform(translationX: 0, y: 28).scaledBy(x: 0.94, y: 0.94)
                    cell.alpha = 0.35
                }
                cell.transform = .identity
                cell.alpha = 1
            }
        }

        private func scrollToTop(animated: Bool) {
            guard let collectionView, let layout else { return }
            stopGelChase(hideOverlay: true)
            isUserDragging = false
            interactions += 1
            collectionView.layoutIfNeeded()
            let minOffsetY = -lastTopInset
            let maxOffsetY = max(minOffsetY, layout.contentSize.height - collectionView.bounds.height + lastBottomInset)
            isPinned = (maxOffsetY - minOffsetY) < 40
            if !animated, abs(minOffsetY - collectionView.contentOffset.y) <= 0.5 {
                return
            }
            if animated {
                collectionView.setContentOffset(CGPoint(x: 0, y: minOffsetY), animated: true)
            } else {
                UIView.performWithoutAnimation {
                    collectionView.setContentOffset(CGPoint(x: 0, y: minOffsetY), animated: false)
                    collectionView.layoutIfNeeded()
                }
            }
        }

        private func scrollToBottom(animated: Bool) {
            guard let collectionView, let layout else { return }
            collectionView.layoutIfNeeded()
            let minOffsetY = -lastTopInset
            let maxOffsetY = max(minOffsetY, layout.contentSize.height - collectionView.bounds.height + lastBottomInset)
            if !animated, abs(maxOffsetY - collectionView.contentOffset.y) <= 0.5 {
                return
            }
            if animated {
                collectionView.setContentOffset(CGPoint(x: 0, y: maxOffsetY), animated: true)
            } else {
                UIView.performWithoutAnimation {
                    collectionView.setContentOffset(CGPoint(x: 0, y: maxOffsetY), animated: false)
                    collectionView.layoutIfNeeded()
                }
            }
        }

        private func distanceFromBottom(_ scrollView: UIScrollView) -> CGFloat {
            let maxOffsetY = max(-lastTopInset, scrollView.contentSize.height - scrollView.bounds.height + lastBottomInset)
            return maxOffsetY - scrollView.contentOffset.y
        }

        private func triggerLoadOlder() {
            guard !loadingOlder, parent.canLoadOlder else { return }
            loadingOlder = true
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.parent.chat.loadOlder()
                self.loadingOlder = false
            }
        }

        // MARK: - UICollectionViewDataSource

        func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
            rows.count
        }

        func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
            let wasUpdating = isUpdatingCollectionView
            isUpdatingCollectionView = true
            defer { isUpdatingCollectionView = wasUpdating }
            let row = rows[indexPath.item]
            let contentWidth = max(0, collectionView.bounds.width - ChatTranscriptLayout.horizontalPadding * 2)
            let identifier: String = switch row.payload {
            case .dayDivider:
                DayDividerCell.reuseIdentifier
            case .plainMessageBubble:
                PlainMessageBubbleCell.reuseIdentifier
            case .collapsedActivity:
                CollapsedActivityCell.reuseIdentifier
            case .nativeMarkdown:
                NativeMarkdownCell.reuseIdentifier
            case .codeBlock:
                CodeBlockCell.reuseIdentifier
            case .markdownTable:
                MarkdownTableCell.reuseIdentifier
            case .visual:
                LiveVisualCollectionCell.reuseIdentifier
            case .streamingVisualPlaceholder:
                StreamingVisualPlaceholderCell.reuseIdentifier
            case .streamingTail:
                StreamingTailCell.reuseIdentifier
            case .earlier, .complexMarkdown, .activity, .line, .outgoing, .starting:
                HostedRowCell.reuseIdentifier
            }
            let cell = collectionView.dequeueReusableCell(withReuseIdentifier: identifier, for: indexPath)
            configure(cell: cell, with: row, contentWidth: contentWidth)
            return cell
        }

        private func configure(cell: UICollectionViewCell, with row: ChatCollectionRow, contentWidth: CGFloat) {
            switch row.payload {
            case let .dayDivider(words):
                guard let dayCell = cell as? DayDividerCell else { return }
                dayCell.configure(
                    words: words,
                    dark: parent.dark,
                    contentSizeCategory: parent.contentSizeCategory
                )

            case let .plainMessageBubble(text):
                guard let bubbleCell = cell as? PlainMessageBubbleCell else { return }
                let bubbleSize = PlainMessageBubbleCell.measureSize(
                    text: text,
                    contentWidth: contentWidth,
                    contentSizeCategory: parent.contentSizeCategory
                )
                bubbleCell.configure(
                    text: text,
                    bubbleSize: bubbleSize,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    contentSizeCategory: parent.contentSizeCategory
                )

            case let .collapsedActivity(turnId, label):
                guard let activityCell = cell as? CollapsedActivityCell else { return }
                activityCell.configure(
                    label: label,
                    dark: parent.dark,
                    contentSizeCategory: parent.contentSizeCategory,
                    onTap: { [weak self] in
                        self?.parent.onToggleActivity(turnId, false, true)
                    }
                )

            case let .nativeMarkdown(_, _, text):
                guard let mdCell = cell as? NativeMarkdownCell else { return }
                mdCell.configure(
                    text: text,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    fontSize: parent.fontSize,
                    person: parent.shell.pairing.person.id,
                    onFollowPath: { [weak self] path in
                        guard let self else { return }
                        Task { await self.parent.shell.follow(path, fromSheet: self.parent.sheet) }
                    }
                )

            case let .codeBlock(_, _, code):
                guard let codeCell = cell as? CodeBlockCell else { return }
                let size = CodeBlockCell.measureSize(code: code, fontSize: parent.fontSize)
                codeCell.configure(
                    code: code,
                    contentSize: size,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    fontSize: parent.fontSize
                )

            case let .markdownTable(_, _, text):
                guard let tableCell = cell as? MarkdownTableCell else { return }
                if let rendered = MarkdownAttributedRenderer.renderTable(
                    text,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    fontSize: parent.fontSize,
                    person: parent.shell.pairing.person.id
                ) {
                    tableCell.configure(
                        text: text,
                        table: rendered,
                        dark: parent.dark,
                        fontSize: parent.fontSize
                    )
                }

            case let .visual(entryId, _, html, visualIndex):
                guard let visualCell = cell as? LiveVisualCollectionCell else { return }
                let rowID = row.id
                let rowSignature = row.signature
                let widthToken = Int(contentWidth.rounded())
                visualCell.visualView.configure(
                    html: html,
                    visualKey: "\(entryId):\(visualIndex)",
                    width: max(1, contentWidth),
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    fontSize: parent.fontSize,
                    contentSizeCategory: parent.contentSizeCategory,
                    reaches: parent.chat.reaches,
                    chat: parent.chat,
                    onExpand: { [weak self] in
                        self?.parent.onExpandVisual(html)
                    },
                    onOpen: { [weak self] url in
                        self?.parent.onOpenVisual(url)
                    },
                    onAsk: { [weak self] prompt in
                        self?.parent.onAskVisual(prompt)
                    },
                    onHeightChange: { [weak self] nextHeight in
                        self?.enqueueRowHeightChange(rowID, signature: rowSignature, width: widthToken, newHeight: nextHeight)
                    }
                )

            case .streamingVisualPlaceholder:
                guard let placeholderCell = cell as? StreamingVisualPlaceholderCell else { return }
                placeholderCell.configure(theme: parent.shell.theme, dark: parent.dark)

            case let .streamingTail(label):
                guard let tailCell = cell as? StreamingTailCell else { return }
                tailCell.configure(
                    label: label,
                    theme: parent.shell.theme,
                    dark: parent.dark,
                    contentSizeCategory: parent.contentSizeCategory
                )

            case .earlier, .complexMarkdown, .activity, .line, .outgoing, .starting:
                guard let hostedCell = cell as? HostedRowCell else { return }
                let rowID = row.id
                let rowSignature = row.signature
                let widthToken = Int(contentWidth.rounded())
                hostedCell.configure(id: rowID, signature: rowSignature, width: widthToken) {
                    self.makeHostedSwiftUIView(for: row) { [weak self] measured in
                        self?.enqueueRowHeightChange(rowID, signature: rowSignature, width: widthToken, newHeight: measured)
                    }
                }
            }
        }

        private func makeHostedSwiftUIView(
            for row: ChatCollectionRow,
            reportHeight: ((CGFloat) -> Void)?
        ) -> HostedRowRootView {
            HostedRowRootView(
                row: row,
                shell: parent.shell,
                chat: parent.chat,
                sheet: parent.sheet,
                activityToggles: parent.activityToggles,
                onToggleActivity: parent.onToggleActivity,
                onRetryOlder: { [weak self] in self?.triggerLoadOlder() },
                onOpenStep: parent.onOpenStep,
                onOpenQuestion: parent.onOpenQuestion,
                onOpenVisual: parent.onOpenVisual,
                onAskVisual: parent.onAskVisual,
                onHeightChange: reportHeight
            )
        }

        // MARK: - UICollectionViewDataSourcePrefetching

        func collectionView(_ collectionView: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
            let allowVisualPrefetch = !isUserDragging && !collectionView.isDragging && !collectionView.isDecelerating
            var warmedVisuals = 0
            var cachedTheme: [String: Any]?
            for indexPath in indexPaths {
                guard indexPath.section == 0, indexPath.item >= 0, indexPath.item < rows.count else { continue }
                switch rows[indexPath.item].payload {
                case let .nativeMarkdown(_, _, text):
                    _ = MarkdownAttributedRenderer.render(
                        text,
                        theme: parent.shell.theme,
                        dark: parent.dark,
                        fontSize: parent.fontSize,
                        person: parent.shell.pairing.person.id
                    )
                case let .visual(entryId, _, html, visualIndex):
                    guard allowVisualPrefetch, warmedVisuals < 1 else { continue }
                    let key = LiveVisualPool.key(
                        pairing: parent.chat.pairing,
                        visualKey: "\(entryId):\(visualIndex)",
                        html: html
                    )
                    guard !LiveVisualPool.shared.contains(key) else { continue }
                    let theme = cachedTheme ?? parent.shell.theme.visual(
                        dark: parent.dark,
                        fontSize: parent.fontSize,
                        framed: true
                    )
                    cachedTheme = theme
                    if LiveVisualPool.shared.warmIfRoom(
                        key: key,
                        html: html,
                        theme: theme,
                        pages: parent.chat.pages,
                        reaches: parent.chat.reaches
                    ) {
                        warmedVisuals += 1
                    }
                default:
                    break
                }
            }
        }

        // MARK: - UICollectionViewDelegate

        func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
            if let tailCell = cell as? StreamingTailCell {
                tailCell.updatePulseAnimation()
                if floatingTailView?.isHidden == false, indexPath.item == rows.count - 1 {
                    obscuredTailCell?.contentView.alpha = 1
                    obscuredTailCell = tailCell
                    tailCell.contentView.alpha = 0
                } else if tailCell.contentView.alpha != 1 {
                    tailCell.contentView.alpha = 1
                }
                return
            }
            guard let visualCell = cell as? LiveVisualCollectionCell,
                  !visualCell.visualView.isAttached,
                  indexPath.item < rows.count else { return }
            let wasUpdating = isUpdatingCollectionView
            isUpdatingCollectionView = true
            defer { isUpdatingCollectionView = wasUpdating }
            let contentWidth = max(0, collectionView.bounds.width - ChatTranscriptLayout.horizontalPadding * 2)
            configure(cell: visualCell, with: rows[indexPath.item], contentWidth: contentWidth)
        }

        func collectionView(_ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
            if let visualCell = cell as? LiveVisualCollectionCell {
                visualCell.visualView.detach()
            } else if let tailCell = cell as? StreamingTailCell {
                if obscuredTailCell === tailCell {
                    tailCell.contentView.alpha = 1
                    obscuredTailCell = nil
                }
                tailCell.stopPulseAnimation()
            } else if let mdCell = cell as? NativeMarkdownCell {
                mdCell.clearGelEmergence()
            }
        }

        // MARK: - UIScrollViewDelegate

        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
            didDragSinceTouchDown = true
            stopGelChase(hideOverlay: true)
            isUserDragging = true
            interactions += 1
            isPinned = false
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard hasInitialScrolled, !isUpdatingCollectionView else { return }
            let topOffset = scrollView.contentOffset.y + lastTopInset
            if topOffset <= 120, parent.canLoadOlder, !loadingOlder {
                triggerLoadOlder()
            }
        }

        func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
            if !decelerate {
                isUserDragging = false
                isPinned = distanceFromBottom(scrollView) < 40
            }
        }

        func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
            isUserDragging = false
            isPinned = distanceFromBottom(scrollView) < 40
        }

        func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
            stopGelChase(hideOverlay: true)
            isPinned = false
            interactions += 1
            return true
        }

        func scrollViewDidScrollToTop(_ scrollView: UIScrollView) {
            isUserDragging = false
            isPinned = false
        }

        // MARK: - Keyboard Dismiss Tap Gesture

        @objc func handleBackgroundTap() {
            if parent.shell.composerFocused {
                parent.shell.dismissKeyboard()
            }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            if gestureRecognizer === backgroundTapGesture {
                return parent.shell.composerFocused
            }
            if gestureRecognizer === touchDownObserver {
                return false
            }
            return true
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }
    }
}

/// Passive touch-down observer installed on `ChatUICollectionView` to cancel any active
/// Gel scroll chase immediately on `touchesBegan` (before `scrollViewWillBeginDragging`),
/// without cancelling or delaying touches for buttons, links, or scroll gestures.
@MainActor
final class TouchDownObserverGestureRecognizer: UIGestureRecognizer {
    var onTouchDown: (() -> Void)?
    var onTouchUp: (() -> Void)?
    private var activeTouchCount = 0

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        let wasZero = activeTouchCount == 0
        activeTouchCount += touches.count
        if wasZero {
            onTouchDown?()
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        activeTouchCount = max(0, activeTouchCount - touches.count)
        if activeTouchCount == 0 {
            onTouchUp?()
            state = .failed
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        activeTouchCount = max(0, activeTouchCount - touches.count)
        if activeTouchCount == 0 {
            onTouchUp?()
            state = .failed
        }
    }

    override func reset() {
        super.reset()
        activeTouchCount = 0
    }
}

/// Non-interactive, accessibility-hidden anchored copy of `StreamingTailCell`'s dot and label
/// displayed at the lower edge while a Gel spring chase lifts incoming content above it.
@MainActor
private final class FloatingStreamingTailView: UIView {
    private static let pulseCycleDuration: CFTimeInterval = 2.8

    private let innerContainer = UIView()
    private let dotView = UIView()
    private let titleLabel = UILabel()

    private var configuredLabel: String?
    private var configuredDark: Bool?
    private var configuredCategory: UIContentSizeCategory?
    private var horizontalInset: CGFloat = ChatTranscriptLayout.horizontalPadding
    private var rowHeight: CGFloat = 24

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
        layer.zPosition = 1000
        clipsToBounds = false

        innerContainer.backgroundColor = .clear
        innerContainer.isUserInteractionEnabled = false
        innerContainer.isAccessibilityElement = false

        dotView.layer.cornerRadius = StreamingTailCell.dotDiameter * 0.5
        dotView.isUserInteractionEnabled = false
        dotView.isAccessibilityElement = false

        titleLabel.numberOfLines = 1
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.isUserInteractionEnabled = false
        titleLabel.isAccessibilityElement = false
        titleLabel.adjustsFontForContentSizeCategory = false

        innerContainer.addSubview(dotView)
        innerContainer.addSubview(titleLabel)
        addSubview(innerContainer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        label: String,
        theme: Theme,
        dark: Bool,
        contentSizeCategory: UIContentSizeCategory,
        horizontalInset: CGFloat,
        rowHeight: CGFloat
    ) {
        let insetChanged = abs(self.horizontalInset - horizontalInset) > 0.5 || abs(self.rowHeight - rowHeight) > 0.5
        self.horizontalInset = horizontalInset
        self.rowHeight = rowHeight

        let textChanged = configuredLabel != label
        let appearanceChanged = configuredDark != dark
        let categoryChanged = configuredCategory != contentSizeCategory

        configuredLabel = label
        configuredDark = dark
        configuredCategory = contentSizeCategory

        if textChanged {
            titleLabel.text = label
        }
        if categoryChanged {
            let sizeTraits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
            titleLabel.font = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: sizeTraits)
        }
        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            backgroundColor = theme.uiPage.resolvedColor(with: styleTraits)
            dotView.backgroundColor = theme.uiAccent.resolvedColor(with: styleTraits)
            titleLabel.textColor = UIColor.secondaryLabel.resolvedColor(with: styleTraits)
        }
        if textChanged || categoryChanged || insetChanged {
            setNeedsLayout()
        }
    }

    func setYieldOffset(_ offset: CGFloat) {
        innerContainer.layer.transform = offset > 0.01
            ? CATransform3DMakeTranslation(0, offset, 0)
            : CATransform3DIdentity
    }

    func updatePulseAnimation(reduceMotion: Bool) {
        guard window != nil, !isHidden, !reduceMotion else {
            stopPulseAnimation()
            return
        }
        guard dotView.layer.animation(forKey: StreamingTailCell.pulseAnimationKey) == nil else {
            return
        }
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 1.0
        pulse.toValue = 0.32
        pulse.duration = Self.pulseCycleDuration * 0.5
        pulse.autoreverses = true
        pulse.repeatCount = .infinity
        pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        pulse.timeOffset = CACurrentMediaTime().truncatingRemainder(dividingBy: Self.pulseCycleDuration)
        dotView.layer.add(pulse, forKey: StreamingTailCell.pulseAnimationKey)
    }

    func stopPulseAnimation() {
        dotView.layer.removeAnimation(forKey: StreamingTailCell.pulseAnimationKey)
        dotView.layer.opacity = 1.0
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let contentW = max(0, bounds.width - horizontalInset * 2)
        let innerFrame = CGRect(x: horizontalInset, y: 0, width: contentW, height: min(rowHeight, bounds.height))
        // Preserve active yield transform while updating bounds/position cleanly.
        let savedTransform = innerContainer.layer.transform
        innerContainer.layer.transform = CATransform3DIdentity
        innerContainer.frame = innerFrame
        innerContainer.layer.transform = savedTransform

        let innerBounds = innerContainer.bounds
        let dotY = floor((innerBounds.height - StreamingTailCell.dotDiameter) * 0.5)
        let maxLabelW = max(0, innerBounds.width - StreamingTailCell.dotDiameter - StreamingTailCell.spacing)
        let labelFit = titleLabel.sizeThatFits(CGSize(width: maxLabelW, height: innerBounds.height))
        let labelW = min(maxLabelW, ceil(labelFit.width))
        let labelH = min(innerBounds.height, ceil(labelFit.height))
        let labelY = floor((innerBounds.height - labelH) * 0.5)

        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        titleLabel.textAlignment = isRTL ? .right : .left
        if isRTL {
            let dotX = max(0, innerBounds.width - StreamingTailCell.dotDiameter)
            dotView.frame = CGRect(x: dotX, y: dotY, width: StreamingTailCell.dotDiameter, height: StreamingTailCell.dotDiameter)
            let labelX = max(0, dotX - StreamingTailCell.spacing - labelW)
            titleLabel.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)
        } else {
            dotView.frame = CGRect(x: 0, y: dotY, width: StreamingTailCell.dotDiameter, height: StreamingTailCell.dotDiameter)
            let labelX = StreamingTailCell.dotDiameter + StreamingTailCell.spacing
            titleLabel.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)
        }
    }
}

/// `UICollectionView` subclass forwarding bounds and window changes for synchronous initial bottom scroll
/// and deterministic display-link teardown.
@MainActor
final class ChatUICollectionView: UICollectionView {
    var onLayoutSizeChange: (() -> Void)?
    var onWindowChange: ((Bool) -> Void)?
    private var lastReportedSize: CGSize = .zero

    override func didMoveToWindow() {
        super.didMoveToWindow()
        onWindowChange?(window != nil)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if abs(bounds.size.width - lastReportedSize.width) > 0.5
            || abs(bounds.size.height - lastReportedSize.height) > 0.5 {
            lastReportedSize = bounds.size
            onLayoutSizeChange?()
        }
    }
}

private extension UICollectionViewCell {
    func resetSendAnimation() {
        layer.removeAnimation(forKey: "transform")
        layer.removeAnimation(forKey: "opacity")
        transform = .identity
        alpha = 1
    }
}

/// Pure UIKit day divider matching `DayLine`: two 0.5pt hairline separators flanking
/// a centered `.caption1` secondary label. Constant single-line height, zero SwiftUI hosting.
@MainActor
final class DayDividerCell: UICollectionViewCell {
    static let reuseIdentifier = "day-divider"
    static let spacing: CGFloat = 10
    static let lineHeight: CGFloat = 0.5

    let label = UILabel()
    private let leftLine = UIView()
    private let rightLine = UIView()

    private var configuredWords: String?
    private var configuredDark: Bool?
    private var configuredCategory: UIContentSizeCategory?

    static func height(contentSizeCategory: UIContentSizeCategory) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
        let font = UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: traits)
        return max(18, ceil(font.lineHeight) + 2)
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true

        leftLine.isUserInteractionEnabled = false
        leftLine.isAccessibilityElement = false
        rightLine.isUserInteractionEnabled = false
        rightLine.isAccessibilityElement = false

        label.textAlignment = .center
        label.numberOfLines = 1
        label.adjustsFontForContentSizeCategory = false

        contentView.addSubview(leftLine)
        contentView.addSubview(rightLine)
        contentView.addSubview(label)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(words: String, dark: Bool, contentSizeCategory: UIContentSizeCategory) {
        if configuredWords == words,
           configuredDark == dark,
           configuredCategory == contentSizeCategory {
            return
        }
        let textChanged = configuredWords != words
        let appearanceChanged = configuredDark != dark
        let categoryChanged = configuredCategory != contentSizeCategory

        configuredWords = words
        configuredDark = dark
        configuredCategory = contentSizeCategory

        if textChanged {
            label.text = words
        }
        if categoryChanged {
            let sizeTraits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
            label.font = UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: sizeTraits)
        }
        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            let separatorColor = UIColor.separator.resolvedColor(with: styleTraits)
            leftLine.backgroundColor = separatorColor
            rightLine.backgroundColor = separatorColor
            label.textColor = UIColor.secondaryLabel.resolvedColor(with: styleTraits)
        }
        if textChanged || categoryChanged {
            setNeedsLayout()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let bounds = contentView.bounds
        let fit = label.sizeThatFits(CGSize(width: bounds.width, height: bounds.height))
        let labelW = min(bounds.width, ceil(fit.width))
        let labelH = min(bounds.height, ceil(fit.height))
        let labelX = floor((bounds.width - labelW) * 0.5)
        let labelY = floor((bounds.height - labelH) * 0.5)
        label.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)

        let lineY = bounds.midY - Self.lineHeight * 0.5
        let leftW = max(0, labelX - Self.spacing)
        let rightX = labelX + labelW + Self.spacing
        let rightW = max(0, bounds.width - rightX)
        leftLine.frame = CGRect(x: 0, y: lineY, width: leftW, height: Self.lineHeight)
        rightLine.frame = CGRect(x: rightX, y: lineY, width: rightW, height: Self.lineHeight)
    }
}

/// Pure UIKit right-aligned user message bubble matching `MessageBubble` for plain text
/// messages without chips, quotes, or a pending caption. Exact cached sizing, native
/// text selection, zero SwiftUI hosting.
@MainActor
final class PlainMessageBubbleCell: UICollectionViewCell {
    static let reuseIdentifier = "plain-message-bubble"
    static let horizontalPadding: CGFloat = 12
    static let verticalPadding: CGFloat = 8
    static let cornerRadius: CGFloat = 16
    static let leadingInset: CGFloat = 48

    private struct SizeCacheKey: Hashable {
        let text: String
        let width: Int
        let category: UIContentSizeCategory
    }

    private static var sizeCache: [SizeCacheKey: CGSize] = [:]
    private static let maxSizeCacheEntries = 512

    let bubbleView = UIView()
    let textView = UITextView(usingTextLayoutManager: false)

    private var configuredText: String?
    private var configuredDark: Bool?
    private var configuredCategory: UIContentSizeCategory?
    private var bubbleSize: CGSize = .zero

    static func maxBubbleWidth(for contentWidth: CGFloat) -> CGFloat {
        guard contentWidth > 0 else { return 0 }
        return max(1, contentWidth - min(leadingInset, contentWidth * 0.5))
    }

    static func measureSize(
        text: String,
        contentWidth: CGFloat,
        contentSizeCategory: UIContentSizeCategory
    ) -> CGSize {
        guard contentWidth > 0 else {
            return CGSize(width: 44, height: 36)
        }
        let widthToken = Int(contentWidth.rounded())
        let key = SizeCacheKey(text: text, width: widthToken, category: contentSizeCategory)
        if let cached = sizeCache[key] {
            return cached
        }

        let traits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
        let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
        let maxBubbleW = maxBubbleWidth(for: contentWidth)
        let maxTextW = max(1, maxBubbleW - horizontalPadding * 2)

        let measuredString = (text.hasSuffix("\n") ? text + " " : text) as NSString
        let rect = measuredString.boundingRect(
            with: CGSize(width: maxTextW, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: [.font: font],
            context: nil
        )
        let textW = min(maxTextW, ceil(rect.width) + 1)
        let textH = max(ceil(font.lineHeight), ceil(rect.height))
        let size = CGSize(
            width: min(maxBubbleW, textW + horizontalPadding * 2),
            height: textH + verticalPadding * 2
        )

        if sizeCache.count >= maxSizeCacheEntries {
            sizeCache.removeAll(keepingCapacity: true)
        }
        sizeCache[key] = size
        return size
    }

    static func clearSizeCache() {
        sizeCache.removeAll(keepingCapacity: true)
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true

        bubbleView.layer.cornerRadius = Self.cornerRadius
        bubbleView.layer.cornerCurve = .continuous

        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = false
        textView.backgroundColor = .clear
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.dataDetectorTypes = []
        textView.adjustsFontForContentSizeCategory = false

        bubbleView.addSubview(textView)
        contentView.addSubview(bubbleView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        text: String,
        bubbleSize: CGSize,
        theme: Theme,
        dark: Bool,
        contentSizeCategory: UIContentSizeCategory
    ) {
        let sizeChanged = abs(self.bubbleSize.width - bubbleSize.width) > 0.5
            || abs(self.bubbleSize.height - bubbleSize.height) > 0.5
        if configuredText == text,
           configuredDark == dark,
           configuredCategory == contentSizeCategory,
           !sizeChanged {
            return
        }
        let textChanged = configuredText != text
        let appearanceChanged = configuredDark != dark
        let categoryChanged = configuredCategory != contentSizeCategory

        configuredText = text
        configuredDark = dark
        configuredCategory = contentSizeCategory
        self.bubbleSize = bubbleSize

        if categoryChanged {
            let sizeTraits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
            textView.font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: sizeTraits)
        }
        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            bubbleView.backgroundColor = theme.uiAccentSoft.resolvedColor(with: styleTraits)
            textView.textColor = theme.uiInk.resolvedColor(with: styleTraits)
        }
        if textChanged {
            textView.text = text
        }
        if textChanged || categoryChanged || sizeChanged {
            setNeedsLayout()
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        resetSendAnimation()
        textView.selectedTextRange = nil
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let bounds = contentView.bounds
        let maxW = Self.maxBubbleWidth(for: bounds.width)
        let bubbleW = min(maxW, bubbleSize.width > 0 ? bubbleSize.width : maxW)
        let bubbleH = bounds.height
        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        let bubbleX = isRTL ? 0 : max(0, bounds.width - bubbleW)
        let bubbleFrame = CGRect(
            x: bubbleX,
            y: 0,
            width: bubbleW,
            height: bubbleH
        )
        if bubbleView.frame != bubbleFrame {
            bubbleView.frame = bubbleFrame
        }
        let textFrame = CGRect(
            x: Self.horizontalPadding,
            y: Self.verticalPadding,
            width: max(0, bubbleW - Self.horizontalPadding * 2),
            height: max(0, bubbleH - Self.verticalPadding * 2)
        )
        if textView.frame != textFrame {
            textView.frame = textFrame
        }
    }
}

/// Pure UIKit single-line collapsed Activity header matching completed `ActivityView`:
/// `chevron.right` (`.caption1.semibold`) + `Words.activity(...)` (`.subheadline`, `.secondary`).
/// Tapping flips the turn open into an expanded `HostedRowCell`.
@MainActor
final class CollapsedActivityCell: UICollectionViewCell {
    static let reuseIdentifier = "collapsed-activity"
    private static let spacing: CGFloat = 6
    private static var chevronImageCache: [UIContentSizeCategory: UIImage] = [:]

    private final class TapButton: UIControl {
        let chevronView = UIImageView()
        let titleLabel = UILabel()

        override var isHighlighted: Bool {
            didSet {
                alpha = isHighlighted ? 0.45 : 1.0
            }
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = .clear
            isAccessibilityElement = true
            accessibilityTraits = .button

            chevronView.contentMode = .scaleAspectFit
            chevronView.isUserInteractionEnabled = false
            chevronView.isAccessibilityElement = false

            titleLabel.numberOfLines = 1
            titleLabel.lineBreakMode = .byTruncatingTail
            titleLabel.isUserInteractionEnabled = false
            titleLabel.isAccessibilityElement = false
            titleLabel.adjustsFontForContentSizeCategory = false

            addSubview(chevronView)
            addSubview(titleLabel)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            let bounds = self.bounds
            let chevronSize = chevronView.image?.size ?? CGSize(width: 8, height: 12)
            let chevronW = ceil(chevronSize.width)
            let chevronH = ceil(chevronSize.height)
            let chevronY = floor((bounds.height - chevronH) * 0.5)
            let maxLabelW = max(0, bounds.width - chevronW - CollapsedActivityCell.spacing)
            let labelFit = titleLabel.sizeThatFits(CGSize(width: maxLabelW, height: bounds.height))
            let labelW = min(maxLabelW, ceil(labelFit.width))
            let labelH = min(bounds.height, ceil(labelFit.height))
            let labelY = floor((bounds.height - labelH) * 0.5)

            let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
            if isRTL {
                let chevronX = max(0, bounds.width - chevronW)
                chevronView.frame = CGRect(x: chevronX, y: chevronY, width: chevronW, height: chevronH)
                let labelX = max(0, chevronX - CollapsedActivityCell.spacing - labelW)
                titleLabel.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)
            } else {
                chevronView.frame = CGRect(x: 0, y: chevronY, width: chevronW, height: chevronH)
                let labelX = chevronW + CollapsedActivityCell.spacing
                titleLabel.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)
            }
        }
    }

    private let button = TapButton()
    private var configuredLabel: String?
    private var configuredDark: Bool?
    private var configuredCategory: UIContentSizeCategory?
    private var onTap: (() -> Void)?

    var labelText: String? { button.titleLabel.text }
    var chevronFrameInContent: CGRect { button.chevronView.frame }
    var titleFrameInContent: CGRect { button.titleLabel.frame }

    static func height(contentSizeCategory: UIContentSizeCategory) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
        let font = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: traits)
        return max(24, ceil(font.lineHeight) + 4)
    }

    private static func chevronImage(for contentSizeCategory: UIContentSizeCategory) -> UIImage? {
        if let cached = chevronImageCache[contentSizeCategory] {
            return cached
        }
        let traits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
        let captionBase = UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: traits)
        let chevronFont = UIFont.systemFont(ofSize: captionBase.pointSize, weight: .semibold)
        let config = UIImage.SymbolConfiguration(font: chevronFont)
        guard let image = UIImage(systemName: "chevron.right", withConfiguration: config)?
            .withRenderingMode(.alwaysTemplate)
            .imageFlippedForRightToLeftLayoutDirection() else {
            return nil
        }
        chevronImageCache[contentSizeCategory] = image
        return image
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true
        button.addTarget(self, action: #selector(handleTap), for: .touchUpInside)
        contentView.addSubview(button)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        label: String,
        dark: Bool,
        contentSizeCategory: UIContentSizeCategory,
        onTap: @escaping () -> Void
    ) {
        self.onTap = onTap
        if configuredLabel == label,
           configuredDark == dark,
           configuredCategory == contentSizeCategory {
            return
        }
        let textChanged = configuredLabel != label
        let appearanceChanged = configuredDark != dark
        let categoryChanged = configuredCategory != contentSizeCategory

        configuredLabel = label
        configuredDark = dark
        configuredCategory = contentSizeCategory

        if textChanged {
            button.titleLabel.text = label
            button.accessibilityLabel = label
        }
        if categoryChanged {
            let sizeTraits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
            button.titleLabel.font = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: sizeTraits)
            button.chevronView.image = Self.chevronImage(for: contentSizeCategory)
        }
        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            let secondary = UIColor.secondaryLabel.resolvedColor(with: styleTraits)
            button.titleLabel.textColor = secondary
            button.chevronView.tintColor = secondary
        }
        if textChanged || categoryChanged {
            button.setNeedsLayout()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if button.frame != contentView.bounds {
            button.frame = contentView.bounds
        }
    }

    @objc private func handleTap() {
        onTap?()
    }

    func triggerTap() {
        handleTap()
    }
}

/// Pure UIKit live streaming tail line shown at the bottom of an active reply once
/// at least one visible reply block has rendered: a 7pt accent pulsing dot (pure GPU
/// `CABasicAnimation`, zero timers, Reduce Motion aware) + 1-line secondary label.
@MainActor
final class StreamingTailCell: UICollectionViewCell {
    static let reuseIdentifier = "streaming-tail"
    static let pulseAnimationKey = "rufi.streamingTail.pulse"
    static let dotDiameter: CGFloat = 7
    static let spacing: CGFloat = 8

    let dotView = UIView()
    let titleLabel = UILabel()

    private var configuredLabel: String?
    private var configuredDark: Bool?
    private var configuredCategory: UIContentSizeCategory?

    var labelText: String? { titleLabel.text }
    var dotFrameInContent: CGRect { dotView.frame }
    var titleFrameInContent: CGRect { titleLabel.frame }
    var isPulseAnimating: Bool { dotView.layer.animation(forKey: Self.pulseAnimationKey) != nil }

    static func height(contentSizeCategory: UIContentSizeCategory) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
        let font = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: traits)
        return max(24, ceil(font.lineHeight) + 4)
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true
        isAccessibilityElement = true

        dotView.layer.cornerRadius = Self.dotDiameter * 0.5
        dotView.isUserInteractionEnabled = false
        dotView.isAccessibilityElement = false

        titleLabel.numberOfLines = 1
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.isUserInteractionEnabled = false
        titleLabel.isAccessibilityElement = false
        titleLabel.adjustsFontForContentSizeCategory = false

        contentView.addSubview(dotView)
        contentView.addSubview(titleLabel)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleReduceMotionChanged),
            name: UIAccessibility.reduceMotionStatusDidChangeNotification,
            object: nil
        )
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    func configure(
        label: String,
        theme: Theme,
        dark: Bool,
        contentSizeCategory: UIContentSizeCategory
    ) {
        if configuredLabel == label,
           configuredDark == dark,
           configuredCategory == contentSizeCategory {
            updatePulseAnimation()
            return
        }
        let textChanged = configuredLabel != label
        let appearanceChanged = configuredDark != dark
        let categoryChanged = configuredCategory != contentSizeCategory

        configuredLabel = label
        configuredDark = dark
        configuredCategory = contentSizeCategory

        if textChanged {
            titleLabel.text = label
            accessibilityLabel = label
        }
        if categoryChanged {
            let sizeTraits = UITraitCollection(preferredContentSizeCategory: contentSizeCategory)
            titleLabel.font = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: sizeTraits)
        }
        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            dotView.backgroundColor = theme.uiAccent.resolvedColor(with: styleTraits)
            titleLabel.textColor = UIColor.secondaryLabel.resolvedColor(with: styleTraits)
        }
        updatePulseAnimation()
        if textChanged || categoryChanged {
            setNeedsLayout()
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        contentView.alpha = 1
        stopPulseAnimation()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            stopPulseAnimation()
        } else {
            updatePulseAnimation()
        }
    }

    func updatePulseAnimation() {
        guard window != nil, !UIAccessibility.isReduceMotionEnabled else {
            stopPulseAnimation()
            return
        }
        guard dotView.layer.animation(forKey: Self.pulseAnimationKey) == nil else {
            return
        }
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 1.0
        pulse.toValue = 0.32
        pulse.duration = 1.4
        pulse.autoreverses = true
        pulse.repeatCount = .infinity
        pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        pulse.timeOffset = CACurrentMediaTime().truncatingRemainder(dividingBy: 2.8)
        dotView.layer.add(pulse, forKey: Self.pulseAnimationKey)
    }

    func stopPulseAnimation() {
        dotView.layer.removeAnimation(forKey: Self.pulseAnimationKey)
        dotView.layer.opacity = 1.0
    }

    @objc private func handleReduceMotionChanged() {
        updatePulseAnimation()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let bounds = contentView.bounds
        let dotY = floor((bounds.height - Self.dotDiameter) * 0.5)
        let maxLabelW = max(0, bounds.width - Self.dotDiameter - Self.spacing)
        let labelFit = titleLabel.sizeThatFits(CGSize(width: maxLabelW, height: bounds.height))
        let labelW = min(maxLabelW, ceil(labelFit.width))
        let labelH = min(bounds.height, ceil(labelFit.height))
        let labelY = floor((bounds.height - labelH) * 0.5)

        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        titleLabel.textAlignment = isRTL ? .right : .left
        if isRTL {
            let dotX = max(0, bounds.width - Self.dotDiameter)
            dotView.frame = CGRect(x: dotX, y: dotY, width: Self.dotDiameter, height: Self.dotDiameter)
            let labelX = max(0, dotX - Self.spacing - labelW)
            titleLabel.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)
        } else {
            dotView.frame = CGRect(x: 0, y: dotY, width: Self.dotDiameter, height: Self.dotDiameter)
            let labelX = Self.dotDiameter + Self.spacing
            titleLabel.frame = CGRect(x: labelX, y: labelY, width: labelW, height: labelH)
        }
    }
}

/// Native `UITextView` cell for Markdown prose blocks (instant measurement, native
/// text selection, VoiceOver, and Rufi link safety).
@MainActor
final class NativeMarkdownCell: UICollectionViewCell, UITextViewDelegate {
    static let reuseIdentifier = "native-markdown"
    static let emergeTranslationKey = "rufi.gel.emerge.y"
    static let emergeOpacityKey = "rufi.gel.emerge.opacity"

    let textView = UITextView(usingTextLayoutManager: false)
    private var lastAttributed: NSAttributedString?
    private var configuredText: String?
    private var configuredDark: Bool?
    private var configuredFontSizeTenths: Int?
    private var configuredPerson: String?
    private(set) var attributedTextAssignCount = 0
    private var person = ""
    private var onFollowPath: ((String) -> Void)?

    var hasActiveGelEmergence: Bool {
        textView.layer.animation(forKey: Self.emergeTranslationKey) != nil
            || textView.layer.animation(forKey: Self.emergeOpacityKey) != nil
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = false
        textView.backgroundColor = .clear
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.dataDetectorTypes = []
        textView.adjustsFontForContentSizeCategory = false
        textView.delegate = self
        contentView.addSubview(textView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        clearGelEmergence()
        textView.selectedTextRange = nil
    }

    /// One-shot additive CoreAnimation emergence (`+6 pt → 0`, `opacity 0.45 → 1.0`,
    /// 180 ms cubic ease-out `(0.33, 1.0, 0.67, 1.0)`). Keeps model layer values at
    /// `.identity` and `1.0` with zero offscreen masks.
    func playGelEmergence(reduceMotion: Bool = UIAccessibility.isReduceMotionEnabled) {
        guard !reduceMotion, window != nil else { return }
        let timing = CAMediaTimingFunction(controlPoints: 0.33, 1.0, 0.67, 1.0)

        let translate = CABasicAnimation(keyPath: "transform.translation.y")
        translate.fromValue = 6.0
        translate.toValue = 0.0
        translate.duration = 0.18
        translate.timingFunction = timing
        translate.isAdditive = true

        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.45
        fade.toValue = 1.0
        fade.duration = 0.18
        fade.timingFunction = timing

        textView.layer.add(translate, forKey: Self.emergeTranslationKey)
        textView.layer.add(fade, forKey: Self.emergeOpacityKey)
    }

    func clearGelEmergence() {
        textView.layer.removeAnimation(forKey: Self.emergeTranslationKey)
        textView.layer.removeAnimation(forKey: Self.emergeOpacityKey)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if textView.frame != contentView.bounds {
            textView.frame = contentView.bounds
        }
    }

    func configure(
        text: String,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat,
        person: String,
        onFollowPath: @escaping (String) -> Void
    ) {
        self.person = person
        self.onFollowPath = onFollowPath
        let sizeTenths = Int((fontSize * 10).rounded())
        if configuredText == text,
           configuredDark == dark,
           configuredFontSizeTenths == sizeTenths,
           configuredPerson == person {
            return
        }
        let appearanceChanged = configuredDark != dark
        configuredText = text
        configuredDark = dark
        configuredFontSizeTenths = sizeTenths
        configuredPerson = person

        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            textView.linkTextAttributes = [
                .foregroundColor: theme.uiAccentInk.resolvedColor(with: styleTraits),
                .underlineStyle: NSUnderlineStyle.single.rawValue,
            ]
        }
        let attributed = MarkdownAttributedRenderer.render(
            text,
            theme: theme,
            dark: dark,
            fontSize: fontSize,
            person: person
        )
        if lastAttributed !== attributed {
            if !textView.attributedText.isEqual(to: attributed) {
                textView.attributedText = attributed
                attributedTextAssignCount += 1
            }
            lastAttributed = attributed
        }
    }

    func textView(
        _ textView: UITextView,
        primaryActionFor textItem: UITextItem,
        defaultAction: UIAction
    ) -> UIAction? {
        guard case let .link(url) = textItem.content else {
            return defaultAction
        }
        switch ReplyLink.of(url, person: person) {
        case let .page(path):
            return UIAction { [weak self] _ in
                self?.onFollowPath?(path)
            }
        case .web:
            return defaultAction
        case .nothing:
            return nil
        }
    }
}

/// Pure UIKit horizontally scrolling monospaced code block matching `CodeBlock`
/// in `ReplyView.swift` (`theme.side`, 8pt continuous corner radius, 10pt padding,
/// 0.85× monospaced font, selectable text). Zero SwiftUI hosting.
@MainActor
final class CodeBlockCell: UICollectionViewCell {
    static let reuseIdentifier = "code-block"
    static let padding: CGFloat = 10
    static let cornerRadius: CGFloat = 8

    private struct SizeCacheKey: Hashable {
        let code: String
        let fontSizeTenths: Int
    }

    private static var sizeCache: [SizeCacheKey: CGSize] = [:]
    private static let maxSizeCacheEntries = 256

    static func clearSizeCache() {
        sizeCache.removeAll(keepingCapacity: false)
    }

    let scrollView = UIScrollView()
    let textView = UITextView(usingTextLayoutManager: false)

    private var configuredCode: String?
    private var configuredDark: Bool?
    private var configuredFontSizeTenths: Int?
    private var measuredContentSize: CGSize = .zero

    static func measureSize(code: String, fontSize: CGFloat) -> CGSize {
        let sizeTenths = Int((fontSize * 10).rounded())
        let key = SizeCacheKey(code: code, fontSizeTenths: sizeTenths)
        if let cached = sizeCache[key] {
            return cached
        }
        let mono = UIFont.monospacedSystemFont(ofSize: fontSize * 0.85, weight: .regular)
        let measuredString = (code.hasSuffix("\n") ? code + " " : code) as NSString
        let rect = measuredString.boundingRect(
            with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: [.font: mono],
            context: nil
        )
        let size = CGSize(
            width: ceil(rect.width) + 2 + padding * 2,
            height: max(ceil(mono.lineHeight), ceil(rect.height)) + padding * 2
        )
        if sizeCache.count >= maxSizeCacheEntries {
            sizeCache.removeAll(keepingCapacity: true)
        }
        sizeCache[key] = size
        return size
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true

        scrollView.layer.cornerRadius = Self.cornerRadius
        scrollView.layer.cornerCurve = .continuous
        scrollView.showsHorizontalScrollIndicator = true
        scrollView.showsVerticalScrollIndicator = false
        scrollView.alwaysBounceHorizontal = false
        scrollView.alwaysBounceVertical = false
        scrollView.scrollsToTop = false

        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = false
        textView.backgroundColor = .clear
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.dataDetectorTypes = []
        textView.adjustsFontForContentSizeCategory = false

        scrollView.addSubview(textView)
        contentView.addSubview(scrollView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        textView.selectedTextRange = nil
        scrollView.contentOffset = .zero
    }

    func configure(
        code: String,
        contentSize: CGSize,
        theme: Theme,
        dark: Bool,
        fontSize: CGFloat
    ) {
        let sizeTenths = Int((fontSize * 10).rounded())
        let sizeChanged = abs(measuredContentSize.width - contentSize.width) > 0.5
            || abs(measuredContentSize.height - contentSize.height) > 0.5
        if configuredCode == code,
           configuredDark == dark,
           configuredFontSizeTenths == sizeTenths,
           !sizeChanged {
            return
        }
        let codeChanged = configuredCode != code
        let appearanceChanged = configuredDark != dark
        let fontChanged = configuredFontSizeTenths != sizeTenths

        configuredCode = code
        configuredDark = dark
        configuredFontSizeTenths = sizeTenths
        measuredContentSize = contentSize

        if fontChanged {
            textView.font = UIFont.monospacedSystemFont(ofSize: fontSize * 0.85, weight: .regular)
        }
        if appearanceChanged {
            let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            scrollView.backgroundColor = theme.uiSide.resolvedColor(with: styleTraits)
            textView.textColor = theme.uiInk.resolvedColor(with: styleTraits)
        }
        if codeChanged {
            textView.text = code
            scrollView.contentOffset = .zero
        }
        if codeChanged || fontChanged || sizeChanged {
            setNeedsLayout()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let bounds = contentView.bounds
        if scrollView.frame != bounds {
            scrollView.frame = bounds
        }
        let contentW = max(bounds.width, measuredContentSize.width)
        let textFrame = CGRect(
            x: Self.padding,
            y: Self.padding,
            width: max(0, contentW - Self.padding * 2),
            height: max(0, bounds.height - Self.padding * 2)
        )
        if textView.frame != textFrame {
            textView.frame = textFrame
        }
        let nextContentSize = CGSize(width: contentW, height: bounds.height)
        if scrollView.contentSize != nextContentSize {
            scrollView.contentSize = nextContentSize
        }
    }
}

/// Pure UIKit horizontally scrolling GFM Markdown table matching `MarkdownUI.Theme.rufi`
/// (semibold header row, 8pt/5pt cell padding, 0.5pt horizontal separator borders).
/// Pools cell labels and border lines across reuse with zero SwiftUI hosting.
@MainActor
final class MarkdownTableCell: UICollectionViewCell {
    static let reuseIdentifier = "markdown-table"
    private static let horizontalCellPad: CGFloat = 8
    private static let verticalCellPad: CGFloat = 5
    private static let borderThickness: CGFloat = 0.5

    let scrollView = UIScrollView()
    private(set) var cellTextViews: [UITextView] = []
    private var borderViews: [UIView] = []

    private var configuredText: String?
    private var configuredDark: Bool?
    private var configuredFontSizeTenths: Int?
    private var table: MarkdownAttributedRenderer.RenderedTable?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true

        scrollView.showsHorizontalScrollIndicator = true
        scrollView.showsVerticalScrollIndicator = false
        scrollView.alwaysBounceHorizontal = false
        scrollView.alwaysBounceVertical = false
        scrollView.scrollsToTop = false
        contentView.addSubview(scrollView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        for view in cellTextViews {
            view.selectedTextRange = nil
        }
        scrollView.contentOffset = .zero
    }

    func configure(
        text: String,
        table: MarkdownAttributedRenderer.RenderedTable,
        dark: Bool,
        fontSize: CGFloat
    ) {
        let sizeTenths = Int((fontSize * 10).rounded())
        if configuredText == text,
           configuredDark == dark,
           configuredFontSizeTenths == sizeTenths {
            return
        }
        let textChanged = configuredText != text
        configuredText = text
        configuredDark = dark
        configuredFontSizeTenths = sizeTenths
        self.table = table

        let styleTraits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let separatorColor = UIColor.separator.resolvedColor(with: styleTraits)

        let totalCells = table.rows.count * table.columnWidths.count
        while cellTextViews.count < totalCells {
            let textView = UITextView(usingTextLayoutManager: false)
            textView.isEditable = false
            textView.isSelectable = true
            textView.isScrollEnabled = false
            textView.backgroundColor = .clear
            textView.textContainerInset = .zero
            textView.textContainer.lineFragmentPadding = 0
            textView.dataDetectorTypes = []
            textView.adjustsFontForContentSizeCategory = false
            scrollView.addSubview(textView)
            cellTextViews.append(textView)
        }
        let neededBorders = table.rows.count + 1
        while borderViews.count < neededBorders {
            let line = UIView()
            line.isUserInteractionEnabled = false
            line.isAccessibilityElement = false
            scrollView.addSubview(line)
            borderViews.append(line)
        }

        var cellIdx = 0
        for row in table.rows {
            for attributed in row.cells {
                let view = cellTextViews[cellIdx]
                view.isHidden = false
                if textChanged {
                    view.selectedTextRange = nil
                }
                view.attributedText = attributed
                cellIdx += 1
            }
        }
        for i in cellIdx..<cellTextViews.count {
            cellTextViews[i].isHidden = true
            cellTextViews[i].selectedTextRange = nil
        }
        for i in 0..<neededBorders {
            let line = borderViews[i]
            line.isHidden = false
            line.backgroundColor = separatorColor
        }
        for i in neededBorders..<borderViews.count {
            borderViews[i].isHidden = true
        }
        if textChanged {
            scrollView.contentOffset = .zero
        }
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let bounds = contentView.bounds
        if scrollView.frame != bounds {
            scrollView.frame = bounds
        }
        guard let table else { return }

        let colCount = table.columnWidths.count
        let lineWidth = table.totalWidth
        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        var y: CGFloat = 0
        var cellIdx = 0

        for (rowIdx, row) in table.rows.enumerated() {
            borderViews[rowIdx].frame = CGRect(x: 0, y: y, width: lineWidth, height: Self.borderThickness)
            y += Self.borderThickness

            let rowH = table.rowHeights[rowIdx]
            var x: CGFloat = isRTL ? lineWidth : 0
            for col in 0..<colCount {
                let colW = table.columnWidths[col]
                if isRTL {
                    x -= colW
                }
                if col < row.cells.count, cellIdx < cellTextViews.count {
                    let view = cellTextViews[cellIdx]
                    let logical = col < table.alignments.count ? table.alignments[col] : .left
                    let resolved: NSTextAlignment = switch logical {
                    case .center: .center
                    case .right: isRTL ? .left : .right
                    default: isRTL ? .right : .left
                    }
                    if view.textAlignment != resolved {
                        view.textAlignment = resolved
                    }
                    view.frame = CGRect(
                        x: x + Self.horizontalCellPad,
                        y: y + Self.verticalCellPad,
                        width: max(0, colW - Self.horizontalCellPad * 2),
                        height: max(0, rowH - Self.verticalCellPad * 2)
                    )
                    cellIdx += 1
                }
                if !isRTL {
                    x += colW
                }
            }
            y += rowH
        }
        if table.rows.count < borderViews.count {
            borderViews[table.rows.count].frame = CGRect(x: 0, y: y, width: lineWidth, height: Self.borderThickness)
        }
        let nextContentSize = CGSize(width: table.totalWidth, height: bounds.height)
        if scrollView.contentSize != nextContentSize {
            scrollView.contentSize = nextContentSize
        }
    }
}

/// Reusable `UICollectionViewCell` wrapping `LiveVisualCellView`.
/// Detaches cleanly on reuse while leaving the live `WKWebView` warm in `LiveVisualPool`.
@MainActor
private final class LiveVisualCollectionCell: UICollectionViewCell {
    static let reuseIdentifier = "live-visual"

    let visualView = LiveVisualCellView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        contentView.addSubview(visualView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if visualView.frame != contentView.bounds {
            visualView.frame = contentView.bounds
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        visualView.detach()
    }
}

/// Pure UIKit placeholder cell shown while a `rufi-visual` fenced block is still
/// streaming: fixed height, soft shimmer "Loading…", zero SwiftUI hosting, zero `WKWebView`.
@MainActor
private final class StreamingVisualPlaceholderCell: UICollectionViewCell {
    static let reuseIdentifier = "streaming-visual-placeholder"
    static let bottomPadding: CGFloat = 8
    static let totalHeight: CGFloat = CGFloat(VisualCard.waiting) + bottomPadding

    private let cardView = VisualLoadingCardView(cornerRadius: 16)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        cardView.setAnimating(true)
        contentView.addSubview(cardView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(theme: Theme, dark: Bool) {
        cardView.applyTheme(theme, dark: dark)
        cardView.setAnimating(true)
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        cardView.setAnimating(false)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let cardFrame = CGRect(
            x: 0,
            y: 0,
            width: contentView.bounds.width,
            height: max(0, contentView.bounds.height - Self.bottomPadding)
        )
        if cardView.frame != cardFrame {
            cardView.frame = cardFrame
        }
    }
}

/// Reusable `UICollectionViewCell` hosting SwiftUI rows via `UIHostingConfiguration`
/// (complex Markdown tables/code blocks, bubbles, dividers, activity, receipts, word-flow streaming replies).
@MainActor
final class HostedRowCell: UICollectionViewCell {
    static let reuseIdentifier = "hosted-row"

    private(set) var configuredID: ChatCollectionRow.ID?
    private var configuredSignature: Int?
    private var configuredWidth: Int?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        clipsToBounds = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    fileprivate func configure(id: ChatCollectionRow.ID, signature: Int, width: Int, makeView: () -> HostedRowRootView) {
        if configuredID == id, configuredSignature == signature, configuredWidth == width {
            return
        }
        configuredID = id
        configuredSignature = signature
        configuredWidth = width
        let rootView = makeView()
        contentConfiguration = UIHostingConfiguration {
            rootView
                .id(id)
        }
        .margins(.all, 0)
    }

    func releaseConfiguration() {
        configuredID = nil
        configuredSignature = nil
        configuredWidth = nil
        contentConfiguration = nil
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        resetSendAnimation()
        releaseConfiguration()
    }
}

private nonisolated struct HostedHeightSample: Equatable, Sendable {
    let signature: Int
    let height: CGFloat
}

/// Pins hosted SwiftUI row content to `.topLeading` when mounted inside a cell
/// so a momentarily shorter cell never vertically centers oversized content
/// into negative Y, while returning raw intrinsic content during offscreen
/// `sizeThatFits` measurement.
struct HostedRowTopAligner<Content: View>: View {
    @Environment(\.isMeasuringRow) private var isMeasuringRow
    let content: Content

    var body: some View {
        if isMeasuringRow {
            content
        } else {
            // Color.clear takes the exact cell bounds without overflowing its
            // intrinsic size, so UIHostingConfiguration never vertically centers
            // a momentarily taller child into negative Y. The topLeading overlay
            // pins the child's minY to 0 while preserving its full intrinsic
            // height for onGeometryChange measurement.
            Color.clear
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay(alignment: .topLeading) {
                    content
                }
                // Follow the cell as it scrolls under the status bar.
                .ignoresSafeArea(.container, edges: .vertical)
        }
    }
}

/// Single concrete SwiftUI view type hosted inside `HostedRowCell` so SwiftUI
/// preserves internal `@State` (e.g. unfolded receipts, activity steps, streaming pace).
private struct HostedRowRootView: View {
    let row: ChatCollectionRow
    let shell: Shell
    let chat: ChatModel
    let sheet: Bool
    let activityToggles: [String: (running: Bool, open: Bool)]
    let onToggleActivity: (String, Bool, Bool) -> Void
    let onRetryOlder: () -> Void
    let onOpenStep: (Step) -> Void
    let onOpenQuestion: (Chip) -> Void
    let onOpenVisual: (String) -> Void
    let onAskVisual: (String) -> Void
    let onHeightChange: ((CGFloat) -> Void)?

    var body: some View {
        let rowSignature = row.signature
        let measured = content
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: HostedHeightSample.self) { proxy in
                HostedHeightSample(signature: rowSignature, height: proxy.size.height.rounded(.up))
            } action: { sample in
                if sample.height > 0 {
                    onHeightChange?(sample.height)
                }
            }

        HostedRowTopAligner(content: measured)
            .environment(shell.theme)
            .environment(chat)
            .environment(\.openQuestion, onOpenQuestion)
            .environment(\.visualOpen, onOpenVisual)
            .environment(\.visualAsk, onAskVisual)
            .environment(\.openURL, OpenURLAction { url in
                switch ReplyLink.of(url, person: shell.pairing.person.id) {
                case .web:
                    return .systemAction
                case let .page(path):
                    Task { await shell.follow(path, fromSheet: sheet) }
                    return .handled
                case .nothing:
                    return .discarded
                }
            })
            .foregroundStyle(shell.theme.ink)
    }

    @ViewBuilder
    private var content: some View {
        switch row.payload {
        case let .earlier(status):
            EarlierRow(status: status, retry: onRetryOlder)
        case let .complexMarkdown(entryId, _, text, visualOffset):
            MarkdownBlockView(
                text: text,
                incomplete: false,
                id: entryId,
                visualOffset: visualOffset,
                chat: chat
            )
            .equatable()
        case let .activity(turn, steps, running, unfolded, since):
            let activityKey: String = if case let .line(.activity(key)) = row.id { key } else { turn.id }
            let latestKey = chat.projection().latestActivityKeyByTurn[turn.id] ?? turn.id
            ActivityView(
                turn: turn,
                steps: steps,
                running: running,
                since: since,
                unfolded: unfolded,
                showStepsGone: Transcript.activitySegmentIndex(for: activityKey) == 0,
                showDuration: latestKey == turn.id,
                onToggle: { onToggleActivity(activityKey, running, !unfolded) },
                open: onOpenStep
            )
        case let .line(line):
            LineView(
                line: line,
                shell: shell,
                chat: chat,
                sheet: sheet,
                activityToggles: activityToggles,
                onToggleActivity: onToggleActivity,
                open: onOpenStep
            )
        case let .outgoing(message, away):
            MessageBubble(
                text: message.text,
                chips: message.chips,
                caption: message.state == .pending && away ? .pending : nil
            )
            .equatable()
        case let .starting(since):
            ThinkingLine(since: since)
        case .dayDivider, .plainMessageBubble, .collapsedActivity, .nativeMarkdown, .codeBlock, .markdownTable, .visual, .streamingVisualPlaceholder, .streamingTail:
            EmptyView()
        }
    }
}

/// Top row shown while earlier history pages are loading or failed.
private struct EarlierRow: View {
    let status: ChatModel.Older
    let retry: () -> Void

    var body: some View {
        Group {
            switch status {
            case .failed:
                HStack(spacing: 8) {
                    Text("Rufi couldn't load earlier messages.")
                    Button("Retry", systemImage: "arrow.clockwise", action: retry)
                }
            default:
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("Loading earlier messages…")
                }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity)
    }
}
