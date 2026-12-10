import Foundation
import HealthKit

/// The 13 summary metrics synced into `device_summaries`.
/// Every raw value matches `SUMMARY_METRICS` in `packages/contracts/src/devices.ts`.
nonisolated enum SummaryMetric: String, CaseIterable, Codable, Sendable {
    case heartRate = "heart_rate"
    case steps = "steps"
    case activeEnergy = "active_energy"
    case restingHeartRate = "resting_heart_rate"
    case walkingHeartRateAverage = "walking_heart_rate_average"
    case hrvSdnn = "hrv_sdnn"
    case spo2 = "spo2"
    case respiratoryRate = "respiratory_rate"
    case vo2Max = "vo2_max"
    case wristTemperature = "wrist_temperature"
    case distanceWalkingRunning = "distance_walking_running"
    case exerciseMinutes = "exercise_minutes"
    case flightsClimbed = "flights_climbed"

    enum Aggregation: Sendable {
        case sum
        case discrete
    }

    var aggregation: Aggregation {
        switch self {
        case .steps, .activeEnergy, .distanceWalkingRunning, .exerciseMinutes, .flightsClimbed:
            .sum
        case .heartRate, .restingHeartRate, .walkingHeartRateAverage, .hrvSdnn,
             .spo2, .respiratoryRate, .vo2Max, .wristTemperature:
            .discrete
        }
    }

    /// Whether this metric also syncs UTC-aligned 15-minute buckets.
    var has15m: Bool {
        switch self {
        case .heartRate, .steps, .activeEnergy: true
        default: false
        }
    }

    var grains: [SummaryGrain] {
        has15m ? [.day, .m15] : [.day]
    }

    var label: String {
        switch self {
        case .heartRate: "heart rate"
        case .steps: "steps"
        case .activeEnergy: "active energy"
        case .restingHeartRate: "resting heart rate"
        case .walkingHeartRateAverage: "walking heart rate"
        case .hrvSdnn: "heart rate variability"
        case .spo2: "blood oxygen"
        case .respiratoryRate: "respiratory rate"
        case .vo2Max: "cardio fitness"
        case .wristTemperature: "wrist temperature"
        case .distanceWalkingRunning: "walking and running distance"
        case .exerciseMinutes: "exercise minutes"
        case .flightsClimbed: "flights climbed"
        }
    }

    var displayName: String {
        switch self {
        case .heartRate: "Heart rate"
        case .steps: "Steps"
        case .activeEnergy: "Active energy"
        case .restingHeartRate: "Resting heart rate"
        case .walkingHeartRateAverage: "Walking heart rate"
        case .hrvSdnn: "Heart rate variability"
        case .spo2: "Blood oxygen"
        case .respiratoryRate: "Respiratory rate"
        case .vo2Max: "Cardio fitness"
        case .wristTemperature: "Wrist temperature"
        case .distanceWalkingRunning: "Walking and running distance"
        case .exerciseMinutes: "Exercise minutes"
        case .flightsClimbed: "Flights climbed"
        }
    }

    var quantityTypeIdentifier: HKQuantityTypeIdentifier {
        switch self {
        case .heartRate: .heartRate
        case .steps: .stepCount
        case .activeEnergy: .activeEnergyBurned
        case .restingHeartRate: .restingHeartRate
        case .walkingHeartRateAverage: .walkingHeartRateAverage
        case .hrvSdnn: .heartRateVariabilitySDNN
        case .spo2: .oxygenSaturation
        case .respiratoryRate: .respiratoryRate
        case .vo2Max: .vo2Max
        case .wristTemperature: .appleSleepingWristTemperature
        case .distanceWalkingRunning: .distanceWalkingRunning
        case .exerciseMinutes: .appleExerciseTime
        case .flightsClimbed: .flightsClimbed
        }
    }

    var quantityType: HKQuantityType {
        HKQuantityType(quantityTypeIdentifier)
    }

    var hkUnit: HKUnit {
        switch self {
        case .heartRate, .restingHeartRate, .walkingHeartRateAverage, .respiratoryRate:
            HKUnit.count().unitDivided(by: .minute())
        case .steps, .flightsClimbed:
            .count()
        case .activeEnergy:
            .kilocalorie()
        case .hrvSdnn:
            .secondUnit(with: .milli)
        case .spo2:
            .percent()
        case .vo2Max:
            HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute()))
        case .wristTemperature:
            .degreeCelsius()
        case .distanceWalkingRunning:
            .meter()
        case .exerciseMinutes:
            .minute()
        }
    }

    /// Multiplier from `hkUnit` to the canonical contract unit (`spo2` percent 0–1 -> 0–100).
    var scale: Double {
        self == .spo2 ? 100.0 : 1.0
    }
}

/// Summary rollup grain matching `SummaryGrain` in `packages/contracts/src/devices.ts`.
nonisolated enum SummaryGrain: String, Codable, Sendable {
    case m15 = "15m"
    case day = "day"
}

/// The 11 reading metrics synced into `device_readings`.
/// Every raw value matches `READING_METRICS` in `packages/contracts/src/devices.ts`.
nonisolated enum ReadingMetric: String, CaseIterable, Codable, Sendable {
    case sleep = "sleep"
    case bloodPressure = "blood_pressure"
    case weight = "weight"
    case bodyFat = "body_fat"
    case bloodGlucose = "blood_glucose"
    case afibBurden = "afib_burden"
    case highHeartRateAlert = "high_heart_rate_alert"
    case lowHeartRateAlert = "low_heart_rate_alert"
    case irregularRhythmAlert = "irregular_rhythm_alert"
    case hypertensionAlert = "hypertension_alert"
    case ecg = "ecg"

    var label: String {
        switch self {
        case .sleep: "sleep"
        case .bloodPressure: "blood pressure"
        case .weight: "body weight"
        case .bodyFat: "body fat"
        case .bloodGlucose: "blood glucose"
        case .afibBurden: "AFib burden"
        case .highHeartRateAlert: "high heart rate alerts"
        case .lowHeartRateAlert: "low heart rate alerts"
        case .irregularRhythmAlert: "irregular rhythm alerts"
        case .hypertensionAlert: "hypertension alerts"
        case .ecg: "ECG"
        }
    }

    var displayName: String {
        switch self {
        case .sleep: "Sleep"
        case .bloodPressure: "Blood pressure"
        case .weight: "Body weight"
        case .bodyFat: "Body fat"
        case .bloodGlucose: "Blood glucose"
        case .afibBurden: "AFib burden"
        case .highHeartRateAlert: "High heart rate alerts"
        case .lowHeartRateAlert: "Low heart rate alerts"
        case .irregularRhythmAlert: "Irregular rhythm alerts"
        case .hypertensionAlert: "Hypertension alerts"
        case .ecg: "ECG"
        }
    }

    /// The `HKSampleType` queried by `HKAnchoredObjectQueryDescriptor` (nil if unavailable on this OS).
    var querySampleType: HKSampleType? {
        switch self {
        case .sleep: HKCategoryType(.sleepAnalysis)
        case .bloodPressure: HKCorrelationType(.bloodPressure)
        case .weight: HKQuantityType(.bodyMass)
        case .bodyFat: HKQuantityType(.bodyFatPercentage)
        case .bloodGlucose: HKQuantityType(.bloodGlucose)
        case .afibBurden: HKQuantityType(.atrialFibrillationBurden)
        case .highHeartRateAlert: HKCategoryType(.highHeartRateEvent)
        case .lowHeartRateAlert: HKCategoryType(.lowHeartRateEvent)
        case .irregularRhythmAlert: HKCategoryType(.irregularHeartRhythmEvent)
        case .hypertensionAlert:
            if #available(iOS 26.2, *) {
                HKCategoryType(.hypertensionEvent)
            } else {
                nil
            }
        case .ecg: HKObjectType.electrocardiogramType()
        }
    }

    /// Types passed to `requestAuthorization(toShare:read:)`.
    /// Blood pressure must request its component quantity types, never the correlation type.
    var authorizationTypes: [HKObjectType] {
        switch self {
        case .bloodPressure:
            [HKQuantityType(.bloodPressureSystolic), HKQuantityType(.bloodPressureDiastolic)]
        default:
            querySampleType.map { [$0] } ?? []
        }
    }

    /// The `HKSampleType` passed to `HKObserverQuery`, `enableBackgroundDelivery`,
    /// and `earliestAuthorizedSampleDate` (blood pressure observes systolic).
    var observedSampleType: HKSampleType? {
        switch self {
        case .bloodPressure: HKQuantityType(.bloodPressureSystolic)
        default: querySampleType
        }
    }
}

/// Canonical sleep stages matching `SLEEP_STAGES` in `packages/contracts/src/devices.ts`.
nonisolated enum SleepStage: String, CaseIterable, Codable, Sendable {
    case inBed = "in_bed"
    case awake = "awake"
    case asleepUnspecified = "asleep_unspecified"
    case core = "core"
    case deep = "deep"
    case rem = "rem"
    case unknown = "unknown"

    static func from(rawCategoryValue: Int) -> SleepStage {
        guard let value = HKCategoryValueSleepAnalysis(rawValue: rawCategoryValue) else {
            return .unknown
        }
        switch value {
        case .inBed: return .inBed
        case .awake: return .awake
        case .asleepUnspecified: return .asleepUnspecified
        case .asleepCore: return .core
        case .asleepDeep: return .deep
        case .asleepREM: return .rem
        @unknown default: return .unknown
        }
    }

    var isAsleep: Bool {
        switch self {
        case .asleepUnspecified, .core, .deep, .rem: true
        case .inBed, .awake, .unknown: false
        }
    }
}

/// Canonical vendor-neutral workout activity enum matching `WORKOUT_ACTIVITIES`
/// in `packages/contracts/src/devices.ts`.
nonisolated enum WorkoutActivity: String, CaseIterable, Codable, Sendable {
    case running = "running"
    case walking = "walking"
    case cycling = "cycling"
    case swimming = "swimming"
    case strengthTraining = "strength_training"
    case yoga = "yoga"
    case hiit = "hiit"
    case hiking = "hiking"
    case rowing = "rowing"
    case elliptical = "elliptical"
    case pilates = "pilates"
    case coreTraining = "core_training"
    case mixedCardio = "mixed_cardio"
    case functionalStrength = "functional_strength"
    case cooldown = "cooldown"
    case dance = "dance"
    case badminton = "badminton"
    case tennis = "tennis"
    case cricket = "cricket"
    case basketball = "basketball"
    case soccer = "soccer"
    case stairClimbing = "stair_climbing"
    case other = "other"

    static func from(_ hk: HKWorkoutActivityType) -> (activity: WorkoutActivity, rawName: String?) {
        switch hk {
        case .running: return (.running, nil)
        case .walking: return (.walking, nil)
        case .cycling, .handCycling: return (.cycling, nil)
        case .swimming: return (.swimming, nil)
        case .traditionalStrengthTraining: return (.strengthTraining, nil)
        case .functionalStrengthTraining: return (.functionalStrength, nil)
        case .yoga: return (.yoga, nil)
        case .highIntensityIntervalTraining: return (.hiit, nil)
        case .hiking: return (.hiking, nil)
        case .rowing: return (.rowing, nil)
        case .elliptical: return (.elliptical, nil)
        case .pilates: return (.pilates, nil)
        case .coreTraining: return (.coreTraining, nil)
        case .mixedCardio: return (.mixedCardio, nil)
        case .cooldown: return (.cooldown, nil)
        case .cardioDance, .socialDance: return (.dance, nil)
        case .badminton: return (.badminton, nil)
        case .tennis: return (.tennis, nil)
        case .cricket: return (.cricket, nil)
        case .basketball: return (.basketball, nil)
        case .soccer: return (.soccer, nil)
        case .stairClimbing, .stairs, .stepTraining: return (.stairClimbing, nil)
        default:
            // Deprecated dance (14) maps cleanly to dance without deprecation warnings.
            if hk.rawValue == 14 { return (.dance, nil) }
            return (.other, rawActivityName(hk))
        }
    }

    private static func rawActivityName(_ hk: HKWorkoutActivityType) -> String {
        switch hk {
        case .americanFootball: "american_football"
        case .archery: "archery"
        case .australianFootball: "australian_football"
        case .baseball: "baseball"
        case .bowling: "bowling"
        case .boxing: "boxing"
        case .climbing: "climbing"
        case .crossTraining: "cross_training"
        case .curling: "curling"
        case .equestrianSports: "equestrian_sports"
        case .fencing: "fencing"
        case .fishing: "fishing"
        case .golf: "golf"
        case .gymnastics: "gymnastics"
        case .handball: "handball"
        case .hockey: "hockey"
        case .hunting: "hunting"
        case .lacrosse: "lacrosse"
        case .martialArts: "martial_arts"
        case .mindAndBody: "mind_and_body"
        case .paddleSports: "paddle_sports"
        case .play: "play"
        case .preparationAndRecovery: "preparation_and_recovery"
        case .racquetball: "racquetball"
        case .rugby: "rugby"
        case .sailing: "sailing"
        case .skatingSports: "skating_sports"
        case .snowSports: "snow_sports"
        case .softball: "softball"
        case .squash: "squash"
        case .surfingSports: "surfing_sports"
        case .tableTennis: "table_tennis"
        case .trackAndField: "track_and_field"
        case .volleyball: "volleyball"
        case .waterFitness: "water_fitness"
        case .waterPolo: "water_polo"
        case .waterSports: "water_sports"
        case .wrestling: "wrestling"
        case .barre: "barre"
        case .crossCountrySkiing: "cross_country_skiing"
        case .downhillSkiing: "downhill_skiing"
        case .flexibility: "flexibility"
        case .jumpRope: "jump_rope"
        case .kickboxing: "kickboxing"
        case .snowboarding: "snowboarding"
        case .wheelchairWalkPace: "wheelchair_walk_pace"
        case .wheelchairRunPace: "wheelchair_run_pace"
        case .taiChi: "tai_chi"
        case .discSports: "disc_sports"
        case .fitnessGaming: "fitness_gaming"
        case .pickleball: "pickleball"
        case .swimBikeRun: "swim_bike_run"
        case .transition: "transition"
        case .underwaterDiving: "underwater_diving"
        default: "hk_\(hk.rawValue)"
        }
    }
}

/// Canonical ECG classification label.
nonisolated enum ECGClassificationLabel {
    static func from(_ classification: HKElectrocardiogram.Classification) -> String {
        switch classification {
        case .sinusRhythm: "sinus_rhythm"
        case .atrialFibrillation: "atrial_fibrillation"
        case .inconclusiveLowHeartRate: "inconclusive_low_heart_rate"
        case .inconclusiveHighHeartRate: "inconclusive_high_heart_rate"
        case .inconclusivePoorReading: "inconclusive_poor_reading"
        case .inconclusiveOther: "inconclusive_other"
        case .notSet: "not_set"
        case .unrecognized: "unrecognized"
        @unknown default: "unrecognized"
        }
    }

    static func symptoms(_ status: HKElectrocardiogram.SymptomsStatus) -> String {
        switch status {
        case .notSet: "not_set"
        case .none: "none"
        case .present: "present"
        @unknown default: "not_set"
        }
    }
}

// MARK: - Wire Contract Types (`POST /api/device/sync`)

nonisolated enum DetailValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else {
            self = .string(try container.decode(String.self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(v): try container.encode(v)
        case let .number(v): try container.encode(v)
        case let .bool(v): try container.encode(v)
        case .null: try container.encodeNil()
        }
    }
}

nonisolated struct SummaryRow: Codable, Equatable, Sendable {
    let startMs: Int64
    let endMs: Int64
    let localDate: String?
    let utcOffset: Int?
    let sum: Double?
    let avg: Double?
    let min: Double?
    let max: Double?
    let sampleCount: Int?
}

/// Distinguishes an omitted JSON key (`.omit`) from an explicit JSON `null` (`.null`)
/// and a concrete string value (`.value`). Matches Effect Schema `optionalKey(NullOr(...))`.
nonisolated enum NullableField<Value: Codable & Equatable & Sendable>: Equatable, Sendable {
    case omit
    case null
    case value(Value)
}

nonisolated struct SummarySlice: Codable, Equatable, Sendable {
    let metric: SummaryMetric
    let grain: SummaryGrain
    let rangeStartMs: Int64
    let rangeEndMs: Int64
    let rows: [SummaryRow]
    let allowedFrom: NullableField<String>
    let historyFrom: String?
    let backfillDone: Bool?
    let reset: Bool?

    init(
        metric: SummaryMetric,
        grain: SummaryGrain,
        rangeStartMs: Int64,
        rangeEndMs: Int64,
        rows: [SummaryRow],
        allowedFrom: NullableField<String> = .omit,
        historyFrom: String?,
        backfillDone: Bool?,
        reset: Bool?
    ) {
        self.metric = metric
        self.grain = grain
        self.rangeStartMs = rangeStartMs
        self.rangeEndMs = rangeEndMs
        self.rows = rows
        self.allowedFrom = allowedFrom
        self.historyFrom = historyFrom
        self.backfillDone = backfillDone
        self.reset = reset
    }

    private enum CodingKeys: String, CodingKey {
        case metric, grain, rangeStartMs, rangeEndMs, rows, allowedFrom, historyFrom, backfillDone, reset
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        metric = try c.decode(SummaryMetric.self, forKey: .metric)
        grain = try c.decode(SummaryGrain.self, forKey: .grain)
        rangeStartMs = try c.decode(Int64.self, forKey: .rangeStartMs)
        rangeEndMs = try c.decode(Int64.self, forKey: .rangeEndMs)
        rows = try c.decode([SummaryRow].self, forKey: .rows)
        if c.contains(.allowedFrom) {
            if try c.decodeNil(forKey: .allowedFrom) {
                allowedFrom = .null
            } else {
                allowedFrom = .value(try c.decode(String.self, forKey: .allowedFrom))
            }
        } else {
            allowedFrom = .omit
        }
        historyFrom = try c.decodeIfPresent(String.self, forKey: .historyFrom)
        backfillDone = try c.decodeIfPresent(Bool.self, forKey: .backfillDone)
        reset = try c.decodeIfPresent(Bool.self, forKey: .reset)
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(metric, forKey: .metric)
        try c.encode(grain, forKey: .grain)
        try c.encode(rangeStartMs, forKey: .rangeStartMs)
        try c.encode(rangeEndMs, forKey: .rangeEndMs)
        try c.encode(rows, forKey: .rows)
        switch allowedFrom {
        case .omit: break
        case .null: try c.encodeNil(forKey: .allowedFrom)
        case let .value(v): try c.encode(v, forKey: .allowedFrom)
        }
        try c.encodeIfPresent(historyFrom, forKey: .historyFrom)
        try c.encodeIfPresent(backfillDone, forKey: .backfillDone)
        try c.encodeIfPresent(reset, forKey: .reset)
    }
}

nonisolated struct ReadingRow: Codable, Equatable, Sendable {
    let externalId: String
    let startMs: Int64
    let endMs: Int64
    let utcOffset: Int?
    let timeZone: String?
    let value: Double?
    let value2: Double?
    let label: String?
    let producerId: String
    let producerName: String
    let device: String?
    let details: [String: DetailValue]?
}

nonisolated struct ReadingSlice: Codable, Equatable, Sendable {
    let metric: ReadingMetric
    let upsert: [ReadingRow]
    let delete: [String]
    let allowedFrom: NullableField<String>
    let historyFrom: String?
    let backfillDone: Bool?
    let reset: Bool?

    init(
        metric: ReadingMetric,
        upsert: [ReadingRow],
        delete: [String],
        allowedFrom: NullableField<String> = .omit,
        historyFrom: String?,
        backfillDone: Bool?,
        reset: Bool?
    ) {
        self.metric = metric
        self.upsert = upsert
        self.delete = delete
        self.allowedFrom = allowedFrom
        self.historyFrom = historyFrom
        self.backfillDone = backfillDone
        self.reset = reset
    }

    private enum CodingKeys: String, CodingKey {
        case metric, upsert, delete, allowedFrom, historyFrom, backfillDone, reset
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        metric = try c.decode(ReadingMetric.self, forKey: .metric)
        upsert = try c.decode([ReadingRow].self, forKey: .upsert)
        delete = try c.decode([String].self, forKey: .delete)
        if c.contains(.allowedFrom) {
            if try c.decodeNil(forKey: .allowedFrom) {
                allowedFrom = .null
            } else {
                allowedFrom = .value(try c.decode(String.self, forKey: .allowedFrom))
            }
        } else {
            allowedFrom = .omit
        }
        historyFrom = try c.decodeIfPresent(String.self, forKey: .historyFrom)
        backfillDone = try c.decodeIfPresent(Bool.self, forKey: .backfillDone)
        reset = try c.decodeIfPresent(Bool.self, forKey: .reset)
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(metric, forKey: .metric)
        try c.encode(upsert, forKey: .upsert)
        try c.encode(delete, forKey: .delete)
        switch allowedFrom {
        case .omit: break
        case .null: try c.encodeNil(forKey: .allowedFrom)
        case let .value(v): try c.encode(v, forKey: .allowedFrom)
        }
        try c.encodeIfPresent(historyFrom, forKey: .historyFrom)
        try c.encodeIfPresent(backfillDone, forKey: .backfillDone)
        try c.encodeIfPresent(reset, forKey: .reset)
    }
}

nonisolated struct WorkoutRow: Codable, Equatable, Sendable {
    let externalId: String
    let activity: WorkoutActivity
    let startMs: Int64
    let endMs: Int64
    let durationS: Double
    let utcOffset: Int?
    let timeZone: String?
    let distanceM: Double?
    let activeEnergyKcal: Double?
    let avgHr: Double?
    let maxHr: Double?
    let indoor: Bool?
    let producerId: String
    let producerName: String
    let device: String?
    let details: [String: DetailValue]?
}

nonisolated struct WorkoutSlice: Codable, Equatable, Sendable {
    let upsert: [WorkoutRow]
    let delete: [String]
    let allowedFrom: NullableField<String>
    let historyFrom: String?
    let backfillDone: Bool?
    let reset: Bool?

    init(
        upsert: [WorkoutRow],
        delete: [String],
        allowedFrom: NullableField<String> = .omit,
        historyFrom: String?,
        backfillDone: Bool?,
        reset: Bool?
    ) {
        self.upsert = upsert
        self.delete = delete
        self.allowedFrom = allowedFrom
        self.historyFrom = historyFrom
        self.backfillDone = backfillDone
        self.reset = reset
    }

    private enum CodingKeys: String, CodingKey {
        case upsert, delete, allowedFrom, historyFrom, backfillDone, reset
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        upsert = try c.decode([WorkoutRow].self, forKey: .upsert)
        delete = try c.decode([String].self, forKey: .delete)
        if c.contains(.allowedFrom) {
            if try c.decodeNil(forKey: .allowedFrom) {
                allowedFrom = .null
            } else {
                allowedFrom = .value(try c.decode(String.self, forKey: .allowedFrom))
            }
        } else {
            allowedFrom = .omit
        }
        historyFrom = try c.decodeIfPresent(String.self, forKey: .historyFrom)
        backfillDone = try c.decodeIfPresent(Bool.self, forKey: .backfillDone)
        reset = try c.decodeIfPresent(Bool.self, forKey: .reset)
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(upsert, forKey: .upsert)
        try c.encode(delete, forKey: .delete)
        switch allowedFrom {
        case .omit: break
        case .null: try c.encodeNil(forKey: .allowedFrom)
        case let .value(v): try c.encode(v, forKey: .allowedFrom)
        }
        try c.encodeIfPresent(historyFrom, forKey: .historyFrom)
        try c.encodeIfPresent(backfillDone, forKey: .backfillDone)
        try c.encodeIfPresent(reset, forKey: .reset)
    }
}

nonisolated struct DeviceSyncPayload: Codable, Equatable, Sendable {
    static let currentPolicyVersion = 1

    let syncId: String
    let reportingZone: String?
    let policyVersion: Int
    let generation: Int?
    let summaries: [SummarySlice]?
    let readings: [ReadingSlice]?
    let workouts: WorkoutSlice?

    func encodeJSON() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        encoder.nonConformingFloatEncodingStrategy = .throw
        return try encoder.encode(self)
    }
}

// MARK: - Date & Metric Key Helpers

nonisolated enum HealthDates {
    static let bucket15mMs: Int64 = 900_000
    private static let knownIANAIdentifiers = Set(TimeZone.knownTimeZoneIdentifiers)

    /// Returns a valid IANA time zone identifier (accepted by Node's `Intl.DateTimeFormat`)
    /// for `zone`, or `nil` for fixed-offset / non-IANA identifiers like `"GMT+0530"`.
    /// Note: Apple's `knownTimeZoneIdentifiers` lists legacy canonical names (`Asia/Calcutta`),
    /// while valid IANA aliases (`Asia/Kolkata`, `Etc/UTC`) also contain `"/"`.
    static func canonicalIANAIdentifier(for zone: TimeZone) -> String? {
        let id = zone.identifier
        if id == "UTC" || id == "GMT" || knownIANAIdentifiers.contains(id) || id.contains("/") {
            return id
        }
        return nil
    }

    /// Resolves a raw HealthKit `HKMetadataKeyTimeZone` string: always preserves the
    /// `TimeZone` for computing `utcOffset`, while emitting `iana` ONLY when canonical.
    /// Canonicalizes abbreviations (e.g. `"IST"` -> `"Asia/Kolkata"`, `"BST"` -> `"Europe/London"`)
    /// and omits fixed-offset identifiers like `"GMT+0530"`.
    static func resolveMetadataTimeZone(_ raw: String) -> (zone: TimeZone, iana: String?)? {
        if !raw.contains("/"), raw != "UTC", raw != "GMT",
           let mapped = TimeZone.abbreviationDictionary[raw],
           let tz = TimeZone(identifier: mapped) {
            return (tz, canonicalIANAIdentifier(for: tz))
        }
        if let tz = TimeZone(identifier: raw) {
            return (tz, canonicalIANAIdentifier(for: tz))
        }
        if let tz = TimeZone(abbreviation: raw) {
            return (tz, canonicalIANAIdentifier(for: tz))
        }
        return nil
    }

    /// Returns a guaranteed IANA `TimeZone` (falling back to UTC/GMT if the current zone isn't IANA).
    static func canonicalReportingZone(from zone: TimeZone) -> TimeZone {
        if let iana = canonicalIANAIdentifier(for: zone), let valid = TimeZone(identifier: iana) {
            return valid
        }
        return TimeZone(identifier: "UTC")!
    }

    static func gregorian(in zone: TimeZone) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        return cal
    }

    static func epochMs(_ date: Date) -> Int64 {
        max(0, Int64((date.timeIntervalSince1970 * 1000.0).rounded()))
    }

    static func floor15mMs(_ ms: Int64) -> Int64 {
        let clamped = max(0, ms)
        return (clamped / bucket15mMs) * bucket15mMs
    }

    static func ceil15mMs(_ ms: Int64) -> Int64 {
        let clamped = max(0, ms)
        return ((clamped + bucket15mMs - 1) / bucket15mMs) * bucket15mMs
    }

    static func isoUTC(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    static func localDate(of date: Date, in zone: TimeZone) -> String {
        let comps = gregorian(in: zone).dateComponents([.year, .month, .day], from: date)
        let y = comps.year ?? 1970
        let m = comps.month ?? 1
        let d = comps.day ?? 1
        return String(format: "%04d-%02d-%02d", y, m, d)
    }

    static func startOfLocalDate(_ localDate: String, in zone: TimeZone) -> Date? {
        let parts = localDate.split(separator: "-")
        guard parts.count == 3,
              let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2])
        else { return nil }
        var comps = DateComponents()
        comps.calendar = gregorian(in: zone)
        comps.timeZone = zone
        comps.year = y
        comps.month = m
        comps.day = d
        comps.hour = 0
        comps.minute = 0
        comps.second = 0
        return gregorian(in: zone).date(from: comps)
    }

    static func addDays(_ days: Int, to localDate: String, in zone: TimeZone) -> String {
        let cal = gregorian(in: zone)
        guard let start = startOfLocalDate(localDate, in: zone),
              let moved = cal.date(byAdding: .day, value: days, to: start)
        else { return localDate }
        return Self.localDate(of: moved, in: zone)
    }

    static func addMonths(_ months: Int, to localDate: String, in zone: TimeZone) -> String {
        let cal = gregorian(in: zone)
        guard let start = startOfLocalDate(localDate, in: zone),
              let moved = cal.date(byAdding: .month, value: months, to: start)
        else { return localDate }
        return Self.localDate(of: moved, in: zone)
    }

    /// Formats `"2024-03-15"` as `"Mar 2024"` for calm backfill status lines.
    static func monthLabel(for localDate: String, in zone: TimeZone) -> String {
        guard let date = startOfLocalDate(localDate, in: zone) else { return localDate }
        var style = Date.FormatStyle.dateTime.month(.abbreviated).year()
        style.timeZone = zone
        return date.formatted(style)
    }
}

nonisolated enum HealthMetricKey {
    static let workout = "workout"

    /// Human-readable display name for any v1 metric key (summaries, readings, workouts).
    static func displayName(for metricKey: String) -> String {
        if let summary = SummaryMetric(rawValue: metricKey) {
            return summary.displayName
        }
        if let reading = ReadingMetric(rawValue: metricKey) {
            return reading.displayName
        }
        if metricKey == workout {
            return "Workouts"
        }
        return metricKey.replacingOccurrences(of: "_", with: " ").capitalized
    }

    static var allAuthorizedTypes: Set<HKObjectType> {
        var types = Set<HKObjectType>()
        for m in SummaryMetric.allCases { types.insert(m.quantityType) }
        for m in ReadingMetric.allCases {
            for t in m.authorizationTypes { types.insert(t) }
        }
        types.insert(HKObjectType.workoutType())
        return types
    }

    /// Every `(metricKey, sampleType)` pair that supports `HKObserverQuery`,
    /// `enableBackgroundDelivery`, and `earliestAuthorizedSampleDate`.
    static var observableTypes: [(key: String, type: HKSampleType)] {
        var list: [(String, HKSampleType)] = []
        for m in SummaryMetric.allCases {
            list.append((m.rawValue, m.quantityType))
        }
        for m in ReadingMetric.allCases {
            if let t = m.observedSampleType {
                list.append((m.rawValue, t))
            }
        }
        list.append((workout, HKObjectType.workoutType()))
        return list
    }
}
