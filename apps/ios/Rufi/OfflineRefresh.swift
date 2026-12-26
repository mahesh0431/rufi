import Foundation

extension Shell {
    var overview: Overview? { pages[.overview]?.value as? Overview }
    var today: Today? { pages[.today]?.value as? Today }
    var currentToday: Today? { today?.on(clock) }
    /// Today's schedule is read, and neither it nor Needs you has anything
    /// left, whatever Focus shows of them. Rufi out of reach, a page that may
    /// be out of date, a dose still to sync, a read that failed, or a
    /// follow-up last read on another day leaves it unsure.
    var nothingWaiting: Bool {
        guard !away, outdated.isEmpty,
              let today = currentToday, let overview, let read = pages[.overview]?.at,
              pageProblems[.today] == nil, pageProblems[.overview] == nil else { return false }
        let followUps = overview.needsYou.followUps
        return overview.needsYou.documents.isEmpty
            && followUps.allSatisfy { $0.state == "coming_up" }
            && ((followUps.isEmpty && overview.needsYou.visits?.isEmpty != false) || HealthDay.name(of: read, zone: today.zone) == today.day)
            && today.doses.allSatisfy {
            if case .logged = $0.shown(day: today.day, pairing: pairing, outbox: outbox).0 { true } else { false }
        }
    }
    var home: HomeLayoutState? {
        guard var home = pages[.home]?.value as? HomeLayoutState else { return nil }
        home.layout = home.layout.withOneSignalsCard
        return home
    }
    var history: HealthHistory { pages[.history]?.value as? HealthHistory ?? emptyHistory }
    var device: OfflinePage.Device? { pages[.device]?.value as? OfflinePage.Device }
    var doseHistory: DoseHistory? { pages[.doses]?.value as? DoseHistory }
    var effectiveDoseHistory: DoseHistory? {
        doseHistory?.applying(pending: outbox.logs, stored: outbox.stored, pairing: pairing)
    }
    var documents: [DocumentSummary]? { (pages[.documents]?.value as? DocumentList)?.documents }
    var vitals: [Vitals.Vital]? { (pages[.vitals]?.value as? Vitals)?.vitals }
    var threads: [ThreadSummary]? { (pages[.threads]?.value as? ThreadList)?.threads }
    var documentCount: Int? { documents?.count }
    var briefCount: Int? { (pages[.briefs]?.value as? BriefList)?.briefs.count }
    var counts: Door.Counts? {
        overview.map { overview in
            Door.Counts(tiles: overview.tiles.map { .init(kind: $0.kind, count: $0.count) },
                        openFollowUps: overview.openFollowUps)
        }
    }

    func hydrate(_ requested: Set<OfflinePage> = Set(OfflinePage.allCases)) async {
        guard !ended, protectedDataAvailable() else { return }
        let missing = requested.subtracting(pages.keys)
        guard !missing.isEmpty else { return }
        let saved = await offline.load(missing)
        guard !ended else { return }
        pages.merge(saved) { live, _ in live }
        savedAt.merge(saved.mapValues(\.at)) { live, _ in live }
        widgets?.publish(self)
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
        schedule([.history, .device, .vitals])
    }

    /// What is shown of these pages may no longer be so, until they are read again.
    func outdate(_ pages: Set<OfflinePage>) {
        for page in pages { outdated[page] = UUID() }
    }

    func changed(_ change: ChatModel.Change) {
        guard !ended else { return }
        switch change {
        case .saved:
            outdate([.today, .overview])
            recordRevision += 1
            refresh()
            schedule(OfflinePage.clinical.union([.overview, .today]))
        case .documents:
            outdate([.overview])
            documentRevision += 1
            schedule([.documents, .overview])
        case .doses:
            outdate([.today])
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
                // A second history read may roll over to a different reporting day.
                if waitingPages.contains(.history) {
                    waitingPages.formUnion(HealthBentoMetric.allCases.map(\.graphPage))
                }
                let refreshingDevice = waitingPages.contains(.device)
                await wave(OfflinePage.priority)
                await wave(OfflinePage.allCases.filter { !OfflinePage.priority.contains($0) },
                           signals: refreshingDevice ? device?.overview : nil)
            }
        }
    }

    func refreshPages(_ pages: Set<OfflinePage> = Set(OfflinePage.allCases)) async {
        if away || !compatible { await check() }
        else { schedule(pages) }
        await syncTask?.value
    }

    private func wave(_ order: [OfflinePage], signals: DeviceOverviewPayload? = nil) async {
        await withTaskGroup(of: Void.self) { group in
            var active = 0
            for page in order where waitingPages.contains(page) {
                if active == 4 { await group.next() } else { active += 1 }
                guard !ended, !away, compatible else { return }
                waitingPages.remove(page)
                group.addTask { await self.update(page) }
            }
            guard let signals else { return }
            let core = HealthBentoMetric.allCases.map(\.deviceMetricKey)
            for metric in signals.recordedKeys.subtracting(core) {
                for query in signals.initialQueries(metric) {
                    if active == 4 { await group.next() } else { active += 1 }
                    guard !ended, !away, compatible, !Task.isCancelled else { return }
                    group.addTask { await self.warmSignal(metric, query: query) }
                }
            }
        }
    }

    private func warmSignal(_ metric: String, query: [String: String]) async {
        do {
            _ = try await offline.opened(door, person: pairing.person.id, metric: metric,
                                         query: query, online: true, graph: false, initial: true, allowCachedFallback: false) {
                try JSONDecoder().decode(DeviceDetailPayload.self, from: $0)
            }
        } catch Door.Problem.unreachable {
            if !Task.isCancelled { lost() }
        } catch Door.Problem.unpaired {
            if !ended { unpaired() }
        } catch {
            // Optional detail failures leave the saved page or overview preview available.
            return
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
            let dosesGen = dosesGeneration
            let known = outdated[page]
            if page.metric != nil, pages[.history] == nil { return }
            let (snapshot, data) = try await page.fetch(door, person: pairing.person.id,
                day: page.metric.map { history.latestDay(for: $0) } ?? today?.day,
                previous: pages[page], file: offline.file(page))
            guard !ended, !Task.isCancelled else { return }
            // A receipt during pagination invalidates the entire walk. Its
            // hint has already queued a new walk from the head.
            if OfflinePage.clinical.contains(page), revision != recordRevision { return }
            // A dose log written or reconciled while history was in flight means
            // this snapshot may be stale; re-queue instead of overwriting it.
            if page == .doses, dosesGen != dosesGeneration {
                schedule([.doses])
                return
            }
            if let layout = snapshot.value as? HomeLayoutState, layout.revision < (home?.revision ?? 0) { return }
            await install(snapshot, data, for: page, known: known)
        } catch {
            guard !ended, !Task.isCancelled else { return }
            let problem = error as? Door.Problem ?? .mismatch
            if problem == .unpaired { unpaired(); return }
            if problem == .unreachable { lost(); return }
            pageProblems[page] = problem.shown
        }
    }

    /// `known` is what `outdated` said of the page when its read began.
    @discardableResult
    private func install(_ snapshot: OfflinePage.Snapshot, _ data: Data?, for page: OfflinePage, known: UUID? = nil) async -> Bool {
        if pages[page]?.revision != snapshot.revision,
           OfflinePage.clinical.contains(page) || page == .documents {
            searchRevision += 1
        }
        pages[page] = snapshot
        pageProblems[page] = nil
        if outdated[page] == known { outdated[page] = nil }
        if WidgetSnapshotPublisher.pages.contains(page) { widgets?.publish(self) }
        let saved = await offline.save(data, for: page)
        guard !ended else { return false }
        if saved { savedAt[page] = snapshot.at }
        else {
            pages[page]?.payloads = []
            pageProblems[page] = "Couldn't save"
        }
        return saved
    }

    func adopt(_ next: HomeLayoutState) async {
        guard !ended, next.revision >= (home?.revision ?? 0), let data = try? JSONEncoder().encode(next) else { return }
        await install(.init(value: next, at: .now), data, for: .home)
    }

    /// Only a real request begun after these acknowledgements can cover
    /// them. Until its atomic replacement succeeds — and any cached dose
    /// history durably incorporates the retiring acknowledgements — the
    /// overlays stay durable.
    @discardableResult
    func loadToday(_ fetch: () async throws -> Today?) async rethrows -> Today? {
        let covered = outbox.acknowledgements(for: pairing)
        let known = outdated[.today]
        guard let answer = try await todayReads.read(fetch), !ended,
              let data = try? JSONEncoder().encode(answer) else { return today }
        guard await install(.init(value: answer, at: .now), data, for: .today, known: known) else {
            return today
        }
        guard !covered.isEmpty else { return today }
        let retiring = outbox.stored.filter {
            covered.contains($0.id) && $0.acknowledgedBy == pairing.app && $0.made.matches(pairing)
                && String($0.doseAt.prefix(10)) <= answer.day
        }
        if !retiring.isEmpty {
            if pages[.doses] == nil { await hydrate([.doses]) }
            if let history = doseHistory {
                let updated = history.applying(pending: [], stored: retiring, pairing: pairing)
                let durable = savedAt[.doses] != nil && savedAt[.doses] == pages[.doses]?.at
                if updated.doses != history.doses || !durable {
                    guard let dosesData = try? JSONEncoder().encode(updated) else { return today }
                    dosesGeneration += 1
                    guard await install(.init(value: updated, at: .now), dosesData, for: .doses) else {
                        return today
                    }
                }
            } else if FileManager.default.fileExists(atPath: offline.file(.doses).path(percentEncoded: false)) {
                return today
            }
        }
        outbox.retire(covered, through: answer.day)
        return today
    }
}

extension Shell {
    /// Today and tomorrow's doses for the widgets, while the Mac is being
    /// reached in the background anyway. Out of reach, the saved ones stay.
    /// A locked iPhone can't save them, and has tomorrow's doses already.
    func readTodayInBackground() async {
        guard !ended, protectedDataAvailable() else { return }
        await hydrate(WidgetSnapshotPublisher.pages)
        do {
            try await loadToday { try await door.read("today", for: pairing.person.id) }
        } catch {
            if error as? Door.Problem == .unpaired, !ended { unpaired() }
        }
    }
}

extension OfflinePage {
    /// Build and validate a whole replacement off the UI thread. A failed
    /// page never exposes a prefix or overwrites a previous complete list.
    @concurrent func fetch(_ door: Door, person: String, day: String?, previous: Snapshot?,
                           file: URL) async throws -> (Snapshot, Data?) {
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
        if self == .labs { query["include"] = "values" }
        if self == .briefs { query["include"] = "body" }
        if let metric, let day { query = metric.dayQuery(day) }

        let available: @Sendable () -> Bool = { FileManager.default.isReadableFile(atPath: file.path(percentEncoded: false)) }
        var payloads: [Door.Payload] = []
        var parts: [RecordPage] = []
        var changed = false
        while true {
            try Task.checkCancellation()
            let index = payloads.count
            let old = previous.flatMap { $0.payloads.indices.contains(index) ? $0.payloads[index] : nil }
            let response = try await door.payload(rawValue, for: person, query: query, previous: old, available: available)
            guard let accepted = response ?? old else { throw Door.Problem.mismatch }
            payloads.append(accepted)
            if response != nil { changed = true }
            guard rawValue.hasPrefix("record/") else { break }
            // A 304 for the head still requires checking every subsequent cursor.
            let part: RecordPage
            if response == nil, let previous { part = previous.parts[index] }
            else { part = try JSONDecoder().decode(RecordPage.self, from: accepted.data) }
            parts.append(part)
            guard let next = part.next else { break }
            query["after"] = next
        }
        if !changed, var previous {
            previous.at = .now
            return (previous, nil)
        }
        var snapshot = try parts.isEmpty ? decode(payloads[0].data, at: .now)
            : Snapshot(value: RecordPage(groups: parts.flatMap(\.groups), next: nil), at: .now, parts: parts)
        snapshot.payloads = payloads
        return (snapshot, try PropertyListEncoder().encode(payloads))
    }
}

extension Shell {
    func graph(_ metric: HealthBentoMetric, day: String) -> DayIntradayData? {
        guard let graph = pages[metric.graphPage]?.value as? DayGraph,
              graph.zone == history.zone, graph.detail.localDate == day else { return nil }
        return graph.detail
    }

    func signalDetail(metric: String, query: [String: String]) async throws(Door.Problem) -> DeviceDetailPayload {
        do {
            return try await openedSignal(metric: metric, query: query) {
                try JSONDecoder().decode(DeviceDetailPayload.self, from: $0)
            }
        } catch {
            if error == .unreachable, let preview = device?.overview.preview(metric: metric, query: query) {
                return preview
            }
            throw error
        }
    }

    func openedSignal<T: Sendable>(metric: String, query: [String: String], graph: Bool = false,
                                   decode: @Sendable (Data) throws -> T) async throws(Door.Problem) -> T {
        let online = compatible && !away
        do {
            let answer = try await offline.opened(door, person: pairing.person.id, metric: metric,
                                                  query: query, online: online, graph: graph,
                                                  initial: !graph && device?.overview.initialQueries(metric).contains(query) == true,
                                                  decode: decode)
            guard !ended else { throw Door.Problem.unpaired }
            return answer
        } catch {
            let reason = error as? Door.Problem ?? .mismatch
            if reason == .unpaired, !ended { unpaired() }
            if reason == .unreachable, online, !Task.isCancelled { lost() }
            throw reason
        }
    }
}

private extension DeviceOverviewPayload {
    func initialQueries(_ metric: String) -> [[String: String]] {
        SignalMetricDetailView.Start(metric: metric, overview: self).queries(today: today)
    }
}
