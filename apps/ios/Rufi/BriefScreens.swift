import Charts
import SwiftUI
import UIKit

/// A visit brief as `GET /api/people/:personId/briefs/:briefId` answers it
/// (`packages/contracts/src/briefs.ts`).
nonisolated struct BriefPage: Decodable, Equatable, Sendable {
    let brief: VisitBrief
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

    /// Plain text for Copy: provenance line, brief body, optional trends, and
    /// Sources, matching `apps/web/src/brief.tsx`.
    var plainText: String {
        var sections = [
            "Visit brief\n\(origin)",
            markdown,
        ]
        if let charts, !charts.isEmpty {
            let chartLines = charts.map { chart in
                let unit = chart.unit.flatMap { $0.isEmpty ? nil : " (\($0))" } ?? ""
                let series = chart.points
                    .map { "\($0.date): \($0.label ?? Self.formatNumber($0.value))" }
                    .joined(separator: ", ")
                return "- \(chart.title)\(unit): \(series)"
            }
            sections.append((["Trends"] + chartLines).joined(separator: "\n"))
        }
        let lines = sources.map { "- \($0.kind): \($0.what) (\($0.from))" }
        sections.append((["Sources"] + lines).joined(separator: "\n"))
        return sections.joined(separator: "\n\n")
    }

    private static func formatNumber(_ value: Double) -> String {
        let rounded = (value * 100).rounded() / 100
        return rounded.truncatingRemainder(dividingBy: 1) == 0
            ? String(Int(rounded))
            : String(rounded)
    }
}

/// A visit brief's page: provenance, optional record-changed notice, Copy and
/// View PDF, the AI's Markdown (with no clickable links), and its Sources.
struct BriefView: View {
    let shell: Shell
    let screen: Screen
    let id: String

    var body: some View {
        Reading(shell: shell, path: "briefs/\(id)", load: { shell async throws(Door.Problem) in
            try await shell.readBrief(id)
        }) { (brief: VisitBrief, _: Date) in
            BriefBody(shell: shell, brief: brief)
                .onAppear { shell.titled(screen, "Visit brief") }
        }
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
                    Label("The record changed since this brief was made. The brief stays as it was; ask Rufi in the chat for a new one to include the changes.",
                          systemImage: "info.circle")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .listRowBackground(surface)

            Section {
                Button("View PDF", systemImage: "doc.text") {
                    Task { await shell.showBrief(brief.id) }
                }
                Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
                    UIPasteboard.general.string = brief.plainText
                    copied = true
                    resetCopy?.cancel()
                    resetCopy = Task {
                        try? await Task.sleep(for: .seconds(2))
                        if !Task.isCancelled { copied = false }
                    }
                }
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
        if lo == hi {
            let pad = max(abs(lo) * 0.1, 1)
            return (lo - pad, hi + pad)
        }
        let span = hi - lo
        return (lo - span * 0.12, hi + span * 0.18)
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
                    let label = point.label ?? Self.num(point.value)
                    LineMark(
                        x: .value("Point", index),
                        y: .value("Value", point.value),
                        series: .value("Series", "primary")
                    )
                    .foregroundStyle(theme.accent)
                    .lineStyle(StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                    .accessibilityHidden(true)

                    PointMark(x: .value("Point", index), y: .value("Value", point.value))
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
                            x: .value("Point", index),
                            y: .value("Second", second),
                            series: .value("Series", "secondary")
                        )
                        .foregroundStyle(theme.muted)
                        .lineStyle(StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round, dash: [4, 3]))
                        .accessibilityHidden(true)
                    }
                }
            }
            .chartYScale(domain: yMin...yMax)
            .chartXAxis {
                let last = max(0, chart.points.count - 1)
                let indices = last == 0 ? [0] : (last >= 2 ? [0, last / 2, last] : [0, last])
                AxisMarks(values: indices) { value in
                    AxisGridLine()
                    AxisValueLabel {
                        if let idx = value.as(Int.self), chart.points.indices.contains(idx) {
                            Text(Words.printed(chart.points[idx].date))
                                .font(.caption2)
                        }
                    }
                }
            }
            .frame(height: 150)
        }
        .padding(.vertical, 4)
    }

    private static func num(_ value: Double) -> String {
        let rounded = (value * 100).rounded() / 100
        return rounded.truncatingRemainder(dividingBy: 1) == 0
            ? String(Int(rounded))
            : String(rounded)
    }
}
