import Foundation

nonisolated struct WidgetDose: Codable, Sendable, Equatable {
    enum State: String, Codable, Sendable { case open, taken, skipped, pending }
    let medicineId: String
    let time: String
    let name: String
    let strength: String?
    let state: State
    let scheduled: Date?
    var id: String { "\(medicineId)@\(time)" }
    var label: String { [name, strength].compactMap { $0 }.joined(separator: " ") }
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
            "past": scheduled.map { .bool($0 <= date) } ?? .null, "state": .string(state.rawValue),
            "taken": .bool(state == .taken), "pending": .bool(state == .pending),
            "done": .bool(state == .taken || state == .skipped), "statusText": .string(status)
        ])
    }
}

nonisolated extension ExprContext {
    var dose: WidgetDose? {
        guard case .string(let medicine) = item?["medicineId"], case .string(let time) = item?["time"],
              case .string(let name) = item?["name"], case .string(let state) = item?["state"],
              let state = WidgetDose.State(rawValue: state) else { return nil }
        let strength: String? = if case .string(let value) = item?["strength"] { value } else { nil }
        return WidgetDose(medicineId: medicine, time: time, name: name, strength: strength, state: state, scheduled: nil)
    }
}

nonisolated struct RufiWidgetSnapshot: Codable, Sendable, Equatable {
    var schemaVersion = 1
    var revision = UUID().uuidString
    let ownerScope: String
    let generatedAt: Date
    let day: String
    let zone: String
    let midnight: Date
    let doses: [WidgetDose]?
    let signals: WidgetValue?
    let comingUp: WidgetValue?

    func boundaries(from now: Date) -> [Date] {
        guard now < midnight else { return [now] }
        let times = (doses ?? []).compactMap(\.scheduled).filter { now < $0 && $0 < midnight }
        return [now] + Set(times).sorted() + [midnight]
    }

    func providers(at date: Date) -> [String: WidgetValue] {
        let stale = date >= midnight
        var data: [String: WidgetValue] = [
            "meta": .object(["day": .string(day), "zone": .string(zone), "isStale": .bool(stale),
                             "updatedAt": .string(generatedAt.ISO8601Format())])
        ]
        guard !stale else { return data }
        data["signals.today"] = signals
        data["comingUp.next"] = comingUp
        if let doses {
            func count(_ state: WidgetDose.State) -> WidgetValue { .number(Double(doses.count { $0.state == state })) }
            data["doses.today"] = .object([
                "day": .string(day), "zone": .string(zone), "takenCount": count(.taken),
                "pendingCount": count(.pending), "skippedCount": count(.skipped), "remainingCount": count(.open),
                "totalCount": .number(Double(doses.count)), "hasDoses": .bool(!doses.isEmpty),
                "allDone": .bool(!doses.isEmpty && doses.allSatisfy { $0.state == .taken || $0.state == .skipped }),
                "items": .array(doses.map { $0.fields(day: day, at: date) })
            ])
        }
        return data
    }
}

nonisolated extension RufiWidgetSnapshot {
    /// Provider values only. A preview never supplies a snapshot to a dose intent.
    static let exampleProviders: [String: WidgetValue] = {
        var fields: [String: WidgetValue] = [
            "sleepText": .string("7h 32m"), "sleepAvgText": .string("7h 13m"),
            "sleepMinutes": .number(452), "sleepAvgMinutes": .number(433),
            "sleepDeltaText": .string("+19m"), "sleepAboveAvg": .bool(true),
            "stepsDeltaText": .string("+10%"), "stepsAboveAvg": .bool(true),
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
            comingUp: .object(["hasNext": .bool(true), "title": .string("Dental checkup"), "dueLabel": .string("Tomorrow")]))
            .providers(at: .now)
    }()
}
