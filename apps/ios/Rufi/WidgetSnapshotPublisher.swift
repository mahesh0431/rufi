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
    private let reload: @Sendable (RufiWidgetKind?) -> Void

    init(storage: WidgetStorage, reload: @escaping @Sendable (RufiWidgetKind?) -> Void = { kind in
        if let kind { WidgetCenter.shared.reloadTimelines(ofKind: kind.kind) }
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
        guard !shell.ended, let next = Self.projection(shell, now: now) else { return }
        writer.async { [storage, reload] in
            let old = try? storage.load()
            if let old, old.ownerScope != next.ownerScope { storage.clearAll() }
            let sameDay = old?.ownerScope == next.ownerScope && old?.day == next.day && old?.zone == next.zone
            let signalsChanged = !sameDay || old?.signals != next.signals
            guard signalsChanged || old?.doses != next.doses || old?.comingUp != next.comingUp else { return }
            do {
                try storage.publish(next)
            } catch {
                // Never leave an earlier actionable projection after a failed replacement.
                storage.clearAll()
                reload(nil)
                return
            }
            // Every new revision invalidates buttons on both dose surfaces.
            WidgetCenter.shared.reloadTimelines(ofKind: RufiWidgetGroup.favoriteKind)
            reload(.morning)
            reload(.doses)
            if signalsChanged { reload(.sleep); reload(.signals) }
        }
    }

    func current() -> RufiWidgetSnapshot? { writer.sync { try? storage.load() } }

    func uiState(for owner: String) -> WidgetUIStateSnapshot {
        (try? storage.state(for: owner)) ?? .init()
    }

    func setDefaultStyle(_ style: WidgetVisualStyle, owner: String) throws {
        try writer.sync { try storage.setDefaultStyle(style, owner: owner) }
        reload(nil)
    }

    func toggleFavorite(_ design: FavoriteDesign, owner: String) throws {
        try writer.sync { try storage.toggleFavorite(design, owner: owner) }
        WidgetCenter.shared.reloadTimelines(ofKind: RufiWidgetGroup.favoriteKind)
    }

    static func projection(_ shell: Shell, now: Date) -> RufiWidgetSnapshot? {
        let today = shell.today
        let device = shell.device
        let history = shell.pages[.history]?.value as? HealthHistory
        guard let zoneID = today?.zone ?? device?.overview.reportingZone ?? history?.zone.identifier,
              let zone = TimeZone(identifier: zoneID) else { return nil }
        let calendar = HealthDates.gregorian(in: zone)
        let day = HealthDates.localDate(of: now, in: zone)
        guard let end = calendar.dateInterval(of: .day, for: now)?.end else { return nil }
        let doses = today.flatMap { today -> [WidgetDose]? in
            guard !today.isOver(at: now) else { return nil }
            return today.doses.map { dose in
                let parts = dose.at.split(separator: ":").compactMap { Int($0) }
                let scheduled = parts.count == 2 ? calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: now) : nil
                let state: WidgetDose.State = switch dose.shown(day: day, pairing: shell.pairing, outbox: shell.outbox).0 {
                case .open: .open
                case .pending: .pending
                case .logged(let log): log.state == "taken" ? .taken : .skipped
                }
                return WidgetDose(medicineId: dose.medicine.id, time: dose.at, name: dose.medicine.name ?? "Medicine",
                                  strength: dose.medicine.strength, state: state, scheduled: scheduled)
            }
        }
        let comingUp = shell.overview.flatMap { overview -> WidgetValue? in
            guard shell.pages[.overview].map({ calendar.isDate($0.at, inSameDayAs: now) }) == true else { return nil }
            let items: [WidgetValue] = overview.needsYou.followUps.prefix(6).map { need in
                let row = need.followUp
                let due: WidgetValue = if case .date(let when) = row.due { .string(when.date) } else { .null }
                return .object(["id": .string(row.id), "title": .string(row.title ?? "Follow-up"),
                                "state": .string(need.state), "dueDate": due,
                                "dueLabel": .string(Words.need(need, now: now, calendar: calendar))])
            }
            var fields: [String: WidgetValue] = [:]
            if case .object(let first) = items.first { fields = first }
            fields["items"] = .array(items)
            fields["hasNext"] = .bool(!items.isEmpty)
            fields["openCount"] = .number(Double(overview.openFollowUps))
            fields["needsCount"] = .number(Double(overview.needsYou.followUps.count + overview.needsYou.documents.count))
            return .object(fields)
        }
        return RufiWidgetSnapshot(ownerScope: shell.pairing.widgetScope, generatedAt: now, day: day, zone: zoneID,
                                  midnight: end, doses: doses, signals: Self.signals(day, history, device), comingUp: comingUp)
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
        func duration(_ minutes: Double?) -> WidgetValue {
            guard let minutes, let n = Int(exactly: minutes.rounded()) else { return .null }
            return .string("\(n / 60)h \(n % 60)m")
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
            let today = week.last ?? nil
            fields[name + "Week"] = .array(week.map(number))
            fields[name + "DeltaText"] = .null
            if name == "steps" || name == "sleep" { fields[name + "AboveAvg"] = .null }
            if let today, let average, available.count >= 2 {
                let difference = today - average
                let delta = name == "steps" ? (average > 0 ? difference / average * 100 : nil) : difference
                if let delta, let amount = Int(exactly: delta.rounded()) {
                    let unit = switch name {
                    case "steps": "%"
                    case "sleep": "m"
                    case "restingHr": " bpm"
                    default: " ms"
                    }
                    fields[name + "DeltaText"] = .string((amount > 0 ? "+" : "") + String(amount) + unit)
                    if name == "steps" || name == "sleep" { fields[name + "AboveAvg"] = .bool(today > average) }
                }
            }
            if name == "sleep" {
                fields["sleepMinutes"] = number(today)
                fields["sleepText"] = duration(today)
                fields["sleepAvgMinutes"] = number(average)
                fields["sleepAvgText"] = duration(average)
            } else {
                fields[name] = number(today)
                fields[name + "Avg"] = number(average)
            }
        }
        series("steps", "steps") { $0.steps }
        series("sleep", "sleep") { $0.sleepMinutes.map(Double.init) }
        series("restingHr", "resting_heart_rate") { $0.restingHeartRateBpm }
        series("hrv", "hrv_sdnn") { $0.hrvMs }
        fields["activeEnergy"] = number(history?.daysByDate[day]?.activeEnergyKcal)
        let sync = device?.overview.lastSyncAt ?? history?.lastSyncAt?.ISO8601Format()
        fields["lastSyncAt"] = sync.map(WidgetValue.string) ?? .null
        return .object(fields)
    }

    func apply(_ intent: RunHealthHookIntent, shell: Shell, now: Date = .now) throws -> Bool {
        guard !shell.ended, intent.owner == shell.pairing.widgetScope,
              let today = shell.today, !today.isOver(at: now), today.day == intent.day,
              let snapshot = current(), snapshot.ownerScope == intent.owner, snapshot.day == intent.day,
              snapshot.revision == intent.revision, snapshot.zone == today.zone,
              let spec = WidgetSpecLibrary.specs[intent.widgetId] else { return false }
        let ui = try storage.state(for: intent.owner)
        let context = ExprContext(providers: snapshot.providers(at: now), local: ui.state(for: spec),
                                  accessibility: intent.accessibility)
        let key = intent.medicineId + "@" + intent.time
        let action = WidgetAction(kind: "hook", value: intent.targetState, name: "doses.log", payload: key)
        let matches = today.doses.filter { $0.medicine.id == intent.medicineId && $0.at == intent.time }
        guard matches.count == 1, let dose = matches.first, let name = dose.medicine.name, !name.isEmpty,
              let shown = snapshot.doses?.first(where: { $0.id == key }),
              shown.name == name, shown.strength == dose.medicine.strength,
              spec.root.actions(in: context).contains(action) else { return false }
        let state: UnsentLog.State
        switch (intent.targetState, dose.shown(day: today.day, pairing: shell.pairing, outbox: shell.outbox).0) {
        case ("taken", .open): state = .taken
        case ("cleared", .logged(let log)) where log.state == "taken": state = .cleared
        default: return false
        }
        try shell.enqueueDose(state, medicine: dose.medicine, doseAt: today.day + "T" + dose.at, at: now)
        publish(shell, now: now)
        writer.sync {} // The pending projection is on disk before the intent returns.
        return true
    }
}
