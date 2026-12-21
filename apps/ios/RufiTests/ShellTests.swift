import Foundation
import Testing
@testable import Rufi

@MainActor
struct ShellTests {
    init() {
        Door.standIn = StandInDoor.self
    }

    /// Launching against an older `api=2` Mac blocks live chat and pending
    /// delivery on the update screen; once the Mac updates to `api=3`, `check()`
    /// clears the problem, syncs theme/settings, and drains pending messages.
    @Test func mismatchBlocksLiveChatAndRecoversOnUpgrade() async throws {
        let host = "shell-upgrade-\(UUID().uuidString.lowercased()).test"
        let folder = FileManager.default.temporaryDirectory.appending(path: "shell-test-\(UUID())")
        let pendingFile = folder.appending(path: "pending.json")
        let outboxFile = folder.appending(path: "outbox.json")
        defer {
            StandInDoor.unregister(host: host)
            try? FileManager.default.removeItem(at: folder)
        }

        let lock = NSLock()
        nonisolated(unsafe) var apiVersion = 2
        nonisolated(unsafe) var seenPaths: [String] = []
        nonisolated(unsafe) var deliveredCount = 0

        StandInDoor.register(host: host) { request in
            let path = request.url?.path() ?? ""
            let version = lock.withLock {
                seenPaths.append(path)
                return apiVersion
            }
            switch path {
            case "/api/me":
                return (200, #"{"person":{"id":"asha","name":"Asha Fictional"},"mac":"Mac","folder":"folder-1","place":"phone","api":\#(version)}"#)
            case "/api/settings":
                return (200, #"{"colour":"ocean","activity":"working","whileReplying":"steer","replyFlow":"paragraphs"}"#)
            case "/api/people/asha/chat/messages":
                lock.withLock { deliveredCount += 1 }
                return (200, "{}")
            case "/api/people/asha/chat/draft":
                return (200, #"{"text":"","refs":[]}"#)
            case "/api/people/asha/chat/stream":
                return (404, #"{"error":"Not found."}"#)
            default:
                return (404, #"{"error":"Not found."}"#)
            }
        }

        let pairing = Pairing(
            origin: URL(string: "https://\(host)")!,
            app: "app-shell-test",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Mac",
            folder: "folder-1"
        )
        let theme = Theme()
        let pending = Pending(file: pendingFile)
        try pending.add("How are my labs?", refs: [], kind: nil)
        let outbox = Outbox(file: outboxFile)

        let shell = Shell(
            pairing: pairing,
            key: "secret-key",
            theme: theme,
            pending: pending,
            outbox: outbox,
            cache: nil, offline: OfflineStore(pairing, root: folder.appending(path: "Offline")),
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        // 1. Cold start against an api=2 Mac: blocked, no live chat/settings/delivery.
        await shell.start()
        #expect(shell.problem != nil)
        #expect(!shell.compatible)
        #expect(pending.messages.count == 1)
        let beforePaths = lock.withLock { seenPaths }
        #expect(beforePaths == ["/api/me"])
        #expect(lock.withLock { deliveredCount } == 0)

        // A fast reconnect signal while still on api=2 must re-probe and stay blocked.
        shell.chat.reached()
        for _ in 0..<200 where lock.withLock({ seenPaths.count < 2 }) || shell.checking {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(shell.problem != nil)
        #expect(!shell.compatible)
        #expect(lock.withLock { deliveredCount } == 0)

        // 2. Mac updates to api=3 and the user taps Retry (`shell.check()`).
        lock.withLock { apiVersion = Door.api }
        await shell.check()
        #expect(shell.problem == nil)
        #expect(shell.compatible)

        // `chat.open()` loads the draft and drains pending messages asynchronously.
        for _ in 0..<200 where !pending.messages.isEmpty {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(shell.chat.loaded)
        #expect(pending.messages.isEmpty)
        #expect(lock.withLock { deliveredCount } == 1)
        let afterPaths = lock.withLock { seenPaths }
        #expect(afterPaths.contains("/api/settings"))
        #expect(afterPaths.contains("/api/people/asha/chat/draft"))
        #expect(afterPaths.contains("/api/people/asha/chat/messages"))
    }

    @Test func fourTabNavigatorPreservesWarmStacksAndRoutesCleanly() {
        #expect(Tab.allCases == [.focus, .rufi, .myHealth, .settings])
        #expect(Tab.settings.title == "Settings")
        #expect(Tab.settings.symbol(selected: false) == "gearshape")
        #expect(Tab.settings.symbol(selected: true) == "gearshape.fill")

        var nav = Navigator(person: "asha")
        #expect(nav.tab == .focus)
        #expect(nav.stack(for: .focus).isEmpty)

        // Push a document onto Focus, switch to Rufi, push a test onto Rufi.
        let doc = nav.go("/people/asha/documents/doc-1")
        #expect(nav.tab == .focus)
        #expect(nav.stack(for: .focus) == [doc])

        nav.select(.rufi)
        #expect(nav.tab == .rufi)
        let test = nav.go("/people/asha/tests/tst-hba1c")
        #expect(nav.stack(for: .rufi) == [test])
        // Focus's stack stayed warm while on Rufi.
        #expect(nav.stack(for: .focus) == [doc])

        // Choosing Medicines (e.g. tapping a reminder) switches to My Health with Medicines pushed on top.
        let meds = nav.choose(.medicines)
        #expect(nav.tab == .myHealth)
        #expect(nav.stack(for: .myHealth) == [meds])
        #expect(nav.page(meds)?.path == Place.medicines.path("asha"))
        #expect(nav.page(meds)?.title == "Medicines")

        // Tapping the active tab pops its stack to root and prunes removed pages.
        nav.select(.myHealth)
        #expect(nav.tab == .myHealth)
        #expect(nav.stack(for: .myHealth).isEmpty)
        #expect(nav.page(meds) == nil)

        // Legacy /browse resolves cleanly to My Health root while preserving Focus and Rufi stacks.
        let myHealthRoot = nav.go(Navigator.browsePath("asha"))
        #expect(nav.tab == .myHealth)
        #expect(myHealthRoot == nav.root(for: .myHealth))
        #expect(nav.stack(for: .focus) == [doc])
        #expect(nav.stack(for: .rufi) == [test])

        // Legacy /profile routes cleanly to the Settings tab root, and Apple Health / Reminders
        // push onto Settings and pop back to root on reselect.
        let settingsRoot = nav.go(Navigator.profilePath("asha"))
        #expect(nav.tab == .settings)
        #expect(settingsRoot == nav.root(for: .settings))
        #expect(nav.page(settingsRoot)?.title == "Settings")
        let appleHealth = nav.go(Navigator.healthPath("asha"))
        #expect(nav.stack(for: .settings) == [appleHealth])
        #expect(nav.page(appleHealth)?.title == "Apple Health")
        let reminders = nav.go(Navigator.remindersPath("asha"))
        #expect(nav.stack(for: .settings) == [appleHealth, reminders])
        #expect(nav.page(reminders)?.title == "Reminders")
        #expect(NativePage.of(Navigator.remindersPath("asha"), person: "asha") == .reminders)
        nav.select(.settings)
        #expect(nav.tab == .settings)
        #expect(nav.stack(for: .settings).isEmpty)
        #expect(nav.page(appleHealth) == nil)
        #expect(nav.page(reminders) == nil)

        // Visit briefs, Signals, and metric detail routes push onto the active stack with clean titles.
        let briefs = nav.go(Navigator.briefsPath("asha"))
        #expect(nav.page(briefs)?.title == "Visit briefs")
        let signals = nav.go(Navigator.signalsPath("asha"))
        #expect(nav.page(signals)?.title == "Signals")
        let bp = nav.go(Navigator.signalPath("asha", metric: "blood_pressure", producer: "com.omron"))
        #expect(nav.page(bp)?.title == "Blood pressure")
        let workouts = nav.go(Navigator.signalPath("asha", metric: "workout"))
        #expect(nav.page(workouts)?.title == "Workouts")

        // Choosing Rufi returns straight to Rufi root.
        let rufiRoot = nav.choose(.chat)
        #expect(nav.tab == .rufi)
        #expect(rufiRoot == nav.root(for: .rufi))
        #expect(nav.stack(for: .rufi).isEmpty)
    }

    @Test func activeTabReselectPopsToRootOrScrollsToTopAndSignalsJumpWorks() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "shell-tabs-test-\(UUID())")
        defer { try? FileManager.default.removeItem(at: folder) }

        let pairing = Pairing(
            origin: URL(string: "https://shell-tabs.test")!,
            app: "app-tabs-test",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Mac",
            folder: "folder-1"
        )
        let shell = Shell(
            pairing: pairing,
            key: "secret-key",
            theme: Theme(),
            pending: Pending(file: folder.appending(path: "pending.json")),
            outbox: Outbox(file: folder.appending(path: "outbox.json")),
            cache: nil, offline: OfflineStore(pairing, root: folder.appending(path: "Offline")),
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        // Tapping the active tab while already at root triggers scroll-to-top.
        #expect(shell.tab == .focus)
        #expect(shell.rootReselections[.focus] == nil)
        shell.select(.focus)
        #expect(shell.rootReselections[.focus] == 1)

        // Pushing onto Focus, then tapping Focus pops back to root without triggering scroll-to-top.
        await shell.go("/people/asha/documents/doc-1")
        #expect(shell.navigator.stack(for: .focus).count == 1)
        shell.select(.focus)
        #expect(shell.navigator.stack(for: .focus).isEmpty)
        #expect(shell.rootReselections[.focus] == 1)

        // Tapping Focus again now that it's at root scrolls to top.
        shell.select(.focus)
        #expect(shell.rootReselections[.focus] == 2)

        // Switching to Settings and reselecting at root scrolls Settings to top.
        shell.select(.settings)
        #expect(shell.tab == .settings)
        #expect(shell.rootReselections[.settings] == nil)
        shell.select(.settings)
        #expect(shell.rootReselections[.settings] == 1)

        // Jumping to Signals switches to My Health root and bumps signalsJump for ScrollViewReader.
        let beforeJump = shell.signalsJump
        shell.openSignals()
        #expect(shell.tab == .myHealth)
        #expect(shell.navigator.stack(for: .myHealth).isEmpty)
        #expect(shell.signalsJump == beforeJump + 1)

        // Opening a metric detail pushes onto the bound stack (including Year grain), and 1-tap reselection pops to root.
        shell.openMetric(.sleep, grain: .year, day: "2026-10-06", week: "2026-10-05", month: "2026-10")
        #expect(shell.navigator.stack(for: .myHealth).count == 1)
        #expect(shell.native(shell.navigator.top) == .metricDetail(.sleep, grain: .year, day: "2026-10-06", week: "2026-10-05", month: "2026-10"))
        shell.select(.myHealth)
        #expect(shell.navigator.stack(for: .myHealth).isEmpty)
    }

    /// Two overlapping `Today` reads (as when warm Today and Medicines tabs both
    /// refresh after a dose event or outbox drain) update the single observable
    /// `shell.today` so neither screen stays stale or offers Taken again.
    @Test func overlappingTodayReadsShareOneLatestState() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "shell-today-test-\(UUID())")
        let pendingFile = folder.appending(path: "pending.json")
        let outboxFile = folder.appending(path: "outbox.json")
        defer {
            try? FileManager.default.removeItem(at: folder)
        }

        let todayFile = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/today.json")
        let initialToday = try JSONDecoder().decode(Today.self, from: Data(contentsOf: todayFile))
        let openDose = initialToday.doses[1]
        #expect(openDose.logged == nil)

        let takenLog = DoseLogged(
            state: "taken",
            takenAt: "2026-10-06T20:02:00.000Z",
            loggedAt: "2026-10-06T20:02:00.000Z",
            by: "mac"
        )
        let takenToday = Today(
            day: initialToday.day,
            zone: initialToday.zone,
            doses: [
                initialToday.doses[0],
                Today.Dose(at: openDose.at, past: openDose.past, medicine: openDose.medicine, logged: takenLog),
            ],
            upcoming: initialToday.upcoming
        )

        let pairing = Pairing(
            origin: URL(string: "https://shell-today.test")!,
            app: "app-today-test",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Mac",
            folder: "folder-1"
        )
        let theme = Theme()
        let pending = Pending(file: pendingFile)
        let outbox = Outbox(file: outboxFile)
        let shell = Shell(
            pairing: pairing,
            key: "secret-key",
            theme: theme,
            pending: pending,
            outbox: outbox,
            cache: nil, offline: OfflineStore(pairing, root: folder.appending(path: "Offline")),
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        // Seed both warm screens with the initial unlogged Today state.
        await shell.loadToday { initialToday }
        #expect(shell.today?.doses[1].shown(day: initialToday.day, pairing: pairing, outbox: outbox).0 == .open)

        // Start Read 1 (e.g. Today tab) first and pause it; Read 2 (e.g. Medicines tab)
        // starts second and answers first with Taken.
        var releaseFirst: CheckedContinuation<Void, Never>?
        let firstRead = Task { @MainActor in
            await shell.loadToday {
                await withCheckedContinuation { continuation in
                    releaseFirst = continuation
                }
                return initialToday
            }
        }
        while releaseFirst == nil {
            await Task.yield()
        }

        // Read 2 finishes first and updates shared `shell.today`.
        let secondResult = await shell.loadToday { takenToday }
        #expect(secondResult == takenToday)
        #expect(shell.today == takenToday)
        #expect(shell.today?.doses[1].shown(day: takenToday.day, pairing: pairing, outbox: outbox).0 == .logged(takenLog))

        // Read 1 finishes afterwards: NewestRead drops the stale response and
        // returns the latest `shell.today` so neither screen reverts to `.open`.
        releaseFirst?.resume()
        let firstResult = await firstRead.value
        #expect(firstResult == takenToday)
        #expect(shell.today == takenToday)
        #expect(shell.today?.doses[1].shown(day: takenToday.day, pairing: pairing, outbox: outbox).0 == .logged(takenLog))

        // Outbox drain: a stale read started before `outbox.send` completes must not
        // wipe `outbox.stored`, and a newer read started after replaces it cleanly.
        let dose0 = initialToday.doses[0]
        let unsent = UnsentLog(
            id: "log-drain-1",
            made: .init(pairing),
            medicine: dose0.medicine.id,
            label: dose0.medicine.name ?? "Medicine",
            doseAt: "\(initialToday.day)T\(dose0.at)",
            state: .cleared,
            loggedAt: "2026-10-06T20:05:00.000Z",
            takenAt: nil
        )
        try outbox.add([unsent])
        var releaseBeforeDrain: CheckedContinuation<Void, Never>?
        let readBeforeDrain = Task { @MainActor in
            await shell.loadToday {
                await withCheckedContinuation { continuation in
                    releaseBeforeDrain = continuation
                }
                return takenToday
            }
        }
        while releaseBeforeDrain == nil {
            await Task.yield()
        }
        try await outbox.send(to: pairing) { _ in .stored }
        #expect(outbox.logs.isEmpty)
        #expect(outbox.stored.count == 1)

        // Stale read from before the outbox send completes: `outbox.stored` stays intact
        // because its ID was absent when the read started.
        releaseBeforeDrain?.resume()
        _ = await readBeforeDrain.value
        #expect(outbox.stored.count == 1)
        #expect(shell.today?.doses[0].shown(day: takenToday.day, pairing: pairing, outbox: outbox).0 == .open)

        // Fresh read started after the outbox send clears `outbox.stored`.
        let clearedToday = Today(
            day: initialToday.day,
            zone: initialToday.zone,
            doses: [
                Today.Dose(at: dose0.at, past: dose0.past, medicine: dose0.medicine, logged: nil),
                takenToday.doses[1],
            ],
            upcoming: initialToday.upcoming
        )
        await shell.loadToday { clearedToday }
        #expect(outbox.stored.isEmpty)
        #expect(shell.today == clearedToday)
        #expect(shell.today?.doses[1].shown(day: clearedToday.day, pairing: pairing, outbox: outbox).0 == .logged(takenLog))
    }

    @Test func attachmentGateAndProgrammaticNavigationClearFocus() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "shell-gate-test-\(UUID())")
        defer {
            try? FileManager.default.removeItem(at: folder)
        }

        let pairing = Pairing(
            origin: URL(string: "https://shell-gate.test")!,
            app: "app-gate-test",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Mac",
            folder: "folder-1"
        )
        let shell = Shell(
            pairing: pairing,
            key: "secret-key",
            theme: Theme(),
            pending: Pending(file: folder.appending(path: "pending.json")),
            outbox: Outbox(file: folder.appending(path: "outbox.json")),
            cache: nil, offline: OfflineStore(pairing, root: folder.appending(path: "Offline")),
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        // Before chat loads, attachments are gated off and camera triggers are ignored.
        #expect(!shell.canAddDocuments)
        shell.scan()
        shell.takePhoto()
        #expect(!shell.scanning)
        #expect(!shell.photographing)
        #expect(shell.addProblem == nil)

        // Programmatic navigation clears composerFocus so the tab bar cannot get stuck hidden.
        shell.composerFocused = true
        await shell.go("/people/asha/documents/doc-1")
        #expect(!shell.composerFocused)

        shell.composerFocused = true
        await shell.choose(.medicines)
        #expect(!shell.composerFocused)

        shell.composerFocused = true
        await shell.show(.medicines)
        #expect(!shell.composerFocused)

        shell.composerFocused = true
        shell.openChat()
        #expect(!shell.composerFocused)
    }

    @Test func browseSearchFetchesPersonScopedItemsAndValidatesPaths() async throws {
        let host = "shell-search-\(UUID().uuidString.lowercased()).test"
        let folder = FileManager.default.temporaryDirectory.appending(path: "shell-search-test-\(UUID())")
        defer {
            StandInDoor.unregister(host: host)
            try? FileManager.default.removeItem(at: folder)
        }

        let lock = NSLock()
        nonisolated(unsafe) var capturedURL: URL?
        StandInDoor.register(host: host) { request in
            lock.withLock { capturedURL = request.url }
            return (200, """
            {
              "items": [
                {
                  "id": "med-a1",
                  "kind": "medicine_use",
                  "title": "Metformin 500 mg",
                  "subtitle": "twice a day · current",
                  "path": "/people/asha/record/medicine_use?open=med-a1"
                },
                {
                  "id": "doc-r1",
                  "kind": "document",
                  "title": "Ravi lipid panel.pdf",
                  "path": "/people/ravi/documents/doc-r1"
                }
              ]
            }
            """)
        }

        let pairing = Pairing(
            origin: URL(string: "https://\(host)")!,
            app: "app-search-test",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Mac",
            folder: "folder-1"
        )
        let shell = Shell(
            pairing: pairing,
            key: "secret-key",
            theme: Theme(),
            pending: Pending(file: folder.appending(path: "pending.json")),
            outbox: Outbox(file: folder.appending(path: "outbox.json")),
            cache: nil, offline: OfflineStore(pairing, root: folder.appending(path: "Offline")),
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        let items = try await shell.search("Metformin")
        let requested = try #require(lock.withLock { capturedURL })
        #expect(requested.path() == "/api/people/asha/search")
        #expect(URLComponents(url: requested, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "q" })?.value == "Metformin")
        #expect(items.count == 2)
        #expect(NativePage.of(items[0].path, person: "asha") == .row(kind: "medicine_use", id: "med-a1"))
        #expect(NativePage.of(items[1].path, person: "asha") == nil)
    }
}
