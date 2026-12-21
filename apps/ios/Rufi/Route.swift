import Foundation

/// The four bottom-bar destinations, each keeping its own warm navigation stack.
nonisolated enum Tab: String, CaseIterable, Hashable, Identifiable, Sendable {
    case focus, rufi, myHealth, settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .focus: "Focus"
        case .rufi: "Rufi"
        case .myHealth: "My Health"
        case .settings: "Settings"
        }
    }

    func symbol(selected: Bool) -> String {
        switch self {
        case .focus: selected ? "sun.horizon.fill" : "sun.horizon"
        case .rufi: selected ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right"
        case .myHealth: selected ? "heart.text.clipboard.fill" : "heart.text.clipboard"
        case .settings: selected ? "gearshape.fill" : "gearshape"
        }
    }
}

/// The places in Rufi. Settings and Help are on the Mac only.
nonisolated enum Place: String, CaseIterable, Hashable, Sendable {
    case chat, overview
    case labResults = "lab_result", measurements = "measurement", medicines = "medicine_use", visits = "visit"
    case conditions = "condition", allergies = "allergy", symptoms = "symptom", careEvents = "care_event"
    case followUps, documents, briefs

    /// The health record's pages.
    static let record: [Place] = [
        .labResults, .measurements, .medicines, .visits, .conditions, .allergies, .symptoms, .careEvents,
    ]

    /// Its page's title.
    var title: String {
        switch self {
        case .chat: "Rufi"
        case .overview: "Focus"
        case .labResults: "Labs"
        case .measurements: "Vitals"
        case .medicines: "Medicines"
        case .visits: "Visits"
        case .conditions: "Conditions"
        case .allergies: "Allergies"
        case .symptoms: "Symptoms"
        case .careEvents: "Care events"
        case .followUps: "Follow-ups"
        case .documents: "Documents"
        case .briefs: "Visit briefs"
        }
    }

    var symbol: String {
        switch self {
        case .chat: "bubble.left.and.bubble.right"
        case .overview: "sun.horizon"
        case .labResults: "flask"
        case .measurements: "waveform.path.ecg"
        case .medicines: "pills"
        case .visits: "stethoscope"
        case .conditions: "cross.case"
        case .allergies: "exclamationmark.shield"
        case .symptoms: "heart.text.clipboard"
        case .careEvents: "syringe"
        case .followUps: "clock"
        case .documents: "doc.text"
        case .briefs: "doc.richtext"
        }
    }

    /// Its page, for `person`.
    func path(_ person: String) -> String {
        let at = "/people/\(person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person)"
        return switch self {
        case .chat: "\(at)/chat"
        case .overview: "/"
        case .followUps: "\(at)/follow-ups"
        case .documents: "\(at)/documents"
        case .briefs: "\(at)/briefs"
        default: "\(at)/record/\(rawValue)"
        }
    }

    /// The place for the page at `path`, if any.
    static func current(at path: String, person: String) -> Place? {
        let page = path.split(separator: "?", maxSplits: 1).first.map(String.init) ?? path
        return allCases.first { place in
            let own = place.path(person)
            return page == own || (place != .overview && page.hasPrefix(own + "/"))
        }
    }
}

/// One page in a tab's stack. Its address and title can change as the page loads.
struct Screen: Hashable, Identifiable {
    let id = UUID()
}

/// Where the person is across all four warm tabs: each tab keeps its own root
/// screen and pushed stack so switching tabs is instant and preserves state.
struct Navigator {
    struct Page: Equatable {
        var path: String
        var title: String
    }

    let person: String
    private(set) var tab: Tab
    private(set) var roots: [Tab: Screen]
    private(set) var stacks: [Tab: [Screen]]
    private(set) var pages: [Screen.ID: Page]

    init(person: String, at tab: Tab = .focus) {
        self.person = person
        self.tab = tab
        var roots: [Tab: Screen] = [:]
        var stacks: [Tab: [Screen]] = [:]
        var pages: [Screen.ID: Page] = [:]
        for item in Tab.allCases {
            let root = Screen()
            roots[item] = root
            stacks[item] = []
            pages[root.id] = Self.rootPage(for: item, person: person)
        }
        self.roots = roots
        self.stacks = stacks
        self.pages = pages
    }

    static func myHealthPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/health"
    }

    /// Legacy alias preserved for older deep links.
    static func browsePath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/browse"
    }

    static func signalsPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/signals"
    }

    static func signalPath(
        _ person: String,
        metric: String,
        source: String? = nil,
        producer: String? = nil
    ) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        let encodedMetric = metric.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? metric
        var components = URLComponents()
        components.path = "/people/\(encoded)/signals/\(encodedMetric)"
        var queryItems: [URLQueryItem] = []
        if let source, !source.isEmpty {
            queryItems.append(URLQueryItem(name: "source", value: source))
        }
        if let producer, !producer.isEmpty {
            queryItems.append(URLQueryItem(name: "producer", value: producer))
        }
        if !queryItems.isEmpty { components.queryItems = queryItems }
        return components.string ?? "/people/\(encoded)/signals/\(encodedMetric)"
    }

    static func briefsPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/briefs"
    }

    static func healthPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/apple-health"
    }

    static func profilePath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/profile"
    }

    static func widgetsPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/widgets"
    }

    static func remindersPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/reminders"
    }

    private static func rootPage(for tab: Tab, person: String) -> Page {
        switch tab {
        case .focus: Page(path: Place.overview.path(person), title: "Focus")
        case .rufi: Page(path: Place.chat.path(person), title: "Rufi")
        case .myHealth: Page(path: myHealthPath(person), title: "My Health")
        case .settings: Page(path: profilePath(person), title: "Settings")
        }
    }

    func root(for tab: Tab) -> Screen {
        roots[tab]!
    }

    func stack(for tab: Tab) -> [Screen] {
        stacks[tab] ?? []
    }

    /// The page on top of the active tab.
    var top: Screen {
        stacks[tab]?.last ?? roots[tab]!
    }

    /// The place of the page on top of the active tab, if any.
    var current: Place? {
        pages[top.id].flatMap { Place.current(at: $0.path, person: person) }
    }

    func page(_ screen: Screen) -> Page? {
        pages[screen.id]
    }

    func page(at id: Screen.ID) -> Page? {
        pages[id]
    }

    /// Switches to `next`, or pops to root when tapping the already-active tab.
    mutating func select(_ next: Tab) {
        if next == tab {
            popped(next, to: [])
        } else {
            tab = next
        }
    }

    /// Opens `path`: root tab paths switch directly to that tab at its root;
    /// any other page pushes onto the target tab's stack (defaulting to the active tab).
    @discardableResult
    mutating func go(_ path: String, in targetTab: Tab? = nil) -> Screen {
        if path == Place.chat.path(person) {
            tab = .rufi
            popped(.rufi, to: [])
            return root(for: .rufi)
        }
        if path == Place.overview.path(person) {
            tab = .focus
            popped(.focus, to: [])
            return root(for: .focus)
        }
        if path == Self.myHealthPath(person) || path == Self.browsePath(person) {
            tab = .myHealth
            popped(.myHealth, to: [])
            return root(for: .myHealth)
        }
        if path == Self.profilePath(person) {
            tab = .settings
            popped(.settings, to: [])
            return root(for: .settings)
        }

        let destination = targetTab ?? tab
        tab = destination
        let screen = Screen()
        pages[screen.id] = Page(path: path, title: titleFor(path))
        stacks[destination, default: []].append(screen)
        return screen
    }

    /// Jumps to a named `Place`: Rufi and Focus switch to their tab root;
    /// My Health places open cleanly on My Health with Back returning to My Health.
    @discardableResult
    mutating func choose(_ place: Place) -> Screen {
        switch place {
        case .chat:
            tab = .rufi
            popped(.rufi, to: [])
            return root(for: .rufi)
        case .overview:
            tab = .focus
            popped(.focus, to: [])
            return root(for: .focus)
        default:
            tab = .myHealth
            popped(.myHealth, to: [])
            let screen = Screen()
            pages[screen.id] = Page(path: place.path(person), title: place.title)
            stacks[.myHealth] = [screen]
            return screen
        }
    }

    /// The page in `screen` drew at `path`, with its title.
    mutating func drawn(_ screen: Screen.ID, _ path: String, _ title: String) {
        guard pages[screen] != nil else { return }
        pages[screen]?.path = path
        pages[screen]?.title = title
    }

    /// Back, or the edge swipe, updated `tab`'s stack.
    mutating func popped(_ tab: Tab, to stack: [Screen]) {
        stacks[tab] = stack
        var kept = Set(roots.values.map(\.id))
        for screens in stacks.values {
            for screen in screens { kept.insert(screen.id) }
        }
        pages = pages.filter { kept.contains($0.key) }
    }

    private func titleFor(_ path: String) -> String {
        if path == Place.careEvents.path(person) + "?type=procedure" { return "Procedures" }
        if path == Self.healthPath(person) { return "Apple Health" }
        if path == Self.signalsPath(person) { return "Signals" }
        let signalPrefix = Self.signalsPath(person) + "/"
        if path.hasPrefix(signalPrefix) {
            let tail = String(path.dropFirst(signalPrefix.count))
            let metricKey = tail.split(separator: "?", maxSplits: 1).first.map(String.init) ?? tail
            if let item = SignalCatalogItem.byKey(metricKey) {
                return item.title
            }
        }
        if path == Self.briefsPath(person) { return "Visit briefs" }
        if path == Self.profilePath(person) { return "Settings" }
        if path == Self.widgetsPath(person) { return "Widgets" }
        if path == Self.remindersPath(person) { return "Reminders" }
        if let place = Place.allCases.first(where: { $0.path(person) == path }) {
            return place.title
        }
        return ""
    }
}
