import SwiftUI

// A health thread: a test the person follows, with the condition it is
// about, the medicines taken for it, its visits and what comes next, on one
// timeline. It shows what the record holds side by side and says nothing of
// cause. My Health leads with each at a glance.

/// The threads on My Health. Nothing while there are none.
struct ThreadsCard: View {
    let shell: Shell

    var body: some View {
        let threads = (shell.threads ?? []).filter { $0.thread.problem == nil }
        if !threads.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Text("Threads").font(.headline).foregroundStyle(shell.theme.ink)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 6)
                ForEach(threads) { thread in
                    Divider().padding(.leading, 16)
                    Opens { Task { await shell.go(shell.path("threads/\(thread.id)")) } } label: {
                        TrendLine(title: thread.thread.name ?? "", detail: thread.about,
                                  points: ChartMath.points(thread.main?.line ?? []), range: thread.range,
                                  value: thread.latest?.value ?? "", unit: thread.latest?.unit, flag: thread.latest?.flag)
                    }
                    .askable(shell, thread.thread)
                    .padding(.horizontal, 16).padding(.vertical, 8)
                }
            }
            .padding(.bottom, 4)
            .focusCard(shell.theme)
        }
    }
}

extension ThreadSummary.Main {
    /// The main test's newest value, when it can be shown.
    nonisolated var shown: RecordRow? { latest.flatMap { $0.problem == nil && $0.kind == "result" ? $0 : nil } }
    nonisolated var range: ChartRange? { ChartMath.range([latest].compactMap(\.self), unit: test.unit) }
}

extension ThreadSummary {
    nonisolated var latest: RecordRow? { main?.shown }
    nonisolated var range: ChartRange? { main?.range }

    /// Its test, and what comes next: "TSH · Dr Iyer 30 Dec".
    nonisolated var about: String {
        let next = next.flatMap { row -> String? in
            guard row.problem == nil else { return nil }
            let date = row.kind == "visit" ? row.date?.date : row.due?.day
            let name = row.kind == "visit" ? row.doctor ?? row.reason ?? "Visit" : row.title ?? "Follow-up"
            return [name, date.map { Words.monthDay(String($0.prefix(10))) }].compactMap(\.self).joined(separator: ", ")
        }
        return [main?.test.name == thread.name ? nil : main?.test.name, next].compactMap(\.self).joined(separator: " · ")
    }
}

/// A moment in a thread: a value, a visit, a follow-up done.
nonisolated struct ThreadMoment: Equatable, Identifiable, Sendable {
    let id: String
    let date: String
    let title: String
    let detail: String
    /// The record it opens.
    let row: RecordRow?

    /// What happened, newest first: the main test's values, the visits, the
    /// care and the follow-ups done. A record with no day isn't placed.
    static func of(_ page: ThreadPage) -> [ThreadMoment] {
        let test = page.main?.test
        let values = (page.main?.line ?? []).map { value in
            ThreadMoment(id: "value-\(value.measured.date)-\(value.value)", date: value.measured.date,
                         title: [test?.name, value.value, test?.unit].compactMap(\.self).joined(separator: " "),
                         detail: value.flag ?? "", row: test)
        }
        let records = page.records.rows.compactMap { row -> ThreadMoment? in
            guard row.problem == nil else { return nil }
            let cells = Words.cells(row)
            switch row.kind {
            case "visit" where row.status != "planned" && row.status != "cancelled":
                return row.date.map { ThreadMoment(id: row.id, date: $0.date, title: row.reason ?? cells.title,
                                                   detail: row.reason == nil ? "" : cells.title, row: row) }
            case "care_event" where row.status != "not_done":
                return row.date.map { ThreadMoment(id: row.id, date: $0.date, title: cells.title, detail: cells.detail, row: row) }
            default: return nil
            }
        }
        return (values + records).enumerated()
            .sorted { $0.element.date == $1.element.date ? $0.offset < $1.offset : $0.element.date > $1.element.date }
            .map(\.element)
    }
}

extension ThreadPage {
    /// The thread's visits that happened, by why: lines across the chart.
    nonisolated var marks: [ChartMark] {
        records.rows.compactMap { row in
            guard row.problem == nil, row.kind == "visit", row.status == "completed", let date = row.date else { return nil }
            return ChartMark(date: date.date, name: row.reason ?? Words.cells(row).title)
        }
    }

    /// Its medicines under the chart, those taken now first.
    nonisolated var tracks: [ChartTrack] {
        records.rows.filter { $0.problem == nil && $0.kind == "medicine_use" }.enumerated()
            .sorted { one, two in
                let now = (one.element.status == "current", two.element.status == "current")
                if now.0 != now.1 { return now.0 }
                let started = (one.element.started?.date ?? "", two.element.started?.date ?? "")
                return started.0 == started.1 ? one.offset < two.offset : started.0 < started.1
            }
            .map { ChartTrack($0.element) }
    }
}

extension ChartTrack {
    /// A medicine's course: a bar only over days the record knows. One that
    /// stopped or paused with no last day has none, and its words say so.
    nonisolated init(_ row: RecordRow) {
        let current = row.status == "current"
        let to = row.ended ?? (current ? row.until : nil)
        let status = (current ? row.started == nil : row.ended == nil) ? Words.status[row.status ?? ""] : nil
        let dates = current || row.started == nil || row.ended != nil ? Words.span(row.started, to)
            : Words.printed(row.started).map { "started \($0)" }
        self.init(name: Words.cells(row).title, note: [status, dates].compactMap(\.self).joined(separator: ", "),
                  from: current || to != nil ? row.started?.date : nil, to: to?.date)
    }
}

/// A thread opened: its main test over its medicines and visits, then what
/// comes next and what happened, and its other records.
struct ThreadView: View {
    let shell: Shell
    let screen: Screen
    let id: String

    private var theme: Theme { shell.theme }

    var body: some View {
        let saved = shell.threads?.first { $0.id == id }
        DetailRead(shell: shell, page: .threads, load: { shell async throws(Door.Problem) in
            try await shell.read("threads/\(id)")
        }) { (page: ThreadPage?) in
            // Offline, what My Health holds of it.
            if let page = page ?? saved.map(ThreadPage.init) {
                if page.thread.problem == nil {
                    thread(page)
                        .toolbar { AskTool(shell: shell, row: page.thread) }
                        .onAppear { shell.titled(screen, page.thread.name ?? "") }
                } else {
                    List {}.overlay { Text("Can't show this row.").foregroundStyle(.secondary) }
                }
            } else {
                Waiting(shell: shell, problem: nil)
            }
        }
        .modifier(DetailRefresh(shell: shell, page: .threads))
    }

    private func thread(_ page: ThreadPage) -> some View {
        List {
            if let main = page.main, main.test.problem == nil {
                Section {
                    VStack(alignment: .leading, spacing: 12) {
                        let headlineUnit = main.shown.flatMap { Words.inTest($0, unit: main.test.unit).unit }
                        if let latest = main.shown {
                            let shown = Words.inTest(latest, unit: main.test.unit)
                            HeroValue(value: shown.value, unit: shown.unit, flag: latest.flag,
                                      under: [main.test.name, Words.printed(latest.measured), shown.written].compactMap(\.self).joined(separator: " · "))
                        }
                        LabChart(input: ChartInput(points: ChartMath.points(main.line), range: main.range, marks: page.marks,
                                                   tracks: page.tracks, today: shell.currentToday?.day),
                                 unit: main.test.unit,
                                 showUnit: Words.chartUnitLabel(chartUnit: main.test.unit, headlineUnits: [headlineUnit]) != nil,
                                 height: 210)
                    }
                    .padding(.vertical, 6)
                } header: {
                    let about = page.conditions.rows.filter { $0.problem == nil }.map { condition in
                        [condition.name, Words.printed(condition.recognised).map { "since \($0)" }].compactMap(\.self).joined(separator: ", ")
                    }
                    if !about.isEmpty { Text(about.joined(separator: " · ")).font(.subheadline).foregroundStyle(theme.muted) }
                }
                .listRowBackground(theme.surface)
            }
            Section {
                Timeline(shell: shell, next: page.next, moments: ThreadMoment.of(page)).padding(.vertical, 8)
            }
            .listRowBackground(theme.surface)
            if !page.tests.isEmpty {
                Section("Tests") {
                    ForEach(page.tests, id: \.test.id) { test in
                        Opens { open(test.test) } label: {
                            RecordLine(title: test.test.name ?? "", detail: Words.printed(test.latest.measured) ?? "") {
                                ValueText(value: test.latest.value ?? "", unit: test.latest.unit, flag: test.latest.flag)
                            }
                        }
                    }
                }
                .listRowBackground(theme.surface)
            }
            let others = page.records.rows.filter { row in
                row.problem == nil && row.id != page.next?.id && !["visit", "care_event"].contains(row.kind)
            }
            if !others.isEmpty {
                Section("In this thread") {
                    ForEach(others) { row in
                        Opens { open(row) } label: {
                            RecordLine(title: Words.cells(row).title, detail: Words.noun(row),
                                       fact: row.kind == "medicine_use" ? ChartTrack(row).note : Words.cells(row).date)
                        }
                        .askable(shell, row)
                    }
                }
                .listRowBackground(theme.surface)
            }
        }
    }

    private func open(_ row: RecordRow) {
        if let address = Words.address(of: row, person: shell.pairing.person.id) { Task { await shell.go(address) } }
    }
}

extension ThreadPage {
    /// A thread as My Health holds it, while its page can't be read.
    init(_ saved: ThreadSummary) {
        self.init(thread: saved.thread, main: saved.main, conditions: saved.conditions, next: saved.next, tests: [],
                  records: saved.medicines)
    }
}

/// What comes next, then what happened, newest first, each on its day.
private struct Timeline: View {
    let shell: Shell
    let next: RecordRow?
    let moments: [ThreadMoment]
    @Environment(\.dynamicTypeSize) private var size
    @ScaledMetric(relativeTo: .footnote) private var dates = 82.0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let next, next.problem == nil {
                let words = next.kind == "visit" ? Words.visitWords(next, now: .now)
                    : (title: Words.cells(next).title, detail: due(next))
                line(date: "Next", title: words.title, detail: words.detail, row: next, filled: false, last: moments.isEmpty)
            }
            ForEach(moments) { moment in
                line(date: Words.printed(String(moment.date.prefix(10))), title: moment.title, detail: moment.detail,
                     row: moment.row, filled: true, last: moment == moments.last)
            }
        }
    }

    private func due(_ next: RecordRow) -> String {
        let date = Words.cells(next).date
        guard let day = next.due?.day, let today = shell.currentToday?.day, day < today.prefix(day.count) else { return date }
        return "Was due \(date)"
    }

    private func line(date: String, title: String, detail: String, row: RecordRow?, filled: Bool, last: Bool) -> some View {
        let theme = shell.theme
        return Button {
            if let address = row.flatMap({ Words.address(of: $0, person: shell.pairing.person.id) }) { Task { await shell.go(address) } }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                if !size.isAccessibilitySize {
                    Text(date).font(.footnote.monospacedDigit()).foregroundStyle(theme.muted)
                        .frame(width: dates, alignment: .trailing).padding(.top, 2)
                }
                VStack(spacing: 0) {
                    Circle().fill(filled ? theme.accent : theme.surface)
                        .overlay { Circle().strokeBorder(theme.accent, lineWidth: 1.5) }
                        .frame(width: 9, height: 9).padding(.top, 6)
                    if !last { Rectangle().fill(theme.line).frame(width: 1).frame(maxHeight: .infinity) }
                }
                VStack(alignment: .leading, spacing: 1) {
                    if size.isAccessibilitySize { Text(date).font(.footnote).foregroundStyle(theme.muted) }
                    Text(title).font(.subheadline.weight(.medium)).foregroundStyle(theme.ink)
                    if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(theme.muted) }
                }
                .multilineTextAlignment(.leading)
                .padding(.bottom, last ? 0 : 14)
                Spacer(minLength: 0)
            }
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}
