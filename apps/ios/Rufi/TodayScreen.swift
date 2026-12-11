import SwiftUI

/// Today (Tab 2): 2×2 Bento cards backed strictly by real data (today's medicine
/// doses + outbox, and in-memory Apple Health snapshot when connected), followed
/// by due doses, items needing attention, latest lab highlight, and recent saves.
struct TodayScreen: View {
    let shell: Shell
    let health: HealthSync?

    @State private var overview: Overview?
    @State private var overviewAt = Date.now
    @State private var snapshot = HealthReader.Snapshot(
        heartRate: nil, restingHeartRate: nil, todaySteps: nil, lastNightSleepMinutes: nil)
    @State private var healthAsked = false
    @State private var problem: String?
    @State private var doseProblem: String?
    @State private var now = Date.now

    private let reader = HealthReader()
    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }

    private var shownOverview: Overview? {
        overview ?? (shell.kept["overview-data"] as? Overview)
    }

    private var healthConnected: Bool {
        health?.connected == true && healthAsked
    }

    var body: some View {
        Group {
            if let shown = shownOverview {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        header
                        bentoGrid(overview: shown)
                        if let today = shell.today, !today.doses.isEmpty {
                            dosesCard(today: today)
                        }
                        if !shown.needsYou.documents.isEmpty || !shown.needsYou.followUps.isEmpty {
                            needsYouCard(shown.needsYou)
                        }
                        if let labTile = shown.tiles.first(where: { $0.kind == "lab_result" && $0.latest != nil }),
                           let latest = labTile.latest {
                            latestLabCard(tile: labTile, latest: latest)
                        }
                        if !shown.recent.isEmpty {
                            recentCard(shown.recent)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 16)
                }
                .background(theme.canvas)
            } else {
                Waiting(shell: shell, problem: problem)
                    .themed(theme)
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .task(id: shell.fresh) { await reload() }
        .refreshable { await reload() }
        .onChange(of: shell.outbox.logs.count) { old, new in
            if new < old { Task { await loadToday() } }
        }
        .onChange(of: health?.connected) { _, connected in
            if connected == true {
                Task { await loadHealth() }
            } else {
                healthAsked = false
            }
        }
        .onChange(of: shell.tab) { _, tab in
            if tab == .today {
                Task { await loadHealth() }
            }
        }
    }

    // MARK: - Header

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Today")
                .font(.system(size: 32, weight: .bold))
                .foregroundStyle(theme.ink)
            Spacer()
            Text(Words.shortToday(now))
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 2)
        .padding(.bottom, 2)
    }

    // MARK: - 2×2 Bento Grid (Real Data Only)

    @ViewBuilder
    private func bentoGrid(overview: Overview) -> some View {
        let columns = [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
        let hasSleep = healthConnected && snapshot.lastNightSleepMinutes != nil
        let hasRHR = healthConnected && snapshot.restingHeartRate != nil
        let hasSteps = healthConnected && snapshot.todaySteps != nil
        let hasAnyHealthMetric = hasSleep || hasRHR || hasSteps
        let medTile = overview.tiles.first { $0.kind == "medicine_use" }

        LazyVGrid(columns: columns, spacing: 12) {
            if hasSleep, let mins = snapshot.lastNightSleepMinutes {
                sleepCard(minutes: mins)
            }
            if hasRHR, let rhr = snapshot.restingHeartRate {
                restingHRCard(latest: rhr)
            }
            medicinesCard(today: shell.today, tile: medTile)
            if hasSteps, let steps = snapshot.todaySteps {
                stepsCard(steps: steps)
            }
            if !hasAnyHealthMetric, let health {
                appleHealthConnectCard(health: health)
            }
        }
    }

    private func sleepCard(minutes: Int) -> some View {
        let hours = minutes / 60
        let mins = minutes % 60
        return Button {
            go(Navigator.healthPath(person))
        } label: {
            BentoCard(theme: theme) {
                HStack(spacing: 8) {
                    IconBadge(symbol: "moon.fill", tint: .teal)
                    Text("Sleep")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    if hours > 0 {
                        Text("\(hours)").font(.system(size: 28, weight: .bold).monospacedDigit())
                        Text("h").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                    }
                    Text("\(mins)").font(.system(size: 28, weight: .bold).monospacedDigit())
                    Text("m").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                }
                .foregroundStyle(theme.ink)
                Text("Last night")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
    }

    private func restingHRCard(latest: HealthReader.Latest) -> some View {
        let value = latest.value.formatted(.number.precision(.fractionLength(0...0)))
        let when = Calendar.current.isDateInToday(latest.at)
            ? "Today"
            : latest.at.formatted(.dateTime.day().month(.abbreviated))
        return Button {
            go(Navigator.healthPath(person))
        } label: {
            BentoCard(theme: theme) {
                HStack(spacing: 8) {
                    IconBadge(symbol: "heart.fill", tint: .pink)
                    Text("Resting HR")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(value)
                        .font(.system(size: 28, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                    Text("bpm")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.secondary)
                }
                Text(when)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
    }

    private func stepsCard(steps: Double) -> some View {
        return Button {
            go(Navigator.healthPath(person))
        } label: {
            BentoCard(theme: theme) {
                HStack(spacing: 8) {
                    IconBadge(symbol: "figure.walk", tint: .blue)
                    Text("Steps")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                Text(Int(steps.rounded()).formatted())
                    .font(.system(size: 28, weight: .bold).monospacedDigit())
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                Text("Today")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
    }

    private func medicinesCard(today: Today?, tile: Tile?) -> some View {
        let stats = medicineProgress(today: today)
        let activeCount = tile?.now ?? 0
        return Button {
            go(Place.medicines.path(person))
        } label: {
            BentoCard(theme: theme) {
                HStack(spacing: 8) {
                    IconBadge(symbol: "pills.fill", tint: .green)
                    Text("Medicines")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                if stats.total > 0 {
                    HStack(alignment: .center) {
                        HStack(alignment: .firstTextBaseline, spacing: 2) {
                            Text("\(stats.taken)")
                                .font(.system(size: 28, weight: .bold).monospacedDigit())
                                .foregroundStyle(theme.ink)
                            Text("/ \(stats.total)")
                                .font(.title3.weight(.medium).monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        ProgressRing(fraction: Double(stats.taken) / Double(stats.total),
                                     complete: stats.taken >= stats.total)
                    }
                    Text(stats.caption)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else {
                    Text("\(activeCount)")
                        .font(.system(size: 28, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                    Text(activeCount == 1 ? "1 active" : "\(activeCount) active")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
        .buttonStyle(.plain)
    }

    private func appleHealthConnectCard(health: HealthSync) -> some View {
        let status = health.connected
            ? (health.compactStatusText.isEmpty ? "Connected" : health.compactStatusText)
            : "Connect"
        let caption = health.connected ? "No recent data" : "Sleep, heart rate & steps"
        return Button {
            go(Navigator.healthPath(person))
        } label: {
            BentoCard(theme: theme) {
                HStack(spacing: 8) {
                    IconBadge(symbol: "heart.fill", tint: .pink)
                    Text("Apple Health")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                Text(status)
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                Text(caption)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
    }

    private func medicineProgress(today: Today?) -> (taken: Int, total: Int, caption: String) {
        guard let today, !today.doses.isEmpty else {
            return (0, 0, "")
        }
        var taken = 0
        var nextOpen: Today.Dose?
        for dose in today.doses {
            let (shown, _) = dose.shown(day: today.day, pairing: shell.pairing, outbox: shell.outbox)
            switch shown {
            case let .logged(logged) where logged.state == "taken":
                taken += 1
            case let .pending(waiting) where waiting.state == .taken:
                taken += 1
            case .open:
                if nextOpen == nil { nextOpen = dose }
            default:
                break
            }
        }
        let caption: String
        if let nextOpen {
            let name = nextOpen.medicine.name ?? "Dose"
            caption = "\(name) at \(nextOpen.at)"
        } else {
            caption = "All logged today"
        }
        return (taken, today.doses.count, caption)
    }

    // MARK: - Today's Doses Card

    private func dosesCard(today: Today) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Today's Doses")
                    .font(.headline)
                Spacer()
                Button("All") { go(Place.medicines.path(person)) }
                    .font(.subheadline.weight(.medium))
            }
            if let doseProblem {
                Text(doseProblem)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            ForEach(Array(today.doses.enumerated()), id: \.element.key) { index, dose in
                if index > 0 { Divider() }
                TodayDoseRow(shell: shell, dose: dose, day: today.day) { state in
                    if state != .cleared, today.isOver(at: .now) {
                        await loadToday()
                        return
                    }
                    doseProblem = await shell.log(state, medicine: dose.medicine, doseAt: "\(today.day)T\(dose.at)")
                    await loadToday()
                }
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Needs You Card

    private func needsYouCard(_ needs: Overview.NeedsYou) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Needs you")
                .font(.headline)
            VStack(spacing: 0) {
                ForEach(Array(needs.documents.enumerated()), id: \.element.id) { index, document in
                    if index > 0 { Divider().padding(.vertical, 8) }
                    Opens { go("/people/\(person)/documents/\(document.id)") } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(document.name).fontWeight(.semibold).foregroundStyle(theme.ink)
                            Text(Words.waiting(document)).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .asks(shell, Chip(type: "document", id: document.id, label: document.name))
                }
                if !needs.documents.isEmpty, !needs.followUps.isEmpty {
                    Divider().padding(.vertical, 8)
                }
                ForEach(Array(needs.followUps.enumerated()), id: \.element.followUp.id) { index, need in
                    if index > 0 { Divider().padding(.vertical, 8) }
                    Opens { go("/people/\(person)/follow-ups?open=\(need.followUp.id)") } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(need.followUp.title ?? "").fontWeight(.semibold).foregroundStyle(theme.ink)
                            Text(Words.need(need, now: overviewAt)).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .asks(shell, Chip(record: "follow_up", id: need.followUp.id, label: need.followUp.title ?? ""))
                }
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Latest Lab Card

    private func latestLabCard(tile: Tile, latest: Tile.Latest) -> some View {
        let subtitle = [
            latest.date.map(Words.printed),
            latest.results.map { Words.plural($0, "result", "results") },
            (latest.flagged ?? 0) > 0 ? "\(latest.flagged ?? 0) with a lab note" : nil,
        ].compactMap { $0 }.joined(separator: " · ")

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                IconBadge(symbol: "flask.fill", tint: .purple)
                Text("Latest Lab")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(theme.ink)
                Spacer()
                Button {
                    Task {
                        await shell.ask([], text: "Can you explain my latest lab results from \(latest.label)?")
                        shell.openChat()
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text("Ask Rufi")
                        Image(systemName: "arrow.up.right")
                            .font(.caption2.weight(.semibold))
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(theme.accentSoft, in: .capsule)
                }
                .buttonStyle(.plain)
            }

            Button {
                go(Place.labResults.path(person))
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(latest.label)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(theme.ink)
                    if !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Recent Changes Card

    private func recentCard(_ changes: [Overview.Change]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Recent changes")
                .font(.headline)
            ForEach(Array(changes.enumerated()), id: \.element.id) { index, change in
                if index > 0 { Divider() }
                TodayRecentRow(change: change, now: now)
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Data Loading

    private func reload() async {
        now = .now
        async let o: Void = loadOverview()
        async let t: Void = loadToday()
        async let h: Void = loadHealth()
        _ = await (o, t, h)
    }

    private func loadOverview() async {
        do throws(Door.Problem) {
            let answer: OverviewRead = try await shell.read("overview")
            overview = answer.overview
            overviewAt = .now
            shell.kept["overview-data"] = answer.overview
            problem = nil
        } catch {
            problem = error.shown ?? problem
        }
    }

    private func loadToday() async {
        await shell.loadToday()
    }

    private func loadHealth() async {
        guard health?.connected == true else {
            healthAsked = false
            return
        }
        let asked = await reader.asked()
        healthAsked = asked
        guard asked else { return }
        snapshot = await reader.snapshot()
    }

    private func go(_ path: String) {
        Task { await shell.go(path) }
    }
}

// MARK: - Today Subcomponents

private struct BentoCard<Content: View>: View {
    let theme: Theme
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            content
        }
        .frame(maxWidth: .infinity, minHeight: 132, alignment: .topLeading)
        .padding(14)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }
}

/// Soft pastel-tinted rounded-square SF Symbol badge shared by Today & Browse.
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

private struct ProgressRing: View {
    let fraction: Double
    let complete: Bool

    var body: some View {
        ZStack {
            Circle()
                .stroke(Color.green.opacity(0.2), lineWidth: 4)
            Circle()
                .trim(from: 0, to: min(1, max(0, fraction)))
                .stroke(Color.green, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                .rotationEffect(.degrees(-90))
            if complete {
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(.green)
            }
        }
        .frame(width: 30, height: 30)
    }
}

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
                Text(detail).font(.subheadline).foregroundStyle(.secondary)
            }
            if let refused {
                Text(refused).font(.footnote).foregroundStyle(.secondary)
            }
            switch shown {
            case let .pending(waiting):
                Text("\(Words.unsent(waiting)) · Pending")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            case let .logged(logged):
                HStack {
                    Text(Words.logged(logged))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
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
                            .foregroundStyle(.secondary)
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
