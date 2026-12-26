import SwiftUI

/// Vitals: each body measurement once, with its newest value.
struct VitalsView: View {
    let shell: Shell

    var body: some View {
        SavedList(shell: shell, page: .vitals) { (read: Vitals, _: Date) in
            if read.vitals.isEmpty {
                NothingYet(shell: shell)
            } else {
                List {
                    Section {
                        ForEach(read.vitals) { VitalLine(shell: shell, vital: $0) }
                    }
                    .listRowBackground(shell.theme.surface)
                }
            }
        }
    }
}

private struct VitalLine: View {
    let shell: Shell
    let vital: Vitals.Vital

    var body: some View {
        let newest = vital.newest
        let line = vital.line ?? []
        Opens { Task { await shell.go(shell.vitalPath(vital.key)) } } label: {
            TrendLine(title: vital.name, detail: [newest?.place, newest?.date.map(Words.printed)].compactMap(\.self).joined(separator: " · "),
                      points: line.count > 1 ? ChartMath.points(line) : vital.homePoints,
                      value: newest?.text ?? "", unit: newest?.unit, flag: newest?.flag)
        }
        .askable(shell, vital.test)
    }
}

/// A row with its small line: a test on Labs, a vital on Vitals.
struct TrendLine: View {
    let title: String
    let detail: String
    let points: [ChartPoint]
    var range: ChartRange?
    let value: String
    let unit: String?
    var flag: String?
    @Environment(Theme.self) private var theme
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if size.isAccessibilitySize {
            RecordLine(title: title, detail: detail) { ValueText(value: value, unit: unit, flag: flag) }
        } else {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body.weight(.medium)).foregroundStyle(theme.ink)
                    Text(detail).font(.footnote).foregroundStyle(theme.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if points.count > 1 { MiniTrend(points: points, range: range) }
                HStack(spacing: 6) {
                    FlagWord(flag: flag)
                    VStack(alignment: .trailing, spacing: 0) {
                        Text(value).font(.body.weight(.semibold).monospacedDigit()).foregroundStyle(theme.ink)
                        Text(unit ?? "").font(.caption2).foregroundStyle(theme.muted)
                    }
                }
                .fixedSize()
                .frame(minWidth: 58, alignment: .trailing)
            }
            .padding(.vertical, 2)
            .accessibilityElement(children: .combine)
        }
    }
}

/// A vital's page: the clinic's readings and home's on one chart, each with
/// its own latest value. `opened`: its key, its test's id, or a value's.
struct VitalView: View {
    let shell: Shell
    let screen: Screen
    let opened: String

    var body: some View {
        SavedList(shell: shell, page: .vitals) { (read: Vitals, _: Date) in
            if let vital = read.vitals.first(where: { vital in
                vital.key == opened || vital.test?.id == opened || vital.values?.contains { $0.row.id == opened } == true
            }) {
                page(vital)
                    .toolbar { AskTool(shell: shell, row: vital.test) }
                    .onAppear { shell.titled(screen, vital.name) }
            } else {
                List {}.overlay { Text("There is nothing here now.").foregroundStyle(.secondary) }
            }
        }
    }

    private func page(_ vital: Vitals.Vital) -> some View {
        let values = vital.values ?? []
        let rows = values.map(\.row)
        let clinicUnit = vital.clinic.flatMap { Words.inTest($0, unit: vital.unit).unit }
        let visibleUnit = clinicUnit ?? (vital.home.isEmpty ? nil : vital.unit)
        let headlineUnits: [String?] = [clinicUnit, vital.home.isEmpty ? nil : vital.unit].filter { $0 != nil }
        let common = Words.commonRowUnit(rows, testUnit: vital.unit, visibleUnit: visibleUnit)
        let showChartUnit = Words.chartUnitLabel(chartUnit: vital.unit, headlineUnits: headlineUnits) != nil
        let input = ChartInput(points: ChartMath.points(vital.line ?? []), home: vital.homePoints,
                               range: ChartMath.range(rows, unit: vital.unit))
        return List {
            Section {
                VStack(alignment: .leading, spacing: 14) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .top, spacing: 36) { heroes(vital) }
                        VStack(alignment: .leading, spacing: 10) { heroes(vital) }
                    }
                    if input.points.count + input.home.count > 1 {
                        LabChart(input: input, unit: vital.unit, showUnit: showChartUnit, both: vital.both)
                    }
                }
                .padding(.vertical, 6)
            }
            .listRowBackground(shell.theme.surface)
            if !values.isEmpty {
                Section(vital.both ? "At the clinic" : Words.plural(values.count, "value", "values")) {
                    ForEach(values, id: \.row.id) { ValueLine(shell: shell, value: $0, unit: vital.unit, commonUnit: common) }
                }
                .listRowBackground(shell.theme.surface)
            }
            if !vital.home.isEmpty {
                let shown = vital.home.prefix(7)
                Section {
                    ForEach(shown) { reading in
                        RecordLine(title: Words.printed(reading.at), detail: reading.device ?? "") {
                            ValueText(value: reading.text, unit: vital.unit)
                        }
                    }
                } header: {
                    SectionTitle(title: "At home", note: vital.home.count > shown.count ? "Latest \(shown.count) of \(vital.home.count) readings"
                        : Words.plural(vital.home.count, "reading", "readings"))
                }
                .listRowBackground(shell.theme.surface)
            }
        }
    }

    @ViewBuilder private func heroes(_ vital: Vitals.Vital) -> some View {
        if let clinic = vital.clinic {
            let shown = Words.inTest(clinic, unit: vital.unit)
            HeroValue(value: shown.value, unit: shown.unit, flag: clinic.flag,
                      under: [vital.both ? "Clinic" : nil, Words.printed(clinic.measured), shown.written].compactMap(\.self).joined(separator: " · "))
        }
        if let home = vital.home.first {
            HeroValue(value: home.text, unit: vital.unit, under: "Home · \(Words.printed(String(home.at.prefix(10))))")
        }
    }
}

extension Shell {
    func vitalPath(_ id: String) -> String { path("record/measurement") + "?open=\(id)" }
}

extension View {
    /// Ask Rufi on a row that is a record, by touch and hold.
    @ViewBuilder func askable(_ shell: Shell, _ row: RecordRow?) -> some View {
        if let row, row.problem == nil { asks(shell, Chip(record: row.kind, id: row.id, label: Words.cells(row).title)) } else { self }
    }
}

/// Ask Rufi about the record the page is of: its chip goes in the chat's box.
struct AskTool: ToolbarContent {
    let shell: Shell
    let row: RecordRow?

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            if let row, row.problem == nil {
                Button("Ask Rufi", systemImage: "message") {
                    Task { await shell.ask([Chip(record: row.kind, id: row.id, label: Words.cells(row).title)]) }
                }
            }
        }
    }
}

/// A page of the record with nothing on it, over an empty list, so pulling
/// down reads again.
struct NothingYet: View {
    let shell: Shell

    var body: some View {
        List {}.overlay {
            ContentUnavailableView {
                Text("Nothing here yet.")
            } actions: {
                AskRufiButton(shell: shell)
            }
        }
    }
}
