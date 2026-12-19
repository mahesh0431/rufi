import Foundation

extension Shell {
    var overview: Overview? { pages[.overview]?.value as? Overview }
    var today: Today? { pages[.today]?.value as? Today }
    var currentToday: Today? {
        guard let today, !today.isOver(at: clock) else { return nil }
        return today
    }
    var home: HomeLayoutState? { pages[.home]?.value as? HomeLayoutState }
    var history: HealthHistory { pages[.history]?.value as? HealthHistory ?? emptyHistory }
    var device: OfflinePage.Device? { pages[.device]?.value as? OfflinePage.Device }
    var doseHistory: DoseHistory? { pages[.doses]?.value as? DoseHistory }
    var documents: [DocumentSummary]? { (pages[.documents]?.value as? DocumentList)?.documents }
    var documentCount: Int? { documents?.count }
    var briefCount: Int? { (pages[.briefs]?.value as? BriefList)?.briefs.count }
    var counts: Door.Counts? {
        overview.map { overview in
            Door.Counts(tiles: overview.tiles.map { .init(kind: $0.kind, count: $0.count) },
                        openFollowUps: overview.openFollowUps)
        }
    }

    func hydrate() async {
        guard !ended, protectedDataAvailable() else { return }
        let missing = Set(OfflinePage.allCases).subtracting(pages.keys)
        guard !missing.isEmpty else { return }
        let saved = await offline.load(missing)
        guard !ended else { return }
        pages.merge(saved) { live, _ in live }
        savedAt.merge(saved.mapValues(\.at)) { live, _ in live }
    }

    func end() {
        ended = true
        syncTask?.cancel()
        queued.removeAll()
        savedAt.removeAll()
        pageProblems.removeAll()
        pages.removeAll()
        kept.removeAll()
        chat.end()
        offline.clear()
        outbox.endPairing()
    }

    func healthDidSync() {
        schedule([.history, .device])
    }

    func changed(_ change: ChatModel.Change) {
        guard !ended else { return }
        switch change {
        case .saved:
            recordRevision += 1
            refresh()
            schedule(OfflinePage.records.union([.overview, .today, .followUps]))
        case .documents: schedule([.documents, .overview])
        case .doses:
            refresh()
            schedule([.today, .doses])
        case .homeLayout: schedule([.home])
        case .brief: schedule([.briefs])
        case .reopened: schedule()
        }
    }

    /// Full reads join one another. A change during a read adds just its
    /// affected pages to the next pass. A page still waiting hasn't started
    /// its request yet, so it already covers the change.
    func schedule(_ requested: Set<OfflinePage> = Set(OfflinePage.allCases)) {
        guard !ended, compatible, !away else { return }
        if requested.count == OfflinePage.allCases.count, fullSync { return }
        if requested.count == OfflinePage.allCases.count { fullSync = true }
        queued.formUnion(requested.subtracting(waitingPages))
        guard syncTask == nil else { return }
        let run = syncGeneration
        syncTask = Task {
            defer {
                if syncGeneration == run {
                    syncTask = nil
                    fullSync = false
                    waitingPages.removeAll()
                }
            }
            while !queued.isEmpty, !ended, !away, compatible, syncGeneration == run {
                waitingPages = queued
                queued.removeAll()
                await wave(OfflinePage.priority)
                await wave(OfflinePage.allCases.filter { !OfflinePage.priority.contains($0) })
            }
        }
    }

    func refreshPages(_ pages: Set<OfflinePage> = Set(OfflinePage.allCases)) async {
        if away || !compatible { await check() }
        else { schedule(pages) }
        await syncTask?.value
    }

    private func wave(_ order: [OfflinePage]) async {
        await withTaskGroup(of: Void.self) { group in
            var active = 0
            for page in order where waitingPages.contains(page) {
                if active == 4 { await group.next() } else { active += 1 }
                guard !ended, !away, compatible else { return }
                waitingPages.remove(page)
                group.addTask { await self.update(page) }
            }
        }
    }

    private func update(_ page: OfflinePage) async {
        guard !ended, !Task.isCancelled else { return }
        do {
            if page == .today {
                try await loadToday { try await door.read("today", for: pairing.person.id) }
                return
            }
            if page == .doses, today?.day == nil { return }
            let revision = recordRevision
            let (snapshot, data) = try await page.fetch(door, person: pairing.person.id, day: today?.day)
            guard !ended, !Task.isCancelled else { return }
            // A receipt during pagination invalidates the entire walk. Its
            // hint has already queued a new walk from the head.
            if OfflinePage.records.contains(page), revision != recordRevision { return }
            if let layout = snapshot.value as? HomeLayoutState, layout.revision < (home?.revision ?? 0) { return }
            await install(snapshot, data, for: page)
        } catch {
            guard !ended, !Task.isCancelled else { return }
            let problem = error as? Door.Problem ?? .mismatch
            if problem == .unpaired { unpaired(); return }
            if problem == .unreachable { lost(); return }
            pageProblems[page] = problem.shown
        }
    }

    @discardableResult
    private func install(_ snapshot: OfflinePage.Snapshot, _ data: Data, for page: OfflinePage) async -> Bool {
        pages[page] = snapshot
        pageProblems[page] = nil
        let saved = await offline.save(data, for: page)
        guard !ended else { return false }
        if saved { savedAt[page] = snapshot.at }
        else { pageProblems[page] = "Couldn't save" }
        return saved
    }

    func adopt(_ next: HomeLayoutState) async {
        guard !ended, next.revision >= (home?.revision ?? 0), let data = try? JSONEncoder().encode(next) else { return }
        await install(.init(value: next, at: .now), data, for: .home)
    }

    /// Only a real request begun after these acknowledgements can cover
    /// them. Until its atomic replacement succeeds the overlays stay durable.
    @discardableResult
    func loadToday(_ fetch: () async throws -> Today?) async rethrows -> Today? {
        let covered = outbox.acknowledgements(for: pairing)
        guard let answer = try await todayReads.read(fetch), !ended,
              let data = try? JSONEncoder().encode(answer) else { return today }
        if await install(.init(value: answer, at: .now), data, for: .today) {
            outbox.retire(covered, through: answer.day)
        }
        return today
    }
}

extension OfflinePage {
    /// Build and validate a whole replacement off the UI thread. A failed
    /// page never exposes a prefix or overwrites a previous complete list.
    @concurrent func fetch(_ door: Door, person: String, day: String?) async throws -> (Snapshot, Data) {
        if Self.records.contains(self), self != .labs {
            var groups: [RecordGroup] = []
            var query: [String: String] = [:]
            while true {
                try Task.checkCancellation()
                let page: RecordPage = try await door.read(rawValue, for: person, query: query)
                groups += page.groups
                guard let next = page.next else { break }
                query["after"] = next
            }
            let complete = RecordPage(groups: groups, next: nil)
            return (.init(value: complete, at: .now), try JSONEncoder().encode(complete))
        }
        if self == .doses {
            guard let day, let from = Words.days(before: day, 13) else { throw Door.Problem.mismatch }
            let doses: Doses = try await door.read(rawValue, for: person, query: ["from": from, "to": day])
            let history = DoseHistory(day: day, doses: doses)
            return (.init(value: history, at: .now), try JSONEncoder().encode(history))
        }
        var query: [String: String] = [:]
        if self == .history {
            query["from"] = HealthDates.localDate(of: Date.now.addingTimeInterval(-370 * 86400), in: .current)
        }
        let data = try await door.bytes(rawValue, for: person, query: query)
        return (try decode(data, at: .now), data)
    }
}
