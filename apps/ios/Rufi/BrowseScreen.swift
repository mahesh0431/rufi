import SwiftUI

/// My Health (Tab 3): unified search across records, documents, visit briefs, and
/// device signals; a persistent `Records | Signals` segmented switcher; 4 calm
/// Health Record groups rendered with one generic responsive tile primitive; and
/// the full Day/Week/Month synced Signals history & Workouts view.
struct BrowseScreen: View {
    @Bindable var shell: Shell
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
        let title: String
        let subtitle: String
        let symbol: String
        let tint: Color
        let keywords: [String]
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                header
                searchField

                if trimmedQuery.isEmpty {
                    sectionSwitcher
                    if shell.myHealthSection == .records {
                        recordsContent
                    } else {
                        SignalsHistorySection(shell: shell, health: health)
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
            _ = await (c, h)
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
            _ = await (c, h)
            let current = trimmedQuery
            if !current.isEmpty {
                await runSearch(for: current, debounce: false)
            }
        }
    }

    // MARK: - Header & Switcher

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            Text("My Health")
                .font(.system(size: 32, weight: .bold))
                .foregroundStyle(theme.ink)
            Spacer(minLength: 8)
            ProfileAvatarButton(shell: shell)
        }
        .padding(.horizontal, 2)
    }

    private var sectionSwitcher: some View {
        Picker("My Health view", selection: $shell.myHealthSection) {
            ForEach(Shell.MyHealthSection.allCases) { section in
                Text(section.title).tag(section)
            }
        }
        .pickerStyle(.segmented)
        .sensoryFeedback(.selection, trigger: shell.myHealthSection)
    }

    // MARK: - Records (4 Calm Groups Using One Generic Tile Primitive)

    private var recordsContent: some View {
        let columns = [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)]
        return VStack(alignment: .leading, spacing: 16) {
            recordGroup("Results", items: resultsItems, columns: columns) {
                if shell.charts.history.hasAnyData {
                    Button {
                        withAnimation(.snappy(duration: 0.2)) {
                            shell.myHealthSection = .signals
                        }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "waveform.path.ecg")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(theme.accent)
                            Text("From Signals · View synced trends & readings")
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(theme.muted)
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(theme.card, in: .rect(cornerRadius: 12))
                        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.hairline, lineWidth: 0.75) }
                    }
                    .buttonStyle(.plain)
                }
            }
            recordGroup("Care", items: careItems, columns: columns)
            recordGroup("Health history", items: historyItems, columns: columns)
            recordGroup("Files", items: filesItems, columns: columns)
        }
    }

    private func recordGroup<Footer: View>(
        _ title: String,
        items: [TileItem],
        columns: [GridItem],
        @ViewBuilder footer: () -> Footer = { EmptyView() }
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
            footer()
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
                    shell.myHealthSection = .signals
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

    private static let signalCatalog: [SignalCatalogHit] = [
        SignalCatalogHit(id: "sig-sleep", title: "Sleep", subtitle: "Main sleep & naps in Signals", symbol: "moon.fill", tint: .teal, keywords: ["sleep", "nap", "rem", "deep"]),
        SignalCatalogHit(id: "sig-steps", title: "Steps", subtitle: "Daily totals in Signals", symbol: "figure.walk", tint: .indigo, keywords: ["steps", "walking", "distance", "flights"]),
        SignalCatalogHit(id: "sig-rhr", title: "Resting HR & HRV", subtitle: "Heart rate trends in Signals", symbol: "heart.fill", tint: .pink, keywords: ["resting hr", "heart rate", "rhr", "hrv", "pulse"]),
        SignalCatalogHit(id: "sig-energy", title: "Active Energy", subtitle: "Calories & exercise in Signals", symbol: "flame.fill", tint: .orange, keywords: ["active energy", "calories", "kcal", "exercise"]),
        SignalCatalogHit(id: "sig-workouts", title: "Workouts", subtitle: "Synced sessions in Signals", symbol: "figure.run", tint: .green, keywords: ["workout", "workouts", "running", "cycling", "swimming"]),
        SignalCatalogHit(id: "sig-bp", title: "Blood pressure", subtitle: "Synced cuff readings in Signals", symbol: "waveform.path.ecg", tint: .red, keywords: ["bp", "blood pressure", "hypertension", "cuff"]),
        SignalCatalogHit(id: "sig-ecg", title: "ECG & rhythm alerts", subtitle: "Heart rhythm events in Signals", symbol: "waveform.path.ecg.rectangle", tint: .pink, keywords: ["ecg", "ekg", "afib", "irregular rhythm"]),
        SignalCatalogHit(id: "sig-spo2", title: "Blood oxygen & breathing", subtitle: "SpO2 & respiratory rate in Signals", symbol: "lungs.fill", tint: .blue, keywords: ["spo2", "blood oxygen", "respiratory", "wrist temp"]),
        SignalCatalogHit(id: "sig-body", title: "Weight & blood glucose", subtitle: "Body & fitness readings in Signals", symbol: "scalemass.fill", tint: .purple, keywords: ["weight", "body fat", "glucose", "vo2", "cardio"]),
    ]

    private func matchingSignals(for term: String) -> [SignalCatalogHit] {
        let needle = term.lowercased()
        if "signals".contains(needle) || "apple health".contains(needle) {
            return Array(Self.signalCatalog.prefix(5))
        }
        return Self.signalCatalog.filter { hit in
            hit.title.lowercased().contains(needle)
                || hit.keywords.contains(where: { $0.contains(needle) })
        }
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
            await shell.charts.reload(shell)
        }
        .refreshable {
            await shell.charts.reload(shell)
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

    @Environment(\.colorScheme) private var colorScheme

    @State private var grain: HealthPeriod = .day
    @State private var selectedDayLocalDate: String = HealthDates.localDate(of: .now, in: .current)
    @State private var selectedWeekId = ""
    @State private var selectedMonthId = ""
    @State private var stripHaptic = 0

    private var history: HealthHistory { shell.charts.history }
    private var person: String { shell.pairing.person.id }
    private var theme: Theme { shell.theme }
    private var hasHealthHistory: Bool { history.hasAnyData }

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
            if hasHealthHistory {
                HStack(spacing: 8) {
                    PeriodSegmentedPicker(selection: $grain, theme: theme)
                        .sensoryFeedback(.selection, trigger: grain)
                    if !isViewingLatest {
                        Button {
                            jumpToToday()
                        } label: {
                            Text("Today")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(theme.accentInk)
                                .padding(.horizontal, 11)
                                .padding(.vertical, 7)
                                .background(theme.accentSoft, in: .capsule)
                        }
                        .buttonStyle(.plain)
                    }
                }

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
            } else if shell.away || shell.charts.problem != nil {
                Waiting(shell: shell, problem: shell.charts.problem)
                    .frame(height: 180)
            }

            if let health {
                appleHealthConnectionRow(health: health)
            }
        }
        .onAppear {
            syncSelectionToLatestIfNeeded()
        }
        .onChange(of: history.todayLocalDate) { _, _ in
            syncSelectionToLatestIfNeeded()
        }
        .onChange(of: health?.lastSyncAt) { _, _ in
            Task { await shell.charts.reload(shell) }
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
                    NavigationLink {
                        MetricDetailView(
                            metric: metric,
                            initialGrain: grain,
                            initialDayLocalDate: selectedDay?.localDate ?? history.todayLocalDate,
                            initialWeekId: selectedWeek?.id ?? history.weeks.last?.id ?? "",
                            initialMonthId: selectedMonth?.id ?? history.months.last?.id ?? "",
                            health: health,
                            shell: shell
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
        if let kcal = workout.activeEnergyKcal, kcal >= 1 {
            parts.append("\(Int(kcal.rounded())) kcal")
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
