import HealthKit
import SwiftUI

/// Rufi Seed: writes fictional multi-metric health data into the Simulator's
/// Apple Health for trying Device Data v2 sync. Simulator only, never published.
@main
struct RufiSeedApp: App {
    var body: some Scene {
        WindowGroup { SeedView() }
    }
}

struct SeedView: View {
    @State private var said = "Fictional data, for this Simulator only."
    @State private var busy = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    button("Write a Week of Health Data", "heart") { try await Seed.week() }
                    button("Rewrite Today's Resting Heart Rate", "arrow.clockwise") { try await Seed.rewriteToday() }
                    button("Clear Seeded Data", "trash") { try await Seed.clear() }
                } footer: {
                    Text("Writes 7 days of fictional heart rate, steps, active energy, resting heart rate, overlapping two-source sleep stages, blood pressure, weight, glucose, and workouts.")
                }
                Section {
                    Text(said).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Rufi Seed")
            .disabled(busy)
        }
    }

    private func button(_ title: String, _ symbol: String, _ step: @escaping () async throws -> String) -> some View {
        Button(title, systemImage: symbol) {
            busy = true
            Task {
                do { said = try await step() } catch { said = "Couldn't: \(error.localizedDescription)" }
                busy = false
            }
        }
    }
}

/// Fictional HealthKit samples tagged with `RufiSeed` metadata for Simulator smoke runs.
enum Seed {
    private static let store = HKHealthStore()
    private static let heartRate = HKQuantityType(.heartRate)
    private static let steps = HKQuantityType(.stepCount)
    private static let activeEnergy = HKQuantityType(.activeEnergyBurned)
    private static let resting = HKQuantityType(.restingHeartRate)
    private static let hrv = HKQuantityType(.heartRateVariabilitySDNN)
    private static let spo2 = HKQuantityType(.oxygenSaturation)
    private static let distance = HKQuantityType(.distanceWalkingRunning)
    private static let exercise = HKQuantityType(.appleExerciseTime)
    private static let flights = HKQuantityType(.flightsClimbed)
    private static let sleep = HKCategoryType(.sleepAnalysis)
    private static let systolic = HKQuantityType(.bloodPressureSystolic)
    private static let diastolic = HKQuantityType(.bloodPressureDiastolic)
    private static let weight = HKQuantityType(.bodyMass)
    private static let bodyFat = HKQuantityType(.bodyFatPercentage)
    private static let glucose = HKQuantityType(.bloodGlucose)
    private static let workout = HKObjectType.workoutType()

    private static let perMinute = HKUnit.count().unitDivided(by: .minute())
    private static let mgPerDl = HKUnit.gramUnit(with: .milli).unitDivided(by: .literUnit(with: .deci))

    private static let watch = HKDevice(
        name: "Apple Watch", manufacturer: "Apple Inc.", model: "Watch",
        hardwareVersion: "Watch7,5", firmwareVersion: nil, softwareVersion: nil,
        localIdentifier: nil, udiDeviceIdentifier: nil
    )
    private static let phone = HKDevice(
        name: "iPhone", manufacturer: "Apple Inc.", model: "iPhone",
        hardwareVersion: "iPhone17,1", firmwareVersion: nil, softwareVersion: nil,
        localIdentifier: nil, udiDeviceIdentifier: nil
    )
    private static let cuff = HKDevice(
        name: "Omron Cuff", manufacturer: "Omron", model: "BP7250",
        hardwareVersion: "BP-1", firmwareVersion: nil, softwareVersion: nil,
        localIdentifier: nil, udiDeviceIdentifier: nil
    )

    private static let mark = "RufiSeed"
    private static let zone = "Asia/Kolkata"

    private static var shareTypes: Set<HKSampleType> {
        [
            heartRate, steps, activeEnergy, resting, hrv, spo2, distance, exercise, flights,
            sleep, systolic, diastolic, weight, bodyFat, glucose, workout,
        ]
    }

    private static func allowed() async throws {
        try await store.requestAuthorization(toShare: shareTypes, read: [])
    }

    private static func bpm(_ value: Double) -> HKQuantity { HKQuantity(unit: perMinute, doubleValue: value) }

    static func week() async throws -> String {
        try await allowed()
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: .now)
        var samples: [HKObject] = []

        for day in 0..<7 {
            guard let start = calendar.date(byAdding: .day, value: -day, to: today) else { continue }
            let meta: [String: Any] = [mark: "week", HKMetadataKeyTimeZone: zone]

            // Heart rate, steps, and active energy every 15 minutes across the day.
            for slot in 0..<96 {
                let at = start.addingTimeInterval(Double(slot) * 900)
                let end = at.addingTimeInterval(900)
                if at > .now { break }

                let hr = (62 + 12 * sin(Double(slot) / 96 * 2 * .pi) + Double((slot * 5 + day) % 6)).rounded()
                samples.append(HKQuantitySample(type: heartRate, quantity: bpm(hr), start: at, end: at,
                                                device: watch, metadata: meta))

                // Daytime activity (07:00–22:00).
                if (28..<88).contains(slot) {
                    let stepCount = Double(45 + ((slot * 13 + day * 17) % 140))
                    samples.append(HKQuantitySample(type: steps, quantity: HKQuantity(unit: .count(), doubleValue: stepCount),
                                                    start: at, end: min(end, .now), device: watch, metadata: meta))
                    let kcal = Double(4 + ((slot * 7 + day * 3) % 14))
                    samples.append(HKQuantitySample(type: activeEnergy, quantity: HKQuantity(unit: .kilocalorie(), doubleValue: kcal),
                                                    start: at, end: min(end, .now), device: watch, metadata: meta))
                }
            }

            // Daily summary metrics (resting HR, HRV, SpO2, distance, exercise minutes, flights).
            if day > 0 {
                samples.append(HKQuantitySample(type: resting, quantity: bpm(Double(56 + day % 4)),
                                                start: start, end: start.addingTimeInterval(86_399),
                                                device: watch, metadata: meta))
            }
            let morning = start.addingTimeInterval(7 * 3600)
            if morning < .now {
                samples.append(HKQuantitySample(type: hrv, quantity: HKQuantity(unit: .secondUnit(with: .milli), doubleValue: Double(42 + day * 2)),
                                                start: morning, end: morning, device: watch, metadata: meta))
                samples.append(HKQuantitySample(type: spo2, quantity: HKQuantity(unit: .percent(), doubleValue: 0.97 + Double(day % 2) * 0.01),
                                                start: morning, end: morning, device: watch, metadata: meta))
                samples.append(HKQuantitySample(type: distance, quantity: HKQuantity(unit: .meter(), doubleValue: Double(4200 + day * 450)),
                                                start: morning, end: morning.addingTimeInterval(3600), device: watch, metadata: meta))
                samples.append(HKQuantitySample(type: exercise, quantity: HKQuantity(unit: .minute(), doubleValue: Double(25 + day * 3)),
                                                start: morning, end: morning.addingTimeInterval(1800), device: watch, metadata: meta))
                samples.append(HKQuantitySample(type: flights, quantity: HKQuantity(unit: .count(), doubleValue: Double(6 + day)),
                                                start: morning, end: morning.addingTimeInterval(1800), device: watch, metadata: meta))
            }

            // Overlapping two-source sleep night (prior 23:15 -> 06:45):
            // Watch writes staged core/deep/rem/awake; iPhone writes overlapping in_bed + asleep_unspecified.
            let bedStart = start.addingTimeInterval(-45 * 60) // 23:15 prior evening
            let wakeEnd = start.addingTimeInterval(6 * 3600 + 45 * 60) // 06:45
            if wakeEnd < .now {
                samples.append(HKCategorySample(type: sleep, value: HKCategoryValueSleepAnalysis.inBed.rawValue,
                                                start: bedStart, end: wakeEnd, device: phone, metadata: meta))
                samples.append(HKCategorySample(type: sleep, value: HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue,
                                                start: bedStart.addingTimeInterval(15 * 60),
                                                end: wakeEnd.addingTimeInterval(-10 * 60),
                                                device: phone, metadata: meta))

                let stages: [(HKCategoryValueSleepAnalysis, TimeInterval, TimeInterval)] = [
                    (.asleepCore, 15 * 60, 120 * 60),
                    (.asleepDeep, 120 * 60, 210 * 60),
                    (.asleepREM, 210 * 60, 290 * 60),
                    (.awake, 290 * 60, 305 * 60),
                    (.asleepCore, 305 * 60, 385 * 60),
                    (.asleepREM, 385 * 60, 440 * 60),
                ]
                for (stage, offsetStart, offsetEnd) in stages {
                    samples.append(HKCategorySample(
                        type: sleep,
                        value: stage.rawValue,
                        start: bedStart.addingTimeInterval(offsetStart),
                        end: bedStart.addingTimeInterval(offsetEnd),
                        device: watch,
                        metadata: meta
                    ))
                }
            }

            // Clinical readings: blood pressure, weight, body fat, fasting & post-meal glucose.
            let checkAt = start.addingTimeInterval(8 * 3600)
            if checkAt < .now {
                if day % 2 == 0 {
                    let sys = HKQuantitySample(type: systolic, quantity: HKQuantity(unit: .millimeterOfMercury(), doubleValue: Double(118 + day)),
                                               start: checkAt, end: checkAt, device: cuff, metadata: meta)
                    let dia = HKQuantitySample(type: diastolic, quantity: HKQuantity(unit: .millimeterOfMercury(), doubleValue: Double(76 + day % 3)),
                                               start: checkAt, end: checkAt, device: cuff, metadata: meta)
                    samples.append(HKCorrelation(type: HKCorrelationType(.bloodPressure), start: checkAt, end: checkAt,
                                                 objects: [sys, dia], device: cuff, metadata: meta))
                }
                if day == 0 || day == 3 || day == 6 {
                    samples.append(HKQuantitySample(type: weight, quantity: HKQuantity(unit: .gramUnit(with: .kilo), doubleValue: 71.4 - Double(day) * 0.1),
                                                    start: checkAt, end: checkAt, device: phone, metadata: meta))
                    samples.append(HKQuantitySample(type: bodyFat, quantity: HKQuantity(unit: .percent(), doubleValue: 0.195),
                                                    start: checkAt, end: checkAt, device: phone, metadata: meta))
                }
                var fastingMeta = meta
                fastingMeta[HKMetadataKeyBloodGlucoseMealTime] = HKBloodGlucoseMealTime.preprandial.rawValue
                samples.append(HKQuantitySample(type: glucose, quantity: HKQuantity(unit: mgPerDl, doubleValue: Double(92 + day)),
                                                start: checkAt, end: checkAt, device: phone, metadata: fastingMeta))
                let postMealAt = start.addingTimeInterval(14 * 3600)
                if postMealAt < .now {
                    var postMeta = meta
                    postMeta[HKMetadataKeyBloodGlucoseMealTime] = HKBloodGlucoseMealTime.postprandial.rawValue
                    samples.append(HKQuantitySample(type: glucose, quantity: HKQuantity(unit: mgPerDl, doubleValue: Double(128 + day * 2)),
                                                    start: postMealAt, end: postMealAt, device: phone, metadata: postMeta))
                }
            }
        }

        try await store.save(samples)

        // Seed 3 workouts across the past week using HKWorkoutBuilder.
        let workoutSpecs: [(dayOffset: Int, activity: HKWorkoutActivityType, minutes: Double, distanceM: Double?, kcal: Double, indoor: Bool)] = [
            (-1, .running, 34, 5200, 340, false),
            (-3, .traditionalStrengthTraining, 45, nil, 240, true),
            (-5, .cycling, 50, 14500, 420, false),
        ]
        for spec in workoutSpecs {
            guard let dayStart = calendar.date(byAdding: .day, value: spec.dayOffset, to: today) else { continue }
            let wStart = dayStart.addingTimeInterval(18 * 3600)
            let wEnd = wStart.addingTimeInterval(spec.minutes * 60)
            let config = HKWorkoutConfiguration()
            config.activityType = spec.activity
            config.locationType = spec.indoor ? .indoor : .outdoor
            let builder = HKWorkoutBuilder(healthStore: store, configuration: config, device: watch)
            try await builder.beginCollection(at: wStart)
            var wSamples: [HKSample] = [
                HKQuantitySample(type: activeEnergy, quantity: HKQuantity(unit: .kilocalorie(), doubleValue: spec.kcal),
                                 start: wStart, end: wEnd, device: watch, metadata: [mark: "workout"]),
                HKQuantitySample(type: heartRate, quantity: bpm(142), start: wStart.addingTimeInterval(600),
                                 end: wStart.addingTimeInterval(600), device: watch, metadata: [mark: "workout"]),
                HKQuantitySample(type: heartRate, quantity: bpm(168), start: wStart.addingTimeInterval(1200),
                                 end: wStart.addingTimeInterval(1200), device: watch, metadata: [mark: "workout"]),
            ]
            if let dist = spec.distanceM {
                let distType = spec.activity == .cycling
                    ? HKQuantityType(.distanceCycling)
                    : HKQuantityType(.distanceWalkingRunning)
                wSamples.append(HKQuantitySample(type: distType, quantity: HKQuantity(unit: .meter(), doubleValue: dist),
                                                 start: wStart, end: wEnd, device: watch, metadata: [mark: "workout"]))
            }
            try await builder.addSamples(wSamples)
            try await builder.endCollection(at: wEnd)
            try await builder.addMetadata([
                mark: "workout",
                HKMetadataKeyTimeZone: zone,
                HKMetadataKeyIndoorWorkout: spec.indoor,
            ])
            _ = try await builder.finishWorkout()
        }

        _ = try await rewriteToday()
        return "Wrote 7 days of heart rate, steps, energy, 2-source sleep, BP, weight, glucose, and 3 workouts."
    }

    static func rewriteToday() async throws -> String {
        try await allowed()
        let start = Calendar.current.startOfDay(for: .now)
        _ = try await store.deleteObjects(
            of: resting,
            predicate: HKQuery.predicateForObjects(withMetadataKey: mark, allowedValues: ["today"])
        )
        let value = Double(Int.random(in: 55...60))
        try await store.save(HKQuantitySample(
            type: resting,
            quantity: bpm(value),
            start: start,
            end: .now,
            device: watch,
            metadata: [mark: "today", HKMetadataKeyTimeZone: zone]
        ))
        return "Today's resting heart rate is now \(Int(value))."
    }

    static func clear() async throws -> String {
        try await allowed()
        let pred = HKQuery.predicateForObjects(withMetadataKey: mark, allowedValues: ["week", "today", "workout"])
        var total = 0
        for type in shareTypes {
            if let removed = try? await store.deleteObjects(of: type, predicate: pred) {
                total += removed
            }
        }
        return "Removed \(total) seeded samples."
    }
}
