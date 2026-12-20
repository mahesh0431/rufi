import SwiftUI
import UniformTypeIdentifiers

/// A local drag never exports the name of a health signal to another app.
private nonisolated struct FocusDrag: Codable, Transferable {
    let key: String
    let revision: Int

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .data).visibility(.ownProcess)
    }
}

extension HomeBlock {
    var resizeLabel: String { compact ? "Make wide" : "Make compact" }
    var resizeIcon: String { compact ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left" }
}

struct FocusEdit: ViewModifier {
    let block: HomeBlock
    let blocks: [HomeBlock]
    let theme: Theme
    let revision: Int
    let busy: Bool
    let remove: () -> Void
    let resize: () -> Void
    let move: ([HomeBlock]) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let index = blocks.firstIndex(of: block) ?? 0
        let tile = content
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .overlay {
                RoundedRectangle(cornerRadius: 18)
                    .strokeBorder(theme.accent.opacity(0.52), style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                    .contentShape(.rect)
                    .draggable(FocusDrag(key: block.id, revision: revision))
                    .dropDestination(for: FocusDrag.self, isEnabled: !busy) { items, _ in
                        guard let drag = items.first, drag.revision == revision,
                              let source = blocks.firstIndex(where: { $0.id == drag.key }) else { return }
                        relocate(source, to: index)
                    }
                    .accessibilityElement()
                    .accessibilityLabel("Move \(block.title)")
                    .accessibilityAdjustableAction { direction in
                        relocate(index, to: index + (direction == .increment ? 1 : -1))
                    }
            }
            .overlay(alignment: .topLeading) {
                badge("minus", label: "Remove \(block.title)", action: remove)
                    .offset(x: -5, y: -18)
            }
            .overlay(alignment: .topTrailing) {
                if block.kind == "signal" {
                    badge(block.resizeIcon, label: "\(block.resizeLabel), \(block.title)", action: resize)
                        .offset(x: 5, y: -18)
                }
            }
            .disabled(busy)
            .allowsHitTesting(!busy)
        if reduceMotion {
            tile
        } else {
            tile.phaseAnimator([-1.0, 1.0]) { view, phase in
                view.rotationEffect(.degrees(index.isMultiple(of: 2) ? phase : -phase))
            } animation: { _ in
                .easeInOut(duration: 0.16 + Double(index % 3) * 0.015)
            }
        }
    }

    private func badge(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 13, weight: .bold))
                .foregroundStyle(theme.ink)
                .frame(width: 24, height: 24)
                .background(theme.card, in: .circle)
                .overlay { Circle().stroke(theme.hairline) }
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .accessibilityLabel(label)
        .buttonStyle(.plain)
    }

    private func relocate(_ source: Int, to destination: Int) {
        guard !busy, source != destination, blocks.indices.contains(destination) else { return }
        var moved = blocks
        let item = moved.remove(at: source)
        moved.insert(item, at: destination)
        move(moved)
    }
}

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
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 14) {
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
                    .frame(width: 22, height: 22)
                    .background(theme.accent, in: .circle)
                    .offset(x: 4, y: -6)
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
            HealthBentoCardView(display: history.bentoDisplay(for: metric, day: day),
                                theme: theme, dark: scheme == .dark,
                                previewDate: galleryDate(day.localDate, today: today))
        } else {
            let zone = shell.device.flatMap { TimeZone(identifier: $0.overview.reportingZone) } ?? history.zone
            FocusSignalTile(block: block, signals: signals, theme: theme,
                            previewToday: HealthDates.localDate(of: shell.clock, in: zone))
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
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }
}

/// Non-bento signals use the same card in the gallery and on Focus.
struct FocusSignalTile: View {
    let block: HomeBlock
    let signals: FocusSignals?
    let theme: Theme
    var previewToday: String?
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let item = SignalCatalogItem.byKey(block.id)
        let palette = Theme.chartHex(dark: scheme == .dark)
        let tint = Color(uiColor: UIColor(hex: palette[item?.chartColorIndex ?? 0]) ?? theme.uiAccent)
        let title = block.id == "sleep" ? block.title : (item?.shortTitle ?? block.title)
        let sample = signals?.sample(block.id, preview: previewToday != nil)
        let values = signals?.metrics.first { $0.key == block.id }?.days?.map(\.value)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                IconBadge(symbol: item?.symbol ?? "waveform", tint: tint, size: 28)
                Text(title).font(.system(size: 13, weight: .semibold))
                    .minimumScaleFactor(0.8)
            }
            let layout = block.compact ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 20))
            layout {
                Text(sample.map { reading($0) } ?? "—")
                    .font(.title3.bold().monospacedDigit()).minimumScaleFactor(0.75)
                if let values, values.contains(where: { $0 != nil }) {
                    Group {
                        if item?.usesLineChart == true {
                            MiniLineSparkline(values: values, color: tint, cardFill: theme.card)
                        } else {
                            MiniBarSparkline(values: values, color: tint, highlightIndex: values.lastIndex { $0 != nil })
                        }
                    }
                    .frame(maxWidth: block.compact ? .infinity : 180)
                    .frame(height: block.compact ? 30 : 38)
                }
            }
            Text(sample.map { reading in
                previewToday.map { galleryDate(reading.date, today: $0) } ?? "Today"
            } ?? (signals == nil ? "Unavailable" : "No data today"))
                .font(.caption).foregroundStyle(theme.muted)
        }
        .frame(maxWidth: .infinity, minHeight: block.compact ? 115 : 0, alignment: .leading)
        .padding(13)
        .foregroundStyle(theme.ink)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private func reading(_ sample: FocusSignals.Sample) -> String {
        if block.id == "workout" { return sample.label ?? "Recorded" }
        return SignalCatalogItem.formatValue(key: block.id, value: sample.value, value2: sample.value2, label: sample.label)
    }
}
