import QuickLook
import SwiftUI

/// The place shown and the pages on top of it, with the sidebar under them to
/// go to another place.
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
    /// Sends the dose logs waiting, then brings the reminders in line.
    private let refresh: () -> Void
    let door: Door
    let theme: Theme
    /// Provider sign-in status, shared by Chat and This iPhone.
    let providers: ProviderStatusStore
    /// The person's chat: its transcript, stream and box.
    let chat: ChatModel
    /// The chat is open over the page on top, as a sheet.
    var chatShown = false
    private let unpaired: () -> Void

    /// Why Rufi can't open (for example, an older Mac speaking another API version).
    private(set) var problem: String?
    /// Whether `GET /api/me` has confirmed a matching API version on the Mac.
    private(set) var compatible = false
    /// The home indicator's area under the pages, which the bars at the
    /// bottom float into (`floating`).
    var indicator: CGFloat = 0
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
    /// Where the person is: what the sidebar marks, the title and Back.
    private(set) var navigator: Navigator
    /// The page is slid aside, showing the sidebar.
    var sidebar = false {
        didSet { if sidebar, !oldValue { Task { await count() } } }
    }
    /// The sidebar's counts, as last read.
    private(set) var counts: Door.Counts?
    /// Goes up when the pages drawn here should read again: Rufi is back.
    private(set) var fresh = 0
    /// The last read of each page drawn here, by its route, while Rufi is
    /// open: shown at once when the page opens again, and while Rufi can't
    /// be reached. Only in memory.
    @ObservationIgnored var kept: [String: any Sendable] = [:]
    /// Today's reads, which may overlap: only the newest answer is applied.
    @ObservationIgnored let todayReads = NewestRead()

    /// The document camera is up.
    var scanning = false
    /// Files from the box are being added.
    private(set) var adding = false
    /// Why files from the box couldn't be added, in one line.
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
    /// Fetched while Rufi was hidden or locked: it shows once Rufi is seen again.
    private var waiting = false
    /// Rufi is on screen and unlocked.
    private let seen: () -> Bool
    /// Why the original couldn't be shown, in one line.
    var originalProblem: String?

    init(pairing: Pairing, key: String, theme: Theme, pending: Pending, outbox: Outbox,
         cache: ChatCache? = .shared, seen: @escaping () -> Bool,
         refresh: @escaping () -> Void, unpaired: @escaping () -> Void) {
        self.pairing = pairing
        self.outbox = outbox
        self.refresh = refresh
        self.theme = theme
        self.pending = pending
        self.seen = seen
        self.door = Door(origin: pairing.origin, key: key)
        self.unpaired = unpaired
        self.providers = ProviderStatusStore(door: door, unpaired: unpaired)
        chat = ChatModel(door: door, person: pairing.person.id, pending: pending, cache: cache, pairing: pairing,
                         providers: providers)
        self.navigator = Navigator(person: pairing.person.id, at: .chat)
        chat.lost = { [weak self] in self?.lost() }
        chat.reached = { [weak self] in
            guard let self, self.away || self.problem != nil || !self.compatible else { return }
            Task { await self.check() }
        }
        chat.unpaired = unpaired
        chat.changed = { [weak self] change in
            guard let self else { return }
            // The pages drawn here read again; the reminders follow the
            // dose log and the record.
            fresh += 1
            if change != .documents { refresh() }
        }
        chat.onColour = { [weak self] colour in self?.applyColour(colour) }
    }

    private func applyColour(_ colour: String) {
        guard theme.owner == pairing.app else { return }
        theme.apply(colour: colour, for: pairing.app)
    }

    /// Reads the Mac's settings (`GET /api/settings`) to sync the colour theme
    /// and chat settings natively.
    func readSettings() async {
        guard let settings = try? await door.settings() else { return }
        applyColour(settings.colour)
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
    var onChat: Bool { native(navigator.top) == .chat }

    /// A page drawn here named itself: the title shows it.
    func titled(_ screen: Screen, _ title: String) {
        guard let page = navigator.page(screen), page.title != title else { return }
        navigator.drawn(screen.id, page.path, title)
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

    /// Posts for a page drawn here: a delete. Out of reach or unpaired, as a read.
    func post<Answer: Decodable>(_ path: String, body: [String: String]) async throws(Door.Problem) -> Answer {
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

    /// Whether the page on top is Medicines' own, which has the bell, a row
    /// of it open or not.
    var onMedicines: Bool {
        navigator.stack.isEmpty && navigator.current == .medicines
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
            chat.cancelScheduledClose()
            Task { await check() }
        } else {
            chat.scheduleClose()
        }
    }

    /// Checks pairing and API version on launch, then opens live chat and
    /// syncs settings, provider status, and sidebar counts in parallel.
    func start() async {
        guard await probe() else { return }
        connected()
        if isActive { chat.open() }
        async let settings: Void = readSettings()
        async let status: Void = chat.readStatus()
        async let counts: Void = count()
        _ = await (settings, status, counts)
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
        chatShown = false
        sidebar = false
    }

    private func stopRetrying() {
        tries += 1
        if reach == .away { reach = .reachable }
    }

    /// Rufi can't be reached: the line shows, and Rufi asks again after 2,
    /// 5, 10 and 20 seconds, then every 30, while it is on screen.
    private func lost() {
        guard reach != .away else { return }
        reach = .away
        tries += 1
        let these = tries
        // Never cancelled: a check it runs that reaches Rufi must finish.
        // It stops when Rufi answers, or when another run starts.
        Task { [weak self] in
            var waits = [2, 5, 10, 20]
            while true {
                try? await Task.sleep(for: .seconds(waits.isEmpty ? 30 : waits.removeFirst()))
                guard let self, tries == these, away else { return }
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
        async let counts: Void = count()
        _ = await (settings, status, counts)
        await chat.deliver()
    }

    /// Taken, Skipped or Undo on Today: kept in the outbox first, as a
    /// reminder's are, then sent; the reminders follow. Out of reach, it
    /// waits there, Pending. Why it couldn't be kept, in a few words.
    func log(_ state: UnsentLog.State, medicine: RecordRow, doseAt: String) async -> String? {
        // As the Mac takes an instant: "2026-11-02T15:32:00.000Z".
        let instant = ISO8601DateFormatter()
        instant.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = instant.string(from: .now)
        let log = UnsentLog(id: UUID().uuidString.lowercased(), made: .init(pairing), medicine: medicine.id,
                            label: [medicine.name, medicine.strength].compactMap { $0 }.joined(separator: " "),
                            doseAt: doseAt, state: state, loggedAt: now, takenAt: state == .taken ? now : nil)
        do {
            try outbox.add([log])
        } catch {
            return "Rufi couldn't keep that. Try again."
        }
        do {
            try await outbox.send(to: pairing, door.log)
        } catch {
            unpaired()
        }
        refresh()
        return nil
    }

    /// Reads the sidebar's counts; when they can't be read, the last stay.
    func count() async {
        if let counts = try? await door.counts(for: pairing.person.id) { self.counts = counts }
    }

    /// Camera, in the box's paperclip: the document camera, where the iPhone has one.
    func scan() {
        guard !adding else { return }
        if DocumentCamera.available {
            scanning = true
        } else {
            addProblem = "This iPhone can't scan documents. Add a photo from Photos instead."
        }
    }

    /// The camera's pages: added together as one document.
    func scanned(_ scan: DocumentCamera.Scan) async {
        scanning = false
        switch scan {
        case .cancelled: return
        case .failed: addProblem = "The camera couldn't take that scan. Scan it again."
        case let .pages(pages):
            await attach(pages.enumerated().map { index, page in
                Door.Upload(name: "Scan page \(index + 1).jpg", type: "image/jpeg", data: page)
            }, together: true)
        }
    }

    /// Files from the box's paperclip: added with the key, as one document or
    /// each its own, and their chips go in the box. They are only in memory
    /// meanwhile.
    func attach(_ files: [Door.Upload], together: Bool) async {
        guard !adding, !files.isEmpty else { return }
        adding = true
        defer { adding = false }
        do throws(Door.Problem) {
            let answer = try await door.add(person: pairing.person.id, files: files, together: together)
            guard let added = try? JSONDecoder().decode(Added.self, from: answer) else { throw Door.Problem.mismatch }
            chat.added(added)
            fresh += 1
            // Added from a page (Documents): the chat opens over it, with their chips.
            if !onChat { chatShown = true }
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
    /// the chat's box, as Ask Rufi does on the Mac's pages, and the page
    /// stays: its bar shows them, and lights. When the box can't take them
    /// now, the bar's line says why.
    func ask(_ chips: [Chip], text: String = "") async {
        chat.append(text, chips)
    }

    /// A link in the chat to a page of the person's: it opens on top. From
    /// the chat over a page, the chat closes first, and Back opens it again.
    func follow(_ path: String, fromSheet: Bool) async {
        if fromSheet { chatShown = false }
        await go(path, chat: fromSheet)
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
            case let .refused(words): originalProblem = words
            case .codeExpired, .mismatch: originalProblem = "Update Rufi on your iPhone (or on your Mac) so they match."
            case nil: originalProblem = "Rufi couldn't keep a copy to show. Try again."
            }
            return
        }
        originals = copies
        if seen() { original = copies.first } else { waiting = true }
    }

    /// Rufi is on screen and unlocked again: an original fetched meanwhile shows.
    func appeared() {
        guard waiting else { return }
        waiting = false
        original = originals.first
    }

    /// The person tapped a link to `path` in the page, or in the chat open
    /// over it (`chat`), which opens again on Back.
    func go(_ path: String, chat: Bool = false) async {
        _ = navigator.go(path, chat: chat)
    }

    /// A place chosen in the sidebar: the sidebar closes on its page.
    func choose(_ place: Place) async {
        sidebar = false
        _ = navigator.choose(place)
    }

    /// Shows `place` at its page: a notice was tapped.
    func show(_ place: Place) async {
        await go(place.path(pairing.person.id))
    }

    /// The stack changed: Back, or the edge swipe, finished.
    func popped(to stack: [Screen]) {
        navigator.popped(to: stack)
        let top = navigator.top
        // Its chat was open over it when a link in the chat covered it.
        if navigator.page(top)?.chat == true, !onChat { chatShown = true }
    }
}

/// The stack of Rufi's pages with Apple's bars, and the sidebar under it.
struct ShellView: View {
    @Bindable var shell: Shell
    @State private var settings = false
    @State private var reminding = false
    @State private var signingIn = false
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
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(shell.theme.page)
            } else {
                Drawer(open: $shell.sidebar, enabled: shell.navigator.stack.isEmpty, side: shell.theme.sidebar) {
                    NavigationStack(path: stack) {
                        page(shell.navigator.root, root: true)
                            .navigationDestination(for: Screen.self) { page($0, root: false) }
                    }
                    // Another place: a stack of its own.
                    .id(shell.navigator.root.id)
                } sidebar: {
                    SidebarView(name: shell.pairing.person.name, current: shell.navigator.current,
                                counts: shell.counts, theme: shell.theme) { place in
                        Task { await shell.choose(place) }
                    } thisIPhone: {
                        shell.sidebar = false
                        settings = true
                    }
                }
            }
        }
        .background {
            Color.clear.ignoresSafeArea(.keyboard)
                .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { shell.indicator = $0 }
        }
        .sheet(isPresented: $shell.chatShown) {
            NavigationStack {
                ChatView(shell: shell, chat: shell.chat, sheet: true)
                    .navigationTitle(Place.chat.title)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Open as Page", systemImage: "arrow.up.left.and.arrow.down.right") {
                                shell.chatShown = false
                                Task { await shell.choose(.chat) }
                            }
                        }
                    }
            }
            .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $settings) {
            ThisIPhoneView(app: app, shell: shell)
        }
        .sheet(isPresented: $signingIn) {
            SignInSheet(shell: shell) {
                Task { await shell.chat.readStatus(confirmed: ["codex"]) }
            }
        }
        .sheet(isPresented: $reminding) {
            RemindersView(door: shell.door, person: shell.pairing.person.id, reminders: app.reminders)
        }
        .fullScreenCover(isPresented: $shell.scanning) {
            DocumentCamera { scan in Task { await shell.scanned(scan) } }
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
                settings = false
                reminding = false
                signingIn = false
            }
        }
        .onChange(of: app.seen) { _, seen in
            if seen { shell.appeared() }
        }
        .onChange(of: app.active) { _, active in
            shell.activeChanged(active)
        }
        .task {
            shell.syncActive(app.active)
            await shell.start()
        }
    }

    private var addProblemShown: Binding<Bool> {
        Binding { shell.addProblem != nil } set: { if !$0 { shell.addProblem = nil } }
    }

    private var problemShown: Binding<Bool> {
        Binding { shell.originalProblem != nil } set: { if !$0 { shell.originalProblem = nil } }
    }

    private var stack: Binding<[Screen]> {
        Binding {
            shell.navigator.stack
        } set: { screens in
            shell.popped(to: screens)
        }
    }

    @ViewBuilder
    private func page(_ screen: Screen, root: Bool) -> some View {
        ScreenView(shell: shell, screen: screen)
            // On the page itself, so its last row scrolls above the bar.
            .safeAreaBar(edge: .bottom, spacing: 0) {
                let page = shell.native(screen)
                if page == .missing {
                    ReachPill(shell: shell).floating(shell)
                } else if page != .chat {
                    // The chat's own page has its box, and the pill over it.
                    VStack(spacing: 8) {
                        ReachPill(shell: shell)
                        AskBar(name: shell.pairing.person.name, theme: shell.theme, chat: shell.chat,
                               away: shell.away, signIn: { signingIn = true }) {
                            shell.chatShown = true
                        }
                    }
                    .floating(shell)
                }
            }
            .navigationTitle(shell.title(screen))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if root {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Show Sidebar", systemImage: "sidebar.left") { shell.sidebar = true }
                    }
                }
                if root, shell.onMedicines {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Reminders", systemImage: "bell") { reminding = true }
                    }
                }
            }
    }
}

/// One screen, always rendered natively.
struct ScreenView: View {
    let shell: Shell
    let screen: Screen

    var body: some View {
        NativePageView(shell: shell, screen: screen, page: shell.native(screen))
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
                    .foregroundStyle(.primary)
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
                .foregroundStyle(.primary)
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

extension View {
    /// A bar at the bottom of the screen, floating as the iPhone's own tab
    /// bar does: into the home indicator's area, 21 points over the screen's
    /// edge (as Apple's Health app has it); with the keyboard up, just over
    /// it. The page still ends at the bar's top, so its last row shows whole.
    func floating(_ shell: Shell, keyboard: Bool = false) -> some View {
        padding(.bottom, keyboard ? 6 : -max(0, shell.indicator - 21))
    }
}
