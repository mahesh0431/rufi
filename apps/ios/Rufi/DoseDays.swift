import Foundation

/// The last 14 days of a medicine's doses, one mark a day: what the person
/// logged, with a correction kept as one, as the Mac works them out
/// (apps/web/src/dose-days.ts). A day with no log is not logged, never
/// missed.
nonisolated struct DoseDay: Equatable, Identifiable, Sendable {
    enum Mark: Equatable, Sendable {
        case taken, skipped
        /// Logged one way, then the other.
        case corrected
        case notLogged
        /// Nothing is known of the day: no log, and maybe no dose.
        case none

        var name: String {
            switch self {
            case .taken: "Taken"
            case .skipped: "Skipped"
            case .corrected: "Corrected"
            case .notLogged: "Not logged"
            case .none: "No dose logged"
            }
        }
    }

    var id: String { day }
    /// "2026-12-20".
    let day: String
    let mark: Mark
    /// The day's logs, in the order they were logged.
    let logs: [Doses.Log]

    /// A medicine's days up to `history.day`, earliest first.
    static func of(_ medicine: RecordRow, _ history: DoseHistory, count: Int = 14) -> [DoseDay] {
        let times = medicine.times ?? []
        let logs = Dictionary(grouping: history.forMedicine(medicine.id).doses.doses) {
            String($0.doseAt.prefix(10))
        }
        return (0..<count).reversed().compactMap { Words.days(before: history.day, $0) }.map { day in
            guard let logged = logs[day] else {
                let off = times.isEmpty
                    // Which days its rule has is the Mac's to say.
                    || medicine.days != nil
                    || medicine.started.map { day < $0.date } == true
                    || medicine.ended.map { day > $0.date } == true
                return DoseDay(day: day, mark: off ? .none : .notLogged, logs: [])
            }
            let doses = Dictionary(grouping: logged, by: \.doseAt)
            let marks = doses.keys.sorted().compactMap { doses[$0].map(mark) }
            let mark: Mark = if marks.contains(.skipped) { .skipped }
                else if marks.contains(.corrected) { .corrected }
                else if marks.count < times.count || marks.contains(.notLogged) { .notLogged }
                else { .taken }
            return DoseDay(day: day, mark: mark, logs: logged)
        }
    }

    /// One dose, from its logs in the order made.
    private static func mark(_ logs: [Doses.Log]) -> Mark {
        guard let last = logs.last, last.state != "cleared" else { return .notLogged }
        if logs.contains(where: { $0.state != "cleared" && $0.state != last.state }) { return .corrected }
        return last.state == "skipped" ? .skipped : .taken
    }

    /// The days as VoiceOver says them: "taken every day" only when each one
    /// was logged so.
    static func said(_ days: [DoseDay]) -> String {
        if !days.isEmpty, days.allSatisfy({ $0.mark == .taken }) { return "Taken every day" }
        let unknown = days.contains { $0.mark == .none }
        let taken = days.count { $0.mark == .taken }
        let on = { (mark: Mark) in days.filter { $0.mark == mark }.map { "\(mark.name.lowercased()) on \(Words.weekdayDate($0.day))" } }
        let parts = (taken > 0 ? ["\(taken) taken"] : []) + on(.skipped) + on(.corrected) + on(.notLogged)
        guard !parts.isEmpty else { return "No dose logged" }
        let words = (parts + (unknown ? ["no dose logged on the other days"] : [])).joined(separator: ", ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// "Last 14 days" when ending on `today`, else "14 days to 24 Dec 2026".
    static func heading(to last: String, today: String?) -> String {
        today == last ? "Last 14 days" : "14 days to \(Words.printed(last))"
    }

    /// What VoiceOver says for a 14-day strip: speaks the actual end date when
    /// the cached history ends before today.
    static func spoken(_ days: [DoseDay], today: String?, summary: Bool = true) -> String {
        let span = days.last.map { heading(to: $0.day, today: today) } ?? "Last 14 days"
        return summary ? "\(span). \(said(days))" : span
    }

    /// What stands out, under the strip: "Skipped Sun 20", "Corrected Tue 22".
    static func note(_ days: [DoseDay]) -> String? {
        let odd = days.filter { $0.mark == .skipped || $0.mark == .corrected }
        guard let last = odd.last else { return nil }
        let words = "\(last.mark.name) \(Words.weekdayDay(last.day))"
        return odd.count > 1 ? "\(words) · \(odd.count - 1) more" : words
    }
}

extension Words {
    private nonisolated static func at(_ day: String) -> DateComponents? {
        placed(day, calendar: ChartMath.utc).map { ChartMath.utc.dateComponents([.weekday, .day, .month, .year], from: $0) }
    }

    /// "Sun 20 Dec".
    nonisolated static func weekdayDate(_ day: String) -> String {
        guard let parts = at(day) else { return day }
        return "\(weekdays[(parts.weekday ?? 1) - 1]) \(parts.day ?? 0) \(months[(parts.month ?? 1) - 1])"
    }

    /// "Sun 20".
    nonisolated static func weekdayDay(_ day: String) -> String {
        guard let parts = at(day) else { return day }
        return "\(weekdays[(parts.weekday ?? 1) - 1]) \(parts.day ?? 0)"
    }

    /// Days since 1970 as "20 Dec".
    nonisolated static func shortDay(_ day: Double) -> String {
        let parts = ChartMath.utc.dateComponents([.day, .month], from: Date(timeIntervalSince1970: day * 86_400))
        return "\(parts.day ?? 0) \(months[(parts.month ?? 1) - 1])"
    }
}
