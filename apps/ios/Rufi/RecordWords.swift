import Foundation

// The record's words on the iPhone, the same as the Mac's pages say them
// (apps/web/src/dates.ts, record.tsx, overview.tsx, follow-ups.tsx): worked
// out from the saved record, never by the AI. Keep the two in step.
nonisolated enum Words {
    static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    static let weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

    /// The pages by their title.
    static let titles: [String: String] = [
        "lab_result": "Lab results", "measurement": "Vitals", "medicine_use": "Medicines",
        "visit": "Visits", "condition": "Conditions", "allergy": "Allergies",
        "symptom": "Symptoms", "care_event": "Care events",
    ]

    static let status: [String: String] = [
        "current": "Taking now", "paused": "Paused", "stopped": "Stopped", "completed": "Completed",
        "ongoing": "Ongoing", "resolved": "Resolved", "active": "Active", "inactive": "Inactive",
        "planned": "Planned", "cancelled": "Cancelled", "done": "Done", "not_done": "Not done", "open": "Open", "dropped": "Dropped",
    ]

    static let actions: [String: String] = [
        "add": "Added", "change": "Changed", "remove": "Removed", "restore": "Put back",
        "link": "Another source added", "unlink": "A source taken off",
    ]

    /// The follow-ups page's groups.
    static let headings: [String: String] = [
        "overdue": "Overdue", "due": "Due now", "coming_up": "Coming up", "later": "Later",
        "next_visit": "At the next visit", "no_date": "No date", "done": "Done", "dropped": "Dropped",
    ]

    // MARK: Dates

    /// "2026-08-12" → "12 Aug 2026"; "2026-08" → "Aug 2026"; "2026" →
    /// "2026"; "2026-05-20T08:30" → "20 May 2026 08:30", the time as stored.
    /// Text that isn't a date is shown as it is.
    static func printed(_ value: String) -> String {
        let pattern = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}:\d{2}))?)?)?$/
        guard let match = value.wholeMatch(of: pattern) else { return value }
        let year = String(match.1)
        guard let month = match.2 else { return year }
        guard let number = Int(month), (1...12).contains(number) else { return value }
        let name = months[number - 1]
        guard let day = match.3 else { return "\(name) \(year)" }
        let date = "\(Int(day) ?? 0) \(name) \(year)"
        return match.4.map { "\(date) \($0)" } ?? date
    }

    /// A record's date as a time on a chart: the start of its period, in
    /// this iPhone's time zone, as the Mac's charts place it ("2025-03" at
    /// 1 March 2025, 00:00). Its numbers are always Gregorian: the phone's
    /// own calendar, Buddhist or any other, gives only its time zone. Nil
    /// for other words.
    static func placed(_ value: String, calendar phone: Calendar = .current) -> Date? {
        let calendar = Calendar.phone(in: phone.timeZone)
        let pattern = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2}))?)?)?$/
        guard let match = value.wholeMatch(of: pattern) else { return nil }
        let part = { (digits: Substring?, start: Int) in digits.flatMap { Int($0) } ?? start }
        let month = part(match.2, 1)
        guard (1...12).contains(month) else { return nil }
        return calendar.date(from: DateComponents(year: Int(match.1), month: month, day: part(match.3, 1),
                                                  hour: part(match.4, 0), minute: part(match.5, 0)))
    }

    static func printed(_ when: Dated?) -> String? {
        when.map { printed($0.date) }
    }

    /// From one date to another, as known.
    static func span(_ from: Dated?, _ to: Dated?) -> String? {
        switch (printed(from), printed(to)) {
        case let (from?, to?): "\(from) to \(to)"
        case let (from?, nil): "since \(from)"
        case let (nil, to?): "until \(to)"
        case (nil, nil): nil
        }
    }

    private final class ISO8601Parser: @unchecked Sendable {
        static let shared = ISO8601Parser()
        private static let maxCachedEntries = 2048

        private enum CachedDate {
            case valid(Date)
            case invalid
        }

        private let lock = NSLock()
        private let fractional: ISO8601DateFormatter
        private let whole: ISO8601DateFormatter
        private var cache: [String: CachedDate] = [:]

        init() {
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            self.fractional = fractional
            let whole = ISO8601DateFormatter()
            whole.formatOptions = [.withInternetDateTime]
            self.whole = whole
        }

        func parse(_ iso: String) -> Date? {
            lock.withLock {
                if let cached = cache[iso] {
                    switch cached {
                    case let .valid(date): return date
                    case .invalid: return nil
                    }
                }
                let parsed: Date? = if iso.contains(".") {
                    fractional.date(from: iso) ?? whole.date(from: iso)
                } else {
                    whole.date(from: iso) ?? fractional.date(from: iso)
                }
                if cache.count >= Self.maxCachedEntries {
                    cache.removeAll(keepingCapacity: true)
                }
                cache[iso] = parsed.map(CachedDate.valid) ?? .invalid
                return parsed
            }
        }
    }

    private final class DayComponentsCache: @unchecked Sendable {
        static let shared = DayComponentsCache()
        private static let maxCachedEntries = 2048

        private struct Key: Hashable {
            let iso: String
            let calendarIdentifier: Calendar.Identifier
            let timeZoneIdentifier: String
        }

        private enum CachedValue {
            case some(DateComponents)
            case none
        }

        private let lock = NSLock()
        private var cache: [Key: CachedValue] = [:]

        func components(for iso: String, calendar: Calendar) -> DateComponents? {
            let key = Key(
                iso: iso,
                calendarIdentifier: calendar.identifier,
                timeZoneIdentifier: calendar.timeZone.identifier
            )
            if let cached = lock.withLock({ cache[key] }) {
                switch cached {
                case let .some(parts): return parts
                case .none: return nil
                }
            }
            let computed = Words.instant(iso).map { calendar.dateComponents([.year, .month, .day], from: $0) }
            lock.withLock {
                if cache.count >= Self.maxCachedEntries {
                    cache.removeAll(keepingCapacity: true)
                }
                cache[key] = computed.map(CachedValue.some) ?? .none
            }
            return computed
        }
    }

    /// An ISO time.
    static func instant(_ iso: String) -> Date? {
        ISO8601Parser.shared.parse(iso)
    }

    /// Cached Gregorian/local calendar day components (`year`, `month`, `day`) for an ISO timestamp.
    static func dayComponents(for iso: String, calendar: Calendar = .current) -> DateComponents? {
        DayComponentsCache.shared.components(for: iso, calendar: calendar)
    }

    /// "at 18:30 on 4 Oct 2026", in this phone's time zone.
    static func time(_ iso: String, calendar: Calendar = .current) -> String {
        guard let at = instant(iso) else { return iso }
        let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: at)
        return "at \(clock(parts)) on \(parts.day ?? 0) \(months[(parts.month ?? 1) - 1]) \(parts.year ?? 0)"
    }

    /// When a save was: "Today 01:45", "Yesterday 18:02", else "18:31 on 3 Sep 2026".
    static func savedAt(_ iso: String, now: Date, calendar: Calendar = .current) -> String {
        guard let at = instant(iso) else { return iso }
        let parts = calendar.dateComponents([.hour, .minute], from: at)
        if calendar.isDate(at, inSameDayAs: now) { return "Today \(clock(parts))" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
           calendar.isDate(at, inSameDayAs: yesterday) {
            return "Yesterday \(clock(parts))"
        }
        return String(time(iso, calendar: calendar).dropFirst(3))
    }

    /// "Saturday 7 November" for today's greeting.
    static func today(_ now: Date, calendar: Calendar = .current) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .omitted, locale: Locale(identifier: "en_GB"), calendar: calendar)
        style.timeZone = calendar.timeZone
        return now.formatted(style.weekday(.wide).day().month(.wide))
    }

    /// "Sun, 15 Nov" for Today's top header.
    static func shortToday(_ now: Date, calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.weekday, .day, .month], from: now)
        let weekday = weekdays[(parts.weekday ?? 1) - 1]
        let month = months[(parts.month ?? 1) - 1]
        return "\(weekday), \(parts.day ?? 0) \(month)"
    }

    /// Good morning, afternoon or evening, by the hour.
    static func greeting(_ now: Date, calendar: Calendar = .current) -> String {
        let hour = calendar.component(.hour, from: now)
        return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"
    }

    private static func clock(_ parts: DateComponents) -> String {
        String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    // MARK: Rows

    /// What a row says: its title, a detail, its status and its date.
    struct Cells: Equatable {
        var title: String
        var detail = ""
        var status = ""
        var date = ""
    }

    /// A row's cells, the Mac's `cellsOf` for the kinds the phone draws.
    static func cells(_ row: RecordRow) -> Cells {
        let state = status[row.status ?? ""] ?? ""
        let joined = { (parts: [String?]) in parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
        switch row.kind {
        case "condition":
            return Cells(title: row.name ?? "", detail: row.certainty == "unknown" ? "" : row.certainty ?? "",
                         status: state, date: printed(row.recognised) ?? "")
        case "allergy":
            return Cells(title: row.substance ?? "", detail: row.reaction ?? "", status: state,
                         date: printed(row.reacted) ?? "")
        case "symptom":
            return Cells(title: row.name ?? "", detail: joined([row.severity, row.location]), status: state,
                         date: span(row.onset, row.ended) ?? "")
        case "care_event":
            return Cells(title: row.name ?? "", detail: joined([row.type, row.provider]), status: state,
                         date: printed(row.date) ?? "")
        case "none_known":
            return Cells(title: "No known allergies", date: row.asserted.map { "as of \(printed($0))" } ?? "")
        case "follow_up":
            let date: String = switch row.due {
            case .nextVisit: "at the next visit"
            case .date(let when): printed(when.date)
            case nil: ""
            }
            return Cells(title: row.title ?? "", status: state, date: date)
        case "result":
            return Cells(title: [row.test, row.value, row.unit].compactMap { $0 }.joined(separator: " "),
                         detail: row.range ?? "", status: joined([row.flag, row.context]),
                         date: printed(row.measured) ?? "")
        case "test":
            return Cells(title: row.name ?? "", detail: joined([row.section, row.unit]))
        case "medicine_use":
            return Cells(title: [row.display_name ?? row.name, row.strength].compactMap { $0 }.joined(separator: " "),
                         detail: joined([row.amount, row.directions, row.times?.joined(separator: ", ")]),
                         status: state, date: span(row.started, row.ended) ?? "")
        case "visit":
            let title = joined([row.doctor, row.place])
            let date = row.ended.map { "\(printed(row.date) ?? "?") to \(printed($0.date))" } ?? printed(row.date) ?? ""
            return Cells(title: title.isEmpty ? row.reason ?? "Visit" : title,
                         detail: joined([row.reason, row.cited.flatMap { $0 > 0 ? plural($0, "record", "records") + " from it" : nil }]),
                         status: row.status == "planned" || row.status == "cancelled" ? state : row.setting ?? "", date: date)
        default:
            return Cells(title: row.name ?? row.title ?? "")
        }
    }

    /// The page a row is on: a result on its category's.
    static func page(of row: RecordRow) -> String? {
        if row.kind == "result" { return row.category == "measurement" ? "measurement" : "lab_result" }
        if row.kind == "none_known" { return "allergy" }
        return titles[row.kind] == nil ? nil : row.kind
    }

    /// Where a row opens: on its page, by its id, with its kind when the
    /// page's is another ("No known allergies" on Allergies).
    static func address(of row: RecordRow, person: String) -> String? {
        rowPath(row).map { "/people/\(person)" + $0 }
    }

    static func rowPath(_ row: RecordRow) -> String? {
        if row.kind == "visit" { return "/visits/\(row.id)" }
        if row.kind == "follow_up" { return "/follow-ups?open=\(row.id)" }
        if row.kind == "test" { return "/tests/\(row.id)" }
        if row.kind == "thread" { return "/threads/\(row.id)" }
        guard let page = page(of: row) else { return nil }
        return "/record/\(page)?open=\(row.id)" + (row.kind == page ? "" : "&kind=\(row.kind)")
    }

    /// What a follow-up is about, by the record it names, and what that was
    /// amended to: "TSH 2.1 mIU/L · 12 Aug 2026 · amended to 4.6 mIU/L".
    static func about(_ named: RecordRow, now current: RecordRow) -> String {
        let cells = cells(named)
        let label = [cells.title, cells.date].filter { !$0.isEmpty }.joined(separator: " · ")
        guard current.id != named.id else { return label }
        let value = [current.value, current.unit].compactMap { $0 }.joined(separator: " ")
        return "\(label) · amended to \(value.isEmpty ? Words.cells(current).title : value)"
    }

    /// A field's value in a change, as a person reads it.
    static func value(_ value: JSONValue?) -> String {
        switch value {
        case nil, .null: "not known"
        case .object(let fields):
            if case .string(let date)? = fields["date"] {
                printed(date)
            } else if fields["kind"] != nil {
                "another record"
            } else {
                fields.keys.sorted().joined(separator: ", ")
            }
        case .string("next_visit"): "the next visit"
        case .string(let words): words
        case .bool(let yes): yes ? "yes" : "no"
        case .number(let number): number.rounded() == number ? String(Int(number)) : String(number)
        case .array(let items): items.map { Self.value($0) }.joined(separator: ", ")
        }
    }

    /// One save in a row's history: "Added, from a document".
    static func change(_ change: RecordChange) -> String {
        let action = actions[change.action] ?? change.action
        guard change.action == "add" else { return action }
        return action + (change.fromMessage ? ", from your message" : change.fromVisit ? ", from a visit" : ", from a document")
    }

    // MARK: Overview

    /// How many conditions, allergies or care events there are, by what the
    /// record says of them. Only a "none known" the person stated says there
    /// are none, and one not known to be active isn't called "0 active".
    static func fact(_ place: Place, count: Int?, tile: Tile?) -> String {
        if tile?.noneKnown != nil { return "None known" }
        if let now = tile?.now, now > 0 { return "\(now) \(place == .allergies ? "active" : "ongoing")" }
        return count.map { $0 > 0 ? String($0) : "" } ?? ""
    }

    /// A document in Needs you, in a few words: "1 to check · 22 Dec".
    static func waits(_ document: Overview.Waiting, date: String?, now: Date) -> String {
        let what = switch document.state {
        case "failed": "Couldn't finish reading"
        case "unread_pages": "Couldn't be read"
        default: document.toCheck > 0 ? "\(document.toCheck) to check" : plural(document.results, "result", "results") + ", not saved"
        }
        return [what, date.map { thisYear($0, now: now) }].compactMap(\.self).joined(separator: " · ")
    }

    /// A follow-up in Needs you: "Was due 18 Dec", "Due today".
    static func needs(_ need: Overview.Need, now: Date, calendar: Calendar = .current) -> String {
        let words = whenDue(need.state, need.followUp.due, now: now, calendar: calendar)
        let short = words.hasPrefix("Overdue · was") ? "Was" + words.dropFirst("Overdue · was".count) : words
        return short.replacingOccurrences(of: " \(calendar.component(.year, from: now))", with: "")
    }

    /// A date as printed, this year's year left out.
    static func thisYear(_ date: String, now: Date, calendar: Calendar = .current) -> String {
        printed(date).replacingOccurrences(of: " \(calendar.component(.year, from: now))", with: "")
    }

    /// A planned visit: what it is for, then with whom and when.
    static func visitWords(_ row: RecordRow, now: Date) -> (title: String, detail: String) {
        let who = joined([row.doctor, row.place])
        let when = row.date.map { weekdayDate(String($0.date.prefix(10))) + ($0.date.count > 10 ? ", \($0.date.dropFirst(11))" : "") }
        return (row.reason ?? (who.isEmpty ? "Visit" : who), joined([row.reason == nil ? nil : who, when]))
    }

    /// How much of a medicine to take, before its strength: "1 tablet · 75 mcg".
    static func much(_ medicine: RecordRow) -> String { joined([medicine.amount, medicine.strength]) }

    /// A receipt's first line as plain words, and how many more.
    static func summary(_ receipt: String) -> String {
        let plain = { (line: String) -> String in
            var words = line.hasPrefix("- ") ? String(line.dropFirst(2)) : line
            words = words.replacing(/\\(.)|\*/) { String($0.output.1 ?? "") }
            return words
        }
        let lines = receipt.split(separator: "\n").map(String.init)
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty && plain($0) != "Saved" }
        guard let first = lines.first else { return "Saved" }
        if !first.hasPrefix("- ") || lines.count == 1 { return plain(first) }
        return "\(plain(first)) · and \(lines.count - 1) more"
    }

    // MARK: Results

    /// A result's value as printed: "6.8 %".
    static func value(of row: RecordRow) -> String {
        [row.value, row.unit].compactMap { $0 }.joined(separator: " ")
    }

    /// A result as its test's chart has it: in the test's unit, and how it was
    /// written when that is another: 116 mg/dL, "written as 6.4 mmol/L".
    static func inTest(_ row: RecordRow, unit: String?) -> (value: String, unit: String?, written: String?) {
        guard let first = row.test_number,
              first != row.number || row.test_second_number != row.second_number else { return (row.value ?? "", row.unit, nil) }
        let numbers = [first, row.test_second_number].compactMap { $0 }.map(number).joined(separator: "/")
        return ((row.comparator ?? "") + numbers, unit, "written as \(value(of: row))")
    }

    /// Whether two unit strings name the same unit (case- and space-insensitive).
    static func sameUnit(_ a: String?, _ b: String?) -> Bool {
        let plain = { (unit: String?) in (unit ?? "").trimmingCharacters(in: .whitespaces).lowercased() }
        let left = plain(a), right = plain(b)
        return !left.isEmpty && left == right
    }

    /// The shared unit already visible in the page's headline when every shown
    /// result uses it; nil when rows mix units or there is no common visible unit.
    static func commonRowUnit(_ rows: [RecordRow], testUnit: String?, visibleUnit: String?) -> String? {
        guard let visibleUnit, !visibleUnit.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let units = rows.filter { $0.problem == nil && $0.kind == "result" }.map { inTest($0, unit: testUnit).unit }
        guard !units.isEmpty, units.allSatisfy({ sameUnit($0, visibleUnit) }) else { return nil }
        return visibleUnit
    }

    /// The unit a history row prints beside its value: omitted only when it
    /// matches a common unit already visible on the page.
    static func rowUnit(shown: String?, common: String?) -> String? {
        guard let shown, !shown.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return sameUnit(shown, common) ? nil : shown
    }

    /// The unit a chart should show at rest: `chartUnit` whenever it is non-empty
    /// and the headline above doesn't unambiguously supply that same unit.
    static func chartUnitLabel(chartUnit: String?, headlineUnits: [String?]) -> String? {
        guard let chartUnit, !chartUnit.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let shown = headlineUnits.compactMap { $0?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard !shown.isEmpty, shown.allSatisfy({ sameUnit($0, chartUnit) }) else { return chartUnit }
        return nil
    }

    /// "Measured 12 Aug 2026 · entered in Rufi at 09:01 on 13 Aug 2026".
    static func entered(_ row: RecordRow, at entered: String?) -> String {
        [row.measured.map { "Measured \(printed($0.date))" }, entered.map { "entered in Rufi \(time($0))" }]
            .compactMap { $0 }.joined(separator: " · ")
    }

    static func number(_ value: Double) -> String {
        value.rounded() == value && abs(value) < 1e15 ? String(Int(value)) : String(value)
    }

    // MARK: Medicines

    /// "until 6 Nov, 08:00"; this year's year left out.
    static func until(_ until: Dated?, now: Date, calendar: Calendar = .current) -> String? {
        guard let until else { return nil }
        let parts = until.date.split(separator: "T", maxSplits: 1).map(String.init)
        let printed = printed(parts[0]).replacingOccurrences(of: " \(calendar.component(.year, from: now))", with: "")
        return "until \(printed)" + (parts.count > 1 ? ", \(parts[1])" : "")
    }

    /// A day of the Mac's ('YYYY-MM-DD') as Today's heading says it: "Sunday 8 November".
    static func day(of day: String) -> String {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        guard let at = try? Date(day + "T12:00:00Z", strategy: .iso8601) else { return day }
        return today(at, calendar: utc)
    }

    /// The day `count` days before `day`, both 'YYYY-MM-DD'.
    static func days(before day: String, _ count: Int) -> String? {
        guard let at = try? Date(day + "T12:00:00Z", strategy: .iso8601) else { return nil }
        return String(at.addingTimeInterval(TimeInterval(-count * 86_400)).ISO8601Format().prefix(10))
    }

    /// A log waiting on the iPhone: "Taken 08:12", "Skipped", "Undone".
    static func unsent(_ log: UnsentLog, calendar: Calendar = .current) -> String {
        switch log.state {
        case .taken: log.takenAt.map { "Taken \(clock($0, calendar: calendar))" } ?? "Taken"
        case .skipped: "Skipped"
        case .cleared: "Undone"
        }
    }

    /// Where a dose was logged: "Mac", "iPhone" or "Rufi AI".
    static func loggedWhere(_ by: String) -> String {
        by == "mac" ? "Mac" : by == "rufi_ai" ? "Rufi AI" : by.hasPrefix("app:") ? "iPhone" : by
    }

    /// An instant's local time: "21:02".
    static func clock(_ iso: String, calendar: Calendar = .current) -> String {
        guard let at = instant(iso) else { return iso }
        return clock(calendar.dateComponents([.hour, .minute], from: at))
    }

    /// A dose logged, on Today: "Taken 08:12 · iPhone", "Skipped · Mac".
    static func logged(_ logged: DoseLogged, calendar: Calendar = .current) -> String {
        let what = logged.state == "skipped" ? "Skipped" : logged.takenAt.map { "Taken \(clock($0, calendar: calendar))" } ?? "Taken"
        return "\(what) · \(loggedWhere(logged.by))"
    }

    /// One log in a medicine's doses: "08:00 taken 08:12 (iPhone, arrived 19:02)".
    static func dose(_ log: Doses.Log, calendar: Calendar = .current) -> String {
        let what = switch log.state {
        case "taken": log.takenAt.map { "taken \(clock($0, calendar: calendar))" } ?? "taken"
        case "skipped": "skipped"
        case "cleared": "undone"
        default: log.state
        }
        let place = log.by == "rufi_ai" ? "told Rufi AI" : loggedWhere(log.by)
        var late = ""
        if let logged = instant(log.loggedAt), let received = instant(log.receivedAt),
           received.timeIntervalSince(logged) >= 5 * 60 {
            late = ", arrived \(clock(log.receivedAt, calendar: calendar))"
        }
        return "\(log.doseAt.dropFirst(11)) \(what) (\(place)\(late))"
    }

    // MARK: Visits

    /// Rufi's or a doctor's Markdown as lines: bold and italics kept, a
    /// list's lines with their bullet. Until the chat brings a Markdown view.
    static func markdown(_ text: String) -> AttributedString {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.hasPrefix("- ") ? "• " + $0.dropFirst(2) : String($0) }
            .joined(separator: "\n")
        return (try? AttributedString(markdown: lines, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(lines)
    }

    /// A visit's setting and date: "clinic · 5 Oct 2026".
    static func visitWhen(_ row: RecordRow) -> String {
        joined([cells(row).status, cells(row).date])
    }

    /// What a record is, by its kind: "Lab result", "Medicine".
    static func noun(_ row: RecordRow) -> String {
        if row.kind == "result" { return row.category == "measurement" ? "Vital" : "Lab result" }
        return noun(kind: row.kind)
    }

    static func noun(kind: String) -> String {
        [
            "test": "Test", "medicine_use": "Medicine", "visit": "Visit", "condition": "Condition",
            "allergy": "Allergy", "symptom": "Symptom", "care_event": "Care event", "none_known": "Statement",
            "follow_up": "Follow-up", "profile": "Profile",
        ][kind] ?? "Record"
    }

    private static func joined(_ parts: [String?]) -> String {
        parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    // MARK: Follow-ups

    /// When a follow-up is due, from where it stands: "Overdue · was due
    /// Sep 2026", "Due this month", "Due today at 16:00", "Due 3 Nov 2026".
    static func whenDue(_ group: String, _ due: Due?, now: Date, calendar: Calendar = .current) -> String {
        guard let due else { return "No date" }
        guard case .date(let when) = due else { return "At the next visit" }
        let date = when.date
        switch group {
        case "overdue": return "Overdue · was due \(dueDate(date, now: now, calendar: calendar))"
        case "due":
            if date.count == 4 { return "Due this year" }
            if date.count == 7 { return "Due this month" }
            return "Due \(dueDate(date, now: now, calendar: calendar))"
        case "done", "dropped": return "Was due \(dueDate(date, now: now, calendar: calendar))"
        default: return date.count == 4 ? "Due in \(date)" : "Due \(dueDate(date, now: now, calendar: calendar))"
        }
    }

    /// A due with today and tomorrow as words.
    static func dueDate(_ date: String, now: Date, calendar: Calendar = .current) -> String {
        let time = date.firstMatch(of: /T(\d{2}:\d{2})$/).map { String($0.1) }
        let day = String(date.prefix(10))
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now
        let named = day == dayOf(now, calendar) ? "today" : day == dayOf(tomorrow, calendar) ? "tomorrow" : printed(day)
        return time.map { "\(named) at \($0)" } ?? named
    }

    private static func dayOf(_ at: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: at)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    static func plural(_ count: Int, _ one: String, _ many: String) -> String {
        "\(count) \(count == 1 ? one : many)"
    }
}
