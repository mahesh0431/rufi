import Charts
import SwiftUI

/// Native Swift Charts drill-down for a Focus health metric (Sleep, Resting HR,
/// Steps, or Active Energy) across Day, Week, Month, and Year views with live touch scrubbing.
struct MetricDetailView: View {
    let metric: HealthBentoMetric
    private var history: HealthHistory { shell.history }
    let health: HealthSync?
    let shell: Shell

    @Environment(\.colorScheme) private var colorScheme

    @State private var grain: HealthPeriod
    @State private var dayIndex: Int
    @State private var weekIndex: Int
    @State private var monthIndex: Int
    @State private var selectedYear: Int
    @State private var selectedSlotIndex: Int?
    @State private var selectedSleepDate: Date?
    @State private var detail: DayIntradayData?
    @State private var detailProblem: String?
    @State private var loadingIntraday = false
    @State private var yearDetail: DeviceDetailPayload?
    @State private var yearProblem: String?
    @State private var loadingYear = false
    @State private var stepHaptic = 0

    private var theme: Theme { shell.theme }
    private var metricColor: Color { metric.color(dark: colorScheme == .dark) }
    private var currentCalendarYear: Int {
        Int(history.todayLocalDate.prefix(4)) ?? Calendar.current.component(.year, from: .now)
    }

    init(
        metric: HealthBentoMetric,
        initialGrain: HealthPeriod,
        initialDayLocalDate: String,
        initialWeekId: String,
        initialMonthId: String,
        health: HealthSync?,
        shell: Shell
    ) {
        self.metric = metric
        let history = shell.history
        self.health = health
        self.shell = shell

        let resolvedDay = history.days.firstIndex(where: { $0.localDate == initialDayLocalDate })
            ?? max(0, history.days.count - 1)
        let resolvedWeek = history.weeks.firstIndex(where: { $0.id == initialWeekId })
            ?? max(0, history.weeks.count - 1)
        let resolvedMonth = history.months.firstIndex(where: { $0.id == initialMonthId })
            ?? max(0, history.months.count - 1)
        let resolvedYear = Int(history.todayLocalDate.prefix(4))
            ?? Calendar.current.component(.year, from: .now)

        _grain = State(initialValue: initialGrain)
        _dayIndex = State(initialValue: resolvedDay)
        _weekIndex = State(initialValue: resolvedWeek)
        _monthIndex = State(initialValue: resolvedMonth)
        _selectedYear = State(initialValue: resolvedYear)
    }

    // MARK: - Active Period Resolution

    private var currentDay: DaySummary? {
        guard !history.days.isEmpty else { return nil }
        return history.days[max(0, min(dayIndex, history.days.count - 1))]
    }

    private var currentWeek: WeekSummary? {
        guard !history.weeks.isEmpty else { return nil }
        return history.weeks[max(0, min(weekIndex, history.weeks.count - 1))]
    }

    private var currentMonth: MonthSummary? {
        guard !history.months.isEmpty else { return nil }
        return history.months[max(0, min(monthIndex, history.months.count - 1))]
    }

    private var currentIntraday: DayIntradayData {
        guard let day = currentDay else { return .empty(for: "") }
        if let detail, detail.localDate == day.localDate { return detail }
        return .empty(for: day.localDate)
    }

    private var canStepBackward: Bool {
        switch grain {
        case .day: dayIndex > 0
        case .week: weekIndex > 0
        case .month: monthIndex > 0
        case .year: selectedYear > 1970
        }
    }

    private var canStepForward: Bool {
        switch grain {
        case .day: dayIndex < history.days.count - 1
        case .week: weekIndex < history.weeks.count - 1
        case .month: monthIndex < history.months.count - 1
        case .year: selectedYear < currentCalendarYear
        }
    }

    private var periodLabel: String {
        switch grain {
        case .day:
            currentDay.map { history.dayCaption(for: $0) } ?? "Today"
        case .week:
            currentWeek?.label ?? "This week"
        case .month:
            currentMonth?.fullLabel ?? "This month"
        case .year:
            "\(selectedYear)"
        }
    }

    private var currentYearMonths: [DeviceMonthBucketItem] {
        guard let yearDetail, yearDetail.from == "\(selectedYear)-01-01" else { return [] }
        return yearDetail.monthly
    }

    private var yearSummary: SignalMetricDetailView.YearSummaryStats {
        SignalMetricDetailView.summarizeYearMonths(currentYearMonths)
    }

    private var slots: [ChartSlot] {
        switch grain {
        case .day:
            switch metric {
            case .sleep: []
            case .restingHR: currentIntraday.hourlyHeartRate
            case .steps: currentIntraday.hourlySteps
            case .activeEnergy: currentIntraday.hourlyActiveEnergy
            }
        case .week:
            currentWeek.map { history.weekChartSlots(for: metric, week: $0) } ?? []
        case .month:
            currentMonth.map { history.monthChartSlots(for: metric, month: $0) } ?? []
        case .year:
            SignalMetricDetailView.buildYearChartSlots(
                months: currentYearMonths,
                isWorkout: false,
                isSleep: metric == .sleep,
                isEventOnly: false
            )
        }
    }

    private var activeSleepTimeline: SleepTimeline? {
        guard metric == .sleep, grain == .day,
              let timeline = currentIntraday.sleepTimeline,
              !timeline.segments.isEmpty
        else { return nil }
        return timeline
    }

    private var selectedSleepSegment: SleepTimelineSegment? {
        guard let timeline = activeSleepTimeline, let date = selectedSleepDate else { return nil }
        return timeline.segment(at: date)
    }

    private var hasPlottableData: Bool {
        if activeSleepTimeline != nil { return true }
        return slots.contains { $0.value != nil }
    }

    private var selectedSlot: ChartSlot? {
        guard let idx = selectedSlotIndex else { return nil }
        return slots.first { $0.index == idx }
    }

    private var defaultHeadlineValue: String {
        switch grain {
        case .day:
            guard let day = currentDay, let val = day.value(for: metric) else { return "–" }
            return HealthHistory.formatMetricValue(val, metric: metric, includeUnit: true)
        case .week:
            guard let week = currentWeek else { return "–" }
            let val: Double? = switch metric {
            case .sleep: week.avgSleepMinutes.map { Double($0) / 60.0 }
            case .restingHR: week.avgRestingHR
            case .steps: week.avgSteps
            case .activeEnergy: week.avgActiveEnergyKcal
            }
            return val.map { HealthHistory.formatMetricValue($0, metric: metric, includeUnit: true) } ?? "–"
        case .month:
            guard let month = currentMonth else { return "–" }
            let val: Double? = switch metric {
            case .sleep: month.avgSleepMinutes.map { Double($0) / 60.0 }
            case .restingHR: month.avgRestingHR
            case .steps: month.avgSteps
            case .activeEnergy: month.avgActiveEnergyKcal
            }
            return val.map { HealthHistory.formatMetricValue($0, metric: metric, includeUnit: true) } ?? "–"
        case .year:
            guard let avg = yearSummary.average else { return "–" }
            let scaled = metric == .sleep ? avg / 60.0 : avg
            return HealthHistory.formatMetricValue(scaled, metric: metric, includeUnit: true)
        }
    }

    private var defaultSubtitle: String {
        switch grain {
        case .day:
            if metric == .sleep, let timeline = activeSleepTimeline {
                let startText = HealthHistory.formatClockTime(timeline.start, zone: history.zone)
                let endText = HealthHistory.formatClockTime(timeline.end, zone: history.zone)
                return "\(dayShortLabel) · \(startText) – \(endText)"
            }
            let suffix: String = switch metric {
            case .sleep: "Sleep duration"
            case .restingHR: "Hourly heart rate"
            case .steps: "Hourly steps"
            case .activeEnergy: "Hourly active burn"
            }
            return "\(periodLabel) · \(suffix)"
        case .week:
            return "Week · \(periodLabel)"
        case .month:
            return periodLabel
        case .year:
            let count = yearSummary.totalCount
            if count > 0 {
                let unit = metric == .sleep ? Words.plural(count, "night", "nights") : Words.plural(count, "day", "days")
                return "\(selectedYear) · \(unit)"
            }
            return "\(selectedYear)"
        }
    }

    private var dayShortLabel: String {
        guard let day = currentDay else { return "Today" }
        if day.localDate == history.todayLocalDate { return "Today" }
        let cal = HealthDates.gregorian(in: history.zone)
        if let todayStart = HealthDates.startOfLocalDate(history.todayLocalDate, in: history.zone),
           let yesterday = cal.date(byAdding: .day, value: -1, to: todayStart),
           day.localDate == HealthDates.localDate(of: yesterday, in: history.zone) {
            return "Yesterday"
        }
        return HealthHistory.formatDayMonth(day.date, zone: history.zone)
    }

    private var shownHeadlineValue: String {
        if let segment = selectedSleepSegment {
            return HealthHistory.formatSleep(segment.durationMinutes)
        }
        if let slot = selectedSlot {
            if let value = slot.value {
                return HealthHistory.formatMetricValue(value, metric: metric, includeUnit: true)
            }
            return "–"
        }
        return defaultHeadlineValue
    }

    private var shownSubtitle: String {
        if let segment = selectedSleepSegment {
            let startText = HealthHistory.formatClockTime(segment.start, zone: history.zone)
            let endText = HealthHistory.formatClockTime(segment.end, zone: history.zone)
            return "\(segment.stage.rowLabel) · \(startText) – \(endText)"
        }
        if let slot = selectedSlot {
            return slot.detailLabel
        }
        return defaultSubtitle
    }

    private var statsItems: [MetricStatItem] {
        switch grain {
        case .day:
            guard let day = currentDay else {
                return HealthHistory.periodStats(for: metric, days: [])
            }
            return HealthHistory.dayStats(for: metric, day: day, intraday: currentIntraday, zone: history.zone)
        case .week:
            return HealthHistory.periodStats(for: metric, days: currentWeek?.days ?? [])
        case .month:
            return HealthHistory.periodStats(for: metric, days: currentMonth?.days ?? [])
        case .year:
            let scale: (Double) -> Double = { metric == .sleep ? $0 / 60.0 : $0 }
            let avg = yearSummary.average.map { HealthHistory.formatMetricValue(scale($0), metric: metric, includeUnit: true) } ?? "–"
            let lo = yearSummary.min.map { HealthHistory.formatMetricValue(scale($0), metric: metric, includeUnit: true) } ?? "–"
            let hi = yearSummary.max.map { HealthHistory.formatMetricValue(scale($0), metric: metric, includeUnit: true) } ?? "–"
            return [
                MetricStatItem(title: "Average", value: avg),
                MetricStatItem(title: "Min", value: lo),
                MetricStatItem(title: "Max", value: hi),
            ]
        }
    }

    private var askRufiPrompt: String {
        let rangeForPrompt: String = switch grain {
        case .day:
            currentDay.map { HealthHistory.formatDayMonth($0.date, zone: history.zone) } ?? periodLabel
        case .week, .month, .year:
            periodLabel
        }
        return HealthHistory.askPrompt(metric: metric, grain: grain, periodLabel: rangeForPrompt)
    }

    // MARK: - Body

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                PeriodSegmentedPicker(selection: $grain, theme: theme)
                    .sensoryFeedback(.selection, trigger: grain)

                periodStepBar

                headlineBlock

                chartCard

                statsRow

                if let synced = history.lastSyncAt {
                    Text("Last synced \(synced.formatted(date: .abbreviated, time: .shortened))")
                        .font(.footnote)
                        .foregroundStyle(theme.muted)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.top, 2)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 20)
        }
        .background(theme.canvas)
        .navigationTitle(metric.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    let question = askRufiPrompt
                    Task {
                        await shell.ask([], text: question)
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
                    .padding(.horizontal, 11)
                    .padding(.vertical, 6)
                    .background(theme.accentSoft, in: .capsule)
                }
                .buttonStyle(.plain)
            }
        }
        .onChange(of: grain) { _, _ in
            selectedSlotIndex = nil
            selectedSleepDate = nil
        }
        .onChange(of: dayIndex) { _, _ in
            selectedSlotIndex = nil
            selectedSleepDate = nil
        }
        .onChange(of: weekIndex) { _, _ in
            selectedSlotIndex = nil
        }
        .onChange(of: monthIndex) { _, _ in
            selectedSlotIndex = nil
        }
        .onChange(of: selectedYear) { _, _ in
            selectedSlotIndex = nil
        }
        .task(id: grain == .day ? currentDay?.localDate : nil) { await loadDetail() }
        .task(id: grain == .year ? selectedYear : nil) { await loadYear() }
        .onChange(of: shell.fresh) { _, _ in
            Task {
                await loadDetail()
                await loadYear()
            }
        }
        .refreshable { await refresh() }
    }

    // MARK: - Subviews

    private var periodStepBar: some View {
        HStack {
            Button {
                stepPeriod(by: -1)
            } label: {
                Image(systemName: "chevron.left")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(canStepBackward ? theme.ink : theme.muted.opacity(0.35))
                    .frame(width: 34, height: 32)
                    .background(theme.card, in: .rect(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
            .buttonStyle(.plain)
            .disabled(!canStepBackward)
            .accessibilityLabel("Previous \(grain.title.lowercased())")

            Spacer()

            Text(periodLabel)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(theme.ink)
                .lineLimit(1)

            Spacer()

            Button {
                stepPeriod(by: 1)
            } label: {
                Image(systemName: "chevron.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(canStepForward ? theme.ink : theme.muted.opacity(0.35))
                    .frame(width: 34, height: 32)
                    .background(theme.card, in: .rect(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
            .buttonStyle(.plain)
            .disabled(!canStepForward)
            .accessibilityLabel("Next \(grain.title.lowercased())")
        }
        .sensoryFeedback(.selection, trigger: stepHaptic)
    }

    private var headlineBlock: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("\(metric.title.uppercased()) · \(grain.kicker)")
                .font(.caption.weight(.semibold))
                .tracking(0.5)
                .foregroundStyle(theme.muted)

            Text(shownHeadlineValue)
                .font(.system(size: 32, weight: .bold).monospacedDigit())
                .foregroundStyle(theme.ink)
                .contentTransition(.numericText())

            if metric == .sleep, grain == .day, let nap = currentDay?.napCaption {
                Text(nap).font(.footnote).foregroundStyle(theme.muted)
            }
            Text(shownSubtitle)
                .font(.footnote.weight(.medium))
                .foregroundStyle(theme.muted)
        }
        .padding(.horizontal, 2)
    }

    private var chartCard: some View {
        VStack(spacing: 8) {
            if (grain == .day && loadingIntraday && !hasPlottableData)
                || (grain == .year && loadingYear && !hasPlottableData) {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .frame(height: 210)
            } else if grain == .day && !hasPlottableData && (shell.away || detailProblem != nil) {
                Waiting(shell: shell, problem: detailProblem).frame(height: 210)
            } else if grain == .year && !hasPlottableData && (shell.away || yearProblem != nil) {
                Waiting(shell: shell, problem: yearProblem).frame(height: 210)
            } else if let timeline = activeSleepTimeline {
                sleepTimelineChart(timeline)
                    .frame(height: 210)
            } else if hasPlottableData {
                nativeChart
                    .frame(height: 210)
            } else {
                Text("No \(metric.promptName) readings for this period")
                    .font(.subheadline)
                    .foregroundStyle(theme.muted)
                    .frame(maxWidth: .infinity)
                    .frame(height: 210)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 14)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    @ViewBuilder
    private func sleepTimelineChart(_ timeline: SleepTimeline) -> some View {
        let transitions = Self.sleepTransitions(in: timeline)
        let selectedSegment = selectedSleepSegment
        let dark = colorScheme == .dark

        Chart {
            ForEach(transitions) { edge in
                RuleMark(
                    x: .value("Transition", edge.at),
                    yStart: .value("From", edge.fromRow),
                    yEnd: .value("To", edge.toRow)
                )
                .lineStyle(StrokeStyle(lineWidth: 1))
                .foregroundStyle(theme.hairline.opacity(selectedSegment == nil ? 0.95 : 0.4))
            }

            ForEach(timeline.segments) { seg in
                let isSelected = selectedSegment?.id == seg.id
                let opacity: Double = selectedSegment == nil ? 0.92 : (isSelected ? 1.0 : 0.35)
                BarMark(
                    xStart: .value("Start", seg.start),
                    xEnd: .value("End", seg.end),
                    y: .value("Stage", seg.stage.rowLabel),
                    height: .fixed(18)
                )
                .cornerRadius(5)
                .foregroundStyle(seg.stage.color(dark: dark).opacity(opacity))
            }

            if let scrubDate = selectedSleepDate {
                RuleMark(x: .value("Selected", scrubDate))
                    .lineStyle(StrokeStyle(lineWidth: 1.25, dash: [4, 3]))
                    .foregroundStyle(theme.muted.opacity(0.6))
            }
        }
        .chartXScale(domain: timeline.start...timeline.end)
        .chartYScale(domain: timeline.stageRows)
        .chartXSelection(value: $selectedSleepDate)
        .sensoryFeedback(.selection, trigger: selectedSegment?.id)
        .chartXAxis {
            AxisMarks(values: timeline.axisTickDates) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.75, dash: [3, 3]))
                    .foregroundStyle(theme.hairline.opacity(0.75))
                if let date = value.as(Date.self) {
                    let isEdge = date == timeline.start || date == timeline.end
                    AxisValueLabel {
                        Text(HealthHistory.formatClockTime(date, zone: history.zone, compactMinutes: !isEdge))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(theme.muted)
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: timeline.stageRows) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.75, dash: [3, 3]))
                    .foregroundStyle(theme.hairline.opacity(0.55))
                if let label = value.as(String.self) {
                    AxisValueLabel {
                        Text(label)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(theme.muted)
                    }
                }
            }
        }
    }

    private struct SleepTransition: Identifiable {
        let id: String
        let at: Date
        let fromRow: String
        let toRow: String
    }

    private static func sleepTransitions(in timeline: SleepTimeline) -> [SleepTransition] {
        guard timeline.segments.count >= 2 else { return [] }
        var edges: [SleepTransition] = []
        for idx in 0..<(timeline.segments.count - 1) {
            let prev = timeline.segments[idx]
            let next = timeline.segments[idx + 1]
            guard prev.stage != next.stage,
                  abs(next.start.timeIntervalSince(prev.end)) <= 60
            else { continue }
            edges.append(SleepTransition(
                id: "edge-\(idx)",
                at: next.start,
                fromRow: prev.stage.rowLabel,
                toRow: next.stage.rowLabel
            ))
        }
        return edges
    }

    @ViewBuilder
    private var nativeChart: some View {
        let points = ChartSlot.points(in: slots).filter { SignalMetricDetailView.isPlottableValue($0.value) }
        let nonNilValues = points.map(\.value)
        let yDomain = yAxisDomain(values: nonNilValues)
        let xTicks = xAxisTickIndices()

        Chart {
            if metric.usesLineChart {
                ForEach(points, id: \.slot.id) { item in
                    AreaMark(
                        x: .value("Slot", item.slot.index),
                        yStart: .value("Baseline", yDomain.lowerBound),
                        yEnd: .value(metric.title, item.value),
                        series: .value("Run", item.run)
                    )
                    .interpolationMethod(points.count >= 3 ? .catmullRom : .linear)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [metricColor.opacity(0.22), metricColor.opacity(0.01)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("Slot", item.slot.index),
                        y: .value(metric.title, item.value),
                        series: .value("Run", item.run)
                    )
                    .interpolationMethod(points.count >= 3 ? .catmullRom : .linear)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(metricColor)

                    PointMark(
                        x: .value("Slot", item.slot.index),
                        y: .value(metric.title, item.value)
                    )
                    .symbolSize(selectedSlotIndex == item.slot.index ? 64 : 28)
                    .foregroundStyle(metricColor)
                }
            } else {
                ForEach(points, id: \.slot.id) { item in
                    let slot = item.slot
                    let val = item.value
                    let isSelected = selectedSlotIndex == slot.index
                    let opacity: Double = {
                        if let sel = selectedSlotIndex {
                            return sel == slot.index ? 1.0 : 0.34
                        }
                        return slot.index == points.last?.slot.index ? 0.96 : 0.74
                    }()

                    BarMark(
                        x: .value("Slot", slot.index),
                        y: .value(metric.title, val),
                        width: barMarkWidth
                    )
                    .cornerRadius(Self.barMarkCornerRadius(slotCount: slots.count))
                    .foregroundStyle(metricColor.opacity(isSelected ? 1.0 : opacity))
                }
            }

            if let selected = selectedSlot {
                RuleMark(x: .value("Selected", selected.index))
                    .lineStyle(StrokeStyle(lineWidth: 1.25, dash: [4, 3]))
                    .foregroundStyle(theme.muted.opacity(0.5))
            }
        }
        .chartXScale(domain: -0.5...(Double(max(1, slots.count)) - 0.5))
        .chartYScale(domain: yDomain)
        .chartXSelection(value: $selectedSlotIndex)
        .sensoryFeedback(.selection, trigger: selectedSlotIndex)
        .chartXAxis {
            AxisMarks(values: xTicks) { value in
                if grain == .day {
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.75, dash: [3, 3]))
                        .foregroundStyle(theme.hairline.opacity(0.85))
                }
                if let idx = value.as(Int.self), let slot = slots.first(where: { $0.index == idx }) {
                    AxisValueLabel {
                        Text(slot.label)
                            .font(.caption2.weight(selectedSlotIndex == idx ? .bold : .medium))
                            .foregroundStyle(selectedSlotIndex == idx ? metricColor : theme.muted)
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.75, dash: [3, 3]))
                    .foregroundStyle(theme.hairline)
                if let num = value.as(Double.self) {
                    AxisValueLabel {
                        Text(formatYAxisValue(num))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(theme.muted)
                    }
                }
            }
        }
    }

    private var statsRow: some View {
        HStack(spacing: 8) {
            ForEach(statsItems) { stat in
                VStack(alignment: .leading, spacing: 4) {
                    Text(stat.title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.muted)
                        .lineLimit(1)
                    Text(stat.value)
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 11)
                .background(theme.card, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
        }
    }

    // MARK: - Chart Geometry & Formatting Helpers

    /// Fixed bar widths in points for quantitative `Int` x-axes where `.ratio(_:)`
    /// collapses to 0pt in Swift Charts.
    static func barMarkWidthPoints(slotCount: Int) -> CGFloat {
        if slotCount >= 60 { return 2.5 }
        if slotCount >= 20 { return 8 }
        if slotCount >= 12 { return 14 }
        if slotCount >= 7 { return 24 }
        return 32
    }

    static func barMarkWidth(slotCount: Int) -> MarkDimension {
        .fixed(barMarkWidthPoints(slotCount: slotCount))
    }

    static func barMarkCornerRadius(slotCount: Int) -> CGFloat {
        if slotCount >= 60 { return 1.5 }
        return slotCount >= 20 ? 3 : 6
    }

    private var barMarkWidth: MarkDimension {
        Self.barMarkWidth(slotCount: slots.count)
    }

    static func xAxisTickIndices(slotCount: Int, isDayHourly: Bool, isYearMonthly: Bool = false) -> [Int] {
        guard slotCount > 0 else { return [] }
        if isYearMonthly {
            return Array(0..<slotCount)
        }
        if isDayHourly {
            if slotCount == 24 {
                return [0, 6, 12, 18, 23]
            }
            if slotCount >= 5 {
                return [0, slotCount / 4, slotCount / 2, (slotCount * 3) / 4, slotCount - 1]
            }
            return Array(0..<slotCount)
        }
        if slotCount > 10 {
            return Array(stride(from: 0, to: slotCount, by: 2))
        }
        return Array(0..<slotCount)
    }

    private func xAxisTickIndices() -> [Int] {
        Self.xAxisTickIndices(slotCount: slots.count, isDayHourly: grain == .day, isYearMonthly: grain == .year)
    }

    private func yAxisDomain(values: [Double]) -> ClosedRange<Double> {
        SignalMetricDetailView.safeYAxisDomain(
            values: values,
            usesLine: metric.usesLineChart,
            minSpan: 10,
            linePad: 4
        )
    }

    private func formatYAxisValue(_ val: Double) -> String {
        switch metric {
        case .sleep:
            return SignalCatalogItem.formatWhole(val).map { "\($0)h" } ?? "–"
        case .restingHR:
            return SignalCatalogItem.formatWhole(val) ?? "–"
        case .steps:
            if val.isFinite, val >= 1000 {
                let k = val / 1000.0
                if k.truncatingRemainder(dividingBy: 1) == 0, let whole = SignalCatalogItem.formatWhole(k) {
                    return "\(whole)k"
                }
                return SignalCatalogItem.formatDecimal(k).map { "\($0)k" } ?? "–"
            }
            return SignalCatalogItem.formatWhole(val) ?? "–"
        case .activeEnergy:
            return SignalCatalogItem.formatWhole(val) ?? "–"
        }
    }

    // MARK: - Actions & Loading

    private func stepPeriod(by delta: Int) {
        switch grain {
        case .day:
            let next = max(0, min(history.days.count - 1, dayIndex + delta))
            guard next != dayIndex else { return }
            dayIndex = next
        case .week:
            let next = max(0, min(history.weeks.count - 1, weekIndex + delta))
            guard next != weekIndex else { return }
            weekIndex = next
        case .month:
            let next = max(0, min(history.months.count - 1, monthIndex + delta))
            guard next != monthIndex else { return }
            monthIndex = next
        case .year:
            let next = max(1970, min(currentCalendarYear, selectedYear + delta))
            guard next != selectedYear else { return }
            selectedYear = next
        }
        stepHaptic += 1
    }

    private func refresh() async {
        await shell.refreshPages([.history])
        await loadDetail()
        await loadYear()
    }

    private func loadYear() async {
        guard grain == .year else { return }
        let targetYear = selectedYear
        loadingYear = true
        yearProblem = nil
        defer { if !Task.isCancelled { loadingYear = false } }
        do throws(Door.Problem) {
            let loaded: DeviceDetailPayload = try await shell.read(
                "device-data/\(metric.deviceMetricKey)",
                query: ["year": "\(targetYear)"]
            )
            if !Task.isCancelled, selectedYear == targetYear {
                yearDetail = loaded
            }
        } catch {
            if !Task.isCancelled { yearProblem = error.shown }
        }
    }

    private func loadDetail() async {
        guard grain == .day, let day = currentDay?.localDate else { return }
        loadingIntraday = true
        detailProblem = nil
        defer { if !Task.isCancelled { loadingIntraday = false } }
        do throws(Door.Problem) {
            let loaded: DayIntradayData
            if metric == .sleep {
                let sleep: SyncedSleep = try await shell.read("device-data/sleep", query: ["from": day, "to": day])
                loaded = sleep.detail(for: day)
            } else {
                let key = metric == .steps ? "steps" : metric == .activeEnergy ? "active_energy" : "heart_rate"
                let buckets: SyncedBuckets = try await shell.read("device-data/\(key)",
                    query: ["from": day, "to": day, "grain": "15m"])
                loaded = buckets.detail(for: metric, day: day, zone: history.zone)
            }
            if !Task.isCancelled, currentDay?.localDate == day { detail = loaded }
        } catch {
            if !Task.isCancelled { detailProblem = error.shown }
        }
    }
}

/// Calm 4-way `Day · Week · Month · Year` segmented switcher shared by `MetricDetailView` and `SignalMetricDetailView`.
struct PeriodSegmentedPicker: View {
    @Binding var selection: HealthPeriod
    let theme: Theme
    @Environment(\.colorScheme) private var colorScheme

    private var trackColor: Color {
        colorScheme == .dark ? Color.white.opacity(0.08) : Color.black.opacity(0.055)
    }

    var body: some View {
        HStack(spacing: 3) {
            ForEach(HealthPeriod.allCases) { period in
                let active = selection == period
                Button {
                    withAnimation(.snappy(duration: 0.2)) {
                        selection = period
                    }
                } label: {
                    Text(period.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(active ? theme.ink : theme.muted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .background {
                            if active {
                                RoundedRectangle(cornerRadius: 9)
                                    .fill(theme.card)
                                    .shadow(color: .black.opacity(colorScheme == .dark ? 0.22 : 0.08), radius: 2, y: 1)
                            }
                        }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(trackColor, in: .rect(cornerRadius: 12))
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

// MARK: - Multi-Device Sources Directory Sheet

/// Lists every synced source/connection and nested producer devices/apps contributing
/// to Signals, with direct filtered jump links and a vendor-neutral link to
/// `This iPhone` Apple Health sync controls.
struct DeviceSourcesSheet: View {
    let shell: Shell
    let health: HealthSync?
    let onSelectMetric: (_ metric: String, _ sourceId: String?, _ producerId: String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme

    private var theme: Theme { shell.theme }
    private var person: String { shell.pairing.person.id }
    private var sources: [DeviceOverviewSource] { shell.device?.overview.sources ?? [] }

    var body: some View {
        NavigationStack {
            List {
                if sources.isEmpty {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("No synced sources yet")
                                .font(.headline)
                                .foregroundStyle(theme.ink)
                            Text("Connect a device to sync health metrics and workouts into Signals.")
                                .font(.footnote)
                                .foregroundStyle(theme.muted)
                        }
                        .padding(.vertical, 6)
                    }
                } else {
                    ForEach(sources) { src in
                        Section {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(src.name)
                                            .font(.headline)
                                            .foregroundStyle(theme.ink)
                                        Text([
                                            SignalCatalogItem.formatSystem(src.system),
                                            src.reportingZone,
                                        ].compactMap { $0 }.joined(separator: " · "))
                                            .font(.caption)
                                            .foregroundStyle(theme.muted)
                                    }
                                    Spacer(minLength: 8)
                                    Text(Words.plural(src.metrics.count, "signal", "signals"))
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(theme.muted)
                                }

                                HStack(spacing: 14) {
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text("Last sync")
                                            .font(.caption2)
                                            .foregroundStyle(theme.muted)
                                        Text(formatInstant(src.lastSyncAt))
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(theme.ink)
                                    }
                                    if let latest = src.latestReadingAt {
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text("Latest data")
                                                .font(.caption2)
                                                .foregroundStyle(theme.muted)
                                            Text(formatInstant(latest))
                                                .font(.caption.weight(.medium))
                                                .foregroundStyle(theme.ink)
                                        }
                                    }
                                }

                                if !src.metrics.isEmpty {
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        HStack(spacing: 6) {
                                            ForEach(src.metrics, id: \.self) { mKey in
                                                let item = SignalCatalogItem.byKey(mKey)
                                                Button {
                                                    dismiss()
                                                    onSelectMetric(mKey, src.id, nil)
                                                } label: {
                                                    Text(item?.shortTitle ?? mKey)
                                                        .font(.caption.weight(.semibold))
                                                        .foregroundStyle(theme.accentInk)
                                                        .padding(.horizontal, 9)
                                                        .padding(.vertical, 5)
                                                        .background(theme.accentSoft, in: .capsule)
                                                }
                                                .buttonStyle(.plain)
                                            }
                                        }
                                    }
                                }
                            }
                            .padding(.vertical, 4)

                            ForEach(src.producers) { prod in
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(prod.name)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(theme.ink)
                                        Spacer()
                                        if let latest = prod.latestAt {
                                            Text(formatInstant(latest))
                                                .font(.caption2)
                                                .foregroundStyle(theme.muted)
                                        }
                                    }
                                    if !prod.metrics.isEmpty {
                                        ScrollView(.horizontal, showsIndicators: false) {
                                            HStack(spacing: 6) {
                                                ForEach(prod.metrics, id: \.self) { mKey in
                                                    let item = SignalCatalogItem.byKey(mKey)
                                                    Button {
                                                        dismiss()
                                                        onSelectMetric(mKey, src.id, prod.id)
                                                    } label: {
                                                        Text(item?.shortTitle ?? mKey)
                                                            .font(.caption2.weight(.semibold))
                                                            .foregroundStyle(theme.ink)
                                                            .padding(.horizontal, 8)
                                                            .padding(.vertical, 4)
                                                            .background(theme.card, in: .capsule)
                                                            .overlay {
                                                                Capsule().strokeBorder(theme.hairline, lineWidth: 0.75)
                                                            }
                                                    }
                                                    .buttonStyle(.plain)
                                                }
                                            }
                                        }
                                    }
                                }
                                .padding(.vertical, 2)
                            }
                        } header: {
                            Text("Connection")
                        }
                    }
                }

                if let health {
                    Section("This iPhone") {
                        Button {
                            dismiss()
                            Task { await shell.go(Navigator.healthPath(person)) }
                        } label: {
                            HStack(spacing: 12) {
                                IconBadge(symbol: "heart.fill", tint: .pink, size: 30)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Apple Health on this iPhone")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(theme.ink)
                                    Text(health.connected
                                         ? (health.compactStatusText.isEmpty ? "Connected" : health.compactStatusText)
                                         : "Not connected")
                                        .font(.caption)
                                        .foregroundStyle(theme.muted)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .fontWeight(.semibold)
                }
            }
        }
        .themed(theme)
    }

    private func formatInstant(_ iso: String) -> String {
        if let date = Words.instant(iso) {
            return date.formatted(date: .abbreviated, time: .shortened)
        }
        return iso
    }
}

// MARK: - Universal Native Signal Detail View (All 24 Metrics + Workouts)

/// Tracks a signal detail query's displayed payload, pagination cursor, and errors
/// against a query identity and monotonic request generation so filter switches,
/// period changes, refreshes, and in-flight page appends can never misattribute rows.
nonisolated struct SignalDetailQueryState: Equatable, Sendable {
    struct AppendToken: Equatable, Sendable {
        let generation: Int
        let cursor: String
    }

    var queryKey = ""
    var generation = 0
    var detail: DeviceDetailPayload?
    var readings: [DeviceReadingItem] = []
    var workouts: [DeviceWorkoutItem] = []
    var nextCursor: String?
    var loading = true
    var loadingMore = false
    var problem: String?
    var appendProblem: String?

    /// Starts a first-page load (on query change or pull-to-refresh).
    /// Clears incompatible rows/detail/cursor immediately when `queryKey` changes.
    mutating func beginLoad(queryKey newKey: String) -> Int {
        generation &+= 1
        let sameQuery = (queryKey == newKey)
        queryKey = newKey
        loading = true
        loadingMore = false
        problem = nil
        appendProblem = nil
        if !sameQuery {
            detail = nil
            readings = []
            workouts = []
            nextCursor = nil
        }
        return generation
    }

    mutating func finishLoad(generation gen: Int, detail loaded: DeviceDetailPayload) {
        guard gen == generation else { return }
        detail = loaded
        readings = loaded.readings
        workouts = loaded.workouts
        nextCursor = loaded.next
        loading = false
        problem = nil
        appendProblem = nil
    }

    mutating func failLoad(generation gen: Int, message: String?) {
        guard gen == generation else { return }
        loading = false
        problem = message ?? "Can't reach Rufi"
    }

    mutating func cancelLoad(generation gen: Int) {
        guard gen == generation else { return }
        loading = false
    }

    /// Starts a next-page append if a cursor exists and no load/append is already running.
    mutating func beginAppend() -> AppendToken? {
        guard let cursor = nextCursor, !loadingMore, !loading else { return nil }
        loadingMore = true
        appendProblem = nil
        return AppendToken(generation: generation, cursor: cursor)
    }

    mutating func finishAppend(token: AppendToken, detail loaded: DeviceDetailPayload) {
        guard token.generation == generation, nextCursor == token.cursor else { return }
        readings.append(contentsOf: loaded.readings)
        workouts.append(contentsOf: loaded.workouts)
        nextCursor = loaded.next
        loadingMore = false
        appendProblem = nil
    }

    mutating func failAppend(token: AppendToken, message: String?) {
        guard token.generation == generation, nextCursor == token.cursor else { return }
        loadingMore = false
        appendProblem = message ?? "Can't reach Rufi"
    }

    mutating func cancelAppend(token: AppendToken) {
        guard token.generation == generation, nextCursor == token.cursor else { return }
        loadingMore = false
    }
}

/// Native detail screen backed by `GET /api/people/:personId/device-data/:metric`:
/// renders Day / Week / Month / Year views across all 24 synced metrics + Workouts
/// with 15-minute intraday buckets, sleep nights & stages, 12-month Year charts,
/// Average / Min / Max summary cards, paginated readings/sessions, and multi-source filters.
struct SignalMetricDetailView: View {
    let metricKey: String
    let shell: Shell
    let health: HealthSync?

    @Environment(\.colorScheme) private var colorScheme

    nonisolated struct YearSummaryStats: Equatable, Sendable {
        let recordedMonths: Int
        let totalCount: Int
        let measuredCount: Int
        let totalSum: Double?
        let average: Double?
        let average2: Double?
        let min: Double?
        let max: Double?
    }

    nonisolated struct PeriodSpec: Equatable, Sendable {
        let from: String
        let to: String
        let grain: String?
        let year: Int?
    }

    private struct FilterChoice: Identifiable, Equatable {
        let id: String
        let label: String
    }

    @State private var period: HealthPeriod
    @State private var chosenAnchor: String?
    @State private var selectedSourceId: String?
    @State private var selectedProducerId: String?
    @State private var selectedYearSlotIndex: Int?
    @State private var queryState = SignalDetailQueryState()
    @State private var pageTask: Task<Void, Never>?
    @State private var sourcesSheetOpen = false

    init(
        metricKey: String,
        initialSourceId: String? = nil,
        initialProducerId: String? = nil,
        shell: Shell,
        health: HealthSync?
    ) {
        self.metricKey = metricKey
        self.shell = shell
        self.health = health
        let item = SignalCatalogItem.byKey(metricKey)
        let isEventList = item?.kind == "reading" || item?.kind == "workout"
        _period = State(initialValue: isEventList ? .year : .week)
        _chosenAnchor = State(initialValue: nil)
        _selectedSourceId = State(initialValue: initialSourceId)
        _selectedProducerId = State(initialValue: initialProducerId)
    }

    private var theme: Theme { shell.theme }
    private var entry: SignalCatalogItem? { SignalCatalogItem.byKey(metricKey) }
    private var overview: DeviceOverviewPayload? { shell.device?.overview }
    private var todayStr: String {
        overview?.today ?? HealthDates.localDate(of: .now, in: .current)
    }
    private var metricColor: Color {
        entry?.tintColor(dark: colorScheme == .dark) ?? theme.accent
    }

    private var isSeries: Bool {
        entry?.kind == "summary" || entry?.kind == "sleep"
    }

    /// Tracks the overview's reporting-zone today until the user explicitly chooses another date.
    private var effectiveAnchor: String {
        guard let chosenAnchor else { return todayStr }
        return chosenAnchor <= todayStr ? chosenAnchor : todayStr
    }

    private var periodSpec: PeriodSpec {
        Self.periodBounds(
            period: period,
            anchor: effectiveAnchor,
            supports15m: entry?.supports15m == true
        )
    }

    private var is15mDay: Bool {
        period == .day && entry?.supports15m == true
    }

    private var atLatestPeriod: Bool {
        Self.isAtLatestPeriod(period: period, anchor: effectiveAnchor, today: todayStr)
    }

    private var sourceNames: [String: String] {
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

    private var filterModeAndChoices: (isProducer: Bool, choices: [FilterChoice]) {
        guard let entry else { return (false, []) }
        let sources = overview?.sources ?? []
        let scopedSources = selectedSourceId.map { id in sources.filter { $0.id == id } } ?? sources
        if entry.kind != "summary" {
            var producers: [String: String] = [:]
            for s in scopedSources {
                for p in s.producers where p.metrics.contains(entry.key) {
                    producers[p.id] = p.name
                }
            }
            if let selectedProducerId, producers[selectedProducerId] == nil {
                producers[selectedProducerId] = producerNames[selectedProducerId] ?? selectedProducerId
            }
            if producers.count > 1 || selectedProducerId != nil {
                let list = producers.sorted { $0.value < $1.value }.map { FilterChoice(id: $0.key, label: $0.value) }
                return (true, list)
            }
        }
        var matchingSources = sources.filter { $0.metrics.contains(entry.key) }
            .map { FilterChoice(id: $0.id, label: $0.name) }
        if let selectedSourceId, !matchingSources.contains(where: { $0.id == selectedSourceId }) {
            matchingSources.append(FilterChoice(id: selectedSourceId, label: sourceNames[selectedSourceId] ?? selectedSourceId))
        }
        if matchingSources.count > 1 || selectedSourceId != nil {
            return (false, matchingSources)
        }
        return (false, [])
    }

    private var showSourcesButton: Bool {
        (overview?.sources.count ?? 0) > 1
            || (queryState.detail?.coverage.count ?? 0) > 1
            || selectedSourceId != nil
            || selectedProducerId != nil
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
                    if !filterModeAndChoices.choices.isEmpty || selectedSourceId != nil || selectedProducerId != nil {
                        filterPillsBar
                    }

                    PeriodSegmentedPicker(selection: $period, theme: theme)
                        .sensoryFeedback(.selection, trigger: period)

                    periodNavigator

                    if queryState.loading && queryState.detail == nil {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 48)
                    } else if queryState.detail == nil && (shell.away || queryState.problem != nil) {
                        Waiting(shell: shell, problem: queryState.problem)
                            .frame(height: 180)
                    } else if let detail = queryState.detail {
                        if let problem = queryState.problem {
                            inlineProblemBanner(problem) {
                                Task { await loadFirstPage() }
                            }
                        }

                        if period == .year {
                            yearContent(entry: entry, detail: detail)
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
                if showSourcesButton {
                    Button {
                        sourcesSheetOpen = true
                    } label: {
                        Image(systemName: "square.stack.3d.up")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.ink)
                    }
                    .accessibilityLabel("Sources")
                }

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
        .sheet(isPresented: $sourcesSheetOpen) {
            DeviceSourcesSheet(shell: shell, health: health) { nextMetric, srcId, prodId in
                if nextMetric == metricKey {
                    selectedSourceId = srcId
                    selectedProducerId = prodId
                } else {
                    Task {
                        await shell.go(
                            Navigator.signalPath(
                                shell.pairing.person.id,
                                metric: nextMetric,
                                source: srcId,
                                producer: prodId
                            )
                        )
                    }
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

    // MARK: - Filter Pills & Period Controls

    private var filterPillsBar: some View {
        let info = filterModeAndChoices
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
                let allActive = selectedSourceId == nil && selectedProducerId == nil
                filterPill("All sources", active: allActive) {
                    selectedSourceId = nil
                    selectedProducerId = nil
                }
                if let srcId = selectedSourceId, info.isProducer {
                    Button {
                        selectedSourceId = nil
                    } label: {
                        HStack(spacing: 4) {
                            Text(sourceNames[srcId] ?? srcId)
                            Image(systemName: "xmark")
                                .font(.caption2.weight(.bold))
                        }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.onAccent)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(theme.accent, in: .capsule)
                    }
                    .buttonStyle(.plain)
                }
                ForEach(info.choices) { choice in
                    let active = info.isProducer
                        ? selectedProducerId == choice.id
                        : selectedSourceId == choice.id
                    filterPill(choice.label, active: active) {
                        if info.isProducer {
                            // Preserve active connection scope when drilling into a producer.
                            selectedProducerId = active ? nil : choice.id
                        } else {
                            selectedSourceId = active ? nil : choice.id
                            selectedProducerId = nil
                        }
                    }
                }
            }
        }
    }

    private func filterPill(_ title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(active ? theme.onAccent : theme.ink)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(active ? theme.accent : theme.card, in: .capsule)
                .overlay {
                    Capsule().strokeBorder(active ? Color.clear : theme.hairline, lineWidth: 0.75)
                }
        }
        .buttonStyle(.plain)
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

    // MARK: - Year Content (12 Monthly Buckets + Average / Min / Max)

    @ViewBuilder
    private func yearContent(entry: SignalCatalogItem, detail: DeviceDetailPayload) -> some View {
        let months = detail.monthly
        let stats = Self.summarizeYearMonths(months)
        let yearNum = periodSpec.year ?? Int(effectiveAnchor.prefix(4)) ?? 2026
        let isWorkout = entry.kind == "workout"
        let isSleep = entry.kind == "sleep"
        let isEventOnly = entry.kind == "reading" && stats.average == nil && stats.totalCount > 0

        if stats.totalCount == 0 {
            emptyState("No \(entry.title.lowercased()) readings in \(yearNum).")
        } else {
            let slots = Self.buildYearChartSlots(
                months: months,
                isWorkout: isWorkout,
                isSleep: isSleep,
                isEventOnly: isEventOnly
            )
            let selectedBucket: DeviceMonthBucketItem? = selectedYearSlotIndex.flatMap { idx in
                months.indices.contains(idx) ? months[idx] : nil
            }
            let headlineTitle: String = {
                if let bucket = selectedBucket {
                    return Self.formatMonthLong(bucket.month).uppercased()
                }
                if isWorkout { return "TOTAL ACTIVE TIME · \(yearNum)" }
                if isEventOnly { return "TOTAL EVENTS · \(yearNum)" }
                if isSleep { return "AVERAGE MAIN SLEEP · \(yearNum)" }
                return entry.usesLineChart ? "YEARLY AVERAGE · \(yearNum)" : "DAILY AVERAGE · \(yearNum)"
            }()
            let headlineValue: String = {
                if let bucket = selectedBucket {
                    guard bucket.count > 0 else { return "–" }
                    if isWorkout { return SignalCatalogItem.formatActiveMinutes(bucket.sum ?? 0) }
                    if isEventOnly { return Words.plural(bucket.count, "event", "events") }
                    return SignalCatalogItem.formatValue(key: entry.key, value: bucket.mean, value2: bucket.mean2)
                }
                if isWorkout { return SignalCatalogItem.formatActiveMinutes(stats.totalSum ?? 0) }
                if isEventOnly { return Words.plural(stats.totalCount, "event", "events") }
                return SignalCatalogItem.formatValue(key: entry.key, value: stats.average, value2: stats.average2)
            }()
            let summaryStats: [MetricStatItem] = {
                if isEventOnly {
                    let peak = months.map(\.count).max() ?? 0
                    return [
                        MetricStatItem(title: "Total", value: "\(stats.totalCount)"),
                        MetricStatItem(title: "Months", value: "\(stats.recordedMonths) of 12"),
                        MetricStatItem(title: "Peak month", value: "\(peak)"),
                    ]
                }
                if isWorkout {
                    return [
                        MetricStatItem(title: "Average", value: stats.average.map(SignalCatalogItem.formatActiveMinutes) ?? "–"),
                        MetricStatItem(title: "Min", value: stats.min.map(SignalCatalogItem.formatActiveMinutes) ?? "–"),
                        MetricStatItem(title: "Max", value: stats.max.map(SignalCatalogItem.formatActiveMinutes) ?? "–"),
                    ]
                }
                return [
                    MetricStatItem(title: "Average", value: SignalCatalogItem.formatValue(key: entry.key, value: stats.average, value2: stats.average2)),
                    MetricStatItem(title: "Min", value: SignalCatalogItem.formatValue(key: entry.key, value: stats.min)),
                    MetricStatItem(title: "Max", value: SignalCatalogItem.formatValue(key: entry.key, value: stats.max)),
                ]
            }()
            let recordedMonths = Array(months.filter { $0.count > 0 }.reversed())

            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(headlineTitle)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.muted)
                    Text(headlineValue)
                        .font(.system(size: 30, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                        .contentTransition(.numericText())
                    if let bucket = selectedBucket, bucket.count > 0 {
                        let unit = isWorkout ? "session" : (isSleep ? "night" : (entry.kind == "reading" ? "reading" : "day"))
                        let plural = isWorkout ? "sessions" : (isSleep ? "nights" : (entry.kind == "reading" ? "readings" : "days"))
                        Text(Words.plural(bucket.count, unit, plural))
                            .font(.caption)
                            .foregroundStyle(theme.muted)
                    }
                }

                seriesChart(
                    slots: slots,
                    usesLine: !isWorkout && !isEventOnly && entry.usesLineChart,
                    isYearMonthly: true,
                    selection: $selectedYearSlotIndex
                )
                .frame(height: 195)
                .padding(12)
                .background(theme.card, in: .rect(cornerRadius: 16))
                .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }

                statsCardsRow(summaryStats)

                if isSeries, !recordedMonths.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Monthly breakdown")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(theme.ink)
                            .padding(.bottom, 8)
                        ForEach(Array(recordedMonths.enumerated()), id: \.element.id) { idx, bucket in
                            if idx > 0 { Divider() }
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(Self.formatMonthLong(bucket.month))
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(theme.ink)
                                    let countLabel = isSleep
                                        ? Words.plural(bucket.count, "night", "nights")
                                        : Words.plural(bucket.count, "day", "days")
                                    let totalLabel = (!entry.usesLineChart && !isSleep && bucket.sum != nil)
                                        ? "Total \(SignalCatalogItem.formatValue(key: entry.key, value: bucket.sum))"
                                        : nil
                                    Text([countLabel, totalLabel].compactMap { $0 }.joined(separator: " · "))
                                        .font(.caption)
                                        .foregroundStyle(theme.muted)
                                }
                                Spacer()
                                Text(SignalCatalogItem.formatValue(key: entry.key, value: bucket.mean, value2: bucket.mean2))
                                    .font(.subheadline.weight(.bold).monospacedDigit())
                                    .foregroundStyle(theme.ink)
                            }
                            .padding(.vertical, 8)
                        }
                    }
                    .padding(14)
                    .background(theme.card, in: .rect(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
                }
            }
        }
    }

    private func statsCardsRow(_ items: [MetricStatItem]) -> some View {
        HStack(spacing: 8) {
            ForEach(items) { stat in
                VStack(alignment: .leading, spacing: 4) {
                    Text(stat.title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.muted)
                        .lineLimit(1)
                    Text(stat.value)
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 11)
                .background(theme.card, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
        }
    }

    // MARK: - Summary Content

    @ViewBuilder
    private func summaryContent(entry: SignalCatalogItem, detail: DeviceDetailPayload) -> some View {
        let items = detail.buckets
        if items.isEmpty {
            emptyState("No \(entry.title.lowercased()) readings for this period.")
        } else {
            let values = items.compactMap { $0.sum ?? $0.mean }.filter { $0.isFinite }
            let isSum = !entry.usesLineChart
            let sum = values.reduce(0, +)
            let finiteSum = (!values.isEmpty && sum.isFinite) ? sum : nil
            let total = isSum ? finiteSum : nil
            let avg = finiteSum.map { $0 / Double(values.count) }
            let headlineVal = (is15mDay && isSum) ? total : avg
            let slots = buildSummarySlots(items: items, reportingZone: detail.reportingZone)
            let repeated15mClocks: [String: Int] = is15mDay
                ? items.reduce(into: [:]) { counts, b in
                    counts[SignalCatalogItem.localClockTime(b.startedAt), default: 0] += 1
                }
                : [:]

            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(is15mDay ? "15-MINUTE BUCKETS" : (isSum ? "DAILY AVERAGE" : "PERIOD AVERAGE"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.muted)
                    Text(SignalCatalogItem.formatValue(key: entry.key, value: headlineVal))
                        .font(.system(size: 30, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                }

                seriesChart(slots: slots, usesLine: entry.usesLineChart, isYearMonthly: false)
                    .frame(height: 190)
                    .padding(12)
                    .background(theme.card, in: .rect(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }

                VStack(alignment: .leading, spacing: 0) {
                    Text(is15mDay ? "15-minute intervals" : "Daily breakdown")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(theme.ink)
                        .padding(.bottom, 8)
                    ForEach(Array(items.reversed().enumerated()), id: \.element.id) { idx, bucket in
                        if idx > 0 { Divider() }
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(summaryRowLabel(bucket: bucket, repeated15mClocks: repeated15mClocks))
                                    .font(.subheadline.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(theme.ink)
                                let meta = [
                                    sourceNames[bucket.sourceId],
                                    bucket.sampleCount.map { $0 > 0 ? Words.plural($0, "sample", "samples") : nil } ?? nil,
                                ].compactMap { $0 }.joined(separator: " · ")
                                if !meta.isEmpty {
                                    Text(meta)
                                        .font(.caption)
                                        .foregroundStyle(theme.muted)
                                }
                            }
                            Spacer()
                            Text(SignalCatalogItem.formatValue(key: entry.key, value: bucket.sum ?? bucket.mean))
                                .font(.subheadline.weight(.bold).monospacedDigit())
                                .foregroundStyle(theme.ink)
                        }
                        .padding(.vertical, 8)
                    }
                }
                .padding(14)
                .background(theme.card, in: .rect(cornerRadius: 16))
                .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
        }
    }

    private func summaryRowLabel(bucket: DeviceBucketItem, repeated15mClocks: [String: Int]) -> String {
        guard is15mDay else { return Words.printed(bucket.date) }
        let startClock = SignalCatalogItem.localClockTime(bucket.startedAt)
        let range = "\(startClock) – \(SignalCatalogItem.localClockTime(bucket.endedAt))"
        if (repeated15mClocks[startClock] ?? 0) > 1 {
            let offset = SignalCatalogItem.localUtcOffset(bucket.startedAt)
            return offset.isEmpty ? range : "\(range) \(offset)"
        }
        return range
    }

    private func buildSummarySlots(items: [DeviceBucketItem], reportingZone: String) -> [ChartSlot] {
        if is15mDay {
            return Self.build15mDaySlots(date: effectiveAnchor, zoneId: reportingZone, items: items)
        }
        let byDate = Dictionary(grouping: items, by: \.date).compactMapValues(\.first)
        var slots: [ChartSlot] = []
        var cursor = periodSpec.from
        var idx = 0
        while cursor <= periodSpec.to && idx < 400 {
            let val = byDate[cursor].flatMap { $0.sum ?? $0.mean }
            slots.append(ChartSlot(
                id: cursor,
                index: idx,
                label: String(cursor.suffix(2)),
                detailLabel: Words.printed(cursor),
                value: val
            ))
            cursor = Self.shiftLocalDate(cursor, by: 1)
            idx += 1
        }
        return slots
    }

    /// Builds an elapsed-time 15-minute slot grid across a local day in `zoneId`
    /// (92 slots on spring-forward, 96 normally, 100 on fall-back) so sparse data
    /// leaves gaps and repeated DST clock labels stay disambiguated.
    nonisolated static func build15mDaySlots(date: String, zoneId: String, items: [DeviceBucketItem]) -> [ChartSlot] {
        let zone = TimeZone(identifier: zoneId) ?? .current
        let cal = HealthDates.gregorian(in: zone)
        guard let dayStart = HealthDates.startOfLocalDate(date, in: zone),
              let nextDayRaw = cal.date(byAdding: .day, value: 1, to: dayStart)
        else {
            return items.enumerated().map { idx, b in
                ChartSlot(
                    id: b.id,
                    index: idx,
                    label: SignalCatalogItem.localClockTime(b.startedAt),
                    detailLabel: SignalCatalogItem.localClockTime(b.startedAt),
                    value: b.sum ?? b.mean
                )
            }
        }
        let dayEnd = cal.startOfDay(for: nextDayRaw)
        let stepSeconds: TimeInterval = 15 * 60
        let totalSlots = Int((dayEnd.timeIntervalSince(dayStart) / stepSeconds).rounded())
        guard totalSlots > 0, totalSlots <= 110 else {
            return items.enumerated().map { idx, b in
                ChartSlot(
                    id: b.id,
                    index: idx,
                    label: SignalCatalogItem.localClockTime(b.startedAt),
                    detailLabel: SignalCatalogItem.localClockTime(b.startedAt),
                    value: b.sum ?? b.mean
                )
            }
        }

        var bySlot: [Int: DeviceBucketItem] = [:]
        for b in items {
            guard let instant = Words.instant(b.startedAt) else { continue }
            let idx = Int((instant.timeIntervalSince(dayStart) / stepSeconds).rounded())
            if idx >= 0, idx < totalSlots {
                bySlot[idx] = b
            }
        }

        var seenClocks: Set<String> = []
        var slots: [ChartSlot] = []
        slots.reserveCapacity(totalSlots)
        for idx in 0..<totalSlots {
            let slotDate = dayStart.addingTimeInterval(Double(idx) * stepSeconds)
            let bucket = bySlot[idx]
            let clock: String
            if let bucket {
                clock = SignalCatalogItem.localClockTime(bucket.startedAt)
            } else {
                let comps = cal.dateComponents([.hour, .minute], from: slotDate)
                clock = String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
            }
            let offset = bucket.map { SignalCatalogItem.localUtcOffset($0.startedAt) } ?? ""
            let label: String
            if seenClocks.contains(clock) {
                label = offset.isEmpty ? "\(clock) (2)" : "\(clock) \(offset)"
            } else {
                label = clock
            }
            seenClocks.insert(clock)
            slots.append(ChartSlot(
                id: bucket?.id ?? "\(date)#\(idx)",
                index: idx,
                label: label,
                detailLabel: label,
                value: bucket.flatMap { $0.sum ?? $0.mean }
            ))
        }
        return slots
    }

    /// Maximum finite magnitude safely plotted in Swift Charts without overflowing padding or ticks.
    nonisolated static let maxPlottableMagnitude: Double = 1e12

    nonisolated static func isPlottableValue(_ value: Double) -> Bool {
        value.isFinite && abs(value) < maxPlottableMagnitude
    }

    /// Computes a finite, strictly ordered (`lower < upper`) Y-axis domain for Swift Charts,
    /// handling negative values (e.g. wrist temperature `-10`), empty inputs, NaN, and extreme magnitudes.
    nonisolated static func safeYAxisDomain(
        values: [Double],
        usesLine: Bool,
        minSpan: Double = 4,
        linePad: Double = 2
    ) -> ClosedRange<Double> {
        let valid = values.filter(isPlottableValue)
        guard let lo = valid.min(), let hi = valid.max() else {
            return 0...10
        }
        if usesLine {
            let span = hi - lo
            let pad = max(linePad, span.isFinite ? span * 0.12 : linePad)
            let lower = lo >= 0 ? max(0, floor(lo - pad)) : floor(lo - pad)
            let upper = ceil(max(hi + pad, lower + max(minSpan, 1)))
            guard lower.isFinite, upper.isFinite, lower < upper else {
                return 0...10
            }
            return lower...upper
        }
        let lower = lo < 0 ? floor(lo * 1.15) : 0
        let upper = max(lower + 1, hi > 0 ? hi * 1.15 : 0)
        guard lower.isFinite, upper.isFinite, lower < upper else {
            return 0...10
        }
        return lower...upper
    }

    /// Computes weighted year Average / Min / Max and totals across 12 monthly buckets.
    nonisolated static func summarizeYearMonths(_ months: [DeviceMonthBucketItem]) -> YearSummaryStats {
        var recordedMonths = 0
        var totalCount = 0
        var sumAcc = 0.0
        var hasSum = false
        var weightedMeanSum = 0.0
        var weightedMeanCount = 0
        var weightedMean2Sum = 0.0
        var weightedMean2Count = 0
        var minVal: Double?
        var maxVal: Double?

        for bucket in months {
            guard bucket.count > 0 else { continue }
            recordedMonths += 1
            totalCount += bucket.count
            if let sum = bucket.sum, sum.isFinite {
                hasSum = true
                sumAcc += sum
            }
            if let mean = bucket.mean, mean.isFinite {
                let weight = bucket.valueCount ?? bucket.count
                if weight > 0 {
                    weightedMeanSum += mean * Double(weight)
                    weightedMeanCount += weight
                }
            }
            if let mean2 = bucket.mean2, mean2.isFinite {
                let weight2 = bucket.value2Count ?? bucket.count
                if weight2 > 0 {
                    weightedMean2Sum += mean2 * Double(weight2)
                    weightedMean2Count += weight2
                }
            }
            if let lo = bucket.min, lo.isFinite {
                minVal = minVal.map { Swift.min($0, lo) } ?? lo
            }
            if let hi = bucket.max, hi.isFinite {
                maxVal = maxVal.map { Swift.max($0, hi) } ?? hi
            }
        }

        return YearSummaryStats(
            recordedMonths: recordedMonths,
            totalCount: totalCount,
            measuredCount: weightedMeanCount,
            totalSum: hasSum ? sumAcc : nil,
            average: weightedMeanCount > 0 ? weightedMeanSum / Double(weightedMeanCount) : nil,
            average2: weightedMean2Count > 0 ? weightedMean2Sum / Double(weightedMean2Count) : nil,
            min: minVal,
            max: maxVal
        )
    }

    /// Builds 12 monthly slots (`J F M A M J J A S O N D`) from server monthly buckets.
    nonisolated static func buildYearChartSlots(
        months: [DeviceMonthBucketItem],
        isWorkout: Bool,
        isSleep: Bool,
        isEventOnly: Bool
    ) -> [ChartSlot] {
        months.enumerated().map { idx, bucket in
            let monthNum = idx + 1
            let value: Double?
            if bucket.count <= 0 {
                value = nil
            } else if isWorkout {
                value = bucket.sum
            } else if isEventOnly {
                value = Double(bucket.count)
            } else if isSleep {
                value = bucket.mean.map { $0 / 60.0 }
            } else {
                value = bucket.mean
            }
            return ChartSlot(
                id: bucket.month,
                index: idx,
                label: HealthHistory.monthInitial(monthNum),
                detailLabel: Self.formatMonthLong(bucket.month),
                value: value
            )
        }
    }

    /// Resolves query bounds and grain for `Day | Week | Month | Year`.
    nonisolated static func periodBounds(
        period: HealthPeriod,
        anchor: String,
        supports15m: Bool
    ) -> PeriodSpec {
        switch period {
        case .year:
            let year = Int(anchor.prefix(4)) ?? 2026
            return PeriodSpec(from: "\(year)-01-01", to: "\(year)-12-31", grain: nil, year: year)
        case .month:
            let ym = String(anchor.prefix(7))
            return PeriodSpec(from: "\(ym)-01", to: lastDayOfMonth(ym), grain: "day", year: nil)
        case .day:
            return PeriodSpec(from: anchor, to: anchor, grain: supports15m ? "15m" : "day", year: nil)
        case .week:
            return PeriodSpec(from: shiftLocalDate(anchor, by: -6), to: anchor, grain: "day", year: nil)
        }
    }

    nonisolated static func stepPeriodAnchor(
        period: HealthPeriod,
        anchor: String,
        today: String,
        direction: Int
    ) -> String? {
        switch period {
        case .year:
            let currentYear = Int(today.prefix(4)) ?? 2026
            let anchorYear = Int(anchor.prefix(4)) ?? currentYear
            let nextYear = anchorYear + direction
            if nextYear >= currentYear { return nil }
            return "\(max(1970, nextYear))-01-01"
        case .month:
            let currentYm = String(today.prefix(7))
            let utc = TimeZone(secondsFromGMT: 0) ?? .current
            let ym = String(anchor.prefix(7))
            guard let start = HealthDates.startOfLocalDate("\(ym)-01", in: utc),
                  let shifted = HealthDates.gregorian(in: utc).date(byAdding: .month, value: direction, to: start)
            else { return nil }
            let nextIso = HealthDates.localDate(of: shifted, in: utc)
            let nextYm = String(nextIso.prefix(7))
            return nextYm >= currentYm ? nil : "\(nextYm)-01"
        case .day, .week:
            let delta = period == .day ? 1 : 7
            let next = shiftLocalDate(anchor, by: direction * delta)
            return next >= today ? nil : next
        }
    }

    nonisolated static func isAtLatestPeriod(period: HealthPeriod, anchor: String, today: String) -> Bool {
        switch period {
        case .year:
            return String(anchor.prefix(4)) >= String(today.prefix(4))
        case .month:
            return String(anchor.prefix(7)) >= String(today.prefix(7))
        case .day, .week:
            return anchor >= today
        }
    }

    private nonisolated static func lastDayOfMonth(_ ym: String) -> String {
        let utc = TimeZone(secondsFromGMT: 0) ?? .current
        let cal = HealthDates.gregorian(in: utc)
        guard let first = HealthDates.startOfLocalDate("\(ym)-01", in: utc),
              let range = cal.range(of: .day, in: .month, for: first)
        else { return "\(ym)-28" }
        return String(format: "%@-%02d", ym, range.count)
    }

    private nonisolated static func formatMonthLong(_ ym: String) -> String {
        let parts = ym.split(separator: "-")
        if parts.count >= 2, let year = Int(parts[0]), let month = Int(parts[1]) {
            return "\(HealthHistory.monthFullName(month)) \(year)"
        }
        return ym
    }

    @ViewBuilder
    private func seriesChart(
        slots: [ChartSlot],
        usesLine: Bool,
        isYearMonthly: Bool,
        selection: Binding<Int?>? = nil
    ) -> some View {
        let points = ChartSlot.points(in: slots).filter { Self.isPlottableValue($0.value) }
        let values = points.map(\.value)
        let yDomain = Self.safeYAxisDomain(values: values, usesLine: usesLine)
        let ticks = MetricDetailView.xAxisTickIndices(
            slotCount: slots.count,
            isDayHourly: is15mDay,
            isYearMonthly: isYearMonthly
        )
        let selectedIdx = selection?.wrappedValue

        let chart = Chart {
            if usesLine {
                ForEach(points, id: \.slot.id) { item in
                    LineMark(
                        x: .value("Slot", item.slot.index),
                        y: .value("Value", item.value),
                        series: .value("Run", item.run)
                    )
                    .interpolationMethod(points.count >= 3 ? .catmullRom : .linear)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(metricColor)

                    PointMark(
                        x: .value("Slot", item.slot.index),
                        y: .value("Value", item.value)
                    )
                    .symbolSize(selectedIdx == item.slot.index ? 64 : 30)
                    .foregroundStyle(metricColor)
                }
            } else {
                ForEach(points, id: \.slot.id) { item in
                    let isSelected = selectedIdx == item.slot.index
                    let opacity: Double = selectedIdx == nil ? 0.88 : (isSelected ? 1.0 : 0.34)
                    BarMark(
                        x: .value("Slot", item.slot.index),
                        y: .value("Value", item.value),
                        width: MetricDetailView.barMarkWidth(slotCount: slots.count)
                    )
                    .cornerRadius(MetricDetailView.barMarkCornerRadius(slotCount: slots.count))
                    .foregroundStyle(metricColor.opacity(opacity))
                }
            }

            if let selectedIdx {
                RuleMark(x: .value("Selected", selectedIdx))
                    .lineStyle(StrokeStyle(lineWidth: 1.25, dash: [4, 3]))
                    .foregroundStyle(theme.muted.opacity(0.5))
            }
        }
        .chartXScale(domain: -0.5...(Double(max(1, slots.count)) - 0.5))
        .chartYScale(domain: yDomain)
        .chartXAxis {
            AxisMarks(values: ticks) { value in
                if let idx = value.as(Int.self), let slot = slots.first(where: { $0.index == idx }) {
                    AxisValueLabel {
                        Text(slot.label)
                            .font(.caption2.weight(selectedIdx == idx ? .bold : .medium))
                            .foregroundStyle(selectedIdx == idx ? metricColor : theme.muted)
                    }
                }
            }
        }

        if let selection {
            chart
                .chartXSelection(value: selection)
                .sensoryFeedback(.selection, trigger: selection.wrappedValue)
        } else {
            chart
        }
    }

    // MARK: - Sleep Content

    @ViewBuilder
    private func sleepContent(detail: DeviceDetailPayload) -> some View {
        let nights = detail.nights
        if nights.isEmpty {
            emptyState("No sleep sessions for this period.")
        } else {
            let mainValues = nights.map(\.mainMin).filter { $0.isFinite }
            let mainSum = mainValues.reduce(0, +)
            let avgMain: Double? = (!mainValues.isEmpty && mainSum.isFinite) ? mainSum / Double(mainValues.count) : nil
            let byDate = Dictionary(grouping: nights, by: \.date).compactMapValues(\.first)
            let slots: [ChartSlot] = {
                var list: [ChartSlot] = []
                var cursor = periodSpec.from
                var idx = 0
                while cursor <= periodSpec.to && idx < 400 {
                    list.append(ChartSlot(
                        id: cursor,
                        index: idx,
                        label: String(cursor.suffix(2)),
                        detailLabel: Words.printed(cursor),
                        value: byDate[cursor].map { $0.mainMin / 60.0 }
                    ))
                    cursor = Self.shiftLocalDate(cursor, by: 1)
                    idx += 1
                }
                return list
            }()

            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(period == .day ? "MAIN SLEEP" : "AVERAGE MAIN SLEEP")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.muted)
                    Text(SignalCatalogItem.formatValue(key: "sleep", value: avgMain))
                        .font(.system(size: 30, weight: .bold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                }

                if slots.count > 1 {
                    seriesChart(slots: slots, usesLine: false, isYearMonthly: false)
                        .frame(height: 180)
                        .padding(12)
                        .background(theme.card, in: .rect(cornerRadius: 16))
                        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
                }

                ForEach(nights.reversed()) { night in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(Words.printed(night.date))
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(theme.ink)
                            Spacer()
                            Text(SignalCatalogItem.formatValue(key: "sleep", value: night.mainMin))
                                .font(.subheadline.weight(.bold).monospacedDigit())
                                .foregroundStyle(theme.ink)
                            if night.napMin > 0, let napMins = SignalCatalogItem.safeRoundedInt(night.napMin) {
                                Text("+\(napMins)m nap")
                                    .font(.caption)
                                    .foregroundStyle(theme.muted)
                            }
                        }

                        ForEach(night.episodes) { ep in
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text("\(ep.kind == "main" ? "Main sleep" : "Nap") · \(SignalCatalogItem.localClockTime(ep.startedAt))–\(SignalCatalogItem.localClockTime(ep.endedAt))")
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(theme.ink)
                                    Spacer()
                                    Text(SignalCatalogItem.formatValue(key: "sleep", value: ep.asleepMin))
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(theme.ink)
                                }
                                let stages: [String] = [
                                    ep.deepMin.flatMap { $0 > 0 ? "Deep \(SignalCatalogItem.formatValue(key: "sleep", value: $0))" : nil },
                                    ep.coreMin.flatMap { $0 > 0 ? "Core \(SignalCatalogItem.formatValue(key: "sleep", value: $0))" : nil },
                                    ep.remMin.flatMap { $0 > 0 ? "REM \(SignalCatalogItem.formatValue(key: "sleep", value: $0))" : nil },
                                    ep.awakeMin > 0 ? "Awake \(SignalCatalogItem.formatValue(key: "sleep", value: ep.awakeMin))" : nil,
                                ].compactMap { $0 }
                                Text(stages.isEmpty ? ep.producer : "\(stages.joined(separator: " · ")) · \(ep.producer)")
                                    .font(.caption2)
                                    .foregroundStyle(theme.muted)
                            }
                            .padding(10)
                            .background(theme.canvas, in: .rect(cornerRadius: 10))
                        }
                    }
                    .padding(14)
                    .background(theme.card, in: .rect(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
                }
            }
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
                    Text("Readings")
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
                    ].compactMap { $0 }.joined(separator: " · ")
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
                            Text(origin)
                                .font(.caption)
                                .foregroundStyle(theme.muted)
                        }
                        Spacer(minLength: 8)
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(Words.printed(SignalCatalogItem.localDatePart(item.startedAt)))
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(theme.ink)
                            Text(offset.isEmpty ? clock : "\(clock) \(offset)")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(theme.muted)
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
                    Text("Sessions")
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

    private func emptyState(_ text: String) -> some View {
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
        var params: [String: String] = [:]
        if let year = periodSpec.year {
            params["year"] = "\(year)"
        } else {
            params["from"] = periodSpec.from
            params["to"] = periodSpec.to
            if entry?.kind == "summary", let grain = periodSpec.grain {
                params["grain"] = grain
            }
        }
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
        do throws(Door.Problem) {
            let loaded: DeviceDetailPayload = try await shell.read(
                "device-data/\(metricKey)",
                query: queryParams()
            )
            if Task.isCancelled {
                queryState.cancelLoad(generation: gen)
                return
            }
            queryState.finishLoad(generation: gen, detail: loaded)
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

    private nonisolated static func shiftLocalDate(_ iso: String, by days: Int) -> String {
        let utc = TimeZone(secondsFromGMT: 0) ?? .current
        guard let start = HealthDates.startOfLocalDate(iso, in: utc),
              let shifted = HealthDates.gregorian(in: utc).date(byAdding: .day, value: days, to: start)
        else { return iso }
        return HealthDates.localDate(of: shifted, in: utc)
    }
}
