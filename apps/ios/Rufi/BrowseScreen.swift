import SwiftUI

/// Search and browse records, recorded signals and files.
struct BrowseScreen: View {
    private static let topAnchorID = "my-health-top"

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
    @FocusState private var searchFocused: Bool

    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }
    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// A page of the record, by its row: its name and one fact.
    private struct Page: Identifiable {
        let place: Place
        let keywords: [String]
        let fact: String
        var id: String { place.rawValue }
    }

    struct SignalCatalogHit: Identifiable {
        let id: String
        let metricKey: String
        let title: String
        let subtitle: String
        let symbol: String
        let keywords: [String]
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    header.id(Self.topAnchorID)
                    searchField

                    if trimmedQuery.isEmpty {
                        if SignalsCard.has(shell.history, now: shell.clock) {
                            SignalsCard(shell: shell)
                        } else if SignalsCard.hasAny(shell.history, device: shell.device?.overview, vitals: shell.vitals) {
                            row("waveform.path.ecg", "Signals", "") {
                                Task { await shell.go(Navigator.signalsPath(person)) }
                            }
                            .focusCard(theme)
                        }
                        ThreadsCard(shell: shell)
                        pagesCard(pages)
                        if let health, shell.device?.overview.sources.isEmpty == true { AppleHealthRow(shell: shell, health: health) }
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

    // MARK: - Pages

    private func pagesCard(_ pages: [Page]) -> some View {
        card(pages) { page in
            row(page.place.symbol, page.place.title, page.fact) { Task { await shell.go(page.place.path(person)) } }
        }
    }

    /// Rows in one card, a line between them.
    private func card<Item: Identifiable>(_ items: [Item], @ViewBuilder row: @escaping (Item) -> some View) -> some View {
        VStack(spacing: 0) {
            ForEach(items) { item in
                if item.id != items.first?.id { Divider().padding(.leading, 62) }
                row(item)
            }
        }
        .focusCard(theme)
    }

    private func row(_ symbol: String, _ title: String, detail: String = "", _ fact: String, open: @escaping () -> Void) -> some View {
        Opens {
            searchFocused = false
            open()
        } label: {
            HStack(spacing: 12) {
                RowIcon(symbol: symbol).accessibilityHidden(true)
                RecordLine(title: title, detail: detail, fact: fact)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 5)
        .frame(minHeight: 48)
    }

    // MARK: - Search Bar & Unified Results

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.secondary)
            TextField("Search", text: $query)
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
            card(signals) { hit in
                row(hit.symbol, hit.title, detail: hit.subtitle, "") {
                    matchTapHaptic += 1
                    query = ""
                    Task { await shell.go(Navigator.signalPath(person, metric: hit.metricKey)) }
                }
            }
        }

        if !categories.isEmpty {
            sectionHeader("Categories")
            pagesCard(categories)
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
            card(section.items.map(Found.init)) { found in
                row(Self.symbol(for: found.item.kind), found.item.title, detail: found.item.subtitle ?? "", "") {
                    guard NativePage.of(found.item.path, person: person) != nil else { return }
                    matchTapHaptic += 1
                    Task { await shell.go(found.item.path) }
                }
            }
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
            .foregroundStyle(theme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
    }

    /// A search result by its address: a record is on one page only.
    private struct Found: Identifiable {
        let item: Door.SearchItem
        var id: String { item.path }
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
            "Threads", "Medicines", "Labs", "Vitals", "Conditions", "Allergies",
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

    /// The record's pages, in the order they are read most.
    private var pages: [Page] {
        [
            page(.labResults, ["lab", "blood", "test", "result"]),
            page(.measurements, ["vital", "measurement", "bp", "blood pressure", "weight"]),
            page(.medicines, ["medication", "pill", "rx", "dose"]),
            page(.visits, ["doctor", "clinic", "appointment", "hospital"]),
            page(.conditions, ["diagnosis", "problem", "illness"]),
            page(.allergies, ["allergy", "reaction", "intolerance"]),
            page(.symptoms, ["pain", "symptom", "feel"]),
            page(.careEvents, ["vaccine", "immunisation", "procedure", "surgery"]),
            page(.documents, ["document", "file", "pdf", "report", "scan", "photo"]),
            page(.briefs, ["visit brief", "brief", "summary", "doctor prep"]),
            page(.followUps, ["followup", "reminder", "todo", "recheck"]),
        ]
    }

    private func page(_ place: Place, _ keywords: [String]) -> Page {
        Page(place: place, keywords: keywords, fact: shell.fact(of: place))
    }

    private func matchingCategories(for term: String) -> [Page] {
        let needle = term.lowercased()
        return pages.filter { page in
            page.place.title.lowercased().contains(needle) || page.keywords.contains { $0.contains(needle) }
        }
    }

    private static let signalCatalog: [SignalCatalogHit] = SignalCatalogItem.all.map { item in
        SignalCatalogHit(
            id: "sig-\(item.key)",
            metricKey: item.key,
            title: item.title,
            subtitle: item.subtitle,
            symbol: item.symbol,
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
        case "thread": "Threads"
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

    private static func symbol(for kind: String) -> String {
        switch kind {
        case "thread": "point.topleft.down.to.point.bottomright.curvepath"
        case "test", "lab_result": Place.labResults.symbol
        case "none_known": Place.allergies.symbol
        case "follow_up": Place.followUps.symbol
        case "document": Place.documents.symbol
        case "brief": Place.briefs.symbol
        default: Place(rawValue: kind)?.symbol ?? "doc.text"
        }
    }
}

extension Shell {
    /// The one fact My Health says of a page: what is current, or how many.
    func fact(of place: Place) -> String {
        let count = counts?.of(place)
        let rows = { (page: OfflinePage) in ((self.pages[page]?.value as? RecordPage)?.groups ?? []).flatMap(\.rows.rows) }
        switch place {
        case .labResults:
            let tests = (pages[.labs]?.value as? LabResults)?.sections.reduce(0) { $0 + $1.tests.count } ?? 0
            return tests > 0 ? Words.plural(tests, "test", "tests") : ""
        case .measurements:
            let newest = vitals?.first?.newest
            return [newest?.text, newest?.unit].compactMap(\.self).joined(separator: " ")
        case .medicines:
            return overview?.tiles.first { $0.kind == place.rawValue }?.now.flatMap { $0 > 0 ? "\($0) current" : nil } ?? ""
        case .symptoms:
            let ongoing = rows(.symptoms).count { $0.status == "ongoing" }
            return ongoing > 0 ? "\(ongoing) ongoing" : count.map { $0 > 0 ? String($0) : "" } ?? ""
        case .visits: return count.map { $0 > 0 ? Words.plural($0, "visit", "visits") : "" } ?? ""
        case .documents: return documentCount.map { $0 > 0 ? String($0) : "" } ?? ""
        case .briefs: return briefCount.map { $0 > 0 ? String($0) : "" } ?? ""
        case .followUps: return count.map { $0 > 0 ? "\($0) open" : "" } ?? ""
        case .conditions, .allergies, .careEvents:
            return Words.fact(place, count: count, tile: overview?.tiles.first { $0.kind == place.rawValue })
        case .chat, .overview: return ""
        }
    }
}
