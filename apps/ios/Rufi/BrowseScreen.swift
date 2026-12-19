import SwiftUI

/// My Health (Tab 3): unified search across records, documents, visit briefs, and
/// device signals; 4 calm Health Record tile groups (`Results`, `Care`, `Health history`,
/// `Files`) followed by a uniform 2-column `Signals` tile grid on one clean scrollable page.
struct BrowseScreen: View {
    private static let topAnchorID = "my-health-top"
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
    private var overview: Overview? { shell.overview }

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
                    header.id(Self.topAnchorID)
                    searchField

                    if trimmedQuery.isEmpty {
                        recordsContent

                        SignalsTilesSection(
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
            .onAppear {
                handlePendingSignalsJump(using: proxy)
            }
            .onChange(of: shell.signalsJump) { _, _ in
                handlePendingSignalsJump(using: proxy)
            }
            .onChange(of: shell.scrollToTop[.myHealth]) { _, _ in
                withAnimation(.snappy(duration: 0.3)) {
                    proxy.scrollTo(Self.topAnchorID, anchor: .top)
                }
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
                await shell.refreshPages()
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
            SyncCaption(shell: shell)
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

    @State private var sourcesSheetOpen = false

    private var sourceCount: Int { shell.device?.overview.sources.count ?? 0 }

    var body: some View {
        ScrollView {
            SignalsTilesSection(shell: shell, health: health, showSectionHeader: false)
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 20)
        }
        .background(shell.theme.canvas)
        .navigationTitle("Signals")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if sourceCount > 1 {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        sourcesSheetOpen = true
                    } label: {
                        Image(systemName: "square.stack.3d.up")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(shell.theme.ink)
                    }
                    .accessibilityLabel("Sources")
                }
            }
        }
        .sheet(isPresented: $sourcesSheetOpen) {
            DeviceSourcesSheet(shell: shell, health: health) { metric, srcId, prodId in
                Task {
                    await shell.go(
                        Navigator.signalPath(
                            shell.pairing.person.id,
                            metric: metric,
                            source: srcId,
                            producer: prodId
                        )
                    )
                }
            }
        }
        .refreshable { await shell.refreshPages([.device]) }
    }
}

// MARK: - Simplified Tile-Only Signals Section (My Health & Signals Route)

/// Clean 2-column uniform signal tiles for every recorded metric plus Workouts,
/// with unrecorded signals tucked into one collapsed `More signals` disclosure.
struct SignalsTilesSection: View {
    let shell: Shell
    let health: HealthSync?
    var showSectionHeader = true

    @Environment(\.colorScheme) private var colorScheme
    @State private var showUnrecordedSignals = false

    private var deviceOverview: DeviceOverviewPayload? { shell.device?.overview }
    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }
    private var sourceCount: Int { deviceOverview?.sources.count ?? 0 }

    private var overviewByKey: [String: DeviceMetricOverview] {
        Dictionary(uniqueKeysWithValues: (deviceOverview?.metrics ?? []).map { ($0.key, $0) })
    }

    private struct RecordedSignalTile: Identifiable {
        let id: String
        let metricKey: String
        let title: String
        let value: String
        let context: String
        let symbol: String
        let tint: Color
    }

    private struct UnrecordedSignalGroup: Identifiable {
        var id: String { group.id }
        let group: SignalGroupKind
        let items: [SignalCatalogItem]
    }

    private var recordedTiles: [RecordedSignalTile] {
        let lookup = overviewByKey
        let zone = deviceOverview.flatMap { TimeZone(identifier: $0.reportingZone) } ?? shell.history.zone
        let todayDate = deviceOverview?.today ?? HealthDates.localDate(of: shell.clock, in: zone)
        let dark = colorScheme == .dark

        var tiles: [RecordedSignalTile] = []
        for group in SignalGroupKind.allCases {
            for key in group.metricKeys {
                guard let item = SignalCatalogItem.byKey(key),
                      let latest = lookup[key]?.latest
                else { continue }
                let value = SignalCatalogItem.formatValue(
                    key: item.key,
                    value: latest.value,
                    value2: latest.value2,
                    label: latest.label
                )
                let dateText = latest.date == todayDate ? "Today" : Words.printed(latest.date)
                tiles.append(RecordedSignalTile(
                    id: item.key,
                    metricKey: item.key,
                    title: item.shortTitle,
                    value: value,
                    context: dateText,
                    symbol: item.symbol,
                    tint: item.tintColor(dark: dark)
                ))
            }
        }

        if let latestWorkout = deviceOverview?.recentWorkouts.first,
           let workoutItem = SignalCatalogItem.byKey("workout") {
            let workoutDate = SignalCatalogItem.localDatePart(latestWorkout.startedAt)
            let dateText = workoutDate == todayDate ? "Today" : Words.printed(workoutDate)
            let activity = SignalCatalogItem.formatWorkoutActivity(latestWorkout.activity)
            tiles.append(RecordedSignalTile(
                id: "workout",
                metricKey: "workout",
                title: workoutItem.shortTitle,
                value: SignalCatalogItem.formatActiveMinutes(latestWorkout.activeMin),
                context: "\(dateText) · \(activity)",
                symbol: workoutItem.symbol,
                tint: workoutItem.tintColor(dark: dark)
            ))
        }

        return tiles
    }

    private var hasWorkouts: Bool {
        !(deviceOverview?.recentWorkouts.isEmpty ?? true)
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
        unrecordedSignalGroups.reduce(0) { $0 + $1.items.count } + (hasWorkouts ? 0 : 1)
    }

    var body: some View {
        let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
        let recorded = recordedTiles

        VStack(alignment: .leading, spacing: 10) {
            if showSectionHeader {
                Text("Signals")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .textCase(.uppercase)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 4)
                    .padding(.top, 2)
            }

            if !recorded.isEmpty {
                LazyVGrid(columns: columns, spacing: 11) {
                    ForEach(recorded) { tile in
                        MyHealthTile(
                            title: tile.title,
                            value: tile.value,
                            context: tile.context,
                            symbol: tile.symbol,
                            tint: tile.tint,
                            theme: theme
                        ) {
                            Task { await shell.go(Navigator.signalPath(person, metric: tile.metricKey)) }
                        }
                    }
                }
            } else if deviceOverview == nil, (shell.away || shell.pageProblems[.device] != nil) {
                Waiting(shell: shell, problem: shell.pageProblems[.device])
                    .frame(height: 160)
            }

            if deviceOverview != nil, unrecordedSignalCount > 0, !recorded.isEmpty {
                unrecordedSignalsDisclosure
            }

            if let health, sourceCount == 0 && recorded.isEmpty {
                appleHealthConnectionRow(health: health)
            }
        }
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
                                unrecordedRow(item)
                            }
                        }
                    }
                    if !hasWorkouts, let workoutItem = SignalCatalogItem.byKey("workout") {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Workouts")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .textCase(.uppercase)
                            unrecordedRow(workoutItem)
                        }
                    }
                }
                .padding(14)
                .background(theme.card, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.hairline, lineWidth: 0.75) }
            }
        }
    }

    private func unrecordedRow(_ item: SignalCatalogItem) -> some View {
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
}
