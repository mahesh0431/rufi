import Foundation

extension SignalMetricDetailView {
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

    nonisolated static func formatMonthLong(_ ym: String) -> String {
        let parts = ym.split(separator: "-")
        if parts.count >= 2, let year = Int(parts[0]), let month = Int(parts[1]) {
            return "\(HealthHistory.monthFullName(month)) \(year)"
        }
        return ym
    }
}
