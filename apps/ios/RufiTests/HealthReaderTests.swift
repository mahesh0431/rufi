import Foundation
import HealthKit
import Testing
@testable import Rufi

/// Pure mapping tests verifying HealthKit types, sleep stages, blood pressure pairs,
/// glucose meals, workouts, alerts, and JSON wire payloads match the server contract.
struct HealthReaderTests {
    private let watch = HKDevice(
        name: "Apple Watch", manufacturer: "Apple Inc.", model: "Watch",
        hardwareVersion: "Watch7,5", firmwareVersion: nil, softwareVersion: nil,
        localIdentifier: nil, udiDeviceIdentifier: nil
    )

    @Test func metricRegistriesMatchServerContractsExactly() {
        #expect(SummaryMetric.allCases.map(\.rawValue) == [
            "heart_rate",
            "steps",
            "active_energy",
            "resting_heart_rate",
            "walking_heart_rate_average",
            "hrv_sdnn",
            "spo2",
            "respiratory_rate",
            "vo2_max",
            "wrist_temperature",
            "distance_walking_running",
            "exercise_minutes",
            "flights_climbed",
        ])
        #expect(SummaryMetric.allCases.filter(\.has15m) == [.heartRate, .steps, .activeEnergy])
        #expect(SummaryMetric.spo2.scale == 100.0)

        #expect(ReadingMetric.allCases.map(\.rawValue) == [
            "sleep",
            "blood_pressure",
            "weight",
            "body_fat",
            "blood_glucose",
            "afib_burden",
            "high_heart_rate_alert",
            "low_heart_rate_alert",
            "irregular_rhythm_alert",
            "hypertension_alert",
            "ecg",
        ])
        #expect(SleepStage.allCases.map(\.rawValue) == [
            "in_bed",
            "awake",
            "asleep_unspecified",
            "core",
            "deep",
            "rem",
            "unknown",
        ])

        // Blood pressure requests systolic & diastolic (never HKCorrelationType) for authorization.
        let bpAuth = Set(ReadingMetric.bloodPressure.authorizationTypes)
        #expect(bpAuth == [
            HKQuantityType(.bloodPressureSystolic),
            HKQuantityType(.bloodPressureDiastolic),
        ])
        #expect(ReadingMetric.bloodPressure.observedSampleType == HKQuantityType(.bloodPressureSystolic))
    }

    @Test func mapsSleepStagesBloodPressureGlucoseBodyFatAndAlerts() throws {
        let at = Date(timeIntervalSince1970: 1_796_774_400)
        let later = at.addingTimeInterval(1800)

        // Sleep stage mapping
        #expect(SleepStage.from(rawCategoryValue: HKCategoryValueSleepAnalysis.inBed.rawValue) == .inBed)
        #expect(SleepStage.from(rawCategoryValue: HKCategoryValueSleepAnalysis.awake.rawValue) == .awake)
        #expect(SleepStage.from(rawCategoryValue: HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue) == .asleepUnspecified)
        #expect(SleepStage.from(rawCategoryValue: HKCategoryValueSleepAnalysis.asleepCore.rawValue) == .core)
        #expect(SleepStage.from(rawCategoryValue: HKCategoryValueSleepAnalysis.asleepDeep.rawValue) == .deep)
        #expect(SleepStage.from(rawCategoryValue: HKCategoryValueSleepAnalysis.asleepREM.rawValue) == .rem)
        #expect(SleepStage.from(rawCategoryValue: 999) == .unknown)

        let sleepSample = HKCategorySample(
            type: HKCategoryType(.sleepAnalysis),
            value: HKCategoryValueSleepAnalysis.asleepDeep.rawValue,
            start: at,
            end: later,
            device: watch,
            metadata: [HKMetadataKeyTimeZone: "Asia/Kolkata"]
        )
        let sleepRow = try #require(HealthReader.readingRow(of: sleepSample, metric: .sleep))
        #expect(sleepRow.label == "deep")
        #expect(sleepRow.value == nil)
        #expect(sleepRow.timeZone == "Asia/Kolkata")
        #expect(sleepRow.utcOffset == 330)

        // Blood pressure correlation -> paired systolic (value) & diastolic (value2)
        let sys = HKQuantitySample(
            type: HKQuantityType(.bloodPressureSystolic),
            quantity: HKQuantity(unit: .millimeterOfMercury(), doubleValue: 122),
            start: at, end: at
        )
        let dia = HKQuantitySample(
            type: HKQuantityType(.bloodPressureDiastolic),
            quantity: HKQuantity(unit: .millimeterOfMercury(), doubleValue: 78),
            start: at, end: at
        )
        let bp = HKCorrelation(type: HKCorrelationType(.bloodPressure), start: at, end: at, objects: [sys, dia])
        let bpRow = try #require(HealthReader.readingRow(of: bp, metric: .bloodPressure))
        #expect(bpRow.value == 122)
        #expect(bpRow.value2 == 78)
        #expect(bpRow.label == nil)

        // Body fat percent * 100
        let fat = HKQuantitySample(
            type: HKQuantityType(.bodyFatPercentage),
            quantity: HKQuantity(unit: .percent(), doubleValue: 0.215),
            start: at, end: at
        )
        let fatRow = try #require(HealthReader.readingRow(of: fat, metric: .bodyFat))
        #expect(abs((fatRow.value ?? 0) - 21.5) < 0.001)

        // Blood glucose mg/dL + meal label
        let glucose = HKQuantitySample(
            type: HKQuantityType(.bloodGlucose),
            quantity: HKQuantity(unit: HealthReader.mgPerDl, doubleValue: 94),
            start: at, end: at,
            metadata: [HKMetadataKeyBloodGlucoseMealTime: HKBloodGlucoseMealTime.preprandial.rawValue]
        )
        let glucoseRow = try #require(HealthReader.readingRow(of: glucose, metric: .bloodGlucose))
        #expect(abs((glucoseRow.value ?? 0) - 94) < 0.001)
        #expect(glucoseRow.label == "preprandial")

        // High heart rate alert with threshold metadata
        let highHr = HKCategorySample(
            type: HKCategoryType(.highHeartRateEvent),
            value: HKCategoryValue.notApplicable.rawValue,
            start: at, end: later,
            metadata: [HKMetadataKeyHeartRateEventThreshold: HKQuantity(unit: HealthReader.perMinute, doubleValue: 120)]
        )
        let alertRow = try #require(HealthReader.readingRow(of: highHr, metric: .highHeartRateAlert))
        #expect(alertRow.label == "high_heart_rate")
        #expect(alertRow.value == 120)
    }

    @Test func mapsWorkoutActivitiesAndPreservesRawActivityForOther() {
        #expect(WorkoutActivity.from(.running) == (.running, nil))
        #expect(WorkoutActivity.from(.traditionalStrengthTraining) == (.strengthTraining, nil))
        #expect(WorkoutActivity.from(.functionalStrengthTraining) == (.functionalStrength, nil))
        #expect(WorkoutActivity.from(.highIntensityIntervalTraining) == (.hiit, nil))
        #expect(WorkoutActivity.from(.stairClimbing) == (.stairClimbing, nil))
        #expect(WorkoutActivity.from(.cardioDance) == (.dance, nil))

        let pickleball = WorkoutActivity.from(.pickleball)
        #expect(pickleball.activity == .other)
        #expect(pickleball.rawName == "pickleball")
    }

    @Test func sleepSnapshotMergesOverlappingSourcesAndPicksLatestEpisode() {
        let base = Date(timeIntervalSince1970: 1_796_774_400)
        // Earlier nap (14:00–14:45) + later overnight sleep with two overlapping sources (23:00–06:00).
        let intervals: [(start: Date, end: Date)] = [
            (base, base.addingTimeInterval(45 * 60)), // nap: 45 min
            // Overnight source 1: 23:00–06:00 (420 min)
            (base.addingTimeInterval(9 * 3600), base.addingTimeInterval(16 * 3600)),
            // Overnight source 2 overlapping: 23:15–05:45 (must not double-count!)
            (base.addingTimeInterval(9 * 3600 + 900), base.addingTimeInterval(15 * 3600 + 2700)),
        ]
        #expect(HealthReader.latestSleepEpisodeMinutes(from: intervals) == 420)
    }

    @Test func latestOfACondensedSampleIsItsLastReadingOrNothing() async {
        let start = Date(timeIntervalSince1970: 1_792_548_000)
        let readings: [(value: Double, end: Date)] = [
            (110, start.addingTimeInterval(5)),
            (150, start.addingTimeInterval(10)),
        ]
        struct Locked: Error {}

        let read = await HealthReader.Latest.of(count: 2, value: 130, end: start.addingTimeInterval(10)) { readings }
        let unread = await HealthReader.Latest.of(count: 2, value: 130, end: start.addingTimeInterval(10)) {
            throw Locked()
        }
        let single = await HealthReader.Latest.of(count: 1, value: 64, end: start) { [] }

        #expect(read == .init(value: 150, at: start.addingTimeInterval(10)))
        #expect(unread == nil)
        #expect(single == .init(value: 64, at: start))
    }

    @Test func payloadEncodingOmitsNilOptionalKeysForStrictContractMatch() throws {
        let row = SummaryRow(
            startMs: 1_796_774_400_000,
            endMs: 1_796_775_300_000,
            localDate: nil,
            utcOffset: nil,
            sum: 240,
            avg: nil,
            min: nil,
            max: nil,
            sampleCount: nil
        )
        let slice = SummarySlice(
            metric: .steps,
            grain: .m15,
            rangeStartMs: 1_796_774_400_000,
            rangeEndMs: 1_796_775_300_000,
            rows: [row],
            allowedFrom: .omit,
            historyFrom: nil,
            backfillDone: nil,
            reset: nil
        )
        let payload = DeviceSyncPayload(
            syncId: "sync-1",
            reportingZone: "Asia/Kolkata",
            policyVersion: 1,
            generation: 1,
            summaries: [slice],
            readings: nil,
            workouts: nil
        )
        let data = try payload.encodeJSON()
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(json["readings"] == nil)
        #expect(json["workouts"] == nil)
        let slices = try #require(json["summaries"] as? [[String: Any]])
        let rows = try #require(slices.first?["rows"] as? [[String: Any]])
        let firstRow = try #require(rows.first)
        #expect(firstRow["localDate"] == nil)
        #expect(firstRow["avg"] == nil)
        #expect(firstRow["sum"] as? Double == 240)
        #expect(slices.first?["allowedFrom"] == nil)

        // Explicit `.null` encodes JSON `null` so Mac clears stale `device_sync.allowed_from`.
        let clearedSlice = SummarySlice(
            metric: .steps,
            grain: .m15,
            rangeStartMs: 1_796_774_400_000,
            rangeEndMs: 1_796_775_300_000,
            rows: [row],
            allowedFrom: .null,
            historyFrom: nil,
            backfillDone: nil,
            reset: nil
        )
        let clearedPayload = DeviceSyncPayload(
            syncId: "sync-2",
            reportingZone: "Asia/Kolkata",
            policyVersion: 1,
            generation: 1,
            summaries: [clearedSlice],
            readings: nil,
            workouts: nil
        )
        let clearedData = try clearedPayload.encodeJSON()
        let clearedJSON = try #require(JSONSerialization.jsonObject(with: clearedData) as? [String: Any])
        let clearedSlices = try #require(clearedJSON["summaries"] as? [[String: Any]])
        #expect(clearedSlices.first?.keys.contains("allowedFrom") == true)
        #expect(clearedSlices.first?["allowedFrom"] is NSNull)
    }

    @Test func nonIANATimeZoneKeepsUTCOffsetAndOmitsTimeZoneName() throws {
        let at = Date(timeIntervalSince1970: 1_796_774_400)
        let sample = HKQuantitySample(
            type: HKQuantityType(.bodyMass),
            quantity: HKQuantity(unit: .gramUnit(with: .kilo), doubleValue: 71.2),
            start: at,
            end: at,
            metadata: [HKMetadataKeyTimeZone: "GMT+0530"]
        )
        let row = try #require(HealthReader.readingRow(of: sample, metric: .weight))
        #expect(row.utcOffset == 330)
        #expect(row.timeZone == nil)

        let fixedZone = TimeZone(identifier: "GMT+0530")!
        #expect(HealthDates.canonicalIANAIdentifier(for: fixedZone) == nil)
        let fallback = HealthDates.canonicalReportingZone(from: fixedZone)
        #expect(fallback.secondsFromGMT() == 0)
        #expect(HealthDates.canonicalIANAIdentifier(for: fallback) != nil)
    }

    @Test func clampedLimitsUTF16CodeUnitsWithoutSplittingEmoji() throws {
        // 120 emoji = 240 UTF-16 code units; clamping to 200 UTF-16 units yields 100 intact emoji.
        let emoji = String(repeating: "😀", count: 120)
        let clamped = try #require(HealthReader.clamped(emoji, max: 200))
        #expect(clamped.utf16.count == 200)
        #expect(clamped.count == 100)
    }
}
