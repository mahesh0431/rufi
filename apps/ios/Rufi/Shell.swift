import QuickLook
import SwiftUI
import UIKit

/// The app's navigation shell across four persistent warm tabs (`Focus`, `Rufi`, `My Health`, `Settings`),
/// reachability state, outbox logging, document scanning/upload, and Quick Look previews.
@Observable
final class Shell {
    /// Whether Rufi can be reached: a pill over the box says when it can't,
    /// and "Connected" for a moment when it can again.
    enum Reach: Equatable {
        case reachable, away, back
    }

    let pairing: Pairing
    /// Dose logs not on the Mac yet: Today's and the reminders'.
    let outbox: Outbox
    let widgets: WidgetSnapshotPublisher?
    /// Sends the dose logs waiting, then brings the reminders in line.
    let refresh: () -> Void
    let door: Door
    let theme: Theme
    /// Provider sign-in status, shared by Chat and This iPhone.
    let providers: ProviderStatusStore
    /// The person's chat: its transcript, stream and box.
    let chat: ChatModel
    let unpaired: () -> Void

    /// Why Rufi can't open (for example, an older Mac speaking another API version).
    private(set) var problem: String?
    /// Whether `GET /api/me` has confirmed a matching API version on the Mac.
    private(set) var compatible = false
    /// The home indicator's area under the pages.
    var indicator: CGFloat = 0
    /// The status bar / Dynamic Island safe area above the pages.
    var topInset: CGFloat = 0
    /// Whether the chat composer or question answer field currently has keyboard focus.
    var composerFocused = false
    private(set) var reach = Reach.reachable {
        didSet { chat.away = away }
    }
    var away: Bool { reach == .away }
    /// Messages sent while Rufi couldn't be reached.
    let pending: Pending
    /// Counts the runs of asking again, after a wait that grows, while Rufi
    /// can't be reached: only the latest run goes on.
    private var tries = 0
    /// Whether a `GET /api/me` check is currently in flight.
    private(set) var checking = false
    /// Another check was requested while one was already in flight.
    @ObservationIgnored private var recheck = false
    /// Whether the app's scene is active; live chat only runs while active.
    @ObservationIgnored private var isActive = true
    /// Persistent four-tab navigator.
    private(set) var navigator: Navigator
    /// Increments when tapping an already-active tab while at its root, so each screen can return to its newest content.
    private(set) var rootReselections: [Tab: Int] = [:]
    /// Presents the Settings recovery sheet when connection/mismatch errors replace the tab shell.
    var profileSheetOpen = false
    let offline: OfflineStore
    let protectedDataAvailable: () -> Bool
    let emptyHistory = HealthHistory.empty()
    var pages: [OfflinePage: OfflinePage.Snapshot] = [:]
    var savedAt: [OfflinePage: Date] = [:]
    var pageProblems: [OfflinePage: String] = [:]
    /// Today and Needs you while what is shown of them may be out of date: at
    /// launch, after a change, and once Rufi couldn't be reached. Only a read
    /// begun after the latest of these takes a page out.
    var outdated: [OfflinePage: UUID] = [.today: UUID(), .overview: UUID()]
    var syncTask: Task<Void, Never>?
    var clock = Date.now
    /// The dose last tapped on a widget here or on the Home Screen, for a moment.
    private(set) var heldDose: HeldDose?
    @ObservationIgnored var ended = false
    @ObservationIgnored var queued: Set<OfflinePage> = []
    @ObservationIgnored var waitingPages: Set<OfflinePage> = []
    @ObservationIgnored var fullSync = false
    @ObservationIgnored var syncGeneration = 0
    var recordRevision = 0
    var documentRevision = 0
    var searchRevision = 0
    @ObservationIgnored var dosesGeneration = 0
    @ObservationIgnored private var inactiveAt: Date?
    private(set) var homeBusy = false
    private(set) var pendingLayout: HomeLayout?
    private(set) var homeNotice: String?
    private(set) var homeNoticeFor: String?
    /// Goes up when the pages drawn here should read again: Rufi is back.
    private(set) var fresh = 0
    /// The last read of each page drawn here, by its route, while Rufi is
    /// open: shown at once when the page opens again, and while Rufi can't
    /// be reached. Only in memory.
    @ObservationIgnored var kept: [String: any Sendable] = [:]
    /// Today's reads, which may overlap: only the newest answer is applied.
    @ObservationIgnored let todayReads = NewestRead()

    /// Whether documents can be added right now across every entry point.
    var canAddDocuments: Bool {
        !away && chat.loaded && !chat.readOnly && !adding
    }

    /// The document scanner camera is up.
    var scanning = false
    /// The still photo camera is up.
    var photographing = false
    /// The document the next photo or scan is a better one of.
    @ObservationIgnored private var replacing: Chip?
    /// Files from `+` are being added.
    private(set) var adding = false
    /// Why files couldn't be added, in one line.
    var addProblem: String?

    /// The copies of the original Quick Look shows, and the one on screen;
    /// closing it deletes them.
    private(set) var originals: [URL] = []
    var original: URL? {
        didSet {
            if original == nil, !originals.isEmpty {
                Originals.shown.delete(originals)
                originals = []
            }
        }
    }
    /// An original is being fetched.
    private(set) var fetching = false
    /// Fetched while Rufi was hidden: it shows once Rufi is active again.
    private var waiting = false
    /// Rufi is active on screen.
    private let seen: () -> Bool
    /// Why the original couldn't be shown, in one line.
    var originalProblem: String?

    init(pairing: Pairing, key: String, theme: Theme, pending: Pending, outbox: Outbox,
         widgets: WidgetSnapshotPublisher? = nil, cache: ChatCache? = .shared, offline: OfflineStore? = nil,
         protectedDataAvailable: @escaping () -> Bool = { UIApplication.shared.isProtectedDataAvailable },
         seen: @escaping () -> Bool,
         refresh: @escaping () -> Void, unpaired: @escaping () -> Void) {
        self.pairing = pairing
        self.offline = offline ?? OfflineStore(pairing)
        self.protectedDataAvailable = protectedDataAvailable
        self.outbox = outbox
        self.widgets = widgets
        self.refresh = refresh
        self.theme = theme
        self.pending = pending
        self.seen = seen
        self.door = Door(origin: pairing.origin, key: key)
        self.unpaired = unpaired
        self.providers = ProviderStatusStore(door: door, unpaired: unpaired)
        chat = ChatModel(door: door, person: pairing.person.id, pending: pending, cache: cache, pairing: pairing,
                         providers: providers)
        self.navigator = Navigator(person: pairing.person.id, at: .focus)
        if let widgets {
            outbox.didWrite = { [weak self] in
                guard let self else { return }
                self.dosesGeneration += 1
                widgets.publish(self)
            }
        } else {
            outbox.didWrite = { [weak self] in
                self?.dosesGeneration += 1
            }
        }
        chat.lost = { [weak self] in self?.lost() }
        chat.reached = { [weak self] in
            guard let self, self.away || self.problem != nil || !self.compatible else { return }
            Task { await self.check() }
        }
        chat.unpaired = unpaired
        chat.changed = { [weak self] change in self?.changed(change) }
    }

    var tab: Tab { navigator.tab }

    /// Reads the Mac's settings (`GET /api/settings`) to sync chat settings natively.
    func readSettings() async {
        guard let settings = try? await door.settings() else { return }
        chat.apply(settings)
    }

    func title(_ screen: Screen) -> String {
        navigator.page(screen)?.title ?? ""
    }

    /// The native page `screen` shows; unknown or Mac-only paths resolve to `.missing`.
    func native(_ screen: Screen) -> NativePage {
        navigator.page(screen).flatMap { NativePage.of($0.path, person: pairing.person.id) } ?? .missing
    }

    /// The person's page at `rest`: "documents/doc-1".
    func path(_ rest: String) -> String {
        "/people/\(pairing.person.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? pairing.person.id)/\(rest)"
    }

    /// The chat's own page is on top.
    var onChat: Bool { tab == .rufi && native(navigator.top) == .chat }

    /// A page drawn here named itself: the title shows it.
    func titled(_ screen: Screen, _ title: String) {
        guard let page = navigator.page(screen), page.title != title else { return }
        navigator.drawn(screen.id, page.path, title)
    }

    /// The zones whose local midnight changes what is on screen (Mac's Today
    /// zone, Signals history zone, and device overview reporting zone).
    var dayZones: [TimeZone] {
        var ids = Set<String>()
        var zones: [TimeZone] = []
        let add = { (zone: TimeZone?) in
            guard let zone, ids.insert(zone.identifier).inserted else { return }
            zones.append(zone)
        }
        add(today.flatMap { TimeZone(identifier: $0.zone) })
        add(history.zone)
        add(device.flatMap { TimeZone(identifier: $0.overview.reportingZone) })
        return zones
    }

    /// The earliest upcoming local midnight after `now` across `zones`,
    /// independent of whether any cached Today response has already expired.
    nonisolated static func nextMidnight(after now: Date, in zones: [TimeZone]) -> Date? {
        zones.compactMap { zone -> Date? in
            let calendar = HealthDates.gregorian(in: zone)
            let start = calendar.startOfDay(for: now)
            return calendar.date(byAdding: .day, value: 1, to: start)
        }
        .filter { $0 > now }
        .min()
    }

    /// Reconciles an accepted iPhone fix into any in-memory kept document read
    /// so backing out and reopening offline in the same session keeps the fix.
    func reconcile(document id: String, fixed: DraftItem) {
        let itemsPath = "documents/\(id)/items"
        if let keptRead = kept[itemsPath] as? KeptRead<DocumentRead> {
            kept[itemsPath] = KeptRead(answer: keptRead.answer.applying(fixed), at: .now)
        }
        let readingPath = "documents/\(id)/reading"
        if let keptRead = kept[readingPath] as? KeptRead<ReadingSheet.Read> {
            let updated = ReadingSheet.Read(reading: keptRead.answer.reading, items: keptRead.answer.items.applying(fixed))
            kept[readingPath] = KeptRead(answer: updated, at: .now)
        }
    }

    /// Reads `path` under the person's routes for a page drawn here. Out of
    /// reach, the line shows and Rufi asks again; reached again, the pages
    /// read again.
    func read<Answer: Decodable>(_ path: String, query: [String: String] = [:]) async throws(Door.Problem) -> Answer {
        do {
            let answer: Answer = try await door.read(path, for: pairing.person.id, query: query)
            // Apart from the page's read: reaching Rufi verifies compatibility
            // and reads the pages again, which ends the read that asked.
            if away || problem != nil || !compatible { Task { await check() } }
            return answer
        } catch {
            // A read stopped because its page went isn't Rufi out of reach.
            if error == .unreachable, !Task.isCancelled { lost() }
            if error == .unpaired { unpaired() }
            throw error
        }
    }

    func clearFocusNotice() {
        if homeNoticeFor == nil { homeNotice = nil }
    }

    func saveHome(_ layout: HomeLayout, baseRevision: Int) {
        guard !homeBusy, !away else { return }
        pendingLayout = layout
        editHome(proposal: nil, conflictNotice: "Focus updated elsewhere") { [door, pairing] in
            try await door.saveHome(layout, baseRevision: baseRevision, for: pairing.person.id)
        }
    }

    func undoHome(_ revision: Int, proposal: String) {
        editHome(proposal: proposal, conflictNotice: "Focus updated elsewhere") { [door, pairing] in
            try await door.undoHome(revision, for: pairing.person.id)
        }
    }

    func applyHomeProposal(_ id: String) {
        editHome(proposal: id) { [door, pairing] in try await door.applyHomeProposal(id, for: pairing.person.id) }
    }

    func cancelHomeProposal(_ id: String) {
        editHome(proposal: id) { [door, pairing] in try await door.cancelHomeProposal(id, for: pairing.person.id) }
    }

    private func editHome(
        proposal: String?,
        conflictNotice: String = "Focus changed — ask Rufi again",
        _ write: @escaping () async throws -> Door.HomeResult
    ) {
        guard !homeBusy else { return }
        homeBusy = true
        homeNotice = nil
        homeNoticeFor = proposal
        Task {
            defer {
                pendingLayout = nil
                homeBusy = false
            }
            do {
                switch try await write() {
                case let .saved(next): await adopt(next)
                case .cancelled: break
                case let .conflict(latest):
                    await adopt(latest)
                    homeNotice = conflictNotice
                }
            } catch {
                if let problem = error as? Door.Problem {
                    if problem == .unpaired { unpaired() }
                    if problem == .unreachable { lost() }
                }
                homeNotice = "Couldn’t update Focus"
            }
        }
    }

    /// Reads a visit brief for the paired person with the same reachability
    /// and unpairing handling as other native reads.
    func readBrief(_ id: String) async throws(Door.Problem) -> VisitBrief {
        do {
            let brief = try await door.brief(person: pairing.person.id, id: id)
            if away || problem != nil || !compatible { Task { await check() } }
            return brief
        } catch {
            if error == .unreachable, !Task.isCancelled { lost() }
            if error == .unpaired { unpaired() }
            throw error
        }
    }

    /// Searches the paired person's active health records and documents.
    func search(_ query: String) async throws(Door.Problem) -> [Door.SearchItem] {
        let answer: Door.SearchResults = try await read("search", query: ["q": query])
        return answer.items
    }

    /// Posts for a page drawn here: a delete. Out of reach or unpaired, as a read.
    func post<Answer: Decodable>(_ path: String, body: any Encodable & Sendable) async throws(Door.Problem) -> Answer {
        do {
            return try await door.post(path, for: pairing.person.id, body: body)
        } catch {
            if error == .unreachable { lost() }
            if error == .unpaired { unpaired() }
            throw error
        }
    }

    /// A document's page as an image, for its page drawn here.
    func page(of document: String, at position: Int) async throws(Door.Problem) -> Data {
        do {
            return try await door.page(person: pairing.person.id, document: document, position: position)
        } catch {
            if error == .unreachable, !Task.isCancelled { lost() }
            if error == .unpaired { unpaired() }
            throw error
        }
    }

    /// Records the scene's current active state before startup.
    func syncActive(_ active: Bool) {
        isActive = active
    }

    /// Scene activity changed: keep live chat briefly in the background so quick
    /// app switches stay seamless, and verify the door when returning foreground.
    func activeChanged(_ active: Bool) {
        isActive = active
        if active {
            clock = .now
            chat.cancelScheduledClose()
            if let inactiveAt, away || clock.timeIntervalSince(inactiveAt) >= 5 {
                Task { await check() }
            } else if compatible { chat.open() }
            inactiveAt = nil
        } else {
            inactiveAt = .now
            chat.scheduleClose()
        }
    }

    /// Checks pairing and API version on launch, then opens live chat and
    /// syncs settings, provider status and saved pages in parallel.
    func start() async {
        await hydrate()
        guard !ended, await probe() else { return }
        connected()
        if isActive { chat.open() }
        async let settings: Void = readSettings()
        async let status: Void = chat.readStatus()
        schedule()
        _ = await (settings, status)
        await chat.deliver()
    }

    /// Asks whether Rufi can be reached and speaks the same API version: when
    /// it does, any problem clears, live chat resumes, pages read again,
    /// theme/settings sync and waiting messages go.
    func check() async {
        guard await probe() else { return }
        await reached()
    }

    /// Calls `GET /api/me` to verify reachability, pairing and `Door.api`.
    /// Only a successful probe clears `problem` and unlocks live chat/delivery.
    private func probe() async -> Bool {
        guard !ended else { return false }
        if checking {
            recheck = true
            return false
        }
        checking = true
        defer { checking = false }
        while true {
            recheck = false
            do {
                _ = try await door.me()
                guard !ended else { return false }
                compatible = true
                problem = nil
                return true
            } catch .unreachable {
                lost()
            } catch .unpaired {
                compatible = false
                stopLive()
                unpaired()
                return false
            } catch .mismatch {
                compatible = false
                problem = "Update Rufi on your iPhone (or on your Mac) so they match."
                stopLive()
                stopRetrying()
            } catch let .refused(words) {
                compatible = false
                problem = words
                stopLive()
                stopRetrying()
            } catch {
                lost()
            }
            guard recheck else { return false }
        }
    }

    private func stopLive() {
        chat.close()
        composerFocused = false
    }

    private func stopRetrying() {
        tries += 1
        if reach == .away { reach = .reachable }
    }

    /// Rufi can't be reached: the line shows, and Rufi asks again after 2,
    /// 5, 10 and 20 seconds, then every 30, while it is on screen.
    func lost() {
        guard !ended, reach != .away else { return }
        reach = .away
        outdate([.today, .overview])
        // Abort any in-flight sync pass immediately so reconnect never stalls
        // behind timed-out pre-disconnect requests or flips back to offline.
        syncGeneration += 1
        syncTask?.cancel()
        syncTask = nil
        queued.removeAll()
        fullSync = false
        waitingPages.removeAll()
        tries += 1
        let these = tries
        // Never cancelled: a check it runs that reaches Rufi must finish.
        // It stops when Rufi answers, or when another run starts.
        Task { [weak self] in
            var waits = [2, 5, 10, 20]
            while true {
                try? await Task.sleep(for: .seconds(waits.isEmpty ? 30 : waits.removeFirst()))
                guard let self, !ended, tries == these, away else { return }
                if seen() { await check() }
            }
        }
    }

    /// Rufi answered: the line says so a moment, then goes.
    private func connected() {
        tries += 1
        guard reach == .away else { return }
        reach = .back
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            if reach == .back { reach = .reachable }
        }
    }

    private func reached() async {
        connected()
        fresh += 1
        // Dose logs made meanwhile go now.
        refresh()
        if isActive { chat.reconnect() }
        async let settings: Void = readSettings()
        async let status: Void = chat.readStatus()
        schedule()
        _ = await (settings, status)
        await chat.deliver()
    }

    /// Taken, Skipped or Undo on Today: kept in the outbox first, as a
    /// reminder's are, then sent; the reminders follow. Out of reach, it
    /// waits there, Pending. Why it couldn't be kept, in a few words.
    func log(_ state: UnsentLog.State, medicine: RecordRow, doseAt: String, holding held: HeldDose? = nil,
             kept: () -> Void = {}) async -> String? {
        guard !ended else { return nil }
        do {
            try enqueueDose(state, medicine: medicine, doseAt: doseAt, at: .now, holding: held)
        } catch {
            return "Rufi couldn't keep that. Try again."
        }
        kept()
        do {
            try await outbox.send(to: pairing, door.log)
        } catch {
            unpaired()
        }
        changed(.doses)
        return nil
    }

    /// `held` keeps the tapped row where it is for a moment; then the next dose
    /// takes its place. It is set first, as adding the log publishes the widgets.
    func enqueueDose(_ state: UnsentLog.State, medicine: RecordRow, doseAt: String, at date: Date,
                     holding held: HeldDose? = nil) throws {
        let now = HealthDates.isoUTC(date)
        let log = UnsentLog(id: UUID().uuidString.lowercased(), made: .init(pairing), medicine: medicine.id,
                            label: [medicine.name, medicine.strength].compactMap { $0 }.joined(separator: " "),
                            doseAt: doseAt, state: state, loggedAt: now, takenAt: state == .taken ? now : nil)
        let before = heldDose
        if let held { heldDose = held }
        do {
            try outbox.add([log])
        } catch {
            heldDose = before
            throw error
        }
        guard let held else { return }
        Task {
            try? await Task.sleep(for: .seconds(HeldDose.duration))
            if heldDose == held { heldDose = nil }
        }
    }

    /// Scan Document: VisionKit document camera, where the iPhone has one.
    func scan(replacing chip: Chip? = nil) {
        guard canAddDocuments else { return }
        replacing = chip
        if DocumentCamera.available {
            scanning = true
        } else {
            addProblem = "This iPhone can't scan documents. Add a photo from Photo Library instead."
        }
    }

    /// Take Photo: system camera, where the iPhone has one.
    func takePhoto(replacing chip: Chip? = nil) {
        guard canAddDocuments else { return }
        replacing = chip
        if PhotoCamera.available {
            photographing = true
        } else {
            addProblem = "This iPhone can't take photos. Add a photo from Photo Library instead."
        }
    }

    /// The document camera's pages: added together as one document.
    func scanned(_ scan: DocumentCamera.Scan) async {
        scanning = false
        switch scan {
        case .cancelled: return
        case .failed: addProblem = "The camera couldn't take that scan. Scan it again."
        case let .pages(pages):
            await attach(pages.enumerated().map { index, page in
                Door.Upload(name: "Scan page \(index + 1).jpg", type: "image/jpeg", data: page)
            }, together: true, replacing: replacing)
        }
    }

    /// The still photo camera's capture: added as one document.
    func photographed(_ result: PhotoCamera.Result) async {
        photographing = false
        switch result {
        case .cancelled: return
        case .failed: addProblem = "The camera couldn't take that photo. Try again."
        case let .photo(data):
            await attach([Door.Upload(name: "Photo.jpg", type: "image/jpeg", data: data)], together: true, replacing: replacing)
        }
    }

    /// Files from `+`: added with the key, as one document or each its own, and
    /// their chips go in the box, after the document's they replace, if any.
    /// When added from another tab, opens Chat cleanly.
    func attach(_ files: [Door.Upload], together: Bool, replacing old: Chip? = nil) async {
        guard !adding, !files.isEmpty else { return }
        adding = true
        defer { adding = false }
        do throws(Door.Problem) {
            let answer = try await door.add(person: pairing.person.id, files: files, together: together)
            guard let added = try? JSONDecoder().decode(Added.self, from: answer) else { throw Door.Problem.mismatch }
            if let old { _ = chat.append("", [old]) }
            chat.added(added)
            changed(.documents)
            if !onChat { openChat() }
        } catch .unpaired {
            unpaired()
        } catch .unreachable {
            addProblem = "Can't reach Rufi"
        } catch let .refused(words) {
            addProblem = words
        } catch {
            addProblem = "Update Rufi on your iPhone (or on your Mac) so they match."
        }
    }

    /// From a page drawn here: chips, and text after what is typed, go in
    /// the chat's box and switch straight to Chat when triggered off-Chat,
    /// including when the box declines with a notice (e.g. while loading).
    func ask(_ chips: [Chip], text: String = "") async {
        _ = chat.append(text, chips)
        if !onChat {
            openChat()
        }
    }

    /// The document page a reply cites, open over the chat.
    var citation: CitedSource?

    /// A link in the chat to a page of the person's: a document opens over
    /// the chat on the page cited, so the conversation stays; any other page
    /// opens on top.
    func follow(_ path: String, fromSheet: Bool = false) async {
        _ = fromSheet
        if onChat, case let .document(id, page)? = NativePage.of(path, person: pairing.person.id) {
            clearComposerFocus()
            citation = CitedSource(document: id, page: page)
        } else {
            await go(path)
        }
    }

    /// View original: fetches the document's files with the key and shows
    /// them in Quick Look.
    func show(_ document: String, _ files: [(id: String, name: String)]) async {
        await present { copies in
            for file in files {
                let fetched = try await door.file(person: pairing.person.id, document: document, file: file.id,
                                                  into: Originals.shown.staging)
                copies.append(try Originals.shown.keep(fetched, named: file.name))
            }
        }
    }

    /// View PDF: the visit brief's PDF, made by Rufi on the Mac, shown like
    /// an original, with its share button; deleted on close.
    func showBrief(_ brief: String) async {
        await present { copies in
            let fetched = try await door.briefPDF(person: pairing.person.id, brief: brief, into: Originals.shown.staging)
            copies.append(try Originals.shown.keep(fetched.file, named: fetched.name))
        }
    }

    /// Fetches copies to show in Quick Look, one fetch at a time; on a
    /// problem, none is kept and the problem shows.
    private func present(_ fetch: (inout [URL]) async throws -> Void) async {
        guard !fetching, originals.isEmpty else { return }
        fetching = true
        defer { fetching = false }
        var copies: [URL] = []
        do {
            try await fetch(&copies)
        } catch {
            Originals.shown.delete(copies)
            switch error as? Door.Problem {
            case .unpaired: unpaired()
            case .unreachable: originalProblem = "Can't reach Rufi"
            case let .refused(words), let .signedOut(words, _): originalProblem = words
            case .codeExpired, .mismatch: originalProblem = "Update Rufi on your iPhone (or on your Mac) so they match."
            case nil: originalProblem = "Rufi couldn't keep a copy to show. Try again."
            }
            return
        }
        originals = copies
        if seen() { original = copies.first } else { waiting = true }
    }

    /// Rufi is active on screen again: an original fetched meanwhile shows.
    func appeared() {
        guard waiting else { return }
        waiting = false
        original = originals.first
    }

    func dismissKeyboard() {
        clearComposerFocus()
    }

    private func clearComposerFocus() {
        guard composerFocused else { return }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        composerFocused = false
    }

    /// Selects a tab in the bottom bar: switches tabs, pops a pushed stack straight
    /// back to root, or returns to the newest content at that tab's root.
    func select(_ next: Tab) {
        if next != tab {
            clearComposerFocus()
            if next != .rufi {
                chat.clearPendingComposerFocus()
            }
            navigator.select(next)
        } else if navigator.stack(for: next).isEmpty {
            rootReselections[next, default: 0] += 1
        } else {
            navigator.select(next)
        }
    }

    /// Opens Signals on My Health, with Back to it.
    func openSignals() {
        clearComposerFocus()
        chat.clearPendingComposerFocus()
        navigator.go(Navigator.myHealthPath(pairing.person.id))
        navigator.go(Navigator.signalsPath(pairing.person.id))
    }

    /// Pushes a core synced metric detail onto the active tab's bound navigation stack.
    func openMetric(_ metric: HealthBentoMetric, grain: HealthPeriod, day: String, week: String, month: String) {
        clearComposerFocus()
        var components = URLComponents()
        components.path = path("metrics/\(metric.rawValue)")
        components.queryItems = [
            URLQueryItem(name: "grain", value: grain.rawValue),
            URLQueryItem(name: "day", value: day),
            URLQueryItem(name: "week", value: week),
            URLQueryItem(name: "month", value: month),
        ]
        if let route = components.string {
            _ = navigator.go(route)
        }
    }

    /// Switches straight to the Rufi tab root, optionally focusing the composer.
    func openChat(focus: Bool = false) {
        clearComposerFocus()
        _ = navigator.choose(.chat)
        if focus {
            chat.requestComposerFocus()
        }
    }

    /// Pushes `path` onto the active tab's stack (or switches to a root tab if matching).
    func go(_ path: String) async {
        clearComposerFocus()
        _ = navigator.go(path)
    }

    /// Jumps to a named `Place` cleanly on its tab.
    func choose(_ place: Place) async {
        clearComposerFocus()
        _ = navigator.choose(place)
    }

    /// Shows `place`: for example, tapping a medicine reminder opens Medicines.
    func show(_ place: Place) async {
        clearComposerFocus()
        _ = navigator.choose(place)
    }

    /// A tab's navigation stack changed (Back or edge swipe).
    func popped(_ tab: Tab, to stack: [Screen]) {
        navigator.popped(tab, to: stack)
    }
}

extension EnvironmentValues {
    @Entry var chatKeyboardRaised = false
}

/// The ultra-thin bottom icon bar and the expanded chat composer change together
/// when the keyboard takes space. Focus can arrive a layout pass earlier.
struct ShellTabLayout<Content: View>: View {
    let shell: Shell
    @ViewBuilder let content: () -> Content

    var body: some View {
        GeometryReader { viewport in
            let raised = viewport.safeAreaInsets.bottom > shell.indicator
            ZStack(alignment: .bottom) {
                content()
                    .environment(\.chatKeyboardRaised, raised)
                if !raised {
                    BottomTabBar(selected: shell.tab, theme: shell.theme) { shell.select($0) }
                        .background {
                            if !shell.onChat {
                                shell.theme.canvas
                                    .ignoresSafeArea(edges: .bottom)
                            }
                        }
                        .transition(.opacity)
                }
            }
        }
        .background {
            Color.clear
                .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { insets in
                    if shell.indicator != insets.bottom { shell.indicator = insets.bottom }
                    if shell.topInset != insets.top { shell.topInset = insets.top }
                }
                .ignoresSafeArea(.keyboard)
        }
    }
}

/// Four persistent warm tab stacks above the labeled 4-tab bottom bar.
struct ShellView: View {
    @Bindable var shell: Shell
    @State private var reminding = false
    let app: AppModel

    var body: some View {
        Group {
            if let words = shell.problem {
                ContentUnavailableView {
                    Label("Rufi Can't Open", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(words)
                } actions: {
                    Button("Retry", systemImage: "arrow.clockwise") {
                        Task { await shell.check() }
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(shell.checking)
                    Button("Settings") {
                        shell.profileSheetOpen = true
                    }
                    .buttonStyle(.bordered)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(shell.theme.page)
            } else {
                ShellTabLayout(shell: shell) {
                    ShellTabStacks(shell: shell, stack: stack, page: page)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .sheet(isPresented: $shell.profileSheetOpen) {
            NavigationStack {
                ThisIPhoneView(app: app, shell: shell, inSheet: true)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") { shell.profileSheetOpen = false }
                                .fontWeight(.semibold)
                        }
                    }
            }
            .themed(shell.theme)
        }
        .sheet(isPresented: $reminding) {
            RemindersView(door: shell.door, person: shell.pairing.person.id, reminders: app.reminders)
        }
        .fullScreenCover(isPresented: $shell.scanning) {
            DocumentCamera { scan in Task { await shell.scanned(scan) } }
                .ignoresSafeArea()
        }
        .fullScreenCover(isPresented: $shell.photographing) {
            PhotoCamera { result in Task { await shell.photographed(result) } }
                .ignoresSafeArea()
        }
        .alert("Rufi Couldn't Add That", isPresented: addProblemShown) {
            Button("OK") {}
        } message: {
            Text(shell.addProblem ?? "")
        }
        .quickLookPreview($shell.original, in: shell.originals)
        .overlay {
            if shell.fetching || shell.adding { ProgressView().controlSize(.large).padding(24).glassEffect() }
        }
        .alert("Rufi Couldn't Open the Original", isPresented: problemShown) {
            Button("OK") {}
        } message: {
            Text(shell.originalProblem ?? "")
        }
        .onChange(of: shell.problem != nil) { _, blocked in
            if blocked {
                reminding = false
            }
        }
        .onChange(of: app.health?.lastSyncAt) { _, synced in
            if synced != nil { shell.healthDidSync() }
        }
        .task(id: shell.dayZones.map(\.identifier).sorted()) {
            while !Task.isCancelled {
                let now = Date.now
                guard let next = Shell.nextMidnight(after: now, in: shell.dayZones) else { return }
                try? await Task.sleep(for: .seconds(max(0.5, next.timeIntervalSince(now) + 0.5)))
                guard !Task.isCancelled else { return }
                shell.clock = .now
                shell.schedule()
            }
        }
        .onChange(of: app.active) { _, active in
            if active { shell.appeared() }
            shell.activeChanged(active)
        }
        .task {
            shell.syncActive(app.active)
            await shell.start()
        }
        .foregroundStyle(shell.theme.ink)
    }

    private var addProblemShown: Binding<Bool> {
        Binding { shell.addProblem != nil } set: { if !$0 { shell.addProblem = nil } }
    }

    private var problemShown: Binding<Bool> {
        Binding { shell.originalProblem != nil } set: { if !$0 { shell.originalProblem = nil } }
    }

    private func stack(for tab: Tab) -> Binding<[Screen]> {
        Binding {
            shell.navigator.stack(for: tab)
        } set: { screens in
            shell.popped(tab, to: screens)
        }
    }

    @ViewBuilder
    private func page(_ screen: Screen, tab: Tab) -> some View {
        let native = shell.native(screen)
        let hideNavBar = native == .chat || native == .overview || native == .browse || native == .profile
        ScreenView(app: app, shell: shell, screen: screen)
            // Directly on each page inside NavigationStack so every ScrollView,
            // List, Form, and scroll indicator clears the 44 pt icon bar completely.
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if native != .chat {
                    VStack(spacing: 0) {
                        if native.usesReachPill, shell.away || shell.reach == .back {
                            ReachPill(shell: shell)
                                .padding(.bottom, 8)
                        }
                        Color.clear
                            .frame(height: BottomTabBar.height)
                            .allowsHitTesting(false)
                    }
                }
            }
            .navigationTitle(native == .chat ? "" : shell.title(screen))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(hideNavBar ? .hidden : .visible, for: .navigationBar)
            .toolbar {
                if native == .list("medicine_use") {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Reminders", systemImage: "bell") { reminding = true }
                    }
                }
            }
    }
}

/// Renders all four persistent warm tab stacks. Bottom bar clearance lives inside
/// each `NavigationStack` page so root and pushed screens never clip bottom rows.
private struct ShellTabStacks<PageView: View>: View {
    let shell: Shell
    let stack: (Tab) -> Binding<[Screen]>
    @ViewBuilder let page: (Screen, Tab) -> PageView

    var body: some View {
        ZStack {
            ForEach(Tab.allCases) { tab in
                let active = shell.tab == tab
                NavigationStack(path: stack(tab)) {
                    page(shell.navigator.root(for: tab), tab)
                        .navigationDestination(for: Screen.self) { screen in
                            page(screen, tab)
                        }
                }
                .opacity(active ? 1 : 0)
                .allowsHitTesting(active)
                .accessibilityHidden(!active)
                .zIndex(active ? 1 : 0)
            }
        }
    }
}

/// One screen, always rendered natively.
struct ScreenView: View {
    let app: AppModel
    let shell: Shell
    let screen: Screen

    var body: some View {
        NativePageView(app: app, shell: shell, screen: screen, page: shell.native(screen))
    }
}

/// A pill over the box while Rufi can't be reached (it asks again by itself,
/// and a tap asks at once), while a cached chat is connecting, or "Connected"
/// for a moment when Rufi can be reached again.
struct ReachPill: View {
    let shell: Shell
    /// A cached chat is shown while waiting for the live stream to open.
    var syncing = false

    private enum Shown: Equatable {
        case away, back, syncing, none
    }

    private var shown: Shown {
        switch shell.reach {
        case .away: .away
        case .back: .back
        case .reachable: syncing ? .syncing : .none
        }
    }

    var body: some View {
        Group {
            switch shown {
            case .away:
                Button {
                    Task { await shell.check() }
                } label: {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.mini)
                        Text("Can't reach Rufi")
                    }
                    // The label colour: secondary is too faint on the glass.
                    .foregroundStyle(shell.theme.ink)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)
                .accessibilityHint("Tries again now")
            case .back:
                Label("Connected", systemImage: "checkmark")
                    .foregroundStyle(.green)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .glassEffect(in: .capsule)
            case .syncing:
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text("Connecting…")
                }
                .foregroundStyle(shell.theme.ink)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .glassEffect(in: .capsule)
            case .none:
                EmptyView()
            }
        }
        .font(.footnote)
        .lineLimit(1)
        // As the iPhone's own bars: no larger than the largest standard
        // size; at the accessibility sizes, touch and hold shows it large.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityShowsLargeContentViewer()
        .animation(.snappy, value: shown)
    }
}

/// A fixed-height caption keeps saved content still as the connection changes.
struct SyncCaption: View {
    let shell: Shell
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { time in
            let label = caption(at: time.date)
            Group {
                if shell.away {
                    Button(label) { Task { await shell.check() } }
                        .buttonStyle(.plain)
                        .accessibilityHint("Tries again now")
                } else {
                    Text(label)
                }
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(shell.theme.muted)
            .lineLimit(1)
            .contentTransition(.opacity)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: label)
        }
    }

    private func caption(at now: Date) -> String {
        if !shell.away, shell.checking || shell.syncTask != nil { return "Syncing…" }
        let oldest = shell.savedAt.values.min()
        let age = oldest.map { date in
            now.timeIntervalSince(date) < 60 ? "just now" :
                date.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated))
        }
        if shell.away { return age.map { "Offline · Saved \($0)" } ?? "Offline" }
        if !shell.pageProblems.isEmpty { return "Partly updated" }
        guard let age else { return "Syncing…" }
        return shell.compatible ? "Updated \(age)" : "Saved \(age)"
    }
}
