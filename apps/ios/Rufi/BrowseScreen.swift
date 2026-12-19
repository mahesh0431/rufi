import SwiftUI

/// Search and browse records, recorded signals and files.
struct BrowseScreen: View {
    private static let topAnchorID = "my-health-top"
    private static let signalsSectionID = "my-health-signals"

    @Bindable var shell: Shell
    let health: HealthSync?

    @State private var query = ""
    @State private var results: [Door.SearchItem] = []
    @State private var resultsQuery = ""
    @State private var resultsRevision = 0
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

    struct SignalCatalogHit: Identifiable {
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

                        SignalsTilesSection(shell: shell, health: health)
                            .id(Self.signalsSectionID)
                            .onAppear {
                                if pendingScrollToSignals {
                                    pendingScrollToSignals = false
                                    withAnimation(.snappy(duration: 0.3)) {
                                        proxy.scrollTo(Self.signalsSectionID, anchor: .top)
                                    }
                                }
                            }
                        recordGroup("Files", items: filesItems)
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
            .onChange(of: shell.rootReselections[.myHealth]) { _, _ in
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
            .task(id: SearchKey(term: trimmedQuery, online: shell.compatible && !shell.away, revision: shell.searchRevision)) {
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
        return VStack(alignment: .leading, spacing: 16) {
            recordGroup("Results", items: resultsItems)
            recordGroup("Care", items: careItems)
            recordGroup("Health history", items: historyItems)
        }
    }

    private func recordGroup(
        _ title: String,
        items: [TileItem]
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(title)
            LazyVGrid(columns: MyHealthTile.columns, spacing: 11) {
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
        let signals = Self.matchingSignals(for: trimmedQuery, recorded: shell.device?.overview.recordedKeys ?? [])
        let isCurrent = resultsQuery == trimmedQuery
        let grouped = groupedResults
        let failed = isCurrent && searchFailed
        let loading = shell.compatible && !shell.away && (searching || (!isCurrent && !failed))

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
            Text(failed ? "Can't reach Rufi" : "No results for \"\(trimmedQuery)\"")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 28)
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
            ForEach(Array(items.enumerated()), id: \.element.path) { index, match in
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

    private struct SearchKey: Equatable {
        let term: String
        let online: Bool
        let revision: Int
    }

    private func runSearch(for term: String, debounce: Bool = true) async {
        searchGeneration += 1
        let generation = searchGeneration
        guard !term.isEmpty, shell.compatible, !shell.away else {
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
        do {
            let found = try await shell.search(term)
            guard !Task.isCancelled, generation == searchGeneration, term == trimmedQuery else {
                if generation == searchGeneration { searching = false }
                return
            }
            resultsRevision = shell.searchRevision
            results = found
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
        let current = resultsQuery == trimmedQuery && !shell.away && resultsRevision == shell.searchRevision
        for item in shell.localSearch(trimmedQuery, merging: current ? results : []) {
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
            tileItem(for: .measurements, keywords: ["vital", "measurement", "bp", "blood pressure", "weight"], symbol: "waveform.path.ecg", tint: .pink, empty: "No measurements yet"),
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
            TileItem(id: "procedures", title: "Procedures", keywords: ["surgery"], symbol: "cross.case.fill",
                     tint: .blue, value: nil, context: "Care events", path: Place.careEvents.path(person) + "?type=procedure"),
            tileItem(for: .symptoms, keywords: ["pain", "symptom", "feel"], symbol: "heart.text.clipboard.fill", tint: .red, empty: "No symptoms"),
            tileItem(for: .careEvents, keywords: ["vaccine", "immunisation"], symbol: "syringe.fill", tint: .mint, empty: "No care events"),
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
            title: place == .measurements ? "Measurements" : place.title,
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

    static func matchingSignals(for term: String, recorded: Set<String>) -> [SignalCatalogHit] {
        Self.signalCatalog.filter { hit in
            recorded.contains(hit.metricKey) && ([hit.title, hit.subtitle] + hit.keywords)
                .contains { $0.localizedCaseInsensitiveContains(term) }
        }
    }

    private static func groupTitle(for kind: String) -> String {
        switch kind {
        case "medicine_use": "Medicines"
        case "test", "lab_result": "Labs"
        case "measurement": "Vitals"
        case "condition": "Conditions"
        case "allergy", "none_known": "Allergies"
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
        case "allergy", "none_known": ("exclamationmark.shield.fill", .orange)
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
    static let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
    @ScaledMetric(relativeTo: .subheadline) private var tileHeight: CGFloat = 92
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
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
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
                        .truncationMode(.tail)
                    Text(context)
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: tileHeight, maxHeight: tileHeight, alignment: .topLeading)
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
            SignalsTilesSection(shell: shell, health: health)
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

struct SignalsTilesSection: View {
    let shell: Shell
    let health: HealthSync?
    @Environment(\.colorScheme) private var colorScheme

    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }

    var body: some View {
        let overview = shell.device?.overview
        let sections = SignalSection.recorded(overview?.recordedKeys ?? [])
        VStack(alignment: .leading, spacing: 16) {
            ForEach(sections) { section in
                VStack(alignment: .leading, spacing: 8) {
                    Text(section.title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                        .padding(.horizontal, 4)
                    LazyVGrid(columns: MyHealthTile.columns, spacing: 11) {
                        ForEach(section.keys, id: \.self) { key in
                            if let overview, let item = SignalCatalogItem.byKey(key) {
                                signalTile(item, overview: overview)
                            }
                        }
                    }
                }
            }
            if let health, overview?.sources.isEmpty == true, sections.isEmpty {
                appleHealthConnectionRow(health: health)
            }
        }
    }

    @ViewBuilder
    private func signalTile(_ item: SignalCatalogItem, overview: DeviceOverviewPayload) -> some View {
        if item.key == "workout", let workout = overview.recentWorkouts.first {
            tile(item, value: SignalCatalogItem.formatActiveMinutes(workout.activeMin),
                 date: SignalCatalogItem.localDatePart(workout.startedAt),
                 caption: SignalCatalogItem.formatWorkoutActivity(workout.activity))
        } else if let latest = overview.metrics.first(where: { $0.key == item.key })?.latest {
            tile(item, value: SignalCatalogItem.formatValue(key: item.key, value: latest.value,
                 value2: latest.value2, label: latest.label, compact: true),
                 date: latest.date, caption: item.key == "blood_pressure" ? "mmHg" : nil)
        }
    }

    private func tile(_ item: SignalCatalogItem, value: String, date: String, caption: String?) -> some View {
        let when = date == shell.device?.overview.today ? "Today" : Words.printed(date)
        return MyHealthTile(title: item.shortTitle, value: value, context: [when, caption].compactMap { $0 }.joined(separator: " · "),
                            symbol: item.symbol, tint: item.tintColor(dark: colorScheme == .dark), theme: theme) {
            Task { await shell.go(Navigator.signalPath(person, metric: item.key)) }
        }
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
