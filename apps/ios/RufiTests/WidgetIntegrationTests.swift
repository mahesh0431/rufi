import Foundation
import Synchronization
import Testing
import WidgetKit
@testable import Rufi

@MainActor
struct WidgetIntegrationTests {
    private let root = URL.temporaryDirectory.appending(path: "widgets-\(UUID())")
    private var storage: WidgetStorage { .init(directory: root.appending(path: "Group")) }
    private let now = try! Date("2026-10-06T10:00:00Z", strategy: .iso8601)
    private var file: URL { root.appending(path: "Outbox/logs.json") }
    private func clean() { try? FileManager.default.removeItem(at: root) }

    private func fixture(reload: @escaping @Sendable (String?) -> Void = { _ in }) throws -> (Shell, WidgetSnapshotPublisher, RufiWidgetSnapshot) {
        let pairing = Pairing(origin: URL(string: "https://widgets.test")!, app: "app-1",
                              person: .init(id: "asha", name: "Asha"), mac: "Mac", folder: "home")
        let shell = Shell(pairing: pairing, key: "test", theme: Theme(), pending: Pending(file: root.appending(path: "Pending/log")),
                          outbox: Outbox(file: file), cache: nil, offline: OfflineStore(pairing, root: root.appending(path: "Offline")),
                          seen: { false }, refresh: {}, unpaired: {})
        let url = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/today.json")
        let today = try JSONDecoder().decode(Today.self, from: Data(contentsOf: url))
        shell.pages[.today] = .init(value: today, at: now)
        let publisher = WidgetSnapshotPublisher(storage: storage, reload: reload)
        publisher.publish(shell, now: now)
        return (shell, publisher, try #require(publisher.current()))
    }

    @Test func legacySettingsSurviveTheFirstSnapshotAndClearOnUnpair() throws {
        defer { clean() }
        let owner = "home|asha|app-1"
        let file = storage.directory.appending(path: "widget_ui_state.json")
        try FileManager.default.createDirectory(at: storage.directory, withIntermediateDirectories: true)
        let legacy = #"{"ownerScope":"home|asha|app-1","favorites":[{"subject":"sleep","style":"minimal"}],"defaultStyle":"minimal","byWidget":{}}"#
        try Data(legacy.utf8).write(to: file)
        let reloads = Mutex(0)
        let (_, publisher, _) = try fixture { kind in
            if kind == RufiWidgetGroup.favoriteKind { reloads.withLock { $0 += 1 } }
        }
        #expect(reloads.withLock { $0 } == 1)
        let ui = try storage.state(for: owner)
        let intent = RufiWidgetStyleIntent()
        intent.style = .automatic
        #expect(intent.resolved(in: ui) == .minimal)
        #expect(ui.favorites?.first?.subject == .sleep)
        publisher.clearAll()
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }

    @Test func tomorrowSurvivesSixOverdueFollowUps() throws {
        defer { clean() }
        let (shell, _, _) = try fixture()
        let row = try JSONDecoder().decode(RecordRow.self, from: Data(#"{"kind":"follow_up","id":"a","title":"Dental checkup","due":{"date":"2026-10-07"}}"#.utf8))
        let items = Array(repeating: Overview.Need(state: "overdue", followUp: row), count: 6)
            + [Overview.Need(state: "coming_up", followUp: row)]
        let overview = Overview(person: "Asha", needsYou: .init(documents: [], followUps: items),
                                tiles: [], recent: [], openFollowUps: 7)
        shell.pages[.overview] = .init(value: overview, at: now)
        let next = WidgetSnapshotPublisher.projection(shell, now: now)?.comingUp
        #expect(next?["state"] == .string("coming_up"))
        #expect(next?["title"] == .string("Dental checkup"))
    }

    @Test func fictionalExamplesStayOutOfLiveAndExpiredTimelines() throws {
        defer { clean() }
        let (_, _, snapshot) = try fixture()
        let empty = RufiWidgetEntry(date: now)
        #expect(!empty.gallery(isPreview: false, family: .systemSmall).example)
        let preview = empty.gallery(isPreview: true, family: .systemLarge)
        #expect(preview.example && preview.snapshot == nil && preview.subject == .morning)
        let live = RufiWidgetEntry(date: now, snapshot: snapshot)
        #expect(!live.gallery(isPreview: true, family: .systemMedium).example)
        #expect(live.timeline.entries.allSatisfy { !$0.example })
        #expect(live.timeline.entries.last?.snapshot?.providers(at: snapshot.midnight)["doses.today"] == nil)
    }

    @Test func explicitTakeThenUndoAreDistinctDurableLogsAndCannotReplay() async throws {
        defer { clean() }
        let (shell, publisher, snapshot) = try fixture()
        let evening = try #require(snapshot.doses?.last)
        let take = RunHealthHookIntent(id: "minimal-morning-brief-medium", snapshot: snapshot, dose: evening, accessibility: false)
        #expect(try publisher.apply(take, shell: shell, now: now))
        #expect(Outbox(file: file).logs.first?.doseAt == "2026-10-06T20:00")
        #expect(shell.outbox.logs.map(\.state) == [.taken])
        let pending = try #require(publisher.current())
        #expect(pending.doses?.last?.state == .pending)
        #expect(pending.doses?.last?.action == nil)
        #expect(try !publisher.apply(take, shell: shell, now: now))
        let mac = OutboxTests.StandInMac()
        try await shell.outbox.send(to: shell.pairing, mac.take)
        publisher.publish(shell, now: now)
        let accepted = try #require(publisher.current())
        let logged = try #require(accepted.doses?.last)
        let undo = RunHealthHookIntent(id: "visual-doses-medium", snapshot: accepted, dose: logged, accessibility: false)
        #expect(try publisher.apply(undo, shell: shell, now: now.addingTimeInterval(2)))
        #expect(try !publisher.apply(undo, shell: shell, now: now.addingTimeInterval(3)))
        let saved = Outbox(file: file)
        #expect(saved.stored.map(\.state) == [.taken])
        #expect(saved.logs.map(\.state) == [.cleared])
        #expect(saved.logs.first?.takenAt == nil)
        #expect(saved.logs.first?.id != saved.stored.first?.id)
        #expect(saved.logs.first?.doseAt == saved.stored.first?.doseAt)
    }

    @Test func focusRejectsAnAmbiguousDoseSlot() async throws {
        Door.standIn = StandInDoor.self
        defer { clean() }
        let (shell, _, snapshot) = try fixture()
        let today = try #require(shell.today)
        let evening = try #require(today.doses.last)
        let action = try #require(snapshot.doses?.last?.action)
        let duplicate = Today(day: today.day, zone: today.zone, doses: today.doses + [evening], upcoming: today.upcoming)
        shell.pages[.today] = .init(value: duplicate, at: now)
        _ = await shell.logFocusDose(action, snapshot: snapshot, now: now)
        #expect(shell.outbox.logs.isEmpty)
    }

    @Test func rejectWrongOwnerRevisionPageStateAndMacMidnight() throws {
        defer { clean() }
        let (shell, publisher, snapshot) = try fixture()
        #expect(snapshot.ownerScope == "home|asha|app-1")
        let evening = try #require(snapshot.doses?.last)
        let morning = try #require(snapshot.doses?.first)
        func tap(_ dose: WidgetDose) -> RunHealthHookIntent {
            RunHealthHookIntent(id: "minimal-morning-brief-medium", snapshot: snapshot, dose: dose, accessibility: false)
        }
        let other = tap(evening)
        other.owner = "home|other|app-1"
        #expect(try !publisher.apply(other, shell: shell, now: now))
        let old = tap(evening)
        old.revision = UUID().uuidString
        #expect(try !publisher.apply(old, shell: shell, now: now))
        let inverted = tap(evening)
        inverted.targetState = "cleared"
        #expect(try !publisher.apply(inverted, shell: shell, now: now))
        #expect(try !publisher.apply(tap(morning), shell: shell, now: now))
        let midnight = try Date("2026-10-06T22:00:00Z", strategy: .iso8601)
        #expect(snapshot.boundaries(from: now) == [now, try #require(evening.scheduled), midnight])
        #expect(snapshot.providers(at: midnight)["meta"]?["isStale"] == .bool(true))
        #expect(snapshot.providers(at: midnight)["doses.today"] == nil)
        #expect(try !publisher.apply(tap(evening), shell: shell, now: midnight))
        #expect(shell.outbox.logs.isEmpty)
    }

    @Test func separateUIWritesNeverChangeHealthAndUnpairClearsBoth() async throws {
        defer { clean() }
        #expect(throws: (any Error).self) { try storage.load() }
        let (shell, publisher, _) = try fixture()
        let today = try #require(shell.today)
        let day = HealthDates.localDate(of: .now, in: .gmt)
        shell.pages[.today] = .init(value: Today(day: day, zone: "GMT", doses: today.doses, upcoming: true), at: .now)
        publisher.publish(shell)
        let snapshot = try #require(publisher.current())
        let page = try WidgetSpecLibrary.load("minimal-morning-brief-medium")
        let signals = try WidgetSpecLibrary.load("visual-signals")
        let previous = try JSONDecoder().decode(WidgetUIStateSnapshot.self,
            from: Data(#"{"byWidget":{"signals":{"tab":"hrv_sdnn"}}}"#.utf8))
        #expect(previous.state(for: signals)["tab"] == "hrv_sdnn")
        #expect(RufiWidgetStyleIntent().resolved(in: previous) == .visual)
        let store = storage
        let owner = snapshot.ownerScope
        async let next: Void = store.update(.init(kind: "local", op: "nextPage", key: "page", value: "0"),
                                            spec: page, owner: owner, accessibility: false)
        async let tab: Void = store.update(.init(kind: "local", op: "setTab", key: "tab", value: "hrv_sdnn"),
                                           spec: signals, owner: owner, accessibility: false)
        _ = try await (next, tab)
        let ui = try store.state(for: owner)
        await #expect(throws: StorageError.self) {
            try await store.update(.init(kind: "local", op: "nextPage", key: "page", value: "0"),
                                   spec: page, owner: "other", accessibility: false)
        }
        #expect(ui.state(for: page)["page"] == "1")
        #expect(ui.state(for: signals)["tab"] == "hrv_sdnn")
        #expect(try store.state(for: "other").byWidget.isEmpty)
        #expect(try store.load() == snapshot)
        let values = try store.directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(values.isExcludedFromBackup == true)
        publisher.clearAll()
        #expect(publisher.current() == nil)
        #expect(try store.state(for: owner).byWidget.isEmpty)
    }

    @Test func customOffersCompatibleDesignsAndResolvesOldIDsAcrossSizes() async throws {
        defer { clean() }
        let (_, publisher, snapshot) = try fixture()
        let owner = snapshot.ownerScope
        var query = FavoriteWidgetQuery(storage: storage)
        let ids = [owner + "|sleep|minimal", owner + "|morning-brief|visual"]
        let previous = try await query.entities(for: ids)
        #expect(previous.map(\.id) == ids)
        let intent = FavoriteWidgetIntent()
        intent.favorite = previous.first
        #expect(intent.selection(for: .accessoryInline)?.id == ids[0])
        #expect(intent.selection(for: .systemSmall)?.id == ids[0])
        intent.large = previous.last
        #expect(intent.selection(for: .systemLarge)?.id == ids[1])
        #expect(intent.selection(for: .systemMedium)?.id == ids[0])
        for (family, count) in [(WidgetFamily.systemSmall, 2), (.systemMedium, 8), (.systemLarge, 6),
                                (.accessoryRectangular, 4), (.accessoryCircular, 2), (.accessoryInline, 2)] {
            query.family = family
            let choices = try await query.suggestedEntities()
            #expect(Set(choices.map(\.id)).count == count)
            #expect(choices.allSatisfy { $0.design.subject.families.contains(family) })
            #expect(try await query.entities(for: ids).map(\.id) == ids)
        }
        publisher.clearAll()
        #expect(try await query.suggestedEntities().isEmpty)
        #expect(try await query.entities(for: ids).isEmpty)
        #expect(try storage.state(for: owner).favorites == nil)
        try storage.publish(.init(ownerScope: "new", generatedAt: now, day: snapshot.day, zone: snapshot.zone,
                                  midnight: snapshot.midnight, doses: nil, signals: nil, comingUp: nil))
        #expect(try await query.entities(for: ids).isEmpty)
    }

    @Test func catalogUsesInertExamplesOnlyForMissingOrExpiredSubjects() throws {
        defer { clean() }
        let (_, _, snapshot) = try fixture()
        let live = WidgetCatalogPreview(.doses, snapshot: snapshot, now: now)
        #expect(!live.example)
        #expect(live.providers == snapshot.providers(at: now))
        #expect(WidgetCatalogPreview(.doses, snapshot: snapshot, now: snapshot.midnight).example)
        #expect(WidgetCatalogPreview(.sleep, snapshot: snapshot, now: now).example)
        #expect(WidgetCatalogPreview(.signals, snapshot: nil, now: now).example)
        let filtered = WidgetCatalog(query: "hrv")
        #expect(filtered.metrics(recorded: []).map(\.id) == ["hrv_sdnn"])
        #expect(WidgetCatalog().metrics(recorded: []).count == 24)
        #expect(WidgetCatalog(query: "Sleep").styled == [.sleep])
        #expect(!WidgetCatalog().metrics(recorded: []).contains { $0.id == "sleep" })
    }

    @Test func sevenDayWindowIncludesZeroAndPreservesMissingDays() {
        let history = HealthHistory.build(now: now, zone: .gmt,
            stepsByDate: ["2026-09-29": 9000, "2026-09-30": 200, "2026-10-06": 0],
            activeEnergyByDate: [:], restingHRByDate: [:], distanceMetersByDate: [:],
            sleepByDate: ["2026-10-05": 390], workouts: [])
        let signals = WidgetSnapshotPublisher.signals("2026-10-06", history, nil)
        #expect(signals?["steps"] == .number(0))
        #expect(signals?["stepsAvg"] == .number(100))
        #expect(signals?["stepsWeek"] == .array([.number(200), .null, .null, .null, .null, .null, .number(0)]))
        #expect(signals?["sleepText"] == .null)
        #expect(signals?["sleepAvgText"] == .string("6h 30m"))
        #expect(signals?["stepsDeltaText"] == .string("-100%"))
        #expect(signals?["stepsAboveAvg"] == .bool(false))
        #expect(signals?["sleepDeltaText"] == .null)
        #expect(signals?["sleepAboveAvg"] == .null)
    }

    @Test func deltasUseRecordedDaysAndPreferSyncedHRVWithFocusFallback() throws {
        let payload = #"""
        {"to":"2026-10-06","reportingZone":"GMT","days":[
          {"date":"2026-10-05","sleepAsleepMin":400,"steps":900,"restingHrBpm":63,"workouts":[]},
          {"date":"2026-10-06","sleepAsleepMin":448,"steps":1100,"restingHrBpm":57,"hrvMs":54,"workouts":[]}
        ]}
        """#
        let history = try JSONDecoder().decode(SyncedHistory.self, from: Data(payload.utf8)).history()
        let day = "2026-10-06"
        let focus = FocusSignals(today: day, metrics: [
            .init(key: "hrv_sdnn", latest: nil, days: [
                .init(date: "2026-10-05", value: 40, value2: nil, label: nil),
                .init(date: day, value: 99, value2: nil, label: nil)
            ])
        ], recentWorkouts: nil)
        let device = OfflinePage.Device(overview: .init(reportingZone: "GMT", today: day, lastSyncAt: nil,
                                                       sources: [], metrics: [], recentWorkouts: []), focus: focus)
        let signals = try #require(WidgetSnapshotPublisher.signals(day, history, device))
        #expect(signals["sleepDeltaText"] == .string("+24m"))
        #expect(signals["sleepAboveAvg"] == .bool(true))
        #expect(signals["stepsDeltaText"] == .string("+10%"))
        #expect(signals["restingHrDeltaText"] == .string("-3 bpm"))
        #expect(signals["hrv"] == .number(54))
        #expect(signals["hrvDeltaText"] == .string("+7 ms"))
        #expect(WidgetSnapshotPublisher.signals(day, history, nil)?["hrvDeltaText"] == .null)
    }

    @Test func routesStayInTheirBuildAndPromptOnlyAppendsToTheDraft() async throws {
        defer { clean() }
        let (shell, _, _) = try fixture()
        let route = try #require(WidgetRoute("rufi://chat?prompt=Morning%20brief"))
        let dev = route.replacingScheme("rufi-dev")
        #expect(WidgetRoute(incoming: dev, scheme: "rufi-dev") == route)
        #expect(WidgetRoute(incoming: dev, scheme: "rufi") == nil)
        #expect(WidgetRoute(incoming: route.url, scheme: "rufi-dev") == nil)
        for raw in ["rufi://chat?prompt=x&send=true", "rufi://chat?prompt=%0A", "rufi://signal/unknown",
                    "rufi://medicines?take=1", "rufi://signal/steps/extra", "rufi://x@chat", "https://chat"] {
            #expect(WidgetRoute(raw) == nil)
        }
        Door.standIn = StandInDoor.self
        StandInDoor.register(host: "widgets.test") { request in
            guard request.url?.path.hasSuffix("/chat/draft") == true else {
                Issue.record("Unexpected request outside the draft")
                return (404, "")
            }
            return (200, #"{"text":"My note","refs":[]}"#)
        }
        defer { shell.end(); StandInDoor.unregister(host: "widgets.test") }
        await shell.chat.load()
        await shell.openWidgetRoute(route)
        #expect(shell.onChat)
        #expect(shell.chat.text == "My note\n\nMorning brief")
        #expect(shell.pending.messages.isEmpty)
    }
}
