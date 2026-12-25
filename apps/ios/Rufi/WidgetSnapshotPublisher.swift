import Foundation
import WidgetKit

extension Pairing {
    var widgetScope: String { "\(folder)|\(person.id)|\(app)" }
}

/// Only the app publishes. All writes, including unpair, run in order. An intent
/// reads after earlier writes and checks the live Outbox before appending.
final class WidgetSnapshotPublisher {
    static let pages: Set<OfflinePage> = [.today, .overview, .history, .device]
    private let storage: WidgetStorage
    private let writer = DispatchQueue(label: "Rufi.widgets", qos: .utility)
    private let reload: @Sendable (String?) -> Void

    init(storage: WidgetStorage, reload: @escaping @Sendable (String?) -> Void = { kind in
        if let kind { WidgetCenter.shared.reloadTimelines(ofKind: kind) }
        else { WidgetCenter.shared.reloadAllTimelines() }
    }) {
        self.storage = storage
        self.reload = reload
    }

    func clearAll() {
        writer.sync { storage.clearAll() }
        reload(nil)
    }

    func publish(_ shell: Shell, now: Date = .now) {
        guard !shell.ended, let projection = Self.projection(shell, now: now) else { return }
        let followUpsRead = shell.pages[.overview] != nil
        writer.async { [storage, reload] in
            let old = try? storage.load()
            var next = projection
            if let old, old.ownerScope != next.ownerScope { storage.clearAll() }
            else if let old { next.keep(old, followUps: !followUpsRead) }
            let same = old?.ownerScope == next.ownerScope && old?.day == next.day && old?.zone == next.zone
            // Rufi can close and open again before a held row moves on.
            let held = same ? old?.heldDose(at: now) : nil
            if next.held == nil { next.held = held }
            let dosesChanged = !same || old?.doses != next.doses || old?.tomorrow != next.tomorrow || held != next.held
            let comingUpChanged = old?.comingUp != next.comingUp
            func changed(_ readings: [String]) -> Bool {
                !same || (old?.signals == nil) != (next.signals == nil) || next.signals?.differs(from: old?.signals, in: readings) == true
            }
            let sleep = ["sleep", "restingHr", "hrv"], brief = ["sleep", "steps", "restingHr"]
            let signalsChanged = changed(["steps"] + sleep)
            guard dosesChanged || comingUpChanged || signalsChanged else { return }
            do {
                try storage.publish(next)
            } catch {
                // Never leave an earlier actionable projection after a failed replacement.
                storage.clearSnapshot()
                reload(nil)
                return
            }
            // Only what a widget shows redraws it: iOS allows a few a day.
            // Custom can show any design, and iOS keeps which one.
            reload(RufiWidgetGroup.favoriteKind)
            if dosesChanged { reload(RufiWidgetKind.doses.kind) }
            if dosesChanged || comingUpChanged || changed(brief) { reload(RufiWidgetKind.morning.kind) }
            if changed(sleep) { reload(RufiWidgetKind.sleep.kind) }
            if signalsChanged { reload(RufiWidgetKind.signals.kind) }
        }
    }

    func current() -> RufiWidgetSnapshot? { writer.sync { try? storage.load() } }

    static func projection(_ shell: Shell, now: Date) -> RufiWidgetSnapshot? {
        let device = shell.device
        let history = shell.pages[.history]?.value as? HealthHistory
        guard let zoneID = shell.today?.zone ?? device?.overview.reportingZone ?? history?.zone.identifier,
              let zone = TimeZone(identifier: zoneID) else { return nil }
        let calendar = HealthDates.gregorian(in: zone)
        let day = HealthDates.localDate(of: now, in: zone)
        guard let end = calendar.dateInterval(of: .day, for: now)?.end,
              let next = calendar.dateInterval(of: .day, for: end)?.end else { return nil }
        let today = shell.today?.on(now)
        let tomorrow = today?.tomorrow.map { ahead in
            WidgetDay(day: ahead.day, midnight: next, doses: doses(ahead.doses, on: ahead.day, at: end, calendar, shell),
                      comingUp: comingUp(shell, on: end, calendar))
        }
        return RufiWidgetSnapshot(ownerScope: shell.pairing.widgetScope, generatedAt: now, day: day, zone: zoneID, midnight: end,
                                  doses: today.map { doses($0.doses, on: day, at: now, calendar, shell) },
                                  signals: signals(day, history, device), comingUp: comingUp(shell, on: now, calendar),
                                  tomorrow: tomorrow, held: shell.heldDose.flatMap { $0.day == day && now < $0.until ? $0 : nil })
    }

    private static func doses(_ doses: [Today.Dose], on day: String, at date: Date, _ calendar: Calendar,
                              _ shell: Shell) -> [WidgetDose] {
        doses.map { dose in
            let parts = dose.at.split(separator: ":").compactMap { Int($0) }
            let scheduled = parts.count == 2 ? calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: date) : nil
            let state: WidgetDose.State = switch dose.shown(day: day, pairing: shell.pairing, outbox: shell.outbox).0 {
            case .open: .open
            case .pending: .pending
            case .logged(let log): log.state == "taken" ? .taken : .skipped
            }
            return WidgetDose(medicineId: dose.medicine.id, time: dose.at, name: dose.medicine.display_name ?? dose.medicine.name ?? "Medicine",
                              strength: dose.medicine.strength, amount: dose.medicine.amount,
                              state: state, scheduled: scheduled)
        }
    }

    /// The follow-ups ahead on the day of `date`, read that day or the one
    /// before, with their due in that day's words.
    private static func comingUp(_ shell: Shell, on date: Date, _ calendar: Calendar) -> WidgetValue? {
        let start = calendar.startOfDay(for: date)
        guard let overview = shell.overview, let read = shell.pages[.overview]?.at,
              let since = calendar.date(byAdding: .day, value: -1, to: start), read >= since else { return nil }
        let day = HealthDates.localDate(of: date, in: calendar.timeZone)
        let items: [WidgetValue] = overview.needsYou.upcoming.compactMap { row in
            let due = row.kind == "visit" ? row.date.map(Due.date) : row.due
            let title = row.kind == "visit" ? Words.cells(row).title : row.title ?? "Follow-up"
            var state = "coming_up"
            if case .date(let when) = due, when.date.count >= 10 {
                guard when.date.prefix(10) >= day else { return nil }
                if when.date.prefix(10) == day { state = "due" }
            }
            return .object(["title": .string(title),
                            "dueLabel": .string(Words.whenDue(state, due, now: date, calendar: calendar))])
        }
        guard case .object(var next) = items.first ?? .object([:]) else { return nil }
        next["hasNext"] = .bool(!items.isEmpty)
        return .object(next)
    }

    static func signals(_ day: String, _ history: HealthHistory?, _ device: OfflinePage.Device?) -> WidgetValue? {
        guard history != nil || device != nil else { return nil }
        let dates = (0...6).reversed().compactMap { Words.days(before: day, $0) }
        var fields: [String: WidgetValue] = [:]
        for (index, date) in dates.enumerated() {
            if let start = HealthDates.startOfLocalDate(date, in: .gmt) {
                fields["weekday\(index)"] = .string(start.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.narrow)))
            }
        }
        func number(_ n: Double?) -> WidgetValue { n.map(WidgetValue.number) ?? .null }
        func duration(_ minutes: Double?, _ words: (Int, Int) -> String) -> WidgetValue {
            guard let minutes, let n = Int(exactly: minutes.rounded()) else { return .null }
            return .string(words(n / 60, n % 60))
        }
        func series(_ name: String, _ key: String, _ value: (DaySummary) -> Double?) {
            let metric = device?.focus.metrics.first { $0.key == key }
            let week = dates.map { date -> Double? in
                if let summary = history?.daysByDate[date], let n = value(summary) { return n }
                if let sample = metric?.days?.first(where: { $0.date == date }) { return sample.value }
                return metric?.latest?.date == date ? metric?.latest?.value : nil
            }
            let available = week.compactMap { $0 }
            let average = available.isEmpty ? nil : available.reduce(0, +) / Double(available.count)
            // The last reading in the week. The widget says its day when that isn't today.
            let last = week.lastIndex { $0 != nil }
            let reading = last.flatMap { week[$0] }
            fields[name + "Date"] = last.map { .string(dates[$0]) } ?? .null
            fields[name + "Week"] = .array(week.map(number))
            fields[name + "DeltaText"] = .null
            if let reading, let average, available.count >= 2 {
                let difference = reading - average
                let delta = name == "steps" ? (average > 0 ? difference / average * 100 : nil) : difference
                if let delta, let amount = Int(exactly: delta.rounded()) {
                    let unit = switch name {
                    case "steps": "%"
                    case "sleep": "m"
                    case "restingHr": " bpm"
                    default: " ms"
                    }
                    fields[name + "DeltaText"] = .string((amount > 0 ? "+" : "") + String(amount) + unit)
                }
            }
            if name == "sleep" {
                fields["sleepMinutes"] = number(reading)
                fields["sleepText"] = duration(reading) { "\($0)h \($1)m" }
                fields["sleepClock"] = duration(reading) { "\($0):" + ($1 < 10 ? "0" : "") + "\($1)" }
                fields["sleepAvgMinutes"] = number(average)
                fields["sleepAvgText"] = duration(average) { "\($0)h \($1)m" }
            } else {
                fields[name] = number(reading)
                fields[name + "Avg"] = number(average)
            }
        }
        series("steps", "steps") { $0.steps }
        series("sleep", "sleep") { $0.sleepMinutes.map(Double.init) }
        series("restingHr", "resting_heart_rate") { $0.restingHeartRateBpm }
        series("hrv", "hrv_sdnn") { $0.hrvMs }
        return .object(fields)
    }

    /// Logs the dose a widget shows, as it named it. The live record decides
    /// whether that dose is still there and still open, however old the drawing.
    func apply(_ intent: RunHealthHookIntent, shell: Shell, now: Date = .now) throws -> Bool {
        guard !shell.ended, intent.owner == shell.pairing.widgetScope,
              let today = shell.today?.on(now), today.day == intent.day, today.zone == intent.zone,
              WidgetSpecLibrary.design(intent.widgetId, owner: intent.owner, in: storage)?.offersDoseActions == true else { return false }
        let matches = today.doses.filter { $0.medicine.id == intent.medicineId && $0.at == intent.time }
        guard matches.count == 1, let dose = matches.first, let name = dose.medicine.display_name ?? dose.medicine.name, !name.isEmpty,
              intent.name == name, intent.strength == dose.medicine.strength,
              intent.amount == dose.medicine.amount else { return false }
        let state: UnsentLog.State
        switch (intent.targetState, dose.shown(day: today.day, pairing: shell.pairing, outbox: shell.outbox).0) {
        case ("taken", .open): state = .taken
        case ("cleared", .logged(let log)) where log.state == "taken": state = .cleared
        default: return false
        }
        try shell.enqueueDose(state, medicine: dose.medicine, doseAt: today.day + "T" + dose.at, at: now,
                              holding: HeldDose(id: intent.medicineId + "@" + intent.time, day: today.day, from: now))
        publish(shell, now: now)
        writer.sync {} // The pending projection is on disk before the intent returns.
        return true
    }
}

private nonisolated extension WidgetValue {
    /// Whether any field of these readings is new.
    func differs(from other: WidgetValue?, in readings: [String]) -> Bool {
        guard case .object(let fields) = self, case .object(let before) = other ?? .null else { return true }
        return Set(fields.keys).union(before.keys).contains { key in
            readings.contains(where: key.hasPrefix) && fields[key] != before[key]
        }
    }
}
