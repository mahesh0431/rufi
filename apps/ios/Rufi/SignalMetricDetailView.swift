import SwiftUI

/// Native detail screen backed by `GET /api/people/:personId/device-data/:metric`:
/// renders Day / Week / Month / Year views across all 24 synced metrics + Workouts
/// with 15-minute intraday buckets, sleep nights & stages, 12-month Year charts,
/// Average / Min / Max summary cards, paginated readings/sessions, and multi-source filters.
struct SignalMetricDetailView: View {
    let metricKey: String
    let shell: Shell

    @Environment(\.colorScheme) private var colorScheme

    @State private(set) var period: HealthPeriod
    @State private var chosenAnchor: String?
    private let selectedSourceId: String?
    private let selectedProducerId: String?
    @State private(set) var selectedYearSlotIndex: Int?
    @State private var queryState = SignalDetailQueryState()
    @State private var pageTask: Task<Void, Never>?

    init(
        metricKey: String,
        initialSourceId: String? = nil,
        initialProducerId: String? = nil,
        shell: Shell
    ) {
        self.metricKey = metricKey
        self.shell = shell
        let start = Start(metric: metricKey, overview: initialSourceId == nil && initialProducerId == nil
                          ? shell.device?.overview : nil)
        _period = State(initialValue: start.period)
        _chosenAnchor = State(initialValue: start.anchor)
        selectedSourceId = initialSourceId
        selectedProducerId = initialProducerId
    }

    var theme: Theme { shell.theme }
    private var entry: SignalCatalogItem? { SignalCatalogItem.byKey(metricKey) }
    private var overview: DeviceOverviewPayload? { shell.device?.overview }
    private var todayStr: String {
        overview?.today ?? HealthDates.localDate(of: .now, in: .current)
    }
    var metricColor: Color {
        entry?.tintColor(dark: colorScheme == .dark) ?? theme.accent
    }

    var isSeries: Bool {
        entry?.kind == "summary" || entry?.kind == "sleep"
    }

    /// Tracks the overview's reporting-zone today until the user explicitly chooses another date.
    var effectiveAnchor: String {
        guard let chosenAnchor else { return todayStr }
        return chosenAnchor <= todayStr ? chosenAnchor : todayStr
    }

    var periodSpec: PeriodSpec {
        Self.periodBounds(
            period: period,
            anchor: effectiveAnchor,
            supports15m: entry?.supports15m == true
        )
    }

    var is15mDay: Bool {
        period == .day && entry?.supports15m == true
    }

    private var atLatestPeriod: Bool {
        Self.isAtLatestPeriod(period: period, anchor: effectiveAnchor, today: todayStr)
    }

    var sourceNames: [String: String] {
        var map: [String: String] = [:]
        for s in overview?.sources ?? [] { map[s.id] = s.name }
        for c in queryState.detail?.coverage ?? [] { map[c.sourceId] = c.name }
        return map
    }

    private var producerNames: [String: String] {
        var map: [String: String] = [:]
        for s in overview?.sources ?? [] {
            for p in s.producers { map[p.id] = p.name }
        }
        return map
    }

    private func shouldShowCoverage(_ coverage: [DeviceCoverageItem]) -> Bool {
        coverage.count > 1 || coverage.contains { $0.status == "empty_guarded" || $0.allowedFrom != nil }
    }

    private var queryKey: String {
        let rangeKey = periodSpec.year.map { "y\($0)" } ?? "\(periodSpec.from)|\(periodSpec.to)|\(periodSpec.grain ?? "")"
        return "\(metricKey)|\(period.rawValue)|\(rangeKey)|\(selectedSourceId ?? "")|\(selectedProducerId ?? "")"
    }

    private var reloadTrigger: String {
        "\(shell.fresh)|\(queryKey)"
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let entry {
                    PeriodSegmentedPicker(selection: $period, theme: theme)
                        .sensoryFeedback(.selection, trigger: period)

                    periodNavigator

                    if queryState.loading && queryState.detail == nil {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 48)
                    } else if queryState.detail == nil && (shell.away || queryState.problem != nil) {
                        if shell.away || !shell.compatible {
                            emptyState("Not saved offline")
                        } else {
                            Waiting(shell: shell, problem: queryState.problem).frame(height: 180)
                        }
                    } else if let detail = queryState.detail {
                        if let problem = queryState.problem {
                            inlineProblemBanner(problem) {
                                Task { await loadFirstPage() }
                            }
                        }

                        if period == .year {
                            if !detail.isPreview { yearContent(entry: entry, detail: detail) }
                            if detail.kind == "reading" {
                                readingsContent(entry: entry)
                            } else if detail.kind == "workout" {
                                workoutsContent()
                            }
                        } else {
                            switch detail.kind {
                            case "summary":
                                summaryContent(entry: entry, detail: detail)
                            case "sleep":
                                sleepContent(detail: detail)
                            case "reading":
                                readingsContent(entry: entry)
                            case "workout":
                                workoutsContent()
                            default:
                                Text("No data available.")
                                    .font(.subheadline)
                                    .foregroundStyle(theme.muted)
                            }
                        }

                        if shouldShowCoverage(detail.coverage) {
                            coverageCard(detail.coverage)
                        }
                    }
                } else {
                    Text("There is no signal here.")
                        .font(.subheadline)
                        .foregroundStyle(theme.muted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .background(theme.canvas)
        .navigationTitle(entry?.title ?? "Signal")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if let entry {
                    Button {
                        askAbout(entry)
                    } label: {
                        HStack(spacing: 4) {
                            Text("Ask Rufi")
                            Image(systemName: "arrow.up.right")
                                .font(.caption2.weight(.semibold))
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(theme.accentInk)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(theme.accentSoft, in: .capsule)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .onChange(of: period) { _, _ in
            selectedYearSlotIndex = nil
        }
        .onChange(of: chosenAnchor) { _, _ in
            selectedYearSlotIndex = nil
        }
        .task(id: reloadTrigger) {
            await loadFirstPage()
        }
        .refreshable {
            await shell.refreshPages([.device])
            await loadFirstPage()
        }
        .onDisappear {
            pageTask?.cancel()
            pageTask = nil
        }
    }

    private var periodNavigator: some View {
        HStack {
            Button {
                stepAnchor(by: -1)
            } label: {
                Image(systemName: "chevron.left")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(theme.ink)
                    .frame(width: 34, height: 32)
                    .background(theme.card, in: .rect(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Previous \(period.title.lowercased())")

            Spacer()

            Text(periodCaption)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(theme.ink)

            Spacer()

            if !atLatestPeriod {
                Button(period == .year ? "This year" : period == .month ? "This month" : "Today") {
                    chosenAnchor = nil
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(theme.accentInk)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(theme.accentSoft, in: .capsule)
                .buttonStyle(.plain)
            }

            Button {
                stepAnchor(by: 1)
            } label: {
                Image(systemName: "chevron.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(!atLatestPeriod ? theme.ink : theme.muted.opacity(0.35))
                    .frame(width: 34, height: 32)
                    .background(theme.card, in: .rect(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
            .buttonStyle(.plain)
            .disabled(atLatestPeriod)
            .accessibilityLabel("Next \(period.title.lowercased())")
        }
    }

    private var periodCaption: String {
        switch period {
        case .year:
            return "\(periodSpec.year ?? Int(effectiveAnchor.prefix(4)) ?? 2026)"
        case .month:
            let parts = effectiveAnchor.split(separator: "-")
            if parts.count >= 2, let yr = Int(parts[0]), let mo = Int(parts[1]) {
                return "\(HealthHistory.monthFullName(mo)) \(yr)"
            }
            return Words.printed(periodSpec.from)
        case .day:
            return Words.printed(effectiveAnchor)
        case .week:
            return "\(Words.printed(periodSpec.from)) – \(Words.printed(periodSpec.to))"
        }
    }

    // MARK: - Paginated Readings Content

    @ViewBuilder
    private func readingsContent(entry: SignalCatalogItem) -> some View {
        if queryState.readings.isEmpty {
            if period != .year {
                emptyState("No \(entry.title.lowercased()) readings for this period.")
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(queryState.detail?.isPreview == true ? "Latest reading" : "Readings")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(theme.ink)
                    Spacer()
                    Text("\(queryState.readings.count)\(queryState.nextCursor != nil ? "+" : "")")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(theme.muted)
                }
                .padding(.bottom, 8)

                ForEach(Array(queryState.readings.enumerated()), id: \.element.id) { idx, item in
                    if idx > 0 { Divider() }
                    let tags = SignalCatalogItem.readingContextTags(key: entry.key, reading: item)
                    let origin = [
                        item.producer,
                        item.device != item.producer ? item.device : nil,
                        sourceNames[item.sourceId].flatMap { $0 != item.producer ? "via \($0)" : nil },
                    ].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                    let clock = SignalCatalogItem.localClockTime(item.startedAt)
                    let offset = SignalCatalogItem.localUtcOffset(item.startedAt)

                    HStack(alignment: .top, spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(SignalCatalogItem.formatValue(key: entry.key, value: item.value, value2: item.value2, label: item.label))
                                .font(.body.weight(.bold).monospacedDigit())
                                .foregroundStyle(theme.ink)
                            if !tags.isEmpty {
                                Text(tags.joined(separator: " · "))
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(theme.accentInk)
                            }
                            if !origin.isEmpty {
                                Text(origin)
                                    .font(.caption)
                                    .foregroundStyle(theme.muted)
                            }
                        }
                        Spacer(minLength: 8)
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(Words.printed(SignalCatalogItem.localDatePart(item.startedAt)))
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(theme.ink)
                            if item.startedAt.contains("T") {
                                Text(offset.isEmpty ? clock : "\(clock) \(offset)")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(theme.muted)
                            }
                        }
                    }
                    .padding(.vertical, 9)
                }
            }
            .padding(14)
            .background(theme.card, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }

            if queryState.nextCursor != nil {
                loadMoreButton("Load older readings")
            }
        }
    }

    // MARK: - Paginated Workouts Content

    @ViewBuilder
    private func workoutsContent() -> some View {
        if queryState.workouts.isEmpty {
            if period != .year {
                emptyState("No workouts for this period.")
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(queryState.detail?.isPreview == true ? "Recent sessions" : "Sessions")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(theme.ink)
                    Spacer()
                    Text("\(queryState.workouts.count)\(queryState.nextCursor != nil ? "+" : "")")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(theme.muted)
                }
                .padding(.bottom, 8)

                ForEach(Array(queryState.workouts.enumerated()), id: \.element.id) { idx, wk in
                    if idx > 0 { Divider() }
                    let stats: [String] = [
                        wk.distanceM.flatMap { $0.isFinite && $0 >= 100 ? SignalCatalogItem.formatDecimal($0 / 1000.0, decimals: 2).map { "\($0) km" } : nil },
                        wk.energyKcal.flatMap { $0 >= 1 ? SignalCatalogItem.formatWhole($0).map { "\($0) kcal" } : nil },
                        wk.hrAvgBpm.flatMap { SignalCatalogItem.formatWhole($0).map { "Avg \($0) bpm" } },
                        wk.hrMaxBpm.flatMap { SignalCatalogItem.formatWhole($0).map { "Max \($0) bpm" } },
                    ].compactMap { $0 }
                    let origin = [
                        wk.producer,
                        wk.device != wk.producer ? wk.device : nil,
                        sourceNames[wk.sourceId].flatMap { $0 != wk.producer ? "via \($0)" : nil },
                    ].compactMap { $0 }.joined(separator: " · ")

                    HStack(alignment: .top, spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(SignalCatalogItem.formatWorkoutActivity(wk.activity))
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(theme.ink)
                                if wk.indoor == true {
                                    Text("Indoor")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(theme.muted)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(theme.canvas, in: .capsule)
                                }
                            }
                            if !stats.isEmpty {
                                Text(stats.joined(separator: " · "))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(theme.ink.opacity(0.85))
                            }
                            Text(origin)
                                .font(.caption2)
                                .foregroundStyle(theme.muted)
                        }
                        Spacer(minLength: 8)
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(SignalCatalogItem.formatActiveMinutes(wk.activeMin))
                                .font(.subheadline.weight(.bold).monospacedDigit())
                                .foregroundStyle(theme.ink)
                            Text("\(Words.printed(SignalCatalogItem.localDatePart(wk.startedAt))) · \(SignalCatalogItem.localClockTime(wk.startedAt))")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(theme.muted)
                        }
                    }
                    .padding(.vertical, 10)
                }
            }
            .padding(14)
            .background(theme.card, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }

            if queryState.nextCursor != nil {
                loadMoreButton("Load older workouts")
            }
        }
    }

    // MARK: - Helpers

    private func inlineProblemBanner(_ message: String, retry: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Text(message)
                .font(.footnote)
                .foregroundStyle(theme.muted)
            Spacer(minLength: 8)
            Button("Retry", action: retry)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(theme.accentInk)
                .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(theme.card, in: .rect(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private func loadMoreButton(_ title: String) -> some View {
        VStack(spacing: 8) {
            if let appendProblem = queryState.appendProblem {
                inlineProblemBanner(appendProblem) {
                    startNextPageLoad()
                }
            }
            Button {
                startNextPageLoad()
            } label: {
                HStack(spacing: 8) {
                    if queryState.loadingMore { ProgressView().controlSize(.small) }
                    Text(queryState.loadingMore ? "Loading…" : title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.accentInk)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 11)
                .background(theme.card, in: .rect(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
            .buttonStyle(.plain)
            .disabled(queryState.loadingMore || queryState.loading)
        }
    }

    private func coverageCard(_ coverage: [DeviceCoverageItem]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("SOURCE COVERAGE")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(theme.muted)
            ForEach(Array(coverage.enumerated()), id: \.element.id) { idx, cov in
                if idx > 0 { Divider() }
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Text(cov.name)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(theme.ink)
                        Spacer()
                        Text(SignalCatalogItem.formatSystem(cov.system))
                            .font(.caption2)
                            .foregroundStyle(theme.muted)
                    }
                    let notes: [String] = [
                        cov.syncedAt.flatMap { Words.instant($0).map { "Synced \($0.formatted(date: .abbreviated, time: .shortened))" } },
                        cov.historyFrom.map { "Back to \($0)" },
                        cov.allowedFrom.map { "Access from \($0)" },
                        cov.status == "empty_guarded" ? "Earlier history kept after empty read" : nil,
                    ].compactMap { $0 }
                    Text(notes.isEmpty ? "Not synced for this signal" : notes.joined(separator: " · "))
                        .font(.caption2)
                        .foregroundStyle(theme.muted)
                }
            }
        }
        .padding(14)
        .background(theme.card, in: .rect(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    func emptyState(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(theme.muted)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 36)
            .background(theme.card, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    nonisolated static func askPrompt(
        title: String,
        rangeText: String,
        sourceLabel: String?,
        producerLabel: String?,
        reportingZone: String?
    ) -> String {
        let filterText: String
        if let producerLabel, let sourceLabel, sourceLabel != producerLabel {
            filterText = " from \(producerLabel) via \(sourceLabel)"
        } else if let producerLabel {
            filterText = " from \(producerLabel)"
        } else if let sourceLabel {
            filterText = " from \(sourceLabel)"
        } else {
            filterText = ""
        }
        let zoneText = reportingZone.map { " (\($0))" } ?? ""
        return "Tell me about my \(title.lowercased()) \(rangeText)\(filterText)\(zoneText)."
    }

    private func askAbout(_ entry: SignalCatalogItem) {
        let rangeText: String = switch period {
        case .year, .month:
            "in \(periodCaption)"
        case .day:
            "on \(effectiveAnchor)"
        case .week:
            "from \(periodSpec.from) to \(periodSpec.to)"
        }
        let producerLabel = selectedProducerId.map { producerNames[$0] ?? $0 }
        let sourceLabel = selectedSourceId.map { sourceNames[$0] ?? $0 }
        let zone = queryState.detail?.reportingZone ?? overview?.reportingZone
        let question = Self.askPrompt(
            title: entry.title,
            rangeText: rangeText,
            sourceLabel: sourceLabel,
            producerLabel: producerLabel,
            reportingZone: zone
        )
        Task {
            await shell.ask([], text: question)
            shell.openChat()
        }
    }

    private func stepAnchor(by direction: Int) {
        chosenAnchor = Self.stepPeriodAnchor(
            period: period,
            anchor: effectiveAnchor,
            today: todayStr,
            direction: direction
        )
    }

    private func queryParams(after: String? = nil) -> [String: String] {
        var params = periodSpec.query(summary: entry?.kind == "summary")
        if let selectedSourceId { params["sourceId"] = selectedSourceId }
        if entry?.kind != "summary", let selectedProducerId { params["producer"] = selectedProducerId }
        if let after { params["after"] = after }
        return params
    }

    private func loadFirstPage() async {
        guard entry != nil else { return }
        pageTask?.cancel()
        pageTask = nil
        let gen = queryState.beginLoad(queryKey: queryKey)
        let params = queryParams()
        let preview = shell.device?.overview.preview(metric: metricKey, query: params)
        if let preview, queryState.detail == nil || queryState.detail?.isPreview == true {
            queryState.finishLoad(generation: gen, detail: preview)
        }
        do throws(Door.Problem) {
            let loaded = try await shell.signalDetail(metric: metricKey, query: params)
            if Task.isCancelled {
                queryState.cancelLoad(generation: gen)
                return
            }
            if loaded.isPreview && queryState.detail?.isPreview == false {
                queryState.cancelLoad(generation: gen)
            } else {
                queryState.finishLoad(generation: gen, detail: loaded)
            }
        } catch {
            if Task.isCancelled {
                queryState.cancelLoad(generation: gen)
            } else {
                queryState.failLoad(generation: gen, message: error.shown)
            }
        }
    }

    private func startNextPageLoad() {
        pageTask?.cancel()
        pageTask = Task { await loadNextPage() }
    }

    private func loadNextPage() async {
        guard let token = queryState.beginAppend() else { return }
        do throws(Door.Problem) {
            let loaded: DeviceDetailPayload = try await shell.read(
                "device-data/\(metricKey)",
                query: queryParams(after: token.cursor)
            )
            if Task.isCancelled {
                queryState.cancelAppend(token: token)
                return
            }
            queryState.finishAppend(token: token, detail: loaded)
        } catch {
            if Task.isCancelled {
                queryState.cancelAppend(token: token)
            } else {
                queryState.failAppend(token: token, message: error.shown)
            }
        }
    }
}

extension SignalCatalogItem {
    @MainActor
    func tintColor(dark: Bool) -> Color {
        let palette = Theme.chartHex(dark: dark)
        let hex = palette[chartColorIndex % palette.count]
        return Color(uiColor: UIColor(hex: hex) ?? .systemTeal)
    }
}
