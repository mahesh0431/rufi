import SwiftUI

/// This iPhone › Apple Health: explicit per-pairing Connect Apple Health,
/// compact snapshot, history-limit disclosure, live expandable sync progress,
/// and Read History Again.
struct HealthView: View {
    let health: HealthSync
    let person: String
    private let reader = HealthReader()
    @Environment(Theme.self) private var theme
    @Environment(\.scenePhase) private var scenePhase

    @State private var snapshot = HealthReader.Snapshot(
        heartRate: nil, restingHeartRate: nil, todaySteps: nil, lastNightSleepMinutes: nil)
    @State private var earliest: [String: Date] = [:]
    @State private var asked: Bool?
    @State private var asking = false
    @State private var readingAgain = false
    @State private var showSyncDetails = false
    @State private var showLastRunDetails = false
    @State private var showingHistoryLimit = false

    private var needsConnect: Bool {
        !health.connected || asked == false
    }

    var body: some View {
        Form {
            Group {
                if needsConnect {
                    Section {
                        Button("Connect Apple Health", systemImage: "heart") {
                            Task {
                                guard !asking else { return }
                                asking = true
                                defer { asking = false }
                                await reader.ask()
                                let granted = await reader.asked()
                                asked = granted
                                guard granted else { return }
                                health.connect()
                                await read()
                            }
                        }
                        .disabled(asking)
                    } footer: {
                        Text("Rufi reads your health data from Apple Health and keeps it on your Mac. When Apple Health asks, choose All Recorded Data and Future Data for full history.")
                    }
                } else {
                    Section {
                        LabeledContent("Heart rate", value: heartRateWords)
                        LabeledContent("Resting heart rate", value: restingHeartRateWords)
                        LabeledContent("Today's steps", value: stepsWords)
                        LabeledContent("Last night's sleep", value: sleepWords)
                    } footer: {
                        Text(snapshotFooter)
                    }

                    if !earliest.isEmpty {
                        Section {
                            Button {
                                showingHistoryLimit = true
                            } label: {
                                HStack(spacing: 10) {
                                    Label("History limited", systemImage: "calendar.badge.exclamationmark")
                                        .foregroundStyle(.primary)
                                    Spacer()
                                    Text(historyCutoffSummary)
                                        .foregroundStyle(.secondary)
                                    Image(systemName: "chevron.right")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.tertiary)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Section {
                        if health.running {
                            activeSyncRows
                        } else {
                            Button("Sync now", systemImage: "arrow.triangle.2.circlepath") {
                                Task {
                                    await health.sync(trigger: .manual).value
                                    await read()
                                }
                            }
                            if let summary = health.lastRunSummary {
                                lastRunSummaryRows(summary)
                            }
                        }
                    } footer: {
                        if let footer = syncFooter {
                            Text(footer)
                        }
                    }

                    Section {
                        Button("Read History Again", systemImage: "clock.arrow.circlepath") { readingAgain = true }
                            .disabled(health.running)
                            .confirmationDialog("Read History Again?", isPresented: $readingAgain, titleVisibility: .hidden) {
                                Button("Read History Again") {
                                    Task {
                                        let task = await health.readAgain()
                                        await task.value
                                        await read()
                                    }
                                }
                            } message: {
                                Text("Rufi reads all the Apple Health history it can access and sends it to your Mac again.")
                            }
                    }
                }
            }
            .listRowBackground(theme.surface)
        }
        .themed(theme)
        .navigationTitle("Apple Health")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingHistoryLimit) {
            HistoryLimitSheet(earliest: earliest)
        }
        .task { await refresh() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await refresh() }
            }
        }
    }

    @ViewBuilder
    private var activeSyncRows: some View {
        let progress = health.progress ?? SyncProgress.initial(mode: .normal)
        let percent = Int((min(1, max(0, progress.fraction)) * 100).rounded())

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        showSyncDetails.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(health.activeStatusText)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        Text("\(percent)%")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                        Image(systemName: showSyncDetails ? "chevron.up" : "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(showSyncDetails ? "Hide sync details" : "Show sync details")

                Button("Stop", systemImage: "stop.fill") {
                    Task { await health.stop() }
                }
                .labelStyle(.titleAndIcon)
                .buttonStyle(.borderless)
            }

            ProgressView(value: min(1, max(0, progress.fraction)))
                .progressViewStyle(.linear)
                .tint(theme.accent)
        }
        .padding(.vertical, 2)

        if showSyncDetails {
            LabeledContent("Mode", value: progress.mode.title)
                .font(.subheadline)
            LabeledContent("Reading", value: progress.currentLabel.isEmpty ? "Starting…" : progress.currentLabel)
                .font(.subheadline)

            HStack {
                syncCountColumn(title: "Summaries", count: progress.summariesSynced)
                Spacer()
                syncCountColumn(title: "Readings", count: progress.readingsSynced)
                Spacer()
                syncCountColumn(title: "Workouts", count: progress.workoutsSynced)
            }
            .padding(.vertical, 2)

            VStack(alignment: .leading, spacing: 8) {
                ForEach(progress.phases) { phase in
                    HStack(spacing: 10) {
                        phaseIcon(for: phase.status)
                            .frame(width: 18, height: 18)
                        Text(phase.title)
                            .foregroundStyle(phase.status == .pending ? .secondary : .primary)
                        Spacer()
                    }
                    .font(.subheadline)
                }
            }
            .padding(.vertical, 2)
        }
    }

    @ViewBuilder
    private func lastRunSummaryRows(_ summary: LastRunSummary) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.2)) {
                showLastRunDetails.toggle()
            }
        } label: {
            HStack(spacing: 8) {
                Text(health.state == .idle
                    ? health.statusText(person: person)
                    : HealthSync.syncedLabel(summary.completedAt))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                Text(summary.totalSynced == 0 ? "Up to date" : summary.countsDescription)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Image(systemName: showLastRunDetails ? "chevron.up" : "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)

        if showLastRunDetails {
            LabeledContent("Mode", value: summary.mode.title)
                .font(.subheadline)
            HStack {
                syncCountColumn(title: "Summaries", count: summary.summariesSynced)
                Spacer()
                syncCountColumn(title: "Readings", count: summary.readingsSynced)
                Spacer()
                syncCountColumn(title: "Workouts", count: summary.workoutsSynced)
            }
            .padding(.vertical, 2)
        }
    }

    private func syncCountColumn(title: String, count: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(count.formatted())
                .font(.subheadline.weight(.semibold).monospacedDigit())
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func phaseIcon(for status: SyncProgress.PhaseStatus) -> some View {
        switch status {
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(theme.accent)
        case .active:
            ProgressView()
                .controlSize(.small)
        case .pending:
            Image(systemName: "circle")
                .foregroundStyle(.tertiary)
        }
    }

    private func refresh() async {
        asked = await reader.asked()
        await read()
    }

    private func read() async {
        guard !needsConnect else { return }
        snapshot = await reader.snapshot()
        if let fetched = await reader.earliestAuthorizedDates() {
            earliest = fetched
        } else {
            earliest = health.earliestAllowed
        }
    }

    private var syncFooter: String? {
        guard !health.running else { return nil }
        if health.lastRunSummary != nil && health.state == .idle {
            return nil
        }
        return health.statusText(person: person)
    }

    private var historyCutoffSummary: String {
        guard let latestCutoff = earliest.values.max() else { return "" }
        return "From \(latestCutoff.formatted(.dateTime.day().month(.abbreviated).year()))"
    }

    private var heartRateWords: String {
        guard let latest = snapshot.heartRate else { return "–" }
        let value = latest.value.formatted(.number.precision(.fractionLength(0...1)))
        let when = Calendar.current.isDateInToday(latest.at)
            ? latest.at.formatted(date: .omitted, time: .shortened)
            : latest.at.formatted(.dateTime.day().month(.abbreviated).hour().minute())
        return "\(value) · \(when)"
    }

    private var restingHeartRateWords: String {
        guard let latest = snapshot.restingHeartRate else { return "–" }
        let value = latest.value.formatted(.number.precision(.fractionLength(0...1)))
        let when = Calendar.current.isDateInToday(latest.at)
            ? "today"
            : latest.at.formatted(.dateTime.day().month(.abbreviated))
        return "\(value) · \(when)"
    }

    private var stepsWords: String {
        guard let steps = snapshot.todaySteps else { return "–" }
        return Int(steps.rounded()).formatted()
    }

    private var sleepWords: String {
        guard let minutes = snapshot.lastNightSleepMinutes else { return "–" }
        let hours = minutes / 60
        let mins = minutes % 60
        return hours > 0 ? "\(hours)h \(mins)m" : "\(mins)m"
    }

    private var snapshotFooter: String {
        if snapshot.isEmpty && earliest.isEmpty {
            return "No data from Apple Health. To allow it: in the Health app, tap your picture, then Apps › Rufi."
        }
        return "From Apple Health."
    }
}

/// Sheet detailing which Apple Health metrics have a history cutoff date
/// and how to allow full history in the Health app.
private struct HistoryLimitSheet: View {
    let earliest: [String: Date]
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(Theme.self) private var theme

    private struct Entry: Identifiable {
        let key: String
        let name: String
        let date: Date

        var id: String { key }
    }

    private var entries: [Entry] {
        earliest.map { key, date in
            Entry(key: key, name: HealthMetricKey.displayName(for: key), date: date)
        }
        .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        Text("Apple Health only shared data from the dates below onward, so Rufi can't read older history for these metrics.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Text("Open the Health app → tap your picture → Apps → Rufi → turn on All Recorded Data and Future Data.")
                            .font(.subheadline)
                        Button("Open Health", systemImage: "heart.text.square") {
                            if let url = URL(string: "x-apple-health://") {
                                openURL(url)
                            }
                        }
                    }

                    Section("Restricted metrics") {
                        ForEach(entries) { entry in
                            LabeledContent(
                                entry.name,
                                value: entry.date.formatted(.dateTime.day().month(.abbreviated).year())
                            )
                        }
                    }
                }
                .listRowBackground(theme.surface)
            }
            .themed(theme)
            .navigationTitle("History Limited")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
        }
    }
}
