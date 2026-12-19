import SwiftUI

/// My Health (Tab 3): unified search across records, documents, visit briefs, and
/// device signals; 4 calm Health Record groups (`Results`, `Care`, `Health history`,
/// `Files`) followed directly by the full synced `Signals` section on one scrollable page.
struct BrowseScreen: View {
    private static let signalsSectionID = "my-health-signals"

    @Bindable var shell: Shell
    let health: HealthSync?

    @State private var query = ""
    @State private var results: [Door.SearchItem] = []
    @State private var resultsQuery = ""
    @State private var searchGeneration = 0
    @State private var searching = false
    @State private var searchFailed = false
    @State private var matchTapHaptic = 0
    @State private var lastHandledSignalsJump = 0
    @State private var pendingScrollToSignals = false
    @FocusState private var searchFocused: Bool

    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }
    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var overview: Overview? { shell.kept["overview-data"] as? Overview }

    private struct TileItem: Identifiable {
        let id: String
        let title: String
        let keywords: [String]
        let symbol: String
        let tint: Color
        let value: String?
        let context: String
        let path: String
    }

    private struct SignalCatalogHit: Identifiable {
        let id: String
        let metricKey: String
        let title: String
        let subtitle: String
        let symbol: String
        let tint: Color
        let keywords: [String]
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    header
                    searchField

                    if trimmedQuery.isEmpty {
                        recordsContent

                        Divider()
                            .padding(.vertical, 4)

                        SignalsHistorySection(
                            shell: shell,
                            health: health,
                            showSectionHeader: true
                        )
                        .id(Self.signalsSectionID)
                        .onAppear {
                            if pendingScrollToSignals {
                                pendingScrollToSignals = false
                                withAnimation(.snappy(duration: 0.3)) {
                                    proxy.scrollTo(Self.signalsSectionID, anchor: .top)
                                }
                            }
                        }
                    } else {
                        searchResultsContent
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 20)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(theme.canvas)
            .toolbar(.hidden, for: .navigationBar)
            .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.45), trigger: matchTapHaptic)
            .task(id: shell.fresh) {
                async let c: Void = shell.count()
                async let h: Void = shell.charts.reload(shell)
                async let d: Void = shell.deviceOverview.reload(shell)
                _ = await (c, h, d)
            }
            .onAppear {
                handlePendingSignalsJump(using: proxy)
            }
            .onChange(of: shell.signalsJump) { _, _ in
                handlePendingSignalsJump(using: proxy)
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
                async let c: Void = shell.count()
                async let h: Void = shell.charts.reload(shell)
                async let d: Void = shell.deviceOverview.reload(shell)
                _ = await (c, h, d)
                let current = trimmedQuery
                if !current.isEmpty {
                    await runSearch(for: current, debounce: false)
                }
            }
        }
    }

    private func handlePendingSignalsJump(using proxy: ScrollViewProxy) {
        guard shell.signalsJump != lastHandledSignalsJump else { return }
        lastHandledSignalsJump = shell.signalsJump
        let wasSearching = !trimmedQuery.isEmpty
        searchGeneration += 1
        query = ""
        results = []
        resultsQuery = ""
        searching = false
        searchFailed = false
        searchFocused = false
        if wasSearching {
            pendingScrollToSignals = true
        } else {
            withAnimation(.snappy(duration: 0.3)) {
                proxy.scrollTo(Self.signalsSectionID, anchor: .top)
            }
        }
    }

    // MARK: - Header

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            Text("My Health")
                .font(.system(size: 32, weight: .bold))
                .foregroundStyle(theme.ink)
            Spacer(minLength: 8)
        }
        .padding(.horizontal, 2)
    }

    // MARK: - Records (4 Calm Groups Using One Generic Tile Primitive)

    private var recordsContent: some View {
        let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
        return VStack(alignment: .leading, spacing: 16) {
            recordGroup("Results", items: resultsItems, columns: columns)
            recordGroup("Care", items: careItems, columns: columns)
            recordGroup("Health history", items: historyItems, columns: columns)
            recordGroup("Files", items: filesItems, columns: columns)
        }
    }

    private func recordGroup(
        _ title: String,
        items: [TileItem],
        columns: [GridItem]
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(title)
            LazyVGrid(columns: columns, spacing: 11) {
                ForEach(items) { tile in
                    MyHealthTile(
                        title: tile.title,
                        value: tile.value,
                        context: tile.context,
                        symbol: tile.symbol,
                        tint: tile.tint,
                        theme: theme
                    ) {
                        searchFocused = false
                        Task { await shell.go(tile.path) }
                    }
                }
            }
        }
    }

    // MARK: - Search Bar & Unified Results

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.secondary)
            TextField("Search records, briefs, or signals", text: $query)
                .focused($searchFocused)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .accessibilityLabel("Search health records, visit briefs, and signals")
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
        let signals = matchingSignals(for: trimmedQuery)
        let isCurrent = resultsQuery == trimmedQuery
        let grouped = isCurrent ? groupedResults : []
        let failed = isCurrent && searchFailed
        let loading = searching || (!isCurrent && !failed)

        if !signals.isEmpty {
            sectionHeader("Signals")
            signalHitsCard(signals)
        }

        if !categories.isEmpty {
            sectionHeader("Categories")
            categoryHitsCard(categories)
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

        if !loading, signals.isEmpty, categories.isEmpty, grouped.isEmpty {
            Text(failed || shell.away ? "Can't reach Rufi" : "No results for \"\(trimmedQuery)\"")
                .font(.subheadline)
                .foregroundStyle(.secondary)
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
    }

    private func signalHitsCard(_ hits: [SignalCatalogHit]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(hits.enumerated()), id: \.element.id) { index, hit in
                if index > 0 { Divider().padding(.leading, 56) }
                Button {
                    searchFocused = false
                    matchTapHaptic += 1
                    query = ""
                    Task { await shell.go(Navigator.signalPath(person, metric: hit.metricKey)) }
                } label: {
                    HStack(spacing: 12) {
                        IconBadge(symbol: hit.symbol, tint: hit.tint, size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(hit.title)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(theme.ink)
                            Text(hit.subtitle)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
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

    private func categoryHitsCard(_ items: [TileItem]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, row in
                if index > 0 { Divider().padding(.leading, 56) }
                Button {
                    searchFocused = false
                    matchTapHaptic += 1
                    Task { await shell.go(row.path) }
                } label: {
                    HStack(spacing: 12) {
                        IconBadge(symbol: row.symbol, tint: row.tint, size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.title)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(theme.ink)
                            Text(row.context)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        if let value = row.value {
                            Text(value)
                                .font(.subheadline)
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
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

    private func searchResultGroup(_ items: [Door.SearchItem]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, match in
                if index > 0 { Divider().padding(.leading, 56) }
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
            "Visit briefs",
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

    // MARK: - Group Items & Signal Catalog Matching

    private var resultsItems: [TileItem] {
        [
            tileItem(for: .labResults, keywords: ["lab", "blood", "test", "result"], symbol: "flask.fill", tint: .teal, empty: "No lab results yet"),
            tileItem(for: .measurements, keywords: ["vital", "measurement", "bp", "blood pressure", "weight"], symbol: "waveform.path.ecg", tint: .pink, empty: "No vitals yet"),
        ]
    }

    private var careItems: [TileItem] {
        [
            tileItem(for: .medicines, keywords: ["medication", "pill", "rx", "dose"], symbol: "pills.fill", tint: .purple, empty: "No medicines yet"),
            tileItem(for: .visits, keywords: ["doctor", "clinic", "appointment", "hospital"], symbol: "stethoscope", tint: .indigo, empty: "No visits yet"),
            tileItem(for: .followUps, keywords: ["followup", "reminder", "todo", "recheck"], symbol: "clock.fill", tint: .green, empty: "No open follow-ups"),
        ]
    }

    private var historyItems: [TileItem] {
        [
            tileItem(for: .conditions, keywords: ["diagnosis", "problem", "illness"], symbol: "cross.case.fill", tint: .blue, empty: "No conditions"),
            tileItem(for: .allergies, keywords: ["allergy", "reaction", "intolerance"], symbol: "exclamationmark.shield.fill", tint: .orange, empty: "No allergies"),
            tileItem(for: .symptoms, keywords: ["pain", "symptom", "feel"], symbol: "heart.text.clipboard.fill", tint: .red, empty: "No symptoms"),
            tileItem(for: .careEvents, keywords: ["procedure", "vaccine", "immunisation", "surgery"], symbol: "syringe.fill", tint: .mint, empty: "No care events"),
        ]
    }

    private var filesItems: [TileItem] {
        let docCount = shell.documentCount
        let briefCount = shell.briefCount
        return [
            TileItem(
                id: "documents",
                title: Place.documents.title,
                keywords: ["document", "file", "pdf", "report", "scan", "photo"],
                symbol: "doc.text.fill",
                tint: .blue,
                value: docCount.flatMap { $0 > 0 ? "\($0)" : nil },
                context: docCount.map { $0 > 0 ? Words.plural($0, "document", "documents") : "No documents yet" } ?? "Reports & photos",
                path: Place.documents.path(person)
            ),
            TileItem(
                id: "briefs",
                title: Place.briefs.title,
                keywords: ["visit brief", "brief", "summary", "doctor prep"],
                symbol: "doc.richtext.fill",
                tint: .teal,
                value: briefCount.flatMap { $0 > 0 ? "\($0)" : nil },
                context: briefCount.map { $0 > 0 ? Words.plural($0, "brief", "briefs") : "No visit briefs yet" } ?? "Prepared summaries",
                path: Place.briefs.path(person)
            ),
        ]
    }

    private func tileItem(for place: Place, keywords: [String], symbol: String, tint: Color, empty: String) -> TileItem {
        let count = shell.counts?.of(place)
        let tile = overview?.tiles.first { $0.kind == place.rawValue }
        let context: String = {
            if place == .followUps {
                if let count, count > 0 { return "\(count) open" }
                return empty
            }
            if let tile {
                if let none = tile.noneKnown {
                    return none.isEmpty ? "None known" : "None known · \(Words.printed(none))"
                }
                if tile.count == 0 { return empty }
                if let now = tile.now, place == .medicines || place == .allergies {
                    return "\(now) active"
                }
                if let now = tile.now, place == .conditions {
                    return "\(now) ongoing"
                }
                if let date = tile.latest?.date {
                    return Words.printed(date)
                }
                return "\(tile.count) saved"
            }
            if let count, count > 0 { return "\(count) saved" }
            return empty
        }()
        return TileItem(
            id: place.rawValue,
            title: place.title,
            keywords: keywords,
            symbol: symbol,
            tint: tint,
            value: count.flatMap { $0 > 0 ? "\($0)" : nil },
            context: context,
            path: place.path(person)
        )
    }

    private func matchingCategories(for term: String) -> [TileItem] {
        let needle = term.lowercased()
        let all = resultsItems + careItems + historyItems + filesItems
        return all.filter { item in
            item.title.lowercased().contains(needle)
                || item.keywords.contains(where: { $0.contains(needle) })
        }
    }

    private static let signalCatalog: [SignalCatalogHit] = SignalCatalogItem.all.map { item in
        let tint: Color = switch item.chartColorIndex {
        case 0: .teal
        case 1: .indigo
        case 2: .pink
        case 3: .green
        case 4: .orange
        default: .purple
        }
        return SignalCatalogHit(
            id: "sig-\(item.key)",
            metricKey: item.key,
            title: item.title,
            subtitle: item.subtitle,
            symbol: item.symbol,
            tint: tint,
            keywords: item.keywords + [item.shortTitle.lowercased()]
        )
    }

    private func matchingSignals(for term: String) -> [SignalCatalogHit] {
        let needle = term.lowercased()
        if "signals".contains(needle) || "apple health".contains(needle) {
            return Array(Self.signalCatalog.prefix(6))
        }
        let matches = Self.signalCatalog.filter { hit in
            hit.title.lowercased().contains(needle)
                || hit.keywords.contains(where: { $0.contains(needle) })
        }
        return Array(matches.prefix(8))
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
        case "brief": "Visit briefs"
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
        case "brief": ("doc.richtext.fill", .teal)
        default: ("doc.text", .secondary)
        }
    }
}

// MARK: - Generic Responsive Tile Primitive (My Health › Records)

private struct MyHealthTile: View {
    let title: String
    let value: String?
    let context: String
    let symbol: String
    let tint: Color
    let theme: Theme
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    IconBadge(symbol: symbol, tint: tint, size: 28)
                    Spacer(minLength: 4)
                    if let value {
                        Text(value)
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(theme.ink)
                    }
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(theme.muted.opacity(0.55))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.ink)
                        .lineLimit(1)
                    Text(context)
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 13)
            .padding(.vertical, 12)
            .background(theme.card, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Signals Route Screen (`/people/:personId/signals`)

struct SignalsScreen: View {
    let shell: Shell
    let health: HealthSync?

    var body: some View {
        ScrollView {
            SignalsHistorySection(shell: shell, health: health)
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 20)
        }
        .background(shell.theme.canvas)
        .navigationTitle("Signals")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: shell.fresh) {
            async let h: Void = shell.charts.reload(shell)
            async let d: Void = shell.deviceOverview.reload(shell)
            _ = await (h, d)
        }
        .refreshable {
            async let h: Void = shell.charts.reload(shell)
            async let d: Void = shell.deviceOverview.reload(shell)
            _ = await (h, d)
        }
    }
}

// MARK: - Signals History Section (Moved Intact from Old Today)

/// Day · Week · Month synced history strip, interactive Month calendar, 2×2
/// synced metric cards with MetricDetailView drill-down, Workouts summary, and
/// Apple Health connection link.
struct SignalsHistorySection: View {
    let shell: Shell
    let health: HealthSync?
    var showSectionHeader = false

    @Environment(\.colorScheme) private var colorScheme

    @State private var grain: HealthPeriod = .day
    @State private var selectedDayLocalDate: String = HealthDates.localDate(of: .now, in: .current)
    @State private var selectedWeekId = ""
    @State private var selectedMonthId = ""
    @State private var stripHaptic = 0
    @State private var sourcesSheetOpen = false
    @State private var showUnrecordedSignals = false

    private var history: HealthHistory { shell.charts.history }
    private var deviceOverview: DeviceOverviewPayload? { shell.deviceOverview.overview }
    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }
    private var hasHealthHistory: Bool { history.hasAnyData }
    private var sourceCount: Int { deviceOverview?.sources.count ?? 0 }

    private var sourceNames: [String: String] {
        Dictionary(uniqueKeysWithValues: (deviceOverview?.sources ?? []).map { ($0.id, $0.name) })
    }

    private var overviewByKey: [String: DeviceMetricOverview] {
        Dictionary(uniqueKeysWithValues: (deviceOverview?.metrics ?? []).map { ($0.key, $0) })
    }

    private struct PopulatedSignalEntry: Identifiable {
        var id: String { item.id }
        let item: SignalCatalogItem
        let data: DeviceMetricOverview
    }

    private struct PopulatedSignalGroup: Identifiable {
        var id: String { group.id }
        let group: SignalGroupKind
        let items: [PopulatedSignalEntry]
    }

    private struct UnrecordedSignalGroup: Identifiable {
        var id: String { group.id }
        let group: SignalGroupKind
        let items: [SignalCatalogItem]
    }

    private var populatedSignalGroups: [PopulatedSignalGroup] {
        let lookup = overviewByKey
        var result: [PopulatedSignalGroup] = []
        for group in SignalGroupKind.allCases {
            var entries: [PopulatedSignalEntry] = []
            for key in group.metricKeys {
                if let item = SignalCatalogItem.byKey(key),
                   let data = lookup[key],
                   data.latest != nil {
                    entries.append(PopulatedSignalEntry(item: item, data: data))
                }
            }
            if !entries.isEmpty {
                result.append(PopulatedSignalGroup(group: group, items: entries))
            }
        }
        return result
    }

    private var unrecordedSignalGroups: [UnrecordedSignalGroup] {
        let lookup = overviewByKey
        var result: [UnrecordedSignalGroup] = []
        for group in SignalGroupKind.allCases {
            var entries: [SignalCatalogItem] = []
            for key in group.metricKeys {
                if let item = SignalCatalogItem.byKey(key), lookup[key]?.latest == nil {
                    entries.append(item)
                }
            }
            if !entries.isEmpty {
                result.append(UnrecordedSignalGroup(group: group, items: entries))
            }
        }
        return result
    }

    private var unrecordedSignalCount: Int {
        unrecordedSignalGroups.reduce(0) { $0 + $1.items.count }
    }

    private var selectedDay: DaySummary? {
        history.daysByDate[selectedDayLocalDate] ?? history.days.last
    }

    private var selectedWeek: WeekSummary? {
        history.weeks.first(where: { $0.id == selectedWeekId }) ?? history.weeks.last
    }

    private var selectedMonthIndex: Int? {
        guard !history.months.isEmpty else { return nil }
        return history.months.firstIndex(where: { $0.id == selectedMonthId }) ?? (history.months.count - 1)
    }

    private var selectedMonth: MonthSummary? {
        selectedMonthIndex.map { history.months[$0] }
    }

    private var previousMonth: MonthSummary? {
        guard let idx = selectedMonthIndex, idx > 0 else { return nil }
        return history.months[idx - 1]
    }

    private var isViewingLatest: Bool {
        switch grain {
        case .day: selectedDay?.localDate == history.todayLocalDate
        case .week: selectedWeek?.id == history.weeks.last?.id
        case .month: selectedMonth?.id == history.months.last?.id
        }
    }

    private var activeRangeCaption: String {
        switch grain {
        case .day:
            selectedDay.map { history.dayCaption(for: $0) } ?? Words.shortToday(.now)
        case .week:
            selectedWeek.map { "Week · \($0.label)" } ?? "This week"
        case .month:
            selectedMonth?.fullLabel ?? ""
        }
    }

    private var activeWorkouts: [WorkoutSummary] {
        switch grain {
        case .day: selectedDay?.workouts ?? []
        case .week: selectedWeek?.workouts ?? []
        case .month: selectedMonth?.workouts ?? []
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if showSectionHeader {
                HStack(alignment: .center, spacing: 8) {
                    Text("Signals")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(theme.ink)
                    Spacer(minLength: 8)
                    sourcesButton
                }
                .padding(.horizontal, 2)
            }

            if hasHealthHistory || !showSectionHeader {
                HStack(spacing: 8) {
                    if hasHealthHistory {
                        PeriodSegmentedPicker(selection: $grain, theme: theme)
                            .sensoryFeedback(.selection, trigger: grain)
                    } else {
                        Text("Synced signals")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.muted)
                        Spacer()
                    }
                    if hasHealthHistory && !isViewingLatest {
                        Button {
                            jumpToToday()
                        } label: {
                            Text("Today")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(theme.accentInk)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(theme.accentSoft, in: .capsule)
                        }
                        .buttonStyle(.plain)
                    }
                    if !showSectionHeader {
                        sourcesButton
                    }
                }
            }

            if hasHealthHistory {
                periodStrip

                HStack {
                    Text(activeRangeCaption)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(theme.muted)
                    Spacer()
                    if let synced = history.lastSyncAt {
                        Text("Synced \(synced.formatted(date: .omitted, time: .shortened))")
                            .font(.caption)
                            .foregroundStyle(theme.muted)
                    }
                }
                .padding(.horizontal, 2)

                livingBentoGrid

                if grain == .month, let month = selectedMonth {
                    monthCalendarCard(month)
                }

                if !activeWorkouts.isEmpty {
                    workoutsCard(activeWorkouts)
                }
            } else if populatedSignalGroups.isEmpty, (shell.away || shell.charts.problem != nil) {
                Waiting(shell: shell, problem: shell.charts.problem)
                    .frame(height: 180)
            }

            if !populatedSignalGroups.isEmpty {
                allSignalsCatalogSection
            }

            if activeWorkouts.isEmpty, let recent = deviceOverview?.recentWorkouts, !recent.isEmpty {
                recentWorkoutsPreviewCard(recent)
            }

            if deviceOverview != nil, unrecordedSignalCount > 0, (hasHealthHistory || !populatedSignalGroups.isEmpty) {
                unrecordedSignalsDisclosure
            }

            if let health, sourceCount == 0 && !hasHealthHistory && populatedSignalGroups.isEmpty {
                appleHealthConnectionRow(health: health)
            }
        }
        .sheet(isPresented: $sourcesSheetOpen) {
            DeviceSourcesSheet(shell: shell, health: health) { metric, srcId, prodId in
                Task {
                    await shell.go(
                        Navigator.signalPath(person, metric: metric, source: srcId, producer: prodId)
                    )
                }
            }
        }
        .onAppear {
            syncSelectionToLatestIfNeeded()
        }
        .onChange(of: history.todayLocalDate) { _, _ in
            syncSelectionToLatestIfNeeded()
        }
        .onChange(of: health?.lastSyncAt) { _, _ in
            Task {
                await shell.charts.reload(shell)
                await shell.deviceOverview.reload(shell)
            }
        }
    }

    private var sourcesButton: some View {
        Button {
            sourcesSheetOpen = true
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "square.stack.3d.up")
                    .font(.caption.weight(.semibold))
                Text(sourceCount > 0 ? "Sources · \(sourceCount)" : "Sources")
                    .font(.footnote.weight(.semibold).monospacedDigit())
            }
            .foregroundStyle(theme.ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(theme.card, in: .capsule)
            .overlay { Capsule().strokeBorder(theme.hairline, lineWidth: 0.75) }
        }
        .buttonStyle(.plain)
    }

    // MARK: - All 24 Signals (6 Calm Groups) & Expandable Unrecorded Section

    private var allSignalsCatalogSection: some View {
        let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
        let todayDate = deviceOverview?.today ?? history.todayLocalDate
        return VStack(alignment: .leading, spacing: 14) {
            ForEach(populatedSignalGroups) { section in
                VStack(alignment: .leading, spacing: 8) {
                    Text(section.group.title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                        .padding(.horizontal, 4)

                    LazyVGrid(columns: columns, spacing: 11) {
                        ForEach(section.items) { entry in
                            let item = entry.item
                            let latest = entry.data.latest
                            let val = SignalCatalogItem.formatValue(
                                key: item.key,
                                value: latest?.value,
                                value2: latest?.value2,
                                label: latest?.label
                            )
                            let dateText: String = {
                                guard let d = latest?.date else { return "No data" }
                                return d == todayDate ? "Today" : Words.printed(d)
                            }()
                            let origin = latest?.producer ?? latest?.sourceId.flatMap { sourceNames[$0] }
                            let context = [dateText, origin].compactMap { $0 }.joined(separator: " · ")

                            MyHealthTile(
                                title: item.shortTitle,
                                value: val,
                                context: context,
                                symbol: item.symbol,
                                tint: item.tintColor(dark: colorScheme == .dark),
                                theme: theme
                            ) {
                                Task { await shell.go(Navigator.signalPath(person, metric: item.key)) }
                            }
                        }
                    }
                }
            }
        }
        .padding(.top, 4)
    }

    private func recentWorkoutsPreviewCard(_ workouts: [DeviceWorkoutItem]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Workouts")
                    .font(.headline)
                    .foregroundStyle(theme.ink)
                Spacer()
                Button {
                    Task { await shell.go(Navigator.signalPath(person, metric: "workout")) }
                } label: {
                    HStack(spacing: 3) {
                        Text("All")
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
                }
                .buttonStyle(.plain)
            }

            ForEach(Array(workouts.enumerated()), id: \.element.id) { idx, wk in
                if idx > 0 { Divider() }
                Button {
                    Task { await shell.go(Navigator.signalPath(person, metric: "workout")) }
                } label: {
                    HStack(spacing: 10) {
                        IconBadge(symbol: "figure.run", tint: .green, size: 30)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(SignalCatalogItem.formatWorkoutActivity(wk.activity))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(theme.ink)
                            Text([
                                Words.printed(SignalCatalogItem.localDatePart(wk.startedAt)),
                                wk.producer,
                            ].joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(theme.muted)
                        }
                        Spacer()
                        Text(SignalCatalogItem.formatActiveMinutes(wk.activeMin))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(theme.ink)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private var unrecordedSignalsDisclosure: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.snappy(duration: 0.2)) {
                    showUnrecordedSignals.toggle()
                }
            } label: {
                HStack {
                    Text("More signals (\(unrecordedSignalCount) without data)")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(theme.muted)
                    Spacer()
                    Image(systemName: "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.muted)
                        .rotationEffect(.degrees(showUnrecordedSignals ? 180 : 0))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(theme.card, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.hairline, lineWidth: 0.75) }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            if showUnrecordedSignals {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(unrecordedSignalGroups) { section in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(section.group.title)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .textCase(.uppercase)
                            ForEach(section.items) { item in
                                Button {
                                    Task { await shell.go(Navigator.signalPath(person, metric: item.key)) }
                                } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: item.symbol)
                                            .font(.footnote)
                                            .foregroundStyle(theme.muted)
                                            .frame(width: 20)
                                        Text(item.title)
                                            .font(.subheadline)
                                            .foregroundStyle(theme.ink)
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .padding(.vertical, 6)
                                    .contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
                .padding(14)
                .background(theme.card, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
        }
    }

    private var periodStrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 6) {
                    switch grain {
                    case .day:
                        let stripDays = history.dayStrip(including: selectedDayLocalDate)
                        ForEach(stripDays) { day in
                            dayChip(day, active: day.localDate == selectedDay?.localDate)
                                .id(day.localDate)
                        }
                    case .week:
                        ForEach(history.weeks) { week in
                            periodChip(
                                primary: week.label,
                                secondary: week.shortSublabel,
                                active: week.id == selectedWeek?.id
                            ) {
                                selectWeek(week.id)
                            }
                            .id(week.id)
                        }
                    case .month:
                        ForEach(history.months) { month in
                            periodChip(
                                primary: month.shortLabel,
                                secondary: month.yearLabel,
                                active: month.id == selectedMonth?.id
                            ) {
                                selectMonth(month.id)
                            }
                            .id(month.id)
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .sensoryFeedback(.selection, trigger: stripHaptic)
            .onAppear { scrollActiveChip(using: proxy, animated: false) }
            .onChange(of: grain) { _, _ in scrollActiveChip(using: proxy, animated: false) }
            .onChange(of: selectedDayLocalDate) { _, _ in
                if grain == .day { scrollActiveChip(using: proxy, animated: true) }
            }
            .onChange(of: selectedWeekId) { _, _ in
                if grain == .week { scrollActiveChip(using: proxy, animated: true) }
            }
            .onChange(of: selectedMonthId) { _, _ in
                if grain == .month { scrollActiveChip(using: proxy, animated: true) }
            }
        }
    }

    private var activeChipId: String? {
        switch grain {
        case .day: selectedDay?.localDate
        case .week: selectedWeek?.id
        case .month: selectedMonth?.id
        }
    }

    private func scrollActiveChip(using proxy: ScrollViewProxy, animated: Bool) {
        guard let target = activeChipId else { return }
        DispatchQueue.main.async {
            if animated {
                withAnimation(.snappy(duration: 0.25)) {
                    proxy.scrollTo(target, anchor: .center)
                }
            } else {
                proxy.scrollTo(target, anchor: .center)
            }
        }
    }

    private func dayChip(_ day: DaySummary, active: Bool) -> some View {
        Button {
            selectDay(day.localDate)
        } label: {
            VStack(spacing: 3) {
                Text(day.weekdayShort.uppercased())
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(0.3)
                    .foregroundStyle(active ? theme.onAccent.opacity(0.85) : theme.muted)

                Text("\(day.dayNumber)")
                    .font(.system(size: 15, weight: .bold).monospacedDigit())
                    .foregroundStyle(active ? theme.onAccent : theme.ink)

                Circle()
                    .fill(
                        day.hasAnyData
                            ? (active ? theme.onAccent : theme.accent.opacity(0.55))
                            : .clear
                    )
                    .frame(width: 5, height: 5)
            }
            .frame(width: 48)
            .padding(.vertical, 7)
            .background(active ? theme.accent : theme.card, in: .rect(cornerRadius: 14))
            .overlay {
                RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(active ? Color.clear : theme.hairline, lineWidth: 0.75)
            }
            .shadow(color: active ? theme.accent.opacity(0.24) : .clear, radius: 6, y: 3)
        }
        .buttonStyle(.plain)
    }

    private func periodChip(primary: String, secondary: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Text(primary)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(active ? theme.onAccent : theme.ink)
                    .lineLimit(1)
                Text(secondary)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(active ? theme.onAccent.opacity(0.84) : theme.muted)
                    .lineLimit(1)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(active ? theme.accent : theme.card, in: .rect(cornerRadius: 13))
            .overlay {
                RoundedRectangle(cornerRadius: 13)
                    .strokeBorder(active ? Color.clear : theme.hairline, lineWidth: 0.75)
            }
            .shadow(color: active ? theme.accent.opacity(0.22) : .clear, radius: 6, y: 3)
        }
        .buttonStyle(.plain)
    }

    private var livingBentoGrid: some View {
        let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
        return LazyVGrid(columns: columns, spacing: 11) {
            ForEach(HealthBentoMetric.allCases) { metric in
                if let display = bentoDisplay(for: metric) {
                    Button {
                        shell.openMetric(
                            metric,
                            grain: grain,
                            day: selectedDay?.localDate ?? history.todayLocalDate,
                            week: selectedWeek?.id ?? history.weeks.last?.id ?? "",
                            month: selectedMonth?.id ?? history.months.last?.id ?? ""
                        )
                    } label: {
                        HealthBentoCardView(display: display, theme: theme, dark: colorScheme == .dark)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func bentoDisplay(for metric: HealthBentoMetric) -> BentoCardDisplay? {
        switch grain {
        case .day:
            selectedDay.map { history.bentoDisplay(for: metric, day: $0) }
        case .week:
            selectedWeek.map { history.bentoDisplay(for: metric, week: $0) }
        case .month:
            selectedMonth.map { history.bentoDisplay(for: metric, month: $0, previousMonth: previousMonth) }
        }
    }

    private func monthCalendarCard(_ month: MonthSummary) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 7)
        let weekdays = ["S", "M", "T", "W", "T", "F", "S"]
        let tealDot = HealthBentoMetric.sleep.color(dark: colorScheme == .dark)
        let indigoDot = HealthBentoMetric.steps.color(dark: colorScheme == .dark)

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(month.fullLabel)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(theme.ink)
                Spacer()
                Text("Tap any day")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
            }

            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(Array(weekdays.enumerated()), id: \.offset) { _, letter in
                    Text(letter)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(theme.muted)
                        .frame(maxWidth: .infinity)
                }
            }

            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(month.calendarCells) { cell in
                    if let dayNum = cell.dayNumber, let localDate = cell.localDate {
                        Button {
                            withAnimation(.snappy(duration: 0.24)) {
                                selectedDayLocalDate = localDate
                                grain = .day
                            }
                            stripHaptic += 1
                        } label: {
                            VStack(spacing: 3) {
                                Text("\(dayNum)")
                                    .font(.system(size: 13, weight: cell.isToday ? .bold : .semibold).monospacedDigit())
                                    .foregroundStyle(cell.isToday ? theme.onAccent : theme.ink)
                                Circle()
                                    .fill(
                                        cell.hasData
                                            ? (cell.isToday ? theme.onAccent : (cell.hasWorkout ? indigoDot : tealDot.opacity(0.75)))
                                            : .clear
                                    )
                                    .frame(width: 5, height: 5)
                            }
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background {
                                if cell.isToday {
                                    RoundedRectangle(cornerRadius: 10).fill(theme.accent)
                                }
                            }
                            .opacity(cell.isFuture ? 0.25 : 1)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .disabled(cell.isFuture)
                    } else {
                        Color.clear.frame(height: 40)
                    }
                }
            }
        }
        .padding(15)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private func workoutsCard(_ workouts: [WorkoutSummary]) -> some View {
        let shown = Array(workouts.prefix(4))
        let totalMinutes = workouts.reduce(0) { $0 + $1.durationMinutes }
        let title = grain == .day ? "Workouts" : "Workouts · \(activeRangeCaption)"

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                Spacer()
                Text(HealthHistory.formatCompactDuration(minutes: totalMinutes))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(theme.accentSoft, in: .capsule)
                Button {
                    Task { await shell.go(Navigator.signalPath(person, metric: "workout")) }
                } label: {
                    HStack(spacing: 2) {
                        Text("All")
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(theme.accentInk)
                }
                .buttonStyle(.plain)
            }

            ForEach(Array(shown.enumerated()), id: \.element.id) { index, workout in
                if index > 0 { Divider() }
                HStack(spacing: 10) {
                    IconBadge(
                        symbol: "figure.run",
                        tint: HealthBentoMetric.activeEnergy.color(dark: colorScheme == .dark),
                        size: 30
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(workout.displayName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.ink)
                        Text(workoutDetailLine(workout))
                            .font(.caption)
                            .foregroundStyle(theme.muted)
                    }
                    Spacer()
                    Text(HealthHistory.formatCompactDuration(minutes: workout.durationMinutes))
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(theme.ink)
                }
            }

            if workouts.count > shown.count {
                Text("+\(workouts.count - shown.count) more in this period")
                    .font(.caption)
                    .foregroundStyle(theme.muted)
            }
        }
        .padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.hairline, lineWidth: 0.75) }
    }

    private func workoutDetailLine(_ workout: WorkoutSummary) -> String {
        var parts: [String] = []
        if grain != .day {
            parts.append(HealthHistory.formatDayMonth(workout.startDate, zone: history.zone))
        }
        if let kcal = workout.activeEnergyKcal, kcal >= 1, let text = SignalCatalogItem.formatWhole(kcal) {
            parts.append("\(text) kcal")
        }
        if let meters = workout.distanceMeters, meters >= 100 {
            parts.append(HealthHistory.formatKilometers(meters))
        }
        if parts.isEmpty {
            return workout.startDate.formatted(date: .omitted, time: .shortened)
        }
        return parts.joined(separator: " · ")
    }

    private func appleHealthConnectionRow(health: HealthSync) -> some View {
        let status = health.connected
            ? (health.compactStatusText.isEmpty ? "Connected" : health.compactStatusText)
            : "Not connected"
        return Button {
            Task { await shell.go(Navigator.healthPath(person)) }
        } label: {
            HStack(spacing: 12) {
                IconBadge(symbol: "heart.fill", tint: .pink, size: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Apple Health")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(theme.ink)
                    Text(health.connected ? status : "Connect to sync sleep, heart rate, steps & workouts")
                        .font(.footnote)
                        .foregroundStyle(theme.muted)
                        .lineLimit(2)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(theme.card, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.hairline, lineWidth: 0.75) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func selectDay(_ localDate: String) {
        guard localDate != selectedDayLocalDate else { return }
        withAnimation(.snappy(duration: 0.2)) { selectedDayLocalDate = localDate }
        stripHaptic += 1
    }

    private func selectWeek(_ id: String) {
        guard id != selectedWeekId else { return }
        withAnimation(.snappy(duration: 0.2)) { selectedWeekId = id }
        stripHaptic += 1
    }

    private func selectMonth(_ id: String) {
        guard id != selectedMonthId else { return }
        withAnimation(.snappy(duration: 0.2)) { selectedMonthId = id }
        stripHaptic += 1
    }

    private func jumpToToday() {
        withAnimation(.snappy(duration: 0.24)) {
            selectedDayLocalDate = history.todayLocalDate
            selectedWeekId = history.weeks.last?.id ?? ""
            selectedMonthId = history.months.last?.id ?? ""
        }
        stripHaptic += 1
    }

    private func syncSelectionToLatestIfNeeded() {
        if selectedDayLocalDate.isEmpty || history.daysByDate[selectedDayLocalDate] == nil {
            selectedDayLocalDate = history.todayLocalDate
        }
        if selectedWeekId.isEmpty || !history.weeks.contains(where: { $0.id == selectedWeekId }) {
            selectedWeekId = history.weeks.last?.id ?? ""
        }
        if selectedMonthId.isEmpty || !history.months.contains(where: { $0.id == selectedMonthId }) {
            selectedMonthId = history.months.last?.id ?? ""
        }
    }
}
