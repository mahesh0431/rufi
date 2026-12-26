import SwiftUI

// Medicines, and a medicine's page: its last 14 days as 14 marks, today's
// doses, and how it is taken. A log made here goes through the outbox a reminder's Taken uses (ADR 0033):
// kept on the iPhone first, sent under its own id, stored once on the Mac.

/// Medicines: today's doses to log, those taken now, each with its last 14 days, then the others.
struct MedicinesView: View {
    let shell: Shell

    var body: some View {
        let theme = shell.theme
        Group {
            if let groups = (shell.pages[.medicines]?.value as? RecordPage)?.groups {
                let rows = groups.flatMap(\.rows.rows)
                let current = rows.filter { $0.problem == nil && $0.status == "current" }
                // Those with a time first, then those taken as needed.
                let now = current.filter { $0.times != nil } + current.filter { $0.times == nil }
                let others = rows.filter { $0.problem != nil || $0.status != "current" }
                if rows.isEmpty {
                    NothingYet(shell: shell)
                } else {
                    List {
                        if let today = shell.currentToday, !today.doses.isEmpty {
                            Section { DosesCard(shell: shell, today: today) }
                                .listRowInsets(EdgeInsets())
                                .listRowBackground(Color.clear)
                        }
                        ForEach(now) { row in
                            Section {
                                Button { open(row) } label: { MedicineCard(shell: shell, row: row) }
                                    .buttonStyle(.plain)
                                    .askable(shell, row)
                            } header: {
                                if row.id == now.first?.id {
                                    SectionTitle(title: "Taking now",
                                                 note: shell.effectiveDoseHistory.map { DoseDay.heading(to: $0.day, today: shell.currentToday?.day) } ?? "")
                                }
                            }
                            .listRowBackground(theme.surface)
                        }
                        if !others.isEmpty {
                            Section("Not taken now") {
                                ForEach(others) { RowLine(shell: shell, row: $0) }
                            }
                            .listRowBackground(theme.surface)
                        }
                    }
                }
            } else {
                Waiting(shell: shell, problem: shell.pageProblems[.medicines])
            }
        }
        .refreshable { await shell.refreshPages([.medicines, .today, .doses]) }
    }

    private func open(_ row: RecordRow) {
        if let address = Words.address(of: row, person: shell.pairing.person.id) { Task { await shell.go(address) } }
    }
}

/// A medicine taken now: its everyday name in full, how much and how to take
/// it, whether it reminds, and its last 14 days.
private struct MedicineCard: View {
    let shell: Shell
    let row: RecordRow

    var body: some View {
        let theme = shell.theme
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.display_name ?? row.name ?? "").font(.headline).foregroundStyle(theme.ink)
                let much = Words.much(row)
                if !much.isEmpty { Text(much).font(.footnote).foregroundStyle(theme.muted) }
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(row.directions ?? row.times?.joined(separator: ", ") ?? "").font(.subheadline).foregroundStyle(theme.muted)
                Spacer(minLength: 4)
                if row.times?.isEmpty == false {
                    let on = row.remind == true
                    HStack(spacing: 4) {
                        Image(systemName: on ? "bell" : "bell.slash")
                        Text(on ? "On" : "Off")
                    }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(on ? theme.accentInk : theme.muted)
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(on ? theme.accentSoft : theme.band, in: .capsule)
                        .fixedSize()
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(on ? "Reminders on" : "Reminders off")
                }
            }
            // One taken as needed has marks only once it is logged.
            if let history = shell.effectiveDoseHistory, row.times != nil || !history.forMedicine(row.id).doses.doses.isEmpty {
                DoseStrip(days: DoseDay.of(row, history), today: shell.currentToday?.day)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 6)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the medicine")
    }
}

/// A medicine's page: what it is, its last 14 days, today's doses to log,
/// and how it is taken. Its full name from the label is at the end.
struct MedicineSections: View {
    let shell: Shell
    let row: RecordRow
    let removed: Bool
    let now: Date
    @State private var picked: String?
    /// Why the last log couldn't be kept, in a few words.
    @State private var problem: String?

    var body: some View {
        let theme = shell.theme
        Section {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.display_name ?? row.name ?? "").font(.title2.weight(.bold)).foregroundStyle(theme.ink)
                let much = Words.much(row)
                if !much.isEmpty { Text(much).font(.subheadline).foregroundStyle(theme.muted) }
                if row.status != "current" {
                    Text([Words.status[row.status ?? ""], Words.span(row.started, row.ended)].compactMap(\.self).joined(separator: ", "))
                        .font(.subheadline).foregroundStyle(theme.muted)
                }
            }
            .padding(.vertical, 4)
        } footer: {
            if removed { Text("Removed from your health record.") }
        }
        .listRowBackground(theme.surface)
        if let history = shell.effectiveDoseHistory, row.times != nil || !history.forMedicine(row.id).doses.doses.isEmpty {
            days(DoseDay.of(row, history), to: history.day)
        }
        if let today = shell.currentToday {
            let doses = today.doses.filter { $0.medicine.id == row.id }
            if !doses.isEmpty {
                Section("Today") {
                    ForEach(doses, id: \.key) { dose in
                        DoseLine(shell: shell, dose: dose, day: today.day) { state in
                            // Past the Mac's midnight, this page is yesterday's: not
                            // logged, so the person taps on today's.
                            guard !today.isOver(at: .now) else { return }
                            problem = await shell.log(state, medicine: dose.medicine, doseAt: "\(today.day)T\(dose.at)")
                        }
                    }
                    if let problem { Text(problem).font(.footnote).foregroundStyle(theme.muted) }
                }
                .listRowBackground(theme.surface)
            }
        }
        Section {
            LabeledContent("Directions", value: row.directions ?? "Not known")
            if let purpose = row.purpose { LabeledContent("For", value: purpose) }
            if row.status == "current", let since = Words.printed(row.started) { LabeledContent("Since", value: since) }
            LabeledContent("Times", value: row.times?.joined(separator: ", ") ?? "Not set")
            LabeledContent("Days", value: row.days_words ?? row.days ?? (row.times != nil ? "Every day" : "Not set"))
            if let until = Words.until(row.until, now: now) { LabeledContent("Until", value: String(until.dropFirst(6))) }
            LabeledContent("Reminders", value: row.remind == true ? "On" : "Off")
            if row.display_name != nil, let name = row.name {
                VStack(alignment: .leading, spacing: 2) {
                    Text("On the label").foregroundStyle(theme.ink)
                    Text(name).foregroundStyle(theme.muted)
                }
            }
            if let details = row.details { Text(details) }
        }
        .listRowBackground(theme.surface)
    }

    private func days(_ days: [DoseDay], to last: String) -> some View {
        let theme = shell.theme
        let shown = days.first { $0.day == picked } ?? days.last { $0.mark == .corrected || $0.mark == .skipped } ?? days.last
        return Section {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(DoseDay.heading(to: last, today: shell.currentToday?.day)).font(.headline).foregroundStyle(theme.ink)
                    Spacer()
                    Text("\(days.count { $0.mark == .taken }) taken").font(.footnote).foregroundStyle(theme.muted)
                }
                DoseStrip(days: days, today: shell.currentToday?.day, picked: Binding { shown?.day } set: { picked = $0 })
                    .padding(.horizontal, -8)
                if let shown {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Words.weekdayDate(shown.day)).font(.subheadline.weight(.medium)).foregroundStyle(theme.ink)
                        if shown.logs.isEmpty {
                            Text(shown.mark.name).font(.subheadline).foregroundStyle(theme.muted)
                        }
                        ForEach(Array(shown.logs.enumerated()), id: \.offset) { _, log in
                            Text(Words.dose(log)).font(.subheadline).foregroundStyle(theme.muted)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.vertical, 6)
        }
        .listRowBackground(theme.surface)
    }
}

/// Reads that may overlap, each numbered as it starts: an answer from a
/// read older than one already answered is dropped, so an older Today never
/// replaces a newer one.
final class NewestRead {
    private var started = 0
    private var answered = 0

    func read<Answer>(_ asking: () async throws -> Answer?) async rethrows -> Answer? {
        started += 1
        let this = started
        guard let answer = try await asking(), this > answered else { return nil }
        answered = this
        return answer
    }

    /// Marks every read started so far as older than what is now known.
    func invalidate() {
        started += 1
        answered = started
    }
}

extension Today {
    /// Whether the Mac's day has ended since Today was read.
    func isOver(at now: Date) -> Bool { HealthDay.name(of: now, zone: zone) != day }

    /// The day it is at `now`, from what was read: today, or the next day
    /// once it has come. None when neither is it.
    func on(_ now: Date) -> Today? {
        guard isOver(at: now) else { return self }
        guard let tomorrow, tomorrow.day == HealthDay.name(of: now, zone: zone) else { return nil }
        let time = HealthDay.time(of: now, zone: zone)
        return Today(day: tomorrow.day, zone: zone, doses: tomorrow.doses.map {
            Dose(at: $0.at, past: $0.at < time, medicine: $0.medicine, logged: $0.logged)
        }, upcoming: upcoming)
    }
}

extension Today.Dose {
    /// The dose: its medicine and its time today.
    var key: String { "\(medicine.id)@\(at)" }

    /// What Today shows for a dose.
    enum Shown: Equatable {
        /// Waiting on this iPhone.
        case pending(UnsentLog)
        case logged(DoseLogged)
        case open
    }

    /// What Today read on `day` shows for this dose under `pairing`: a log
    /// waiting on this iPhone, else one the Mac stored since Today was read,
    /// else Today's own; and why the Mac refused a log, if it did.
    func shown(day: String, pairing: Pairing, outbox: Outbox) -> (Shown, refused: String?) {
        let this = { (log: UnsentLog) in
            log.made.matches(pairing) && log.medicine == medicine.id && log.doseAt == "\(day)T\(at)"
        }
        let waiting = outbox.logs.last(where: this)
        if let waiting, waiting.refused == nil { return (.pending(waiting), nil) }
        let sent = outbox.stored.filter { this($0) && $0.acknowledgedBy == pairing.app }
            .max { $0.loggedAt < $1.loggedAt }
        let shown: Shown = if let sent,
            (Words.instant(sent.loggedAt) ?? .distantPast) >= (logged.flatMap { Words.instant($0.loggedAt) } ?? .distantPast) {
            sent.state == .cleared ? .open : .logged(DoseLogged(
                state: sent.state.rawValue, takenAt: sent.takenAt, loggedAt: sent.loggedAt, by: "app:\(pairing.app)"))
        } else {
            logged.map(Shown.logged) ?? .open
        }
        return (shown, waiting?.refused)
    }
}

/// One dose today: its time and medicine, how to take it, and its log.
private struct DoseLine: View {
    let shell: Shell
    let dose: Today.Dose
    let day: String
    let log: (UnsentLog.State) async -> Void
    @State private var sending = false
    @State private var loggedHaptic = 0

    var body: some View {
        let medicine = dose.medicine
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(dose.at).monospacedDigit().fontWeight(.semibold)
                Text(Words.much(medicine))
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint(dose.past ? "Earlier today" : "")
            state
        }
        .padding(.vertical, 2)
        .foregroundStyle(dose.past ? .secondary : .primary)
        // The separator starts at the row's edge, not at a button's label.
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
        .sensoryFeedback(.success, trigger: loggedHaptic)
    }

    /// Waiting on the iPhone, logged, or not yet.
    @ViewBuilder
    private var state: some View {
        let (shown, refused) = dose.shown(day: day, pairing: shell.pairing, outbox: shell.outbox)
        if let refused { Text(refused).font(.subheadline).foregroundStyle(.secondary) }
        switch shown {
        case let .pending(waiting):
            Text("\(Words.unsent(waiting)) · Pending").font(.subheadline)
        case let .logged(logged):
            HStack {
                Text(Words.logged(logged)).font(.subheadline)
                Spacer()
                action("Undo", "arrow.uturn.backward", .cleared)
            }
        case .open:
            HStack {
                action("Taken", "checkmark", .taken)
                action("Skipped", "forward", .skipped)
            }
        }
    }

    private func action(_ title: String, _ symbol: String, _ state: UnsentLog.State) -> some View {
        Button {
            if state == .taken || state == .skipped { loggedHaptic += 1 }
            sending = true
            Task {
                await log(state)
                sending = false
            }
        } label: {
            CloseLabel(title, symbol)
        }
        .buttonStyle(.bordered)
        .disabled(sending)
    }
}
