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

    @Test func newPairingDoesNotAutoStartObserversWithoutExplicitConnect() {
        let memory = freshMemory()
        let reader = StubHealthReader()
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

        // Even though reader.asked() returns true (app-wide HealthKit auth from prior pairing),
        // launch must NOT start observers or mark connected until the user taps Connect.
        sync.startObserversIfConnected()
        #expect(!sync.connected)
        #expect(reader.startedObserversCount.withLock { $0 } == 0)

        sync.connect()
        #expect(sync.connected)
        #expect(memory.connected)
        #expect(reader.startedObserversCount.withLock { $0 } == 1)
    }

    @Test func observerCallbackAfterEndCompletesOnceWithZeroActivity() async {
        let memory = freshMemory()
        let reader = StubHealthReader()
        let readCalls = Mutex(0)
        reader.onReadingPage = { _, anchor, _ in
            readCalls.withLock { $0 += 1 }
            return ReadingPage(upsert: [Self.sampleReading("late")], deleted: [], anchor: anchor ?? Data("a".utf8))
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

        sync.connect()
        let captured = reader.capturedObserver.withLock { $0 }
        #expect(captured != nil)

        await sync.end()

        let completions = Mutex(0)
        await withCheckedContinuation { cont in
            captured?("weight") {
                completions.withLock { $0 += 1 }
                cont.resume()
            }
        }

        #expect(completions.withLock { $0 } == 1)
        #expect(readCalls.withLock { $0 } == 0)
        #expect(door.sent.isEmpty)
        #expect(memory.dirtyKeys.isEmpty)
        #expect(!memory.connected)
    }

    @Test func observerFiresAtTimeoutWhileManualSyncKeepsRunning() async throws {
        let memory = freshMemory()
        memory.connected = true
        let reader = StubHealthReader()
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .weight, anchor == nil {
                return ReadingPage(upsert: [Self.sampleReading("w-manual")], deleted: [], anchor: Data("w-m1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data())
        }

        let gate = AsyncGate()
        let door = StubSyncDoor { call throws(Door.Problem) in
            if call == 1 {
                await gate.wait()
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
            reportingZone: { utc },
            backgroundBudget: 0.08
        )

        // Start a foreground manual sync that pauses at the first door call.
        let manualTask = sync.sync(trigger: .manual)
        await gate.waitUntilArrived()

        // Observer wakes during the manual sync: its completionHandler MUST fire at ~80ms
        // WITHOUT cancelling the ongoing manual sync.
        let startedAt = Date.now
        let observerFired = Mutex(0)
        await withCheckedContinuation { cont in
            sync.handleObserverUpdate(metricKey: "steps") {
                observerFired.withLock { $0 += 1 }
                cont.resume()
            }
        }
        let elapsed = Date.now.timeIntervalSince(startedAt)
        #expect(observerFired.withLock { $0 } == 1)
        #expect(elapsed < 1.0)
        #expect(sync.running)

        // Release the manual sync: it finishes cleanly and persists its anchor.
        gate.open()
        await manualTask.value
        #expect(memory.readingAnchor(.weight) == Data("w-m1".utf8))
        #expect(sync.state == .idle)
    }

    @Test func reportingZoneRemainsPinnedAcrossTravelUntilReadAgain() async {
        let memory = freshMemory()
        let reader = StubHealthReader()
        let currentZone = Mutex(TimeZone(identifier: "Asia/Kolkata")!)
        let seenZones = Mutex<[String]>([])
        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }
        door.onPayload = { payload throws(Door.Problem) in
            if let z = payload.reportingZone {
                seenZones.withLock { $0.append(z) }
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
            reportingZone: { currentZone.withLock { $0 } }
        )

        // First sync establishes Asia/Kolkata.
        await sync.sync(trigger: .manual).value
        #expect(memory.reportingZoneId == "Asia/Kolkata")
        #expect(seenZones.withLock { $0 }.allSatisfy { $0 == "Asia/Kolkata" })

        // Travel to America/New_York: next normal sync keeps pinned Asia/Kolkata.
        seenZones.withLock { $0.removeAll() }
        currentZone.withLock { $0 = TimeZone(identifier: "America/New_York")! }
        await sync.sync(trigger: .manual).value
        #expect(memory.reportingZoneId == "Asia/Kolkata")
        #expect(!seenZones.withLock { $0 }.isEmpty)
        #expect(seenZones.withLock { $0 }.allSatisfy { $0 == "Asia/Kolkata" })

        // Explicit Read History Again refreshes reportingZone to America/New_York.
        seenZones.withLock { $0.removeAll() }
        let task = await sync.readAgain()
        await task.value
        #expect(memory.reportingZoneId == "America/New_York")
        #expect(!seenZones.withLock { $0 }.isEmpty)
        #expect(seenZones.withLock { $0 }.allSatisfy { $0 == "America/New_York" })
    }

    @Test func allowedFromPreservesOnErrorAndEmitsExplicitNullWhenLifted() async throws {
        let memory = freshMemory()
        let aug = HealthDates.startOfLocalDate("2026-08-01", in: utc)!
        memory.saveAllowedFrom(aug, for: ReadingMetric.weight.rawValue)
        memory.saveReadingAnchor(Data("w-old".utf8), for: .weight)

        let reader = StubHealthReader()
        // 1. Lookup failure (`nil`) must preserve prior cutoff and keep anchor intact.
        reader.earliestAllowedResult = nil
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
        #expect(memory.allowedFrom(ReadingMetric.weight.rawValue) == aug)
        #expect(memory.readingAnchor(.weight) == Data("w-old".utf8))
        #expect(!memory.isPendingClearAllowedFrom(ReadingMetric.weight.rawValue))

        // 2. Restriction lifted (`[:]`): anchor resets AND wire JSON explicitly sends `"allowedFrom": null`.
        reader.earliestAllowedResult = [:]
        let weightBodies = Mutex<[Data]>([])
        door.onRawBody = { body in
            if let text = String(data: body, encoding: .utf8), text.contains(#""metric":"weight""#) {
                weightBodies.withLock { $0.append(body) }
            }
        }

        await sync.sync(trigger: .manual).value

        #expect(memory.allowedFrom(ReadingMetric.weight.rawValue) == nil)
        #expect(!memory.isPendingClearAllowedFrom(ReadingMetric.weight.rawValue))
        let firstBody = try #require(weightBodies.withLock { $0.first })
        let obj = try #require(JSONSerialization.jsonObject(with: firstBody) as? [String: Any])
        let readings = try #require(obj["readings"] as? [[String: Any]])
        let slice = try #require(readings.first(where: { ($0["metric"] as? String) == "weight" }))
        #expect(slice.keys.contains("allowedFrom"))
        #expect(slice["allowedFrom"] is NSNull)
    }

    @Test func anchoredPaginationUsesRawFetchedCountAndRollingClosesLongGaps() async {
        let memory = freshMemory()
        // All summary metrics done with backfill; heart_rate lastOkDay is 45 days ago.
        let fortyFiveDaysAgo = HealthDates.addDays(-45, to: HealthDates.localDate(of: fixedNow, in: utc), in: utc)
        for m in SummaryMetric.allCases {
            memory.saveBackfillDone(true, for: m)
            memory.saveLastOkDay(HealthDates.localDate(of: fixedNow, in: utc), for: m)
        }
        memory.saveLastOkDay(fortyFiveDaysAgo, for: .heartRate)

        let reader = StubHealthReader()
        let weightPages = Mutex(0)
        reader.onReadingPage = { metric, anchor, _ in
            guard metric == .weight else {
                return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0)
            }
            let pageNum = weightPages.withLock { $0 += 1; return $0 }
            if pageNum == 1 {
                // Full page of 2,000 raw samples that all filtered out -> fetchedCount = 2,000 must keep paging!
                return ReadingPage(upsert: [], deleted: [], anchor: Data("w-p1".utf8), fetchedCount: HealthSync.anchoredPageSize)
            }
            if pageNum == 2 {
                return ReadingPage(upsert: [Self.sampleReading("w-p2")], deleted: [], anchor: Data("w-p2".utf8), fetchedCount: 1)
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0)
        }

        let hr15mRanges = Mutex<[(Int64, Int64)]>([])
        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }
        door.onPayload = { payload throws(Door.Problem) in
            for slice in payload.summaries ?? [] where slice.metric == .heartRate && slice.grain == .m15 {
                hr15mRanges.withLock { $0.append((slice.rangeStartMs, slice.rangeEndMs)) }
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

        await sync.sync(trigger: .manual).value

        #expect(weightPages.withLock { $0 } == 2)
        #expect(memory.readingAnchor(.weight) == Data("w-p2".utf8))

        // Heart rate 15m rolling sync must start at 45 days ago (not truncated to 31 days) in 14-day chunks.
        let ranges = hr15mRanges.withLock { $0 }
        let expectedStartMs = HealthDates.epochMs(HealthDates.startOfLocalDate(fortyFiveDaysAgo, in: utc)!)
        #expect(ranges.count >= 4)
        #expect(ranges.first?.0 == expectedStartMs)
        #expect(memory.lastOkDay(.heartRate) == HealthDates.localDate(of: fixedNow, in: utc))
    }

    @Test("compact status distinguishes offline from sync errors and connect clears stale error state")
    @MainActor
    func compactStatusAndConnectReset() async {
        let memory = freshMemory()
        defer { memory.forget() }

        let reader = StubHealthReader()
        reader.onReadingPage = { metric, anchor, _ in
            guard metric == .weight else { return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0) }
            return ReadingPage(upsert: [Self.sampleReading("w-err")], deleted: [], anchor: Data("a1".utf8), fetchedCount: 1)
        }
        let door = StubSyncDoor { _ throws(Door.Problem) in throw .refused("Bad payload") }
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
        #expect(sync.compactStatusText == "Sync issue")

        sync.connect()
        #expect(sync.state == .idle)
        #expect(sync.connected == true)
    }

    @Test func syncProgressTracksNormalSyncCountsAndLastRunSummary() async throws {
        let memory = freshMemory()
        defer { memory.forget() }

        let today = HealthDates.localDate(of: fixedNow, in: utc)
        for m in SummaryMetric.allCases {
            memory.saveBackfillDone(true, for: m)
            memory.saveLastOkDay(today, for: m)
        }

        let reader = StubHealthReader()
        let sleepRow1 = Self.sampleReading("sleep-1", metric: .sleep)
        let sleepRow2 = Self.sampleReading("sleep-2", metric: .sleep)
        reader.onReadingPage = { metric, anchor, _ in
            if metric == .sleep, anchor == nil {
                return ReadingPage(upsert: [sleepRow1, sleepRow2], deleted: [], anchor: Data("s-a1".utf8))
            }
            return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0)
        }

        let workoutRow = WorkoutRow(
            externalId: "wo-1",
            activity: .running,
            startMs: 1_796_774_400_000,
            endMs: 1_796_776_200_000,
            durationS: 1800,
            utcOffset: 0,
            timeZone: "UTC",
            distanceM: 5000,
            activeEnergyKcal: 320,
            avgHr: 145,
            maxHr: 168,
            indoor: false,
            producerId: "com.apple.health",
            producerName: "Apple Health",
            device: "Apple Watch",
            details: nil
        )
        reader.onWorkoutPage = { anchor, _ in
            if anchor == nil {
                return WorkoutPage(upsert: [workoutRow], deleted: [], anchor: Data("wo-a1".utf8))
            }
            return WorkoutPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0)
        }

        let stepRows = [
            SummaryRow(startMs: 1_796_688_000_000, endMs: 1_796_774_400_000, localDate: "2026-12-08", utcOffset: 0, sum: 7200, avg: nil, min: nil, max: nil, sampleCount: nil),
            SummaryRow(startMs: 1_796_774_400_000, endMs: 1_796_860_800_000, localDate: "2026-12-09", utcOffset: 0, sum: 8400, avg: nil, min: nil, max: nil, sampleCount: nil),
            SummaryRow(startMs: 1_796_860_800_000, endMs: 1_796_947_200_000, localDate: "2026-12-10", utcOffset: 0, sum: 4100, avg: nil, min: nil, max: nil, sampleCount: nil),
        ]
        reader.onSummaryRows = { metric, grain, _, _, _ in
            if metric == .steps && grain == .day { return stepRows }
            return []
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

        let capturedDuringSleep = Mutex<SyncProgress?>(nil)
        let capturedDuringWorkout = Mutex<SyncProgress?>(nil)
        let capturedDuringSteps = Mutex<SyncProgress?>(nil)

        door.onPayload = { payload throws(Door.Problem) in
            let snap = await MainActor.run { sync.progress }
            if payload.readings?.first?.metric == .sleep {
                capturedDuringSleep.withLock { $0 = snap }
            }
            if payload.workouts != nil {
                capturedDuringWorkout.withLock { $0 = snap }
            }
            if payload.summaries?.first?.metric == .steps {
                capturedDuringSteps.withLock { $0 = snap }
            }
            return Self.okAnswer()
        }

        await sync.sync(trigger: .manual).value

        let sleepSnap = try #require(capturedDuringSleep.withLock { $0 })
        #expect(sleepSnap.mode == .normal)
        #expect(sleepSnap.status(of: .readings) == .active)
        #expect(sleepSnap.status(of: .workouts) == .pending)
        #expect(sleepSnap.status(of: .recentSummaries) == .pending)
        #expect(sleepSnap.status(of: .history) == .done)
        #expect(sleepSnap.currentLabel == "Sleep")

        let workoutSnap = try #require(capturedDuringWorkout.withLock { $0 })
        #expect(workoutSnap.status(of: .readings) == .done)
        #expect(workoutSnap.status(of: .workouts) == .active)
        #expect(workoutSnap.currentLabel == "Workouts")
        #expect(workoutSnap.readingsSynced == 2)
        #expect(workoutSnap.fraction >= sleepSnap.fraction)

        let stepsSnap = try #require(capturedDuringSteps.withLock { $0 })
        #expect(stepsSnap.status(of: .workouts) == .done)
        #expect(stepsSnap.status(of: .recentSummaries) == .active)
        #expect(stepsSnap.currentLabel == "Steps · recent")
        #expect(stepsSnap.workoutsSynced == 1)
        #expect(stepsSnap.fraction > workoutSnap.fraction)

        // Completed: active progress clears and lastRunSummary holds exact session counts.
        #expect(sync.progress == nil)
        let summary = try #require(sync.lastRunSummary)
        #expect(summary.completedAt == fixedNow)
        #expect(summary.mode == .normal)
        #expect(summary.readingsSynced == 2)
        #expect(summary.workoutsSynced == 1)
        #expect(summary.summariesSynced == 3)
        #expect(summary.countsDescription == "3 summaries, 2 readings, 1 workout")

        // Second sync with 0 new rows reports "Up to date".
        reader.onSummaryRows = { _, _, _, _, _ in [] }
        await sync.sync(trigger: .manual).value
        let secondSummary = try #require(sync.lastRunSummary)
        #expect(secondSummary.totalSynced == 0)
        #expect(secondSummary.countsDescription == "Up to date")
    }

    @Test func syncProgressTracksHistoryBackfillAndResetsOnStopAndUnpair() async throws {
        let memory = freshMemory()
        defer { memory.forget() }

        for m in SummaryMetric.allCases where m != .restingHeartRate {
            memory.saveBackfillDone(true, for: m)
        }
        let earliestRhr = HealthDates.startOfLocalDate("2026-10-01", in: utc)!
        let reader = StubHealthReader()
        reader.onEarliestSample = { metric in
            metric == .restingHeartRate ? earliestRhr : nil
        }
        reader.onSummaryRows = { metric, grain, start, end, zone in
            guard metric == .restingHeartRate && grain == .day else { return [] }
            return [
                SummaryRow(
                    startMs: HealthDates.epochMs(start),
                    endMs: HealthDates.epochMs(end),
                    localDate: HealthDates.localDate(of: start, in: zone),
                    utcOffset: 0,
                    sum: nil,
                    avg: 58,
                    min: 54,
                    max: 62,
                    sampleCount: nil
                ),
            ]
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

        let historySnaps = Mutex<[(progress: SyncProgress, status: String)]>([])
        door.onPayload = { payload throws(Door.Problem) in
            if let slice = payload.summaries?.first(where: { $0.metric == .restingHeartRate && $0.grain == .day }),
               let historyFrom = slice.historyFrom,
               historyFrom < "2026-12-03" {
                let snap = await MainActor.run { (sync.progress, sync.activeStatusText) }
                if let progress = snap.0 {
                    historySnaps.withLock { $0.append((progress, snap.1)) }
                }
            }
            return Self.okAnswer()
        }

        await sync.sync(trigger: .manual).value

        let snaps = historySnaps.withLock { $0 }
        #expect(snaps.count >= 2)
        for entry in snaps {
            #expect(entry.progress.mode == .history)
            #expect(entry.progress.status(of: .readings) == .done)
            #expect(entry.progress.status(of: .workouts) == .done)
            #expect(entry.progress.status(of: .recentSummaries) == .done)
            #expect(entry.progress.status(of: .history) == .active)
            #expect(entry.progress.currentLabel.hasPrefix("Resting heart rate · "))
            #expect(entry.status.hasPrefix("Reading history · "))
        }
        // Fraction moves monotonically upward across backfill chunks.
        if let first = snaps.first?.progress.fraction, let last = snaps.last?.progress.fraction {
            #expect(last > first)
            #expect(last <= 1.0)
        }
        #expect(sync.progress == nil)
        let summary = try #require(sync.lastRunSummary)
        #expect(summary.mode == .history)
        #expect(summary.summariesSynced >= 3)

        // Stop mid-sync clears active progress cleanly.
        let gate = AsyncGate()
        door.onPayload = { _ throws(Door.Problem) in
            await gate.wait()
            return Self.okAnswer()
        }
        let rerun = await sync.readAgain()
        await gate.waitUntilArrived()
        #expect(sync.running)
        #expect(sync.progress?.mode == .history)

        let stopTask = Task { await sync.stop() }
        gate.open()
        await stopTask.value
        await rerun.value
        #expect(!sync.running)
        #expect(sync.progress == nil)
        #expect(sync.state == .idle)

        // Unpair clears both progress and lastRunSummary.
        await sync.end()
        #expect(sync.progress == nil)
        #expect(sync.lastRunSummary == nil)
    }

    @Test func displayNameCoversEveryObservableMetricKeyAndPageLimitIs2000() {
        #expect(HealthSync.anchoredPageSize == 2_000)

        for (key, _) in HealthMetricKey.observableTypes {
            let name = HealthMetricKey.displayName(for: key)
            #expect(!name.isEmpty)
            #expect(!name.contains("_"))
        }
        for metric in SummaryMetric.allCases {
            #expect(HealthMetricKey.displayName(for: metric.rawValue) == metric.displayName)
        }
        for metric in ReadingMetric.allCases {
            #expect(HealthMetricKey.displayName(for: metric.rawValue) == metric.displayName)
        }
        #expect(HealthMetricKey.displayName(for: HealthMetricKey.workout) == "Workouts")
        #expect(HealthMetricKey.displayName(for: "heart_rate") == "Heart rate")
        #expect(HealthMetricKey.displayName(for: "sleep") == "Sleep")
        #expect(HealthMetricKey.displayName(for: "steps") == "Steps")
        #expect(HealthMetricKey.displayName(for: "afib_burden") == "AFib burden")
        #expect(HealthMetricKey.displayName(for: "ecg") == "ECG")
    }

    @Test func oversizedAnchoredWorkoutPageHalvesBeforeUploadAndCompletes() async throws {
        let memory = freshMemory()
        defer { memory.forget() }
        for m in SummaryMetric.allCases {
            memory.saveBackfillDone(true, for: m)
        }
        let reader = StubHealthReader()
        let totalWorkouts = 2_100
        func highEntropy(_ bytes: Int) -> String {
            var raw = [UInt8](repeating: 0, count: bytes)
            for idx in raw.indices { raw[idx] = UInt8.random(in: 0...255) }
            return Data(raw).base64EncodedString()
        }
        let allRows: [WorkoutRow] = (0..<totalWorkouts).map { i in
            // Unique uncompressible strings so 2,000 rows exceed 1 MiB even after gzip.
            return WorkoutRow(
                externalId: UUID().uuidString,
                activity: .running,
                startMs: 1_760_000_000_000 + Int64(i) * 60_000,
                endMs: 1_760_000_000_000 + Int64(i) * 60_000 + 1_800_000,
                durationS: 1_800,
                utcOffset: 0,
                timeZone: "UTC",
                distanceM: 5_000,
                activeEnergyKcal: 350,
                avgHr: 150,
                maxHr: 175,
                indoor: false,
                producerId: highEntropy(120),
                producerName: highEntropy(120),
                device: highEntropy(90),
                details: [
                    "raw_activity": .string(highEntropy(180)),
                    "note": .string(highEntropy(240)),
                ]
            )
        }

        let requestedLimits = Mutex<[Int]>([])
        reader.onWorkoutPage = { anchor, limit in
            requestedLimits.withLock { $0.append(limit) }
            let offset = anchor.flatMap { String(data: $0, encoding: .utf8).flatMap(Int.init) } ?? 0
            let end = min(totalWorkouts, offset + limit)
            let slice = offset < end ? Array(allRows[offset..<end]) : []
            let nextAnchor = Data(String(end).utf8)
            return WorkoutPage(upsert: slice, deleted: [], anchor: nextAnchor, fetchedCount: slice.count)
        }

        let door = StubSyncDoor { _ throws(Door.Problem) in Self.okAnswer() }
        let maxGzipSeen = Mutex(0)
        let uploadedWorkoutCount = Mutex(0)
        door.onRawBody = { body in
            let zipped = (try? Gzip.compress(body).count) ?? Int.max
            maxGzipSeen.withLock { $0 = max($0, zipped) }
        }
        door.onPayload = { payload throws(Door.Problem) in
            if let wk = payload.workouts {
                uploadedWorkoutCount.withLock { $0 += wk.upsert.count }
            }
            return Self.okAnswer()
        }

        let sync = HealthSync(
            reader: reader,
            door: door,
            memory: memory,
            unpaired: {},
            isProtectedDataAvailable: { true },
            now: { Date(timeIntervalSince1970: 1_760_200_000) },
            reportingZone: { TimeZone(identifier: "UTC")! }
        )
        sync.connect()
        await sync.sync(trigger: .manual).value

        #expect(sync.state == .idle)
        #expect(uploadedWorkoutCount.withLock { $0 } == totalWorkouts)
        #expect(maxGzipSeen.withLock { $0 } <= HealthSync.maxCompressedSyncBytes)
        let limits = requestedLimits.withLock { $0 }
        #expect(limits.contains(HealthSync.anchoredPageSize))
        #expect(limits.contains { $0 < HealthSync.anchoredPageSize })
    }
}

// MARK: - Test Doubles

nonisolated final class AsyncGate: @unchecked Sendable {
    private let state = Mutex<(arrived: Bool, opened: Bool, arrivedCont: CheckedContinuation<Void, Never>?, waitCont: CheckedContinuation<Void, Never>?)>(
        (false, false, nil, nil)
    )

    func wait() async {
        await withCheckedContinuation { cont in
            let resumeArrived = state.withLock { s -> CheckedContinuation<Void, Never>? in
                s.arrived = true
                let ac = s.arrivedCont
                s.arrivedCont = nil
                if s.opened {
                    cont.resume()
                } else {
                    s.waitCont = cont
                }
                return ac
            }
            resumeArrived?.resume()
        }
    }

    func waitUntilArrived() async {
        await withCheckedContinuation { cont in
            let already = state.withLock { s -> Bool in
                if s.arrived { return true }
                s.arrivedCont = cont
                return false
            }
            if already { cont.resume() }
        }
    }

    func open() {
        let cont = state.withLock { s -> CheckedContinuation<Void, Never>? in
            s.opened = true
            let wc = s.waitCont
            s.waitCont = nil
            return wc
        }
        cont?.resume()
    }
}

nonisolated final class StubHealthReader: HealthReading, @unchecked Sendable {
    var earliestAllowedResult: [String: Date]? = [:]
    var earliestAllowedMap: [String: Date] {
        get { earliestAllowedResult ?? [:] }
        set { earliestAllowedResult = newValue }
    }
    var onEarliestSample: (@Sendable (SummaryMetric) -> Date?)?
    var onSummaryRows: (@Sendable (SummaryMetric, SummaryGrain, Date, Date, TimeZone) -> [SummaryRow])?
    var onReadingPage: (@Sendable (ReadingMetric, Data?, Int) async throws(HealthProblem) -> ReadingPage)?
    var onWorkoutPage: (@Sendable (Data?, Int) async throws(HealthProblem) -> WorkoutPage)?

    let startedObserversCount = Mutex(0)
    let stoppedObserversCount = Mutex(0)
    let capturedObserver = Mutex<(@Sendable (String, @escaping @Sendable () -> Void) -> Void)?>(nil)

    func asked() async -> Bool { true }
    func ask() async {}
    func earliestAuthorizedDates() async -> [String: Date]? { earliestAllowedResult }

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
        return ReadingPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0)
    }

    func workoutPage(from anchor: Data?, limit: Int) async throws(HealthProblem) -> WorkoutPage {
        if let onWorkoutPage { return try await onWorkoutPage(anchor, limit) }
        return WorkoutPage(upsert: [], deleted: [], anchor: anchor ?? Data(), fetchedCount: 0)
    }

    func startObservers(onChange: @escaping @Sendable (String, @escaping @Sendable () -> Void) -> Void) {
        startedObserversCount.withLock { $0 += 1 }
        capturedObserver.withLock { $0 = onChange }
    }

    func stopObservers() {
        stoppedObserversCount.withLock { $0 += 1 }
    }
}

nonisolated final class StubSyncDoor: SyncSending, @unchecked Sendable {
    private let answer: @Sendable (Int) async throws(Door.Problem) -> Door.SyncAnswer
    var onPayload: (@Sendable (DeviceSyncPayload) async throws(Door.Problem) -> Door.SyncAnswer)?
    var onRawBody: (@Sendable (Data) -> Void)?
    private let bodies = Mutex<[Data]>([])

    init(_ answer: @escaping @Sendable (Int) async throws(Door.Problem) -> Door.SyncAnswer) {
        self.answer = answer
    }

    var sent: [Data] { bodies.withLock { $0 } }

    func sync(_ body: Data) async throws(Door.Problem) -> Door.SyncAnswer {
        let call = bodies.withLock { $0.append(body); return $0.count }
        onRawBody?(body)
        if let onPayload, let decoded = try? JSONDecoder().decode(DeviceSyncPayload.self, from: body) {
            return try await onPayload(decoded)
        }
        return try await answer(call)
    }
}
