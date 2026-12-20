import SwiftUI

/// Lists every synced source/connection and nested producer devices/apps contributing
/// to Signals, with direct filtered jump links and a vendor-neutral link to
/// `This iPhone` Apple Health sync controls.
struct DeviceSourcesSheet: View {
    let shell: Shell
    let health: HealthSync?
    let onSelectMetric: (_ metric: String, _ sourceId: String?, _ producerId: String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme

    private var theme: Theme { shell.theme }
    private var person: String { shell.pairing.person.id }
    private var sources: [DeviceOverviewSource] { shell.device?.overview.sources ?? [] }

    var body: some View {
        NavigationStack {
            List {
                if sources.isEmpty {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("No synced sources yet")
                                .font(.headline)
                                .foregroundStyle(theme.ink)
                            Text("Connect a device to sync health metrics and workouts into Signals.")
                                .font(.footnote)
                                .foregroundStyle(theme.muted)
                        }
                        .padding(.vertical, 6)
                    }
                } else {
                    ForEach(sources) { src in
                        Section {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(src.name)
                                            .font(.headline)
                                            .foregroundStyle(theme.ink)
                                        Text([
                                            SignalCatalogItem.formatSystem(src.system),
                                            src.reportingZone,
                                        ].compactMap { $0 }.joined(separator: " · "))
                                            .font(.caption)
                                            .foregroundStyle(theme.muted)
                                    }
                                    Spacer(minLength: 8)
                                    Text(Words.plural(src.metrics.count, "signal", "signals"))
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(theme.muted)
                                }

                                HStack(spacing: 14) {
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text("Last sync")
                                            .font(.caption2)
                                            .foregroundStyle(theme.muted)
                                        Text(formatInstant(src.lastSyncAt))
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(theme.ink)
                                    }
                                    if let latest = src.latestReadingAt {
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text("Latest data")
                                                .font(.caption2)
                                                .foregroundStyle(theme.muted)
                                            Text(formatInstant(latest))
                                                .font(.caption.weight(.medium))
                                                .foregroundStyle(theme.ink)
                                        }
                                    }
                                }

                                if !src.metrics.isEmpty {
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        HStack(spacing: 6) {
                                            ForEach(src.metrics, id: \.self) { mKey in
                                                let item = SignalCatalogItem.byKey(mKey)
                                                Button {
                                                    dismiss()
                                                    onSelectMetric(mKey, src.id, nil)
                                                } label: {
                                                    Text(item?.shortTitle ?? mKey)
                                                        .font(.caption.weight(.semibold))
                                                        .foregroundStyle(theme.accentInk)
                                                        .padding(.horizontal, 9)
                                                        .padding(.vertical, 5)
                                                        .background(theme.accentSoft, in: .capsule)
                                                }
                                                .buttonStyle(.plain)
                                            }
                                        }
                                    }
                                }
                            }
                            .padding(.vertical, 4)

                            let producers = Dictionary(grouping: src.producers, by: \.name)
                            ForEach(producers.keys.sorted(), id: \.self) { name in
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(name)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(theme.ink)
                                    ForEach(producers[name] ?? []) { prod in
                                        if let latest = prod.latestAt {
                                            Text(formatInstant(latest))
                                                .font(.caption2)
                                                .foregroundStyle(theme.muted)
                                        }
                                        if !prod.metrics.isEmpty {
                                            ScrollView(.horizontal, showsIndicators: false) {
                                                HStack(spacing: 6) {
                                                    ForEach(prod.metrics, id: \.self) { mKey in
                                                        let item = SignalCatalogItem.byKey(mKey)
                                                        Button {
                                                            dismiss()
                                                            onSelectMetric(mKey, src.id, prod.id)
                                                        } label: {
                                                            Text(item?.shortTitle ?? mKey)
                                                                .font(.caption2.weight(.semibold))
                                                                .foregroundStyle(theme.ink)
                                                                .padding(.horizontal, 8)
                                                                .padding(.vertical, 4)
                                                                .background(theme.card, in: .capsule)
                                                                .overlay {
                                                                    Capsule().strokeBorder(theme.hairline, lineWidth: 0.75)
                                                                }
                                                        }
                                                        .buttonStyle(.plain)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                .padding(.vertical, 2)
                            }
                        } header: {
                            Text("Connection")
                        }
                    }
                }

                if let health {
                    Section("This iPhone") {
                        Button {
                            dismiss()
                            Task { await shell.go(Navigator.healthPath(person)) }
                        } label: {
                            HStack(spacing: 12) {
                                IconBadge(symbol: "heart.fill", tint: .pink, size: 30)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Apple Health on this iPhone")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(theme.ink)
                                    Text(health.connected
                                         ? (health.compactStatusText.isEmpty ? "Connected" : health.compactStatusText)
                                         : "Not connected")
                                        .font(.caption)
                                        .foregroundStyle(theme.muted)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .fontWeight(.semibold)
                }
            }
        }
        .themed(theme)
    }

    private func formatInstant(_ iso: String) -> String {
        if let date = Words.instant(iso) {
            return date.formatted(date: .abbreviated, time: .shortened)
        }
        return iso
    }
}
