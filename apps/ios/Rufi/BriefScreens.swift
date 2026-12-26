import SwiftUI
import UIKit

/// A visit brief as `GET /api/people/:personId/briefs/:briefId` answers it
/// (`packages/contracts/src/briefs.ts`).
nonisolated struct BriefPage: Decodable, Equatable, Sendable {
    let brief: VisitBrief
}

/// One saved visit brief in `GET /api/people/:personId/briefs`.
nonisolated struct BriefSummary: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let createdAt: String
    let recordVersion: Int
    let changedSince: Bool
    let citedCount: Int
    let chartCount: Int
    let body: VisitBrief?

    private enum CodingKeys: CodingKey {
        case id, title, createdAt, recordVersion, changedSince, citedCount, chartCount, markdown
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        recordVersion = try c.decode(Int.self, forKey: .recordVersion)
        changedSince = try c.decode(Bool.self, forKey: .changedSince)
        citedCount = try c.decode(Int.self, forKey: .citedCount)
        chartCount = try c.decode(Int.self, forKey: .chartCount)
        body = c.contains(.markdown) ? try VisitBrief(from: decoder, summary: true) : nil
    }
}

nonisolated struct BriefList: Decodable, Equatable, Sendable {
    let briefs: [BriefSummary]
}

nonisolated struct VisitBrief: Decodable, Equatable, Sendable {
    struct Source: Decodable, Equatable, Sendable {
        struct Record: Decodable, Equatable, Sendable {
            let kind: String
            let id: String
        }

        let kind: String
        let what: String
        let from: String
        /// The same two without the person's chat words, for Copy. An earlier
        /// Rufi on the Mac doesn't say them.
        let whatToShare: String?
        let fromToShare: String?
        let changedSince: Bool
        let record: Record?

        /// Where this cited record opens on the iPhone, or `nil` when removed
        /// or Mac-only (such as `profile`).
        func address(for person: String) -> String? {
            guard let record else { return nil }
            let at = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
            let id = record.id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? record.id
            let segment = record.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? record.id
            switch record.kind {
            case "follow_up":
                return "/people/\(at)/follow-ups?open=\(id)"
            case "visit":
                return "/people/\(at)/visits/\(segment)"
            case "none_known":
                return "/people/\(at)/record/allergy?open=\(id)&kind=none_known"
            case "result":
                return "/people/\(at)/record/result?open=\(id)"
            case let kind where NativePage.kinds.contains(kind):
                return "/people/\(at)/record/\(kind)?open=\(id)"
            default:
                return nil
            }
        }
    }

    struct TrendChart: Decodable, Equatable, Sendable {
        struct Point: Decodable, Equatable, Sendable {
            let date: String
            let value: Double
            let secondValue: Double?
            let label: String?
            let flag: String?
        }

        struct Reference: Decodable, Equatable, Sendable {
            let low: Double?
            let high: Double?
            let label: String?
        }

        let title: String
        let unit: String?
        let testId: String?
        let reference: Reference?
        let points: [Point]
    }

    let id: String
    let createdAt: String
    let origin: String
    let markdown: String
    let changedSince: Bool
    let charts: [TrendChart]?
    let sources: [Source]
    let sourcesAvailable: Bool

    private enum CodingKeys: String, CodingKey {
        case id, createdAt, origin, markdown, changedSince, charts, sources
    }

    /// Tolerant wrapper so one malformed chart element never breaks decoding the brief or valid sibling charts.
    private struct LossyChart: Decodable {
        let value: TrendChart?
        init(from decoder: any Decoder) {
            value = try? TrendChart(from: decoder)
        }
    }

    init(from decoder: any Decoder) throws {
        try self.init(from: decoder, summary: false)
    }

    init(from decoder: any Decoder, summary: Bool) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        origin = try c.decode(String.self, forKey: .origin)
        markdown = try c.decode(String.self, forKey: .markdown)
        changedSince = try c.decode(Bool.self, forKey: .changedSince)
        sourcesAvailable = !summary
        sources = summary ? [] : try c.decode([Source].self, forKey: .sources)
        if let rawCharts = try? c.decodeIfPresent([LossyChart].self, forKey: .charts) {
            let valid = rawCharts.compactMap(\.value).filter {
                $0.points.count >= 2 && $0.points.allSatisfy { p in
                    p.value.isFinite && (p.secondValue?.isFinite ?? true)
                }
            }
            charts = valid.isEmpty ? nil : valid
        } else {
            charts = nil
        }
    }

    /// What the page, Copy and the PDF say once the record changed
    /// (`BRIEF_CHANGED` in `packages/contracts/src/briefs.ts`).
    static let changedNotice = "The record changed since this brief was made. The brief stays as it was; ask Rufi in the chat for a new one to include the changes."

    /// Plain text for Copy: provenance line, record-changed notice, brief
    /// body, optional trends, and Sources, matching `apps/web/src/brief-text.ts`.
    /// It goes to other people, so a source never quotes the person's chat.
    var plainText: String {
        var sections = ["Visit brief\n\(origin)"]
        if changedSince { sections.append(Self.changedNotice) }
        sections.append(markdown)
        if let charts, !charts.isEmpty {
            let chartLines = charts.map { chart in
                let unit = chart.unit.flatMap { $0.isEmpty ? nil : " (\($0))" } ?? ""
                let series = chart.points
                    .map { point in
                        let val = point.label ?? Self.formatPointValue(point)
                        return "\(point.date): \(val)"
                    }
                    .joined(separator: ", ")
                return "- \(chart.title)\(unit): \(series)"
            }
            sections.append((["Trends"] + chartLines).joined(separator: "\n"))
        }
        let lines = sources.map { source in
            // Without the words to share, a visit's name can be the person's own.
            let what = source.whatToShare ?? (source.kind == "Visit" ? nil : source.what)
            return "- \(source.kind)" + (what.map { ": \($0)" } ?? "") + (source.changedSince ? ", changed since" : "")
                + (source.fromToShare.map { " (\($0))" } ?? "")
        }
        sections.append((["Sources"] + lines).joined(separator: "\n"))
        return sections.joined(separator: "\n\n")
    }

    private static func formatPointValue(_ point: TrendChart.Point) -> String {
        if let second = point.secondValue {
            return "\(formatNumber(point.value))/\(formatNumber(second))"
        }
        return formatNumber(point.value)
    }

    static func formatNumber(_ value: Double) -> String {
        guard value.isFinite else { return "" }
        let absVal = abs(value)
        if absVal == 0 { return "0" }
        if absVal >= 1e9 || absVal < 1e-4 {
            return String(format: "%.3g", value)
        }
        if absVal >= 1000 {
            let rounded = value.rounded()
            if let exact = Int(exactly: rounded) { return String(exact) }
            return String(format: "%.0f", rounded)
        }
        let decimals = absVal < 1 ? 4 : 2
        let factor = pow(10.0, Double(decimals))
        let rounded = (value * factor).rounded() / factor
        if let exact = Int(exactly: rounded) { return String(exact) }
        return String(rounded)
    }
}

/// Newest-first list of saved visit briefs (`GET /api/people/:personId/briefs`),
/// opening existing `BriefView` for each brief.
struct BriefsListView: View {
    let shell: Shell

    var body: some View {
        SavedList(shell: shell, page: .briefs) { (list: BriefList, _: Date) in
            if list.briefs.isEmpty {
                List {}
                    .overlay {
                        ContentUnavailableView {
                            Label("No visit briefs yet", systemImage: "doc.richtext")
                        } description: {
                            Text("Ask Rufi to prepare a visit brief before an appointment.")
                        } actions: {
                            Button("Ask Rufi", systemImage: "bubble.left.and.bubble.right") {
                                Task {
                                    await shell.ask([], text: "Prepare a visit brief for my next appointment.")
                                }
                            }
                            .buttonStyle(.borderedProminent)
                        }
                    }
            } else {
                List {
                    Section {
                        ForEach(list.briefs) { brief in
                            Opens {
                                Task { await shell.go(shell.path("briefs/\(brief.id)")) }
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(brief.title)
                                        .font(.body.weight(.semibold))
                                        .foregroundStyle(shell.theme.ink)
                                        .lineLimit(2)
                                    Text(metaLine(for: brief))
                                        .font(.subheadline)
                                        .foregroundStyle(shell.theme.muted)
                                    if brief.changedSince {
                                        Text("Record changed since")
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(shell.theme.muted)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 2)
                                            .background(shell.theme.canvas, in: .capsule)
                                    }
                                }
                                .padding(.vertical, 2)
                            }
                        }
                    }
                    .listRowBackground(shell.theme.surface)
                }
            }
        }
    }

    private func metaLine(for brief: BriefSummary) -> String {
        let day = Words.printed(String(brief.createdAt.prefix(10)))
        var parts = [
            day,
            "\(Words.plural(brief.citedCount, "record", "records")) cited",
        ]
        if brief.chartCount > 0 {
            parts.append(Words.plural(brief.chartCount, "chart", "charts"))
        }
        return parts.joined(separator: " · ")
    }
}

/// A visit brief's page: provenance, optional record-changed notice, Copy and
/// View PDF, the AI's Markdown (with no clickable links), and its Sources.
struct BriefView: View {
    let shell: Shell
    let screen: Screen
    let id: String

    var body: some View {
        DetailRead(shell: shell, page: .briefs, load: { shell async throws(Door.Problem) in
            try await shell.readBrief(id)
        }) { (full: VisitBrief?) in
            if let brief = full ?? shell.pages[.briefs]?.index.briefs[id] {
                BriefBody(shell: shell, brief: brief)
                    .onAppear { shell.titled(screen, "Visit brief") }
            } else { Waiting(shell: shell, problem: nil) }
        }
        .modifier(DetailRefresh(shell: shell, page: .briefs))
    }
}

private struct BriefBody: View {
    let shell: Shell
    let brief: VisitBrief
    @State private var copied = false
    @State private var resetCopy: Task<Void, Never>?

    private var surface: Color { shell.theme.surface }

    var body: some View {
        List {
            Section {
                Text(brief.origin)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                if brief.changedSince {
                    Label(VisitBrief.changedNotice, systemImage: "info.circle")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .listRowBackground(surface)

            Section {
                Button("View PDF", systemImage: "doc.text") {
                    Task { await shell.showBrief(brief.id) }
                }
                .disabled(shell.away || !shell.compatible)
                Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
                    UIPasteboard.general.string = brief.plainText
                    copied = true
                    resetCopy?.cancel()
                    resetCopy = Task {
                        try? await Task.sleep(for: .seconds(2))
                        if !Task.isCancelled { copied = false }
                    }
                }
                .disabled(!brief.sourcesAvailable)
            }
            .listRowBackground(surface)

            Section {
                RufiMarkdown(text: brief.markdown, links: false)
                    .padding(.vertical, 2)
            }
            .listRowBackground(surface)

            if let charts = brief.charts, !charts.isEmpty {
                Section("Trends") {
                    ForEach(Array(charts.enumerated()), id: \.offset) { _, chart in
                        BriefTrend(chart: chart)
                    }
                }
                .listRowBackground(surface)
            }

            if brief.sourcesAvailable {
                Section {
                    ForEach(Array(brief.sources.enumerated()), id: \.offset) { _, source in
                        BriefSourceLine(shell: shell, source: source)
                    }
                } header: {
                    Text("Sources")
                } footer: {
                    Text("The records this brief rests on, as Rufi has them saved.")
                }
                .listRowBackground(surface)
            } else { MissingSources(shell: shell) }
        }
        .onDisappear {
            resetCopy?.cancel()
            copied = false
        }
    }
}

private struct BriefSourceLine: View {
    let shell: Shell
    let source: VisitBrief.Source

    var body: some View {
        if let path = source.address(for: shell.pairing.person.id) {
            Opens { Task { await shell.go(path) } } label: {
                content
            }
        } else {
            content
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(source.kind)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if source.changedSince {
                    Text("changed since")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Text(source.what)
                .fontWeight(.medium)
            Text(source.from)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }
}

/// A brief's chart, drawn as every other: its values, and the range it was
/// made with.
private struct BriefTrend: View {
    let chart: VisitBrief.TrendChart
    @Environment(Theme.self) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(Text(chart.title).font(.headline).foregroundStyle(theme.ink)) \(Text(chart.unit ?? "").font(.footnote).foregroundStyle(theme.muted))")
            LabChart(input: chart.input, unit: chart.unit, height: 170)
        }
        .padding(.vertical, 6)
    }
}

extension VisitBrief.TrendChart {
    nonisolated var input: ChartInput {
        let number = VisitBrief.formatNumber
        let range = reference.flatMap { reference -> ChartRange? in
            guard reference.low != nil || reference.high != nil else { return nil }
            let words = switch (reference.low, reference.high) {
            case let (low?, high?): "\(number(low))–\(number(high))"
            case let (low?, nil): "from \(number(low))"
            case let (nil, high?): "up to \(number(high))"
            case (nil, nil): ""
            }
            return ChartRange(low: reference.low, high: reference.high, text: reference.label.flatMap { $0.isEmpty ? nil : $0 } ?? words)
        }
        return ChartInput(points: points.map { point in
            let words = point.label.flatMap { $0.isEmpty ? nil : $0 }
            let second = point.secondValue.map { "/\(number($0))" } ?? ""
            return ChartPoint(date: point.date, value: point.value, second: point.secondValue,
                              text: words.map { $0.contains("/") ? $0 : $0 + second } ?? number(point.value) + second)
        }, range: range)
    }
}
