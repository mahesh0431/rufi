import Charts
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
                        BriefTrendChartView(chart: chart, theme: shell.theme)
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

/// Native SwiftUI trend chart embedded inside a Visit Brief (`VisitBrief.TrendChart`),
/// using Rufi's calm accent/neutral tokens with zero clinical red/green colouring.
private struct BriefTrendChartView: View {
    let chart: VisitBrief.TrendChart
    let theme: Theme

    private var refCaption: String? {
        guard let ref = chart.reference else { return nil }
        if let label = ref.label, !label.isEmpty { return "Ref \(label)" }
        if let low = ref.low, let high = ref.high { return "Ref \(Self.num(low))–\(Self.num(high))" }
        if let low = ref.low { return "Ref ≥ \(Self.num(low))" }
        if let high = ref.high { return "Ref ≤ \(Self.num(high))" }
        return nil
    }

    private var yBounds: (Double, Double) {
        var values = chart.points.map(\.value)
        values.append(contentsOf: chart.points.compactMap(\.secondValue))
        if let low = chart.reference?.low { values.append(low) }
        if let high = chart.reference?.high { values.append(high) }
        let lo = values.min() ?? 0
        let hi = values.max() ?? 1
        let span = hi - lo
        if lo == hi {
            let scaledPad = abs(lo) * 0.1
            let pad = scaledPad.isFinite ? max(scaledPad, 1) : 1
            let low = lo - pad
            let high = hi + pad
            if low.isFinite && high.isFinite && low < high {
                return (low, high)
            }
            return (lo, hi)
        }
        if span.isFinite {
            let low = lo - span * 0.12
            let high = hi + span * 0.18
            return (low.isFinite ? low : lo, high.isFinite ? high : hi)
        }
        return (lo, hi)
    }

    var body: some View {
        let (yMin, yMax) = yBounds
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(chart.unit.flatMap { $0.isEmpty ? nil : "\(chart.title) (\($0))" } ?? chart.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(theme.ink)
                Spacer(minLength: 8)
                if let refCaption {
                    Text(refCaption)
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                }
            }
            let parsedDates: [Date?] = chart.points.map { Self.parseIsoDate($0.date) }
            let validDates = parsedDates.compactMap { $0 }
            let useTimeAxis = validDates.count == chart.points.count
                && Set(validDates).count == chart.points.count
                && chart.points.count > 1
            let xCoords: [Double] = {
                if useTimeAxis, let first = validDates.min(), let last = validDates.max() {
                    let span = last.timeIntervalSince(first)
                    if span > 0 {
                        return validDates.map { $0.timeIntervalSince(first) / span }
                    }
                }
                let denom = Double(max(1, chart.points.count - 1))
                return (0..<chart.points.count).map { Double($0) / denom }
            }()
            Chart {
                if let ref = chart.reference, ref.low != nil || ref.high != nil {
                    RectangleMark(
                        yStart: .value("Ref low", max(yMin, ref.low ?? yMin)),
                        yEnd: .value("Ref high", min(yMax, ref.high ?? yMax))
                    )
                    .foregroundStyle(theme.accentSoft.opacity(0.75))
                    .accessibilityHidden(true)
                }
                ForEach(Array(chart.points.enumerated()), id: \.offset) { index, point in
                    let isLast = index == chart.points.count - 1
                    let xPos = xCoords[index]
                    let label: String = {
                        if let explicit = point.label, !explicit.isEmpty {
                            if let second = point.secondValue, !explicit.contains("/") {
                                return "\(explicit) / \(VisitBrief.formatNumber(second))"
                            }
                            return explicit
                        }
                        if let second = point.secondValue {
                            return "\(VisitBrief.formatNumber(point.value))/\(VisitBrief.formatNumber(second))"
                        }
                        return VisitBrief.formatNumber(point.value)
                    }()
                    LineMark(
                        x: .value("Position", xPos),
                        y: .value("Value", point.value),
                        series: .value("Series", "primary")
                    )
                    .foregroundStyle(theme.accent)
                    .lineStyle(StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                    .accessibilityHidden(true)

                    PointMark(x: .value("Position", xPos), y: .value("Value", point.value))
                        .symbol {
                            ZStack {
                                if point.flag != nil {
                                    Circle()
                                        .stroke(theme.accent.opacity(0.45), lineWidth: 1)
                                        .frame(width: 13, height: 13)
                                }
                                Circle()
                                    .fill(isLast ? theme.accent : theme.surface)
                                    .frame(width: 6, height: 6)
                                    .overlay(Circle().stroke(theme.accent, lineWidth: 1.5))
                            }
                            .frame(width: 13, height: 13)
                        }
                        .accessibilityLabel(point.date)
                        .accessibilityValue([label, chart.unit, point.flag].compactMap { $0 }.joined(separator: " "))

                    if let second = point.secondValue {
                        LineMark(
                            x: .value("Position", xPos),
                            y: .value("Second", second),
                            series: .value("Series", "secondary")
                        )
                        .foregroundStyle(theme.muted)
                        .lineStyle(StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round, dash: [4, 3]))
                        .accessibilityHidden(true)
                    }
                }
            }
            .chartXScale(domain: 0.0...1.0)
            .chartYScale(domain: yMin...yMax)
            .chartXAxis {
                let last = max(0, chart.points.count - 1)
                let tickIndices = last == 0 ? [0] : (last >= 2 ? [0, last / 2, last] : [0, last])
                let tickPositions = tickIndices.map { xCoords[$0] }
                AxisMarks(values: tickPositions) { value in
                    AxisGridLine()
                    AxisValueLabel {
                        if let pos = value.as(Double.self),
                           let matchIdx = tickIndices.min(by: { abs(xCoords[$0] - pos) < abs(xCoords[$1] - pos) }),
                           chart.points.indices.contains(matchIdx) {
                            Text(Words.printed(chart.points[matchIdx].date))
                                .font(.caption2)
                        }
                    }
                }
            }
            .frame(height: 150)
        }
        .padding(.vertical, 4)
    }

    private static func parseIsoDate(_ raw: String) -> Date? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefix = String(trimmed.prefix(10))
        let parts = prefix.split(separator: "-")
        guard parts.count >= 1, let year = Int(parts[0]) else { return nil }
        let month = parts.count >= 2 ? (Int(parts[1]) ?? 6) : 6
        let day = parts.count >= 3 ? (Int(parts[2]) ?? 15) : 15
        guard (1...12).contains(month), (1...31).contains(day) else { return nil }
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.timeZone = TimeZone(secondsFromGMT: 0)
        comps.year = year
        comps.month = month
        comps.day = day
        return comps.date
    }

    private static func num(_ value: Double) -> String {
        VisitBrief.formatNumber(value)
    }
}
