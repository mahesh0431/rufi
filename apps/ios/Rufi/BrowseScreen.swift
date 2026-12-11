import SwiftUI

/// Browse (Tab 3): Apple Health–style grouped record hub backed by real counts
/// and live navigation into every native health record screen, Documents, and Apple Health.
struct BrowseScreen: View {
    let shell: Shell
    let health: HealthSync?

    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }

    private struct Item: Identifiable {
        let id: String
        let title: String
        let symbol: String
        let tint: Color
        let count: Int?
        let detail: String?
        let path: String
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                cardGroup([
                    item(for: .medicines, symbol: "pills.fill", tint: .purple),
                    item(for: .labResults, symbol: "flask.fill", tint: .teal),
                    item(for: .measurements, symbol: "waveform.path.ecg", tint: .pink),
                    item(for: .conditions, symbol: "cross.case.fill", tint: .blue),
                ])

                cardGroup([
                    item(for: .allergies, symbol: "exclamationmark.shield.fill", tint: .orange),
                    item(for: .visits, symbol: "calendar", tint: .indigo),
                    item(for: .symptoms, symbol: "heart.text.clipboard.fill", tint: .red),
                    item(for: .careEvents, symbol: "syringe.fill", tint: .mint),
                    item(for: .followUps, symbol: "clock.fill", tint: .green),
                ])

                cardGroup(filesAndDevicesItems)
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 16)
        }
        .background(theme.canvas)
        .task(id: shell.fresh) {
            await shell.count()
        }
        .refreshable {
            await shell.count()
        }
    }

    private var filesAndDevicesItems: [Item] {
        var items: [Item] = [
            Item(
                id: "documents",
                title: Place.documents.title,
                symbol: "doc.text.fill",
                tint: .blue,
                count: shell.documentCount,
                detail: nil,
                path: Place.documents.path(person)
            ),
        ]
        if let health {
            let detail = health.connected
                ? (health.compactStatusText.isEmpty ? "Connected" : health.compactStatusText)
                : "Not connected"
            items.append(
                Item(
                    id: "apple-health",
                    title: "Apple Health",
                    symbol: "heart.fill",
                    tint: .pink,
                    count: nil,
                    detail: detail,
                    path: Navigator.healthPath(person)
                )
            )
        }
        return items
    }

    private func item(for place: Place, symbol: String, tint: Color) -> Item {
        Item(
            id: place.rawValue,
            title: place.title,
            symbol: symbol,
            tint: tint,
            count: shell.counts?.of(place),
            detail: nil,
            path: place.path(person)
        )
    }

    private func cardGroup(_ items: [Item]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, row in
                if index > 0 {
                    Divider()
                        .padding(.leading, 56)
                }
                Button {
                    Task { await shell.go(row.path) }
                } label: {
                    HStack(spacing: 12) {
                        IconBadge(symbol: row.symbol, tint: row.tint, size: 32)
                        Text(row.title)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primary)
                        Spacer(minLength: 8)
                        if let count = row.count {
                            Text("\(count)")
                                .font(.subheadline)
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        } else if let detail = row.detail {
                            Text(detail)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }
}
