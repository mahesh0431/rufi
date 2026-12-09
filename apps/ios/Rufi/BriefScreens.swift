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

    let id: String
    let createdAt: String
    let origin: String
    let markdown: String
    let changedSince: Bool
    let sources: [Source]

    /// Plain text for Copy: provenance line, brief body and Sources, matching
    /// `apps/web/src/brief.tsx`.
    var plainText: String {
        let lines = sources.map { "- \($0.kind): \($0.what) (\($0.from))" }
        return [
            "Visit brief\n\(origin)",
            markdown,
            (["Sources"] + lines).joined(separator: "\n"),
        ].joined(separator: "\n\n")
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
