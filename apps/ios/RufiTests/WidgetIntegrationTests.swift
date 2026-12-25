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

    /// Wired as the app wires it: each write of the outbox publishes too.
    private func open(_ publisher: WidgetSnapshotPublisher, host: String = "widgets.test", unlocked: Bool = true) -> Shell {
        let pairing = Pairing(origin: URL(string: "https://\(host)")!, app: "app-1",
                              person: .init(id: "asha", name: "Asha"), mac: "Mac", folder: "home")
        return Shell(pairing: pairing, key: "test", theme: Theme(), pending: Pending(file: root.appending(path: "Pending/log")),
                     outbox: Outbox(file: file), widgets: publisher, cache: nil,
                     offline: OfflineStore(pairing, root: root.appending(path: "Offline")),
                     protectedDataAvailable: { unlocked }, seen: { false }, refresh: {}, unpaired: {})
    }

    private func fixture(reload: @escaping @Sendable (String?) -> Void = { _ in }) throws -> (Shell, WidgetSnapshotPublisher, RufiWidgetSnapshot) {
        let publisher = WidgetSnapshotPublisher(storage: storage, reload: reload)
        let shell = open(publisher)
        let url = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/today.json")
        let today = try JSONDecoder().decode(Today.self, from: Data(contentsOf: url))
        shell.pages[.today] = .init(value: today, at: now)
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
        let ui = storage.state(for: owner)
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
        #expect(next?["title"] == .string("Dental checkup"))
        #expect(next?["dueLabel"] == .string("Due tomorrow"))
    }

    @Test func fictionalExamplesStayOutOfLiveAndExpiredTimelines() throws {
        defer { clean() }
        let (_, _, snapshot) = try fixture()
        let empty = RufiWidgetEntry(date: now)
        #expect(!empty.gallery(isPreview: false, family: .systemSmall).example)
        let preview = empty.gallery(isPreview: true, family: .systemLarge)
        #expect(preview.example && preview.snapshot == nil && preview.subject == .morning)
        let live = RufiWidgetEntry(date: now, snapshot: snapshot, subject: .doses)
        #expect(!live.gallery(isPreview: true, family: .systemMedium).example)
        #expect(live.timeline.entries.allSatisfy { !$0.example })
        let tomorrow = try #require(snapshot.tomorrow)
        #expect(live.timeline.entries.map(\.date).suffix(4) == [snapshot.midnight] + tomorrow.doses!.compactMap(\.scheduled) + [tomorrow.midnight])
        #expect(snapshot.providers(at: tomorrow.midnight)["doses.today"] == nil)
    }

    /// Paired, with doses but no readings yet: iOS's gallery shows an example of
    /// what is missing, and a placed widget never does.
    @Test func theGalleryFillsAMissingSectionAndAPlacedWidgetDoesNot() throws {
        defer { clean() }
        let (_, _, snapshot) = try fixture()
        #expect(snapshot.doses?.isEmpty == false && snapshot.signals == nil)
        for kind in RufiWidgetKind.allCases {
            let entry = RufiWidgetEntry(date: now, snapshot: snapshot, subject: kind)
            let shown = entry.gallery(isPreview: true, family: .systemMedium)
            #expect(shown.example == (kind != .doses))
            #expect((shown.snapshot == nil) == shown.example && shown.subject == kind)
            #expect(!entry.gallery(isPreview: false, family: .systemMedium).example)
            #expect(entry.timeline.entries.allSatisfy { !$0.example && $0.snapshot == snapshot })
        }
        let none = RufiWidgetSnapshot(ownerScope: snapshot.ownerScope, generatedAt: now, day: snapshot.day, zone: snapshot.zone,
                                      midnight: snapshot.midnight, doses: [], signals: .object(["steps": .null]), comingUp: nil)
        var full = snapshot
        full.signals = .object(["steps": .number(0), "sleepMinutes": .number(400), "restingHr": .number(60)])
        for kind in RufiWidgetKind.allCases {
            #expect(RufiWidgetEntry(date: now, snapshot: none, subject: kind).gallery(isPreview: true, family: .systemMedium).example)
            #expect(!RufiWidgetEntry(date: now, snapshot: full, subject: kind).gallery(isPreview: true, family: .systemMedium).example)
        }
    }

    private func design(_ id: String, title: String = "HbA1c", more: String = "",
                        root: String = #"{"type":"text","content":"$data.a1c.text"}"#) -> Data {
        Data(#"{"id":"\#(id)","title":"\#(title)",\#(more)"root":\#(root)}"#.utf8)
    }

    @Test func aSavedDesignJoinsCustomForItsPairingUntilUnpaired() async throws {
        defer { clean() }
        let (_, publisher, snapshot) = try fixture()
        let owner = snapshot.ownerScope, storage = storage
        let tabs = #"{"type":"button","action":{"kind":"local","op":"setTab","key":"tab","value":"b"},"child":{"type":"text","content":"B"}}"#
        try storage.saveDesign(design("a1c", more: #""v":1,"sizes":["medium"],"widgetURL":"rufi://signals","#, root: tabs), for: owner)
        try storage.saveDesign(design("a1c-2", title: "Zinc"), for: owner)
        try storage.saveDesign(design("theirs"), for: "someone else")
        // One can't take a shipped design's name, go past the limits or be anything but UTF-8.
        for id in ["visual-sleep", "unavailable", ""] {
            #expect(throws: (any Error).self) { try storage.saveDesign(design(id), for: owner) }
        }
        #expect(throws: (any Error).self) {
            try storage.saveDesign(design("long", title: String(repeating: "x", count: WidgetLimits.bytes)), for: owner)
        }
        let latin = try #require(String(decoding: design("latin", title: "Caf\u{e9}"), as: UTF8.self).data(using: .isoLatin1))
        for json in [latin, design("padded") + Data(repeating: 32, count: WidgetLimits.bytes)] {
            #expect(throws: SpecError.self) { try storage.saveDesign(json, for: owner) }
        }
        #expect(storage.designs(for: owner).map(\.id) == ["a1c", "a1c-2"])
        #expect(WidgetSpecLibrary.design("theirs", owner: owner, in: storage) == nil)
        #expect(WidgetSpecLibrary.design("visual-sleep", owner: owner, in: storage) == WidgetSpecLibrary.specs["visual-sleep"])

        func offered(_ family: WidgetFamily) async throws -> [String] {
            try await FavoriteWidgetQuery(storage: storage, family: family).suggestedEntities().map(\.id)
                .filter { $0.contains("|saved|") }
        }
        #expect(try await offered(.systemMedium) == [owner + "|saved|a1c", owner + "|saved|a1c-2"])
        #expect(try await offered(.systemSmall) == [owner + "|saved|a1c-2"])

        // Its tabs work as a shipped design's do.
        let spec = try #require(WidgetSpecLibrary.design("a1c", owner: owner, in: storage))
        let live = RufiWidgetSnapshot(ownerScope: owner, generatedAt: .now, day: actualDay, zone: "GMT", midnight: .distantFuture, doses: [])
        try storage.publish(live)
        try await storage.update(.init(kind: "local", op: "setTab", key: "tab", value: "b"), spec: spec, owner: owner, accessibility: false)
        #expect(storage.state(for: owner).state(for: spec, on: actualDay)["tab"] == "b")

        let entry = RufiWidgetEntry(date: .now, snapshot: live, custom: spec)
        #expect(entry.design(for: .systemMedium) == spec && entry.design(for: .systemLarge) == nil)
        #expect(entry.timeline.entries.allSatisfy { $0.custom == spec && !$0.example })
        #expect(entry.gallery(isPreview: true, family: .systemMedium).example)

        let png = try #require(await WidgetThumbnails.png(spec, .systemMedium, owner: owner, in: storage))
        let folders = ["Designs", "Thumbnails"].map { storage.directory.appending(path: $0) }
        for folder in folders {
            let inside = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            #expect(!inside.isEmpty)
            for each in inside {
                #expect(try each.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
                #expect(!each.lastPathComponent.contains("asha"))
            }
        }
        // Drawn once, then kept; a changed design replaces its own.
        #expect(await WidgetThumbnails.png(spec, .systemMedium, owner: owner, in: storage) == png)
        let kept = storage.directory.appending(path: "Thumbnails/" + WidgetStorage.fileName(owner))
        let count = try FileManager.default.contentsOfDirectory(atPath: kept.path).count
        var changed = spec
        changed.background = .init(color: "accent")
        #expect(await WidgetThumbnails.png(changed, .systemMedium, owner: owner, in: storage) != png)
        #expect(try FileManager.default.contentsOfDirectory(atPath: kept.path).count == count)
        // Nothing is kept for a pairing that isn't this one.
        #expect(await WidgetThumbnails.png(spec, .systemMedium, owner: "someone else", in: storage) != nil)
        #expect(!FileManager.default.fileExists(atPath: storage.directory.appending(path: "Thumbnails/" + WidgetStorage.fileName("someone else")).path))

        storage.clearSnapshot()
        #expect(storage.designs(for: owner).count == 2)
        publisher.clearAll()
        #expect(folders.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) })
        #expect(storage.designs(for: owner).isEmpty)
        // A drawing that ends after unpairing leaves nothing behind.
        #expect(await WidgetThumbnails.png(spec, .systemMedium, owner: owner, in: storage) != nil)
        #expect(!FileManager.default.fileExists(atPath: folders[1].path))
    }

    /// iOS keeps these pictures outside Rufi, so the person's readings must not change them.
    @Test func thumbnailsAreTheSameWhateverTheRecordHolds() async throws {
        defer { clean() }
        let (_, _, snapshot) = try fixture()
        let other = WidgetStorage(directory: root.appending(path: "Other"))
        try other.publish(.init(ownerScope: snapshot.ownerScope, generatedAt: now, day: snapshot.day, zone: snapshot.zone, midnight: snapshot.midnight,
                                doses: [.init(medicineId: "x", time: "07:00", name: "Private", strength: nil, state: .open, scheduled: nil)],
                                signals: .object(["sleepMinutes": .number(61), "sleepText": .string("1h 1m"), "steps": .number(3)])))
        var seen: [Data] = []
        for family in [WidgetFamily.systemSmall, .systemMedium, .systemLarge] {
            for entity in try await FavoriteWidgetQuery(storage: storage, family: family).suggestedEntities() {
                let spec = try #require(entity.choice.spec(family))
                let png = try #require(await WidgetThumbnails.png(spec, family, owner: snapshot.ownerScope, in: storage))
                #expect(await WidgetThumbnails.png(spec, family, owner: snapshot.ownerScope, in: other) == png)
                #expect(png.count < 24_000)
                Attachment.record(png, named: "thumbnail-\(spec.id)-\(family.rawValue).png")
                seen.append(png)
            }
        }
        #expect(Set(seen).count == 16)
    }

    @Test func explicitTakeThenUndoAreDistinctDurableLogsAndCannotReplay() async throws {
        defer { clean() }
        let (shell, publisher, snapshot) = try fixture()
        let evening = try #require(snapshot.doses?.last)
        let take = RunHealthHookIntent(id: "minimal-morning-brief-medium", snapshot: snapshot, day: snapshot.day, dose: evening)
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
        let undo = RunHealthHookIntent(id: "visual-doses-medium", snapshot: accepted, day: accepted.day, dose: logged)
        #expect(try publisher.apply(undo, shell: shell, now: now.addingTimeInterval(2)))
        #expect(try !publisher.apply(undo, shell: shell, now: now.addingTimeInterval(3)))
        let saved = Outbox(file: file)
        #expect(saved.stored.map(\.state) == [.taken])
        #expect(saved.logs.map(\.state) == [.cleared])
        #expect(saved.logs.first?.takenAt == nil)
        #expect(saved.logs.first?.id != saved.stored.first?.id)
        #expect(saved.logs.first?.doseAt == saved.stored.first?.doseAt)
    }

    /// Two doses in one glance: the second tap comes from the drawing before the first.
    @Test func aSecondTakeAndASyncInBetweenBothCount() throws {
        defer { clean() }
        let reloads = Mutex<[String?]>([])
        let (shell, publisher, _) = try fixture { kind in reloads.withLock { $0.append(kind) } }
        let today = try #require(shell.today)
        let medicine = today.doses[1].medicine
        let doses = ["09:00", "12:00", "20:00"].map { Today.Dose(at: $0, past: false, medicine: medicine, logged: nil) }
        shell.pages[.today] = .init(value: Today(day: today.day, zone: today.zone, doses: doses, upcoming: true), at: now)
        publisher.publish(shell, now: now)
        let drawn = try #require(publisher.current())
        let taps = try #require(drawn.doses).map {
            RunHealthHookIntent(id: "visual-doses-large", snapshot: drawn, day: drawn.day, dose: $0)
        }
        #expect(try publisher.apply(taps[0], shell: shell, now: now))
        #expect(try publisher.apply(taps[1], shell: shell, now: now.addingTimeInterval(1)))

        reloads.withLock { $0 = [] }
        func steps(_ count: Double) -> HealthHistory {
            HealthHistory.build(now: now, zone: .gmt, stepsByDate: ["2026-10-06": count], activeEnergyByDate: [:],
                                restingHRByDate: [:], distanceMetersByDate: [:], sleepByDate: [:], workouts: [])
        }
        shell.pages[.history] = .init(value: steps(900), at: now)
        publisher.publish(shell, now: now.addingTimeInterval(2))
        _ = publisher.current()
        #expect(reloads.withLock { !$0.contains(RufiWidgetKind.doses.kind) && $0.contains(RufiWidgetKind.signals.kind) })
        reloads.withLock { $0 = [] }
        publisher.publish(shell, now: now.addingTimeInterval(3))
        _ = publisher.current()
        #expect(reloads.withLock { $0.isEmpty })

        #expect(try publisher.apply(taps[2], shell: shell, now: now.addingTimeInterval(4)))
        #expect(shell.outbox.logs.map(\.doseAt) == ["2026-10-06T09:00", "2026-10-06T12:00", "2026-10-06T20:00"])
    }

    @Test func aTappedDoseHoldsItsRowThenTheNextTakesItsPlace() throws {
        defer { clean() }
        let (shell, publisher, _) = try fixture()
        let today = try #require(shell.today)
        let doses = ["09:00", "20:00"].map { Today.Dose(at: $0, past: false, medicine: today.doses[1].medicine, logged: nil) }
        shell.pages[.today] = .init(value: Today(day: today.day, zone: today.zone, doses: doses, upcoming: true), at: now)
        publisher.publish(shell, now: now)
        let drawn = try #require(publisher.current())
        let first = try #require(drawn.doses?.first)
        #expect(try publisher.apply(.init(id: "visual-doses-medium", snapshot: drawn, day: drawn.day, dose: first), shell: shell, now: now))
        let held = try #require(publisher.current())
        let later = now.addingTimeInterval(HeldDose.duration)
        #expect(held.boundaries(from: now).contains(later))
        #expect(held.providers(at: now)["doses.today"]?["nextIndex"] == .number(0))
        #expect(held.providers(at: later)["doses.today"]?["nextIndex"] == .number(1))
    }

    private var actualDay: String { HealthDates.localDate(of: .now, in: .gmt) }

    private func actualToday() throws -> Today {
        let url = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/today.json")
        let medicine = try JSONDecoder().decode(Today.self, from: Data(contentsOf: url)).doses[1].medicine
        let doses = ["09:00", "20:00"].map { Today.Dose(at: $0, past: false, medicine: medicine, logged: nil) }
        return Today(day: actualDay, zone: "GMT", doses: doses, upcoming: true)
    }

    /// Saving the log publishes by itself, on the real clock: that write must
    /// already hold the row, or the next dose lands under the finger.
    @Test func theRowIsHeldFromTheFirstDrawingAfterATap() async throws {
        Door.standIn = StandInDoor.self
        let host = "held-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: host) { _ in (500, "{}") }
        defer { clean(); StandInDoor.unregister(host: host) }
        let reloads = Mutex<[String?]>([])
        let publisher = WidgetSnapshotPublisher(storage: storage) { kind in reloads.withLock { $0.append(kind) } }
        let shell = open(publisher, host: host)
        defer { shell.end() }
        shell.pages[.today] = .init(value: try actualToday(), at: .now)
        publisher.publish(shell)
        let drawn = try #require(publisher.current())
        let doses = try #require(drawn.doses)
        reloads.withLock { $0 = [] }
        #expect(try publisher.apply(.init(id: "visual-doses-medium", snapshot: drawn, day: drawn.day, dose: doses[0]), shell: shell))
        #expect(publisher.current()?.held?.id == doses[0].id)
        #expect(reloads.withLock { $0.count { $0 == RufiWidgetKind.doses.kind } } == 1)

        let after = try #require(publisher.current())
        _ = await shell.logFocusDose(try #require(doses[1].action), snapshot: after)
        #expect(publisher.current()?.held?.id == doses[1].id)

        // The row of a tap that couldn't be kept isn't held.
        let blocked = root.appending(path: "Blocked")
        try Data().write(to: blocked)
        let failing = Shell(pairing: shell.pairing, key: "test", theme: Theme(), pending: Pending(file: root.appending(path: "Pending/log")),
                            outbox: Outbox(file: blocked.appending(path: "logs.json")), cache: nil,
                            offline: OfflineStore(shell.pairing, root: root.appending(path: "Other")),
                            seen: { false }, refresh: {}, unpaired: {})
        failing.pages[.today] = .init(value: try actualToday(), at: .now)
        #expect(throws: (any Error).self) {
            try publisher.apply(.init(id: "visual-doses-medium", snapshot: drawn, day: drawn.day, dose: doses[0]), shell: failing)
        }
        #expect(failing.heldDose == nil)
    }

    /// iOS wakes a closed Rufi: only Today is read from the Mac.
    @Test func aBackgroundReadKeepsTheReadingsAndFollowUp() async throws {
        Door.standIn = StandInDoor.self
        let host = "background-\(UUID().uuidString.lowercased()).test"
        let reads = Mutex<[String]>([])
        let body = String(decoding: try JSONEncoder().encode(try actualToday()), as: UTF8.self)
        StandInDoor.register(host: host) { request in
            reads.withLock { $0.append(request.url?.lastPathComponent ?? "") }
            return (200, body)
        }
        defer { clean(); StandInDoor.unregister(host: host) }
        let publisher = WidgetSnapshotPublisher(storage: storage) { _ in }
        let ahead = HealthDates.localDate(of: .now.addingTimeInterval(86400), in: .gmt)
        let history = #"{"from":"\#(actualDay)","to":"\#(actualDay)","reportingZone":"GMT","days":[{"date":"\#(actualDay)","sleepAsleepMin":458,"steps":900,"workouts":[]}]}"#
        let overview = #"{"overview":{"person":"Asha","needsYou":{"documents":[],"followUps":[{"state":"coming_up","followUp":{"kind":"follow_up","id":"a","title":"Dental checkup","due":{"date":"\#(ahead)"}}}]},"tiles":[],"recent":[],"openFollowUps":1}}"#
        let saved = open(publisher, host: host)
        #expect(await saved.offline.save(Data(history.utf8), for: .history))
        #expect(await saved.offline.save(Data(overview.utf8), for: .overview))

        // Closed until now: the pages saved on this iPhone come first.
        let cold = open(publisher, host: host)
        await cold.readTodayInBackground()
        let drawn = try #require(publisher.current())
        #expect(drawn.doses?.count == 2)
        #expect(drawn.signals?["sleepText"] == .string("7h 38m"))
        #expect(drawn.comingUp?["title"] == .string("Dental checkup"))

        // Those pages can't be read: what the widget had stays.
        let folder = root.appending(path: "Offline")
        try FileManager.default.removeItem(at: folder)
        let bare = open(publisher, host: host)
        await bare.readTodayInBackground()
        #expect(bare.pages.keys.map(\.self) == [.today])
        #expect(publisher.current()?.signals == drawn.signals)
        #expect(publisher.current()?.comingUp == drawn.comingUp)
        // A follow-up list that was read and is empty still clears it.
        bare.pages[.overview] = .init(value: Overview(person: "Asha", needsYou: .init(documents: [], followUps: []),
                                                      tiles: [], recent: [], openFollowUps: 0), at: .now)
        publisher.publish(bare)
        #expect(publisher.current()?.comingUp?["hasNext"] == .bool(false))

        // Locked: nothing could be saved, so nothing is read.
        reads.withLock { $0 = [] }
        let before = publisher.current()
        let locked = open(publisher, host: host, unlocked: false)
        await locked.readTodayInBackground()
        #expect(reads.withLock { $0.isEmpty })
        #expect(locked.pages.isEmpty && locked.pageProblems.isEmpty)
        #expect(publisher.current() == before)
    }

    /// Words such as "Due tomorrow" belong to one day: a later day takes its own.
    @Test func aKeptFollowUpTurnsOverWithTheDay() throws {
        defer { clean() }
        let (shell, publisher, _) = try fixture()
        let row = try JSONDecoder().decode(RecordRow.self, from: Data(#"{"kind":"follow_up","id":"a","title":"Dental checkup","due":{"date":"2026-10-07"}}"#.utf8))
        shell.pages[.overview] = .init(value: Overview(person: "Asha", needsYou: .init(documents: [], followUps: [.init(state: "coming_up", followUp: row)]),
                                                       tiles: [], recent: [], openFollowUps: 1), at: now)
        publisher.publish(shell, now: now)
        #expect(publisher.current()?.comingUp?["dueLabel"] == .string("Due tomorrow"))
        shell.pages[.overview] = nil
        let midnight = try #require(publisher.current()).midnight
        publisher.publish(shell, now: midnight)
        #expect(publisher.current()?.day == "2026-10-07")
        #expect(publisher.current()?.comingUp?["dueLabel"] == .string("Due today"))
    }

    @Test func theNextDayOpensAtMidnightAndTakesItsOwnDoses() throws {
        defer { clean() }
        let (shell, publisher, _) = try fixture()
        shell.pages[.history] = .init(value: HealthHistory.build(now: now, zone: TimeZone(identifier: "Europe/Berlin")!,
            stepsByDate: [:], activeEnergyByDate: [:], restingHRByDate: [:], distanceMetersByDate: [:],
            sleepByDate: ["2026-10-06": 458], workouts: []), at: now)
        publisher.publish(shell, now: now)
        let snapshot = try #require(publisher.current())
        let after = snapshot.midnight.addingTimeInterval(60)
        #expect(snapshot.boundaries(from: now).contains(snapshot.midnight))
        let shown = snapshot.providers(at: after)
        #expect(shown["meta"]?["day"] == .string("2026-10-07"))
        #expect(shown["doses.today"]?["remainingCount"] == .number(2))
        #expect(snapshot.providers(at: now)["signals.today"]?["sleepNote"] == .null)
        #expect(shown["signals.today"]?["sleepNote"] == .string("Tue"))
        #expect(shown["signals.today"]?["sleepText"] == .string("7h 38m"))

        let morning = try #require(snapshot.tomorrow?.doses?.first)
        func tap(_ day: String) -> RunHealthHookIntent {
            RunHealthHookIntent(id: "visual-doses-medium", snapshot: snapshot, day: day, dose: morning)
        }
        #expect(try !publisher.apply(tap("2026-10-07"), shell: shell, now: now))
        #expect(try !publisher.apply(tap("2026-10-06"), shell: shell, now: after))
        #expect(try publisher.apply(tap("2026-10-07"), shell: shell, now: after))
        #expect(shell.outbox.logs.map(\.doseAt) == ["2026-10-07T08:00"])
    }

    @Test func anUnreadableWidgetStateIsReplacedByTheNextTap() async throws {
        defer { clean() }
        let (_, _, snapshot) = try fixture()
        let file = storage.directory.appending(path: "widget_ui_state.json")
        try Data("{not json".utf8).write(to: file)
        let signals = try WidgetSpecLibrary.load("visual-signals")
        #expect(storage.state(for: snapshot.ownerScope) == .init())
        try await storage.update(.init(kind: "local", op: "setTab", key: "tab", value: "hrv_sdnn"),
                                 spec: signals, owner: snapshot.ownerScope, accessibility: false)
        #expect(storage.state(for: snapshot.ownerScope).state(for: signals, on: snapshot.day)["tab"] == "hrv_sdnn")
    }

    @Test func focusRejectsADoseWhoseAmountChangedSinceItWasDrawn() async throws {
        Door.standIn = StandInDoor.self
        defer { clean() }
        let (shell, _, snapshot) = try fixture()
        let today = try #require(shell.today)
        let action = try #require(snapshot.doses?.last?.action)
        let doses = today.doses.map { dose in
            var medicine = dose.medicine
            medicine.amount = "2 tablets"
            return Today.Dose(at: dose.at, past: dose.past, medicine: medicine, logged: dose.logged)
        }
        shell.pages[.today] = .init(value: Today(day: today.day, zone: today.zone, doses: doses, upcoming: today.upcoming), at: now)
        _ = await shell.logFocusDose(action, snapshot: snapshot, now: now)
        #expect(shell.outbox.logs.isEmpty)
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

    @Test func rejectsAnotherPersonDoseStateOrDay() throws {
        defer { clean() }
        let (shell, publisher, snapshot) = try fixture()
        #expect(snapshot.ownerScope == "home|asha|app-1")
        let evening = try #require(snapshot.doses?.last)
        let morning = try #require(snapshot.doses?.first)
        func tap(_ dose: WidgetDose) -> RunHealthHookIntent {
            RunHealthHookIntent(id: "minimal-morning-brief-medium", snapshot: snapshot, day: snapshot.day, dose: dose)
        }
        let other = tap(evening)
        other.owner = "home|other|app-1"
        #expect(try !publisher.apply(other, shell: shell, now: now))
        let renamed = tap(evening)
        renamed.name = "Calcium"
        #expect(try !publisher.apply(renamed, shell: shell, now: now))
        let stronger = tap(evening)
        stronger.strength = "850 mg"
        #expect(try !publisher.apply(stronger, shell: shell, now: now))
        #expect(evening.amount == "1 tablet")
        let doubled = tap(evening)
        doubled.amount = "2 tablets"
        #expect(try !publisher.apply(doubled, shell: shell, now: now))
        let moved = tap(evening)
        moved.zone = "GMT"
        #expect(try !publisher.apply(moved, shell: shell, now: now))
        let reading = tap(evening)
        reading.widgetId = "visual-sleep"
        #expect(try !publisher.apply(reading, shell: shell, now: now))
        let inverted = tap(evening)
        inverted.targetState = "cleared"
        #expect(try !publisher.apply(inverted, shell: shell, now: now))
        let again = tap(morning)
        again.targetState = "taken"
        #expect(try !publisher.apply(again, shell: shell, now: now))
        let midnight = try Date("2026-10-06T22:00:00Z", strategy: .iso8601)
        #expect(snapshot.midnight == midnight)
        #expect(try !publisher.apply(tap(evening), shell: shell, now: midnight))
        #expect(shell.outbox.logs.isEmpty)
    }

    @Test func separateUIWritesNeverChangeHealthAndUnpairClearsBoth() async throws {
        defer { clean() }
        #expect(throws: (any Error).self) { try storage.load() }
        let (shell, publisher, _) = try fixture()
        let today = try #require(shell.today)
        let day = HealthDates.localDate(of: .now, in: .gmt)
        let doses = ["07:00", "09:00", "11:00", "13:00"].map { Today.Dose(at: $0, past: false, medicine: today.doses[1].medicine, logged: nil) }
        shell.pages[.today] = .init(value: Today(day: day, zone: "GMT", doses: doses, upcoming: true), at: .now)
        publisher.publish(shell)
        let snapshot = try #require(publisher.current())
        let page = try WidgetSpecLibrary.load("minimal-morning-brief-large")
        let signals = try WidgetSpecLibrary.load("visual-signals")
        let previous = try JSONDecoder().decode(WidgetUIStateSnapshot.self,
            from: Data(#"{"byWidget":{"signals":{"tab":"hrv_sdnn"}}}"#.utf8))
        #expect(previous.state(for: signals, on: day)["tab"] == "hrv_sdnn")
        #expect(RufiWidgetStyleIntent().resolved(in: previous) == .visual)
        let store = storage
        let owner = snapshot.ownerScope
        async let next: Void = store.update(.init(kind: "local", op: "nextPage", key: "page", value: "0"),
                                            spec: page, owner: owner, accessibility: false)
        async let tab: Void = store.update(.init(kind: "local", op: "setTab", key: "tab", value: "hrv_sdnn"),
                                           spec: signals, owner: owner, accessibility: false)
        _ = try await (next, tab)
        let ui = store.state(for: owner)
        await #expect(throws: StorageError.self) {
            try await store.update(.init(kind: "local", op: "nextPage", key: "page", value: "0"),
                                   spec: page, owner: "other", accessibility: false)
        }
        #expect(ui.state(for: page, on: day)["page"] == "1")
        #expect(ui.state(for: page, on: "2026-01-01")["page"] == nil)
        #expect(ui.state(for: signals, on: day)["tab"] == "hrv_sdnn")
        #expect(store.state(for: "other").byWidget.isEmpty)
        #expect(try store.load() == snapshot)
        let values = try store.directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(values.isExcludedFromBackup == true)
        publisher.clearAll()
        #expect(publisher.current() == nil)
        #expect(store.state(for: owner).byWidget.isEmpty)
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
        #expect(intent.selection(for: .systemSmall)?.id == ids[0])
        intent.large = previous.last
        #expect(intent.selection(for: .systemLarge)?.id == ids[1])
        #expect(intent.selection(for: .systemMedium)?.id == ids[0])
        for (family, count) in [(WidgetFamily.systemSmall, 2), (.systemMedium, 8), (.systemLarge, 6)] {
            query.family = family
            let choices = try await query.suggestedEntities()
            #expect(Set(choices.map(\.id)).count == count)
            #expect(choices.allSatisfy { $0.choice.families.contains(family) })
            #expect(try await query.entities(for: ids).map(\.id) == ids)
        }
        publisher.clearAll()
        #expect(try await query.suggestedEntities().isEmpty)
        #expect(try await query.entities(for: ids).isEmpty)
        #expect(storage.state(for: owner).favorites == nil)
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
        #expect(!WidgetCatalogPreview(.doses, snapshot: snapshot, now: snapshot.midnight).example)
        #expect(WidgetCatalogPreview(.doses, snapshot: snapshot, now: try #require(snapshot.tomorrow).midnight).example)
        #expect(WidgetCatalogPreview(.sleep, snapshot: snapshot, now: now).example)
        // The day it shows decides, not the day it was published on.
        let turning = RufiWidgetSnapshot(ownerScope: snapshot.ownerScope, generatedAt: now, day: snapshot.day, zone: snapshot.zone,
                                         midnight: snapshot.midnight, doses: [], signals: nil, comingUp: nil, tomorrow: snapshot.tomorrow)
        #expect(WidgetCatalogPreview(.doses, snapshot: turning, now: now).example)
        #expect(!WidgetCatalogPreview(.doses, snapshot: turning, now: snapshot.midnight).example)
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
        // The last night recorded, with its day.
        #expect(signals?["sleepText"] == .string("6h 30m"))
        #expect(signals?["sleepDate"] == .string("2026-10-05"))
        #expect(signals?["sleepAvgText"] == .string("6h 30m"))
        #expect(signals?["stepsDeltaText"] == .string("-100%"))
        #expect(signals?["sleepDeltaText"] == .null)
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
