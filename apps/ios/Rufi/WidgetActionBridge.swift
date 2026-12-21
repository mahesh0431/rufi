import Foundation
import WidgetKit

@MainActor
enum WidgetActionBridge {
    static let app = AppModel()

    static func run(_ intent: RunHealthHookIntent) async {
        guard let widgets = app.widgets else { return }
        guard case .open(let shell) = app.stage, Pairing.saved() == shell.pairing else {
            if Pairing.saved() == nil { widgets.clearAll() }
            return
        }
        guard intent.owner == shell.pairing.widgetScope else {
            // An old tap must never wipe a newer person's projection.
            if widgets.current()?.ownerScope != shell.pairing.widgetScope { widgets.clearAll() }
            return
        }
        if shell.today == nil { await shell.hydrate(WidgetSnapshotPublisher.pages) }
        guard !shell.ended, Pairing.saved() == shell.pairing else { return }
        guard (try? widgets.apply(intent, shell: shell)) == true else {
            widgets.publish(shell)
            WidgetCenter.shared.reloadTimelines(ofKind: RufiWidgetKind.doses.kind)
            WidgetCenter.shared.reloadTimelines(ofKind: RufiWidgetKind.morning.kind)
            WidgetCenter.shared.reloadTimelines(ofKind: RufiWidgetGroup.favoriteKind)
            return
        }

        // The log is already durable. A slow reminder refresh must not hold the
        // intent open, or cancel a send that the foreground is also waiting on.
        let (finished, continuation) = AsyncStream<Void>.makeStream()
        let timeout = Task {
            try? await Task.sleep(for: .seconds(4))
            continuation.finish()
        }
        Task {
            await app.refresh()
            continuation.finish()
        }
        for await _ in finished {}
        timeout.cancel()
    }
}

extension AppModel {
    func openWidgetURL(_ url: URL) {
        guard let route = WidgetRoute(incoming: url), let pairing = Pairing.saved() else { return }
        pendingWidgetRoute = route
        pendingWidgetOwner = pairing.widgetScope
        consumeWidgetRoute()
    }

    func cancelWidgetRoute() {
        pendingWidgetRoute = nil
        pendingWidgetOwner = nil
    }

    func consumeWidgetRoute() {
        guard case .open(let shell) = stage, let route = pendingWidgetRoute else { return }
        guard shell.pairing.widgetScope == pendingWidgetOwner else {
            cancelWidgetRoute()
            return
        }
        if route.url.host == "chat", route.url.query != nil, (!shell.chat.loaded || shell.chat.readOnly) {
            shell.openChat()
            return
        }
        cancelWidgetRoute()
        Task { await shell.openWidgetRoute(route) }
    }
}

extension Shell {
    func openWidgetRoute(_ route: WidgetRoute) async {
        guard !ended else { return }
        switch route.url.host {
        case "focus": await choose(.overview)
        case "medicines": await choose(.medicines)
        case "follow-ups": await choose(.followUps)
        case "signals": openSignals()
        case "signal": await go(Navigator.signalPath(pairing.person.id, metric: route.url.lastPathComponent))
        case "chat":
            if let text = URLComponents(url: route.url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value {
                await ask([], text: text)
            } else { openChat() }
        default: break
        }
    }
}
