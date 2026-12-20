import Charts
import SwiftUI

extension SignalMetricDetailView {
    // MARK: - Year Content (12 Monthly Buckets + Average / Min / Max)

    @ViewBuilder
    func yearContent(entry: SignalCatalogItem, detail: DeviceDetailPayload) -> some View {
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
    func summaryContent(entry: SignalCatalogItem, detail: DeviceDetailPayload) -> some View {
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
                    Text(detail.isPreview ? "SAVED DAILY AVERAGE" : is15mDay ? "15-MINUTE BUCKETS" : (isSum ? "DAILY AVERAGE" : "PERIOD AVERAGE"))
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
    func sleepContent(detail: DeviceDetailPayload) -> some View {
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
}
