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

    private func shell(paired: Pairing? = nil, available: @escaping () -> Bool = { true }) -> Shell {
        let pairing = paired ?? self.pairing
        let store = OfflineStore(pairing, root: folder.appending(path: "Offline"))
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
        case "/api/me": return (200, #"{"person":{"id":"asha","name":"Asha"},"mac":"Mac","api":4}"#)
        case "/api/people/asha/health-history":
            return (200, #"{"from":"2025-10-01","to":"2026-10-06","reportingZone":"UTC","days":[{"date":"2026-10-06","steps":23,"activeEnergyKcal":145,"restingHrBpm":64,"sleepAsleepMin":412,"workouts":[]}]}"#)
        case "/api/people/asha/lab-results" where url.query() == "include=values":
            let test = (try? fixture("test-tsh")) ?? "{}"
            return (200, #"{"sections":[],"pages":[\#(test)]}"#)
        case "/api/people/asha/briefs" where url.query() == "include=body":
            return (200, ###"{"briefs":[{"id":"brief-a1","title":"Autumn visit","createdAt":"2026-10-01","recordVersion":1,"changedSince":true,"citedCount":1,"chartCount":1,"origin":"From Asha's records","markdown":"## Autumn visit","charts":[{"title":"TSH","points":[{"date":"Aug","value":1},{"date":"Sep","value":2}]}]}]}"###)
        case "/api/people/asha/device-data/sleep":
            return (200, #"{"metric":"sleep","kind":"sleep","reportingZone":"UTC","from":"2026-10-06","to":"2026-10-06","items":[{"episodes":[{"kind":"main","asleepMin":412,"awakeMin":8,"stages":[]}]}]}"#)
        case let path where path.hasPrefix("/api/people/asha/device-data/"):
            return (200, #"{"metric":"\#(url.lastPathComponent)","kind":"summary","reportingZone":"UTC","from":"2026-10-06","to":"2026-10-06","grain":"15m","items":[{"startedAt":"2026-10-06T01:00:00Z","sum":23}]}"#)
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
        #expect(shell.pages.count == 23)
        #expect(shell.pageProblems.isEmpty)
        let warm = calls.withLock { urls in
            defer { urls.removeAll() }
            return urls
        }
        #expect(warm.count == 23)
        let history = try #require(warm.first { $0.lastPathComponent == "doses" })
        #expect(history.query() == "from=2026-09-23&to=2026-10-06")
        #expect(shell.doseHistory?.forMedicine("med-a1").doses.doses.count == 5)
        #expect(shell.doseHistory?.forMedicine("med-a2").doses.doses.isEmpty == true)
        #expect(shell.counts?.of(.medicines) == shell.overview?.tiles.first { $0.kind == "medicine_use" }?.count)
        #expect(shell.documentCount != nil && shell.briefCount != nil)
        #expect(shell.history.todayLocalDate == "2026-10-06")
        let cold = self.shell()
        let elapsed = await ContinuousClock().measure { await cold.hydrate() }
        print("Fictional 23-page cold read: \(elapsed)")
        #expect(cold.pages.count == 23)
        #expect(cold.overview == shell.overview)
        #expect(cold.history == shell.history)
        #expect(cold.doseHistory?.doses == shell.doseHistory?.doses)
        #expect(!cold.compatible)
        let test = try #require(cold.pages[.labs]?.index.tests["tst-tsh"])
        #expect(test.line?.first?.number == 4.6)
        #expect(cold.row("result", "res-a5")?.value == "4.6")
        #expect(cold.row("visit", "vis-a1")?.as_written != nil)
        // A thread is found by its name, and opens on its page.
        #expect(cold.localSearch("diabetes").contains { $0.kind == "thread" && $0.path == "/people/asha/threads/thr-a1" })
        let brief = try #require(cold.pages[.briefs]?.index.briefs["brief-a1"])
        #expect(brief.markdown == "## Autumn visit" && brief.changedSince)
        #expect(brief.charts?.first?.points.count == 2)
        #expect(!brief.sourcesAvailable)
        #expect(cold.history.from == "2025-10-01")
        let day = try #require(cold.history.days.last)
        let tomorrow = try Date("2026-10-07T00:01:00Z", strategy: .iso8601)
        #expect(cold.history.relativeDay(day, now: tomorrow) == "Yesterday")
        #expect(cold.graph(.sleep, day: day.localDate)?.sleepBreakdown?.totalMinutes == 412)
        #expect(cold.graph(.steps, day: day.localDate)?.hourlySteps[1].value == 23)
        #expect(cold.graph(.activeEnergy, day: day.localDate)?.hourlyActiveEnergy[1].value == 23)
        #expect(cold.graph(.restingHR, day: day.localDate)?.hourlyHeartRate[1].value == 23)
        for metric in HealthBentoMetric.allCases {
            let path = Navigator.signalPath("asha", metric: metric.deviceMetricKey)
            let page = try #require(NativePage.of(path, person: "asha"))
            #expect(page == .metricDetail(metric, grain: .day, day: "", week: "", month: ""))
            #expect(!page.usesReachPill)
            let latest = cold.history.latestDay(for: metric)
            #expect(cold.graph(metric, day: latest) != nil)
            let months = cold.history.yearMonths(for: metric, year: 2026)
            #expect(months[9].mean == (metric == .sleep ? 412 : day.value(for: metric)))
            #expect(months[9].count == 1)
        }
        #expect(NativePage.of("/people/asha/signals/steps?source=watch", person: "asha")
                == .signalDetail("steps", sourceId: "watch", producerId: nil))
        #expect(cold.graph(.steps, day: "2026-10-07") == nil)
        #expect(warm.first { $0.lastPathComponent == "heart_rate" }?.query() == "from=2026-10-06&grain=15m&to=2026-10-06")
        #expect(warm.first { $0.lastPathComponent == "sleep" }?.query() == "from=2026-10-06&to=2026-10-06")

        // Mount real views offscreen so an accidental fetch in a SwiftUI
        // appearance task is observable, as well as one in navigation itself.
        let screens: [AnyView] = [
            AnyView(TodayScreen(shell: shell)), AnyView(BrowseScreen(shell: shell, health: nil)),
            AnyView(MedicinesView(shell: shell)), AnyView(VitalsView(shell: shell)),
            AnyView(VitalView(shell: shell, screen: Screen(), opened: "tst-weight")), AnyView(DocumentsView(shell: shell)),
            AnyView(ThreadView(shell: cold, screen: Screen(), id: "thr-a1")),
            AnyView(RecordListView(shell: shell, kind: "condition")),
            AnyView(SignalsScreen(shell: shell, health: nil)),
            AnyView(TestView(shell: cold, screen: Screen(), id: "tst-tsh")),
            AnyView(BriefView(shell: cold, screen: Screen(), id: "brief-a1")),
            AnyView(RowView(shell: cold, screen: Screen(), kind: "result", id: "res-a5"))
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
        let entry = try JSONDecoder().decode(Entry.self, from: Data(#"{"id":"b","seq":1,"kind":"brief","text":"","createdAt":"","updatedAt":""}"#.utf8))
        shell.chat.take(.update(revision: 1, entries: [entry], turns: [], chat: nil))
        #expect(await paths() == ["briefs"])
        shell.chat.take(.documents)
        #expect(await paths() == ["documents", "overview"])
        shell.healthDidSync()
        #expect(await paths() == ["active_energy", "device-data", "health-history", "heart_rate", "sleep", "steps", "vitals"])
    }

    @Test func searchReadsTheWholeListAndMergesByNativeDestination() async throws {
        defer { clean() }
        StandInDoor.register(host: host) { request in
            let url = request.url!
            if url.lastPathComponent == "medicine_use" {
                if url.query() == nil {
                    return (200, #"{"groups":[{"id":"first","type":"row","rows":[{"kind":"medicine_use","id":"old","name":"Fictional","removed":true}]}],"next":"more"}"#)
                }
                return (200, #"{"groups":[{"id":"last","type":"row","rows":[{"kind":"medicine_use","id":"new","name":"Fictional","directions":"After lunch"}]}],"next":null}"#)
            }
            return Self.answer(url)
        }
        let live = shell()
        await live.start()
        await live.syncTask?.value
        let cold = shell()
        await cold.hydrate()
        #expect(cold.localSearch("fIctIoNaL").filter { $0.kind == "medicine_use" }.map(\.id) == ["new"])
        #expect(cold.localSearch("LUNCH").first?.id == "new")
        #expect(cold.localSearch("autumn").first?.id == "brief-a1")
        #expect(cold.localSearch("lab report").contains { $0.id == "doc-asha-aug" })
        let other = Door.SearchItem(id: "extra", kind: "medicine_use", title: "Other", subtitle: nil,
                                    path: "/people/asha/record/medicine_use?open=extra")
        let same = Door.SearchItem(id: "res-a5", kind: "lab_result", title: "TSH", subtitle: nil,
                                   path: "/people/asha/tests/tst-tsh?open=res-a5")
        let hits = cold.localSearch("4.6", merging: [same, other, other])
        #expect(hits.filter { $0.id == "res-a5" }.count == 1)
        #expect(hits.filter { $0 == other }.count == 1)
        let removed = Data(#"{"documents":[]}"#.utf8)
        #expect(await store.save(removed, for: .documents))
        let next = shell()
        await next.hydrate()
        #expect(!next.localSearch("Sunrise").contains { $0.kind == "document" })
    }

    @Test func reorderKeepsHiddenCardsAndAdoptsTheMacOrderOnConflict() async throws {
        defer { clean() }
        let home = try JSONDecoder().decode(HomeLayoutState.self, from: Data(Self.fixture("home-layout").utf8))
        let blocks = home.layout.blocks
        let reordered = home.layout.reordering([blocks[4], blocks[0], blocks[1]])
        #expect(reordered.blocks == [blocks[4], blocks[0], blocks[2], blocks[3], blocks[1]])
        StandInDoor.register(host: host) { request in
            struct Save: Decodable { let layout: HomeLayout; let baseRevision: Int; let requestId: String }
            #expect(request.httpMethod == "PUT")
            #expect(request.url?.path() == "/api/people/asha/home-layout")
            let body = StandInDoor.body(of: request).flatMap { try? JSONDecoder().decode(Save.self, from: $0) }
            #expect(body?.baseRevision == home.revision)
            #expect(body?.requestId.isEmpty == false)
            #expect(body?.layout == reordered)
            return (409, #"{"latest":{"revision":3,"layout":{"v":1,"blocks":[{"kind":"needs"}]},"isDefault":false,"canUndo":true}}"#)
        }
        let live = shell()
        await live.adopt(home)
        live.saveHome(reordered, baseRevision: home.revision)
        #expect(live.pendingLayout == reordered)
        let deadline = ContinuousClock.now + .seconds(2)
        while live.homeBusy && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        #expect(live.pendingLayout == nil)
        #expect(live.homeNotice != nil)
        live.clearFocusNotice()
        #expect(live.homeNotice == nil)
        #expect(live.home?.revision == 3)
        let cold = shell()
        await cold.hydrate()
        #expect(cold.home?.layout.blocks == [HomeBlock(kind: "needs")])
    }

    @Test func failedFocusSaveDropsPendingLayoutAndOfflineChangesDoNotStart() async throws {
        defer { clean() }
        let live = shell()
        let home = try JSONDecoder().decode(HomeLayoutState.self, from: Data(Self.fixture("home-layout").utf8))
        await live.adopt(home)
        StandInDoor.register(host: host) { _ in (500, "{}") }
        var wide = home.layout
        wide.blocks[4].size = "wide"
        live.saveHome(wide, baseRevision: home.revision)
        let deadline = ContinuousClock.now + .seconds(2)
        while live.homeBusy && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        #expect(live.pendingLayout == nil)
        #expect(live.home?.layout == home.layout.withOneSignalsCard)
        #expect(live.homeNotice != nil && live.homeNoticeFor == nil)
        live.lost()
        live.saveHome(wide, baseRevision: home.revision)
        #expect(!live.homeBusy && live.pendingLayout == nil)
    }

    @Test func disconnectWhileWarmingSignalsStopsTheQueue() async {
        defer { clean() }
        let calls = Mutex(0)
        let keys = ["spo2", "hrv_sdnn", "respiratory_rate", "vo2_max", "exercise_minutes"]
        let metrics = keys.map {
            #"{"key":"\#($0)","kind":"summary","supports15m":false,"latest":{"date":"2026-10-06","value":42}}"#
        }.joined(separator: ",")
        StandInDoor.register(host: host) { request in
            let url = request.url!
            if url.lastPathComponent == "device-data" {
                return (200, #"{"today":"2026-10-06","reportingZone":"UTC","sources":[],"metrics":[\#(metrics)],"recentWorkouts":[]}"#)
            }
            if keys.contains(url.lastPathComponent) {
                calls.withLock { $0 += 1 }
                return (503, "{}")
            }
            return Self.answer(url)
        }
        let live = shell()
        await live.start()
        await live.syncTask?.value
        #expect(live.away)
        #expect((1...4).contains(calls.withLock { $0 }))
        live.end()
    }

    @Test func firstSyncSavesWorkoutsAndBloodOxygenBeyondTheirPreviews() async throws {
        defer { clean() }
        let calls = Mutex<[URL]>([])
        let run = #"{"id":"run","startedAt":"2025-11-02T07:00:00Z","endedAt":"2025-11-02T07:20:00Z","tzOffsetMin":0,"sourceId":"s","producer":"Watch","producerId":"w","activity":"running","activeMin":20}"#
        StandInDoor.register(host: host) { request in
            let url = request.url!
            calls.withLock { $0.append(url) }
            switch url.lastPathComponent {
            case "device-data":
                return (200, #"""
                {"reportingZone":"UTC","today":"2026-10-06","sources":[],"metrics":[
                  {"key":"spo2","kind":"summary","supports15m":false,"latest":{"date":"2026-09-08","value":97}},
                  {"key":"weight","kind":"reading","supports15m":false,"latest":{"date":"2026-10-02","value":65}},
                  {"key":"blood_pressure","kind":"reading","supports15m":false},
                  {"key":"steps","kind":"summary","supports15m":true,"latest":{"date":"2026-10-06","value":23}}
                ],"recentWorkouts":[\#(run)]}
                """#)
            case "weight": return (500, "{}")
            case "workout" where url.query() == "year=2025":
                return (200, #"{"metric":"workout","kind":"workout","reportingZone":"UTC","items":[\#(run)],"monthly":[{"month":"2025-11","count":1,"sum":20}]}"#)
            case "spo2" where url.query() == "year=2026":
                return (200, #"{"metric":"spo2","kind":"summary","reportingZone":"UTC","items":[],"monthly":[{"month":"2026-09","count":2,"mean":96}]}"#)
            case "spo2" where url.query() == "from=2026-09-02&grain=day&to=2026-09-08":
                return (200, #"{"metric":"spo2","kind":"summary","reportingZone":"UTC","grain":"day","items":[{"date":"2026-09-04","sourceId":"s","startedAt":"2026-09-04","endedAt":"2026-09-05","tzOffsetMin":0,"mean":95}]}"#)
            default: return Self.answer(url)
            }
        }
        let live = shell()
        await live.start()
        await live.syncTask?.value
        let urls = calls.withLock { urls in
            defer { urls.removeAll() }
            return urls
        }
        #expect(!urls.contains { $0.lastPathComponent == "blood_pressure" })
        #expect(urls.count { $0.lastPathComponent == "steps" } == 1)
        let cold = shell()
        await cold.hydrate()
        let recorded = WidgetCatalog.recordedMetrics(overview: cold.device?.overview, history: cold.history)
        #expect(recorded == ["sleep", "steps", "resting_heart_rate", "active_energy", "weight", "spo2", "workout"])
        let offered = WidgetCatalog().metrics(recorded: recorded)
        #expect(Set(offered.prefix(6).map(\.id)) == recorded.subtracting(["sleep"]))
        #expect(cold.device?.focus.sample("workout") == nil)
        #expect(cold.device?.focus.sample("workout", preview: true)?.label == "20m · Running")
        let workouts = try await cold.signalDetail(metric: "workout", query: ["year": "2025"])
        #expect(workouts.monthly.first?.sum == 20)
        #expect(workouts.workouts.first?.id == "run")
        let oxygen = try await cold.signalDetail(metric: "spo2", query: [
            "from": "2026-09-02", "to": "2026-09-08", "grain": "day"
        ])
        #expect(oxygen.buckets.first?.mean == 95)
        let year = try await cold.signalDetail(metric: "spo2", query: ["year": "2026"])
        #expect(year.monthly.first?.mean == 96)
        #expect(calls.withLock { $0.isEmpty })
    }

    @Test func recordedSignalsOpenFromTheOverviewWithoutAFirstVisitOrNetwork() async throws {
        defer { clean() }
        let calls = Mutex(0)
        StandInDoor.register(host: host) { _ in
            calls.withLock { $0 += 1 }
            return (503, "{}")
        }
        let data = Data(#"""
        {"reportingZone":"UTC","today":"2026-12-15","sources":[],"metrics":[
          {"key":"exercise_minutes","kind":"summary","supports15m":false,"latest":{"date":"2026-12-15","value":28},
           "days":[{"date":"2026-12-14","value":12},{"date":"2026-12-15","value":28}]},
          {"key":"blood_pressure","kind":"reading","supports15m":false,"latest":{"date":"2026-12-15","observedAt":"2026-12-15T09:00:00Z","value":121,"value2":78}},
          {"key":"weight","kind":"reading","supports15m":false,"latest":{"date":"2026-12-14","value":65.2}}
        ],"recentWorkouts":[{"id":"run","startedAt":"2026-12-14T07:00:00Z","endedAt":"2026-12-14T07:20:00Z",
          "tzOffsetMin":0,"sourceId":"s","producer":"Watch","producerId":"w","activity":"running","activeMin":20}]}
        """#.utf8)
        #expect(await store.save(data, for: .device))
        let cold = shell()
        await cold.hydrate()
        let overview = try #require(cold.device?.overview)
        for key in ["exercise_minutes", "blood_pressure", "weight", "workout"] {
            let path = Navigator.signalPath("asha", metric: key)
            let page = try #require(NativePage.of(path, person: "asha"))
            #expect(page == .signalDetail(key, sourceId: nil, producerId: nil))
            #expect(!page.usesReachPill)
            let query = key == "exercise_minutes"
                ? ["from": "2026-12-09", "to": "2026-12-15", "grain": "day"] : ["year": "2026"]
            let detail = try await cold.signalDetail(metric: key, query: query)
            switch key {
            case "exercise_minutes": #expect(detail.buckets.compactMap(\.sum) == [12, 28])
            case "blood_pressure":
                #expect(detail.readings.first?.value == 121)
                #expect(detail.readings.first?.value2 == 78)
            case "weight": #expect(detail.readings.first?.value == 65.2)
            default: #expect(detail.workouts.first?.activeMin == 20)
            }
            #expect(overview.preview(metric: key, query: ["year": "2025"]) == nil)
            #expect(overview.preview(metric: key, query: ["year": "2026", "producer": "other"]) == nil)
        }
        #expect(calls.withLock { $0 } == 0)
    }

    @Test func shortSearchTermsMatchOnlyIndividualSignals() {
        let heart = BrowseScreen.matchingSignals(for: "he", recorded: ["heart_rate", "steps"]).map(\.metricKey)
        #expect(heart.contains("heart_rate"))
        #expect(!heart.contains("steps"))
        let alerts = BrowseScreen.matchingSignals(for: "al", recorded: ["high_heart_rate_alert", "sleep"]).map(\.metricKey)
        #expect(alerts.contains("high_heart_rate_alert"))
        #expect(!alerts.contains("sleep"))
        #expect(!alerts.contains("low_heart_rate_alert"))
    }

    @Test func localHitsStayWithThePersonWhenTheirIDContainsURLDelimiters() throws {
        defer { clean() }
        let person = Door.Person(id: "asha #1?", name: "Asha Fictional")
        let paired = Pairing(origin: pairing.origin, app: pairing.app, person: person, mac: pairing.mac, folder: pairing.folder)
        let shell = shell(paired: paired)
        shell.pages[.medicines] = try OfflinePage.medicines.decode(Data(Self.fixture("record-medicine_use").utf8), at: .now)
        let hit = try #require(shell.localSearch("Metformin").first)
        #expect(hit.path.hasPrefix("/people/asha%20%231%3F/"))
        #expect(NativePage.of(hit.path, person: person.id) == .row(kind: "medicine_use", id: "med-a1"))
        #expect(NativePage.of(hit.path, person: "asha") == nil)
    }

    private struct DetailProbe: View {
        @Environment(\.detailProblem) var problem
        @Environment(\.refresh) var refresh
        let report: (String?, RefreshAction?) -> Void

        var body: some View {
            // SwiftUI can throttle task(id:) when both failures and the disconnect
            // arrive in one frame. Observe each new value as its own probe.
            Color.clear.onAppear { report(problem, refresh) }.id(problem)
        }
    }

    @Test func unchangedCatalogRetriesDetailsAndHidesErrorsDuringRetryAndOffline() async throws {
        defer { clean() }
        let shell = shell()
        StandInDoor.register(host: host, etag: #"W/"catalog""#) { Self.answer($0.url!) }
        await shell.start()
        await shell.syncTask?.value
        let revision = try #require(shell.pages[.labs]?.revision)
        let attempts = Mutex(0)
        let held = Mutex<(@Sendable (Int, String) -> Void)?>(nil)
        StandInDoor.registerAsync(host: host) { request, reply in
            if request.url?.lastPathComponent == "lab-results" {
                #expect(request.value(forHTTPHeaderField: "If-None-Match") == #"W/"catalog""#)
                reply(304, "")
            } else if attempts.withLock({ $0 += 1; return $0 }) == 1 {
                reply(500, #"{"error":"First failure"}"#)
            } else {
                held.withLock { $0 = reply }
            }
        }
        var problem: String?
        var refresh: RefreshAction?
        let view = DetailRead(shell: shell, page: .labs, load: { shell async throws(Door.Problem) in
            try await shell.read("record/test/tst-tsh")
        }) { (_: RecordDetail?) in
            DetailProbe { problem = $0; refresh = $1 }
        }
        .modifier(DetailRefresh(shell: shell, page: .labs))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.isHidden = false
        defer { window.isHidden = true }

        func waitForUpdate(at source: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
            for _ in 0..<2_000 {
                if ready() { return }
                try await Task.sleep(for: .milliseconds(5))
            }
            try #require(ready(), sourceLocation: source)
        }
        try await waitForUpdate { problem != nil }
        let pull = try #require(refresh)
        await pull()
        try await waitForUpdate { held.withLock { $0 != nil } && problem == nil }
        #expect(shell.pages[.labs]?.revision == revision)
        let reply = try #require(held.withLock { $0 })
        reply(500, #"{"error":"Second failure"}"#)
        try await waitForUpdate { problem != nil }
        shell.lost()
        try await waitForUpdate { problem == nil }
        #expect(attempts.withLock { $0 } == 2)
    }

    @Test func coldGraphsOpenOnEachSignalsLatestRecordedDay() async throws {
        defer { clean() }
        StandInDoor.register(host: host) { request in
            let url = request.url!
            if url.lastPathComponent == "health-history" {
                return (200, #"""
                {"to":"2026-10-06","reportingZone":"UTC","days":[
                  {"date":"2026-10-05","activeEnergyKcal":23,"workouts":[]},
                  {"date":"2026-10-06","steps":23,"workouts":[]}]}
                """#)
            }
            let (status, body) = Self.answer(url)
            if url.lastPathComponent == "active_energy", url.query()?.contains("from=2026-10-05") == true {
                return (status, body.replacingOccurrences(of: "2026-10-06", with: "2026-10-05"))
            }
            return (status, body)
        }
        let live = shell()
        await live.start()
        await live.syncTask?.value

        let cold = shell()
        await cold.hydrate()
        let energyDay = cold.history.latestDay(for: .activeEnergy)
        #expect(energyDay == "2026-10-05")
        #expect(cold.graph(.activeEnergy, day: energyDay)?.hourlyActiveEnergy[1].value == 23)
        #expect(cold.graph(.steps, day: "2026-10-06")?.hourlySteps[1].value == 23)
    }

    @Test func syncDuringHistoryWarmsGraphsForTheNewReportingDay() async throws {
        defer { clean() }
        let shell = shell()
        let held = Mutex<(@Sendable (Int, String) -> Void)?>(nil)
        let reads = Mutex(0)
        StandInDoor.registerAsync(host: host) { request, reply in
            let url = request.url!
            let (status, body) = Self.answer(url)
            let history = url.lastPathComponent == "health-history"
            if history, reads.withLock({ $0 += 1; return $0 }) == 1 {
                held.withLock { $0 = reply }
            } else if history || url.query()?.contains("from=2026-10-07") == true {
                reply(status, body.replacingOccurrences(of: "2026-10-06", with: "2026-10-07"))
            } else {
                reply(status, body)
            }
        }
        await shell.start()
        for _ in 0..<200 where held.withLock({ $0 == nil }) { try await Task.sleep(for: .milliseconds(5)) }
        let finish = try #require(held.withLock { $0 })
        shell.healthDidSync()
        finish(200, #"{"to":"2026-10-06","reportingZone":"UTC","days":[]}"#)
        await shell.syncTask?.value
        #expect(shell.history.todayLocalDate == "2026-10-07")
        for metric in HealthBentoMetric.allCases {
            #expect(shell.graph(metric, day: "2026-10-07") != nil)
        }
    }

    @Test func conditionalWalkReusesValidatedPagesButAlwaysChecksTheTail() async throws {
        defer { clean() }
        let queries = Mutex<[String]>([])
        let changed = Mutex(false)
        let tag = #"W/"first""#
        StandInDoor.register(host: host, etag: tag) { request in
            let url = request.url!
            guard url.lastPathComponent == "medicine_use" else { return Self.answer(url) }
            let conditional = request.value(forHTTPHeaderField: "If-None-Match") == tag
            let head = url.query() == nil
            queries.withLock { $0.append((head ? "head" : "tail") + (conditional ? "?" : "")) }
            let updated = changed.withLock { $0 }
            if conditional && (head || !updated) { return (304, "") }
            if head { return (200, #"{"groups":[],"next":"more"}"#) }
            let name = updated ? "Corrected" : "Original"
            return (200, #"{"groups":[{"id":"last","type":"row","rows":[{"kind":"medicine_use","id":"m","name":"\#(name)"}]}],"next":null}"#)
        }
        let live = shell()
        await live.start()
        await live.syncTask?.value
        let cold = shell()
        await cold.hydrate()
        let first = try #require(cold.pages[.medicines])
        #expect(first.payloads.map(\.tag) == [tag, tag])
        await cold.start()
        await cold.syncTask?.value
        #expect(cold.pages[.medicines]?.revision == first.revision)
        #expect((cold.savedAt[.medicines] ?? .distantPast) > first.at)
        changed.withLock { $0 = true }
        await cold.refreshPages([.medicines])
        #expect(cold.row("medicine_use", "m")?.name == "Corrected")
        #expect(cold.localSearch("Original").isEmpty)
        try FileManager.default.removeItem(at: store.file(.medicines))
        await cold.refreshPages([.medicines])
        #expect(queries.withLock { $0 } == ["head", "tail", "head?", "tail?", "head?", "tail?", "head", "tail"])
        let other = Pairing(origin: pairing.origin, app: "different", person: pairing.person, mac: "Mac", folder: pairing.folder)
        let isolated = OfflineStore(other, root: folder.appending(path: "Offline"))
        #expect(await isolated.load([.medicines]).isEmpty)
    }

    @Test func missingBodyDuringValidationRetriesWithoutTagAndQueryChangesNeverReuseIt() async throws {
        defer { clean() }
        let available = Mutex(true)
        let tags = Mutex<[String]>([])
        StandInDoor.register(host: host) { request in
            let tag = request.value(forHTTPHeaderField: "If-None-Match")
            tags.withLock { $0.append(tag ?? "none") }
            if tag != nil {
                available.withLock { $0 = false }
                return (304, "")
            }
            return (200, #"{"briefs":[]}"#)
        }
        let door = shell().door
        let old = Door.Payload(path: "/api/people/asha/briefs", query: ["include":"body"], tag: "saved",
                               data: Data(#"{"briefs":[]}"#.utf8))
        let answer = try await door.payload("briefs", for: "asha", query: old.query, previous: old,
                                            available: { available.withLock { $0 } })
        #expect(answer?.data == old.data)
        _ = try await door.payload("briefs", for: "asha", query: [:], previous: old)
        #expect(tags.withLock { $0 } == ["saved", "none", "none"])
    }

    @Test func openedSignalReusesOnlyItsOwnFilters() async throws {
        defer { clean() }
        StandInDoor.register(host: host) { _ in
            (200, #"{"metric":"steps","kind":"summary","grain":"15m","reportingZone":"UTC","items":[]}"#)
        }
        let live = shell()
        let query = ["from":"2026-10-06", "to":"2026-10-06", "grain":"15m", "sourceId":"a"]
        let read: @Sendable (Data) throws -> DeviceDetailPayload = { try JSONDecoder().decode(DeviceDetailPayload.self, from: $0) }
        let saved = try await store.opened(live.door, person: "asha", metric: "steps", query: query,
                                           online: true, graph: false, decode: read)
        let cold = shell()
        #expect(try await cold.openedSignal(metric: "steps", query: query, decode: read) == saved)
        for (key, value) in ["sourceId":"b", "producer":"other", "grain":"day", "from":"2026-10-05"] {
            var changed = query
            changed[key] = value
            let wrong = try? await cold.openedSignal(metric: "steps", query: changed, decode: read)
            #expect(wrong == nil)
        }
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

    @Test func olderUndoCannotReopenNewerTakenAndTodayTurnsOverOnce() async throws {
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
        #expect(shell.currentToday?.day == "2026-10-07")
        #expect(shell.currentToday?.doses == today.tomorrow?.doses)
        shell.clock = try Date("2026-10-07T22:00:00Z", strategy: .iso8601)
        #expect(shell.currentToday == nil)
        // An older Mac sends no tomorrow.
        var alone = today
        alone.tomorrow = nil
        await shell.loadToday { alone }
        shell.clock = try Date("2026-10-06T22:00:00Z", strategy: .iso8601)
        #expect(shell.currentToday == nil)
    }

    @Test func nothingIsWaitingOnlyOnceTodayIsReadAndDone() async throws {
        defer { clean() }
        let shell = shell()
        shell.clock = try Date("2026-10-06T10:00:00Z", strategy: .iso8601)
        let calm = Overview(person: "asha", needsYou: .init(documents: [], followUps: []), tiles: [], recent: [], openFollowUps: 0)
        shell.pages[.overview] = .init(value: calm, at: shell.clock)
        // Not read, a dose left, then all logged.
        #expect(!shell.nothingWaiting)
        shell.outdated = [:]
        let today = try JSONDecoder().decode(Today.self, from: Data(Self.fixture("today").utf8))
        shell.pages[.today] = .init(value: today, at: shell.clock)
        #expect(!shell.nothingWaiting)
        let logged = try #require(today.doses[0].logged)
        let done = today.doses.map { Today.Dose(at: $0.at, past: $0.past, medicine: $0.medicine, logged: logged) }
        shell.pages[.today] = .init(value: Today(day: today.day, zone: today.zone, doses: done, upcoming: true), at: shell.clock)
        #expect(shell.nothingWaiting)
        // A dose just undone, still waiting on this iPhone.
        try shell.outbox.add([UnsentLog(id: "undo", made: .init(pairing), medicine: today.doses[0].medicine.id, label: "Medicine",
                                   doseAt: "\(today.day)T\(today.doses[0].at)", state: .cleared, loggedAt: "2026-10-06T09:59:00.000Z")])
        #expect(!shell.nothingWaiting)
        try shell.outbox.discard("undo")
        #expect(shell.nothingWaiting)
        // Today couldn't be read again: what was read before is no all-clear.
        shell.pageProblems[.today] = "Rufi couldn't answer"
        #expect(!shell.nothingWaiting)
        shell.pageProblems[.today] = nil
        // A read already under way when a change comes doesn't cover it; the next one does.
        let all = Today(day: today.day, zone: today.zone, doses: done, upcoming: true)
        await shell.loadToday {
            shell.changed(.doses)
            return all
        }
        #expect(!shell.nothingWaiting)
        await shell.loadToday { all }
        #expect(shell.nothingWaiting)
        // A follow-up coming up was so on the day it was read.
        let next = try JSONDecoder().decode(RecordRow.self, from: Data(
            #"{"kind":"follow_up","id":"fu-1","title":"Repeat HbA1c","due":{"date":"2026-10-07"},"status":"open"}"#.utf8))
        shell.pages[.overview] = .init(value: Overview(person: "asha", needsYou: .init(documents: [],
            followUps: [.init(state: "coming_up", followUp: next)]), tiles: [], recent: [], openFollowUps: 1), at: shell.clock)
        #expect(shell.nothingWaiting)
        shell.pages[.today] = .init(value: Today(day: today.day, zone: today.zone, doses: done, upcoming: true,
                                                 tomorrow: .init(day: "2026-10-07", doses: [])), at: shell.clock)
        shell.clock = try Date("2026-10-07T10:00:00Z", strategy: .iso8601)
        #expect(shell.currentToday != nil)
        #expect(!shell.nothingWaiting)
        // Yesterday's schedule says nothing about today.
        shell.clock = try Date("2026-10-08T10:00:00Z", strategy: .iso8601)
        #expect(!shell.nothingWaiting)
    }

    @Test func aConnectionLostAfterASaveGivesNoAllClearUntilTodayIsReadAgain() async throws {
        defer { clean() }
        let empty = #"{"day":"2026-10-06","zone":"GMT","doses":[],"upcoming":false}"#
        let due = #"{"day":"2026-10-06","zone":"GMT","doses":[{"at":"09:00","past":true,"medicine":{"kind":"medicine_use","id":"med-new","name":"Vitamin D3","status":"current"}}],"upcoming":true}"#
        let calm = #"{"overview":{"person":"asha","needsYou":{"documents":[],"followUps":[]},"tiles":[],"recent":[],"openFollowUps":0}}"#
        let today = Mutex((200, empty))
        StandInDoor.register(host: host) { request in
            let url = request.url!
            switch url.lastPathComponent {
            case "today": return today.withLock { $0 }
            case "overview": return (200, calm)
            default: return Self.answer(url)
            }
        }
        let shell = shell()
        shell.clock = try Date("2026-10-06T10:00:00Z", strategy: .iso8601)
        // What was saved on this iPhone before says nothing until Rufi answers.
        #expect(await store.save(Data(empty.utf8), for: .today))
        #expect(await store.save(Data(calm.utf8), for: .overview))
        await shell.hydrate()
        #expect(shell.currentToday != nil && shell.overview != nil)
        #expect(!shell.nothingWaiting)
        await shell.start()
        await shell.syncTask?.value
        #expect(shell.nothingWaiting)

        // The chat says a medicine was saved; the connection goes before Today comes back.
        today.withLock { $0 = (503, "") }
        shell.changed(.saved)
        #expect(!shell.nothingWaiting)
        await shell.syncTask?.value
        for _ in 0..<200 where !shell.away { try await Task.sleep(for: .milliseconds(5)) }
        #expect(shell.away)
        #expect(shell.currentToday?.doses.isEmpty == true)
        #expect(!shell.nothingWaiting)

        // Back, the old pages still say nothing until they are read again: with the new dose due, then without it.
        today.withLock { $0 = (200, due) }
        await shell.check()
        #expect(!shell.away)
        await shell.syncTask?.value
        #expect(shell.currentToday?.doses.map(\.medicine.id) == ["med-new"])
        #expect(!shell.nothingWaiting)
        today.withLock { $0 = (200, empty) }
        shell.changed(.saved)
        await shell.syncTask?.value
        #expect(shell.nothingWaiting)

        // A connection lost on its own, with nothing known to have changed.
        shell.lost()
        #expect(!shell.nothingWaiting)
        await shell.check()
        await shell.syncTask?.value
        #expect(shell.nothingWaiting)
        shell.end()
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

    @Test func documentEventsBumpRevisionAndFixReconcilesKeptDocumentForOfflineReopen() throws {
        defer { clean() }
        let shell = shell()
        let before = shell.documentRevision
        shell.changed(.documents)
        #expect(shell.documentRevision == before + 1)

        let v1 = try JSONDecoder().decode(DraftItem.self, from: Data(#"""
        {"id":"item-1","version":1,"page":1,"status":"pending",
         "fields":{"test_name":"LDL","value_text":"98","unit":"mg/dL"},
         "original":{"test_name":"LDL","value_text":"98","unit":"mg/dL"},
         "unsure":["Smudged"],"quote":"LDL | 9[8?] | mg/dL","outOfDate":false}
        """#.utf8))
        let v2 = try JSONDecoder().decode(DraftItem.self, from: Data(#"""
        {"id":"item-1","version":2,"page":1,"status":"pending",
         "fields":{"test_name":"LDL","value_text":"93","unit":"mg/dL"},
         "original":{"test_name":"LDL","value_text":"98","unit":"mg/dL"},
         "unsure":["Smudged"],"quote":"LDL | 9[8?] | mg/dL","outOfDate":false}
        """#.utf8))
        let initial = DocumentRead(items: DocumentItems(pages: [], items: [v1], extracts: [], savedAs: []), reading: nil)
        shell.kept["documents/doc-1/items"] = KeptRead(answer: initial, at: .now)
        shell.reconcile(document: "doc-1", fixed: v2)
        let kept = try #require(shell.kept["documents/doc-1/items"] as? KeptRead<DocumentRead>)
        #expect(kept.answer.items.items.first?.fields.value_text == "93")
        #expect(kept.answer.items.items.first?.version == 2)
    }

    @Test func shellEffectiveDoseHistoryReflectsOfflineUndoAndReconnect() async throws {
        defer { clean() }
        let medicine = try JSONDecoder().decode(Rows.self, from: Data(
            #"[{"kind":"medicine_use","id":"med-a1","status":"current","times":["08:00"],"started":{"date":"2026-09-20","words":""}}]"#.utf8)).rows[0]
        let takenLogs = (0..<14).reversed().compactMap { offset -> String? in
            guard let day = Words.days(before: "2026-10-06", offset) else { return nil }
            return #"{"id":"t-\#(day)","medicine":{"kind":"medicine_use","id":"med-a1"},"doseAt":"\#(day)T08:00","state":"taken","loggedAt":"\#(day)T08:05:00Z","receivedAt":"\#(day)T08:05:00Z","by":"mac"}"#
        }
        let doses14 = try JSONDecoder().decode(Doses.self, from: Data(#"{"doses":[\#(takenLogs.joined(separator: ","))]}"#.utf8))
        let history14 = DoseHistory(day: "2026-10-06", doses: doses14)
        let today = Today(day: "2026-10-06", zone: "UTC", doses: [
            Today.Dose(at: "08:00", past: true, medicine: medicine, logged: nil)
        ], upcoming: true)
        #expect(await store.save(try JSONEncoder().encode(history14), for: .doses))
        #expect(await store.save(try JSONEncoder().encode(today), for: .today))

        let live = shell()
        defer { live.end() }
        await live.hydrate()
        #expect(DoseDay.of(medicine, try #require(live.effectiveDoseHistory)).count { $0.mark == .taken } == 14)

        // Offline Undo drops count from 14 to 13 while pending.
        let undo = UnsentLog(id: "undo-offline", made: .init(pairing), medicine: "med-a1", label: "Medicine",
                             doseAt: "2026-10-06T08:00", state: .cleared, loggedAt: "2026-10-06T09:00:00Z")
        try live.outbox.add([undo])
        let pendingDays = DoseDay.of(medicine, try #require(live.effectiveDoseHistory))
        #expect(pendingDays.last?.mark == .notLogged && pendingDays.count { $0.mark == .taken } == 13)

        // Reconnect: outbox delivers and stores acknowledgement.
        try await live.outbox.send(to: pairing) { _ in .stored }
        let ackedDays = DoseDay.of(medicine, try #require(live.effectiveDoseHistory))
        #expect(ackedDays.last?.mark == .notLogged && ackedDays.count { $0.mark == .taken } == 13)

        // Today saves first and retires the acknowledgement while Mac doses fails:
        // count must stay 13 (never revert to 14), including after an offline relaunch.
        await live.loadToday { today }
        #expect(live.outbox.stored.isEmpty)
        let afterRetire = DoseDay.of(medicine, try #require(live.effectiveDoseHistory))
        #expect(afterRetire.last?.mark == .notLogged && afterRetire.count { $0.mark == .taken } == 13)

        let dosesResponse = Mutex<(Int, String)>((503, ""))
        StandInDoor.register(host: host) { request in
            let url = request.url!
            if url.lastPathComponent == "doses" { return dosesResponse.withLock { $0 } }
            return Self.answer(url)
        }
        await live.check()
        await live.refreshPages([.doses])
        let afterFailedDoses = DoseDay.of(medicine, try #require(live.effectiveDoseHistory))
        #expect(afterFailedDoses.last?.mark == .notLogged && afterFailedDoses.count { $0.mark == .taken } == 13)

        // Offline relaunch reads the durable reconciled dose history.
        let cold = shell()
        await cold.hydrate()
        let reopenedDays = DoseDay.of(medicine, try #require(cold.effectiveDoseHistory))
        #expect(reopenedDays.last?.mark == .notLogged && reopenedDays.count { $0.mark == .taken } == 13)

        // Subsequent successful Mac doses refresh replaces the local copy (distinct receivedAt) and keeps count at 13.
        let serverUndo = #"{"id":"undo-offline","medicine":{"kind":"medicine_use","id":"med-a1"},"doseAt":"2026-10-06T08:00","state":"cleared","loggedAt":"2026-10-06T09:00:00Z","receivedAt":"2026-10-06T09:01:00Z","by":"app:app-1"}"#
        dosesResponse.withLock { $0 = (200, #"{"doses":[\#((takenLogs + [serverUndo]).joined(separator: ","))]}"#) }
        await live.refreshPages([.doses])
        let syncedHistory = try #require(live.effectiveDoseHistory)
        let syncedDays = DoseDay.of(medicine, syncedHistory)
        #expect(syncedDays.last?.mark == .notLogged && syncedDays.count { $0.mark == .taken } == 13)
        #expect(syncedHistory.doses.doses.first { $0.id == "undo-offline" }?.receivedAt == "2026-10-06T09:01:00Z")
    }

    @Test func failedDoseHistoryWriteKeepsUndoAcrossRepeatedTodaySavesUntilDurable() async throws {
        defer { clean() }
        let medicine = try JSONDecoder().decode(Rows.self, from: Data(
            #"[{"kind":"medicine_use","id":"med-a1","status":"current","times":["08:00"],"started":{"date":"2026-09-20","words":""}}]"#.utf8)).rows[0]
        let takenLogs = (0..<14).reversed().compactMap { offset -> String? in
            guard let day = Words.days(before: "2026-10-06", offset) else { return nil }
            return #"{"id":"t-\#(day)","medicine":{"kind":"medicine_use","id":"med-a1"},"doseAt":"\#(day)T08:00","state":"taken","loggedAt":"\#(day)T08:05:00Z","receivedAt":"\#(day)T08:05:00Z","by":"mac"}"#
        }
        let history14 = DoseHistory(day: "2026-10-06", doses: try JSONDecoder().decode(Doses.self, from: Data(#"{"doses":[\#(takenLogs.joined(separator: ","))]}"#.utf8)))
        let oldDosesData = try JSONEncoder().encode(history14)
        let today = Today(day: "2026-10-06", zone: "UTC", doses: [
            Today.Dose(at: "08:00", past: true, medicine: medicine, logged: nil)
        ], upcoming: true)
        #expect(await store.save(oldDosesData, for: .doses))
        #expect(await store.save(try JSONEncoder().encode(today), for: .today))

        let live = shell()
        defer { live.end() }
        await live.hydrate()
        let undo = UnsentLog(id: "undo-durable", made: .init(pairing), medicine: "med-a1", label: "Medicine",
                             doseAt: "2026-10-06T08:00", state: .cleared, loggedAt: "2026-10-06T09:00:00Z")
        try live.outbox.add([undo])
        try await live.outbox.send(to: pairing) { _ in .stored }

        // Block atomic replacement of the doses file with a directory.
        let dosesFile = store.file(.doses)
        try FileManager.default.removeItem(at: dosesFile)
        try FileManager.default.createDirectory(at: dosesFile, withIntermediateDirectories: false)

        // First Today save fails to persist doses: acknowledgement must stay on disk.
        await live.loadToday { today }
        #expect(Outbox(file: file).stored.map(\.id) == ["undo-durable"])
        #expect(DoseDay.of(medicine, try #require(live.effectiveDoseHistory)).count { $0.mark == .taken } == 13)

        // A second Today save while doses still cannot be written must STILL keep the acknowledgement.
        await live.loadToday { today }
        #expect(Outbox(file: file).stored.map(\.id) == ["undo-durable"])

        // Restore the old 14-dose file on disk and let Today save again on the same shell:
        // reconciled doses now persists durably and retires the acknowledgement.
        try FileManager.default.removeItem(at: dosesFile)
        try oldDosesData.write(to: dosesFile, options: .atomic)
        await live.loadToday { today }
        #expect(Outbox(file: file).stored.isEmpty)

        // Fresh offline shell before any history fetch must still read 13 taken and last day cleared.
        let cold = shell()
        await cold.hydrate()
        let reopenedDays = DoseDay.of(medicine, try #require(cold.effectiveDoseHistory))
        #expect(reopenedDays.last?.mark == .notLogged && reopenedDays.count { $0.mark == .taken } == 13)
    }

    @Test func dayZonesScheduleReportingMidnightWithExpiredToday() throws {
        defer { clean() }
        let shell = shell()
        // Expired Today in New York + history in Los Angeles.
        let expiredToday = Today(day: "2026-12-17", zone: "America/New_York", doses: [], upcoming: false)
        let laHistory = try JSONDecoder().decode(SyncedHistory.self, from: Data(#"""
        {"from":"2026-01-01","to":"2026-12-19","reportingZone":"America/Los_Angeles",
         "days":[{"date":"2026-12-19","steps":8400,"workouts":[]}]}
        """#.utf8)).history()
        shell.pages[.today] = .init(value: expiredToday, at: .now)
        shell.pages[.history] = .init(value: laHistory, at: .now)
        let zones = shell.dayZones
        #expect(zones.map(\.identifier).contains("America/New_York"))
        #expect(zones.map(\.identifier).contains("America/Los_Angeles"))
        // At 23:59 LA on 19 Dec (02:59 NY on 20 Dec), next midnight is 00:00 LA (08:00Z) even though Today expired.
        let beforeLA = try Date("2026-12-20T07:59:00Z", strategy: .iso8601)
        #expect(Shell.nextMidnight(after: beforeLA, in: zones) == (try Date("2026-12-20T08:00:00Z", strategy: .iso8601)))
    }
}
