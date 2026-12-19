import Charts
import SwiftUI

/// Native Swift Charts drill-down for a Living Today health metric (Sleep, Resting HR,
/// Steps, or Active Energy) across Day, Week, and Month views with live touch scrubbing.
struct MetricDetailView: View {
    let metric: HealthBentoMetric
    private var history: HealthHistory { shell.charts.history }
    let health: HealthSync?
    let shell: Shell

    @Environment(\.colorScheme) private var colorScheme

    @State private var grain: HealthPeriod
    @State private var dayIndex: Int
    @State private var weekIndex: Int
    @State private var monthIndex: Int
    @State private var selectedSlotIndex: Int?
    @State private var selectedSleepDate: Date?
    @State private var detail: DayIntradayData?
    @State private var detailProblem: String?
    @State private var loadingIntraday = false
    @State private var stepHaptic = 0

    private var theme: Theme { shell.theme }
    private var metricColor: Color { metric.color(dark: colorScheme == .dark) }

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
        let history = shell.charts.history
        self.health = health
        self.shell = shell

        let resolvedDay = history.days.firstIndex(where: { $0.localDate == initialDayLocalDate })
            ?? max(0, history.days.count - 1)
        let resolvedWeek = history.weeks.firstIndex(where: { $0.id == initialWeekId })
            ?? max(0, history.weeks.count - 1)
        let resolvedMonth = history.months.firstIndex(where: { $0.id == initialMonthId })
            ?? max(0, history.months.count - 1)

        _grain = State(initialValue: initialGrain)
        _dayIndex = State(initialValue: resolvedDay)
        _weekIndex = State(initialValue: resolvedWeek)
        _monthIndex = State(initialValue: resolvedMonth)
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
        }
    }

    private var canStepForward: Bool {
        switch grain {
        case .day: dayIndex < history.days.count - 1
        case .week: weekIndex < history.weeks.count - 1
        case .month: monthIndex < history.months.count - 1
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
        }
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
        }
    }

    private var askRufiPrompt: String {
        let rangeForPrompt: String = switch grain {
        case .day:
            currentDay.map { HealthHistory.formatDayMonth($0.date, zone: history.zone) } ?? periodLabel
        case .week, .month:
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
        .task(id: grain == .day ? currentDay?.localDate : nil) { await loadDetail() }
        .onChange(of: health?.lastSyncAt) { _, _ in Task { await refresh() } }
        .onChange(of: shell.fresh) { _, _ in Task { await refresh() } }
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
            if grain == .day && loadingIntraday && !hasPlottableData {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .frame(height: 210)
            } else if grain == .day && !hasPlottableData && (shell.away || detailProblem != nil) {
                Waiting(shell: shell, problem: detailProblem).frame(height: 210)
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
        let points = ChartSlot.points(in: slots)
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
        if slotCount >= 20 { return 8 }
        if slotCount >= 12 { return 14 }
        if slotCount >= 7 { return 24 }
        return 32
    }

    static func barMarkWidth(slotCount: Int) -> MarkDimension {
        .fixed(barMarkWidthPoints(slotCount: slotCount))
    }

    static func barMarkCornerRadius(slotCount: Int) -> CGFloat {
        slotCount >= 20 ? 3 : 6
    }

    private var barMarkWidth: MarkDimension {
        Self.barMarkWidth(slotCount: slots.count)
    }

    static func xAxisTickIndices(slotCount: Int, isDayHourly: Bool) -> [Int] {
        guard slotCount > 0 else { return [] }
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
        Self.xAxisTickIndices(slotCount: slots.count, isDayHourly: grain == .day)
    }

    private func yAxisDomain(values: [Double]) -> ClosedRange<Double> {
        guard let lo = values.min(), let hi = values.max() else {
            return 0...10
        }
        if metric.usesLineChart {
            let lower = max(0, floor(lo - 4))
            let upper = ceil(max(hi + 4, lower + 10))
            return lower...upper
        }
        let upper = max(1, hi * 1.15)
        return 0...upper
    }

    private func formatYAxisValue(_ val: Double) -> String {
        switch metric {
        case .sleep:
            return "\(Int(val.rounded()))h"
        case .restingHR:
            return "\(Int(val.rounded()))"
        case .steps:
            if val >= 1000 {
                let k = val / 1000.0
                return k.truncatingRemainder(dividingBy: 1) == 0
                    ? "\(Int(k))k"
                    : String(format: "%.1fk", k)
            }
            return "\(Int(val.rounded()))"
        case .activeEnergy:
            return "\(Int(val.rounded()))"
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
        }
        stepHaptic += 1
    }

    private func refresh() async {
        await shell.charts.reload(shell)
        await loadDetail()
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

/// Calm 3-way `Day · Week · Month` segmented switcher shared by `TodayScreen` and `MetricDetailView`.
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
