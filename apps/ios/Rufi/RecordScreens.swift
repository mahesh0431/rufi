import SwiftUI

// The pages the iPhone draws itself (NativePage): Overview, the simple
// record pages, a row opened, and Follow-ups. Lists use the pairing's
// saved pages. Sources and detailed history still come from the Mac.

/// A page drawn here, in the theme.
struct NativePageView: View {
    let app: AppModel
    let shell: Shell
    let screen: Screen
    let page: NativePage

    var body: some View {
        Group {
            switch page {
            case .chat: ChatView(shell: shell, chat: shell.chat)
            case .overview: TodayScreen(shell: shell)
            case .browse: BrowseScreen(shell: shell, health: app.health)
            case .signals: SignalsScreen(shell: shell, health: app.health)
            case let .signalDetail(metric, sourceId, producerId):
                SignalMetricDetailView(
                    metricKey: metric,
                    initialSourceId: sourceId,
                    initialProducerId: producerId,
                    shell: shell
                )
            case let .metricDetail(metric, grain, day, week, month):
                MetricDetailView(
                    metric: metric,
                    initialGrain: grain,
                    initialDayLocalDate: day.isEmpty ? shell.history.latestDay(for: metric) : day,
                    initialWeekId: week.isEmpty ? (shell.history.weeks.last?.id ?? "") : week,
                    initialMonthId: month.isEmpty ? (shell.history.months.last?.id ?? "") : month,
                    shell: shell
                )
            case .health:
                if let health = app.health {
                    HealthView(health: health, person: shell.pairing.person.name)
                } else {
                    List {}.overlay {
                        ContentUnavailableView("Apple Health is unavailable.", systemImage: "heart.slash")
                    }
                }
            case .profile: ThisIPhoneView(app: app, shell: shell)
            case .reminders: ProfileRemindersScreen(app: app, pairing: shell.pairing)
            case .procedures: RecordListView(shell: shell, kind: "care_event", proceduresOnly: true)
            case let .list(kind): RecordListView(shell: shell, kind: kind)
            case .labResults: LabResultsView(shell: shell)
            case let .test(id): TestView(shell: shell, screen: screen, id: id)
            case let .visit(id): VisitView(shell: shell, screen: screen, id: id)
            case let .row(kind, id): RowView(shell: shell, screen: screen, kind: kind, id: id)
            case .followUps: FollowUpsView(shell: shell)
            case .documents: DocumentsView(shell: shell)
            case let .document(id, page): DocumentView(shell: shell, screen: screen, id: id, cited: page)
            case .briefs: BriefsListView(shell: shell)
            case let .brief(id): BriefView(shell: shell, screen: screen, id: id)
            case .missing:
                List {}.overlay {
                    ContentUnavailableView("There is no page here.", systemImage: "questionmark.circle")
                }
            }
        }
        // Inset grouped, as This iPhone's sheets: the canvas colour
        // behind, the rows on the surface's.
        .listStyle(.insetGrouped)
        // Sections close together, as little space as iOS allows.
        .listSectionSpacing(.compact)
        .themed(shell.theme)
    }
}

/// Lists stay subscribed to the pairing's last complete answer across
/// navigation. Only a pull explicitly asks the shell to refresh.
struct SavedList<Answer, Content: View>: View {
    let shell: Shell
    let page: OfflinePage
    @ViewBuilder let content: (Answer, Date) -> Content

    var body: some View {
        Group {
            if let saved = shell.pages[page], let answer = saved.value as? Answer {
                content(answer, saved.at)
            } else {
                Waiting(shell: shell, problem: shell.pageProblems[page])
            }
        }
        .refreshable { await shell.refreshPages([page]) }
    }
}

/// Reads `path` for a page, again when Rufi is back and on a pull, and
/// every 3 seconds while `again` says so (a document being read); the last
/// read stays while Rufi can't be reached.
struct Reading<Answer: Decodable & Sendable, Content: View>: View {
    let shell: Shell
    let path: String
    var again: (Answer) -> Bool = { _ in false }
    /// The read itself: `path` under the person's routes, unless a page reads more.
    var load: ((Shell) async throws(Door.Problem) -> Answer)?
    @ViewBuilder let content: (Answer, Date) -> Content
    @State private var read: Kept?
    @State private var problem: String?

    /// A read and when it came.
    private struct Kept: Sendable {
        let answer: Answer
        let at: Date
    }

    var body: some View {
        Group {
            if let shown = read ?? shell.kept[path] as? Kept {
                content(shown.answer, shown.at)
            } else {
                Waiting(shell: shell, problem: problem)
            }
        }
        .task(id: shell.fresh) { await read() }
        .refreshable { await read() }
        // Each read that says so starts the next after a moment.
        .task(id: read?.at) {
            guard let answer = read?.answer, again(answer) else { return }
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { await read() }
        }
    }

    private func read() async {
        do throws(Door.Problem) {
            let answer: Answer = if let load { try await load(shell) } else { try await shell.read(path) }
            read = Kept(answer: answer, at: .now)
            shell.kept[path] = read
            problem = nil
        } catch {
            problem = error.shown ?? problem
        }
    }
}

extension Door.Problem {
    /// What a page says when its read was refused; none when Rufi is out of
    /// reach (the line says it) or the iPhone was unpaired.
    var shown: String? {
        switch self {
        case .unreachable, .unpaired: nil
        case .codeExpired, .mismatch: "Update Rufi on your iPhone (or on your Mac) so they match."
        case let .refused(words), let .signedOut(words, _): words
        }
    }
}

/// A page not read yet: why it can't be shown, Rufi resting while it
/// can't be reached, or a spinner. Over an empty list, so pulling down
/// reads again.
struct Waiting: View {
    let shell: Shell
    let problem: String?
    @Environment(\.detailProblem) private var detailProblem

    var body: some View {
        List {}.overlay {
            if let problem = problem ?? detailProblem {
                ContentUnavailableView("Can't Show This", systemImage: "exclamationmark.triangle",
                                       description: Text(problem))
            } else if shell.away {
                Resting()
            } else {
                ProgressView()
            }
        }
    }
}

/// Rufi, resting on a line: a page never read while Rufi can't be reached.
struct Resting: View {
    var body: some View {
        Image("Resting").resizable().scaledToFit().frame(width: 120)
            .overlay(alignment: .bottom) { Rectangle().fill(Color(.separator)).frame(height: 0.5) }
            .accessibilityLabel("Rufi, resting")
    }
}

/// A row that opens another page, as iOS draws one.
struct Opens<Label: View>: View {
    let open: () -> Void
    @ViewBuilder let label: Label

    var body: some View {
        Button(action: open) {
            HStack(spacing: 10) {
                label.frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// A row's words: its title and status, its detail and date.
struct RowCells: View {
    let cells: Words.Cells

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(cells.title).fontWeight(.semibold)
                Spacer(minLength: 8)
                if !cells.status.isEmpty {
                    Text(cells.status).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            let under = [cells.detail, cells.date].filter { !$0.isEmpty }.joined(separator: " · ")
            if !under.isEmpty {
                Text(under).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

extension View {
    /// Ask Rufi on a row (touch and hold): its chip goes in the chat's box,
    /// and the page stays.
    func asks(_ shell: Shell, _ chip: Chip) -> some View {
        contextMenu {
            Button("Ask Rufi", systemImage: "message") { Task { await shell.ask([chip]) } }
        }
    }
}

/// Opens the chat, where changes start.
struct AskRufiButton: View {
    let shell: Shell

    var body: some View {
        Button("Ask Rufi", systemImage: "message") { Task { await shell.choose(.chat) } }
            .buttonStyle(.bordered)
    }
}

// MARK: Overview

/// The overview route's answer.
nonisolated struct OverviewRead: Decodable, Sendable {
    let overview: Overview
}

// MARK: Record pages

/// A record page: its kind's complete list, newest first.
struct RecordListView: View {
    let shell: Shell
    let kind: String
    var proceduresOnly = false
    private var page: OfflinePage { OfflinePage(rawValue: "record/\(kind)") ?? .labs }

    var body: some View {
        Group {
            if let groups = (shell.pages[page]?.value as? RecordPage)?.groups {
                let rows = groups.flatMap(\.rows.rows).filter { !proceduresOnly || $0.type == "procedure" }
                if rows.isEmpty {
                    // Over an empty list, so pulling down reads again.
                    List {}.overlay {
                        ContentUnavailableView {
                            Text("Nothing here yet.")
                        } actions: {
                            AskRufiButton(shell: shell)
                        }
                    }
                } else {
                    List {
                        if kind == "medicine_use", let today = shell.currentToday {
                            TodaySection(shell: shell, today: today)
                        }
                        if kind == "measurement" {
                            // By the day they were taken, newest first.
                            ForEach(groups) { group in
                                let day = Words.day(group)
                                Section {
                                    ForEach(group.rows.rows) { RowLine(shell: shell, row: $0, day: group.date) }
                                } header: {
                                    Text("\(day.name) · \(day.detail)")
                                }
                                .listRowBackground(shell.theme.surface)
                            }
                        } else {
                            Section {
                                ForEach(rows) { RowLine(shell: shell, row: $0) }
                            }
                            .listRowBackground(shell.theme.surface)
                        }
                    }
                }
            } else {
                Waiting(shell: shell, problem: shell.pageProblems[page])
            }
        }
        .refreshable {
            await shell.refreshPages(page == .medicines ? [.medicines, .today, .doses] : [page])
        }
    }
}

/// One row on a record page, which opens it.
struct RowLine: View {
    let shell: Shell
    let row: RecordRow
    /// A measurement's day, which its row doesn't say again.
    var day: String??

    var body: some View {
        if row.problem != nil {
            Text("Can't show this row.").foregroundStyle(.secondary)
        } else if let address = Words.address(of: row, person: shell.pairing.person.id) {
            Opens {
                Task { await shell.go(address) }
            } label: {
                RowCells(cells: cells)
            }
            .asks(shell, Chip(record: row.kind, id: row.id, label: Words.cells(row).title))
        } else {
            RowCells(cells: cells)
                .asks(shell, Chip(record: row.kind, id: row.id, label: Words.cells(row).title))
        }
    }

    private var cells: Words.Cells {
        var cells = Words.cells(row)
        if row.kind == "result" {
            // A measurement: its name and value apart, its date only where its day's doesn't say it.
            cells.title = [row.test, row.replaces == nil ? nil : "(amended)"].compactMap { $0 }.joined(separator: " ")
            cells.status = [Words.value(of: row), cells.status].filter { !$0.isEmpty }.joined(separator: " · ")
            if let day { cells.date = Words.measured(row, on: day) }
        }
        return cells
    }
}

/// One pull refreshes the list and every detail read on this screen.
/// An unchanged list (304) still needs a new attempt at the details.
struct DetailRefresh: ViewModifier {
    let shell: Shell
    let page: OfflinePage
    @State private var reload = 0

    func body(content: Content) -> some View {
        content
            .environment(\.detailReload, reload)
            .refreshable {
                let revision = shell.pages[page]?.revision
                await shell.refreshPages([page])
                if shell.pages[page]?.revision == revision { reload += 1 }
            }
    }
}

/// The primary content comes from the current list. Only the open screen
/// holds additional sources, tied to the revision that requested them.
struct DetailRead<Answer: Sendable, Content: View>: View {
    let shell: Shell
    let page: OfflinePage
    let load: (Shell) async throws(Door.Problem) -> Answer
    @ViewBuilder let content: (Answer?) -> Content

    private struct Version: Equatable {
        let page: UUID?
        let documents: UUID?
        let record: Int
        let connection: Int
        let compatible: Bool
        let retry: Int
    }

    private var version: Version {
        Version(page: shell.pages[page]?.revision, documents: shell.pages[.documents]?.revision,
                record: shell.recordRevision, connection: shell.fresh, compatible: shell.compatible, retry: retry)
    }

    @Environment(\.detailReload) private var retry
    @State private var last: (Version, Answer)?
    @State private var problem: (Version, String)?

    var body: some View {
        let current = version
        let online = shell.compatible && !shell.away
        content(last?.0 == current ? last?.1 : nil)
            .environment(\.detailProblem, online && problem?.0 == current ? problem?.1 : nil)
            .task(id: current) {
                guard online, last?.0 != current else { return }
                do throws(Door.Problem) {
                    let answer = try await load(shell)
                    guard !Task.isCancelled, current == version, !shell.ended else { return }
                    last = (current, answer)
                    problem = nil
                } catch {
                    guard !Task.isCancelled, current == version, !shell.ended else { return }
                    problem = error.shown.map { (current, $0) }
                }
            }
    }
}

extension EnvironmentValues {
    @Entry var detailReload = 0
    @Entry var detailProblem: String?
}

struct MissingSources: View {
    let shell: Shell
    @Environment(\.detailProblem) private var problem
    var body: some View {
        Section("Sources") {
            if shell.away || !shell.compatible { Text("Sources unavailable offline").foregroundStyle(.secondary) }
            else if let problem { Text(problem).foregroundStyle(.secondary) }
            else { ProgressView() }
        }
        .listRowBackground(shell.theme.surface)
    }
}

struct RecordRead<Content: View>: View {
    let shell: Shell
    let kind: String
    let id: String
    @ViewBuilder let content: (RecordRow, RecordDetail?, Date) -> Content

    var body: some View {
        let saved = shell.row(kind, id)
        let page = kind == "follow_up" ? OfflinePage.followUps :
            OfflinePage(rawValue: "record/\(saved.flatMap(Words.page) ?? kind)") ?? .labs
        DetailRead(shell: shell, page: page, load: { shell async throws(Door.Problem) in
            try await shell.read("record/\(kind)/\(id)")
        }) { (detail: RecordDetail?) in
            if let row = detail?.row ?? saved {
                content(row, detail, shell.pages[page]?.at ?? .distantPast)
            } else {
                Waiting(shell: shell, problem: nil)
            }
        }
        .modifier(DetailRefresh(shell: shell, page: page))
    }
}

/// A row opened: what it says, where it came from and every save to it.
struct RowView: View {
    let shell: Shell
    let screen: Screen
    let kind: String
    let id: String

    var body: some View {
        RecordRead(shell: shell, kind: kind, id: id) { row, detail, at in
            RowDetailList(shell: shell, row: row, detail: detail, now: at)
                .onChange(of: row, initial: true) { _, row in
                    shell.titled(screen, row.problem == nil ? Words.cells(row).title : "")
                }
        }
    }
}

private struct RowDetailList: View {
    let shell: Shell
    let row: RecordRow
    let detail: RecordDetail?
    let now: Date

    private var person: String { shell.pairing.person.id }
    private var surface: Color { shell.theme.surface }

    var body: some View {
        List {
            Section {
                if row.problem != nil {
                    Text("Can't show this row.").foregroundStyle(.secondary)
                } else {
                    RowCells(cells: Words.cells(row))
                    if let details = row.details { Text(details) }
                    if row.kind == "follow_up" { followUp(row) }
                    if row.kind == "result" {
                        let line = Words.entered(row, at: detail?.entered)
                        if !line.isEmpty { Text(line).font(.subheadline).foregroundStyle(.secondary) }
                    }
                }
            } footer: {
                if detail?.removed == true { Text("Removed from your health record.") }
            }
            .listRowBackground(surface)
            if row.kind == "medicine_use", row.problem == nil {
                MedicineTiming(row: row, now: now).listRowBackground(surface)
                if let doses = shell.doseHistory?.forMedicine(row.id),
                   row.times != nil || !doses.doses.doses.isEmpty {
                    MedicineDoses(doses: doses, today: shell.currentToday?.day).listRowBackground(surface)
                }
            }
            if row.kind == "result", let test = row.in_test {
                Section {
                    Opens { Task { await shell.go("/people/\(person)/tests/\(test)") } } label: {
                        Text("\(row.test ?? "This test") over time")
                    }
                }
                .listRowBackground(surface)
            }
            if let detail { DetailSections(shell: shell, detail: detail) }
            else { MissingSources(shell: shell) }
        }
    }

    /// A follow-up's due, its outcome when closed, and what it is about.
    @ViewBuilder
    private func followUp(_ row: RecordRow) -> some View {
        let closed = row.status == "done" || row.status == "dropped"
        if closed, let outcome = row.outcome { Text("Outcome: \(outcome)") }
        if let about = row.about { AboutLine(shell: shell, about: about, page: now) }
    }
}

/// A record's sources, its history, and the versions an amendment links.
struct DetailSections: View {
    let shell: Shell
    let detail: RecordDetail

    private var surface: Color { shell.theme.surface }

    var body: some View {
            Section("Sources") {
                if detail.sources.isEmpty {
                    Text("None kept: saved before Rufi kept sources.").foregroundStyle(.secondary)
                }
                ForEach(Array(detail.sources.enumerated()), id: \.offset) { _, source in
                    SourceLine(shell: shell, source: source)
                }
            }
            .listRowBackground(surface)
            Section("History") {
                if detail.history.isEmpty {
                    Text("No saves yet: it came before Rufi kept them.").foregroundStyle(.secondary)
                }
                ForEach(Array(detail.history.enumerated()), id: \.offset) { _, change in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Words.change(change))
                        ForEach(change.fields, id: \.field) { field in
                            Text("\(field.field) \(Words.value(field.before)) → \(Words.value(field.after))")
                                .font(.subheadline)
                        }
                        Text(Words.time(change.at)).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 2)
                }
            }
            .listRowBackground(surface)
            if let earlier = detail.replaces {
                Section("Replaces") {
                    Text("\(version(earlier)) \(Text("(the earlier version, kept)").foregroundStyle(.secondary))")
                }
                .listRowBackground(surface)
            }
            if let newer = detail.replacedBy {
                Section("Replaced by") { Text(version(newer)) }
                    .listRowBackground(surface)
            }
    }

    private func version(_ row: RecordRow) -> String {
        row.problem == nil ? Words.cells(row).title : "Can't show this row."
    }
}

/// Where a record came from, opening it when it's still there.
struct SourceLine: View {
    let shell: Shell
    let source: RecordSource

    private var person: String { shell.pairing.person.id }

    var body: some View {
        switch source.type {
        case "document":
            let place = "\(source.file ?? "") · page \(source.page ?? 0)"
            if source.deleted == true {
                Text("Document deleted (\(source.file ?? ""), page \(source.page ?? 0))").foregroundStyle(.secondary)
            } else {
                Opens { go("/people/\(person)/documents/\(source.document ?? "")\(source.page.map { "?page=\($0)" } ?? "")") } label: { Text(place) }
            }
        case "visit":
            if source.removed == true {
                Text("Visit removed (\(source.label ?? ""))").foregroundStyle(.secondary)
            } else {
                Opens { go("/people/\(person)/visits/\(source.visit ?? "")") } label: {
                    Text("Visit · \(source.label ?? "")")
                }
            }
        default:
            VStack(alignment: .leading, spacing: 2) {
                Text("You said: “\(source.text ?? "")”")
                if let at = source.at { Text(Words.time(at)).font(.subheadline).foregroundStyle(.secondary) }
            }
        }
    }

    private func go(_ path: String) {
        Task { await shell.go(path) }
    }
}

/// The record a follow-up is about, by its label and date, opening on its page.
struct AboutLine: View {
    let shell: Shell
    let about: RecordRow.About
    /// When the page was read: this reads with it, on a pull too.
    let page: Date
    @State private var read: About?
    @State private var failed = false

    /// The record named, and the one it is now: itself, or what amended it.
    struct About: Sendable {
        let named: RecordRow
        let now: RecordDetail
    }

    var body: some View {
        let shown = read
        let person = shell.pairing.person.id
        Group {
            if let row = shell.row(about.kind, about.id), let address = Words.address(of: row, person: person) {
                Opens { Task { await shell.go(address) } } label: { Text("About: \(Words.about(row, now: row))") }
            } else if let shown, shown.now.row.problem == nil,
               let address = Words.address(of: shown.now.row, person: shell.pairing.person.id) {
                let label = Words.about(shown.named, now: shown.now.row)
                if shown.now.removed {
                    Text("About: \(label) (removed from your health record)")
                } else {
                    Opens { Task { await shell.go(address) } } label: { Text("About: \(label)") }
                }
            } else {
                // While it reads, the row's place is held, so its read runs.
                Text(failed || shown != nil ? "About: a record Rufi can't show" : "About:")
                    .foregroundStyle(.secondary)
            }
        }
        .task(id: page) {
            read = nil
            guard shell.row(about.kind, about.id) == nil, shell.compatible, !shell.away else { return }
            do throws(Door.Problem) {
                let named: RecordDetail = try await shell.read("record/\(about.kind)/\(about.id)")
                // Each amendment in turn, to the current one.
                var now = named
                for _ in 0..<10 {
                    guard let newer = now.replacedBy, newer.problem == nil else { break }
                    now = try await shell.read("record/\(newer.kind)/\(newer.id)")
                }
                if !Task.isCancelled { read = About(named: named.row, now: now) }
            } catch {
                if error.shown != nil { failed = true }
            }
        }
    }
}

// MARK: Follow-ups

/// The person's follow-ups in the Mac's groups: what to do, and when.
struct FollowUpsView: View {
    let shell: Shell

    var body: some View {
        SavedList(shell: shell, page: .followUps) { (read: FollowUps, at: Date) in
            if read.groups.isEmpty {
                List {}.overlay {
                    ContentUnavailableView {
                        Text("Nothing to come back to yet. When a report or you mention a recheck, Rufi offers to add it here.")
                    } actions: {
                        AskRufiButton(shell: shell)
                    }
                }
            } else {
                List {
                    ForEach(read.groups, id: \.group) { group in
                        Section {
                            ForEach(group.rows.rows) { row in
                                FollowUpLine(shell: shell, group: group.group, row: row, now: at)
                            }
                        } header: {
                            Text(heading(group))
                        }
                        .listRowBackground(shell.theme.surface)
                    }
                }
            }
        }
    }

    private func heading(_ group: FollowUps.Group) -> String {
        let title = Words.headings[group.group] ?? group.group
        let count = group.rows.rows.count
        return group.group == "coming_up" ? "\(title) next 30 days · \(count)" : "\(title) \(count)"
    }
}

/// One follow-up: what, and when; its outcome when closed.
struct FollowUpLine: View {
    let shell: Shell
    let group: String
    let row: RecordRow
    let now: Date

    var body: some View {
        if row.problem != nil || row.kind != "follow_up" {
            Text("Can't show this row.").foregroundStyle(.secondary)
        } else {
            Opens {
                Task { await shell.go("/people/\(shell.pairing.person.id)/follow-ups?open=\(row.id)") }
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title ?? "").fontWeight(.semibold)
                    if group == "done" || group == "dropped", let outcome = row.outcome {
                        Text("Outcome: \(outcome)").font(.subheadline)
                    }
                    Text(Words.whenDue(group, row.due, now: now)).font(.subheadline).foregroundStyle(.secondary)
                }
                .padding(.vertical, 2)
            }
            .asks(shell, Chip(record: row.kind, id: row.id, label: row.title ?? ""))
        }
    }
}
