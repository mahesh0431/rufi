import SwiftUI

/// Today (Tab 2): Living Today with fluid Day · Week · Month strips, interactive
/// Month calendar, 2×2 Apple Health Bento cards with sparklines & Swift Charts
/// drill-down (strictly in memory), plus Today's Doses, Workouts, Needs you,
/// Latest Lab, and Recent changes.
struct TodayScreen: View {
    let shell: Shell
    let health: HealthSync?

    @Environment(\.colorScheme) private var colorScheme

    @State private var overview: Overview?
    @State private var overviewAt = Date.now
    @State private var history: HealthHistory = .empty()
    @State private var healthAsked = false
    @State private var grain: HealthPeriod = .day
    @State private var selectedDayLocalDate: String = HealthDates.localDate(of: .now, in: .current)
    @State private var selectedWeekId: String = ""
    @State private var selectedMonthId: String = ""
    @State private var stripHaptic = 0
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

    private var hasHealthHistory: Bool {
        healthConnected && history.hasAnyData
    }

    // MARK: - Active Selection Resolution

    private var selectedDay: DaySummary? {
        history.daysByDate[selectedDayLocalDate] ?? history.days.last
    }

    private var selectedWeek: WeekSummary? {
        history.weeks.first(where: { $0.id == selectedWeekId }) ?? history.weeks.last
    }

    private var selectedMonthIndex: Int? {
        guard !history.months.isEmpty else { return nil }
        return history.months.firstIndex(where: { $0.id == selectedMonthId }) ?? (history.months.count - 1)
    }

    private var selectedMonth: MonthSummary? {
        selectedMonthIndex.map { history.months[$0] }
    }

    private var previousMonth: MonthSummary? {
        guard let idx = selectedMonthIndex, idx > 0 else { return nil }
        return history.months[idx - 1]
    }

    private var isViewingLatest: Bool {
        switch grain {
        case .day:
            selectedDay?.localDate == history.todayLocalDate
        case .week:
            selectedWeek?.id == history.weeks.last?.id
        case .month:
            selectedMonth?.id == history.months.last?.id
        }
    }

    private var isViewingToday: Bool {
        !hasHealthHistory || (grain == .day && isViewingLatest)
    }

    private var activeRangeCaption: String {
        switch grain {
        case .day:
            selectedDay.map { history.dayCaption(for: $0) } ?? Words.shortToday(now)
        case .week:
            selectedWeek.map { "Week · \($0.label)" } ?? "This week"
        case .month:
            selectedMonth?.fullLabel ?? ""
        }
    }

    private var activeWorkouts: [WorkoutSummary] {
        switch grain {
        case .day: selectedDay?.workouts ?? []
        case .week: selectedWeek?.workouts ?? []
        case .month: selectedMonth?.workouts ?? []
        }
    }

    // MARK: - Body

    var body: some View {
        Group {
            if let shown = shownOverview {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        header
                            .padding(.horizontal, 16)

                        if hasHealthHistory {
                            PeriodSegmentedPicker(selection: $grain, theme: theme)
                                .sensoryFeedback(.selection, trigger: grain)
                                .padding(.horizontal, 16)

                            periodStrip

                            rangeCaptionRow
                                .padding(.horizontal, 16)

                            livingBentoGrid
                                .padding(.horizontal, 16)

                            if grain == .month, let month = selectedMonth {
                                monthCalendarCard(month)
                                    .padding(.horizontal, 16)
                            }
                        } else {
                            fallbackBentoGrid(overview: shown)
                                .padding(.horizontal, 16)
                        }

                        lowerCards(overview: shown)
                            .padding(.horizontal, 16)
                    }
                    .padding(.top, 8)
                    .padding(.bottom, 20)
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
                history = .empty(now: now)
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
        HStack(alignment: .center, spacing: 8) {
            Text("Today")
                .font(.system(size: 32, weight: .bold))
                .foregroundStyle(theme.ink)
            Spacer()
            if hasHealthHistory && !isViewingLatest {
                Button {
                    jumpToToday()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.counterclockwise")
                            .font(.caption.weight(.semibold))
                        Text("Today")
                            .font(.footnote.weight(.semibold))
                    }
                    .foregroundStyle(theme.accentInk)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 6)
                    .background(theme.accentSoft, in: .capsule)
                }
                .buttonStyle(.plain)
                .transition(.opacity.combined(with: .scale(scale: 0.94)))
            } else {
                Text(Words.shortToday(now))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.muted)
            }
        }
        .padding(.horizontal, 2)
        .animation(.snappy(duration: 0.2), value: isViewingLatest)
    }

    // MARK: - Fluid Horizontally Scrollable Strip

    private var periodStrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 6) {
                    switch grain {
                    case .day:
                        let stripDays = history.dayStrip(including: selectedDayLocalDate)
                        ForEach(stripDays) { day in
                            dayChip(day, active: day.localDate == selectedDay?.localDate)
                                .id(day.localDate)
                        }
                    case .week:
                        ForEach(history.weeks) { week in
                            periodChip(
                                primary: week.label,
                                secondary: week.shortSublabel,
                                active: week.id == selectedWeek?.id
                            ) {
                                selectWeek(week.id)
                            }
                            .id(week.id)
                        }
                    case .month:
                        ForEach(history.months) { month in
                            periodChip(
                                primary: month.shortLabel,
                                secondary: month.yearLabel,
                                active: month.id == selectedMonth?.id
                            ) {
                                selectMonth(month.id)
                            }
                            .id(month.id)
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .contentMargins(.horizontal, 16, for: .scrollContent)
            .sensoryFeedback(.selection, trigger: stripHaptic)
            .onAppear {
                scrollActiveChip(using: proxy, animated: false)
            }
            .onChange(of: grain) { _, _ in
                scrollActiveChip(using: proxy, animated: false)
            }
            .onChange(of: selectedDayLocalDate) { _, _ in
                if grain == .day {
                    scrollActiveChip(using: proxy, animated: true)
                }
            }
            .onChange(of: selectedWeekId) { _, _ in
                if grain == .week {
                    scrollActiveChip(using: proxy, animated: true)
                }
            }
            .onChange(of: selectedMonthId) { _, _ in
                if grain == .month {
                    scrollActiveChip(using: proxy, animated: true)
                }
            }
        }
    }

    private var activeChipId: String? {
        switch grain {
        case .day: selectedDay?.localDate
        case .week: selectedWeek?.id
        case .month: selectedMonth?.id
        }
    }

    private func scrollActiveChip(using proxy: ScrollViewProxy, animated: Bool) {
        guard let target = activeChipId else { return }
        DispatchQueue.main.async {
            if animated {
                withAnimation(.snappy(duration: 0.25)) {
                    proxy.scrollTo(target, anchor: .center)
                }
            } else {
                proxy.scrollTo(target, anchor: .center)
            }
        }
    }

    private func dayChip(_ day: DaySummary, active: Bool) -> some View {
        Button {
            selectDay(day.localDate)
        } label: {
            VStack(spacing: 3) {
                Text(day.weekdayShort.uppercased())
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(0.3)
                    .foregroundStyle(active ? theme.onAccent.opacity(0.85) : theme.muted)

                Text("\(day.dayNumber)")
                    .font(.system(size: 15, weight: .bold).monospacedDigit())
                    .foregroundStyle(active ? theme.onAccent : theme.ink)

                Circle()
                    .fill(
                        day.hasAnyData
                            ? (active ? theme.onAccent : theme.accent.opacity(0.55))
                            : .clear
                    )
                    .frame(width: 5, height: 5)
            }
            .frame(width: 48)
            .padding(.vertical, 7)
            .background(active ? theme.accent : theme.card, in: .rect(cornerRadius: 14))
            .overlay {
                RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(active ? Color.clear : theme.hairline, lineWidth: 0.75)
            }
            .shadow(color: active ? theme.accent.opacity(0.24) : .clear, radius: 6, y: 3)
        }
        .buttonStyle(.plain)
    }

    private func periodChip(primary: String, secondary: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Text(primary)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(active ? theme.onAccent : theme.ink)
                    .lineLimit(1)
                Text(secondary)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(active ? theme.onAccent.opacity(0.84) : theme.muted)
                    .lineLimit(1)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(active ? theme.accent : theme.card, in: .rect(cornerRadius: 13))
            .overlay {
                RoundedRectangle(cornerRadius: 13)
                    .strokeBorder(active ? Color.clear : theme.hairline, lineWidth: 0.75)
            }
            .shadow(color: active ? theme.accent.opacity(0.22) : .clear, radius: 6, y: 3)
        }
        .buttonStyle(.plain)
    }

    private var rangeCaptionRow: some View {
        HStack {
            Text(activeRangeCaption)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(theme.muted)
            Spacer()
        }
        .padding(.horizontal, 2)
    }

    // MARK: - Living Today 2×2 Bento Grid

    private var livingBentoGrid: some View {
        let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
        return LazyVGrid(columns: columns, spacing: 11) {
            ForEach(HealthBentoMetric.allCases) { metric in
                if let display = bentoDisplay(for: metric) {
                    NavigationLink {
                        MetricDetailView(
                            metric: metric,
                            initialGrain: grain,
                            initialDayLocalDate: selectedDay?.localDate ?? history.todayLocalDate,
                            initialWeekId: selectedWeek?.id ?? history.weeks.last?.id ?? "",
                            initialMonthId: selectedMonth?.id ?? history.months.last?.id ?? "",
                            history: history,
                            reader: reader,
                            shell: shell
                        )
                    } label: {
                        healthBentoCard(display)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func bentoDisplay(for metric: HealthBentoMetric) -> BentoCardDisplay? {
        switch grain {
        case .day:
            selectedDay.map { history.bentoDisplay(for: metric, day: $0) }
        case .week:
            selectedWeek.map { history.bentoDisplay(for: metric, week: $0) }
        case .month:
            selectedMonth.map { history.bentoDisplay(for: metric, month: $0, previousMonth: previousMonth) }
        }
    }

    private func healthBentoCard(_ display: BentoCardDisplay) -> some View {
        let tint = display.metric.color(dark: colorScheme == .dark)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                IconBadge(symbol: display.metric.symbol, tint: tint, size: 28)
                Text(display.metric.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Spacer(minLength: 2)
                Image(systemName: "chevron.right")
                    .font(.system(size: 10.5, weight: .bold))
                    .foregroundStyle(theme.muted.opacity(0.55))
            }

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
            .frame(height: 30)
            .padding(.top, 1)

            HStack(spacing: 4) {
                Text(display.subtitle)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(theme.muted)
                    .lineLimit(1)
                Spacer(minLength: 2)
                if let badge = display.badge, !badge.isEmpty {
                    Text(badge)
                        .font(.system(size: 10.5, weight: .semibold))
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

    // MARK: - Interactive Month Calendar Card

    private func monthCalendarCard(_ month: MonthSummary) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 7)
        let weekdays = ["S", "M", "T", "W", "T", "F", "S"]
        let tealDot = HealthBentoMetric.sleep.color(dark: colorScheme == .dark)
        let indigoDot = HealthBentoMetric.steps.color(dark: colorScheme == .dark)

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(month.fullLabel)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(theme.ink)
                Spacer()
                Text("Tap any day")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
            }

            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(Array(weekdays.enumerated()), id: \.offset) { _, letter in
                    Text(letter)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(theme.muted)
                        .frame(maxWidth: .infinity)
                }
            }

            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(month.calendarCells) { cell in
                    if let dayNum = cell.dayNumber, let localDate = cell.localDate {
                        Button {
                            jumpFromCalendar(to: localDate)
                        } label: {
                            VStack(spacing: 3) {
                                Text("\(dayNum)")
                                    .font(.system(size: 13, weight: cell.isToday ? .bold : .semibold).monospacedDigit())
                                    .foregroundStyle(cell.isToday ? theme.onAccent : theme.ink)
                                Circle()
                                    .fill(
                                        cell.hasData
                                            ? (cell.isToday ? theme.onAccent : (cell.hasWorkout ? indigoDot : tealDot.opacity(0.75)))
                                            : .clear
                                    )
                                    .frame(width: 5, height: 5)
                            }
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background {
                                if cell.isToday {
                                    RoundedRectangle(cornerRadius: 10)
                                        .fill(theme.accent)
                                }
                            }
                            .opacity(cell.isFuture ? 0.25 : 1)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .disabled(cell.isFuture)
                    } else {
                        Color.clear
                            .frame(height: 40)
                    }
                }
            }
        }
        .padding(15)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Fallback Grid (When Apple Health Not Connected / No Data)

    @ViewBuilder
    private func fallbackBentoGrid(overview: Overview) -> some View {
        let columns = [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
        let medTile = overview.tiles.first { $0.kind == "medicine_use" }

        LazyVGrid(columns: columns, spacing: 12) {
            medicinesCard(today: shell.today, tile: medTile)
            if let health {
                appleHealthConnectCard(health: health)
            }
        }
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
                                .foregroundStyle(theme.muted)
                        }
                        Spacer()
                        ProgressRing(
                            fraction: Double(stats.taken) / Double(stats.total),
                            complete: stats.taken >= stats.total
                        )
                    }
                    Text(stats.caption)
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                        .lineLimit(1)
                } else {
                    Text("\(activeCount)")
                        .font(.system(size: 28, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                    Text(activeCount == 1 ? "1 active" : "\(activeCount) active")
                        .font(.caption)
                        .foregroundStyle(theme.muted)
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
                    .foregroundStyle(theme.muted)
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

    // MARK: - Lower Cards

    @ViewBuilder
    private func lowerCards(overview: Overview) -> some View {
        if isViewingToday, let today = shell.today, !today.doses.isEmpty {
            dosesCard(today: today)
        }
        if hasHealthHistory, !activeWorkouts.isEmpty {
            workoutsCard(activeWorkouts)
        }
        if !overview.needsYou.documents.isEmpty || !overview.needsYou.followUps.isEmpty {
            needsYouCard(overview.needsYou)
        }
        if let labTile = overview.tiles.first(where: { $0.kind == "lab_result" && $0.latest != nil }),
           let latest = labTile.latest {
            latestLabCard(tile: labTile, latest: latest)
        }
        if isViewingToday, !overview.recent.isEmpty {
            recentCard(overview.recent)
        }
    }

    // MARK: - Workouts Summary Card

    private func workoutsCard(_ workouts: [WorkoutSummary]) -> some View {
        let shown = Array(workouts.prefix(4))
        let totalMinutes = workouts.reduce(0) { $0 + $1.durationMinutes }
        let title = grain == .day ? "Workouts" : "Workouts · \(activeRangeCaption)"

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                Spacer()
                Text(HealthHistory.formatCompactDuration(minutes: totalMinutes))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(theme.accentSoft, in: .capsule)
            }

            ForEach(Array(shown.enumerated()), id: \.element.id) { index, workout in
                if index > 0 { Divider() }
                HStack(spacing: 10) {
                    IconBadge(
                        symbol: "figure.run",
                        tint: HealthBentoMetric.activeEnergy.color(dark: colorScheme == .dark),
                        size: 30
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(workout.displayName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.ink)
                        Text(workoutDetailLine(workout))
                            .font(.caption)
                            .foregroundStyle(theme.muted)
                    }
                    Spacer()
                    Text(HealthHistory.formatCompactDuration(minutes: workout.durationMinutes))
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                }
            }

            if workouts.count > shown.count {
                Text("+\(workouts.count - shown.count) more in this period")
                    .font(.caption)
                    .foregroundStyle(theme.muted)
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private func workoutDetailLine(_ workout: WorkoutSummary) -> String {
        var parts: [String] = []
        if grain != .day {
            parts.append(HealthHistory.formatDayMonth(workout.startDate, zone: history.zone))
        }
        if let kcal = workout.activeEnergyKcal, kcal >= 1 {
            parts.append("\(Int(kcal.rounded())) kcal")
        }
        if let meters = workout.distanceMeters, meters >= 100 {
            parts.append(HealthHistory.formatKilometers(meters))
        }
        if parts.isEmpty {
            return workout.startDate.formatted(date: .omitted, time: .shortened)
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Today's Doses Card

    private func dosesCard(today: Today) -> some View {
        let stats = medicineProgress(today: today)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Today's Doses")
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
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Needs You Card

    private func needsYouCard(_ needs: Overview.NeedsYou) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Needs you")
                .font(.headline)
                .foregroundStyle(theme.ink)
            VStack(spacing: 0) {
                ForEach(Array(needs.documents.enumerated()), id: \.element.id) { index, document in
                    if index > 0 { Divider().padding(.vertical, 8) }
                    Opens { go("/people/\(person)/documents/\(document.id)") } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(document.name).fontWeight(.semibold).foregroundStyle(theme.ink)
                            Text(Words.waiting(document)).font(.subheadline).foregroundStyle(theme.muted)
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
                            Text(Words.need(need, now: overviewAt)).font(.subheadline).foregroundStyle(theme.muted)
                        }
                    }
                    .asks(shell, Chip(record: "follow_up", id: need.followUp.id, label: need.followUp.title ?? ""))
                }
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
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
                            .foregroundStyle(theme.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    // MARK: - Recent Changes Card

    private func recentCard(_ changes: [Overview.Change]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Recent changes")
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

    // MARK: - Selection Actions

    private func selectDay(_ localDate: String) {
        guard localDate != selectedDayLocalDate else { return }
        withAnimation(.snappy(duration: 0.2)) {
            selectedDayLocalDate = localDate
        }
        stripHaptic += 1
    }

    private func selectWeek(_ id: String) {
        guard id != selectedWeekId else { return }
        withAnimation(.snappy(duration: 0.2)) {
            selectedWeekId = id
        }
        stripHaptic += 1
    }

    private func selectMonth(_ id: String) {
        guard id != selectedMonthId else { return }
        withAnimation(.snappy(duration: 0.2)) {
            selectedMonthId = id
        }
        stripHaptic += 1
    }

    private func jumpFromCalendar(to localDate: String) {
        withAnimation(.snappy(duration: 0.24)) {
            selectedDayLocalDate = localDate
            grain = .day
        }
        stripHaptic += 1
    }

    private func jumpToToday() {
        withAnimation(.snappy(duration: 0.24)) {
            selectedDayLocalDate = history.todayLocalDate
            selectedWeekId = history.weeks.last?.id ?? ""
            selectedMonthId = history.months.last?.id ?? ""
        }
        stripHaptic += 1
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

        let wasLatestDay = selectedDayLocalDate.isEmpty || selectedDayLocalDate == history.todayLocalDate
        let wasLatestWeek = selectedWeekId.isEmpty || selectedWeekId == history.weeks.last?.id
        let wasLatestMonth = selectedMonthId.isEmpty || selectedMonthId == history.months.last?.id

        now = .now
        let loaded = await reader.loadHistory(now: now)
        history = loaded

        if wasLatestDay || loaded.daysByDate[selectedDayLocalDate] == nil {
            selectedDayLocalDate = loaded.todayLocalDate
        }
        if wasLatestWeek || !loaded.weeks.contains(where: { $0.id == selectedWeekId }) {
            selectedWeekId = loaded.weeks.last?.id ?? ""
        }
        if wasLatestMonth || !loaded.months.contains(where: { $0.id == selectedMonthId }) {
            selectedMonthId = loaded.months.last?.id ?? ""
        }
    }

    private func go(_ path: String) {
        Task { await shell.go(path) }
    }
}

// MARK: - Miniature Bento Sparklines (Lightweight Canvas)

private struct MiniBarSparkline: View {
    let values: [Double?]
    let color: Color
    let highlightIndex: Int?

    var body: some View {
        Canvas { context, size in
            let count = values.count
            guard count > 0, size.width > 0, size.height > 0 else { return }
            let nonNil = values.compactMap { $0 }.filter { $0 > 0 }
            let gap: CGFloat = 4
            let barWidth = max(3, (size.width - gap * CGFloat(count - 1)) / CGFloat(count))

            guard let maxVal = nonNil.max(), maxVal > 0 else {
                // Subtle empty baseline slots so card rhythm stays balanced.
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
                if let val = maybeVal, val > 0 {
                    let ratio = max(0.18, min(1.0, (val - minVal) / span))
                    let barHeight = max(5, ratio * (size.height - 2))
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

private struct MiniLineSparkline: View {
    let values: [Double?]
    let color: Color
    let cardFill: Color

    var body: some View {
        Canvas { context, size in
            guard size.width > 0, size.height > 0 else { return }
            let indexed = values.enumerated().compactMap { idx, val -> (idx: Int, val: Double)? in
                guard let val, val > 0 else { return nil }
                return (idx, val)
            }
            guard !indexed.isEmpty else {
                var base = Path()
                base.move(to: CGPoint(x: 4, y: size.height - 6))
                base.addLine(to: CGPoint(x: size.width - 4, y: size.height - 6))
                context.stroke(base, with: .color(color.opacity(0.18)), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                return
            }

            let minVal = (indexed.map(\.val).min() ?? 0) - 1.5
            let maxVal = (indexed.map(\.val).max() ?? 1) + 1.5
            let span = max(1.0, maxVal - minVal)
            let count = max(1, values.count)

            let points: [CGPoint] = indexed.map { item in
                let x: CGFloat = count == 1
                    ? size.width / 2
                    : 4 + (CGFloat(item.idx) / CGFloat(count - 1)) * (size.width - 8)
                let norm = (item.val - minVal) / span
                let y = size.height - 5 - CGFloat(norm) * (size.height - 10)
                return CGPoint(x: x, y: y)
            }

            if points.count >= 2 {
                var line = Path()
                line.move(to: points[0])
                for pt in points.dropFirst() {
                    line.addLine(to: pt)
                }

                var area = line
                if let last = points.last, let first = points.first {
                    area.addLine(to: CGPoint(x: last.x, y: size.height))
                    area.addLine(to: CGPoint(x: first.x, y: size.height))
                    area.closeSubpath()
                }
                context.fill(area, with: .color(color.opacity(0.12)))
                context.stroke(
                    line,
                    with: .color(color),
                    style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round)
                )
            }

            if let last = points.last {
                let dotRect = CGRect(x: last.x - 3.2, y: last.y - 3.2, width: 6.4, height: 6.4)
                context.fill(Path(ellipseIn: dotRect), with: .color(cardFill))
                context.stroke(Path(ellipseIn: dotRect), with: .color(color), lineWidth: 2)
            }
        }
        .accessibilityHidden(true)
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
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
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
