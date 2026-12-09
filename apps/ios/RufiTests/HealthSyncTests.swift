import Foundation
import Synchronization
import Testing
@testable import Rufi

/// Unit tests for the v2 `HealthSync` coordinator:
/// anchor-after-ACK, locked-phone deferral + unlock retry, observer completionHandler
/// guarantee on error & timeout, newest-first backfill resumption,
/// `earliestAuthorizedSampleDate` anchor reset, Read History Again, and unpair cleanup.
struct HealthSyncTests {
    private let utc = TimeZone(identifier: "UTC")!
    private let fixedNow = Date(timeIntervalSince1970: 1_796_860_800) // 2026-12-10T00:00:00Z

    private func freshMemory() -> HealthMemory {
        HealthMemory(defaults: UserDefaults(suiteName: "health-\(UUID())")!, app: "app-asha")
    }

    nonisolated private static func okAnswer() -> Door.SyncAnswer {
        Door.SyncAnswer(
            ok: true,
            syncedAt: "2026-12-10T00:00:00.000Z",
            counts: .init(summaries: 1, readings: 1, workouts: 0, deleted: 0),
            guarded: []
        )
    }

    nonisolated private static func sampleReading(_ id: String, metric: ReadingMetric = .weight) -> ReadingRow {
        ReadingRow(
            externalId: id,
            startMs: 1_796_774_400_000,
            endMs: 1_796_774_400_000,
            utcOffset: 0,
            timeZone: "UTC",
            value: metric == .sleep ? nil : 70.0,
            value2: nil,
            label: metric == .sleep ? "core" : nil,
            producerId: "com.apple.health",
            producerName: "Apple Health",
            device: "iPhone",
            details: nil
        )
    }

    @Test(arguments: [
        Door.Problem.unreachable,
        .unpaired,
        .mismatch,
        .refused("Rufi on your Mac couldn't store this."),
    ])
    func anchorsAdvanceOnlyAfter200OK(problem: Door.Problem) async {
        let memory = freshMemory()
        let reader = StubHealthReader()
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .sleep, anchor == nil {
                return ReadingPage(upsert: [Self.sampleReading("s-1", metric: .sleep)], deleted: [], anchor: Data("sleep-a1".utf8))
            }
            if metric == .weight, anchor == nil {
                return ReadingPage(upsert: [Self.sampleReading("w-1", metric: .weight)], deleted: [], anchor: Data("weight-a1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data("empty".utf8))
        }

        let door = StubSyncDoor { call throws(Door.Problem) in
            if call == 1 { return Self.okAnswer() }
            throw problem
        }
        var didUnpair = false
        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: { didUnpair = true },
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc }
        )

        await sync.sync(trigger: .manual).value

        #expect(memory.readingAnchor(.sleep) == Data("sleep-a1".utf8))
        #expect(memory.readingAnchor(.weight) == nil)
        #expect(didUnpair == (problem == .unpaired))
        if problem == .unreachable {
            #expect(sync.state == .unreachable)
        }
    }

    @Test func lockedPhoneDefersObserverAndUnlockRetries() async throws {
        let memory = freshMemory()
        memory.connected = true
        let reader = StubHealthReader()
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .weight, anchor == nil {
                return ReadingPage(upsert: [Self.sampleReading("w-1")], deleted: [], anchor: Data("w-a1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data())
        }
        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }

        var unlocked = false
        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { unlocked },
            now: { fixedNow },
            reportingZone: { utc }
        )

        let completed = Mutex(false)
        await withCheckedContinuation { cont in
            sync.handleObserverUpdate(metricKey: "weight") {
                completed.withLock { $0 = true }
                cont.resume()
            }
        }

        #expect(completed.withLock { $0 })
        #expect(memory.dirtyKeys.contains("weight"))
        #expect(sync.state == .locked)
        #expect(door.sent.isEmpty)

        // Now device unlocks: `onDeviceUnlocked` drains dirty work cleanly.
        unlocked = true
        sync.onDeviceUnlocked()
        try await Task.sleep(for: .milliseconds(150))

        #expect(memory.readingAnchor(.weight) == Data("w-a1".utf8))
        #expect(memory.dirtyKeys.isEmpty)
        #expect(sync.state == .idle)
        #expect(sync.lastSyncAt != nil)
    }

    @Test func observerCompletionHandlerAlwaysFiresOnErrorAndTimeout() async {
        let memory = freshMemory()
        memory.connected = true

        // Case 1: Door throws error -> completionHandler still fires.
        let failingReader = StubHealthReader()
        failingReader.onReadingPage = { metric, _, _ in
            if metric == .weight {
                return ReadingPage(upsert: [Self.sampleReading("w-err")], deleted: [], anchor: Data("a1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: Data())
        }
        let failingDoor = StubSyncDoor { _ throws(Door.Problem) in throw .unreachable }
        let syncErr = HealthSync(
            reader: failingReader,
            door: failingDoor,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc },
            backgroundBudget: 1.0
        )
        let errCalled = Mutex(0)
        await withCheckedContinuation { cont in
            syncErr.handleObserverUpdate(metricKey: "weight") {
                errCalled.withLock { $0 += 1 }
                cont.resume()
            }
        }
        #expect(errCalled.withLock { $0 } == 1)

        // Case 2: Slow door exceeds budget -> timeout finishes and completionHandler fires once promptly.
        let slowMemory = freshMemory()
        slowMemory.connected = true
        let slowDoor = StubSyncDoor { _ throws(Door.Problem) in
            try? await Task.sleep(for: .seconds(5))
            return Self.okAnswer()
        }
        let syncSlow = HealthSync(
            reader: failingReader,
            door: slowDoor,
            memory: slowMemory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc },
            backgroundBudget: 0.08
        )
        let start = Date.now
        let timeoutCalled = Mutex(0)
        await withCheckedContinuation { cont in
            syncSlow.handleObserverUpdate(metricKey: "weight") {
                timeoutCalled.withLock { $0 += 1 }
                cont.resume()
            }
        }
        let elapsed = Date.now.timeIntervalSince(start)
        #expect(timeoutCalled.withLock { $0 } == 1)
        #expect(elapsed < 1.5)
    }

    @Test func newestFirstBackfillWalksBackwardAndResumesAfterFailure() async throws {
        let memory = freshMemory()
        // Mark all other summary metrics as already done so we focus cleanly on `resting_heart_rate`.
        for m in SummaryMetric.allCases where m != .restingHeartRate {
            memory.saveBackfillDone(true, for: m)
        }
        // Earliest resting HR sample is 2026-10-01 (~2.3 months before 2026-12-10).
        let earliestRhr = HealthDates.startOfLocalDate("2026-10-01", in: utc)!
        let reader = StubHealthReader()
        reader.onEarliestSample = { metric in
            metric == .restingHeartRate ? earliestRhr : nil
        }

        let backfillCalls = Mutex<[String]>([])
        let shouldFailSecondBackfill = Mutex(true)
        let door = StubSyncDoor { _ throws(Door.Problem) in
            return Self.okAnswer()
        }
        door.onPayload = { payload throws(Door.Problem) in
            if let slice = payload.summaries?.first(where: { $0.metric == .restingHeartRate && $0.grain == .day }),
               let historyFrom = slice.historyFrom,
               historyFrom < "2026-12-03" {
                let count = backfillCalls.withLock { list -> Int in
                    list.append(historyFrom)
                    return list.count
                }
                if count == 2 && shouldFailSecondBackfill.withLock({ let v = $0; $0 = false; return v }) {
                    throw .unreachable
                }
            }
            return Self.okAnswer()
        }

        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc }
        )

        // First run: rolling reaches 2026-12-03, first backfill chunk reaches 2026-11-03 (saved),
        // second backfill chunk (2026-10-03) fails with `.unreachable` -> cursor stays at 2026-11-03.
        await sync.sync(trigger: .manual).value
        #expect(sync.state == .unreachable)
        #expect(memory.historyFrom(.restingHeartRate) == "2026-11-03")
        #expect(!memory.backfillDone(.restingHeartRate))

        // Second run: resumes directly from 2026-11-03 -> 2026-10-03 -> 2026-10-01 and finishes!
        await sync.sync(trigger: .manual).value
        #expect(sync.state == .idle)
        #expect(memory.historyFrom(.restingHeartRate) == "2026-10-01")
        #expect(memory.backfillDone(.restingHeartRate))

        let order = backfillCalls.withLock { $0 }
        // Confirm strictly newest-first ordering: 2026-11-03 before 2026-10-03 before 2026-10-01.
        #expect(order.first == "2026-11-03")
        #expect(order.last == "2026-10-01")
    }

    @Test func earliestAuthorizedSampleDateMovingEarlierResetsAnchorAndBackfill() async {
        let memory = freshMemory()
        let aug = HealthDates.startOfLocalDate("2026-08-01", in: utc)!
        let jan = HealthDates.startOfLocalDate("2026-01-01", in: utc)!

        // Pretend prior sync ran with Aug 1 restriction and saved anchors + backfillDone.
        memory.saveAllowedFrom(aug, for: ReadingMetric.weight.rawValue)
        memory.saveReadingAnchor(Data("old-weight-anchor".utf8), for: .weight)
        memory.saveAllowedFrom(aug, for: HealthMetricKey.workout)
        memory.saveWorkoutAnchor(Data("old-workout-anchor".utf8))
        memory.saveAllowedFrom(aug, for: SummaryMetric.restingHeartRate.rawValue)
        memory.saveBackfillDone(true, for: .restingHeartRate)

        let reader = StubHealthReader()
        // Weight moved earlier to Jan 1; workout restriction lifted completely (nil); RHR moved earlier to Jan 1.
        reader.earliestAllowedMap = [
            ReadingMetric.weight.rawValue: jan,
            SummaryMetric.restingHeartRate.rawValue: jan,
        ]
        let sawNilWeightAnchor = Mutex(false)
        let sawNilWorkoutAnchor = Mutex(false)
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .weight && anchor == nil {
                sawNilWeightAnchor.withLock { $0 = true }
            }
            return ReadingPage(upsert: [], deleted: [], anchor: Data("new".utf8))
        }
        reader.onWorkoutPage = { anchor, _ in
            if anchor == nil { sawNilWorkoutAnchor.withLock { $0 = true } }
            return WorkoutPage(upsert: [], deleted: [], anchor: Data("new-w".utf8))
        }
        reader.onEarliestSample = { metric in
            metric == .restingHeartRate ? jan : nil
        }

        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }
        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc }
        )

        await sync.sync(trigger: .manual).value

        #expect(sawNilWeightAnchor.withLock { $0 })
        #expect(sawNilWorkoutAnchor.withLock { $0 })
        #expect(memory.historyFrom(.restingHeartRate) == "2026-01-01")
        #expect(memory.allowedFrom(ReadingMetric.weight.rawValue) == jan)
        #expect(memory.allowedFrom(HealthMetricKey.workout) == nil)
    }

    @Test func readHistoryAgainBumpsGenerationAndSendsResetOnce() async {
        let memory = freshMemory()
        memory.saveReadingAnchor(Data("w-old".utf8), for: .weight)
        let reader = StubHealthReader()
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .weight, anchor == nil {
                return ReadingPage(upsert: [Self.sampleReading("w-new")], deleted: [], anchor: Data("w-a1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data())
        }
        let seenGenerations = Mutex<[Int]>([])
        let seenWeightResets = Mutex<[Bool]>([])
        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }
        door.onPayload = { payload throws(Door.Problem) in
            if let gen = payload.generation {
                seenGenerations.withLock { $0.append(gen) }
            }
            if let slice = payload.readings?.first(where: { $0.metric == .weight }) {
                seenWeightResets.withLock { $0.append(slice.reset == true) }
            }
            return Self.okAnswer()
        }

        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc }
        )

        let task = await sync.readAgain()
        await task.value

        #expect(memory.generation == 2)
        #expect(seenGenerations.withLock { $0.allSatisfy { $0 == 2 } })
        #expect(seenWeightResets.withLock { $0 } == [true])
        #expect(!memory.isPendingReset(ReadingMetric.weight.rawValue))
    }

    @Test func unpairStopsObserversAndClearsHealthMemory() async {
        let memory = freshMemory()
        let reader = StubHealthReader()
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .weight, anchor == nil {
                return ReadingPage(upsert: [Self.sampleReading("w-1")], deleted: [], anchor: Data("w-a1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data())
        }
        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }
        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { fixedNow },
            reportingZone: { utc }
        )

        sync.startObservers()
        await sync.sync(trigger: .manual).value
        #expect(memory.connected)
        #expect(memory.readingAnchor(.weight) == Data("w-a1".utf8))
        #expect(memory.lastSyncAt != nil)

        await sync.end()

        #expect(reader.stoppedObserversCount.withLock { $0 } == 1)
        #expect(!memory.connected)
        #expect(memory.readingAnchor(.weight) == nil)
        #expect(memory.lastSyncAt == nil)
        #expect(memory.lastOkDay(.heartRate) == nil)
        #expect(sync.lastSyncAt == nil)
        #expect(sync.state == .idle)
    }
}

// MARK: - Test Doubles

nonisolated final class StubHealthReader: HealthReading, @unchecked Sendable {
    var earliestAllowedMap: [String: Date] = [:]
    var onEarliestSample: (@Sendable (SummaryMetric) -> Date?)?
    var onSummaryRows: (@Sendable (SummaryMetric, SummaryGrain, Date, Date, TimeZone) -> [SummaryRow])?
    var onReadingPage: (@Sendable (ReadingMetric, Data?, Int) async throws(HealthProblem) -> ReadingPage)?
    var onWorkoutPage: (@Sendable (Data?, Int) async throws(HealthProblem) -> WorkoutPage)?

    let startedObserversCount = Mutex(0)
    let stoppedObserversCount = Mutex(0)

    func asked() async -> Bool { true }
    func ask() async {}
    func earliestAuthorizedDates() async -> [String: Date] { earliestAllowedMap }

    func earliestSampleDate(for metric: SummaryMetric) async throws(HealthProblem) -> Date? {
        onEarliestSample?(metric)
    }

    func summaryRows(
        for metric: SummaryMetric,
        grain: SummaryGrain,
        rangeStart: Date,
        rangeEnd: Date,
        reportingZone: TimeZone
    ) async throws(HealthProblem) -> [SummaryRow] {
        onSummaryRows?(metric, grain, rangeStart, rangeEnd, reportingZone) ?? []
    }

    func readingPage(for metric: ReadingMetric, from anchor: Data?, limit: Int) async throws(HealthProblem) -> ReadingPage {
        if let onReadingPage { return try await onReadingPage(metric, anchor, limit) }
        return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data())
    }

    func workoutPage(from anchor: Data?, limit: Int) async throws(HealthProblem) -> WorkoutPage {
        if let onWorkoutPage { return try await onWorkoutPage(anchor, limit) }
        return WorkoutPage(upsert: [], deleted: [], anchor: anchor ?? Data())
    }

    func startObservers(onChange: @escaping @Sendable (String, @escaping @Sendable () -> Void) -> Void) {
        startedObserversCount.withLock { $0 += 1 }
    }

    func stopObservers() {
        stoppedObserversCount.withLock { $0 += 1 }
    }
}

nonisolated final class StubSyncDoor: SyncSending, @unchecked Sendable {
    private let answer: @Sendable (Int) async throws(Door.Problem) -> Door.SyncAnswer
    var onPayload: (@Sendable (DeviceSyncPayload) async throws(Door.Problem) -> Door.SyncAnswer)?
    private let bodies = Mutex<[Data]>([])

    init(_ answer: @escaping @Sendable (Int) async throws(Door.Problem) -> Door.SyncAnswer) {
        self.answer = answer
    }

    var sent: [Data] { bodies.withLock { $0 } }

    func sync(_ body: Data) async throws(Door.Problem) -> Door.SyncAnswer {
        let call = bodies.withLock { $0.append(body); return $0.count }
        if let onPayload, let decoded = try? JSONDecoder().decode(DeviceSyncPayload.self, from: body) {
            return try await onPayload(decoded)
        }
        return try await answer(call)
    }
}
