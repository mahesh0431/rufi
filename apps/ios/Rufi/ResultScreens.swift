import SwiftUI

// Labs, a test's page and a visit's page, drawn here (NativePage). Each
// value is a row, newest first, as the Mac lists them, under the test's
// chart (LabChart).

/// Labs: each test once, by section, with its latest value as printed.
struct LabResultsView: View {
    let shell: Shell

    var body: some View {
        SavedList(shell: shell, page: .labs) { (read: LabResults, _: Date) in
            if read.sections.isEmpty {
                NothingYet(shell: shell)
            } else {
                List {
                    ForEach(Array(read.sections.enumerated()), id: \.offset) { _, section in
                        Section(section.section ?? "Other tests") {
                            ForEach(section.tests, id: \.test.id) { TestLine(shell: shell, test: $0) }
                        }
                        .listRowBackground(shell.theme.surface)
                    }
                }
            }
        }
    }
}

/// A test on Labs: its latest value as printed, the lab's own word, and a
/// small line of its values.
private struct TestLine: View {
    let shell: Shell
    let test: LabResults.Test

    var body: some View {
        let latest = test.latest
        if test.test.problem != nil || latest.problem != nil {
            Text("Can't show this row.").foregroundStyle(.secondary)
        } else {
            let page = shell.pages[.labs]?.index.tests[test.test.id]
            Opens { Task { await shell.go(shell.path("tests/\(test.test.id)")) } } label: {
                TrendLine(title: test.test.name ?? "", detail: Words.printed(latest.measured) ?? "No date",
                          points: ChartMath.points(page?.line ?? []),
                          range: ChartMath.range(page?.values.map(\.row) ?? [], unit: test.test.unit),
                          value: latest.value ?? "", unit: latest.unit, flag: latest.flag)
            }
            .askable(shell, test.test)
        }
    }
}

/// A test's page: its values, newest first, each opening as a row; then the
/// test's own sources and history.
struct TestView: View {
    let shell: Shell
    let screen: Screen
    let id: String

    var body: some View {
        Group {
            if let page = shell.pages[.labs]?.index.tests[id] {
                test(page)
            } else {
                DetailRead(shell: shell, page: .labs, load: { shell async throws(Door.Problem) in
                    try await shell.read("tests/\(id)")
                }) { (page: TestPage?) in
                    if let page { test(page) }
                    else { Waiting(shell: shell, problem: nil) }
                }
            }
        }
        .modifier(DetailRefresh(shell: shell, page: .labs))
    }

    @ViewBuilder private func test(_ page: TestPage) -> some View {
        if page.test.problem != nil || page.test.kind != "test" {
            List {}.overlay { Text("Can't show this test.").foregroundStyle(.secondary) }
        } else if page.test.category == "measurement" {
            // A body measurement is on Vitals, with the readings from home.
            VitalView(shell: shell, screen: screen, opened: id)
        } else {
            let rows = page.values.map(\.row)
            let latest = rows.first(where: { $0.problem == nil && $0.kind == "result" })
            let visibleUnit = latest.map { Words.inTest($0, unit: page.test.unit).unit } ?? nil
            let common = Words.commonRowUnit(rows, testUnit: page.test.unit, visibleUnit: visibleUnit)
            List {
                if let latest {
                    let shown = Words.inTest(latest, unit: page.test.unit)
                    Section {
                        VStack(alignment: .leading, spacing: 12) {
                            HeroValue(value: shown.value, unit: shown.unit, flag: latest.flag,
                                      under: [Words.printed(latest.measured) ?? "No date", shown.written]
                                        .compactMap(\.self).joined(separator: " · "))
                            if let line = page.line, line.count > 1 {
                                LabChart(input: ChartInput(points: ChartMath.points(line), range: ChartMath.range(rows, unit: page.test.unit)),
                                         unit: page.test.unit,
                                         showUnit: Words.chartUnitLabel(chartUnit: page.test.unit, headlineUnits: [shown.unit]) != nil)
                            }
                        }
                        .padding(.vertical, 6)
                    }
                    .listRowBackground(shell.theme.surface)
                }
                Section {
                    if page.values.isEmpty {
                        Text("No values in your health record now.").foregroundStyle(.secondary)
                    }
                    ForEach(page.values, id: \.row.id) { ValueLine(shell: shell, value: $0, unit: page.test.unit, commonUnit: common) }
                } header: {
                    Text(Words.plural(page.values.count, "value", "values"))
                }
                .listRowBackground(shell.theme.surface)
                DetailRead(shell: shell, page: .labs, load: { shell async throws(Door.Problem) in
                    try await shell.read("record/test/\(id)")
                }) { (detail: RecordDetail?) in
                    if let detail { DetailSections(shell: shell, detail: detail) }
                    else { MissingSources(shell: shell) }
                }
            }
            .toolbar { AskTool(shell: shell, row: page.test) }
            .onChange(of: page.test.name, initial: true) { _, name in shell.titled(screen, name ?? "") }
        }
    }
}

/// One value on a test's page: its date, where it came from and its value,
/// with what was first printed when the lab amended it. It opens as a row.
struct ValueLine: View {
    let shell: Shell
    let value: TestPage.Value
    let unit: String?
    var commonUnit: String?
    @State private var read: RecordDetail?
    @State private var first: RecordDetail?
    @State private var opened = true

    var body: some View {
        let row = value.row
        let theme = shell.theme
        if row.problem != nil || row.kind != "result" {
            Text("Can't show this row.").foregroundStyle(.secondary)
        } else {
            let shown = Words.inTest(row, unit: unit)
            let rowUnit = Words.rowUnit(shown: shown.unit, common: commonUnit)
            let source = Self.source(read)
            VStack(alignment: .leading, spacing: 6) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        date(row)
                        from(row, source)
                        Spacer(minLength: 6)
                        ValueText(value: shown.value, unit: rowUnit, flag: row.flag)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 8) {
                            date(row)
                            Spacer(minLength: 6)
                            ValueText(value: shown.value, unit: rowUnit, flag: row.flag)
                        }
                        from(row, source)
                    }
                }
                let notes = [row.context, shown.written].compactMap(\.self).joined(separator: " · ")
                if !notes.isEmpty { Text(notes).font(.footnote).foregroundStyle(theme.muted) }
                if row.replaces != nil { amended(row) }
            }
            .padding(.vertical, 3)
            .contentShape(.rect)
            .onTapGesture(perform: open)
            .accessibilityAction(named: "Open", open)
            .askable(shell, row)
            .task(id: row.id) {
                // What the list doesn't say: which page it is on, or when it was said.
                guard shell.document(row.document)?.pageCount != 1 else { return }
                read = await shell.source(of: row.id)
            }
            .task(id: row.replaces) {
                if let replaced = row.replaces { first = await shell.source(of: replaced) }
            }
        }
    }

    private func open() {
        if let address = Words.address(of: value.row, person: shell.pairing.person.id) { Task { await shell.go(address) } }
    }

    private func date(_ row: RecordRow) -> some View {
        Text(Words.printed(row.measured) ?? "No date").font(.subheadline.weight(.medium)).foregroundStyle(shell.theme.ink).fixedSize()
    }

    /// Its report before the message that asked for the save.
    private static func source(_ detail: RecordDetail?) -> RecordSource? {
        detail?.sources.first { $0.type == "document" } ?? detail?.sources.first
    }

    @ViewBuilder private func from(_ row: RecordRow, _ source: RecordSource?) -> some View {
        if let source { SourceChip(shell: shell, source: source) }
        else if let document = row.document { DocumentChip(shell: shell, id: document, file: value.report?.issuer) }
        else { SourceLabel(symbol: "bubble.left", text: "Chat", opens: false) }
    }

    /// What the lab first printed, and the report it was on.
    @ViewBuilder private func amended(_ row: RecordRow) -> some View {
        let theme = shell.theme
        Button { withAnimation(.snappy) { opened.toggle() } } label: {
            HStack(spacing: 4) {
                Text("Amended")
                Image(systemName: "chevron.down").imageScale(.small).rotationEffect(.degrees(opened ? 180 : 0))
            }
            .font(.caption.weight(.medium)).foregroundStyle(theme.accentInk)
            .padding(.vertical, 8).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, -8)
        .accessibilityValue(opened ? "Expanded" : "Collapsed")
        if opened, let first, first.row.problem == nil {
            VStack(alignment: .leading, spacing: 8) {
                Text("\(Text(first.row.value ?? "").strikethrough()) → \(Text(row.value ?? "").fontWeight(.semibold))")
                    .font(.subheadline.monospacedDigit()).foregroundStyle(theme.ink)
                    .accessibilityLabel("First printed as \(first.row.value ?? ""), corrected to \(row.value ?? "")")
                if let report = Self.source(first) { SourceChip(shell: shell, source: report) }
            }
        }
    }
}

extension Shell {
    /// A result with its sources, kept in memory once read; none out of reach.
    func source(of result: String) async -> RecordDetail? {
        let path = "record/result/\(result)"
        if let kept = kept[path] as? RecordDetail { return kept }
        guard compatible, !away, let detail: RecordDetail = try? await read(path) else { return nil }
        kept[path] = detail
        return detail
    }
}

/// A visit's page: when and where, the doctor's words, what was saved from
/// it, and its own sources and history.
struct VisitView: View {
    let shell: Shell
    let screen: Screen
    let id: String

    var body: some View {
        RecordRead(shell: shell, kind: "visit", id: id) { row, detail, _ in
            if row.problem != nil || row.kind != "visit" {
                List {}.overlay { Text("Can't show this visit.").foregroundStyle(.secondary) }
            } else {
                List {
                    Section {
                        RowCells(cells: Words.Cells(title: Words.cells(row).title, detail: Words.visitWhen(row)))
                    } footer: {
                        if detail?.removed == true { Text("Removed from your health record.") }
                    }
                    .listRowBackground(shell.theme.surface)
                    if let written = row.as_written {
                        Section("The doctor's words") { AsWritten(text: written) }
                            .listRowBackground(shell.theme.surface)
                    }
                    if let detail {
                        Section("From this visit") {
                            let saved = detail.fromVisit?.rows ?? []
                            if saved.isEmpty {
                                Text("Nothing saved from this visit yet.").foregroundStyle(.secondary)
                            }
                            ForEach(saved) { SavedLine(shell: shell, row: $0) }
                        }
                        .listRowBackground(shell.theme.surface)
                        DetailSections(shell: shell, detail: detail)
                    } else { MissingSources(shell: shell) }
                }
                .onAppear { shell.titled(screen, Words.cells(row).title) }
            }
        }
    }
}

/// A record saved from a visit: what it is, its name and status; it opens
/// on its page.
private struct SavedLine: View {
    let shell: Shell
    let row: RecordRow

    var body: some View {
        if row.problem != nil {
            Text("Can't show this row.").foregroundStyle(.secondary)
        } else {
            let cells = Words.cells(row)
            let label = VStack(alignment: .leading, spacing: 2) {
                Text(Words.noun(row)).font(.subheadline).foregroundStyle(.secondary)
                HStack(alignment: .firstTextBaseline) {
                    Text(cells.title).fontWeight(.semibold)
                    Spacer(minLength: 8)
                    Text(cells.status).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 2)
            if let address = Words.address(of: row, person: shell.pairing.person.id) {
                Opens { Task { await shell.go(address) } } label: { label }
            } else {
                label
            }
        }
    }
}
