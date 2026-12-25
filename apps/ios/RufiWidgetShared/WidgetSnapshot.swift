import Foundation

nonisolated struct WidgetDose: Codable, Sendable, Equatable {
    enum State: String, Codable, Sendable { case open, taken, skipped, pending }
    let medicineId: String
    let time: String
    let name: String
    let strength: String?
    /// How much to take. Two doses of one medicine can differ in this alone.
    var amount: String?
    let state: State
    let scheduled: Date?
    var id: String { "\(medicineId)@\(time)" }
    var label: String { [[name, strength].compactMap(\.self).joined(separator: " "), amount].compactMap(\.self).joined(separator: " · ") }
    /// What goes under the name when one line can't hold it all: a long
    /// strength is cut before how much to take.
    var detail: String { [time, amount, strength].compactMap(\.self).joined(separator: " · ") }
    var status: String {
        switch state {
        case .open: "Take"
        case .taken: "Undo"
        case .pending: "Pending"
        case .skipped: "Skipped"
        }
    }

    var action: WidgetAction? {
        guard state == .open || state == .taken else { return nil }
        return WidgetAction(kind: "hook", value: state == .open ? "taken" : "cleared", name: "doses.log", payload: id)
    }

    func fields(day: String, at date: Date) -> WidgetValue {
        .object([
            "id": .string(id), "medicineId": .string(medicineId), "doseAt": .string(day + "T" + time),
            "time": .string(time), "name": .string(name), "strength": strength.map(WidgetValue.string) ?? .null,
            "amount": amount.map(WidgetValue.string) ?? .null,
            "past": scheduled.map { .bool($0 <= date) } ?? .null, "state": .string(state.rawValue),
            "taken": .bool(state == .taken), "pending": .bool(state == .pending),
            "open": .bool(state == .open), "done": .bool(state == .taken || state == .skipped),
            "statusText": .string(status)
        ])
    }
}

nonisolated extension ExprContext {
    var dose: WidgetDose? {
        guard case .string(let medicine) = item?["medicineId"], case .string(let time) = item?["time"],
              case .string(let name) = item?["name"], case .string(let state) = item?["state"],
              let state = WidgetDose.State(rawValue: state) else { return nil }
        func words(_ field: String) -> String? {
            if case .string(let value) = item?[field] { value } else { nil }
        }
        return WidgetDose(medicineId: medicine, time: time, name: name, strength: words("strength"),
                          amount: words("amount"), state: state, scheduled: nil)
    }
}

/// One day on the Mac's clock: what is due on it, and when it ends.
nonisolated struct WidgetDay: Codable, Sendable, Equatable {
    let day: String
    let midnight: Date
    let doses: [WidgetDose]?
    var comingUp: WidgetValue?
}

/// The dose just tapped. Its row keeps its place for a moment, so the next
/// medicine never lands under the same finger.
nonisolated struct HeldDose: Codable, Sendable, Equatable {
    static let duration: TimeInterval = 30
    let id: String
    let day: String
    let until: Date

    init(id: String, day: String, until: Date) {
        self.id = id
        self.day = day
        self.until = until
    }

    init(id: String, day: String, from now: Date) {
        self.init(id: id, day: day, until: now.addingTimeInterval(Self.duration))
    }
}

nonisolated struct RufiWidgetSnapshot: Codable, Sendable, Equatable {
    var schemaVersion = 1
    let ownerScope: String
    let generatedAt: Date
    let day: String
    let zone: String
    let midnight: Date
    let doses: [WidgetDose]?
    var signals: WidgetValue?
    var comingUp: WidgetValue?
    /// Drawn from midnight on, before Rufi can reach the Mac again.
    var tomorrow: WidgetDay?
    var held: HeldDose?

    /// Keeps what `old` showed for pages Rufi hasn't read since it opened:
    /// readings carry their own day, a follow-up's words belong to one day.
    mutating func keep(_ old: Self, followUps: Bool) {
        if signals == nil { signals = old.signals }
        guard followUps else { return }
        func words(_ day: String?) -> WidgetValue? {
            day == old.day ? old.comingUp : day == old.tomorrow?.day ? old.tomorrow?.comingUp : nil
        }
        comingUp = words(day)
        let next = words(tomorrow?.day)
        tomorrow?.comingUp = next
    }

    /// Whether a widget has something of the person's to show at `date`.
    func has(_ kind: RufiWidgetKind, at date: Date) -> Bool {
        guard let day = current(at: date) else { return false }
        let doses = day.doses?.isEmpty == false
        let readings = ["steps", "sleepMinutes", "restingHr", "hrv"].contains(where: hasReading)
        return switch kind {
        case .doses: doses
        case .sleep: hasReading("sleepMinutes")
        case .morning: doses || day.comingUp?["hasNext"] == .bool(true) || readings
        case .signals: readings
        }
    }

    /// Whether a widget has everything it leads with at `date`, so its picture has no dashes.
    func fills(_ kind: RufiWidgetKind, at date: Date) -> Bool {
        guard has(kind, at: date) else { return false }
        return switch kind {
        case .doses, .sleep: true
        case .morning: current(at: date)?.doses?.isEmpty == false && ["sleepMinutes", "steps", "restingHr"].allSatisfy(hasReading)
        case .signals: hasReading("steps")
        }
    }

    private func hasReading(_ name: String) -> Bool { signals?[name]?.doubleValue != nil }

    /// The day a widget shows at `date`: today, tomorrow once it has come, then none.
    func current(at date: Date) -> WidgetDay? {
        if date < midnight { return WidgetDay(day: day, midnight: midnight, doses: doses, comingUp: comingUp) }
        return tomorrow.flatMap { date < $0.midnight ? $0 : nil }
    }

    func heldDose(at date: Date) -> HeldDose? {
        held.flatMap { date < $0.until && $0.day == current(at: date)?.day ? $0 : nil }
    }

    /// When the widget has something new to draw without the app: a dose
    /// comes due, a held row moves on, a day ends.
    func boundaries(from now: Date) -> [Date] {
        let days = [current(at: midnight.addingTimeInterval(-1)), tomorrow].compactMap(\.self)
        let times = days.flatMap { day in (day.doses ?? []).compactMap(\.scheduled) + [day.midnight] }
            + [held?.until].compactMap(\.self)
        return [now] + Set(times.filter { $0 > now }).sorted()
    }

    func providers(at date: Date) -> [String: WidgetValue] {
        let shown = current(at: date)
        let today = shown?.day ?? HealthDay.name(of: date, zone: zone)
        var data: [String: WidgetValue] = [
            "meta": .object(["day": .string(today), "zone": .string(zone),
                             "updatedAt": .string(generatedAt.ISO8601Format())])
        ]
        data["signals.today"] = signals.map { Self.dated($0, on: today, recorded: day) }
        data["comingUp.next"] = shown?.comingUp
        if let doses = shown?.doses?.sorted(by: { $0.time < $1.time }) {
            func count(_ state: WidgetDose.State) -> WidgetValue { .number(Double(doses.count { $0.state == state })) }
            let held = heldDose(at: date).flatMap { held in doses.firstIndex { $0.id == held.id } }
            // Skipping ahead to the first dose left; a last one waiting for the Mac stays.
            let next = held ?? doses.firstIndex { $0.state == .open } ?? doses.lastIndex { $0.state == .pending } ?? 0
            data["doses.today"] = .object([
                "day": .string(today), "zone": .string(zone), "takenCount": count(.taken),
                "pendingCount": count(.pending), "skippedCount": count(.skipped), "remainingCount": count(.open),
                "totalCount": .number(Double(doses.count)), "hasDoses": .bool(!doses.isEmpty),
                "allDone": .bool(!doses.isEmpty && doses.allSatisfy { $0.state == .taken || $0.state == .skipped }),
                "held": .bool(held != nil), "nextIndex": .number(Double(next)),
                "items": .array(doses.map { $0.fields(day: today, at: date) })
            ])
        }
        return data
    }

    /// Adds each reading's day ("Mon") when it isn't `today`'s, and a note to
    /// put beside it: that day, else its difference from the average.
    private static func dated(_ signals: WidgetValue, on today: String, recorded: String) -> WidgetValue {
        guard case .object(var fields) = signals else { return signals }
        var earlier = false
        for (name, value) in [("sleep", "sleepMinutes"), ("steps", "steps"), ("restingHr", "restingHr"), ("hrv", "hrv")] {
            var from = recorded
            if case .string(let date) = fields[name + "Date"] { from = date }
            let label: WidgetValue? = fields[value]?.doubleValue == nil || from == today ? nil
                : HealthDay.short(from, before: today).map(WidgetValue.string)
            // Only Morning Brief asks, and it doesn't show HRV.
            if label != nil, name != "hrv" { earlier = true }
            fields[name + "Day"] = label ?? .null
            fields[name + "Note"] = label ?? fields[name + "DeltaText"] ?? .null
        }
        fields["hasEarlier"] = .bool(earlier)
        return .object(fields)
    }
}

/// Calendar days as the Mac names them, `2026-10-06`.
nonisolated enum HealthDay {
    static func name(of date: Date, zone: String) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZone: TimeZone(identifier: zone) ?? .current).year().month().day())
    }

    static func time(of date: Date, zone: String) -> String {
        date.formatted(Date.VerbatimFormatStyle(format: "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)",
                                                timeZone: TimeZone(identifier: zone) ?? .current, calendar: Calendar(identifier: .gregorian)))
    }

    static func date(_ day: String) -> Date? {
        try? Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day().parse(day)
    }

    /// A day in the last week by its weekday, an earlier one by its date.
    static func short(_ day: String, before today: String) -> String? {
        guard let date = Self.date(day), let now = Self.date(today) else { return nil }
        let words = Date.FormatStyle(timeZone: .gmt)
        return now.timeIntervalSince(date) < 7 * 86400 ? date.formatted(words.weekday(.abbreviated))
            : date.formatted(words.day().month(.abbreviated))
    }
}

nonisolated extension RufiWidgetSnapshot {
    /// Provider values only. A preview never supplies a snapshot to a dose intent.
    static let exampleProviders: [String: WidgetValue] = {
        var fields: [String: WidgetValue] = [
            "sleepText": .string("7h 32m"), "sleepClock": .string("7:32"), "sleepAvgText": .string("7h 13m"),
            "sleepMinutes": .number(452), "sleepAvgMinutes": .number(433),
            "sleepDeltaText": .string("+19m"), "stepsDeltaText": .string("+10%"),
            "restingHrDeltaText": .string("0 bpm"), "hrvDeltaText": .string("+2 ms")
        ]
        for (index, day) in "MTWTFSS".enumerated() { fields["weekday\(index)"] = .string(String(day)) }
        func week(_ key: String, _ values: [Double]) {
            fields[key + "Week"] = .array(values.map(WidgetValue.number))
            if key != "sleep" {
                fields[key] = values.last.map(WidgetValue.number)
                fields[key + "Avg"] = .number(values.reduce(0, +) / Double(values.count))
            }
        }
        week("sleep", [417, 465, 389, 428, 484, 395, 452])
        week("steps", [4720, 8512, 6351, 3928, 9620, 5302, 7140])
        week("restingHr", [62, 61, 64, 59, 60, 62, 61])
        week("hrv", [42, 38, 49, 53, 44, 39, 47])
        return RufiWidgetSnapshot(ownerScope: "", generatedAt: .distantPast, day: "2026-10-11", zone: "GMT", midnight: .distantFuture,
            doses: [.init(medicineId: "a", time: "08:00", name: "Vitamin D", strength: nil, state: .taken, scheduled: nil),
                    .init(medicineId: "b", time: "19:00", name: "Calcium", strength: nil, state: .open, scheduled: nil)],
            signals: .object(fields),
            comingUp: .object(["hasNext": .bool(true), "title": .string("Dental checkup"), "dueLabel": .string("Due tomorrow")]))
            .providers(at: .now)
    }()
}
