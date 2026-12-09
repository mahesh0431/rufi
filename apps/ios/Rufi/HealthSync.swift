import Foundation
import Synchronization
import UIKit

/// Sends one encoded JSON sync payload to `POST /api/device/sync` (gzipped by `Door`).
nonisolated protocol SyncSending: Sendable {
    func sync(_ body: Data) async throws(Door.Problem) -> Door.SyncAnswer
}

extension Door: SyncSending {}

/// Per-pairing sync bookmarks, cursors, and flags stored in `UserDefaults`.
/// Stores ONLY metadata (anchors, dates, timestamps, dirty keys) — never raw health values.
nonisolated struct HealthMemory: Sendable {
    nonisolated(unsafe) let defaults: UserDefaults
    let app: String

    init(defaults: UserDefaults, app: String) {
        self.defaults = defaults
        self.app = app
    }

    var connected: Bool {
        get { defaults.bool(forKey: key("connected")) }
        nonmutating set { defaults.set(newValue, forKey: key("connected")) }
    }

    var generation: Int {
        get { max(1, defaults.integer(forKey: key("generation"))) }
        nonmutating set { defaults.set(max(1, newValue), forKey: key("generation")) }
    }

    var lastSyncAt: Date? {
        get { date(forKey: key("lastSyncAt")) }
        nonmutating set { setDate(newValue, forKey: key("lastSyncAt")) }
    }

    var lastFullReconcile: Date? {
        get { date(forKey: key("lastFullReconcile")) }
        nonmutating set { setDate(newValue, forKey: key("lastFullReconcile")) }
    }

    // MARK: - Anchors

    func readingAnchor(_ metric: ReadingMetric) -> Data? {
        defaults.data(forKey: key("anchor.reading.\(metric.rawValue)"))
    }

    func saveReadingAnchor(_ anchor: Data, for metric: ReadingMetric) {
        defaults.set(anchor, forKey: key("anchor.reading.\(metric.rawValue)"))
    }

    func clearReadingAnchor(_ metric: ReadingMetric) {
        defaults.removeObject(forKey: key("anchor.reading.\(metric.rawValue)"))
    }

    var workoutAnchor: Data? {
        defaults.data(forKey: key("anchor.workout"))
    }

    func saveWorkoutAnchor(_ anchor: Data) {
        defaults.set(anchor, forKey: key("anchor.workout"))
    }

    func clearWorkoutAnchor() {
        defaults.removeObject(forKey: key("anchor.workout"))
    }

    // MARK: - Summary Cursors

    func lastOkDay(_ metric: SummaryMetric) -> String? {
        defaults.string(forKey: key("lastOkDay.\(metric.rawValue)"))
    }

    func saveLastOkDay(_ day: String, for metric: SummaryMetric) {
        defaults.set(day, forKey: key("lastOkDay.\(metric.rawValue)"))
    }

    func historyFrom(_ metric: SummaryMetric) -> String? {
        defaults.string(forKey: key("historyFrom.\(metric.rawValue)"))
    }

    func saveHistoryFrom(_ day: String, for metric: SummaryMetric) {
        defaults.set(day, forKey: key("historyFrom.\(metric.rawValue)"))
    }

    func backfillDone(_ metric: SummaryMetric) -> Bool {
        defaults.bool(forKey: key("backfillDone.\(metric.rawValue)"))
    }

    func saveBackfillDone(_ done: Bool, for metric: SummaryMetric) {
        defaults.set(done, forKey: key("backfillDone.\(metric.rawValue)"))
    }

    // MARK: - earliestAuthorizedSampleDate Tracking

    func allowedFrom(_ metricKey: String) -> Date? {
        date(forKey: key("allowedFrom.\(metricKey)"))
    }

    func saveAllowedFrom(_ date: Date?, for metricKey: String) {
        setDate(date, forKey: key("allowedFrom.\(metricKey)"))
    }

    // MARK: - Dirty & Pending Reset Sets

    var dirtyKeys: Set<String> {
        Set(defaults.stringArray(forKey: key("dirty")) ?? [])
    }

    func markDirty(_ metricKey: String) {
        var set = dirtyKeys
        set.insert(metricKey)
        defaults.set(Array(set).sorted(), forKey: key("dirty"))
    }

    func clearDirty(_ metricKey: String) {
        var set = dirtyKeys
        set.remove(metricKey)
        if set.isEmpty {
            defaults.removeObject(forKey: key("dirty"))
        } else {
            defaults.set(Array(set).sorted(), forKey: key("dirty"))
        }
    }

    func clearAllDirty() {
        defaults.removeObject(forKey: key("dirty"))
    }

    var pendingResetKeys: Set<String> {
        Set(defaults.stringArray(forKey: key("pendingReset")) ?? [])
    }

    func isPendingReset(_ resetKey: String) -> Bool {
        pendingResetKeys.contains(resetKey)
    }

    func clearPendingReset(_ resetKey: String) {
        var set = pendingResetKeys
        set.remove(resetKey)
        if set.isEmpty {
            defaults.removeObject(forKey: key("pendingReset"))
        } else {
            defaults.set(Array(set).sorted(), forKey: key("pendingReset"))
        }
    }

    /// Bumps generation, resets all anchors & summary cursors, and queues `reset: true`
    /// on the first non-empty slice of each metric/grain.
    func resetForReadAgain() {
        generation = generation + 1
        for metric in ReadingMetric.allCases {
            clearReadingAnchor(metric)
        }
        clearWorkoutAnchor()
        for metric in SummaryMetric.allCases {
            defaults.removeObject(forKey: key("lastOkDay.\(metric.rawValue)"))
            defaults.removeObject(forKey: key("historyFrom.\(metric.rawValue)"))
            defaults.removeObject(forKey: key("backfillDone.\(metric.rawValue)"))
        }
        lastFullReconcile = nil

        var resets: [String] = []
        for metric in SummaryMetric.allCases {
            for grain in metric.grains {
                resets.append(Self.summaryResetKey(metric, grain))
            }
        }
        for metric in ReadingMetric.allCases {
            resets.append(metric.rawValue)
        }
        resets.append(HealthMetricKey.workout)
        defaults.set(resets.sorted(), forKey: key("pendingReset"))
        markDirty("*")
    }

    /// Wipes all per-pairing HealthKit sync state on unpair (including any v1 keys).
    func forget() {
        let prefix = "health.\(app)."
        for storedKey in defaults.dictionaryRepresentation().keys where storedKey.hasPrefix(prefix) {
            defaults.removeObject(forKey: storedKey)
        }
    }

    static func summaryResetKey(_ metric: SummaryMetric, _ grain: SummaryGrain) -> String {
        "\(metric.rawValue):\(grain.rawValue)"
    }

    private func date(forKey name: String) -> Date? {
        guard let number = defaults.object(forKey: name) as? Double else { return nil }
        return Date(timeIntervalSince1970: number)
    }

    private func setDate(_ value: Date?, forKey name: String) {
        if let value {
            defaults.set(value.timeIntervalSince1970, forKey: name)
        } else {
            defaults.removeObject(forKey: name)
        }
    }

    private func key(_ name: String) -> String { "health.\(app).\(name)" }
}

/// Ensures an `HKObserverQueryCompletionHandler` is invoked exactly once.
nonisolated private final class CompletionOnce: Sendable {
    private let state: Mutex<(@Sendable () -> Void)?>

    init(_ handler: @escaping @Sendable () -> Void) {
        self.state = Mutex(handler)
    }

    func call() {
        let handler = state.withLock { current -> (@Sendable () -> Void)? in
            let copy = current
            current = nil
            return copy
        }
        handler?()
    }
}

/// Serialized Apple Health v2 sync coordinator.
/// Handles observer wakes (with strict 15s budget and guaranteed completionHandler),
/// unlock retries, BGAppRefresh, silent foreground cooldown, manual Sync now,
/// newest-first backfill, Read History Again, monthly daily reconcile, and unpair cleanup.
@Observable
final class HealthSync {
    enum Trigger: Equatable, Sendable {
        case observer(String)
        case unlock
        case backgroundRefresh
        case foreground
        case manual
        case readAgain

        var isBackground: Bool {
            switch self {
            case .observer, .backgroundRefresh: true
            case .unlock, .foreground, .manual, .readAgain: false
            }
        }

        var keepsScreenAwake: Bool {
            switch self {
            case .manual, .readAgain: true
            case .observer, .unlock, .backgroundRefresh, .foreground: false
            }
        }
    }

    enum State: Equatable, Sendable {
        case idle
        case syncing
        case fillingHistory(String)
        case locked
        case unreachable
        case error(String)
    }

    /// Page size for anchored readings and workouts (well under MAX_SYNC_ENTRIES = 5,000).
    nonisolated static let anchoredPageSize = 500
    /// Foreground silent sync cooldown (5 minutes).
    nonisolated static let foregroundCooldown: TimeInterval = 5 * 60
    /// Background refresh cadence when nothing is dirty (4 hours).
    nonisolated static let backgroundRefreshInterval: TimeInterval = 4 * 60 * 60
    /// Strict timeout for observer and background refresh wakes (3-strikes safety).
    nonisolated static let defaultBackgroundBudget: TimeInterval = 15
    /// Full-history daily summary reconcile interval (30 days).
    nonisolated static let fullReconcileInterval: TimeInterval = 30 * 24 * 60 * 60
    /// Max days per 15-minute slice (14 × 96 = 1,344 rows, safely below 5,000).
    nonisolated static let max15mSliceDays = 14

    private(set) var state = State.idle
    private(set) var lastSyncAt: Date?
    private(set) var earliestAllowed: [String: Date] = [:]
    var running: Bool { run != nil }
    var wasConnected: Bool { memory.connected }

    private let reader: any HealthReading
    private let door: any SyncSending
    private let memory: HealthMemory
    private let unpaired: () -> Void
    private let isProtectedDataAvailable: @MainActor () -> Bool
    private let now: @Sendable () -> Date
    private let reportingZone: @Sendable () -> TimeZone
    private let backgroundBudget: TimeInterval

    private var run: Task<Void, Never>?
    private var activeTrigger: Trigger?
    @ObservationIgnored private var backgroundTaskId = UIBackgroundTaskIdentifier.invalid

    init(
        reader: any HealthReading,
        door: any SyncSending,
        memory: HealthMemory,
        unpaired: @escaping () -> Void,
        isProtectedDataAvailable: @escaping @MainActor () -> Bool = { UIApplication.shared.isProtectedDataAvailable },
        now: @escaping @Sendable () -> Date = { .now },
        reportingZone: @escaping @Sendable () -> TimeZone = { .current },
        backgroundBudget: TimeInterval = HealthSync.defaultBackgroundBudget
    ) {
        self.reader = reader
        self.door = door
        self.memory = memory
        self.unpaired = unpaired
        self.isProtectedDataAvailable = isProtectedDataAvailable
        self.now = now
        self.reportingZone = reportingZone
        self.backgroundBudget = backgroundBudget
        self.lastSyncAt = memory.lastSyncAt
    }

    // MARK: - Observers & Lifecycle Hooks

    /// Registers `HKObserverQuery` + hourly background delivery if HealthKit is connected.
    func startObservers() {
        memory.connected = true
        reader.startObservers { [weak self] metricKey, completionHandler in
            guard let self else {
                completionHandler()
                return
            }
            self.handleObserverUpdate(metricKey: metricKey, completionHandler: completionHandler)
        }
    }

    /// Called at launch: starts observers immediately when connected, and also detects
    /// upgrades from v1 where the user already granted HealthKit access before `connected` existed.
    func startObserversIfConnected() {
        if memory.connected {
            startObservers()
            return
        }
        Task { [weak self] in
            guard let self else { return }
            if await self.reader.asked() {
                self.startObservers()
            }
        }
    }

    /// Handles an `HKObserverQuery` wake with 3-strikes safety:
    /// always persists dirty state, calls `completionHandler()` immediately when locked,
    /// and races background sync against the strict 15-second budget with `defer { completionHandler() }`.
    nonisolated func handleObserverUpdate(
        metricKey: String,
        completionHandler: @escaping @Sendable () -> Void
    ) {
        let once = CompletionOnce(completionHandler)
        Task { @MainActor [weak self] in
            defer { once.call() }
            guard let self else { return }
            self.memory.markDirty(metricKey)
            guard self.isProtectedDataAvailable() else {
                if !self.running { self.state = .locked }
                return
            }
            await self.runWithinBudget(trigger: .observer(metricKey), budget: self.backgroundBudget)
        }
    }

    /// Called on `UIApplication.protectedDataDidBecomeAvailableNotification`.
    func onDeviceUnlocked() {
        guard memory.connected else { return }
        guard !memory.dirtyKeys.isEmpty || state == .locked else { return }
        sync(trigger: .unlock)
    }

    /// Triggers sync if due for `.foreground` (5-min silent cooldown) or `.backgroundRefresh` (15s budget).
    func syncIfDue(trigger: Trigger) async {
        guard memory.connected else { return }
        switch trigger {
        case .foreground:
            let hasDirty = !memory.dirtyKeys.isEmpty
            let needsBackfill = SummaryMetric.allCases.contains { !memory.backfillDone($0) }
            if !hasDirty && !needsBackfill && state == .idle,
               let last = memory.lastSyncAt,
               now().timeIntervalSince(last) < Self.foregroundCooldown {
                return
            }
            guard isProtectedDataAvailable() else { return }
            await sync(trigger: .foreground).value

        case .backgroundRefresh:
            let hasDirty = !memory.dirtyKeys.isEmpty
            let needsBackfill = SummaryMetric.allCases.contains { !memory.backfillDone($0) }
            let overdue = memory.lastSyncAt.map { now().timeIntervalSince($0) >= Self.backgroundRefreshInterval } ?? true
            guard hasDirty || needsBackfill || overdue else { return }
            guard isProtectedDataAvailable() else {
                if !running { state = .locked }
                return
            }
            await runWithinBudget(trigger: .backgroundRefresh, budget: backgroundBudget)

        default:
            await sync(trigger: trigger).value
        }
    }

    // MARK: - Sync Control

    @discardableResult
    func sync(trigger: Trigger = .manual) -> Task<Void, Never> {
        if let existing = run {
            if trigger.keepsScreenAwake {
                UIApplication.shared.isIdleTimerDisabled = true
            }
            return existing
        }

        let deadline = trigger.isBackground ? now().addingTimeInterval(backgroundBudget) : nil
        activeTrigger = trigger

        if trigger.keepsScreenAwake {
            UIApplication.shared.isIdleTimerDisabled = true
        }
        if !trigger.isBackground {
            backgroundTaskId = UIApplication.shared.beginBackgroundTask(withName: "HealthSync") { [weak self] in
                self?.run?.cancel()
                self?.endBackgroundTask()
            }
        }

        let started = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                UIApplication.shared.isIdleTimerDisabled = false
                self.endBackgroundTask()
                self.run = nil
                self.activeTrigger = nil
            }
            await self.performSync(trigger: trigger, deadline: deadline)
        }
        run = started
        return started
    }

    /// Cancels any in-flight sync and waits until it settles cleanly.
    func stop() async {
        guard let existing = run else { return }
        existing.cancel()
        await existing.value
    }

    /// Resets local anchors/cursors, bumps generation, and starts a fresh newest-first sync.
    @discardableResult
    func readAgain() async -> Task<Void, Never> {
        await stop()
        memory.resetForReadAgain()
        return sync(trigger: .readAgain)
    }

    /// Unpairing: stops observers, cancels in-flight sync, and wipes all per-pairing `HealthMemory`.
    func end() async {
        reader.stopObservers()
        await stop()
        memory.forget()
        lastSyncAt = nil
        earliestAllowed = [:]
        state = .idle
    }

    // MARK: - Status Wording

    var activeStatusText: String {
        switch state {
        case let .fillingHistory(month): "Filling history · \(month)"
        default: "Syncing…"
        }
    }

    func statusText(person: String) -> String {
        switch state {
        case .syncing:
            return "Syncing…"
        case let .fillingHistory(month):
            return "Filling history · \(month)"
        case .locked:
            return "Unlock to sync"
        case .unreachable:
            return "Can't reach Rufi"
        case let .error(message):
            return message
        case .idle:
            if let last = lastSyncAt {
                return Self.syncedLabel(last, now: now(), zone: reportingZone())
            }
            return "Sync sends \(person)'s Apple Health data to Rufi on your Mac."
        }
    }

    var compactStatusText: String {
        switch state {
        case .syncing, .fillingHistory:
            return "Syncing…"
        case .locked:
            return "Unlock to sync"
        case .unreachable:
            return "Can't reach Rufi"
        case .error:
            return "Can't reach Rufi"
        case .idle:
            guard let last = lastSyncAt else { return "" }
            return Self.compactSyncedLabel(last, now: now(), zone: reportingZone())
        }
    }

    static func syncedLabel(_ date: Date, now: Date = .now, zone: TimeZone = .current) -> String {
        let cal = HealthDates.gregorian(in: zone)
        if cal.isDate(date, inSameDayAs: now) {
            var style = Date.FormatStyle.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
            style.timeZone = zone
            return "Synced \(date.formatted(style))"
        }
        var style = Date.FormatStyle.dateTime.day().month(.abbreviated).hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
        style.timeZone = zone
        return "Synced \(date.formatted(style))"
    }

    static func compactSyncedLabel(_ date: Date, now: Date = .now, zone: TimeZone = .current) -> String {
        let cal = HealthDates.gregorian(in: zone)
        if cal.isDate(date, inSameDayAs: now) {
            var style = Date.FormatStyle.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
            style.timeZone = zone
            return "Synced \(date.formatted(style))"
        }
        var style = Date.FormatStyle.dateTime.day().month(.abbreviated)
        style.timeZone = zone
        return "Synced \(date.formatted(style))"
    }

    // MARK: - Serialized Sync Pipeline

    private func runWithinBudget(trigger: Trigger, budget: TimeInterval) async {
        let task = sync(trigger: trigger)
        let isBg = activeTrigger?.isBackground ?? true
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                await task.value
            }
            group.addTask {
                try? await Task.sleep(for: .seconds(budget))
            }
            await group.next()
            if isBg {
                task.cancel()
            }
            group.cancelAll()
        }
    }

    private func budgetExhausted(_ deadline: Date?) -> Bool {
        if Task.isCancelled { return true }
        if let deadline, now() >= deadline { return true }
        return false
    }

    private func performSync(trigger: Trigger, deadline: Date?) async {
        guard isProtectedDataAvailable() else {
            memory.markDirty("*")
            state = .locked
            return
        }

        state = .syncing
        let zone = reportingZone()

        do {
            // Phase 1: Check earliestAuthorizedSampleDate and reset anchors/backfill if it moved earlier.
            let currentAllowed = await reader.earliestAuthorizedDates()
            earliestAllowed = currentAllowed
            reconcileAllowedFrom(currentAllowed)

            // Phase 2: Anchored readings & workouts (page <= 500, anchor saved only after 200 OK).
            for metric in ReadingMetric.allCases {
                if budgetExhausted(deadline) { return finishPaused() }
                try await syncReadingMetric(metric, allowed: currentAllowed[metric.rawValue], zone: zone, deadline: deadline)
            }
            if budgetExhausted(deadline) { return finishPaused() }
            try await syncWorkouts(allowed: currentAllowed[HealthMetricKey.workout], zone: zone, deadline: deadline)

            // Phase 3: Rolling summaries window min(lastOkDay, today - 7d)..now (day + 15m).
            for metric in SummaryMetric.allCases {
                if budgetExhausted(deadline) { return finishPaused() }
                try await syncRollingSummary(metric, allowed: currentAllowed[metric.rawValue], zone: zone, deadline: deadline)
            }

            // Phase 4: Backfill newest month first toward historyFrom -> allowedFrom / earliestSampleDate.
            for metric in SummaryMetric.allCases where !memory.backfillDone(metric) {
                if budgetExhausted(deadline) { return finishPaused() }
                try await backfillSummary(metric, allowed: currentAllowed[metric.rawValue], zone: zone, deadline: deadline)
            }

            // Phase 5: Monthly full-history daily reconcile (>30 days since last full daily pass).
            if !budgetExhausted(deadline) {
                try await reconcileFullDailyHistoryIfDue(allowedMap: currentAllowed, zone: zone, deadline: deadline)
            }

            // All phases finished cleanly (or hit cancellation right at the end).
            if Task.isCancelled {
                finishPaused()
                return
            }
            memory.clearAllDirty()
            let completedAt = now()
            memory.lastSyncAt = completedAt
            lastSyncAt = completedAt
            state = .idle
        } catch let error as HealthProblem {
            handleHealthError(error)
        } catch let error as Door.Problem {
            handleDoorError(error)
        } catch {
            if Task.isCancelled {
                finishPaused()
            } else {
                memory.markDirty("*")
                state = .error("Apple Health couldn't be synced. Try again.")
            }
        }
    }

    private func finishPaused() {
        // When stopped by user or background budget, keep partial progress already ACKed.
        if lastSyncAt == nil, let stored = memory.lastSyncAt {
            lastSyncAt = stored
        }
        state = .idle
    }

    private func handleHealthError(_ problem: HealthProblem) {
        if Task.isCancelled {
            finishPaused()
            return
        }
        switch problem {
        case .locked:
            memory.markDirty("*")
            state = .locked
        case .badAnchor:
            state = .error("Rufi lost its place in Apple Health. Tap Read History Again.")
        case .notAvailable:
            state = .error("This iPhone has no Apple Health.")
        case .failed:
            memory.markDirty("*")
            state = .error("Apple Health couldn't be read. Try again.")
        }
    }

    private func handleDoorError(_ problem: Door.Problem) {
        if Task.isCancelled {
            finishPaused()
            return
        }
        switch problem {
        case .unreachable:
            memory.markDirty("*")
            state = .unreachable
        case .unpaired:
            unpaired()
            state = .error("This iPhone was unpaired on your Mac. Pair again to sync.")
        case let .refused(words):
            state = .error(words)
        case .codeExpired, .mismatch:
            state = .error("Update Rufi on your iPhone (or on your Mac) so they match.")
        }
    }

    private func reconcileAllowedFrom(_ current: [String: Date]) {
        for (metricKey, _) in HealthMetricKey.observableTypes {
            let previous = memory.allowedFrom(metricKey)
            let updated = current[metricKey]
            let movedEarlier: Bool = switch (previous, updated) {
            case (.some, .none): true
            case let (.some(prev), .some(next)): next < prev
            default: false
            }
            if movedEarlier {
                if let reading = ReadingMetric(rawValue: metricKey) {
                    memory.clearReadingAnchor(reading)
                } else if metricKey == HealthMetricKey.workout {
                    memory.clearWorkoutAnchor()
                } else if let summary = SummaryMetric(rawValue: metricKey) {
                    memory.saveBackfillDone(false, for: summary)
                }
            }
            memory.saveAllowedFrom(updated, for: metricKey)
        }
    }

    private func syncReadingMetric(
        _ metric: ReadingMetric,
        allowed: Date?,
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        while !budgetExhausted(deadline) {
            let existingAnchor = memory.readingAnchor(metric)
            let page = try await reader.readingPage(for: metric, from: existingAnchor, limit: Self.anchoredPageSize)
            if page.entries == 0 {
                if existingAnchor != nil, page.anchor != existingAnchor {
                    memory.saveReadingAnchor(page.anchor, for: metric)
                }
                memory.clearDirty(metric.rawValue)
                break
            }

            let wantReset = memory.isPendingReset(metric.rawValue) && !page.upsert.isEmpty
            let slice = ReadingSlice(
                metric: metric,
                upsert: page.upsert,
                delete: page.deleted,
                allowedFrom: allowed.map(HealthDates.isoUTC),
                historyFrom: nil,
                backfillDone: page.entries < Self.anchoredPageSize ? true : nil,
                reset: wantReset ? true : nil
            )
            let payload = DeviceSyncPayload(
                syncId: UUID().uuidString,
                reportingZone: zone.identifier,
                policyVersion: DeviceSyncPayload.currentPolicyVersion,
                generation: memory.generation,
                summaries: nil,
                readings: [slice],
                workouts: nil
            )
            let body = try payload.encodeJSON()
            _ = try await door.sync(body)

            // Persist anchor ONLY after 200 OK from the Mac.
            memory.saveReadingAnchor(page.anchor, for: metric)
            if wantReset {
                memory.clearPendingReset(metric.rawValue)
            }
            memory.clearDirty(metric.rawValue)

            if page.entries < Self.anchoredPageSize { break }
        }
    }

    private func syncWorkouts(
        allowed: Date?,
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        while !budgetExhausted(deadline) {
            let existingAnchor = memory.workoutAnchor
            let page = try await reader.workoutPage(from: existingAnchor, limit: Self.anchoredPageSize)
            if page.entries == 0 {
                if existingAnchor != nil, page.anchor != existingAnchor {
                    memory.saveWorkoutAnchor(page.anchor)
                }
                memory.clearDirty(HealthMetricKey.workout)
                break
            }

            let wantReset = memory.isPendingReset(HealthMetricKey.workout) && !page.upsert.isEmpty
            let slice = WorkoutSlice(
                upsert: page.upsert,
                delete: page.deleted,
                allowedFrom: allowed.map(HealthDates.isoUTC),
                historyFrom: nil,
                backfillDone: page.entries < Self.anchoredPageSize ? true : nil,
                reset: wantReset ? true : nil
            )
            let payload = DeviceSyncPayload(
                syncId: UUID().uuidString,
                reportingZone: zone.identifier,
                policyVersion: DeviceSyncPayload.currentPolicyVersion,
                generation: memory.generation,
                summaries: nil,
                readings: nil,
                workouts: slice
            )
            let body = try payload.encodeJSON()
            _ = try await door.sync(body)

            // Persist anchor ONLY after 200 OK from the Mac.
            memory.saveWorkoutAnchor(page.anchor)
            if wantReset {
                memory.clearPendingReset(HealthMetricKey.workout)
            }
            memory.clearDirty(HealthMetricKey.workout)

            if page.entries < Self.anchoredPageSize { break }
        }
    }

    private func syncRollingSummary(
        _ metric: SummaryMetric,
        allowed: Date?,
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        let currentNow = now()
        let today = HealthDates.localDate(of: currentNow, in: zone)
        let tomorrow = HealthDates.addDays(1, to: today, in: zone)
        let sevenDaysAgo = HealthDates.addDays(-7, to: today, in: zone)
        let thirtyOneDaysAgo = HealthDates.addDays(-31, to: today, in: zone)

        var startDay = sevenDaysAgo
        if let lastOk = memory.lastOkDay(metric) {
            startDay = max(thirtyOneDaysAgo, min(lastOk, sevenDaysAgo))
        }
        if let allowed {
            let allowedDay = HealthDates.localDate(of: allowed, in: zone)
            startDay = max(startDay, allowedDay)
        }
        if startDay > today {
            startDay = today
        }

        guard let dayStart = HealthDates.startOfLocalDate(startDay, in: zone),
              let dayEnd = HealthDates.startOfLocalDate(tomorrow, in: zone),
              dayEnd > dayStart
        else { return }

        let dayRows = try await reader.summaryRows(
            for: metric,
            grain: .day,
            rangeStart: dayStart,
            rangeEnd: dayEnd,
            reportingZone: zone
        )

        let dayResetKey = HealthMemory.summaryResetKey(metric, .day)
        let wantDayReset = memory.isPendingReset(dayResetKey) && !dayRows.isEmpty
        let historyFromDay = memory.historyFrom(metric) ?? startDay
        let daySlice = SummarySlice(
            metric: metric,
            grain: .day,
            rangeStartMs: HealthDates.epochMs(dayStart),
            rangeEndMs: HealthDates.epochMs(dayEnd),
            rows: dayRows,
            allowedFrom: allowed.map(HealthDates.isoUTC),
            historyFrom: historyFromDay,
            backfillDone: nil,
            reset: wantDayReset ? true : nil
        )

        var slices: [SummarySlice] = [daySlice]
        var clearedDayReset = false
        var cleared15mReset = false
        if metric.has15m {
            let m15EndMs = HealthDates.ceil15mMs(HealthDates.epochMs(currentNow))
            var m15StartMs = HealthDates.floor15mMs(HealthDates.epochMs(dayStart))
            if let allowed {
                m15StartMs = max(m15StartMs, HealthDates.floor15mMs(HealthDates.epochMs(allowed)))
            }
            if m15EndMs > m15StartMs {
                let chunkSpanMs = Int64(Self.max15mSliceDays) * 24 * 60 * 60 * 1000
                var cursorMs = m15StartMs
                let m15ResetKey = HealthMemory.summaryResetKey(metric, .m15)
                while cursorMs < m15EndMs {
                    if budgetExhausted(deadline) { return }
                    let nextMs = min(m15EndMs, cursorMs + chunkSpanMs)
                    let m15Rows = try await reader.summaryRows(
                        for: metric,
                        grain: .m15,
                        rangeStart: Date(timeIntervalSince1970: Double(cursorMs) / 1000.0),
                        rangeEnd: Date(timeIntervalSince1970: Double(nextMs) / 1000.0),
                        reportingZone: zone
                    )
                    let want15mReset = !cleared15mReset && memory.isPendingReset(m15ResetKey) && !m15Rows.isEmpty
                    let m15Slice = SummarySlice(
                        metric: metric,
                        grain: .m15,
                        rangeStartMs: cursorMs,
                        rangeEndMs: nextMs,
                        rows: m15Rows,
                        allowedFrom: allowed.map(HealthDates.isoUTC),
                        historyFrom: historyFromDay,
                        backfillDone: nil,
                        reset: want15mReset ? true : nil
                    )
                    if cursorMs == m15StartMs {
                        slices.append(m15Slice)
                        try await sendSummarySlices(slices, zone: zone)
                        slices = []
                        if wantDayReset {
                            memory.clearPendingReset(dayResetKey)
                            clearedDayReset = true
                        }
                    } else {
                        try await sendSummarySlices([m15Slice], zone: zone)
                    }
                    if want15mReset {
                        memory.clearPendingReset(m15ResetKey)
                        cleared15mReset = true
                    }
                    cursorMs = nextMs
                }
            }
        }

        if !slices.isEmpty {
            try await sendSummarySlices(slices, zone: zone)
            if wantDayReset && !clearedDayReset {
                memory.clearPendingReset(dayResetKey)
            }
        }

        // Persist rolling cursors ONLY after 200 OK.
        memory.saveLastOkDay(today, for: metric)
        if memory.historyFrom(metric) == nil {
            memory.saveHistoryFrom(startDay, for: metric)
        }
        memory.clearDirty(metric.rawValue)
    }

    private func backfillSummary(
        _ metric: SummaryMetric,
        allowed: Date?,
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        guard let earliestSample = try await reader.earliestSampleDate(for: metric) else {
            memory.saveBackfillDone(true, for: metric)
            return
        }

        let targetDate = allowed.map { max(earliestSample, $0) } ?? earliestSample
        let targetDay = HealthDates.localDate(of: targetDate, in: zone)
        let today = HealthDates.localDate(of: now(), in: zone)
        let defaultCursor = HealthDates.addDays(-7, to: today, in: zone)

        while !budgetExhausted(deadline) {
            let cursorDay = memory.historyFrom(metric) ?? defaultCursor
            if cursorDay <= targetDay {
                memory.saveBackfillDone(true, for: metric)
                break
            }

            let stepped = metric.has15m
                ? HealthDates.addDays(-Self.max15mSliceDays, to: cursorDay, in: zone)
                : HealthDates.addMonths(-1, to: cursorDay, in: zone)
            let chunkStartDay = max(targetDay, stepped)
            let isFinal = chunkStartDay <= targetDay

            state = .fillingHistory(HealthDates.monthLabel(for: chunkStartDay, in: zone))

            guard let chunkStart = HealthDates.startOfLocalDate(chunkStartDay, in: zone),
                  let chunkEnd = HealthDates.startOfLocalDate(cursorDay, in: zone),
                  chunkEnd > chunkStart
            else {
                memory.saveBackfillDone(true, for: metric)
                break
            }

            let dayRows = try await reader.summaryRows(
                for: metric,
                grain: .day,
                rangeStart: chunkStart,
                rangeEnd: chunkEnd,
                reportingZone: zone
            )

            let dayResetKey = HealthMemory.summaryResetKey(metric, .day)
            let wantDayReset = memory.isPendingReset(dayResetKey) && !dayRows.isEmpty
            var slices: [SummarySlice] = [
                SummarySlice(
                    metric: metric,
                    grain: .day,
                    rangeStartMs: HealthDates.epochMs(chunkStart),
                    rangeEndMs: HealthDates.epochMs(chunkEnd),
                    rows: dayRows,
                    allowedFrom: allowed.map(HealthDates.isoUTC),
                    historyFrom: chunkStartDay,
                    backfillDone: isFinal ? true : nil,
                    reset: wantDayReset ? true : nil
                )
            ]

            var want15mReset = false
            let m15ResetKey = HealthMemory.summaryResetKey(metric, .m15)
            if metric.has15m {
                var m15StartMs = HealthDates.floor15mMs(HealthDates.epochMs(chunkStart))
                if let allowed {
                    m15StartMs = max(m15StartMs, HealthDates.floor15mMs(HealthDates.epochMs(allowed)))
                }
                let m15EndMs = HealthDates.ceil15mMs(HealthDates.epochMs(chunkEnd))
                if m15EndMs > m15StartMs {
                    let m15Rows = try await reader.summaryRows(
                        for: metric,
                        grain: .m15,
                        rangeStart: Date(timeIntervalSince1970: Double(m15StartMs) / 1000.0),
                        rangeEnd: Date(timeIntervalSince1970: Double(m15EndMs) / 1000.0),
                        reportingZone: zone
                    )
                    want15mReset = memory.isPendingReset(m15ResetKey) && !m15Rows.isEmpty
                    slices.append(
                        SummarySlice(
                            metric: metric,
                            grain: .m15,
                            rangeStartMs: m15StartMs,
                            rangeEndMs: m15EndMs,
                            rows: m15Rows,
                            allowedFrom: allowed.map(HealthDates.isoUTC),
                            historyFrom: chunkStartDay,
                            backfillDone: isFinal ? true : nil,
                            reset: want15mReset ? true : nil
                        )
                    )
                }
            }

            try await sendSummarySlices(slices, zone: zone)

            // Persist backfill cursor ONLY after 200 OK.
            memory.saveHistoryFrom(chunkStartDay, for: metric)
            if wantDayReset { memory.clearPendingReset(dayResetKey) }
            if want15mReset { memory.clearPendingReset(m15ResetKey) }
            if isFinal {
                memory.saveBackfillDone(true, for: metric)
                break
            }
        }
    }

    private func reconcileFullDailyHistoryIfDue(
        allowedMap: [String: Date],
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        guard SummaryMetric.allCases.allSatisfy({ memory.backfillDone($0) }) else { return }
        let currentNow = now()
        guard let lastReconcile = memory.lastFullReconcile else {
            memory.lastFullReconcile = currentNow
            return
        }
        guard currentNow.timeIntervalSince(lastReconcile) >= Self.fullReconcileInterval else { return }

        let today = HealthDates.localDate(of: currentNow, in: zone)
        let tomorrow = HealthDates.addDays(1, to: today, in: zone)

        for metric in SummaryMetric.allCases {
            guard var cursorDay = memory.historyFrom(metric), cursorDay <= today else { continue }
            if let allowed = allowedMap[metric.rawValue] {
                cursorDay = max(cursorDay, HealthDates.localDate(of: allowed, in: zone))
            }
            while cursorDay <= today {
                if budgetExhausted(deadline) { return }
                let nextDay = min(tomorrow, HealthDates.addDays(365, to: cursorDay, in: zone))
                guard let start = HealthDates.startOfLocalDate(cursorDay, in: zone),
                      let end = HealthDates.startOfLocalDate(nextDay, in: zone),
                      end > start
                else { break }

                let rows = try await reader.summaryRows(
                    for: metric,
                    grain: .day,
                    rangeStart: start,
                    rangeEnd: end,
                    reportingZone: zone
                )
                let slice = SummarySlice(
                    metric: metric,
                    grain: .day,
                    rangeStartMs: HealthDates.epochMs(start),
                    rangeEndMs: HealthDates.epochMs(end),
                    rows: rows,
                    allowedFrom: allowedMap[metric.rawValue].map(HealthDates.isoUTC),
                    historyFrom: memory.historyFrom(metric),
                    backfillDone: true,
                    reset: nil
                )
                try await sendSummarySlices([slice], zone: zone)
                cursorDay = nextDay
            }
        }
        memory.lastFullReconcile = currentNow
    }

    private func sendSummarySlices(_ slices: [SummarySlice], zone: TimeZone) async throws {
        let payload = DeviceSyncPayload(
            syncId: UUID().uuidString,
            reportingZone: zone.identifier,
            policyVersion: DeviceSyncPayload.currentPolicyVersion,
            generation: memory.generation,
            summaries: slices,
            readings: nil,
            workouts: nil
        )
        let body = try payload.encodeJSON()
        _ = try await door.sync(body)
    }

    private func endBackgroundTask() {
        guard backgroundTaskId != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTaskId)
        backgroundTaskId = .invalid
    }
}
