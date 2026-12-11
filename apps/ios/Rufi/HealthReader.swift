import Foundation
import HealthKit
import Synchronization

/// One anchored page of reading samples and explicit deletions from Apple Health.
nonisolated struct ReadingPage: Sendable {
    let upsert: [ReadingRow]
    let deleted: [String]
    let anchor: Data
    /// Raw count returned by HealthKit (`addedSamples.count + deletedObjects.count`),
    /// before any row-level filtering, so pagination knows whether more pages remain.
    let fetchedCount: Int

    init(upsert: [ReadingRow], deleted: [String], anchor: Data, fetchedCount: Int? = nil) {
        self.upsert = upsert
        self.deleted = deleted
        self.anchor = anchor
        self.fetchedCount = fetchedCount ?? (upsert.count + deleted.count)
    }

    var entries: Int { upsert.count + deleted.count }
}

/// One anchored page of workouts and explicit deletions from Apple Health.
nonisolated struct WorkoutPage: Sendable {
    let upsert: [WorkoutRow]
    let deleted: [String]
    let anchor: Data
    /// Raw count returned by HealthKit (`addedSamples.count + deletedObjects.count`).
    let fetchedCount: Int

    init(upsert: [WorkoutRow], deleted: [String], anchor: Data, fetchedCount: Int? = nil) {
        self.upsert = upsert
        self.deleted = deleted
        self.anchor = anchor
        self.fetchedCount = fetchedCount ?? (upsert.count + deleted.count)
    }

    var entries: Int { upsert.count + deleted.count }
}

/// Why Apple Health couldn't be read.
nonisolated enum HealthProblem: Error, Equatable, Sendable {
    /// The iPhone is locked: iOS refuses Health reads then.
    case locked
    /// Rufi's saved bookmark is one Apple Health can't read.
    case badAnchor
    /// No Apple Health on this device.
    case notAvailable
    case failed
}

/// Read-only HealthKit interface used by `HealthSync` (mocked cleanly in tests).
nonisolated protocol HealthReading: Sendable {
    func asked() async -> Bool
    func ask() async
    func earliestAuthorizedDates() async -> [String: Date]?
    func earliestSampleDate(for metric: SummaryMetric) async throws(HealthProblem) -> Date?
    func summaryRows(
        for metric: SummaryMetric,
        grain: SummaryGrain,
        rangeStart: Date,
        rangeEnd: Date,
        reportingZone: TimeZone
    ) async throws(HealthProblem) -> [SummaryRow]
    func readingPage(
        for metric: ReadingMetric,
        from anchor: Data?,
        limit: Int
    ) async throws(HealthProblem) -> ReadingPage
    func workoutPage(
        from anchor: Data?,
        limit: Int
    ) async throws(HealthProblem) -> WorkoutPage
    func startObservers(onChange: @escaping @Sendable (String, @escaping @Sendable () -> Void) -> Void)
    func stopObservers()
}

/// Rufi's read-only Apple Health reader: authorization, observer queries +
/// hourly background delivery, source-merged summaries, anchored readings and
/// workouts, and the compact snapshot shown in `HealthView`.
nonisolated final class HealthReader: HealthReading, Sendable {
    /// One per app, as Apple recommends.
    static let store = HKHealthStore()
    static let perMinute = HKUnit.count().unitDivided(by: .minute())
    static let mgPerDl = HKUnit.gramUnit(with: .milli).unitDivided(by: .literUnit(with: .deci))

    private static let workoutDistanceTypes: [HKQuantityTypeIdentifier] = [
        .distanceWalkingRunning,
        .distanceCycling,
        .distanceSwimming,
        .distanceDownhillSnowSports,
        .distanceWheelchair,
        .distancePaddleSports,
        .distanceRowing,
        .distanceCrossCountrySkiing,
        .distanceSkatingSports,
    ]

    private let activeObservers = Mutex<[HKObserverQuery]>([])

    /// A metric's newest reading: a condensed sample's last reading, with its own time.
    struct Latest: Equatable, Sendable {
        let value: Double
        let at: Date

        static func of(count: Int, value: Double, end: Date,
                       readings: () async throws -> [(value: Double, end: Date)]) async -> Latest? {
            guard count > 1 else { return Latest(value: value, at: end) }
            guard let last = try? await readings().last else { return nil }
            return Latest(value: last.value, at: last.end)
        }
    }

    /// Compact in-memory snapshot for `HealthView` (never persisted to disk).
    struct Snapshot: Equatable, Sendable {
        let heartRate: Latest?
        let restingHeartRate: Latest?
        let todaySteps: Double?
        let lastNightSleepMinutes: Int?

        var isEmpty: Bool {
            heartRate == nil && restingHeartRate == nil && todaySteps == nil && lastNightSleepMinutes == nil
        }
    }

    /// Whether Rufi already requested Apple Health authorization for all v1 types.
    func asked() async -> Bool {
        guard HKHealthStore.isHealthDataAvailable() else { return false }
        let status = try? await Self.store.statusForAuthorizationRequest(
            toShare: [], read: HealthMetricKey.allAuthorizedTypes)
        return status == .unnecessary
    }

    /// Presents Apple's HealthKit read-only authorization sheet for all v1 types.
    func ask() async {
        guard HKHealthStore.isHealthDataAvailable() else { return }
        try? await Self.store.requestAuthorization(toShare: [], read: HealthMetricKey.allAuthorizedTypes)
    }

    /// Reads `earliestAuthorizedSampleDate` for every observable v1 metric when Apple Health restricts history.
    /// Returns `nil` if the lookup itself fails so callers preserve prior known cutoffs.
    func earliestAuthorizedDates() async -> [String: Date]? {
        guard HKHealthStore.isHealthDataAvailable() else { return nil }
        let pairs = HealthMetricKey.observableTypes
        let sampleTypes = Set(pairs.map(\.type))
        guard let map = try? await Self.store.earliestAuthorizedSampleDate(for: sampleTypes) else {
            return nil
        }
        var result: [String: Date] = [:]
        for (key, sampleType) in pairs {
            if let date = map[sampleType] {
                result[key] = date
            }
        }
        return result
    }

    /// Oldest sample start date for a summary metric so backfill stops where history actually begins.
    @concurrent
    func earliestSampleDate(for metric: SummaryMetric) async throws(HealthProblem) -> Date? {
        guard HKHealthStore.isHealthDataAvailable() else { throw .notAvailable }
        let query = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: metric.quantityType)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)],
            limit: 1
        )
        do {
            return try await query.result(for: Self.store).first?.startDate
        } catch {
            throw Self.classify(error)
        }
    }

    /// Queries source-merged numeric rollups (`day` in `reportingZone`, or `15m` UTC-aligned).
    @concurrent
    func summaryRows(
        for metric: SummaryMetric,
        grain: SummaryGrain,
        rangeStart: Date,
        rangeEnd: Date,
        reportingZone: TimeZone
    ) async throws(HealthProblem) -> [SummaryRow] {
        guard HKHealthStore.isHealthDataAvailable() else { throw .notAvailable }
        guard rangeEnd > rangeStart else { return [] }

        let rangeStartMs = HealthDates.epochMs(rangeStart)
        let rangeEndMs = HealthDates.epochMs(rangeEnd)

        let anchorDate: Date
        let intervalComponents: DateComponents
        switch grain {
        case .day:
            anchorDate = HealthDates.gregorian(in: reportingZone).startOfDay(for: rangeStart)
            intervalComponents = DateComponents(day: 1)
        case .m15:
            anchorDate = Date(timeIntervalSince1970: 0)
            intervalComponents = DateComponents(minute: 15)
        }

        let options: HKStatisticsOptions = switch metric.aggregation {
        case .sum: .cumulativeSum
        case .discrete: [.discreteAverage, .discreteMin, .discreteMax]
        }

        let predicate = HKSamplePredicate.quantitySample(
            type: metric.quantityType,
            predicate: HKQuery.predicateForSamples(withStart: rangeStart, end: rangeEnd, options: [])
        )
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: predicate,
            options: options,
            anchorDate: anchorDate,
            intervalComponents: intervalComponents
        )

        do {
            let collection = try await descriptor.result(for: Self.store)
            var rows: [SummaryRow] = []
            // Subtract 1 ms from rangeEnd so enumerateStatistics excludes the half-open end boundary.
            let enumEnd = rangeEnd.addingTimeInterval(-0.001)
            guard enumEnd >= rangeStart else { return [] }
            collection.enumerateStatistics(from: rangeStart, to: enumEnd) { stat, _ in
                if let row = Self.summaryRow(
                    from: stat,
                    metric: metric,
                    grain: grain,
                    reportingZone: reportingZone,
                    rangeStartMs: rangeStartMs,
                    rangeEndMs: rangeEndMs
                ) {
                    rows.append(row)
                }
            }
            return rows
        } catch {
            throw Self.classify(error)
        }
    }

    /// Reads one anchored page of a reading metric (samples + explicit deletions).
    @concurrent
    func readingPage(
        for metric: ReadingMetric,
        from anchor: Data?,
        limit: Int
    ) async throws(HealthProblem) -> ReadingPage {
        guard HKHealthStore.isHealthDataAvailable() else { throw .notAvailable }
        guard let sampleType = metric.querySampleType else {
            let empty = try? NSKeyedArchiver.archivedData(withRootObject: HKQueryAnchor(fromValue: 0), requiringSecureCoding: true)
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? empty ?? Data())
        }
        let bookmark = try Self.unarchiveAnchor(anchor)
        let descriptor = HKAnchoredObjectQueryDescriptor(
            predicates: [.sample(type: sampleType)],
            anchor: bookmark,
            limit: limit
        )
        do {
            let result = try await descriptor.result(for: Self.store)
            let upserts = result.addedSamples.compactMap { Self.readingRow(of: $0, metric: metric) }
            let deleted = result.deletedObjects.map(\.uuid.uuidString)
            let archived = try NSKeyedArchiver.archivedData(withRootObject: result.newAnchor, requiringSecureCoding: true)
            let rawCount = result.addedSamples.count + result.deletedObjects.count
            return ReadingPage(upsert: upserts, deleted: deleted, anchor: archived, fetchedCount: rawCount)
        } catch {
            throw Self.classify(error)
        }
    }

    /// Reads one anchored page of workouts (summary stats only, no raw HR series).
    @concurrent
    func workoutPage(
        from anchor: Data?,
        limit: Int
    ) async throws(HealthProblem) -> WorkoutPage {
        guard HKHealthStore.isHealthDataAvailable() else { throw .notAvailable }
        let bookmark = try Self.unarchiveAnchor(anchor)
        let descriptor = HKAnchoredObjectQueryDescriptor(
            predicates: [.workout()],
            anchor: bookmark,
            limit: limit
        )
        do {
            let result = try await descriptor.result(for: Self.store)
            let upserts = result.addedSamples.map(Self.workoutRow(of:))
            let deleted = result.deletedObjects.map(\.uuid.uuidString)
            let archived = try NSKeyedArchiver.archivedData(withRootObject: result.newAnchor, requiringSecureCoding: true)
            let rawCount = result.addedSamples.count + result.deletedObjects.count
            return WorkoutPage(upsert: upserts, deleted: deleted, anchor: archived, fetchedCount: rawCount)
        } catch {
            throw Self.classify(error)
        }
    }

    /// Registers one `HKObserverQuery` per observable v1 type and enables hourly background delivery.
    func startObservers(onChange: @escaping @Sendable (String, @escaping @Sendable () -> Void) -> Void) {
        guard HKHealthStore.isHealthDataAvailable() else { return }
        let alreadyRunning = activeObservers.withLock { !$0.isEmpty }
        guard !alreadyRunning else { return }

        var created: [HKObserverQuery] = []
        let pairs = HealthMetricKey.observableTypes
        for (key, sampleType) in pairs {
            let query = HKObserverQuery(sampleType: sampleType, predicate: nil) { _, completionHandler, error in
                if error != nil {
                    completionHandler()
                    return
                }
                let box = UncheckedCompletion(completionHandler)
                onChange(key) { box.call() }
            }
            Self.store.execute(query)
            created.append(query)
        }
        activeObservers.withLock { $0 = created }

        Task.detached {
            for (_, sampleType) in pairs {
                try? await Self.store.enableBackgroundDelivery(for: sampleType, frequency: .hourly)
            }
        }
    }

    /// Stops all active `HKObserverQuery` instances and disables background delivery (called on unpair).
    func stopObservers() {
        let queries = activeObservers.withLock { current -> [HKObserverQuery] in
            let copy = current
            current = []
            return copy
        }
        for query in queries {
            Self.store.stop(query)
        }
        guard HKHealthStore.isHealthDataAvailable() else { return }
        Task.detached {
            try? await Self.store.disableAllBackgroundDelivery()
        }
    }

    // MARK: - Snapshot for HealthView

    /// Reads the compact in-memory snapshot for `HealthView`.
    func snapshot(now: Date = .now, zone: TimeZone = .current) async -> Snapshot {
        guard HKHealthStore.isHealthDataAvailable() else {
            return Snapshot(heartRate: nil, restingHeartRate: nil, todaySteps: nil, lastNightSleepMinutes: nil)
        }
        async let hr = latestHeartQuantity(.heartRate)
        async let rhr = latestHeartQuantity(.restingHeartRate)
        async let steps = todayStepSum(now: now, zone: zone)
        async let sleep = lastNightSleepMinutes(now: now)
        return await Snapshot(heartRate: hr, restingHeartRate: rhr, todaySteps: steps, lastNightSleepMinutes: sleep)
    }

    private func latestHeartQuantity(_ metric: SummaryMetric) async -> Latest? {
        let query = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: metric.quantityType)],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
        )
        guard let sample = try? await query.result(for: Self.store).first else { return nil }
        return await Latest.of(
            count: sample.count,
            value: sample.quantity.doubleValue(for: Self.perMinute),
            end: sample.endDate
        ) {
            let series = HKQuantitySeriesSampleQueryDescriptor(
                predicate: .quantitySample(type: metric.quantityType,
                                           predicate: HKQuery.predicateForObject(with: sample.uuid)),
                options: .orderByQuantitySampleStartDate
            )
            var out: [(value: Double, end: Date)] = []
            for try await reading in series.results(for: Self.store) {
                out.append((reading.quantity.doubleValue(for: Self.perMinute), reading.dateInterval.end))
            }
            return out
        }
    }

    private func todayStepSum(now: Date, zone: TimeZone) async -> Double? {
        let startOfDay = HealthDates.gregorian(in: zone).startOfDay(for: now)
        let predicate = HKSamplePredicate.quantitySample(
            type: SummaryMetric.steps.quantityType,
            predicate: HKQuery.predicateForSamples(withStart: startOfDay, end: now, options: .strictStartDate)
        )
        let descriptor = HKStatisticsQueryDescriptor(predicate: predicate, options: .cumulativeSum)
        guard let stat = try? await descriptor.result(for: Self.store),
              let sum = stat.sumQuantity()?.doubleValue(for: .count()),
              sum.isFinite
        else { return nil }
        return sum
    }

    private func lastNightSleepMinutes(now: Date) async -> Int? {
        let since = now.addingTimeInterval(-36 * 60 * 60)
        let query = HKSampleQueryDescriptor(
            predicates: [.categorySample(
                type: HKCategoryType(.sleepAnalysis),
                predicate: HKQuery.predicateForSamples(withStart: since, end: now)
            )],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        guard let samples = try? await query.result(for: Self.store), !samples.isEmpty else { return nil }
        let intervals = samples.compactMap { sample -> (start: Date, end: Date)? in
            guard SleepStage.from(rawCategoryValue: sample.value).isAsleep,
                  sample.endDate > sample.startDate else { return nil }
            return (sample.startDate, sample.endDate)
        }
        return Self.latestSleepEpisodeMinutes(from: intervals)
    }

    /// Merges overlapping or touching time spans so multiple HealthKit sources never double-count.
    static func mergeOverlapping(_ intervals: [(start: Date, end: Date)]) -> [(start: Date, end: Date)] {
        let sorted = intervals
            .filter { $0.end > $0.start }
            .sorted { $0.start < $1.start }
        var merged: [(start: Date, end: Date)] = []
        for span in sorted {
            if let last = merged.last, span.start <= last.end {
                merged[merged.count - 1].end = max(last.end, span.end)
            } else {
                merged.append(span)
            }
        }
        return merged
    }

    /// Merges overlapping asleep spans and splits them into sleep episodes separated by `gapSeconds`.
    static func sleepEpisodes(
        from asleepIntervals: [(start: Date, end: Date)],
        gapSeconds: TimeInterval = 90 * 60
    ) -> [[(start: Date, end: Date)]] {
        let merged = mergeOverlapping(asleepIntervals)
        var episodes: [[(start: Date, end: Date)]] = []
        for span in merged {
            if let lastEnd = episodes.last?.last?.end, span.start.timeIntervalSince(lastEnd) <= gapSeconds {
                episodes[episodes.count - 1].append(span)
            } else {
                episodes.append([span])
            }
        }
        return episodes
    }

    /// Clusters asleep intervals by a 90-minute gap, picks the latest episode,
    /// and merges overlapping spans so multiple sources never double-count.
    static func latestSleepEpisodeMinutes(from asleepIntervals: [(start: Date, end: Date)]) -> Int? {
        guard let latest = sleepEpisodes(from: asleepIntervals).last else { return nil }
        let seconds = latest.reduce(0.0) { $0 + $1.end.timeIntervalSince($1.start) }
        let minutes = Int((seconds / 60.0).rounded())
        return minutes > 0 ? minutes : nil
    }

    // MARK: - Mapping Helpers (pure, unit-testable)

    static func summaryRow(
        from stat: HKStatistics,
        metric: SummaryMetric,
        grain: SummaryGrain,
        reportingZone: TimeZone,
        rangeStartMs: Int64,
        rangeEndMs: Int64
    ) -> SummaryRow? {
        let startMs = HealthDates.epochMs(stat.startDate)
        let endMs: Int64
        switch grain {
        case .m15:
            guard startMs % HealthDates.bucket15mMs == 0 else { return nil }
            endMs = startMs + HealthDates.bucket15mMs
        case .day:
            endMs = HealthDates.epochMs(stat.endDate)
            guard endMs > startMs else { return nil }
        }
        guard startMs >= rangeStartMs, startMs < rangeEndMs else { return nil }

        let localDate = grain == .day ? HealthDates.localDate(of: stat.startDate, in: reportingZone) : nil
        let utcOffset = grain == .day ? reportingZone.secondsFromGMT(for: stat.startDate) / 60 : nil

        switch metric.aggregation {
        case .sum:
            guard let quantity = stat.sumQuantity() else { return nil }
            let sum = quantity.doubleValue(for: metric.hkUnit) * metric.scale
            guard sum.isFinite else { return nil }
            return SummaryRow(
                startMs: startMs,
                endMs: endMs,
                localDate: localDate,
                utcOffset: utcOffset,
                sum: sum,
                avg: nil,
                min: nil,
                max: nil,
                sampleCount: nil
            )
        case .discrete:
            guard let avgQty = stat.averageQuantity() else { return nil }
            let avg = avgQty.doubleValue(for: metric.hkUnit) * metric.scale
            guard avg.isFinite else { return nil }
            let minVal = stat.minimumQuantity()
                .map { $0.doubleValue(for: metric.hkUnit) * metric.scale }
                .flatMap { $0.isFinite ? $0 : nil }
            let maxVal = stat.maximumQuantity()
                .map { $0.doubleValue(for: metric.hkUnit) * metric.scale }
                .flatMap { $0.isFinite ? $0 : nil }
            return SummaryRow(
                startMs: startMs,
                endMs: endMs,
                localDate: localDate,
                utcOffset: utcOffset,
                sum: nil,
                avg: avg,
                min: minVal,
                max: maxVal,
                sampleCount: nil
            )
        }
    }

    static func readingRow(of sample: HKSample, metric: ReadingMetric) -> ReadingRow? {
        let startMs = HealthDates.epochMs(sample.startDate)
        let endMs = max(startMs, HealthDates.epochMs(sample.endDate))
        let tz = explicitTimeZone(of: sample)
        let producer = producerInfo(of: sample)
        var details: [String: DetailValue] = [:]
        if let userEntered = sample.metadata?[HKMetadataKeyWasUserEntered] as? Bool {
            details["wasUserEntered"] = .bool(userEntered)
        }

        let value: Double?
        let value2: Double?
        let label: String?

        switch metric {
        case .sleep:
            guard let cat = sample as? HKCategorySample else { return nil }
            value = nil
            value2 = nil
            label = SleepStage.from(rawCategoryValue: cat.value).rawValue

        case .bloodPressure:
            guard let corr = sample as? HKCorrelation else { return nil }
            let sysType = HKQuantityType(.bloodPressureSystolic)
            let diaType = HKQuantityType(.bloodPressureDiastolic)
            let sysSample = corr.objects(for: sysType).first as? HKQuantitySample
            let diaSample = corr.objects(for: diaType).first as? HKQuantitySample
            guard let sys = sysSample?.quantity.doubleValue(for: .millimeterOfMercury()),
                  let dia = diaSample?.quantity.doubleValue(for: .millimeterOfMercury()),
                  sys.isFinite, dia.isFinite
            else { return nil }
            value = sys
            value2 = dia
            label = nil

        case .weight:
            guard let qty = sample as? HKQuantitySample else { return nil }
            let kg = qty.quantity.doubleValue(for: .gramUnit(with: .kilo))
            guard kg.isFinite else { return nil }
            value = kg
            value2 = nil
            label = nil

        case .bodyFat:
            guard let qty = sample as? HKQuantitySample else { return nil }
            let pct = qty.quantity.doubleValue(for: .percent()) * 100.0
            guard pct.isFinite else { return nil }
            value = pct
            value2 = nil
            label = nil

        case .bloodGlucose:
            guard let qty = sample as? HKQuantitySample else { return nil }
            let mgdl = qty.quantity.doubleValue(for: Self.mgPerDl)
            guard mgdl.isFinite else { return nil }
            value = mgdl
            value2 = nil
            if let mealRaw = (qty.metadata?[HKMetadataKeyBloodGlucoseMealTime] as? NSNumber)?.intValue,
               let meal = HKBloodGlucoseMealTime(rawValue: mealRaw) {
                switch meal {
                case .preprandial: label = "preprandial"
                case .postprandial: label = "postprandial"
                @unknown default: label = nil
                }
            } else {
                label = nil
            }

        case .afibBurden:
            guard let qty = sample as? HKQuantitySample else { return nil }
            let pct = qty.quantity.doubleValue(for: .percent()) * 100.0
            guard pct.isFinite else { return nil }
            value = pct
            value2 = nil
            label = nil

        case .highHeartRateAlert:
            let threshold = (sample.metadata?[HKMetadataKeyHeartRateEventThreshold] as? HKQuantity)?
                .doubleValue(for: Self.perMinute)
            value = threshold.flatMap { $0.isFinite ? $0 : nil }
            value2 = nil
            label = "high_heart_rate"

        case .lowHeartRateAlert:
            let threshold = (sample.metadata?[HKMetadataKeyHeartRateEventThreshold] as? HKQuantity)?
                .doubleValue(for: Self.perMinute)
            value = threshold.flatMap { $0.isFinite ? $0 : nil }
            value2 = nil
            label = "low_heart_rate"

        case .irregularRhythmAlert:
            value = nil
            value2 = nil
            label = "irregular_rhythm"

        case .hypertensionAlert:
            value = nil
            value2 = nil
            label = "hypertension"

        case .ecg:
            guard let ecg = sample as? HKElectrocardiogram else { return nil }
            let avgHr = ecg.averageHeartRate?.doubleValue(for: Self.perMinute)
            value = avgHr.flatMap { $0.isFinite ? $0 : nil }
            value2 = nil
            label = ECGClassificationLabel.from(ecg.classification)
            details["symptomsStatus"] = .string(ECGClassificationLabel.symptoms(ecg.symptomsStatus))
        }

        guard value != nil || label != nil else { return nil }

        return ReadingRow(
            externalId: sample.uuid.uuidString,
            startMs: startMs,
            endMs: endMs,
            utcOffset: tz.offset,
            timeZone: tz.zone,
            value: value,
            value2: value2,
            label: label,
            producerId: producer.id,
            producerName: producer.name,
            device: producer.device,
            details: details.isEmpty ? nil : details
        )
    }

    static func workoutRow(of workout: HKWorkout) -> WorkoutRow {
        let startMs = HealthDates.epochMs(workout.startDate)
        let endMs = max(startMs, HealthDates.epochMs(workout.endDate))
        let durationS = workout.duration.isFinite ? max(0, workout.duration) : 0
        let tz = explicitTimeZone(of: workout)
        let producer = producerInfo(of: workout)
        let mapped = WorkoutActivity.from(workout.workoutActivityType)

        var distanceM: Double?
        for id in Self.workoutDistanceTypes {
            if let sum = workout.statistics(for: HKQuantityType(id))?.sumQuantity()?.doubleValue(for: .meter()),
               sum.isFinite, sum >= 0 {
                distanceM = sum
                break
            }
        }
        if distanceM == nil,
           let fallback = Self.legacyTotalDistance(of: workout)?.doubleValue(for: .meter()),
           fallback.isFinite, fallback >= 0 {
            distanceM = fallback
        }
        let statEnergy = (workout.statistics(for: HKQuantityType(.activeEnergyBurned))?
            .sumQuantity()?.doubleValue(for: .kilocalorie())).flatMap { ($0.isFinite && $0 >= 0) ? $0 : nil }
        let activeEnergyKcal = statEnergy ?? (Self.legacyTotalEnergyBurned(of: workout)?
            .doubleValue(for: .kilocalorie())).flatMap { ($0.isFinite && $0 >= 0) ? $0 : nil }
        let hrStat = workout.statistics(for: HKQuantityType(.heartRate))
        let avgHr = (hrStat?.averageQuantity()?.doubleValue(for: Self.perMinute)).flatMap { $0.isFinite ? $0 : nil }
        let maxHr = (hrStat?.maximumQuantity()?.doubleValue(for: Self.perMinute)).flatMap { $0.isFinite ? $0 : nil }
        let indoor = workout.metadata?[HKMetadataKeyIndoorWorkout] as? Bool

        var details: [String: DetailValue] = [:]
        if let rawName = mapped.rawName {
            details["raw_activity"] = .string(rawName)
        }
        if let userEntered = workout.metadata?[HKMetadataKeyWasUserEntered] as? Bool {
            details["wasUserEntered"] = .bool(userEntered)
        }

        return WorkoutRow(
            externalId: workout.uuid.uuidString,
            activity: mapped.activity,
            startMs: startMs,
            endMs: endMs,
            durationS: durationS,
            utcOffset: tz.offset,
            timeZone: tz.zone,
            distanceM: distanceM,
            activeEnergyKcal: activeEnergyKcal,
            avgHr: avgHr,
            maxHr: maxHr,
            indoor: indoor,
            producerId: producer.id,
            producerName: producer.name,
            device: producer.device,
            details: details.isEmpty ? nil : details
        )
    }

    static func producerInfo(of sample: HKSample) -> (id: String, name: String, device: String?) {
        let bundle = clamped(sample.sourceRevision.source.bundleIdentifier, max: 140)
        let hardware = sample.device.flatMap { clamped($0.hardwareVersion ?? $0.model ?? $0.name, max: 55) }
        let rawId = hardware.map { "\(bundle ?? "unknown")|\($0)" } ?? (bundle ?? "unknown")
        let id = clamped(rawId, max: 200) ?? "unknown"
        let name = clamped(sample.sourceRevision.source.name, max: 200)
            ?? clamped(sample.device?.name, max: 200)
            ?? id
        let device = clamped(sample.device?.name ?? sample.device?.model, max: 200)
        return (id, name, device)
    }

    private static func explicitTimeZone(of sample: HKSample) -> (zone: String?, offset: Int?) {
        guard let rawIdentifier = sample.metadata?[HKMetadataKeyTimeZone] as? String,
              let resolved = HealthDates.resolveMetadataTimeZone(rawIdentifier)
        else { return (nil, nil) }
        let offset = resolved.zone.secondsFromGMT(for: sample.startDate) / 60
        guard (-1080...1080).contains(offset) else { return (nil, nil) }
        return (resolved.iana, offset)
    }

    /// Clamps text to at most `length` UTF-16 code units (matching JS `String.length`
    /// validation on the Mac without splitting emoji / surrogate pairs).
    static func clamped(_ text: String?, max length: Int) -> String? {
        guard let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        if trimmed.utf16.count <= length { return trimmed }
        var out = ""
        var units = 0
        for ch in trimmed {
            let len = ch.utf16.count
            if units + len > length { break }
            out.append(ch)
            units += len
        }
        return out.isEmpty ? nil : out
    }

    private static func legacyTotalDistance(of workout: HKWorkout) -> HKQuantity? {
        (workout as any LegacyWorkoutTotals).totalDistance
    }

    private static func legacyTotalEnergyBurned(of workout: HKWorkout) -> HKQuantity? {
        (workout as any LegacyWorkoutTotals).totalEnergyBurned
    }

    private static func unarchiveAnchor(_ data: Data?) throws(HealthProblem) -> HKQueryAnchor? {
        guard let data else { return nil }
        guard let anchor = try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data) else {
            throw .badAnchor
        }
        return anchor
    }

    private static func classify(_ error: any Error) -> HealthProblem {
        if let problem = error as? HealthProblem { return problem }
        if let hk = error as? HKError {
            switch hk.code {
            case .errorDatabaseInaccessible: return .locked
            case .errorHealthDataUnavailable: return .notAvailable
            default: return .failed
            }
        }
        return .failed
    }
}

/// Bridges HealthKit's non-Sendable Objective-C `HKObserverQueryCompletionHandler`
/// (which Apple documents as thread-safe to invoke from any queue) into Swift 6.
nonisolated private final class UncheckedCompletion: @unchecked Sendable {
    let call: () -> Void
    init(_ call: @escaping () -> Void) { self.call = call }
}

/// Accesses legacy `HKWorkout.totalDistance` and `HKWorkout.totalEnergyBurned` properties
/// (still populated by Strava, Nike, and older watchOS workouts when `statistics(for:)` is nil)
/// without triggering iOS 18+ deprecation warnings.
nonisolated private protocol LegacyWorkoutTotals {
    var totalDistance: HKQuantity? { get }
    var totalEnergyBurned: HKQuantity? { get }
}

extension HKWorkout: LegacyWorkoutTotals {}
