import SwiftUI
import UIKit
import UserNotifications

/// Where the app is: pairing, the setup after it, Rufi open, or unpaired by
/// the Mac.
@Observable
final class AppModel {
    enum Stage {
        case pairing
        /// Just paired: whose record it opens, then the reminders' setup.
        case paired(Pairing)
        case open(Shell)
        /// The Mac unpaired this iPhone.
        case unpaired
    }

    private(set) var stage: Stage = .pairing
    /// The app's light and dark colour tokens.
    let theme = Theme()
    /// Dose logs not on the Mac yet; kept through unpairing.
    let outbox: Outbox
    let widgets: WidgetSnapshotPublisher?
    var pendingWidgetRoute: WidgetRoute?
    var pendingWidgetOwner: String?
    /// Messages sent while Rufi couldn't be reached; gone on unpairing.
    let pending = Pending()
    /// Apple Health sync for the pairing; none while unpaired.
    private(set) var health: HealthSync?
    /// The reminders of the pairing; none while unpaired.
    private(set) var reminders: Reminders?
    /// The last pairing's reminders being removed and its sync settling: a
    /// new pairing waits for it.
    private var stopping: Task<Void, Never>?
    /// Rufi's scene is active.
    var active = true

    init(outbox: Outbox = Outbox(), widgetStorage: WidgetStorage? = .shared()) {
        widgets = widgetStorage.map { WidgetSnapshotPublisher(storage: $0) }
        self.outbox = outbox
        // A first launch after installing: a key left from before is removed.
        if !UserDefaults.standard.bool(forKey: "installed") {
            Keychain.forget()
            ChatCache.shared.clear()
            pending.clear()
            UserDefaults.standard.set(true, forKey: "installed")
        }
        // Copies of originals left from a Rufi that ended while showing one.
        Originals.shown.deleteAll()
        let pairing = Pairing.saved()
        let setupDone = UserDefaults.standard.bool(forKey: "setup.done")
        let key = pairing == nil ? nil : Keychain.key()
        if pairing == nil || !setupDone || (key == nil && UIApplication.shared.isProtectedDataAvailable) {
            widgets?.clearAll()
            OfflineStore.clear()
            outbox.endPairing()
        }
        if let pairing {
            if let snapshot = widgets?.current(), snapshot.ownerScope != pairing.widgetScope { widgets?.clearAll() }
            if let key {
                reminders = newReminders(pairing, key)
                health = newHealth(pairing, key)
                // Paired, but the reminders' offer wasn't answered: it comes again.
                stage = setupDone ? .open(shell(pairing, key)) : .paired(pairing)
            }
        } else {
            ChatCache.shared.clear()
            pending.clear()
            // Unpaired (or force-quit mid-unpair): clear any leftover notices
            // before a new pairing schedules its own.
            stopping = Task {
                let center = UNUserNotificationCenter.current()
                center.removeAllPendingNotificationRequests()
                center.removeAllDeliveredNotifications()
            }
        }
    }

    /// Pairs with the link's code; the one line to show when it didn't.
    func pair(_ text: String) async -> String? {
        await stopping?.value
        guard let link = PairingLink(text) else {
            return "That isn't a Rufi pairing link. Copy it again from Rufi on your Mac."
        }
        do {
            let paired = try await Door.pair(link, name: UIDevice.current.name)
            guard Keychain.save(paired.key) else { return "Rufi couldn't keep its key on this iPhone. Try again." }
            let pairing = Pairing(origin: link.origin, app: paired.app.id, person: paired.person,
                                  mac: paired.mac, folder: paired.folder)
            pairing.save()
            reminders = newReminders(pairing, paired.key)
            health = newHealth(pairing, paired.key)
            stage = .paired(pairing)
            return nil
        } catch .codeExpired {
            return "This code has expired. Make a new one in Rufi on your Mac."
        } catch .unreachable {
            return "Can't reach Rufi"
        } catch let .refused(words) {
            return words
        } catch {
            return "Update Rufi on your iPhone (or on your Mac) so they match."
        }
    }

    /// After the setup, with reminders answered: Rufi opens, and its reminders are set.
    func finishSetup() {
        guard case let .paired(pairing) = stage, let key = Keychain.key() else { return }
        UserDefaults.standard.set(true, forKey: "setup.done")
        stage = .open(shell(pairing, key))
        Task { await refresh() }
    }

    /// Asks iOS to let Rufi ring reminders, once.
    func allowNotifications() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }

    /// Sends the dose logs waiting for this pairing, then brings the
    /// reminders in line with the Mac's plan, which lists them as logged.
    func refresh() async {
        if widgets != nil, case .open(let shell) = stage {
            if shell.today == nil { await shell.hydrate(WidgetSnapshotPublisher.pages) }
            widgets?.publish(shell)
        }
        await sendUnsent()
        await reminders?.refresh()
    }

    /// iOS gave Rufi a moment while closed: the widgets get the new day's doses too.
    func refreshInBackground() async {
        await refresh()
        if widgets != nil, case .open(let shell) = stage { await shell.readTodayInBackground() }
    }

    /// Taken or Skipped on a reminder: the group is kept in the outbox, the
    /// notice goes, then the logs are sent and the reminders follow.
    func log(_ state: UnsentLog.State, notice: UNNotification) async {
        guard let pairing = Pairing.saved(), let reminders else { return }
        let info = notice.request.content.userInfo
        if let owner = info["app"] as? String, !owner.isEmpty, owner != pairing.app { return }
        let ids = info["medicines"] as? [String] ?? []
        let labels = info["labels"] as? [String] ?? []
        let medicines = ids.enumerated().map { index, id in
            Reminders.Logging(id: id, label: labels.indices.contains(index) ? labels[index] : "A medicine")
        }
        do {
            try reminders.log(state, notice: notice.request.identifier, medicines: medicines, pairing: pairing,
                              into: outbox)
        } catch {
            // The outbox's file couldn't be written: nothing was kept. The
            // dose shows not logged on Today, where it can be logged.
            return
        }
        await refresh()
    }

    /// The logs waiting for this pairing go to the Mac; the rest stay.
    private func sendUnsent() async {
        guard reminders != nil, let pairing = Pairing.saved(), let key = Keychain.key() else { return }
        let door = Door(origin: pairing.origin, key: key)
        do {
            let before = outbox.acknowledgements(for: pairing)
            try await outbox.send(to: pairing, door.log)
            if case let .open(shell) = stage, shell.pairing == pairing,
               !outbox.acknowledgements(for: pairing).isSubset(of: before) {
                shell.schedule([.today, .doses])
            }
        } catch {
            // Only `unpaired` comes here: the logs stay for a future pairing.
            wasUnpaired(for: pairing.app)
        }
    }

    /// A reminder was tapped: opens Medicines.
    func openMedicines() {
        if case let .open(shell) = stage { Task { await shell.show(.medicines) } }
    }

    /// Unpairs here at once; any sync settles first, then the Mac is told in
    /// the background so no batch meets the unpaired key, while reminders go
    /// and cached pages clear.
    func unpair() {
        let oldPairing = Pairing.saved()
        let oldKey = Keychain.key()
        let oldReminders = reminders
        let oldHealth = health
        let before = stopping
        forget()
        stage = .pairing
        let healthDone = Task {
            await before?.value
            await oldHealth?.end()
        }
        stopping = Task {
            await healthDone.value
            await oldReminders?.stop()
        }
        if let oldPairing, let oldKey {
            let revoke = Task {
                await healthDone.value
                try? await Door(origin: oldPairing.origin, key: oldKey).unpair()
            }
            let hold = BackgroundHold(name: "rufi-unpair") { revoke.cancel() }
            Task {
                defer { hold.end() }
                await revoke.value
            }
        }
    }

    func pairAgain() {
        stage = .pairing
    }

    private func shell(_ pairing: Pairing, _ key: String) -> Shell {
        Shell(pairing: pairing, key: key, theme: theme, pending: pending, outbox: outbox, widgets: widgets,
              seen: { [weak self] in self?.active ?? false }) { [weak self] in
            Task { await self?.refresh() }
        } unpaired: { [weak self] in
            self?.wasUnpaired(for: pairing.app)
        }
    }

    private func newReminders(_ pairing: Pairing, _ key: String) -> Reminders {
        let door = Door(origin: pairing.origin, key: key)
        let person = pairing.person.id
        return Reminders(app: pairing.app) { (from: String) async throws(Door.Problem) -> ReminderPlan in
            try await door.plan(for: person, from: from)
        } unpaired: { [weak self] in
            self?.wasUnpaired(for: pairing.app)
        }
    }

    private func newHealth(_ pairing: Pairing, _ key: String) -> HealthSync {
        HealthSync(reader: HealthReader(), door: Door(origin: pairing.origin, key: key),
                   memory: HealthMemory(defaults: .standard, app: pairing.app)) { [weak self] in
            self?.wasUnpaired(for: pairing.app)
        }
    }

    /// The Mac unpaired this iPhone: its key and pairing go; its reminders
    /// are removed, its sync settles and its cached pages clear. A new
    /// pairing waits for them.
    private func wasUnpaired(for app: String) {
        guard Pairing.saved()?.app == app else { return }
        let oldReminders = reminders
        let oldHealth = health
        let before = stopping
        stopping = Task {
            await before?.value
            await oldReminders?.stop()
            await oldHealth?.end()
        }
        forget()
        stage = .unpaired
    }

    private func forget() {
        pendingWidgetRoute = nil
        pendingWidgetOwner = nil
        widgets?.clearAll()
        Keychain.forget()
        Pairing.forget()
        UserDefaults.standard.removeObject(forKey: "setup.done")
        // The chat of the pairing that ends stops first: nothing of it sends after.
        if case let .open(shell) = stage {
            shell.end()
        } else {
            OfflineStore.clear()
            outbox.endPairing()
        }
        LiveVisualPool.shared.clear()
        ChatCache.shared.clear()
        pending.clear()
        reminders = nil
        health = nil
    }
}

/// Holds a bounded UIKit background task until ended or iOS reclaims it.
private final class BackgroundHold {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(name: String, onExpire: @escaping () -> Void) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            onExpire()
            self?.end()
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
