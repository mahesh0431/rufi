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

/// Live in-memory progress of an active Apple Health sync run (never persisted to disk).
nonisolated struct SyncProgress: Equatable, Sendable {
    enum Mode: Equatable, Sendable {
        case normal
        case history

        var title: String {
            switch self {
            case .normal: "Normal sync"
            case .history: "Reading history"
            }
        }
    }

    enum PhaseKind: String, CaseIterable, Identifiable, Equatable, Sendable {
        case readings
        case workouts
        case recentSummaries
        case history

        var id: String { rawValue }

        var title: String {
            switch self {
            case .readings: "Readings"
            case .workouts: "Workouts"
            case .recentSummaries: "Recent summaries"
            case .history: "History"
            }
        }
    }

    enum PhaseStatus: Equatable, Sendable {
        case pending
        case active
        case done
    }

    struct Phase: Identifiable, Equatable, Sendable {
        let kind: PhaseKind
        var status: PhaseStatus

        var id: PhaseKind { kind }
        var title: String { kind.title }
    }

    var mode: Mode
    var phases: [Phase]
    var currentLabel: String
    var fraction: Double
    var readingsSynced: Int
    var workoutsSynced: Int
    var summariesSynced: Int

    var totalSynced: Int {
        readingsSynced + workoutsSynced + summariesSynced
    }

    static func initial(mode: Mode) -> SyncProgress {
        let phases = PhaseKind.allCases.map { kind in
            Phase(
                kind: kind,
                status: (kind == .history && mode == .normal) ? .done : .pending
            )
        }
        return SyncProgress(
            mode: mode,
            phases: phases,
            currentLabel: "",
            fraction: 0,
            readingsSynced: 0,
            workoutsSynced: 0,
            summariesSynced: 0
        )
    }

    mutating func setPhase(_ kind: PhaseKind, status: PhaseStatus) {
        if let idx = phases.firstIndex(where: { $0.kind == kind }) {
            phases[idx].status = status
        }
    }

    func status(of kind: PhaseKind) -> PhaseStatus {
        phases.first(where: { $0.kind == kind })?.status ?? .pending
    }
}

/// Summary of the most recently completed sync run kept in memory for the current session.
nonisolated struct LastRunSummary: Equatable, Sendable {
    let completedAt: Date
    let mode: SyncProgress.Mode
    let summariesSynced: Int
    let readingsSynced: Int
    let workoutsSynced: Int

    var totalSynced: Int {
        summariesSynced + readingsSynced + workoutsSynced
    }

    var countsDescription: String {
        var parts: [String] = []
        if summariesSynced > 0 {
            parts.append("\(summariesSynced.formatted()) \(summariesSynced == 1 ? "summary" : "summaries")")
        }
        if readingsSynced > 0 {
            parts.append("\(readingsSynced.formatted()) \(readingsSynced == 1 ? "reading" : "readings")")
        }
        if workoutsSynced > 0 {
            parts.append("\(workoutsSynced.formatted()) \(workoutsSynced == 1 ? "workout" : "workouts")")
        }
        return parts.isEmpty ? "Up to date" : parts.joined(separator: ", ")
    }

    func summaryLine(now: Date = .now, zone: TimeZone = .current) -> String {
        let synced = HealthSync.syncedLabel(completedAt, now: now, zone: zone)
        guard totalSynced > 0 else { return "\(synced) · Up to date" }
        return "\(synced) · \(countsDescription)"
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
    nonisolated static let anchoredPageSize = 2_000
    /// Lower bound when halving oversized anchored pages to stay below the Mac's 1 MiB wire cap.
    nonisolated static let minAnchoredPageSize = 50
    /// Safe payload thresholds below the Mac's 8 MiB gunzip / 1 MiB gzipped upload caps.
    nonisolated static let maxUncompressedSyncBytes = 7 * 1024 * 1024
    nonisolated static let maxCompressedSyncBytes = 900 * 1024

    nonisolated static func fitsWireLimits(_ body: Data) -> Bool {
        if body.count <= maxCompressedSyncBytes { return true }
        guard body.count <= maxUncompressedSyncBytes else { return false }
        guard let zipped = try? Gzip.compress(body) else { return false }
        return zipped.count <= maxCompressedSyncBytes
    }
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
    /// Live in-memory progress while a sync is running (never persisted to disk).
    private(set) var progress: SyncProgress?
    /// In-memory summary of the most recently completed sync run in this session.
    private(set) var lastRunSummary: LastRunSummary?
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
                self.progress = nil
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
        progress = nil
        lastRunSummary = nil
        state = .idle
    }

    // MARK: - Status Wording

    var activeStatusText: String {
        switch state {
        case let .fillingHistory(month):
            return "Reading history · \(month)"
        default:
            if let label = progress?.currentLabel, !label.isEmpty {
                let primary = label.split(separator: " · ", maxSplits: 1).first.map(String.init) ?? label
                return "Syncing · \(primary)"
            }
            return "Syncing…"
        }
    }

    func statusText(person: String) -> String {
        let zone = displayZone()
        switch state {
        case .syncing:
            return "Syncing…"
        case let .fillingHistory(month):
            return "Reading history · \(month)"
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

    nonisolated static func syncedLabel(_ date: Date, now: Date = .now, zone: TimeZone = .current) -> String {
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

    nonisolated static func compactSyncedLabel(_ date: Date, now: Date = .now, zone: TimeZone = .current) -> String {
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
        let initialMode: SyncProgress.Mode =
            (trigger == .readAgain || SummaryMetric.allCases.contains { !memory.backfillDone($0) })
            ? .history : .normal
        progress = SyncProgress.initial(mode: initialMode)
        let zone = resolveReportingZone()

        do {
            // Phase 1: Check earliestAuthorizedSampleDate; preserve prior cutoffs on lookup error,
            // and reset anchor/backfill + queue explicit `allowedFrom: null` if a restriction lifted.
            let effectiveAllowed = await resolveAllowedFrom()
            guard !ended else { return }

            let resolvedMode: SyncProgress.Mode =
                (trigger == .readAgain || SummaryMetric.allCases.contains { !memory.backfillDone($0) })
                ? .history : .normal
            if progress?.mode != resolvedMode {
                var updated = SyncProgress.initial(mode: resolvedMode)
                if let existing = progress {
                    updated.readingsSynced = existing.readingsSynced
                    updated.workoutsSynced = existing.workoutsSynced
                    updated.summariesSynced = existing.summariesSynced
                }
                progress = updated
            }

            // Phase 2: Anchored readings & workouts (page <= 2,000, anchor saved only after 200 OK).
            let readingMetrics = ReadingMetric.allCases
            updateProgress(phase: .readings, status: .active, phaseFraction: 0)
            for (idx, metric) in readingMetrics.enumerated() {
                if budgetExhausted(deadline) { return finishPaused() }
                updateProgress(
                    phase: .readings,
                    label: metric.displayName,
                    phaseFraction: Double(idx) / Double(readingMetrics.count)
                )
                try await syncReadingMetric(metric, effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
                updateProgress(
                    phase: .readings,
                    phaseFraction: Double(idx + 1) / Double(readingMetrics.count)
                )
            }
            updateProgress(phase: .readings, status: .done, phaseFraction: 1)

            if budgetExhausted(deadline) { return finishPaused() }
            updateProgress(phase: .workouts, status: .active, label: "Workouts", phaseFraction: 0)
            try await syncWorkouts(effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
            updateProgress(phase: .workouts, status: .done, phaseFraction: 1)

            // Phase 3: Rolling summaries window min(lastOkDay, today - 7d)..now in bounded chunks (day + 15m).
            let summaryMetrics = SummaryMetric.allCases
            updateProgress(phase: .recentSummaries, status: .active, phaseFraction: 0)
            for (idx, metric) in summaryMetrics.enumerated() {
                if budgetExhausted(deadline) { return finishPaused() }
                updateProgress(
                    phase: .recentSummaries,
                    label: "\(metric.displayName) · recent",
                    phaseFraction: Double(idx) / Double(summaryMetrics.count)
                )
                try await syncRollingSummary(metric, effectiveAllowed: effectiveAllowed, zone: zone, deadline: deadline)
                updateProgress(
                    phase: .recentSummaries,
                    phaseFraction: Double(idx + 1) / Double(summaryMetrics.count)
                )
            }
            updateProgress(phase: .recentSummaries, status: .done, phaseFraction: 1)

            // Phase 4: Backfill newest month first toward historyFrom -> allowedFrom / earliestSampleDate.
            let pendingBackfill = summaryMetrics.filter { !memory.backfillDone($0) }
            if pendingBackfill.isEmpty {
                updateProgress(phase: .history, status: .done, phaseFraction: 1)
            } else {
                updateProgress(phase: .history, status: .active, phaseFraction: 0)
                for (idx, metric) in pendingBackfill.enumerated() {
                    if budgetExhausted(deadline) { return finishPaused() }
                    try await backfillSummary(
                        metric,
                        effectiveAllowed: effectiveAllowed,
                        zone: zone,
                        deadline: deadline,
                        metricIndex: idx,
                        metricCount: pendingBackfill.count
                    )
                    updateProgress(
                        phase: .history,
                        phaseFraction: Double(idx + 1) / Double(pendingBackfill.count)
                    )
                }
                updateProgress(phase: .history, status: .done, phaseFraction: 1)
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
            if let finished = progress {
                lastRunSummary = LastRunSummary(
                    completedAt: completedAt,
                    mode: finished.mode,
                    summariesSynced: finished.summariesSynced,
                    readingsSynced: finished.readingsSynced,
                    workoutsSynced: finished.workoutsSynced
                )
            }
            progress = nil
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
        progress = nil
        state = .idle
    }

    private func phaseRange(for kind: SyncProgress.PhaseKind, mode: SyncProgress.Mode) -> ClosedRange<Double> {
        switch (mode, kind) {
        case (.normal, .readings): 0.00...0.35
        case (.normal, .workouts): 0.35...0.45
        case (.normal, .recentSummaries): 0.45...1.00
        case (.normal, .history): 1.00...1.00
        case (.history, .readings): 0.00...0.15
        case (.history, .workouts): 0.15...0.20
        case (.history, .recentSummaries): 0.20...0.40
        case (.history, .history): 0.40...1.00
        }
    }

    private func updateProgress(
        phase: SyncProgress.PhaseKind,
        status: SyncProgress.PhaseStatus? = nil,
        label: String? = nil,
        phaseFraction: Double? = nil
    ) {
        guard var current = progress else { return }
        if let status {
            current.setPhase(phase, status: status)
        }
        if let label {
            current.currentLabel = label
        }
        if let phaseFraction {
            let range = phaseRange(for: phase, mode: current.mode)
            let clamped = min(1.0, max(0.0, phaseFraction))
            let candidate = range.lowerBound + (range.upperBound - range.lowerBound) * clamped
            current.fraction = min(1.0, max(current.fraction, candidate))
        }
        progress = current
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
        case let .refused(words), let .signedOut(words, _):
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
            var pageLimit = Self.anchoredPageSize

            var page: ReadingPage
            var hasMore: Bool
            var wantReset: Bool
            var payload: DeviceSyncPayload
            var encodedBody: Data

            while true {
                page = try await reader.readingPage(for: metric, from: existingAnchor, limit: pageLimit)
                guard !ended else { throw CancellationError() }

                let allowedField = allowedFromField(for: metric.rawValue, effectiveAllowed: effectiveAllowed)
                if page.fetchedCount == 0 && allowedField != .null {
                    memory.clearDirty(metric.rawValue)
                    return
                }

                hasMore = page.fetchedCount >= pageLimit
                wantReset = memory.isPendingReset(metric.rawValue) && !page.upsert.isEmpty
                let slice = ReadingSlice(
                    metric: metric,
                    upsert: page.upsert,
                    delete: page.deleted,
                    allowedFrom: allowedField,
                    historyFrom: nil,
                    backfillDone: !hasMore ? true : nil,
                    reset: wantReset ? true : nil
                )
                payload = DeviceSyncPayload(
                    syncId: UUID().uuidString,
                    reportingZone: zone.identifier,
                    policyVersion: DeviceSyncPayload.currentPolicyVersion,
                    generation: memory.generation,
                    summaries: nil,
                    readings: [slice],
                    workouts: nil
                )
                encodedBody = try payload.encodeJSON()
                if Self.fitsWireLimits(encodedBody) || pageLimit <= Self.minAnchoredPageSize {
                    break
                }
                pageLimit = max(Self.minAnchoredPageSize, pageLimit / 2)
                if budgetExhausted(deadline) { return }
            }

            let allowedField = allowedFromField(for: metric.rawValue, effectiveAllowed: effectiveAllowed)
            try await sendPayload(payload, encodedBody: encodedBody, zone: zone)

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
            var pageLimit = Self.anchoredPageSize

            var page: WorkoutPage
            var hasMore: Bool
            var wantReset: Bool
            var payload: DeviceSyncPayload
            var encodedBody: Data

            while true {
                page = try await reader.workoutPage(from: existingAnchor, limit: pageLimit)
                guard !ended else { throw CancellationError() }

                let allowedField = allowedFromField(for: HealthMetricKey.workout, effectiveAllowed: effectiveAllowed)
                if page.fetchedCount == 0 && allowedField != .null {
                    memory.clearDirty(HealthMetricKey.workout)
                    return
                }

                hasMore = page.fetchedCount >= pageLimit
                wantReset = memory.isPendingReset(HealthMetricKey.workout) && !page.upsert.isEmpty
                let slice = WorkoutSlice(
                    upsert: page.upsert,
                    delete: page.deleted,
                    allowedFrom: allowedField,
                    historyFrom: nil,
                    backfillDone: !hasMore ? true : nil,
                    reset: wantReset ? true : nil
                )
                payload = DeviceSyncPayload(
                    syncId: UUID().uuidString,
                    reportingZone: zone.identifier,
                    policyVersion: DeviceSyncPayload.currentPolicyVersion,
                    generation: memory.generation,
                    summaries: nil,
                    readings: nil,
                    workouts: slice
                )
                encodedBody = try payload.encodeJSON()
                if Self.fitsWireLimits(encodedBody) || pageLimit <= Self.minAnchoredPageSize {
                    break
                }
                pageLimit = max(Self.minAnchoredPageSize, pageLimit / 2)
                if budgetExhausted(deadline) { return }
            }

            let allowedField = allowedFromField(for: HealthMetricKey.workout, effectiveAllowed: effectiveAllowed)
            try await sendPayload(payload, encodedBody: encodedBody, zone: zone)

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
        deadline: Date?,
        metricIndex: Int,
        metricCount: Int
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
        let initialCursorDay = memory.historyFrom(metric) ?? defaultCursor
        let initialCursorDate = HealthDates.startOfLocalDate(initialCursorDay, in: zone)
        let targetDayDate = HealthDates.startOfLocalDate(targetDay, in: zone) ?? targetDate
        let totalSpan = max(1.0, (initialCursorDate?.timeIntervalSince(targetDayDate) ?? 1.0))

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

            let month = HealthDates.monthLabel(for: chunkStartDay, in: zone)
            state = .fillingHistory(month)
            updateProgress(phase: .history, label: "\(metric.displayName) · \(month)")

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
            if let initialCursorDate {
                let doneSpan = max(0.0, initialCursorDate.timeIntervalSince(chunkStart))
                let subFraction = min(1.0, max(0.0, doneSpan / totalSpan))
                let historyFraction = (Double(metricIndex) + subFraction) / Double(max(1, metricCount))
                updateProgress(phase: .history, phaseFraction: historyFraction)
            }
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

    private func sendPayload(
        _ payload: DeviceSyncPayload,
        encodedBody: Data? = nil,
        zone: TimeZone
    ) async throws {
        let body = try encodedBody ?? payload.encodeJSON()
        _ = try await door.sync(body)
        guard !ended else { throw CancellationError() }
        // Pin reporting zone on the first committed sync so travel doesn't shift daily buckets.
        if memory.reportingZoneId == nil {
            memory.reportingZoneId = zone.identifier
        }
        if var current = progress {
            if let summaries = payload.summaries {
                current.summariesSynced += summaries.reduce(0) { $0 + $1.rows.count }
            }
            if let readings = payload.readings {
                current.readingsSynced += readings.reduce(0) { $0 + $1.upsert.count }
            }
            if let workouts = payload.workouts {
                current.workoutsSynced += workouts.upsert.count
            }
            progress = current
        }
    }

    private func endBackgroundTask() {
        guard backgroundTaskId != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTaskId)
        backgroundTaskId = .invalid
    }
}
