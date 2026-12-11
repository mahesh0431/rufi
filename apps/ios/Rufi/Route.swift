import Foundation

/// The four bottom-bar destinations, each keeping its own warm navigation stack.
nonisolated enum Tab: String, CaseIterable, Hashable, Identifiable, Sendable {
    case chat, today, browse, profile

    var id: String { rawValue }

    var title: String {
        switch self {
        case .chat: "Chat"
        case .today: "Today"
        case .browse: "Browse"
        case .profile: "This iPhone"
        }
    }

    func symbol(selected: Bool) -> String {
        switch self {
        case .chat: selected ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right"
        case .today: selected ? "sun.horizon.fill" : "sun.horizon"
        case .browse: selected ? "heart.text.clipboard.fill" : "heart.text.clipboard"
        case .profile: selected ? "person.crop.circle.fill" : "person.crop.circle"
        }
    }
}

/// The places in Rufi, in the Mac's order. Settings and Help are on the Mac only.
nonisolated enum Place: String, CaseIterable, Hashable, Sendable {
    case chat, overview
    case labResults = "lab_result", measurements = "measurement", medicines = "medicine_use", visits = "visit"
    case conditions = "condition", allergies = "allergy", symptoms = "symptom", careEvents = "care_event"
    case followUps, documents

    /// The health record's pages.
    static let record: [Place] = [
        .labResults, .measurements, .medicines, .visits, .conditions, .allergies, .symptoms, .careEvents,
    ]

    /// Its page's title.
    var title: String {
        switch self {
        case .chat: "Rufi"
        case .overview: "Today"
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

    init(person: String, at tab: Tab = .chat) {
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

    static func browsePath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/browse"
    }

    static func healthPath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/apple-health"
    }

    static func profilePath(_ person: String) -> String {
        let encoded = person.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? person
        return "/people/\(encoded)/profile"
    }

    private static func rootPage(for tab: Tab, person: String) -> Page {
        switch tab {
        case .chat: Page(path: Place.chat.path(person), title: "Rufi")
        case .today: Page(path: Place.overview.path(person), title: "Today")
        case .browse: Page(path: browsePath(person), title: "Browse")
        case .profile: Page(path: profilePath(person), title: "This iPhone")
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
            tab = .chat
            popped(.chat, to: [])
            return root(for: .chat)
        }
        if path == Place.overview.path(person) {
            tab = .today
            popped(.today, to: [])
            return root(for: .today)
        }
        if path == Self.browsePath(person) {
            tab = .browse
            popped(.browse, to: [])
            return root(for: .browse)
        }
        if path == Self.profilePath(person) {
            tab = .profile
            popped(.profile, to: [])
            return root(for: .profile)
        }

        let destination = targetTab ?? tab
        tab = destination
        let screen = Screen()
        pages[screen.id] = Page(path: path, title: titleFor(path))
        stacks[destination, default: []].append(screen)
        return screen
    }

    /// Jumps to a named `Place`: Chat and Today switch to their tab root;
    /// Browse places open cleanly on Browse with Back returning to Browse.
    @discardableResult
    mutating func choose(_ place: Place) -> Screen {
        switch place {
        case .chat:
            tab = .chat
            popped(.chat, to: [])
            return root(for: .chat)
        case .overview:
            tab = .today
            popped(.today, to: [])
            return root(for: .today)
        default:
            tab = .browse
            popped(.browse, to: [])
            let screen = Screen()
            pages[screen.id] = Page(path: place.path(person), title: place.title)
            stacks[.browse] = [screen]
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
        if path == Self.healthPath(person) { return "Apple Health" }
        if let place = Place.allCases.first(where: { $0.path(person) == path }) {
            return place.title
        }
        return ""
    }
}
