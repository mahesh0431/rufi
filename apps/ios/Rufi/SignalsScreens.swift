import Accessibility
import SwiftUI

extension HealthBentoMetric {
    /// Its value and its unit apart: ("7h 08m", ""), ("67", "bpm").
    func parts(_ value: Double?) -> (value: String, unit: String) {
        guard let value else { return ("–", "") }
        return switch self {
        case .sleep: (HealthHistory.formatSleep(Int((value * 60).rounded())), "")
        case .restingHR: (Int(value.rounded()).formatted(), "bpm")
        case .steps: (Int(value.rounded()).formatted(), "")
        case .activeEnergy: (Int(value.rounded()).formatted(), "kcal")
        }
    }

    var fullTitle: String {
        switch self {
        case .sleep: "Sleep"
        case .restingHR: "Resting heart rate"
        case .steps: "Steps"
        case .activeEnergy: "Active energy"
        }
    }
}

/// The 7-day summary for the shared Signals card, aligned to the live
/// reporting day rather than the cached history's end date.
nonisolated struct SignalsSummary: Equatable, Sendable {
    struct Metric: Equatable, Sendable {
        let metric: HealthBentoMetric
        let values: [Double?]
        let latest: Double?
        let latestDay: String?
        let isToday: Bool
    }

    let today: String
    let days: [String]
    let metrics: [Metric]

    var hasData: Bool { metrics.contains { $0.latest != nil } }
    var hasToday: Bool { metrics.contains(where: \.isToday) }

    init(history: HealthHistory, now: Date) {
        let today = HealthDates.localDate(of: now, in: history.zone)
        self.today = today
        let days = (0..<7).reversed().compactMap { Words.days(before: today, $0) }
        self.days = days
        metrics = HealthBentoMetric.allCases.map { metric in
            let values = days.map { history.daysByDate[$0]?.value(for: metric) }
            let latestIndex = values.lastIndex { $0 != nil }
            let latest = latestIndex.flatMap { values[$0] }
            let latestDay = latestIndex.map { days[$0] }
            return Metric(metric: metric, values: values, latest: latest, latestDay: latestDay, isToday: latestDay == today)
        }
    }

    func metric(_ metric: HealthBentoMetric) -> Metric {
        metrics.first { $0.metric == metric }
            ?? Metric(metric: metric, values: Array(repeating: nil, count: 7), latest: nil, latestDay: nil, isToday: false)
    }
}

/// Sleep, resting heart rate, steps and active energy on one card, on Focus
/// and My Health: today's value and the last 7 days of each.
struct SignalsCard: View {
    let shell: Shell
    @Environment(\.dynamicTypeSize) private var size

    /// Whether any of the four was measured in the last 7 days ending on `now`.
    static func has(_ history: HealthHistory, now: Date = .now) -> Bool {
        SignalsSummary(history: history, now: now).hasData
    }

    /// Whether opening Signals would show any history charts or other signal sections.
    static func hasAny(_ history: HealthHistory, device: DeviceOverviewPayload?, vitals: [Vitals.Vital]?) -> Bool {
        history.hasAnyData || !OtherSignals.sections(overview: device, vitals: vitals).isEmpty
    }

    var body: some View {
        let theme = shell.theme
        let summary = SignalsSummary(history: shell.history, now: shell.clock)
        Button { Task { await shell.go(Navigator.signalsPath(shell.pairing.person.id)) } } label: {
            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    Text("Signals").font(.headline).foregroundStyle(theme.ink)
                    Spacer()
                    Text(summary.hasToday ? "Today" : "Last 7 days").font(.footnote).foregroundStyle(theme.muted)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 10)
                Divider()
                if size.isAccessibilitySize {
                    ForEach(HealthBentoMetric.allCases) { metric in
                        cell(summary.metric(metric), today: summary.today)
                        if metric != HealthBentoMetric.allCases.last { Divider() }
                    }
                } else {
                    row(summary.metric(.sleep), summary.metric(.restingHR), today: summary.today)
                    Divider()
                    row(summary.metric(.steps), summary.metric(.activeEnergy), today: summary.today)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focusCard(theme)
        .accessibilityHint("Opens Signals")
    }

    private func row(_ first: SignalsSummary.Metric, _ second: SignalsSummary.Metric, today: String) -> some View {
        HStack(spacing: 0) {
            cell(first, today: today)
            Divider()
            cell(second, today: today)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func cell(_ item: SignalsSummary.Metric, today: String) -> some View {
        let theme = shell.theme
        let parts = item.metric.parts(item.latest)
        return VStack(alignment: .leading, spacing: 4) {
            Text(item.metric.fullTitle).font(.footnote).foregroundStyle(theme.muted)
            HStack(alignment: .lastTextBaseline, spacing: 6) {
                Text("\(Text(parts.value).font(.title3.weight(.semibold)).foregroundStyle(theme.ink)) \(Text(parts.unit).font(.caption).foregroundStyle(theme.muted))")
                    .monospacedDigit().lineLimit(1).minimumScaleFactor(0.75)
                Spacer(minLength: 2)
                MiniDays(values: item.values, line: item.metric.usesLineChart)
            }
            if let latestDay = item.latestDay, latestDay != today {
                Text(Words.monthDay(latestDay)).font(.caption2).foregroundStyle(theme.muted)
            } else if item.latestDay == nil {
                Text("No data").font(.caption2).foregroundStyle(theme.muted)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .combine)
    }
}

/// Seven days, small: quiet marks, the newest in the accent. A day with no
/// data is empty.
private struct MiniDays: View {
    let values: [Double?]
    let line: Bool
    @Environment(Theme.self) private var theme

    var body: some View {
        Canvas { context, size in
            guard let drawing = SignalDrawing(values, line: line, size: size, spacing: 2) else { return }
            context.stroke(drawing.line(0...values.count - 1), with: .color(theme.markInk), lineWidth: 1.5)
            for (index, bar) in drawing.bars.enumerated() {
                if let bar { context.fill(bar, with: .color(index == values.count - 1 ? theme.accent : theme.mark)) }
            }
            if line, let last = values.lastIndex(where: { $0 != nil }), let point = drawing.points[last] {
                context.fill(Path(ellipseIn: CGRect(x: point.x - 2.5, y: point.y - 2.5, width: 5, height: 5)), with: .color(theme.accent))
            }
        }
        .frame(width: 46, height: 24)
        .accessibilityHidden(true)
    }
}

/// A row of days as bars from zero or a line, broken where a day has none.
struct SignalDrawing {
    let points: [CGPoint?]
    let bars: [Path?]

    init?(_ values: [Double?], line: Bool, size: CGSize, spacing: CGFloat = 1) {
        let known = values.compactMap(\.self)
        guard let top = known.max(), let low = known.min(), !values.isEmpty, size.width > 0 else { return nil }
        let slot = size.width / CGFloat(values.count)
        let foot = line ? low - (top - low) * 0.15 - 0.5 : 0
        let span = max(top - foot, 0.0001) * (line ? 1.1 : 1)
        let points = values.enumerated().map { index, value in
            value.map { CGPoint(x: (CGFloat(index) + 0.5) * slot, y: size.height - CGFloat(($0 - foot) / span) * (size.height - 3)) }
        }
        self.points = points
        let gap = min(spacing, slot * 0.35)
        bars = line ? points.map { _ in nil } : points.map { point in
            point.map { Path(roundedRect: CGRect(x: $0.x - (slot - gap) / 2, y: $0.y, width: slot - gap, height: max(1.5, size.height - $0.y)),
                             cornerRadius: min(2, (slot - gap) / 2)) }
        }
    }

    /// The line over `range`, broken at each day without a value.
    func line(_ range: ClosedRange<Int>) -> Path {
        var path = Path()
        guard bars.allSatisfy({ $0 == nil }) else { return path }
        var drawing = false
        for index in range where points.indices.contains(index) {
            guard let point = points[index] else { drawing = false; continue }
            if drawing { path.addLine(to: point) } else { path.move(to: point) }
            drawing = true
        }
        return path
    }
}

// MARK: - Signals page

/// Signals: the four together on the same days, then every other signal.
/// Picking a week (a day, in Week) picks it on all four.
struct SignalsScreen: View {
    let shell: Shell
    let health: HealthSync?
    @State private var window: SignalsWindow?
    @State private var sources = false

    private var theme: Theme { shell.theme }
    private var history: HealthHistory { shell.history }

    var body: some View {
        let liveToday = HealthDates.localDate(of: shell.clock, in: history.zone)
        let shown = window ?? SignalsWindow(.quarter, today: liveToday)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if history.hasAnyData {
                    Picker("Period", selection: Binding { shown.range } set: {
                        window = SignalsWindow($0, today: liveToday)
                    }) {
                        ForEach(SignalsWindow.Range.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    header(shown)
                    charts(shown)
                    SameDays(shell: shell, days: shown)
                }
                OtherSignals(shell: shell, health: health)
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .background(theme.canvas)
        .toolbar {
            if (shell.device?.overview.sources.count ?? 0) > 1 {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Sources", systemImage: "square.stack.3d.up") { sources = true }
                }
            }
        }
        .sheet(isPresented: $sources) {
            DeviceSourcesSheet(shell: shell, health: health) { metric, source, producer in
                Task { await shell.go(Navigator.signalPath(shell.pairing.person.id, metric: metric, source: source, producer: producer)) }
            }
        }
        .refreshable { await shell.refreshPages([.device, .history]) }
        .onChange(of: liveToday) { _, next in
            if let current = window {
                window = SignalsWindow(current.range, today: next, back: current.back)
            }
        }
    }

    private func header(_ shown: SignalsWindow) -> some View {
        let started = history.days.first(where: \.hasAnyData)?.localDate ?? shown.today
        return HStack(spacing: 4) {
            VStack(alignment: .leading, spacing: 1) {
                Text(shown.title).font(.headline).foregroundStyle(theme.ink)
                Text(shown.pickedDays.count == 1 ? "That day" : "Daily average").font(.footnote).foregroundStyle(theme.muted)
            }
            .accessibilityElement(children: .combine)
            Spacer()
            if shown.picked != nil {
                Button("All days", systemImage: "xmark") { window?.picked = nil }
                    .labelStyle(.iconOnly).frame(width: 40, height: 40).foregroundStyle(theme.muted)
            }
            Button("Earlier", systemImage: "chevron.left") {
                window = SignalsWindow(shown.range, today: shown.today, back: shown.back + 1)
            }
            .labelStyle(.iconOnly).frame(width: 40, height: 40)
            .disabled((shown.days.first ?? "") <= started)
            Button("Later", systemImage: "chevron.right") {
                window = SignalsWindow(shown.range, today: shown.today, back: shown.back - 1)
            }
            .labelStyle(.iconOnly).frame(width: 40, height: 40)
            .disabled(shown.back == 0)
        }
        .buttonStyle(.plain)
        .padding(.leading, 4)
    }

    private func charts(_ shown: SignalsWindow) -> some View {
        VStack(spacing: 0) {
            ForEach(HealthBentoMetric.allCases) { metric in
                SignalStrip(metric: metric, window: shown, history: history) { index in
                    var next = shown
                    next.pick(index)
                    if next.picked != shown.picked { window = next }
                } step: { by in
                    var next = shown
                    next.step(by)
                    window = next
                } open: {
                    let day = shown.picked.map { shown.days[$0.lowerBound] } ?? history.latestDay(for: metric)
                    shell.openMetric(metric, grain: .day, day: day, week: history.weeks.last?.id ?? "", month: history.months.last?.id ?? "")
                }
                if metric != HealthBentoMetric.allCases.last { Divider().padding(.leading, 16) }
            }
            SignalDates(days: shown.days).padding(.horizontal, 16).padding(.bottom, 10)
        }
        .focusCard(theme)
        .sensoryFeedback(.selection, trigger: shown.picked)
    }
}

/// One signal over the window's days: its value for the days picked beside
/// its average for them all.
private struct SignalStrip: View {
    let metric: HealthBentoMetric
    let window: SignalsWindow
    let history: HealthHistory
    let pick: (Int) -> Void
    let step: (Int) -> Void
    let open: () -> Void
    @Environment(Theme.self) private var theme

    var body: some View {
        let days = window.values(metric, in: history)
        let picked = SignalsWindow.average(window.picked.map { days[$0] } ?? days[...])
        let all = SignalsWindow.average(days)
        let parts = metric.parts(picked)
        let gaps = window.gaps(metric, in: history)
        VStack(alignment: .leading, spacing: 4) {
            Button(action: open) {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text(metric.fullTitle).font(.footnote).foregroundStyle(theme.muted)
                    Spacer(minLength: 6)
                    Text(parts.value).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(theme.ink)
                    Text([parts.unit, window.picked == nil ? "" : "· avg \(metric.parts(all).value)"].filter { !$0.isEmpty }.joined(separator: " "))
                        .font(.caption.monospacedDigit()).foregroundStyle(theme.muted)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens \(metric.fullTitle)")
            Text(gaps.last.map(window.gapTitle) ?? " ").font(.caption2).foregroundStyle(theme.muted)
                .opacity(gaps.isEmpty ? 0 : 1).accessibilityHidden(gaps.isEmpty)
            GeometryReader { geometry in
                chart(days, gaps: gaps, size: geometry.size)
                    .contentShape(.rect)
                    .onTapGesture { pick(day(at: $0.x, width: geometry.size.width)) }
                    .gesture(SidewaysPan { pick(day(at: $0, width: geometry.size.width)) })
            }
            .frame(height: 54)
            .accessibilityElement()
            .accessibilityLabel("\(metric.fullTitle), \(window.title)")
            .accessibilityValue([parts.value, parts.unit].joined(separator: " "))
            .accessibilityAdjustableAction { step($0 == .increment ? 1 : -1) }
            .accessibilityChartDescriptor(Described(metric: metric, days: window.days, values: days))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private func day(at x: CGFloat, width: CGFloat) -> Int {
        max(0, min(window.days.count - 1, Int(x / max(width, 1) * CGFloat(window.days.count))))
    }

    private func chart(_ days: [Double?], gaps: [ClosedRange<Int>], size: CGSize) -> some View {
        // A year is drawn by the week: 364 bars would be a blur.
        let weekly = window.range == .year
        let values = weekly ? stride(from: 0, to: days.count, by: 7).map { SignalsWindow.average(days[$0..<$0 + 7]) } : days
        let part = weekly ? 7 : 1
        return Canvas { context, size in
            let slot = size.width / CGFloat(days.count)
            if let picked = window.picked {
                let box = CGRect(x: CGFloat(picked.lowerBound) * slot, y: 0, width: CGFloat(picked.count) * slot, height: size.height)
                context.fill(Path(roundedRect: box, cornerRadius: 4), with: .color(theme.chosen))
            }
            for gap in gaps where !weekly || gap.count >= 7 {
                let box = CGRect(x: CGFloat(gap.lowerBound) * slot, y: 1, width: max(3, CGFloat(gap.count) * slot), height: size.height - 2)
                context.stroke(Path(roundedRect: box, cornerRadius: 3), with: .color(theme.markInk), style: StrokeStyle(lineWidth: 0.75, dash: [2.5, 2.5]))
            }
            guard let drawing = SignalDrawing(values, line: metric.usesLineChart, size: size) else { return }
            context.stroke(drawing.line(0...values.count - 1), with: .color(theme.markInk), style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))
            let chosen = window.picked.map { ($0.lowerBound / part)...($0.upperBound / part) }
            for (index, bar) in drawing.bars.enumerated() {
                if let bar { context.fill(bar, with: .color(chosen?.contains(index) == true ? theme.accent : theme.mark)) }
            }
            if let chosen {
                context.stroke(drawing.line(chosen), with: .color(theme.accent), style: StrokeStyle(lineWidth: 2.25, lineCap: .round, lineJoin: .round))
                if metric.usesLineChart, chosen.count == 1, let point = drawing.points[chosen.lowerBound] {
                    context.fill(Path(ellipseIn: CGRect(x: point.x - 3.5, y: point.y - 3.5, width: 7, height: 7)), with: .color(theme.accent))
                }
            }
        }
    }

    nonisolated private struct Described: AXChartDescriptorRepresentable {
        let metric: HealthBentoMetric
        let days: [String]
        let values: [Double?]

        func makeChartDescriptor() -> AXChartDescriptor {
            let known = values.compactMap(\.self)
            let unit = metric == .sleep ? "hours" : metric.unit
            return AXChartDescriptor(
                title: metric.title, summary: nil,
                xAxis: AXCategoricalDataAxisDescriptor(title: "Day", categoryOrder: days.map(Words.weekdayDate)),
                yAxis: AXNumericDataAxisDescriptor(title: unit, range: 0...max(known.max() ?? 1, 1), gridlinePositions: []) {
                    "\(($0 * 10).rounded() / 10) \(unit)"
                },
                series: [AXDataSeriesDescriptor(name: metric.title, isContinuous: false, dataPoints: zip(days, values).compactMap { day, value in
                    value.map { AXDataPoint(x: Words.weekdayDate(day), y: $0) }
                })])
        }
    }
}

/// A drag that starts sideways; one up or down scrolls the page.
private struct SidewaysPan: UIGestureRecognizerRepresentable {
    let moved: (CGFloat) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
            let speed = pan.velocity(in: pan.view)
            return abs(speed.x) > abs(speed.y)
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        if recognizer.state == .began || recognizer.state == .changed { moved(context.converter.localLocation.x) }
    }
}

/// The days under the four: weekdays in a week, else months.
private struct SignalDates: View {
    let days: [String]
    @Environment(Theme.self) private var theme

    var body: some View {
        GeometryReader { geometry in
            let slot = geometry.size.width / CGFloat(max(1, days.count))
            ZStack(alignment: .topLeading) {
                Color.clear
                if days.count == 7 {
                    ForEach(Array(days.enumerated()), id: \.offset) { index, day in
                        Text(Words.weekdayDay(day)).frame(width: slot).offset(x: CGFloat(index) * slot)
                    }
                } else {
                    let every = days.count > 200 ? 3 : 1
                    let starts = days.indices.filter { index in
                        days[index].hasSuffix("-01") && ((Int(days[index].prefix(7).suffix(2)) ?? 1) - 1) % every == 0
                    }
                    ForEach(starts, id: \.self) { index in
                        Text(Words.monthDay(days[index]).split(separator: " ").last ?? "").fixedSize()
                            .offset(x: min(CGFloat(index) * slot, geometry.size.width - 24))
                    }
                }
            }
        }
        .frame(height: 14)
        .font(.caption2)
        .foregroundStyle(theme.muted)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .accessibilityHidden(true)
    }
}

/// The symptoms and visits on the days picked, as the record has them, side
/// by side and with nothing said of cause.
struct SameDays: View {
    let shell: Shell
    let days: SignalsWindow

    var body: some View {
        let rows = Self.rows(shell, on: days)
        if !rows.isEmpty {
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { Divider().padding(.leading, 16) }
                    let cells = Words.cells(row)
                    Opens {
                        if let address = Words.address(of: row, person: shell.pairing.person.id) { Task { await shell.go(address) } }
                    } label: {
                        RecordLine(title: row.reason ?? cells.title, detail: row.kind == "visit" ? cells.title : cells.detail, fact: Self.dates(row))
                    }
                    .padding(.horizontal, 16).padding(.vertical, 8)
                }
            }
            .focusCard(shell.theme)
        }
    }

    /// "7–13 Sep", "since 2 Apr", "9 Sep".
    nonisolated static func dates(_ row: RecordRow) -> String {
        guard let from = (row.kind == "visit" ? row.date : row.onset)?.date, from.count >= 10 else { return "" }
        let start = String(from.prefix(10))
        if let ended = row.ended?.date, ended.count >= 10 {
            return Words.days(start, String(ended.prefix(10)))
        }
        if row.kind == "symptom", row.status == "ongoing" {
            return "since \(Words.monthDay(start))"
        }
        return Words.monthDay(start)
    }

    static func rows(_ shell: Shell, on window: SignalsWindow) -> [RecordRow] {
        let all = [OfflinePage.symptoms, .visits].flatMap { ((shell.pages[$0]?.value as? RecordPage)?.groups ?? []).flatMap(\.rows.rows) }
        return matching(all, on: window)
    }

    /// Completed visits over their recorded interval, and symptoms over their
    /// recorded interval (extending explicitly ongoing ones through the
    /// reporting day, while keeping unknown dates uncertain).
    nonisolated static func matching(_ rows: [RecordRow], on window: SignalsWindow) -> [RecordRow] {
        guard window.picked != nil, let first = window.pickedDays.first, let last = window.pickedDays.last else { return [] }
        return rows.filter { row in
            guard row.problem == nil, row.removed != true else { return false }
            switch row.kind {
            case "visit":
                guard row.status == "completed", let from = row.date?.date, from.count >= 10 else { return false }
                let start = String(from.prefix(10))
                let end = (row.ended?.date).flatMap { $0.count >= 10 ? max(start, String($0.prefix(10))) : nil } ?? start
                return start <= last && end >= first
            case "symptom":
                guard let from = row.onset?.date, from.count >= 10 else { return false }
                let start = String(from.prefix(10))
                let end: String = if let ended = row.ended?.date, ended.count >= 10 {
                    max(start, String(ended.prefix(10)))
                } else if row.status == "ongoing" {
                    max(start, window.today)
                } else {
                    start
                }
                return start <= last && end >= first
            default:
                return false
            }
        }
    }
}

/// Every other recorded signal, by section, with its latest value.
struct OtherSignals: View {
    let shell: Shell
    let health: HealthSync?

    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }

    /// The recorded signal sections shown below the four core charts, excluding
    /// the four core signals and the measurements Vitals already displays.
    nonisolated static func sections(overview: DeviceOverviewPayload?, vitals: [Vitals.Vital]?) -> [SignalSection] {
        let core = Set(HealthBentoMetric.allCases.map(\.deviceMetricKey) + (vitals ?? []).map(\.key))
        return SignalSection.recorded((overview?.recordedKeys ?? []).subtracting(core))
    }

    var body: some View {
        let overview = shell.device?.overview
        let sections = Self.sections(overview: overview, vitals: shell.vitals)
        ForEach(sections) { section in
            VStack(alignment: .leading, spacing: 6) {
                Text(section.title).font(.footnote.weight(.semibold)).foregroundStyle(theme.muted).padding(.leading, 4)
                VStack(spacing: 0) {
                    ForEach(Array(section.keys.enumerated()), id: \.element) { index, key in
                        if index > 0 { Divider().padding(.leading, 16) }
                        if let overview, let item = SignalCatalogItem.byKey(key) { line(item, overview) }
                    }
                }
                .focusCard(theme)
            }
        }
        if let health, overview?.sources.isEmpty == true, sections.isEmpty { AppleHealthRow(shell: shell, health: health) }
    }

    nonisolated static func dayLabel(_ date: String, reportingZone: String, now: Date) -> String {
        let zone = TimeZone(identifier: reportingZone) ?? .current
        return date == HealthDates.localDate(of: now, in: zone) ? "Today" : Words.printed(date)
    }

    @ViewBuilder private func line(_ item: SignalCatalogItem, _ overview: DeviceOverviewPayload) -> some View {
        let workout = item.key == "workout" ? overview.recentWorkouts.first : nil
        let latest = overview.metrics.first { $0.key == item.key }?.latest
        let date = workout.map { SignalCatalogItem.localDatePart($0.startedAt) } ?? latest?.date
        let value = workout.map { "\(SignalCatalogItem.formatWorkoutActivity($0.activity)) · \(SignalCatalogItem.formatActiveMinutes($0.activeMin))" }
            ?? SignalCatalogItem.formatValue(key: item.key, value: latest?.value, value2: latest?.value2, label: latest?.label)
        Opens { Task { await shell.go(Navigator.signalPath(person, metric: item.key)) } } label: {
            RecordLine(title: item.title, detail: date.map { Self.dayLabel($0, reportingZone: overview.reportingZone, now: shell.clock) } ?? "") {
                Text(value).foregroundStyle(theme.ink).monospacedDigit().multilineTextAlignment(.trailing)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
    }
}

/// Apple Health, to connect it: no signal has come yet.
struct AppleHealthRow: View {
    let shell: Shell
    let health: HealthSync

    var body: some View {
        Opens { Task { await shell.go(Navigator.healthPath(shell.pairing.person.id)) } } label: {
            HStack(spacing: 12) {
                RowIcon(symbol: "heart")
                RecordLine(title: "Apple Health", detail: health.connected
                    ? (health.compactStatusText.isEmpty ? "Connected" : health.compactStatusText)
                    : "Connect to sync sleep, heart rate, steps & workouts")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .focusCard(shell.theme)
    }
}
