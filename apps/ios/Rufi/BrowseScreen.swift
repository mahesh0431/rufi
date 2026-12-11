import SwiftUI

/// Browse (Tab 3): Apple Health–style grouped record hub with live person-scoped
/// search across categories, saved health records, and documents.
struct BrowseScreen: View {
    let shell: Shell
    let health: HealthSync?

    @State private var query = ""
    @State private var results: [Door.SearchItem] = []
    @State private var resultsQuery = ""
    @State private var searchGeneration = 0
    @State private var searching = false
    @State private var searchFailed = false
    @State private var matchTapHaptic = 0
    @FocusState private var searchFocused: Bool

    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }
    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private struct Item: Identifiable {
        let id: String
        let title: String
        let keywords: [String]
        let symbol: String
        let tint: Color
        let count: Int?
        let detail: String?
        let path: String
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                searchField

                if trimmedQuery.isEmpty {
                    cardGroup(primaryCategories)
                    cardGroup(secondaryCategories)
                    cardGroup(filesAndDevicesItems)
                } else {
                    searchResultsContent
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(theme.canvas)
        .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.45), trigger: matchTapHaptic)
        .task(id: shell.fresh) {
            await shell.count()
        }
        .onChange(of: trimmedQuery) { _, next in
            searchGeneration += 1
            results = []
            resultsQuery = ""
            searchFailed = false
            searching = !next.isEmpty
        }
        .task(id: trimmedQuery) {
            await runSearch(for: trimmedQuery)
        }
        .refreshable {
            await shell.count()
            let current = trimmedQuery
            if !current.isEmpty {
                await runSearch(for: current, debounce: false)
            }
        }
    }

    // MARK: - Search Bar & Results

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.secondary)
            TextField("Search records & documents", text: $query)
                .focused($searchFocused)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .accessibilityLabel("Search health records and documents")
            if !query.isEmpty {
                Button {
                    searchGeneration += 1
                    query = ""
                    results = []
                    resultsQuery = ""
                    searching = false
                    searchFailed = false
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(.tertiary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(theme.card, in: .rect(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    @ViewBuilder
    private var searchResultsContent: some View {
        let categories = matchingCategories(for: trimmedQuery)
        let isCurrent = resultsQuery == trimmedQuery
        let grouped = isCurrent ? groupedResults : []
        let failed = isCurrent && searchFailed
        let loading = searching || (!isCurrent && !failed)

        if !categories.isEmpty {
            sectionHeader("Categories")
            cardGroup(categories, hapticOnTap: true)
        }

        if loading && grouped.isEmpty {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Searching…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .padding(.top, 4)
        }

        ForEach(grouped, id: \.title) { section in
            sectionHeader(section.title)
            searchResultGroup(section.items)
        }

        if !loading, categories.isEmpty, grouped.isEmpty {
            VStack(spacing: 6) {
                Text(failed || shell.away ? "Can't reach Rufi" : "No results for \"\(trimmedQuery)\"")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 28)
        } else if !loading, (failed || shell.away), grouped.isEmpty {
            Text("Can't reach Rufi to search individual items.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .textCase(.uppercase)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .padding(.top, 2)
            .padding(.bottom, -6)
    }

    private func searchResultGroup(_ items: [Door.SearchItem]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, match in
                if index > 0 {
                    Divider()
                        .padding(.leading, 56)
                }
                let style = Self.style(for: match.kind)
                Button {
                    guard NativePage.of(match.path, person: person) != nil else { return }
                    searchFocused = false
                    matchTapHaptic += 1
                    Task { await shell.go(match.path) }
                } label: {
                    HStack(spacing: 12) {
                        IconBadge(symbol: style.symbol, tint: style.tint, size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(match.title)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(theme.ink)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                            if let subtitle = match.subtitle, !subtitle.isEmpty {
                                Text(subtitle)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private func runSearch(for term: String, debounce: Bool = true) async {
        searchGeneration += 1
        let generation = searchGeneration
        guard !term.isEmpty else {
            results = []
            resultsQuery = ""
            searching = false
            searchFailed = false
            return
        }
        if resultsQuery != term {
            results = []
            resultsQuery = ""
        }
        searching = true
        searchFailed = false
        if debounce {
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled, generation == searchGeneration, term == trimmedQuery else {
                if generation == searchGeneration { searching = false }
                return
            }
        }
        guard !shell.away else {
            guard generation == searchGeneration, term == trimmedQuery else { return }
            results = []
            resultsQuery = term
            searching = false
            searchFailed = true
            return
        }
        do {
            let found = try await shell.search(term)
            guard !Task.isCancelled, generation == searchGeneration, term == trimmedQuery else {
                if generation == searchGeneration { searching = false }
                return
            }
            results = found.filter { NativePage.of($0.path, person: person) != nil }
            resultsQuery = term
            searchFailed = false
            searching = false
        } catch {
            guard !Task.isCancelled, generation == searchGeneration, term == trimmedQuery else {
                if generation == searchGeneration { searching = false }
                return
            }
            results = []
            resultsQuery = term
            searchFailed = true
            searching = false
        }
    }

    private var groupedResults: [(title: String, items: [Door.SearchItem])] {
        let order = [
            "Medicines", "Labs", "Vitals", "Conditions", "Allergies",
            "Visits", "Symptoms", "Care events", "Follow-ups", "Documents",
        ]
        var buckets: [String: [Door.SearchItem]] = [:]
        for item in results {
            let group = Self.groupTitle(for: item.kind)
            buckets[group, default: []].append(item)
        }
        return order.compactMap { title in
            guard let list = buckets[title], !list.isEmpty else { return nil }
            return (title: title, items: list)
        }
    }

    private func matchingCategories(for term: String) -> [Item] {
        let needle = term.lowercased()
        let all = primaryCategories + secondaryCategories + filesAndDevicesItems
        return all.filter { item in
            item.title.lowercased().contains(needle)
                || item.keywords.contains(where: { $0.contains(needle) })
        }
    }

    // MARK: - Category Items

    private var primaryCategories: [Item] {
        [
            item(for: .medicines, keywords: ["medication", "pill", "rx", "dose"], symbol: "pills.fill", tint: .purple),
            item(for: .labResults, keywords: ["lab", "blood", "test", "result"], symbol: "flask.fill", tint: .teal),
            item(for: .measurements, keywords: ["vital", "measurement", "bp", "weight"], symbol: "waveform.path.ecg", tint: .pink),
            item(for: .conditions, keywords: ["diagnosis", "problem", "illness"], symbol: "cross.case.fill", tint: .blue),
        ]
    }

    private var secondaryCategories: [Item] {
        [
            item(for: .allergies, keywords: ["allergy", "reaction", "intolerance"], symbol: "exclamationmark.shield.fill", tint: .orange),
            item(for: .visits, keywords: ["doctor", "clinic", "appointment", "hospital"], symbol: "calendar", tint: .indigo),
            item(for: .symptoms, keywords: ["pain", "symptom", "feel"], symbol: "heart.text.clipboard.fill", tint: .red),
            item(for: .careEvents, keywords: ["procedure", "vaccine", "immunisation", "surgery"], symbol: "syringe.fill", tint: .mint),
            item(for: .followUps, keywords: ["followup", "reminder", "todo", "recheck"], symbol: "clock.fill", tint: .green),
        ]
    }

    private var filesAndDevicesItems: [Item] {
        var items: [Item] = [
            Item(
                id: "documents",
                title: Place.documents.title,
                keywords: ["document", "file", "pdf", "report", "scan", "photo"],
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
                    keywords: ["health", "apple", "sync", "steps", "sleep", "heart"],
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

    private func item(for place: Place, keywords: [String], symbol: String, tint: Color) -> Item {
        Item(
            id: place.rawValue,
            title: place.title,
            keywords: keywords,
            symbol: symbol,
            tint: tint,
            count: shell.counts?.of(place),
            detail: nil,
            path: place.path(person)
        )
    }

    private func cardGroup(_ items: [Item], hapticOnTap: Bool = false) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, row in
                if index > 0 {
                    Divider()
                        .padding(.leading, 56)
                }
                Button {
                    searchFocused = false
                    if hapticOnTap { matchTapHaptic += 1 }
                    Task { await shell.go(row.path) }
                } label: {
                    HStack(spacing: 12) {
                        IconBadge(symbol: row.symbol, tint: row.tint, size: 32)
                        Text(row.title)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(theme.ink)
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

    private static func groupTitle(for kind: String) -> String {
        switch kind {
        case "medicine_use": "Medicines"
        case "test", "lab_result": "Labs"
        case "measurement": "Vitals"
        case "condition": "Conditions"
        case "allergy": "Allergies"
        case "visit": "Visits"
        case "symptom": "Symptoms"
        case "care_event": "Care events"
        case "follow_up": "Follow-ups"
        case "document": "Documents"
        default: "Records"
        }
    }

    private static func style(for kind: String) -> (symbol: String, tint: Color) {
        switch kind {
        case "medicine_use": ("pills.fill", .purple)
        case "test", "lab_result": ("flask.fill", .teal)
        case "measurement": ("waveform.path.ecg", .pink)
        case "condition": ("cross.case.fill", .blue)
        case "allergy": ("exclamationmark.shield.fill", .orange)
        case "visit": ("calendar", .indigo)
        case "symptom": ("heart.text.clipboard.fill", .red)
        case "care_event": ("syringe.fill", .mint)
        case "follow_up": ("clock.fill", .green)
        case "document": ("doc.text.fill", .blue)
        default: ("doc.text", .secondary)
        }
    }
}
