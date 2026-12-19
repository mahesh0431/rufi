import Foundation
import SwiftUI
import Synchronization
import Testing
@testable import Rufi

@MainActor
struct OfflineTests {
    private let host = "offline-\(UUID().uuidString.lowercased()).test"
    private let folder = URL.temporaryDirectory.appending(path: "offline-\(UUID())")
    private var pairing: Pairing {
        Pairing(origin: URL(string: "https://\(host)")!, app: "app-1",
                person: .init(id: "asha", name: "Asha Fictional"), mac: "Mac", folder: "folder-1")
    }
    private var store: OfflineStore { OfflineStore(pairing, root: folder.appending(path: "Offline")) }
    private var file: URL { folder.appending(path: "Outbox/logs.json") }

    private func shell(available: @escaping () -> Bool = { true }) -> Shell {
        Door.standIn = StandInDoor.self
        let shell = Shell(pairing: pairing, key: "test", theme: Theme(),
                          pending: Pending(file: folder.appending(path: "Pending/messages.json")),
                          outbox: Outbox(file: file), cache: nil, offline: store, protectedDataAvailable: available,
                          seen: { false }, refresh: {}, unpaired: {})
        shell.syncActive(false)
        return shell
    }

    private func clean() {
        StandInDoor.unregister(host: host)
        try? FileManager.default.removeItem(at: folder)
    }

    private nonisolated static func fixture(_ name: String) throws -> String {
        let url = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/\(name).json")
        return try String(contentsOf: url, encoding: .utf8)
    }

    private nonisolated static func answer(_ url: URL) -> (Int, String) {
        switch url.path() {
        case "/api/me": return (200, #"{"person":{"id":"asha","name":"Asha"},"mac":"Mac","api":2}"#)
        case "/api/people/asha/health-history":
            return (200, #"{"to":"2026-10-06","reportingZone":"UTC","days":[{"date":"2026-10-06","steps":23,"workouts":[]}]}"#)
        case "/api/people/asha/device-data":
            return (200, #"{"today":"2026-10-06","reportingZone":"UTC","sources":[],"metrics":[],"recentWorkouts":[]}"#)
        default:
            let name = url.path().replacingOccurrences(of: "/api/people/asha/", with: "")
                .replacingOccurrences(of: "/", with: "-")
            if let body = try? fixture(name) { return (200, body) }
            return (404, "{}")
        }
    }

    @Test func warmOnceNavigateWithoutRequestsAndRouteChanges() async throws {
        defer { clean() }
        let calls = Mutex<[URL]>([])
        StandInDoor.register(host: host) { request in
            let url = request.url!
            if url.path().hasPrefix("/api/people/asha/") { calls.withLock { $0.append(url) } }
            return Self.answer(url)
        }
        let shell = shell()
        await shell.start()
        await shell.syncTask?.value
        #expect(shell.pages.count == 17)
        #expect(shell.pageProblems.isEmpty)
        let warm = calls.withLock { urls in
            defer { urls.removeAll() }
            return urls
        }
        #expect(warm.count == 17)
        let history = try #require(warm.first { $0.lastPathComponent == "doses" })
        #expect(history.query() == "from=2026-09-23&to=2026-10-06")
        #expect(shell.doseHistory?.forMedicine("med-a1").doses.doses.count == 5)
        #expect(shell.doseHistory?.forMedicine("med-a2").doses.doses.isEmpty == true)
        #expect(shell.counts?.of(.medicines) == shell.overview?.tiles.first { $0.kind == "medicine_use" }?.count)
        #expect(shell.documentCount != nil && shell.briefCount != nil)
        #expect(shell.history.todayLocalDate == "2026-10-06")
        let cold = self.shell()
        let elapsed = await ContinuousClock().measure { await cold.hydrate() }
        print("Fictional 17-page cold read: \(elapsed)")
        #expect(cold.pages.count == 17)
        #expect(cold.overview == shell.overview)
        #expect(cold.history == shell.history)
        #expect(cold.doseHistory?.doses == shell.doseHistory?.doses)
        #expect(!cold.compatible)

        // Mount real views offscreen so an accidental fetch in a SwiftUI
        // appearance task is observable, as well as one in navigation itself.
        let screens: [AnyView] = [
            AnyView(TodayScreen(shell: shell)), AnyView(BrowseScreen(shell: shell, health: nil)),
            AnyView(RecordListView(shell: shell, kind: "medicine_use")),
            AnyView(RecordListView(shell: shell, kind: "condition")),
            AnyView(SignalsScreen(shell: shell, health: nil))
        ]
        for screen in screens {
            shell.select(.myHealth)
            await shell.choose(.medicines)
            shell.popped(.myHealth, to: [])
            shell.select(.focus)
            let host = UIHostingController(rootView: screen.environment(shell.theme))
            host.beginAppearanceTransition(true, animated: false)
            host.view.layoutIfNeeded()
            host.endAppearanceTransition()
            await Task.yield()
            host.beginAppearanceTransition(false, animated: false)
            host.endAppearanceTransition()
        }
        #expect(calls.withLock { $0.isEmpty })

        func paths() async -> [String] {
            await shell.syncTask?.value
            return calls.withLock { urls in
                defer { urls.removeAll() }
                return urls.map(\.lastPathComponent).sorted()
            }
        }
        shell.chat.take(.doses)
        #expect(await paths() == ["doses", "today"])
        shell.chat.take(.homeLayout(personId: "asha", revision: 5))
        #expect(await paths() == ["home-layout"])
        let brief = try JSONDecoder().decode(Entry.self, from: Data(#"{"id":"b","seq":1,"kind":"brief","text":"","createdAt":"","updatedAt":""}"#.utf8))
        shell.chat.take(.update(revision: 1, entries: [brief], turns: [], chat: nil))
        #expect(await paths() == ["briefs"])
        shell.chat.take(.documents)
        #expect(await paths() == ["documents", "overview"])
        shell.healthDidSync()
        #expect(await paths() == ["device-data", "health-history"])
    }

    @Test func coldLaunchBeforeProbeAndProtectedDataDeferral() async throws {
        defer { clean() }
        let store = store
        let data = Data(try Self.fixture("today").utf8)
        #expect(await store.save(data, for: .today))
        let resources = try store.folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(resources.isExcludedFromBackup == true)
        let saved = await store.load([.today])[.today]?.at
        let probe = Mutex<(@Sendable (Int, String) -> Void)?>(nil)
        StandInDoor.registerAsync(host: host) { _, reply in probe.withLock { $0 = reply } }
        let shell = shell()
        let start = Task { await shell.start() }
        for _ in 0..<200 where probe.withLock({ $0 == nil }) { try await Task.sleep(for: .milliseconds(5)) }
        let reply = try #require(probe.withLock { $0 })
        #expect(shell.today?.day == "2026-10-06")
        #expect(shell.pages[.today]?.at == saved)
        #expect(!shell.compatible)
        reply(503, "")
        await start.value
        #expect(shell.away)
        let unlocked = Mutex(false)
        let locked = self.shell { unlocked.withLock { $0 } }
        await locked.hydrate()
        #expect(locked.today == nil)
        unlocked.withLock { $0 = true }
        await locked.hydrate()
        #expect(locked.today == shell.today)
        #expect(!locked.compatible)
        let other = Pairing(origin: pairing.origin, app: "app-2", person: pairing.person, mac: "Mac", folder: pairing.folder)
        let otherStore = OfflineStore(other, root: folder.appending(path: "Offline"))
        #expect(await otherStore.load([.today]).isEmpty)
        shell.end()
        #expect(shell.pages.isEmpty)
        #expect(await !store.save(data, for: .today))
        #expect(!FileManager.default.fileExists(atPath: store.folder.path()))
    }

    @Test func failedSecondPagePreservesCompleteListAndReceiptRestartsAtHead() async throws {
        defer { clean() }
        let shell = shell()
        let heads = Mutex(0)
        let held = Mutex<(@Sendable (Int, String) -> Void)?>(nil)
        StandInDoor.registerAsync(host: host) { request, reply in
            let url = request.url!
            guard url.path().hasSuffix("/record/condition") else {
                let response = Self.answer(url)
                reply(response.0, response.1)
                return
            }
            if url.query() == nil {
                let id = heads.withLock { $0 += 1; return $0 }
                reply(200, #"{"groups":[{"id":"head-\#(id)","type":"row","rows":[]}],"next":"cursor"}"#)
            } else if url.query() != "after=cursor" || heads.withLock({ $0 == 2 }) {
                reply(500, "{}")
            } else if heads.withLock({ $0 == 3 }) {
                held.withLock { $0 = reply }
            } else {
                reply(200, #"{"groups":[{"id":"tail","type":"row","rows":[]}],"next":null}"#)
            }
        }
        await shell.start()
        await shell.syncTask?.value
        func ids(_ pages: [OfflinePage: OfflinePage.Snapshot]) -> [String]? {
            (pages[.conditions]?.value as? RecordPage)?.groups.map(\.id)
        }
        #expect(ids(shell.pages) == ["head-1", "tail"])
        await shell.refreshPages([.conditions])
        #expect(ids(shell.pages) == ["head-1", "tail"])
        #expect(ids(await store.load([.conditions])) == ["head-1", "tail"])
        shell.schedule([.conditions])
        for _ in 0..<200 where held.withLock({ $0 == nil }) { try await Task.sleep(for: .milliseconds(5)) }
        let release = try #require(held.withLock { $0 })
        shell.changed(.saved)
        shell.changed(.saved)
        release(200, #"{"groups":[],"next":null}"#)
        await shell.syncTask?.value
        #expect(ids(shell.pages) == ["head-4", "tail"])
        #expect(ids(await store.load([.conditions])) == ["head-4", "tail"])
    }

    @Test func olderUndoCannotReopenNewerTakenAndTomorrowIsNotCovered() async throws {
        defer { clean() }
        let shell = shell()
        let today = try JSONDecoder().decode(Today.self, from: Data(Self.fixture("today").utf8))
        let dose = today.doses[0]
        let taken = try #require(dose.logged)
        let undo = UnsentLog(id: "undo", made: .init(pairing), medicine: dose.medicine.id, label: "Medicine",
                             doseAt: "\(today.day)T\(dose.at)", state: .cleared, loggedAt: "2026-10-06T02:00:00.000Z")
        let future = OutboxTests.log("future", made: pairing)
        try shell.outbox.add([undo, future])
        try await shell.outbox.send(to: pairing) { _ in .stored }
        #expect(dose.shown(day: today.day, pairing: pairing, outbox: shell.outbox).0 == .logged(taken))
        await shell.loadToday { today }
        #expect(Outbox(file: file).stored.map(\.id) == ["future"])
        shell.clock = try Date("2026-10-06T21:59:59Z", strategy: .iso8601)
        #expect(shell.currentToday == today)
        shell.clock = shell.clock.addingTimeInterval(1)
        #expect(shell.currentToday == nil)
    }

    @Test func oldArraySurvivesAcknowledgementCrashAndFailedTodayWrite() async throws {
        defer { clean() }
        let today = try JSONDecoder().decode(Today.self, from: Data(Self.fixture("today").utf8))
        let log = UnsentLog(id: "tap", made: .init(pairing), medicine: "med-a1", label: "Medicine",
                            doseAt: "\(today.day)T20:00", state: .taken, loggedAt: "2026-10-06T18:00:00.000Z")
        var refused = OutboxTests.log("refused", made: pairing)
        refused.refused = "Already used"
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode([log, refused]).write(to: file)
        let old = Outbox(file: file)
        #expect(old.logs == [log, refused])
        #expect(await store.save(try JSONEncoder().encode(today), for: .today))
        try await old.send(to: pairing) { _ in .stored }
        let restart = shell()
        await restart.hydrate()
        #expect(restart.outbox.logs == [refused])
        #expect(restart.outbox.stored.map(\.id) == ["tap"])
        let shown = restart.today?.doses[1].shown(day: today.day, pairing: pairing, outbox: restart.outbox).0
        guard case let .logged(value) = shown else { Issue.record("Lost the dose overlay"); return }
        #expect(value.state == "taken")
        try await restart.outbox.send(to: pairing) { _ in Issue.record("Sent an acknowledged log"); return .stored }
        let dose = today.doses[1]
        let accepted = Today(day: today.day, zone: today.zone, doses: [
            Today.Dose(at: dose.at, past: dose.past, medicine: dose.medicine, logged: value)
        ], upcoming: false)
        // A directory in place of the file forces atomic replacement to fail.
        let destination = try #require(FileManager.default.contentsOfDirectory(at: store.folder, includingPropertiesForKeys: nil).first)
        try FileManager.default.removeItem(at: destination)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: false)
        await restart.loadToday { accepted }
        #expect(Outbox(file: file).stored.map(\.id) == ["tap"])
        try FileManager.default.removeItem(at: destination)
        await restart.loadToday { accepted }
        #expect(Outbox(file: file).stored.isEmpty)
        let recovered = self.shell()
        await recovered.hydrate()
        #expect(recovered.today == accepted)
        try restart.outbox.add([OutboxTests.log("another", made: pairing)])
        try await restart.outbox.send(to: pairing) { _ in .stored }
        try restart.outbox.add([log])
        restart.end()
        let unpaired = Outbox(file: file)
        #expect(unpaired.stored.isEmpty)
        #expect(unpaired.logs == [refused, log])
    }
}
