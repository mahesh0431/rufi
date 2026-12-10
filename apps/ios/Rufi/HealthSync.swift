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

    /// Pinned canonical IANA reporting time zone established on first committed sync,
    /// so travel doesn't shift daily boundaries against the Mac.
    var reportingZoneId: String? {
        get { defaults.string(forKey: key("reportingZone")) }
        nonmutating set {
            if let newValue {
                defaults.set(newValue, forKey: key("reportingZone"))
            } else {
                defaults.removeObject(forKey: key("reportingZone"))
            }
        }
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

    /// Metric keys whose `allowedFrom` restriction was lifted and must send explicit
    /// `"allowedFrom": null` until ACKed so the Mac clears `device_sync.allowed_from`.
    var pendingClearAllowedFromKeys: Set<String> {
        Set(defaults.stringArray(forKey: key("pendingClearAllowedFrom")) ?? [])
    }

    func markAllowedFromCleared(_ metricKey: String) {
        var set = pendingClearAllowedFromKeys
        set.insert(metricKey)
        defaults.set(Array(set).sorted(), forKey: key("pendingClearAllowedFrom"))
    }

    func isPendingClearAllowedFrom(_ metricKey: String) -> Bool {
        pendingClearAllowedFromKeys.contains(metricKey)
    }

    func clearPendingAllowedFrom(_ metricKey: String) {
        var set = pendingClearAllowedFromKeys
        set.remove(metricKey)
        if set.isEmpty {
            defaults.removeObject(forKey: key("pendingClearAllowedFrom"))
        } else {
            defaults.set(Array(set).sorted(), forKey: key("pendingClearAllowedFrom"))
        }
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

    /// Bumps generation, resets all anchors, summary cursors, and pinned reporting zone,
    /// and queues `reset: true` on the first non-empty slice of each metric/grain.
    func resetForReadAgain() {
        generation = generation + 1
        reportingZoneId = nil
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

/// Ensures an `HKObserverQueryCompletionHandler` (or continuation) is invoked exactly once.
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
/// Handles observer wakes (with strict independent 15s deadline and guaranteed completionHandler),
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
    /// True ONLY after the user explicitly tapped Connect Apple Health on this pairing.
    private(set) var connected: Bool
    var running: Bool { run != nil }
    var wasConnected: Bool { connected }

    private let reader: any HealthReading
    private let door: any SyncSending
    private let memory: HealthMemory
    private let unpaired: () -> Void
    private let isProtectedDataAvailable: @MainActor () -> Bool
    private let now: @Sendable () -> Date
    private let reportingZone: @Sendable () -> TimeZone
    private let backgroundBudget: TimeInterval

    private var ended = false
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
        self.connected = memory.connected
    }

    // MARK: - Observers & Lifecycle Hooks

    /// Called ONLY when the user explicitly taps Connect Apple Health on this pairing.
    func connect() {
        guard !ended else { return }
        memory.connected = true
        connected = true
        if !running { state = .idle }
        startObservers()
    }

    /// Registers `HKObserverQuery` + hourly background delivery for this pairing.
    func startObservers() {
        guard !ended else { return }
        memory.connected = true
        connected = true
        reader.startObservers { [weak self] metricKey, completionHandler in
            guard let self else {
                completionHandler()
                return
            }
            self.handleObserverUpdate(metricKey: metricKey, completionHandler: completionHandler)
        }
    }

    /// Called at launch: starts observers ONLY when this pairing was explicitly connected.
    /// Never infers connection from app-wide HealthKit authorization (prevents cross-person leaks after re-pair).
    func startObserversIfConnected() {
        guard !ended, memory.connected else { return }
        startObservers()
    }

    /// Handles an `HKObserverQuery` wake with 3-strikes safety:
    /// - After `end()`, acknowledges once immediately with zero reads/writes/uploads.
    /// - Persists dirty state and acknowledges immediately when locked.
    /// - Schedules an independent 15-second timer calling `completionHandler()` directly,
    ///   without blocking on a slow HealthKit call or cancelling an ongoing foreground/manual sync.
    nonisolated func handleObserverUpdate(
        metricKey: String,
        completionHandler: @escaping @Sendable () -> Void
    ) {
        let once = CompletionOnce(completionHandler)
        Task { @MainActor [weak self] in
            guard let self, !self.ended else {
                once.call()
                return
            }
            self.memory.markDirty(metricKey)
            guard self.isProtectedDataAvailable() else {
                if !self.running { self.state = .locked }
                once.call()
                return
            }
            self.runObserverWithDeadline(trigger: .observer(metricKey), budget: self.backgroundBudget, once: once)
        }
    }

    /// Called on `UIApplication.protectedDataDidBecomeAvailableNotification`.
    func onDeviceUnlocked() {
        guard !ended, memory.connected else { return }
        guard !memory.dirtyKeys.isEmpty || state == .locked else { return }
        sync(trigger: .unlock)
    }

    /// Triggers sync if due for `.foreground` (5-min silent cooldown) or `.backgroundRefresh` (15s budget).
    func syncIfDue(trigger: Trigger) async {
        guard !ended, memory.connected else { return }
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
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let once = CompletionOnce { cont.resume() }
                runObserverWithDeadline(trigger: .backgroundRefresh, budget: backgroundBudget, once: once)
            }

        default:
            await sync(trigger: trigger).value
        }
    }

    // MARK: - Sync Control

    @discardableResult
    func sync(trigger: Trigger = .manual) -> Task<Void, Never> {
        guard !ended else { return Task {} }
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

    /// Resets local anchors/cursors/pinned timezone, bumps generation, and starts a fresh newest-first sync.
    @discardableResult
    func readAgain() async -> Task<Void, Never> {
        guard !ended else { return Task {} }
        await stop()
        guard !ended else { return Task {} }
        memory.resetForReadAgain()
        return sync(trigger: .readAgain)
    }

    /// Unpairing: synchronously marks ended before any await, stops observers, cancels in-flight sync,
    /// and wipes all per-pairing `HealthMemory`.
    func end() async {
        ended = true
        connected = false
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
        let zone = displayZone()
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
                return Self.syncedLabel(last, now: now(), zone: zone)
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
            return "Sync issue"
        case .idle:
            guard let last = lastSyncAt else { return "" }
            return Self.compactSyncedLabel(last, now: now(), zone: displayZone())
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

    // MARK: - Non-Blocking Observer Deadline

    private func runObserverWithDeadline(trigger: Trigger, budget: TimeInterval, once: CompletionOnce) {
        let alreadyRunning = (run != nil)
        let task = sync(trigger: trigger)
        let ownsBackgroundRun = !alreadyRunning && (activeTrigger?.isBackground == true)

        let timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(budget))
            guard !Task.isCancelled else { return }
            once.call()
            if ownsBackgroundRun {
                await MainActor.run { [weak self] in
                    if let self, self.run == task, self.activeTrigger?.isBackground == true {
                        task.cancel()
                    }
                }
            }
        }

        Task {
            await task.value
            timer.cancel()
            once.call()
        }
    }

    // MARK: - Serialized Sync Pipeline

    private func budgetExhausted(_ deadline: Date?) -> Bool {
        if ended || Task.isCancelled { return true }
        if let deadline, now() >= deadline { return true }
        return false
    }

    /// Uses the pinned IANA reporting zone once established, or canonicalizes the current zone
    /// (falling back to UTC if non-IANA).
    private func resolveReportingZone() -> TimeZone {
        if let saved = memory.reportingZoneId,
           let tz = TimeZone(identifier: saved),
           HealthDates.canonicalIANAIdentifier(for: tz) != nil {
            return tz
        }
        return HealthDates.canonicalReportingZone(from: reportingZone())
    }

    private func displayZone() -> TimeZone {
        HealthDates.canonicalReportingZone(from: reportingZone())
    }

    private func performSync(trigger: Trigger, deadline: Date?) async {
        guard !ended else { return }
        guard isProtectedDataAvailable() else {
            memory.markDirty("*")
            state = .locked
            return
        }

        state = .syncing
        let zone = resolveReportingZone()

        do {
            // Phase 1: Check earliestAuthorizedSampleDate; preserve prior cutoffs on lookup error,
            // and reset anchor/backfill + queue explicit `allowedFrom: null` if a restriction lifted.
            let effectiveAllowed = await resolveAllowedFrom()
            guard !ended else { return }

            // Phase 2: Anchored readings & workouts (page <= 500, anchor saved only after 200 OK).
            for metric in ReadingMetric.allCases {
                if budgetExhausted(deadline) { return finishPaused() }
                try await syncReadingMetric(metric, effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
            }
            if budgetExhausted(deadline) { return finishPaused() }
            try await syncWorkouts(effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)

            // Phase 3: Rolling summaries window min(lastOkDay, today - 7d)..now in bounded chunks (day + 15m).
            for metric in SummaryMetric.allCases {
                if budgetExhausted(deadline) { return finishPaused() }
                try await syncRollingSummary(metric, effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
            }

            // Phase 4: Backfill newest month first toward historyFrom -> allowedFrom / earliestSampleDate.
            for metric in SummaryMetric.allCases where !memory.backfillDone(metric) {
                if budgetExhausted(deadline) { return finishPaused() }
                try await backfillSummary(metric, effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
            }

            // Phase 5: Monthly full-history daily reconcile (>30 days since last full daily pass).
            if !budgetExhausted(deadline) {
                try await reconcileFullDailyHistoryIfDue(effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
            }

            guard !ended else { return }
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
        } catch is CancellationError {
            finishPaused()
        } catch {
            guard !ended else { return }
            if Task.isCancelled {
                finishPaused()
            } else {
                memory.markDirty("*")
                state = .error("Apple Health couldn't be synced. Try again.")
            }
        }
    }

    private func finishPaused() {
        guard !ended else { return }
        if lastSyncAt == nil, let stored = memory.lastSyncAt {
            lastSyncAt = stored
        }
        state = .idle
    }

    private func handleHealthError(_ problem: HealthProblem) {
        guard !ended else { return }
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
        guard !ended else { return }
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
            if !ended {
                state = .error("This iPhone was unpaired on your Mac. Pair again to sync.")
            }
        case let .refused(words):
            state = .error(words)
        case .codeExpired, .mismatch:
            state = .error("Update Rufi on your iPhone (or on your Mac) so they match.")
        }
    }

    private func resolveAllowedFrom() async -> [String: Date] {
        guard let fetched = await reader.earliestAuthorizedDates() else {
            // Lookup failed: preserve previously known cutoffs instead of treating as unrestricted.
            var preserved: [String: Date] = [:]
            for (metricKey, _) in HealthMetricKey.observableTypes {
                if let saved = memory.allowedFrom(metricKey) {
                    preserved[metricKey] = saved
                }
            }
            if !ended { earliestAllowed = preserved }
            return preserved
        }
        guard !ended else { return fetched }
        earliestAllowed = fetched

        for (metricKey, _) in HealthMetricKey.observableTypes {
            let previous = memory.allowedFrom(metricKey)
            let updated = fetched[metricKey]
            let lifted = (previous != nil && updated == nil)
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
            if lifted {
                memory.markAllowedFromCleared(metricKey)
            } else if updated != nil {
                memory.clearPendingAllowedFrom(metricKey)
            }
            memory.saveAllowedFrom(updated, for: metricKey)
        }
        return fetched
    }

    private func allowedFromField(for metricKey: String, effectiveAllowed: [String: Date]) -> NullableField<String> {
        if let date = effectiveAllowed[metricKey] {
            return .value(HealthDates.isoUTC(date))
        }
        if memory.isPendingClearAllowedFrom(metricKey) {
            return .null
        }
        return .omit
    }

    private func syncReadingMetric(
        _ metric: ReadingMetric,
        effectiveAllowed: [String: Date],
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        while !budgetExhausted(deadline) {
            let existingAnchor = memory.readingAnchor(metric)
            let page = try await reader.readingPage(for: metric, from: existingAnchor, limit: Self.anchoredPageSize)
            guard !ended else { throw CancellationError() }

            let allowedField = allowedFromField(for: metric.rawValue, effectiveAllowed: effectiveAllowed)
            if page.fetchedCount == 0 && allowedField != .null {
                memory.clearDirty(metric.rawValue)
                break
            }

            let hasMore = page.fetchedCount >= Self.anchoredPageSize
            let wantReset = memory.isPendingReset(metric.rawValue) && !page.upsert.isEmpty
            let slice = ReadingSlice(
                metric: metric,
                upsert: page.upsert,
                delete: page.deleted,
                allowedFrom: allowedField,
                historyFrom: nil,
                backfillDone: !hasMore ? true : nil,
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
            try await sendPayload(payload, zone: zone)

            // Persist anchor ONLY after 200 OK from the Mac.
            if page.fetchedCount > 0 {
                memory.saveReadingAnchor(page.anchor, for: metric)
            }
            if wantReset {
                memory.clearPendingReset(metric.rawValue)
            }
            if allowedField == .null {
                memory.clearPendingAllowedFrom(metric.rawValue)
            }
            memory.clearDirty(metric.rawValue)

            if !hasMore { break }
        }
    }

    private func syncWorkouts(
        effectiveAllowed: [String: Date],
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        while !budgetExhausted(deadline) {
            let existingAnchor = memory.workoutAnchor
            let page = try await reader.workoutPage(from: existingAnchor, limit: Self.anchoredPageSize)
            guard !ended else { throw CancellationError() }

            let allowedField = allowedFromField(for: HealthMetricKey.workout, effectiveAllowed: effectiveAllowed)
            if page.fetchedCount == 0 && allowedField != .null {
                memory.clearDirty(HealthMetricKey.workout)
                break
            }

            let hasMore = page.fetchedCount >= Self.anchoredPageSize
            let wantReset = memory.isPendingReset(HealthMetricKey.workout) && !page.upsert.isEmpty
            let slice = WorkoutSlice(
                upsert: page.upsert,
                delete: page.deleted,
                allowedFrom: allowedField,
                historyFrom: nil,
                backfillDone: !hasMore ? true : nil,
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
            try await sendPayload(payload, zone: zone)

            // Persist anchor ONLY after 200 OK from the Mac.
            if page.fetchedCount > 0 {
                memory.saveWorkoutAnchor(page.anchor)
            }
            if wantReset {
                memory.clearPendingReset(HealthMetricKey.workout)
            }
            if allowedField == .null {
                memory.clearPendingAllowedFrom(HealthMetricKey.workout)
            }
            memory.clearDirty(HealthMetricKey.workout)

            if !hasMore { break }
        }
    }

    private func syncRollingSummary(
        _ metric: SummaryMetric,
        effectiveAllowed: [String: Date],
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        let currentNow = now()
        let today = HealthDates.localDate(of: currentNow, in: zone)
        let tomorrow = HealthDates.addDays(1, to: today, in: zone)
        let sevenDaysAgo = HealthDates.addDays(-7, to: today, in: zone)
        let allowed = effectiveAllowed[metric.rawValue]

        var cursorDay = sevenDaysAgo
        if let lastOk = memory.lastOkDay(metric) {
            cursorDay = min(lastOk, sevenDaysAgo)
        }
        if let allowed {
            let allowedDay = HealthDates.localDate(of: allowed, in: zone)
            cursorDay = max(cursorDay, allowedDay)
        }
        if cursorDay > today {
            cursorDay = today
        }

        let stepDays = metric.has15m ? Self.max15mSliceDays : 365
        let dayResetKey = HealthMemory.summaryResetKey(metric, .day)
        let m15ResetKey = HealthMemory.summaryResetKey(metric, .m15)
        let nowCeil15mMs = HealthDates.ceil15mMs(HealthDates.epochMs(currentNow))

        while cursorDay <= today {
            if budgetExhausted(deadline) { return }
            let nextDay = min(tomorrow, HealthDates.addDays(stepDays, to: cursorDay, in: zone))
            let chunkEndOkDay = HealthDates.addDays(-1, to: nextDay, in: zone)

            guard let dayStart = HealthDates.startOfLocalDate(cursorDay, in: zone),
                  let dayEnd = HealthDates.startOfLocalDate(nextDay, in: zone),
                  dayEnd > dayStart
            else { break }

            let dayRows = try await reader.summaryRows(
                for: metric,
                grain: .day,
                rangeStart: dayStart,
                rangeEnd: dayEnd,
                reportingZone: zone
            )
            guard !ended else { throw CancellationError() }

            let allowedField = allowedFromField(for: metric.rawValue, effectiveAllowed: effectiveAllowed)
            let wantDayReset = memory.isPendingReset(dayResetKey) && !dayRows.isEmpty
            let historyFromDay = memory.historyFrom(metric) ?? cursorDay
            var slices: [SummarySlice] = [
                SummarySlice(
                    metric: metric,
                    grain: .day,
                    rangeStartMs: HealthDates.epochMs(dayStart),
                    rangeEndMs: HealthDates.epochMs(dayEnd),
                    rows: dayRows,
                    allowedFrom: allowedField,
                    historyFrom: historyFromDay,
                    backfillDone: nil,
                    reset: wantDayReset ? true : nil
                )
            ]

            var want15mReset = false
            if metric.has15m {
                var m15StartMs = HealthDates.floor15mMs(HealthDates.epochMs(dayStart))
                if let allowed {
                    m15StartMs = max(m15StartMs, HealthDates.floor15mMs(HealthDates.epochMs(allowed)))
                }
                let rawEndMs = (nextDay == tomorrow) ? nowCeil15mMs : HealthDates.ceil15mMs(HealthDates.epochMs(dayEnd))
                let m15EndMs = min(rawEndMs, nowCeil15mMs)
                if m15EndMs > m15StartMs {
                    let m15Rows = try await reader.summaryRows(
                        for: metric,
                        grain: .m15,
                        rangeStart: Date(timeIntervalSince1970: Double(m15StartMs) / 1000.0),
                        rangeEnd: Date(timeIntervalSince1970: Double(m15EndMs) / 1000.0),
                        reportingZone: zone
                    )
                    guard !ended else { throw CancellationError() }
                    want15mReset = memory.isPendingReset(m15ResetKey) && !m15Rows.isEmpty
                    slices.append(
                        SummarySlice(
                            metric: metric,
                            grain: .m15,
                            rangeStartMs: m15StartMs,
                            rangeEndMs: m15EndMs,
                            rows: m15Rows,
                            allowedFrom: allowedField,
                            historyFrom: historyFromDay,
                            backfillDone: nil,
                            reset: want15mReset ? true : nil
                        )
                    )
                }
            }

            try await sendSummarySlices(slices, zone: zone)

            // Persist rolling cursors ONLY after 200 OK.
            memory.saveLastOkDay(chunkEndOkDay, for: metric)
            if memory.historyFrom(metric) == nil {
                memory.saveHistoryFrom(cursorDay, for: metric)
            }
            if wantDayReset { memory.clearPendingReset(dayResetKey) }
            if want15mReset { memory.clearPendingReset(m15ResetKey) }
            if allowedField == .null { memory.clearPendingAllowedFrom(metric.rawValue) }

            cursorDay = nextDay
        }

        memory.clearDirty(metric.rawValue)
    }

    private func backfillSummary(
        _ metric: SummaryMetric,
        effectiveAllowed: [String: Date],
        zone: TimeZone,
        deadline: Date?
    ) async throws {
        guard let earliestSample = try await reader.earliestSampleDate(for: metric) else {
            guard !ended else { throw CancellationError() }
            memory.saveBackfillDone(true, for: metric)
            return
        }
        guard !ended else { throw CancellationError() }

        let allowed = effectiveAllowed[metric.rawValue]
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
            guard !ended else { throw CancellationError() }

            let allowedField = allowedFromField(for: metric.rawValue, effectiveAllowed: effectiveAllowed)
            let dayResetKey = HealthMemory.summaryResetKey(metric, .day)
            let wantDayReset = memory.isPendingReset(dayResetKey) && !dayRows.isEmpty
            var slices: [SummarySlice] = [
                SummarySlice(
                    metric: metric,
                    grain: .day,
                    rangeStartMs: HealthDates.epochMs(chunkStart),
                    rangeEndMs: HealthDates.epochMs(chunkEnd),
                    rows: dayRows,
                    allowedFrom: allowedField,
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
                    guard !ended else { throw CancellationError() }
                    want15mReset = memory.isPendingReset(m15ResetKey) && !m15Rows.isEmpty
                    slices.append(
                        SummarySlice(
                            metric: metric,
                            grain: .m15,
                            rangeStartMs: m15StartMs,
                            rangeEndMs: m15EndMs,
                            rows: m15Rows,
                            allowedFrom: allowedField,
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
            if allowedField == .null { memory.clearPendingAllowedFrom(metric.rawValue) }
            if isFinal {
                memory.saveBackfillDone(true, for: metric)
                break
            }
        }
    }

    private func reconcileFullDailyHistoryIfDue(
        effectiveAllowed: [String: Date],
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
            if let allowed = effectiveAllowed[metric.rawValue] {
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
                guard !ended else { throw CancellationError() }

                let allowedField = allowedFromField(for: metric.rawValue, effectiveAllowed: effectiveAllowed)
                let slice = SummarySlice(
                    metric: metric,
                    grain: .day,
                    rangeStartMs: HealthDates.epochMs(start),
                    rangeEndMs: HealthDates.epochMs(end),
                    rows: rows,
                    allowedFrom: allowedField,
                    historyFrom: memory.historyFrom(metric),
                    backfillDone: true,
                    reset: nil
                )
                try await sendSummarySlices([slice], zone: zone)
                if allowedField == .null { memory.clearPendingAllowedFrom(metric.rawValue) }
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
        try await sendPayload(payload, zone: zone)
    }

    private func sendPayload(_ payload: DeviceSyncPayload, zone: TimeZone) async throws {
        let body = try payload.encodeJSON()
        _ = try await door.sync(body)
        guard !ended else { throw CancellationError() }
        // Pin reporting zone on the first committed sync so travel doesn't shift daily buckets.
        if memory.reportingZoneId == nil {
            memory.reportingZoneId = zone.identifier
        }
    }

    private func endBackgroundTask() {
        guard backgroundTaskId != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTaskId)
        backgroundTaskId = .invalid
    }
}
