import SwiftUI

/// Focus (Tab 1): anchored strictly to today and coming up — Today's doses,
/// Needs you, Coming up, Today's synced pulse tiles (navigating into metric
/// detail or Signals), and Recent saves. Historical Day/Week/Month browsing
/// lives in My Health › Signals.
struct TodayScreen: View {
    let shell: Shell

    @Environment(\.colorScheme) private var colorScheme

    private var overviewAt: Date { shell.pages[.overview]?.at ?? .now }
    @State private var editing = false
    @State private var adding = false
    @State private var removals = 0
    @State private var offlineResize = false
    @State private var doseProblem: String?
    private var now: Date { shell.clock }

    private var history: HealthHistory { shell.history }
    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }

    private var signals: FocusSignals? {
        guard let device = shell.device, let zone = TimeZone(identifier: device.overview.reportingZone),
              device.focus.today == HealthDates.localDate(of: now, in: zone) else { return nil }
        return device.focus
    }
    private var day: DaySummary? { history.daysByDate[HealthDates.localDate(of: now, in: history.zone)] }

    private static let topAnchorID = "focus-top"

    var body: some View {
        Group {
            if let shown = shell.overview, let home = shell.home {
                VStack(spacing: 0) {
                    if editing { editControls }
                    if shell.homeNoticeFor == nil, let notice = shell.homeNotice {
                        Text(notice).font(.footnote).foregroundStyle(theme.ink).padding(.top, 4)
                    }
                    if shell.away && (editing || offlineResize) {
                        Text("Connect to edit Focus").font(.footnote).foregroundStyle(theme.muted).padding(.top, 4)
                    }
                    ScrollViewReader { proxy in
                        ScrollView {
                            VStack(alignment: .leading, spacing: 14) {
                                if !editing { header }
                                dashboard(shown, home: home)
                            }
                            .id(Self.topAnchorID)
                            .padding(.horizontal, 16)
                            .padding(.top, editing ? 14 : 8)
                            .padding(.bottom, 20)
                        }
                        .onChange(of: shell.rootReselections[.focus]) { _, _ in
                            withAnimation(.snappy(duration: 0.3)) {
                                proxy.scrollTo(Self.topAnchorID, anchor: .top)
                            }
                        }
                    }
                }
                .sheet(isPresented: $adding) {
                    FocusGallery(shell: shell, shown: shown, layout: home.layout) { block in
                        adding = false
                        save(HomeLayout(blocks: home.layout.blocks + [block]), home: home)
                    } ask: {
                        adding = false
                        askToChange()
                    }
                }
                .sensoryFeedback(.impact(weight: .light), trigger: removals)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    header.padding(.horizontal, 16).padding(.top, 8)
                    Waiting(shell: shell, problem: shell.pageProblems[.overview] ?? shell.pageProblems[.home])
                        .themed(theme)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .onChange(of: shell.away) { _, away in
            if away { adding = false }
            else { offlineResize = false }
        }
        .background(theme.canvas)
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await shell.refreshPages() }
    }

    private func askToChange(_ block: HomeBlock? = nil) {
        finishEditing()
        shell.chat.append(block.map { "Change \($0.title) on my Focus" } ?? "Pin a lab or medicine to my Focus", [])
        shell.openChat(focus: true)
    }

    private func finishEditing() {
        editing = false
        offlineResize = false
        shell.clearFocusNotice()
    }

    private func save(_ layout: HomeLayout, home: HomeLayoutState) {
        shell.saveHome(layout, baseRevision: home.revision)
    }

    private func resize(_ block: HomeBlock, home: HomeLayoutState) {
        guard !shell.away else {
            offlineResize = true
            return
        }
        var layout = home.layout
        guard let index = layout.blocks.firstIndex(of: block) else { return }
        layout.blocks[index].size = block.compact ? "wide" : "compact"
        save(layout, home: home)
    }

    private var editControls: some View {
        HStack {
            Button("Add", systemImage: "plus") { adding = true }
                .buttonStyle(.bordered)
                .disabled(shell.away)
            Spacer()
            Button("Done") { finishEditing() }
                .foregroundStyle(theme.onAccent)
                .buttonStyle(.borderedProminent)
        }
        .buttonBorderShape(.capsule)
        .font(.subheadline.weight(.semibold))
        .tint(theme.accent)
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .disabled(shell.homeBusy)
    }

    @ViewBuilder private func focusActions(_ block: HomeBlock) -> some View {
        Button("Ask Rufi to change this", systemImage: "message") { askToChange(block) }
        Button("Edit Focus", systemImage: "pencil") { editing = true }
        if block.kind == "signal", let home = shell.home {
            Button(block.resizeLabel, systemImage: block.resizeIcon) { resize(block, home: home) }
                .disabled(shell.homeBusy)
        }
    }

    private func visible(_ block: HomeBlock, in shown: Overview) -> Bool {
        switch block.kind {
        case "doses": !(shell.currentToday?.doses.isEmpty ?? true)
        case "needs": !shown.needsYou.documents.isEmpty || shown.needsYou.followUps.contains { $0.state != "coming_up" }
        case "upcoming": shown.needsYou.followUps.contains { $0.state == "coming_up" }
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

    @ViewBuilder private func dashboard(_ shown: Overview, home: HomeLayoutState) -> some View {
        let layout = shell.pendingLayout ?? home.layout
        let blocks = layout.blocks.filter { visible($0, in: shown) }
        let rows = HomeBlock.rows(blocks)
        if rows.isEmpty {
            if !editing && home.isDefault && !hasSyncedSignals && !hasSavedClinicalRecords(in: shown) {
                emptyFirstRunCard
            } else {
                Text("Nothing waiting today").font(.subheadline).foregroundStyle(theme.muted)
            }
        } else {
            ForEach(rows, id: \.self) { row in
                HStack(alignment: .top, spacing: 11) {
                    ForEach(row) { block in
                        let content = card(block, shown: shown)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if editing {
                            content.modifier(FocusEdit(block: block, blocks: blocks, theme: theme,
                                                       revision: home.revision, busy: shell.homeBusy || shell.away) {
                                removals += 1
                                save(HomeLayout(blocks: home.layout.blocks.filter { $0.id != block.id }), home: home)
                            } resize: {
                                resize(block, home: home)
                            } move: { moved in
                                save(home.layout.reordering(moved), home: home)
                            })
                        } else {
                            content.contextMenu { focusActions(block) }
                        }
                    }
                    if row.count == 1, row[0].compact {
                        Color.clear.frame(maxWidth: .infinity, maxHeight: 1)
                    }
                }
            }
        }
    }

    @ViewBuilder private func card(_ block: HomeBlock, shown: Overview) -> some View {
        switch block.kind {
        case "doses":
            if let today = shell.currentToday { dosesCard(today: today) }
        case "needs":
            needsYouCard(block: block, documents: shown.needsYou.documents,
                         followUps: shown.needsYou.followUps.filter { $0.state != "coming_up" })
        case "upcoming":
            comingUpCard(block: block, followUps: shown.needsYou.followUps.filter { $0.state == "coming_up" })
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
                Button { editing = true } label: {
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
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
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
                HealthBentoCardView(display: history.bentoDisplay(for: metric, day: day),
                                    theme: theme, dark: colorScheme == .dark, wide: !block.compact)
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
                FocusSignalTile(block: block, signals: signals, theme: theme)
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: - Today's Doses Card

    private func medicineProgress(today: Today?) -> (taken: Int, total: Int) {
        guard let today, !today.doses.isEmpty else { return (0, 0) }
        var taken = 0
        for dose in today.doses {
            let (shown, _) = dose.shown(day: today.day, pairing: shell.pairing, outbox: shell.outbox)
            switch shown {
            case let .logged(logged) where logged.state == "taken":
                taken += 1
            case let .pending(waiting) where waiting.state == .taken:
                taken += 1
            default:
                break
            }
        }
        return (taken, today.doses.count)
    }

    private func dosesCard(today: Today) -> some View {
        let stats = medicineProgress(today: today)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Today's doses")
                    .font(.headline)
                    .foregroundStyle(theme.ink)
                Spacer()
                if stats.total > 0 {
                    Text("\(stats.taken) / \(stats.total)")
                        .font(.footnote.weight(.semibold).monospacedDigit())
                        .foregroundStyle(theme.accentInk)
                }
                Button("All") { go(Place.medicines.path(person)) }
                    .font(.subheadline.weight(.medium))
            }
            if let doseProblem {
                Text(doseProblem)
                    .font(.footnote)
                    .foregroundStyle(theme.muted)
            }
            ForEach(Array(today.doses.enumerated()), id: \.element.key) { index, dose in
                if index > 0 { Divider() }
                TodayDoseRow(shell: shell, dose: dose, day: today.day) { state in
                    guard !today.isOver(at: .now) else { return }
                    doseProblem = await shell.log(state, medicine: dose.medicine, doseAt: "\(today.day)T\(dose.at)")
                }
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Needs You Card

    private func needsYouCard(block: HomeBlock, documents: [Overview.Waiting], followUps: [Overview.Need]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Needs you")
                .font(.headline)
                .foregroundStyle(theme.ink)
            VStack(spacing: 0) {
                ForEach(Array(documents.enumerated()), id: \.element.id) { index, document in
                    if index > 0 { Divider().padding(.vertical, 8) }
                    Opens { go("/people/\(person)/documents/\(document.id)") } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(document.name).fontWeight(.semibold).foregroundStyle(theme.ink)
                            Text(Words.waiting(document)).font(.subheadline).foregroundStyle(theme.muted)
                        }
                    }
                    .contextMenu {
                        Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([Chip(type: "document", id: document.id, label: document.name)]) } }
                        focusActions(block)
                    }
                }
                if !documents.isEmpty, !followUps.isEmpty {
                    Divider().padding(.vertical, 8)
                }
                ForEach(Array(followUps.enumerated()), id: \.element.followUp.id) { index, need in
                    if index > 0 { Divider().padding(.vertical, 8) }
                    Opens { go("/people/\(person)/follow-ups?open=\(need.followUp.id)") } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(need.followUp.title ?? "").fontWeight(.semibold).foregroundStyle(theme.ink)
                            Text(Words.need(need, now: overviewAt)).font(.subheadline).foregroundStyle(theme.muted)
                        }
                    }
                    .contextMenu {
                        Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([Chip(record: "follow_up", id: need.followUp.id, label: need.followUp.title ?? "")]) } }
                        focusActions(block)
                    }
                }
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Coming Up Card

    private func comingUpCard(block: HomeBlock, followUps: [Overview.Need]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Coming up")
                    .font(.headline)
                    .foregroundStyle(theme.ink)
                Spacer()
                Button("All") { go(Place.followUps.path(person)) }
                    .font(.subheadline.weight(.medium))
            }
            VStack(spacing: 0) {
                ForEach(Array(followUps.enumerated()), id: \.element.followUp.id) { index, need in
                    if index > 0 { Divider().padding(.vertical, 8) }
                    Opens { go("/people/\(person)/follow-ups?open=\(need.followUp.id)") } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(need.followUp.title ?? "").fontWeight(.semibold).foregroundStyle(theme.ink)
                            Text(Words.need(need, now: overviewAt)).font(.subheadline).foregroundStyle(theme.muted)
                        }
                    }
                    .contextMenu {
                        Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([Chip(record: "follow_up", id: need.followUp.id, label: need.followUp.title ?? "")]) } }
                        focusActions(block)
                    }
                }
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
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
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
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

    var body: some View {
        let tint = display.metric.color(dark: dark)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                IconBadge(symbol: display.metric.symbol, tint: tint, size: 28)
                Text(display.metric.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Spacer(minLength: 2)
                if previewDate == nil {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(theme.muted.opacity(0.55))
                }
            }

            let layout = wide ? AnyLayout(HStackLayout(spacing: 20)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            layout {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(display.primaryValue)
                        .font(.system(size: 24, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    if !display.unit.isEmpty {
                        Text(display.unit)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(theme.muted)
                    }
                }

                Group {
                    if display.metric.usesLineChart {
                        MiniLineSparkline(values: display.sparkline, color: tint, cardFill: theme.card)
                    } else {
                        MiniBarSparkline(
                            values: display.sparkline,
                            color: tint,
                            highlightIndex: display.highlightIndex
                        )
                    }
                }
                .frame(maxWidth: wide ? 180 : .infinity)
                .frame(height: wide ? 38 : 30)
            }
            .padding(.top, 1)

            HStack(spacing: 4) {
                Text(previewDate ?? display.subtitle)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(theme.muted)
                    .lineLimit(1)
                Spacer(minLength: 2)
                if previewDate == nil, let badge = display.badge, !badge.isEmpty {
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
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .padding(.horizontal, 13)
        .padding(.vertical, 12)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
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
            let nonNil = values.compactMap { $0 }
            let gap: CGFloat = 4
            let barWidth = max(3, (size.width - gap * CGFloat(count - 1)) / CGFloat(count))

            guard let maxVal = nonNil.max() else {
                for idx in 0..<count {
                    let x = CGFloat(idx) * (barWidth + gap)
                    let rect = CGRect(x: x, y: size.height - 4, width: barWidth, height: 4)
                    context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(color.opacity(0.14)))
                }
                return
            }

            let minVal = (nonNil.min() ?? 0) * 0.65
            let ceiling = maxVal * 1.06
            let span = max(0.001, ceiling - minVal)

            for (idx, maybeVal) in values.enumerated() {
                let x = CGFloat(idx) * (barWidth + gap)
                if let val = maybeVal {
                    let ratio = max(0.18, min(1.0, (val - minVal) / span))
                    let barHeight = val == 0 ? 2 : max(5, ratio * (size.height - 2))
                    let y = size.height - barHeight
                    let rect = CGRect(x: x, y: y, width: barWidth, height: barHeight)
                    let opacity: Double = idx == highlightIndex ? 0.96 : 0.34
                    context.fill(Path(roundedRect: rect, cornerRadius: 3), with: .color(color.opacity(opacity)))
                } else {
                    let rect = CGRect(x: x, y: size.height - 4, width: barWidth, height: 4)
                    context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(color.opacity(0.12)))
                }
            }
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

private struct TodayDoseRow: View {
    let shell: Shell
    let dose: Today.Dose
    let day: String
    let log: (UnsentLog.State) async -> Void
    @State private var sending = false
    @State private var loggedHaptic = 0

    var body: some View {
        let medicine = dose.medicine
        let detail = [medicine.amount, medicine.directions, Words.until(medicine.until, now: .now)]
            .compactMap { $0 }.joined(separator: " · ")
        let (shown, refused) = dose.shown(day: day, pairing: shell.pairing, outbox: shell.outbox)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(dose.at).monospacedDigit().fontWeight(.semibold)
                Text([medicine.name, medicine.strength].compactMap { $0 }.joined(separator: " "))
                    .fontWeight(.semibold)
            }
            .foregroundStyle(dose.past ? shell.theme.muted : shell.theme.ink)
            if !detail.isEmpty {
                Text(detail).font(.subheadline).foregroundStyle(shell.theme.muted)
            }
            if let refused {
                Text(refused).font(.footnote).foregroundStyle(shell.theme.muted)
            }
            switch shown {
            case let .pending(waiting):
                Text("\(Words.unsent(waiting)) · Pending")
                    .font(.subheadline)
                    .foregroundStyle(shell.theme.muted)
            case let .logged(logged):
                HStack {
                    Text(Words.logged(logged))
                        .font(.subheadline)
                        .foregroundStyle(shell.theme.muted)
                    Spacer()
                    doseButton("Undo", "arrow.uturn.backward", .cleared)
                }
            case .open:
                HStack(spacing: 8) {
                    doseButton("Taken", "checkmark", .taken)
                    doseButton("Skipped", "forward", .skipped)
                }
            }
        }
        .sensoryFeedback(.success, trigger: loggedHaptic)
    }

    private func doseButton(_ title: String, _ symbol: String, _ state: UnsentLog.State) -> some View {
        Button(title, systemImage: symbol) {
            if state == .taken || state == .skipped { loggedHaptic += 1 }
            sending = true
            Task {
                await log(state)
                sending = false
            }
        }
        .font(.subheadline)
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(sending)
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
