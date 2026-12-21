import SwiftUI

extension HomeBlock {
    var resizeLabel: String { compact ? "Make wide" : "Make compact" }
    var resizeIcon: String { compact ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left" }
}

// MARK: - Pixel-Locked Focus Grid Constants & Geometry

nonisolated enum FocusTileMetrics {
    static let compactHeight: CGFloat = 148
    static let wideHeight: CGFloat = 116
    static let columnSpacing: CGFloat = 11
    static let rowSpacing: CGFloat = 12
    static let gridHorizontalPadding: CGFloat = 16
    static let gridTopPadding: CGFloat = 14
    static let cornerRadius: CGFloat = 18
}

/// Exact hit-target geometry for edit badges so `44×44 pt` targets stay strictly
/// disjoint across the `11 pt` column gutter and `12 pt` row gap even during jiggle.
nonisolated enum FocusBadgeGeometry {
    static let hitSize: CGFloat = 44
    static let visualSize: CGFloat = 26
    /// Extends 2 pt past the card's side edge, leaving 7 pt separation across an 11 pt gutter
    /// (and >= 3 pt separation even at worst-case simultaneous opposite ±1.15° + 0.5 pt wobble).
    static let horizontalOutset: CGFloat = 2
    /// Extends 6 pt above the card's top edge, staying strictly inside the 14 pt top scroll inset
    /// and 6 pt clear of the previous row across the 12 pt row gap.
    static let verticalOutset: CGFloat = 6

    static func removeHitRect(for cardFrame: CGRect) -> CGRect {
        CGRect(
            x: cardFrame.minX - horizontalOutset,
            y: cardFrame.minY - verticalOutset,
            width: hitSize,
            height: hitSize
        )
    }

    static func resizeHitRect(for cardFrame: CGRect) -> CGRect {
        CGRect(
            x: cardFrame.maxX + horizontalOutset - hitSize,
            y: cardFrame.minY - verticalOutset,
            width: hitSize,
            height: hitSize
        )
    }
}

nonisolated struct FocusGridGeometry: Sendable {
    struct Item: Equatable, Sendable {
        let isCompact: Bool
        let height: CGFloat
    }

    struct Placement: Equatable, Sendable {
        let frames: [CGRect]
        let totalHeight: CGFloat
    }

    /// Pairs adjacent compact tiles into two equal columns and spans wide or
    /// essential blocks across the full width, never moving a wide block ahead
    /// of a preceding lone compact tile.
    static func layout(
        items: [Item],
        width: CGFloat,
        columnSpacing: CGFloat = FocusTileMetrics.columnSpacing,
        rowSpacing: CGFloat = FocusTileMetrics.rowSpacing
    ) -> Placement {
        guard !items.isEmpty else { return Placement(frames: [], totalHeight: 0) }
        let safeWidth = max(0, width)
        let columnWidth = max(0, (safeWidth - columnSpacing) / 2)
        var frames = Array(repeating: CGRect.zero, count: items.count)
        var y: CGFloat = 0
        var pendingLeft: (index: Int, height: CGFloat)?

        for (index, item) in items.enumerated() {
            if item.isCompact {
                if let left = pendingLeft {
                    let rowHeight = max(left.height, item.height)
                    frames[left.index] = CGRect(x: 0, y: y, width: columnWidth, height: left.height)
                    frames[index] = CGRect(x: columnWidth + columnSpacing, y: y, width: columnWidth, height: item.height)
                    y += rowHeight + rowSpacing
                    pendingLeft = nil
                } else {
                    pendingLeft = (index, item.height)
                }
            } else {
                if let left = pendingLeft {
                    frames[left.index] = CGRect(x: 0, y: y, width: columnWidth, height: left.height)
                    y += left.height + rowSpacing
                    pendingLeft = nil
                }
                frames[index] = CGRect(x: 0, y: y, width: safeWidth, height: item.height)
                y += item.height + rowSpacing
            }
        }

        if let left = pendingLeft {
            frames[left.index] = CGRect(x: 0, y: y, width: columnWidth, height: left.height)
            y += left.height + rowSpacing
        }

        return Placement(frames: frames, totalHeight: max(0, y - rowSpacing))
    }
}

nonisolated struct FocusBlockCompactKey: LayoutValueKey {
    static let defaultValue = false
}

/// Layout only knows about slots. The lifted tile follows the finger independently.
nonisolated struct FocusGridLayout: Layout {
    var columnSpacing: CGFloat = FocusTileMetrics.columnSpacing
    var rowSpacing: CGFloat = FocusTileMetrics.rowSpacing

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 0
        let placement = measure(subviews: subviews, width: width)
        return CGSize(width: width, height: placement.totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let placement = measure(subviews: subviews, width: bounds.width)
        for (subview, frame) in zip(subviews, placement.frames) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: frame.width, height: frame.height)
            )
        }
    }

    private func measure(subviews: Subviews, width: CGFloat) -> FocusGridGeometry.Placement {
        let safeWidth = max(0, width)
        let columnWidth = max(0, (safeWidth - columnSpacing) / 2)
        let items: [FocusGridGeometry.Item] = subviews.map { subview in
            let isCompact = subview[FocusBlockCompactKey.self]
            let measured = subview.sizeThatFits(ProposedViewSize(width: isCompact ? columnWidth : safeWidth, height: nil))
            return FocusGridGeometry.Item(isCompact: isCompact, height: measured.height)
        }
        return FocusGridGeometry.layout(
            items: items,
            width: safeWidth,
            columnSpacing: columnSpacing,
            rowSpacing: rowSpacing
        )
    }
}

// MARK: - Live Reorder Engine with Directional Reverse-Boundary Hysteresis

nonisolated struct FocusReorderEngine: Equatable, Sendable {
    enum SwapDirection: Equatable, Sendable {
        case up
        case down
        case left
        case right
    }

    struct ReversalGuard: Equatable, Sendable {
        let targetKey: String
        let swapPoint: CGPoint
        let direction: SwapDirection
    }

    var reversalGuard: ReversalGuard?

    /// Minimum deliberate finger travel in the opposite direction before allowing
    /// an immediate reversal back across the block just swapped past.
    static let reverseTravelDistance: CGFloat = 24

    mutating func reset() {
        reversalGuard = nil
    }

    /// Computes the live target index for `dragCenter` in `"focus-grid"` coordinates.
    ///
    /// - Distinct destinations are accepted immediately with zero global cooldown so
    ///   fast multi-row drags never stall on an intermediate slot.
    /// - Reversing immediately back across the block just swapped past requires real
    ///   finger travel across a reverse boundary (or settling into the new slot first),
    ///   eliminating stationary fixed-point oscillation across repacked compact + wide rows.
    mutating func targetIndex(
        currentIndex: Int,
        blocks: [HomeBlock],
        frames: [CGRect],
        dragCenter: CGPoint,
        now _: TimeInterval = 0
    ) -> Int? {
        guard blocks.indices.contains(currentIndex),
              frames.count == blocks.count,
              blocks.count > 1
        else { return nil }

        let dragged = blocks[currentIndex]
        let dragFrame = frames[currentIndex]

        // Once the finger settles cleanly inside the card's own new slot, clear any
        // prior reversal guard so a later deliberate reverse move responds immediately.
        if reversalGuard != nil, dragFrame.insetBy(dx: 8, dy: 8).contains(dragCenter) {
            reversalGuard = nil
        }

        // 1. Check empty right-hand slot beside a lone compact tile when dragging a compact tile.
        if dragged.compact {
            for index in blocks.indices where index != currentIndex && blocks[index].compact {
                let frame = frames[index]
                let isLeftColumn = frame.minX < 1
                let hasRightPartner = index + 1 < frames.count && abs(frames[index + 1].minY - frame.minY) < 1
                guard isLeftColumn && !hasRightPartner else { continue }
                let rightSlot = CGRect(
                    x: frame.maxX,
                    y: frame.minY - FocusTileMetrics.rowSpacing * 0.5,
                    width: frame.width + FocusTileMetrics.columnSpacing,
                    height: frame.height + FocusTileMetrics.rowSpacing
                )
                if rightSlot.contains(dragCenter) {
                    let destination = currentIndex < index ? index : index + 1
                    guard destination != currentIndex, blocks.indices.contains(destination) else { continue }
                    let direction: SwapDirection = destination < currentIndex ? .up : .down
                    let swapKey = "\(blocks[index].id):right"
                    guard allowSwap(key: swapKey, direction: direction, dragCenter: dragCenter) else { return nil }
                    reversalGuard = ReversalGuard(targetKey: swapKey, swapPoint: dragCenter, direction: direction)
                    return destination
                }
            }
        }

        // 2. Locate candidate slot under dragCenter (including half-gutter padding).
        var candidateIndex: Int?
        for index in frames.indices where index != currentIndex {
            let expanded = frames[index].insetBy(
                dx: -FocusTileMetrics.columnSpacing * 0.5,
                dy: -FocusTileMetrics.rowSpacing * 0.5
            )
            if expanded.contains(dragCenter) {
                candidateIndex = index
                break
            }
        }

        if candidateIndex == nil {
            if let first = frames.first, dragCenter.y < first.minY, currentIndex != 0 {
                candidateIndex = 0
            } else if let last = frames.last, dragCenter.y > last.maxY, currentIndex != blocks.count - 1 {
                candidateIndex = blocks.count - 1
            }
        }

        guard let targetIndex = candidateIndex, targetIndex != currentIndex else { return nil }
        let targetFrame = frames[targetIndex]
        let swapKey = blocks[targetIndex].id
        let sameRow = abs(targetFrame.minY - dragFrame.minY) < 1
        let direction: SwapDirection
        if sameRow {
            direction = targetIndex > currentIndex ? .right : .left
        } else {
            direction = targetIndex < currentIndex ? .up : .down
        }

        guard allowSwap(key: swapKey, direction: direction, dragCenter: dragCenter) else { return nil }

        // 3. Post-swap geometry threshold prevents premature swaps when crossing taller cards.
        switch direction {
        case .right:
            guard dragCenter.x >= targetFrame.minX + targetFrame.width * 0.35 else { return nil }
        case .left:
            guard dragCenter.x <= targetFrame.maxX - targetFrame.width * 0.35 else { return nil }
        case .up:
            let thresholdY = targetFrame.minY + min(targetFrame.height * 0.55, dragFrame.height * 0.72)
            guard dragCenter.y <= thresholdY else { return nil }
        case .down:
            let thresholdY = targetFrame.maxY - min(targetFrame.height * 0.55, dragFrame.height * 0.72)
            guard dragCenter.y >= thresholdY else { return nil }
        }

        reversalGuard = ReversalGuard(targetKey: swapKey, swapPoint: dragCenter, direction: direction)
        return targetIndex
    }

    private func allowSwap(key: String, direction: SwapDirection, dragCenter: CGPoint) -> Bool {
        guard let guardState = reversalGuard, guardState.targetKey == key else { return true }
        switch (guardState.direction, direction) {
        case (.up, .down):
            return dragCenter.y >= guardState.swapPoint.y + Self.reverseTravelDistance
        case (.down, .up):
            return dragCenter.y <= guardState.swapPoint.y - Self.reverseTravelDistance
        case (.left, .right):
            return dragCenter.x >= guardState.swapPoint.x + Self.reverseTravelDistance
        case (.right, .left):
            return dragCenter.x <= guardState.swapPoint.x - Self.reverseTravelDistance
        default:
            return hypot(dragCenter.x - guardState.swapPoint.x, dragCenter.y - guardState.swapPoint.y) >= Self.reverseTravelDistance
        }
    }
}

// MARK: - Revision-Pinned, Viewport-Anchored Drag Session State Machine

@Observable
final class FocusDragSession {
    struct CommitPlan: Equatable, Sendable {
        let baseRevision: Int
        let layout: HomeLayout
    }

    let token: UUID
    let blockId: String
    let startRevision: Int
    let startLayout: HomeLayout
    let startVisibleBlocks: [HomeBlock]
    var order: [HomeBlock]
    private(set) var fingerTravel: CGSize = .zero
    @ObservationIgnored private var liftOrigin: CGPoint?
    @ObservationIgnored var grabOffset: CGSize?
    @ObservationIgnored var cardSize: CGSize = .zero
    /// Finger location in `"focus-viewport"` coordinates (ScrollView viewport space).
    /// Grid coordinates are always derived from `viewportFinger` + observed `scrollOffsetY`.
    @ObservationIgnored var viewportFinger: CGPoint?
    @ObservationIgnored var reorderEngine = FocusReorderEngine()

    init(
        token: UUID = UUID(),
        blockId: String,
        home: HomeLayoutState,
        visibleBlocks: [HomeBlock]
    ) {
        self.token = token
        self.blockId = blockId
        self.startRevision = home.revision
        self.startLayout = home.layout
        self.startVisibleBlocks = visibleBlocks
        self.order = visibleBlocks
    }

    static func gridPoint(
        fromViewport viewportPoint: CGPoint,
        scrollOffsetY: CGFloat,
        horizontalPadding: CGFloat = FocusTileMetrics.gridHorizontalPadding,
        topPadding: CGFloat = FocusTileMetrics.gridTopPadding
    ) -> CGPoint {
        CGPoint(
            x: viewportPoint.x - horizontalPadding,
            y: viewportPoint.y - topPadding + scrollOffsetY
        )
    }

    func draggedOrigin(
        scrollOffsetY: CGFloat,
        horizontalPadding: CGFloat = FocusTileMetrics.gridHorizontalPadding,
        topPadding: CGFloat = FocusTileMetrics.gridTopPadding
    ) -> CGPoint? {
        guard let finger = viewportFinger, let grabOffset else { return nil }
        let gridPt = Self.gridPoint(
            fromViewport: finger,
            scrollOffsetY: scrollOffsetY,
            horizontalPadding: horizontalPadding,
            topPadding: topPadding
        )
        return CGPoint(x: gridPt.x - grabOffset.width, y: gridPt.y - grabOffset.height)
    }

    // Hold finger travel fixed on release. Only the grid offset springs home,
    // so two independent springs can't push the card past its destination.
    var settleCorrection: CGSize {
        CGSize(width: -fingerTravel.width, height: -fingerTravel.height)
    }

    /// Apply the inverse displacement in the same transaction as the slot change.
    func slotCorrection(in frames: [CGRect]) -> CGSize {
        guard let liftOrigin, let index = order.firstIndex(where: { $0.id == blockId }), frames.indices.contains(index)
        else { return .zero }
        return CGSize(width: liftOrigin.x - frames[index].minX, height: liftOrigin.y - frames[index].minY)
    }

    func updateMove(
        startViewportPoint: CGPoint,
        viewportPoint: CGPoint,
        frames: [CGRect],
        scrollOffsetY: CGFloat,
        now: TimeInterval = 0
    ) -> Bool {
        if grabOffset == nil, let index = order.firstIndex(where: { $0.id == blockId }), frames.indices.contains(index) {
            let startGrid = Self.gridPoint(fromViewport: startViewportPoint, scrollOffsetY: scrollOffsetY)
            let frame = frames[index]
            grabOffset = CGSize(width: startGrid.x - frame.minX, height: startGrid.y - frame.minY)
            liftOrigin = frame.origin
            cardSize = frame.size
        }
        viewportFinger = viewportPoint
        return evaluateSwap(frames: frames, scrollOffsetY: scrollOffsetY, now: now)
    }

    /// Re-evaluates swaps when observed scroll offset changes (edge auto-scroll or row repacking).
    func evaluateSwap(
        frames: [CGRect],
        scrollOffsetY: CGFloat,
        now: TimeInterval = 0
    ) -> Bool {
        guard let origin = draggedOrigin(scrollOffsetY: scrollOffsetY),
              let currentIndex = order.firstIndex(where: { $0.id == blockId })
        else { return false }

        if let liftOrigin {
            fingerTravel = CGSize(width: origin.x - liftOrigin.x, height: origin.y - liftOrigin.y)
        }
        let dragCenter = CGPoint(
            x: origin.x + cardSize.width * 0.5,
            y: origin.y + cardSize.height * 0.5
        )
        guard let destination = reorderEngine.targetIndex(
            currentIndex: currentIndex,
            blocks: order,
            frames: frames,
            dragCenter: dragCenter,
            now: now
        ) else { return false }

        let moved = order.remove(at: currentIndex)
        order.insert(moved, at: destination)
        return true
    }

    /// Resolves the final drop location on successful gesture completion before committing.
    func resolveFinalDrop(
        finalViewportPoint: CGPoint?,
        framesProvider: ([HomeBlock]) -> [CGRect],
        scrollOffsetY: CGFloat,
        now: TimeInterval = 0
    ) -> Bool {
        if let finalViewportPoint {
            viewportFinger = finalViewportPoint
        }
        var swappedAny = false
        // Allow up to 2 hops in case a fast fling crossed a row right on release.
        for _ in 0..<2 {
            let frames = framesProvider(order)
            if evaluateSwap(frames: frames, scrollOffsetY: scrollOffsetY, now: now) {
                swappedAny = true
            } else {
                break
            }
        }
        return swappedAny
    }

    /// Produces a save plan ONLY if the live revision still matches `startRevision`
    /// and the visible order actually changed. Never writes against a newer revision.
    func commitPlan(currentRevision: Int) -> CommitPlan? {
        guard currentRevision == startRevision, order != startVisibleBlocks else { return nil }
        return CommitPlan(baseRevision: startRevision, layout: startLayout.reordering(order))
    }

    /// True if a live layout refresh invalidated this in-flight drag.
    func isInvalidated(byLiveRevision liveRevision: Int?) -> Bool {
        liveRevision != startRevision
    }
}

// MARK: - Authentic SpringBoard Size-Proportional Jiggle Physics

nonisolated struct FocusJiggle: Equatable {
    let degrees: Double
    let drift: CGFloat
    let duration: TimeInterval
    let delay: TimeInterval

    init(id: String, compact: Bool) {
        var hash: UInt64 = 14_695_981_039_346_656_037
        for byte in id.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1_099_511_628_211
        }
        degrees = compact ? 1.15 : 0.35
        drift = compact ? 0.5 : 0.35
        duration = .pi / (18 + Double(hash % 5) * 0.65)
        delay = duration * Double(hash % 360) / 180
    }
}

private struct Jiggle: ViewModifier {
    let motion: FocusJiggle?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var angle = 0.0
    @State private var drift: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .rotationEffect(.degrees(angle))
            .offset(x: drift, y: -drift)
            .task(id: motion) {
                guard let motion else {
                    withAnimation(.easeOut(duration: reduceMotion ? 0.01 : 0.16)) {
                        angle = 0
                        drift = 0
                    }
                    return
                }

                // Mount level, then ease into each card's first tilt before repeating.
                await Task.yield()
                guard !Task.isCancelled else { return }
                let entrance = motion.duration / 2 + motion.delay
                withAnimation(.easeInOut(duration: entrance)) {
                    angle = -motion.degrees
                    drift = -motion.drift
                }
                do { try await Task.sleep(for: .seconds(entrance)) } catch { return }
                withAnimation(.easeInOut(duration: motion.duration).repeatForever(autoreverses: true)) {
                    angle = motion.degrees
                    drift = motion.drift
                }
            }
    }
}

/// Only this modifier observes the per-move offset, keeping the card and grid out of the update.
private struct DragOffset: ViewModifier {
    let session: FocusDragSession?

    func body(content: Content) -> some View {
        let travel = session?.fingerTravel ?? .zero
        content.animation(nil) { $0.offset(travel) }
    }
}

// MARK: - Frosted Apple Edit Badge

struct FocusEditBadge: View {
    let symbol: String
    let label: String
    let alignment: Alignment
    let theme: Theme
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(theme.ink)
                .frame(width: FocusBadgeGeometry.visualSize, height: FocusBadgeGeometry.visualSize)
                .background(.regularMaterial, in: .circle)
                .overlay {
                    Circle().strokeBorder(theme.hairline, lineWidth: 0.75)
                }
                .shadow(color: .black.opacity(0.14), radius: 4, x: 0, y: 2)
                .padding(alignment == .topLeading ? .leading : .trailing, 1)
                .frame(width: FocusBadgeGeometry.hitSize, height: FocusBadgeGeometry.hitSize, alignment: alignment)
                .contentShape(.rect)
        }
        .accessibilityLabel(label)
        .buttonStyle(.plain)
    }
}

// MARK: - Unified Pixel-Locked Signal Card (All 25 Signals, Focus & Gallery)

struct FocusSignalCardView: View {
    let title: String
    let symbol: String
    let tint: Color
    let primaryValue: String
    let unit: String
    var detail: String? = nil
    let subtitle: String
    let badge: String?
    let sparkline: [Double?]?
    let usesLineChart: Bool
    let highlightIndex: Int?
    let wide: Bool
    let showChevron: Bool
    let editing: Bool
    let theme: Theme

    var body: some View {
        let hasSparkline = sparkline?.contains(where: { $0 != nil }) ?? false
        VStack(alignment: .leading, spacing: 0) {
            // Top row: IconBadge + title + trailing chevron that smoothly fades in edit mode
            HStack(spacing: 6) {
                IconBadge(symbol: symbol, tint: tint, size: 28)
                Text(title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)
                Spacer(minLength: 2)
                if showChevron {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(theme.muted.opacity(0.55))
                        .opacity(editing ? 0 : 1)
                        .animation(.easeInOut(duration: 0.2), value: editing)
                        .accessibilityHidden(true)
                }
            }
            .frame(height: 28)

            if wide {
                Spacer(minLength: 4)
                HStack(alignment: .bottom, spacing: 16) {
                    VStack(alignment: .leading, spacing: 4) {
                        readingRow
                        footerRow
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    visualSlot(hasSparkline: hasSparkline, height: 38)
                        .frame(maxWidth: 168)
                }
            } else {
                readingRow
                    .padding(.top, 6)

                visualSlot(hasSparkline: hasSparkline, height: 32)
                    .padding(.top, 6)

                Spacer(minLength: 0)

                footerRow
            }
        }
        .padding(.horizontal, wide ? 14 : 13)
        .padding(.vertical, 12)
        .frame(
            maxWidth: .infinity,
            minHeight: wide ? FocusTileMetrics.wideHeight : FocusTileMetrics.compactHeight,
            maxHeight: wide ? FocusTileMetrics.wideHeight : FocusTileMetrics.compactHeight,
            alignment: .topLeading
        )
        .background(theme.card, in: .rect(cornerRadius: FocusTileMetrics.cornerRadius))
        .overlay {
            RoundedRectangle(cornerRadius: FocusTileMetrics.cornerRadius)
                .strokeBorder(theme.hairline, lineWidth: 0.75)
        }
    }

    private var readingRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(primaryValue)
                .font(.system(size: 24, weight: .bold).monospacedDigit())
                .foregroundStyle(theme.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.72)
            if !unit.isEmpty {
                Text(unit)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(theme.muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
            }
        }
    }

    private var footerRow: some View {
        HStack(spacing: 4) {
            Text(subtitle)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(theme.muted)
                .lineLimit(1)
            Spacer(minLength: 2)
            if let badge, !badge.isEmpty {
                Text(badge)
                    .font(.system(size: 10.5, weight: .semibold))
                    .minimumScaleFactor(0.8)
                    .foregroundStyle(theme.accentInk)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(theme.accentSoft, in: .capsule)
                    .lineLimit(1)
            }
        }
    }

    @ViewBuilder
    private func visualSlot(hasSparkline: Bool, height: CGFloat) -> some View {
        Group {
            if hasSparkline, let values = sparkline {
                if usesLineChart {
                    MiniLineSparkline(values: values, color: tint, cardFill: theme.card)
                } else {
                    MiniBarSparkline(values: values, color: tint, highlightIndex: highlightIndex)
                }
            } else if let detail, !detail.isEmpty {
                Text(detail)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(theme.ink)
                    .lineLimit(2)
                    .minimumScaleFactor(0.82)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: wide ? .bottomTrailing : .leading)
                    .multilineTextAlignment(wide ? .trailing : .leading)
            } else {
                SignalQuietBaseline(color: tint, usesLineChart: usesLineChart)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: height)
    }
}

/// Calm, exact-height visual placeholder when a signal has no 7-day daily series,
/// keeping every side-by-side compact and wide tile pixel-locked.
private struct SignalQuietBaseline: View {
    let color: Color
    let usesLineChart: Bool

    var body: some View {
        Canvas { context, size in
            guard size.width > 0, size.height > 0 else { return }
            if usesLineChart {
                var base = Path()
                base.move(to: CGPoint(x: 2, y: size.height - 6))
                base.addLine(to: CGPoint(x: size.width - 2, y: size.height - 6))
                context.stroke(
                    base,
                    with: .color(color.opacity(0.18)),
                    style: StrokeStyle(lineWidth: 2, lineCap: .round)
                )
            } else {
                let count = 7
                let gap: CGFloat = 4
                let barWidth = max(3, (size.width - gap * CGFloat(count - 1)) / CGFloat(count))
                for idx in 0..<count {
                    let x = CGFloat(idx) * (barWidth + gap)
                    let rect = CGRect(x: x, y: size.height - 4, width: barWidth, height: 4)
                    context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(color.opacity(0.14)))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Interactive Focus Grid Item Wrapper (Normal + Edit + Live Drag)

struct FocusEditableTile<Content: View>: View {
    let block: HomeBlock
    let index: Int
    let totalCount: Int
    let editing: Bool
    let busy: Bool
    let drag: FocusDragSession?
    let settling: Bool
    let highlighted: Bool
    let activeDragToken: UUID?
    let theme: Theme
    let remove: () -> Void
    let resize: () -> Void
    let accessibleMove: (Int) -> Void
    let onDragLift: () -> UUID?
    let onDragMove: (UUID, CGPoint, CGPoint) -> Void
    let onDragCommit: (UUID, CGPoint?) -> Void
    let onDragCancel: (UUID) -> Void
    @ViewBuilder let content: () -> Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @GestureState private var gestureActive = false
    @State private var ownedToken: UUID?
    @State private var invalidatedUntilRelease = false

    private var isDragged: Bool { drag != nil && !settling }

    var body: some View {
        let jiggle = editing && !isDragged && !settling && !reduceMotion
            ? FocusJiggle(id: block.id, compact: block.compact) : nil
        tileCore
            .modifier(Jiggle(motion: jiggle))
            .scaleEffect(isDragged ? 1.04 : 1.0)
            .shadow(color: .black.opacity(shadowOpacity), radius: shadowRadius, x: 0, y: shadowY)
            .animation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.8), value: isDragged)
            .animation(.easeInOut(duration: 0.22), value: editing)
            .modifier(DragOffset(session: drag))
            .onChange(of: activeDragToken) { _, liveToken in
                // If the coordinator cancelled our drag (revision refresh, backgrounding,
                // offline, or Done), invalidate this held finger until it lifts.
                if let local = ownedToken, liveToken != local {
                    ownedToken = nil
                    invalidatedUntilRelease = true
                }
            }
            .onChange(of: gestureActive) { wasActive, nowActive in
                if wasActive && !nowActive {
                    invalidatedUntilRelease = false
                    // Normal completion clears `ownedToken` synchronously inside `onEnded`.
                    // If `ownedToken` is still set here, the system interrupted/cancelled the gesture.
                    if let token = ownedToken {
                        ownedToken = nil
                        onDragCancel(token)
                    }
                }
            }
    }

    private var shadowOpacity: Double {
        if isDragged { return colorScheme == .dark ? 0.44 : 0.16 }
        if editing { return colorScheme == .dark ? 0.26 : 0.07 }
        return 0
    }

    private var shadowRadius: CGFloat {
        isDragged ? 20 : (editing ? 8 : 0)
    }

    private var shadowY: CGFloat {
        isDragged ? 10 : (editing ? 3 : 0)
    }

    private var tileCore: some View {
        ZStack {
            content()
                .compositingGroup()
                .allowsHitTesting(!editing)
                .accessibilityHidden(editing)
            if editing {
                Color.clear
                    .contentShape(.rect(cornerRadius: FocusTileMetrics.cornerRadius))
                    .gesture(dragGesture)
                    .padding(.top, 20)
                    .accessibilityElement()
                    .accessibilityLabel("Move \(block.title)")
                    .accessibilityAdjustableAction { direction in
                        let delta = direction == .increment ? 1 : -1
                        let destination = index + delta
                        if (0..<totalCount).contains(destination) {
                            accessibleMove(destination)
                        }
                    }
                    .zIndex(1)
            }
        }
        .overlay {
            if highlighted {
                RoundedRectangle(cornerRadius: FocusTileMetrics.cornerRadius)
                    .strokeBorder(theme.accent.opacity(0.65), lineWidth: 2)
                    .allowsHitTesting(false)
            }
        }
        .overlay(alignment: .topLeading) {
            if editing {
                FocusEditBadge(
                    symbol: "minus",
                    label: "Remove \(block.title)",
                    alignment: .topLeading,
                    theme: theme,
                    action: remove
                )
                .offset(x: -FocusBadgeGeometry.horizontalOutset, y: -FocusBadgeGeometry.verticalOutset)
                .opacity(isDragged ? 0 : 1)
                .disabled(busy)
                .transition(.scale(scale: 0.5).combined(with: .opacity))
                .zIndex(10)
            }
        }
        .overlay(alignment: .topTrailing) {
            if editing && block.kind == "signal" {
                FocusEditBadge(
                    symbol: block.resizeIcon,
                    label: "\(block.resizeLabel), \(block.title)",
                    alignment: .topTrailing,
                    theme: theme,
                    action: resize
                )
                .offset(x: FocusBadgeGeometry.horizontalOutset, y: -FocusBadgeGeometry.verticalOutset)
                .opacity(isDragged ? 0 : 1)
                .disabled(busy)
                .transition(.scale(scale: 0.5).combined(with: .opacity))
                .zIndex(10)
            }
        }
        .allowsHitTesting(!editing || !busy)
    }

    private var dragGesture: some Gesture {
        LongPressGesture(minimumDuration: 0.14)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("focus-viewport")))
            .updating($gestureActive) { value, state, _ in
                if case .second(true, _) = value {
                    state = true
                }
            }
            .onChanged { value in
                guard editing && !busy && !invalidatedUntilRelease else { return }
                switch value {
                case .first:
                    break
                case let .second(true, drag):
                    if ownedToken == nil {
                        ownedToken = onDragLift()
                    }
                    if let token = ownedToken, let drag {
                        onDragMove(token, drag.startLocation, drag.location)
                    }
                case .second(false, _):
                    break
                }
            }
            .onEnded { value in
                invalidatedUntilRelease = false
                guard let token = ownedToken else { return }
                ownedToken = nil
                let finalLocation: CGPoint?
                if case let .second(true, drag) = value {
                    finalLocation = drag?.location
                } else {
                    finalLocation = nil
                }
                onDragCommit(token, finalLocation)
            }
    }
}

// MARK: - Gallery Helpers & Sheet

extension HomeLayout {
    func availableSignals(overview: DeviceOverviewPayload?, history: HealthHistory) -> [HomeBlock] {
        var recorded = overview?.recordedKeys ?? []
        for metric in HealthBentoMetric.allCases where history.days.contains(where: { $0.value(for: metric) != nil }) {
            recorded.insert(metric.deviceMetricKey)
        }
        recorded.subtract(blocks.map(\.id))
        return SignalCatalogItem.all.filter { recorded.contains($0.key) }.map { HomeBlock(kind: "signal", metric: $0.key) }
    }
}

private func galleryDate(_ date: String, today: String) -> String {
    if date == today { return "Today" }
    return Words.printed(date).replacingOccurrences(of: " \(today.prefix(4))", with: "")
}

struct FocusGallery: View {
    let shell: Shell
    let shown: Overview
    let layout: HomeLayout
    let add: (HomeBlock) -> Void
    let ask: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    private var theme: Theme { shell.theme }

    var body: some View {
        let essentials = ["doses", "needs", "upcoming", "recent"].map { HomeBlock(kind: $0) }
            .filter { !layout.blocks.contains($0) }
        let signals = layout.availableSignals(overview: shell.device?.overview, history: shell.history)
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !essentials.isEmpty {
                        Text("Essentials").font(.headline)
                        ForEach(essentials) { block in
                            option(block) { essential(block) }
                        }
                    }
                    if !signals.isEmpty {
                        Text("Your Health Signals").font(.headline)
                        LazyVGrid(
                            columns: [
                                GridItem(.flexible(), spacing: FocusTileMetrics.columnSpacing),
                                GridItem(.flexible(), spacing: FocusTileMetrics.columnSpacing),
                            ],
                            spacing: FocusTileMetrics.rowSpacing
                        ) {
                            ForEach(signals) { block in
                                option(block) { preview(block) }
                            }
                        }
                    }
                    Button("Ask Rufi to pin a lab or medicine", systemImage: "message", action: ask)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(theme.accentInk)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .foregroundStyle(theme.ink)
                .padding(16)
                .disabled(shell.homeBusy || shell.away)
            }
            .background(theme.canvas)
            .safeAreaInset(edge: .bottom) {
                NavigationLink {
                    WidgetsGalleryView(shell: shell)
                } label: {
                    Label("Home Screen Widgets", systemImage: "square.grid.2x2")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .background(.bar)
            }
            .navigationTitle("Add to Focus")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
    }

    private func option(_ block: HomeBlock, @ViewBuilder content: () -> some View) -> some View {
        Button { add(block) } label: {
            content().overlay(alignment: .topTrailing) {
                Image(systemName: "plus").font(.system(size: 12, weight: .bold))
                    .foregroundStyle(theme.onAccent)
                    .frame(width: 24, height: 24)
                    .background(theme.accent, in: .circle)
                    .shadow(color: .black.opacity(0.14), radius: 3, x: 0, y: 1)
                    .offset(x: 5, y: -7)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private func preview(_ block: HomeBlock) -> some View {
        let history = shell.history
        let signals = shell.device?.focus
        if let metric = HealthBentoMetric.allCases.first(where: { $0.deviceMetricKey == block.id }),
           let day = history.days.last(where: { $0.value(for: metric) != nil }),
           day.localDate >= (signals?.sample(block.id, preview: true)?.date ?? "") {
            let today = HealthDates.localDate(of: shell.clock, in: history.zone)
            HealthBentoCardView(
                display: history.bentoDisplay(for: metric, day: day),
                theme: theme,
                dark: scheme == .dark,
                previewDate: galleryDate(day.localDate, today: today)
            )
        } else {
            let zone = shell.device.flatMap { TimeZone(identifier: $0.overview.reportingZone) } ?? history.zone
            FocusSignalTile(
                block: block,
                signals: signals,
                theme: theme,
                previewToday: HealthDates.localDate(of: shell.clock, in: zone)
            )
        }
    }

    private func essential(_ block: HomeBlock) -> some View {
        let row: String?
        let example: String
        let icon: String
        switch block.kind {
        case "doses":
            row = shell.currentToday?.doses.first.map { [$0.at, $0.medicine.name].compactMap { $0 }.joined(separator: "   ") }
            example = "08:00   Vitamin D"
            icon = "pills"
        case "needs":
            row = shown.needsYou.documents.first?.name ?? shown.needsYou.followUps.first { $0.state != "coming_up" }?.followUp.title
            example = "Lab report"
            icon = "tray"
        case "upcoming":
            row = shown.needsYou.followUps.first { $0.state == "coming_up" }?.followUp.title
            example = "Dental checkup"
            icon = "calendar"
        default:
            row = shown.recent.first.map { Words.summary($0.receipt) }
            example = "Lab results"
            icon = "clock"
        }
        return VStack(alignment: .leading, spacing: 8) {
            Label(block.title, systemImage: icon).font(.headline)
            Text(row ?? "Example · \(example)").font(.subheadline).foregroundStyle(theme.muted).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: FocusTileMetrics.cornerRadius))
        .overlay { RoundedRectangle(cornerRadius: FocusTileMetrics.cornerRadius).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }
}

/// Non-bento signals share the exact same pixel-locked card anatomy as core bento signals.
struct FocusSignalTile: View {
    let block: HomeBlock
    let signals: FocusSignals?
    let theme: Theme
    var previewToday: String?
    var editing = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let item = SignalCatalogItem.byKey(block.id)
        let palette = Theme.chartHex(dark: scheme == .dark)
        let tint = Color(uiColor: UIColor(hex: palette[item?.chartColorIndex ?? 0]) ?? theme.uiAccent)
        let title = block.id == "sleep" ? block.title : (item?.shortTitle ?? block.title)
        let sample = signals?.sample(block.id, preview: previewToday != nil)
        let values = signals?.metrics.first { $0.key == block.id }?.days?.map(\.value)
        let parts: (value: String, unit: String, detail: String?) = sample.map {
            SignalCatalogItem.formatReadingParts(key: block.id, value: $0.value, value2: $0.value2, label: $0.label)
        } ?? ("—", "", nil)
        let subtitle = sample.map { reading in
            previewToday.map { galleryDate(reading.date, today: $0) } ?? "Today"
        } ?? (signals == nil ? "Unavailable" : "No data today")

        FocusSignalCardView(
            title: title,
            symbol: item?.symbol ?? "waveform",
            tint: tint,
            primaryValue: parts.value,
            unit: parts.unit,
            detail: parts.detail,
            subtitle: subtitle,
            badge: nil,
            sparkline: values,
            usesLineChart: item?.usesLineChart == true,
            highlightIndex: values?.lastIndex { $0 != nil },
            wide: !block.compact,
            showChevron: previewToday == nil,
            editing: editing,
            theme: theme
        )
    }
}
