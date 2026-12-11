import Foundation
import Testing
@testable import Rufi

@MainActor
struct ShellTests {
    init() {
        Door.standIn = StandInDoor.self
    }

    /// Launching against an older `api=1` Mac blocks live chat and pending
    /// delivery on the update screen; once the Mac updates to `api=2`, `check()`
    /// clears the problem, syncs theme/settings, and drains pending messages.
    @Test func mismatchBlocksLiveChatAndRecoversOnUpgrade() async throws {
        let host = "shell-upgrade-\(UUID().uuidString.lowercased()).test"
        let suite = "rufi.shell.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let folder = FileManager.default.temporaryDirectory.appending(path: "shell-test-\(UUID())")
        let pendingFile = folder.appending(path: "pending.json")
        let outboxFile = folder.appending(path: "outbox.json")
        defer {
            StandInDoor.unregister(host: host)
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }

        let lock = NSLock()
        nonisolated(unsafe) var apiVersion = 1
        nonisolated(unsafe) var seenPaths: [String] = []
        nonisolated(unsafe) var deliveredCount = 0

        StandInDoor.register(host: host) { request in
            let path = request.url?.path() ?? ""
            let version = lock.withLock {
                seenPaths.append(path)
                return apiVersion
            }
            switch path {
            case "/api/me":
                return (200, #"{"person":{"id":"asha","name":"Asha Fictional"},"mac":"Mac","folder":"folder-1","place":"phone","api":\#(version)}"#)
            case "/api/settings":
                return (200, #"{"colour":"ocean","activity":"working","whileReplying":"steer","replyFlow":"paragraphs"}"#)
            case "/api/people/asha/chat/messages":
                lock.withLock { deliveredCount += 1 }
                return (200, "{}")
            case "/api/people/asha/chat/draft":
                return (200, #"{"text":"","refs":[]}"#)
            case "/api/people/asha/chat/stream":
                return (404, #"{"error":"Not found."}"#)
            default:
                return (404, #"{"error":"Not found."}"#)
            }
        }

        let pairing = Pairing(
            origin: URL(string: "https://\(host)")!,
            app: "app-shell-test",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Mac",
            folder: "folder-1"
        )
        let theme = Theme(defaults: defaults)
        theme.bind(app: pairing.app)
        let pending = Pending(file: pendingFile)
        try pending.add("How are my labs?", refs: [], kind: nil)
        let outbox = Outbox(file: outboxFile)

        let shell = Shell(
            pairing: pairing,
            key: "secret-key",
            theme: theme,
            pending: pending,
            outbox: outbox,
            cache: nil,
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        defer { shell.chat.end() }

        // 1. Cold start against an api=1 Mac: blocked, no live chat/settings/delivery.
        await shell.start()
        #expect(shell.problem != nil)
        #expect(!shell.compatible)
        #expect(theme.colour == nil)
        #expect(pending.messages.count == 1)
        let beforePaths = lock.withLock { seenPaths }
        #expect(beforePaths == ["/api/me"])
        #expect(lock.withLock { deliveredCount } == 0)

        // A fast reconnect signal while still on api=1 must re-probe and stay blocked.
        shell.chat.reached()
        for _ in 0..<200 where lock.withLock({ seenPaths.count < 2 }) || shell.checking {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(shell.problem != nil)
        #expect(!shell.compatible)
        #expect(lock.withLock { deliveredCount } == 0)

        // 2. Mac updates to api=2 and the user taps Retry (`shell.check()`).
        lock.withLock { apiVersion = 2 }
        await shell.check()
        #expect(shell.problem == nil)
        #expect(shell.compatible)
        #expect(theme.colour == "ocean")

        // `chat.open()` loads the draft and drains pending messages asynchronously.
        for _ in 0..<200 where !pending.messages.isEmpty {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(shell.chat.loaded)
        #expect(pending.messages.isEmpty)
        #expect(lock.withLock { deliveredCount } == 1)
        let afterPaths = lock.withLock { seenPaths }
        #expect(afterPaths.contains("/api/settings"))
        #expect(afterPaths.contains("/api/people/asha/chat/draft"))
        #expect(afterPaths.contains("/api/people/asha/chat/messages"))
    }

    @Test func fourTabNavigatorPreservesWarmStacksAndRoutesCleanly() {
        var nav = Navigator(person: "asha", at: .chat)
        #expect(nav.tab == .chat)
        #expect(nav.stack(for: .chat).isEmpty)

        // Push a document onto Chat, switch to Today, push a test onto Today.
        let doc = nav.go("/people/asha/documents/doc-1")
        #expect(nav.tab == .chat)
        #expect(nav.stack(for: .chat) == [doc])

        nav.select(.today)
        #expect(nav.tab == .today)
        let test = nav.go("/people/asha/tests/tst-hba1c")
        #expect(nav.stack(for: .today) == [test])
        // Chat's stack stayed warm while on Today.
        #expect(nav.stack(for: .chat) == [doc])

        // Choosing Medicines (e.g. tapping a reminder) switches to Browse with Medicines pushed on top.
        let meds = nav.choose(.medicines)
        #expect(nav.tab == .browse)
        #expect(nav.stack(for: .browse) == [meds])
        #expect(nav.page(meds)?.path == Place.medicines.path("asha"))
        #expect(nav.page(meds)?.title == "Medicines")

        // Tapping the active tab pops its stack to root and prunes removed pages.
        nav.select(.browse)
        #expect(nav.tab == .browse)
        #expect(nav.stack(for: .browse).isEmpty)
        #expect(nav.page(meds) == nil)

        // Switching to Profile keeps Today and Chat stacks warm.
        nav.select(.profile)
        #expect(nav.tab == .profile)
        #expect(nav.stack(for: .chat) == [doc])
        #expect(nav.stack(for: .today) == [test])

        // Choosing Chat returns straight to Chat root.
        let chatRoot = nav.choose(.chat)
        #expect(nav.tab == .chat)
        #expect(chatRoot == nav.root(for: .chat))
        #expect(nav.stack(for: .chat).isEmpty)
    }
}
