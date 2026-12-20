import Charts
import SwiftUI

/// Native Swift Charts drill-down for a Focus health metric (Sleep, Resting HR,
/// Steps, or Active Energy) across Day, Week, Month, and Year views with live touch scrubbing.
struct MetricDetailView: View {
    let metric: HealthBentoMetric
    private var history: HealthHistory { shell.history }
    let shell: Shell

    @Environment(\.colorScheme) private var colorScheme

    @State private var grain: HealthPeriod
    @State private var dayIndex: Int
    @State private var weekIndex: Int
    @State private var monthIndex: Int
    @State private var selectedYear: Int
    @State private var selectedSlotIndex: Int?
    @State private var selectedSleepDate: Date?
    @State private var detail: DayGraph?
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
        shell: Shell
    ) {
        self.metric = metric
        let history = shell.history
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
        if let graph = shell.graph(metric, day: day.localDate) { return graph }
        if let detail, detail.zone == history.zone, detail.detail.localDate == day.localDate { return detail.detail }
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
            currentDay.map { history.dayCaption(for: $0, now: shell.clock) } ?? "Today"
        case .week:
            currentWeek?.label ?? "This week"
        case .month:
            currentMonth?.fullLabel ?? "This month"
        case .year:
            "\(selectedYear)"
        }
    }

    private var currentYearMonths: [DeviceMonthBucketItem] {
        if let yearDetail, yearDetail.from == "\(selectedYear)-01-01" { return yearDetail.monthly }
        return history.yearMonths(for: metric, year: selectedYear)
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
        if let relative = history.relativeDay(day, now: shell.clock) { return relative }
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
            } else if !hasPlottableData && ((grain == .day && detailProblem != nil)
                       || (grain == .year && yearProblem != nil)) {
                Text((grain == .day ? detailProblem : yearProblem) ?? "")
                    .font(.subheadline)
                    .foregroundStyle(theme.muted)
                    .frame(maxWidth: .infinity)
                    .frame(height: 210)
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
        yearProblem = nil
        guard grain == .year else {
            loadingYear = false
            return
        }
        let targetYear = selectedYear
        loadingYear = true
        defer { if !Task.isCancelled { loadingYear = false } }
        do throws(Door.Problem) {
            let loaded = try await shell.openedSignal(
                metric: metric.deviceMetricKey,
                query: ["year": "\(targetYear)"]
            ) {
                try JSONDecoder().decode(DeviceDetailPayload.self, from: $0)
            }
            if !Task.isCancelled, selectedYear == targetYear {
                yearDetail = loaded
            }
        } catch {
            if !Task.isCancelled, selectedYear == targetYear { yearProblem = error == .unreachable ? "Not saved offline" : error.shown }
        }
    }

    private func loadDetail() async {
        detailProblem = nil
        guard grain == .day, let day = currentDay?.localDate, shell.graph(metric, day: day) == nil else {
            loadingIntraday = false
            return
        }
        loadingIntraday = true
        defer { if !Task.isCancelled { loadingIntraday = false } }
        do throws(Door.Problem) {
            let loaded: DayGraph = try await shell.openedSignal(metric: metric.graphKey,
                query: metric.dayQuery(day), graph: true) { [metric] in try DayGraph($0, metric: metric) }
            if !Task.isCancelled, currentDay?.localDate == day { detail = loaded }
        } catch {
            if !Task.isCancelled, currentDay?.localDate == day { detailProblem = error == .unreachable ? "Not saved offline" : error.shown }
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
