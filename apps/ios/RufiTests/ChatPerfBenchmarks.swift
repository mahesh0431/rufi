import Darwin.Mach
import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Rufi

/// Deterministic iPhone chat performance benchmark suite.
///
/// Uses 100% fictional data (seed 431, UTC timestamps 1 minute apart spanning midnight)
/// and zero external network calls (`ChatCache` + `StandInDoor`). Measures all 5 chat
/// scenarios with deterministic correctness assertions and timing/memory telemetry.
@MainActor
@Suite(.serialized)
struct ChatPerfBenchmarks {
    init() {
        Door.standIn = StandInDoor.self
    }

    // MARK: - Timing, Percentiles & Memory Primitives

    private static let frameBudget120HzMs = 1_000.0 / 120.0 // 8.3333... ms
    private static let frameBudget60HzMs = 1_000.0 / 60.0   // 16.6666... ms

    private static func elapsedMs(since start: ContinuousClock.Instant) -> Double {
        let d = ContinuousClock.now - start
        return Double(d.components.seconds) * 1_000.0 + Double(d.components.attoseconds) / 1e15
    }

    private struct TimingStats: Codable {
        let count: Int
        let totalMs: Double
        let meanMs: Double
        let p50Ms: Double
        let p95Ms: Double
        let p99Ms: Double
        let maxMs: Double
        let over8_33ms: Int
        let over16_67ms: Int

        static func compute(from samples: [Double]) -> TimingStats {
            guard !samples.isEmpty else {
                return TimingStats(
                    count: 0, totalMs: 0, meanMs: 0,
                    p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0,
                    over8_33ms: 0, over16_67ms: 0
                )
            }
            let sorted = samples.sorted()
            let n = sorted.count
            let total = sorted.reduce(0, +)
            func quantile(_ q: Double) -> Double {
                let rank = max(1, min(n, Int(ceil(q * Double(n)))))
                return sorted[rank - 1]
            }
            return TimingStats(
                count: n,
                totalMs: total,
                meanMs: total / Double(n),
                p50Ms: quantile(0.50),
                p95Ms: quantile(0.95),
                p99Ms: quantile(0.99),
                maxMs: sorted[n - 1],
                over8_33ms: sorted.count(where: { $0 > ChatPerfBenchmarks.frameBudget120HzMs }),
                over16_67ms: sorted.count(where: { $0 > ChatPerfBenchmarks.frameBudget60HzMs })
            )
        }
    }

    private struct MemorySnapshot: Codable {
        let physFootprintMB: Double
        let residentMB: Double

        static func current() -> MemorySnapshot {
            var vmInfo = task_vm_info_data_t()
            var vmCount = mach_msg_type_number_t(
                MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<integer_t>.stride
            )
            let vmResult = withUnsafeMutablePointer(to: &vmInfo) { ptr in
                ptr.withMemoryRebound(to: integer_t.self, capacity: Int(vmCount)) { intPtr in
                    task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &vmCount)
                }
            }
            let physMB = vmResult == KERN_SUCCESS ? Double(vmInfo.phys_footprint) / 1_048_576.0 : -1

            var basicInfo = mach_task_basic_info()
            var basicCount = mach_msg_type_number_t(
                MemoryLayout<mach_task_basic_info>.stride / MemoryLayout<integer_t>.stride
            )
            let basicResult = withUnsafeMutablePointer(to: &basicInfo) { ptr in
                ptr.withMemoryRebound(to: integer_t.self, capacity: Int(basicCount)) { intPtr in
                    task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), intPtr, &basicCount)
                }
            }
            let rssMB = basicResult == KERN_SUCCESS ? Double(basicInfo.resident_size) / 1_048_576.0 : -1
            return MemorySnapshot(physFootprintMB: physMB, residentMB: rssMB)
        }
    }

    private struct StageBreakdown: Codable {
        var linesMs: Double = 0
        var stepsByTurnMs: Double = 0
        var collectionRowsMs: Double = 0
        var bottomKeyMs: Double = 0
        var applyUpdateMs: Double = 0

        var totalMs: Double {
            linesMs + stepsByTurnMs + collectionRowsMs + bottomKeyMs + applyUpdateMs
        }
    }

    // MARK: - Deterministic Fictional Generator (Seed 431)

    private struct SplitMix64 {
        private var state: UInt64

        init(seed: UInt64 = 431) {
            self.state = seed
        }

        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }

        mutating func int(in range: Range<Int>) -> Int {
            let span = UInt64(range.upperBound - range.lowerBound)
            return range.lowerBound + Int(next() % span)
        }
    }

    private enum PerfFixture {
        static let seed: UInt64 = 431

        private static let vocabulary = [
            "fictional", "baseline", "morning", "evening", "walking", "hydration",
            "sleep", "cadence", "summary", "marker", "steady", "check", "journal",
            "weekly", "pattern", "reading", "resting", "routine", "balance", "metric",
            "session", "window", "detail", "review", "interval", "notebook", "trend",
            "sample", "average", "record", "schedule", "progress",
        ]

        private static let toolNames = [
            "rufi.get_records",
            "rufi.get_device_trends",
            "rufi.get_sleep_summary",
            "rufi.get_activity_window",
        ]

        /// UTC timestamps 1 minute apart starting 2026-12-01T22:00:00.000Z so
        /// 240 entries span 22:00..01:59 UTC crossing midnight 2026-12-02T00:00:00.000Z.
        static func isoTimestamp(minuteOffset: Int, secondOffset: Int = 0) -> String {
            let baseSeconds = 22 * 3600 + minuteOffset * 60 + secondOffset
            let dayCarry = baseSeconds / 86_400
            let rem = baseSeconds % 86_400
            let hour = rem / 3600
            let minute = (rem % 3600) / 60
            let second = rem % 60
            let day = 1 + dayCarry
            return String(format: "2026-12-%02dT%02d:%02d:%02d.000Z", day, hour, minute, second)
        }

        /// Produces deterministic distinct ASCII text of exact `targetBytes` length.
        static func exactASCII(prefix: String, targetBytes: Int, rng: inout SplitMix64) -> String {
            var out = prefix
            while out.utf8.count < targetBytes {
                let word = vocabulary[rng.int(in: 0..<vocabulary.count)]
                out += " " + word
            }
            if out.utf8.count > targetBytes {
                let idx = out.utf8.index(out.utf8.startIndex, offsetBy: targetBytes)
                out = String(out[..<idx])
            }
            while out.utf8.count < targetBytes {
                out.append("x")
            }
            return out
        }

        /// Builds the exact N-entry primary control: `turnCount` turns × 4 entries
        /// (user message 180 B, tool 64 B, note 64 B, reply 480 B).
        /// For `turnCount == 60`, produces exact 240 entries spanning UTC midnight.
        static func makePrimaryControl(
            turnCount: Int = 60,
            startingTurn: Int = 1,
            startingSeq: Int = 1,
            startingMinute: Int = 0,
            lastTurnRunning: Bool = false,
            lastReplyInitialText: String? = nil,
            revision: Int = 100,
            before: Int? = nil
        ) -> ChatPage {
            var rng = SplitMix64(seed: seed ^ UInt64(startingTurn * 7_919))
            var entries: [Entry] = []
            var turns: [Turn] = []
            entries.reserveCapacity(turnCount * 4)
            turns.reserveCapacity(turnCount)

            for offset in 0..<turnCount {
                let turnNumber = startingTurn + offset
                let turnId = String(format: "t-%03d", turnNumber)
                let baseSeq = startingSeq + offset * 4
                let baseMinute = startingMinute + offset * 4
                let isLastRunning = lastTurnRunning && offset == turnCount - 1

                let tMsg = isoTimestamp(minuteOffset: baseMinute)
                let tTool = isoTimestamp(minuteOffset: baseMinute + 1)
                let tNote = isoTimestamp(minuteOffset: baseMinute + 2)
                let tReply = isoTimestamp(minuteOffset: baseMinute + 3)

                let msgText = exactASCII(
                    prefix: "Fictional check-in #\(turnNumber):",
                    targetBytes: 180,
                    rng: &rng
                )
                let toolPrefix = "\(toolNames[offset % toolNames.count]) turn_\(turnNumber)"
                let toolText = exactASCII(prefix: toolPrefix, targetBytes: 64, rng: &rng)
                let noteText = exactASCII(
                    prefix: "Note #\(turnNumber) comparing fictional log",
                    targetBytes: 64,
                    rng: &rng
                )

                let replyText: String
                if isLastRunning, let override = lastReplyInitialText {
                    replyText = override
                } else {
                    let p1 = exactASCII(
                        prefix: "Fictional summary for turn \(turnNumber):",
                        targetBytes: 238,
                        rng: &rng
                    )
                    let p2 = exactASCII(
                        prefix: "Next fictional observation \(turnNumber):",
                        targetBytes: 240,
                        rng: &rng
                    )
                    replyText = p1 + "\n\n" + p2 // 238 + 2 + 240 = 480 B exact
                }

                entries.append(Entry(
                    id: String(format: "e-m%03d", turnNumber),
                    seq: Double(baseSeq),
                    turnId: turnId,
                    kind: "message",
                    text: msgText,
                    activity: nil, detail: nil, status: nil,
                    createdAt: tMsg, updatedAt: tMsg,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: String(format: "e-t%03d", turnNumber),
                    seq: Double(baseSeq + 1),
                    turnId: turnId,
                    kind: "activity",
                    text: toolText,
                    activity: "tool", detail: nil, status: "done",
                    createdAt: tTool, updatedAt: tTool,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: String(format: "e-n%03d", turnNumber),
                    seq: Double(baseSeq + 2),
                    turnId: turnId,
                    kind: "activity",
                    text: noteText,
                    activity: "note", detail: nil, status: "done",
                    createdAt: tNote, updatedAt: tNote,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: String(format: "e-r%03d", turnNumber),
                    seq: Double(baseSeq + 3),
                    turnId: turnId,
                    kind: "reply",
                    text: replyText,
                    activity: nil, detail: nil,
                    status: isLastRunning ? "running" : "done",
                    createdAt: tReply, updatedAt: tReply,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))

                turns.append(Turn(
                    id: turnId,
                    model: "gpt-6-astra",
                    effort: "medium",
                    before: nil,
                    status: isLastRunning ? "running" : "completed",
                    endReason: nil, endText: nil, resetsAt: nil,
                    startedAt: tMsg,
                    endedAt: isLastRunning ? nil : tReply,
                    stepsGone: nil
                ))
            }

            return ChatPage(
                revision: revision,
                chat: ChatInfo(
                    model: "gpt-6-astra",
                    effort: "medium",
                    context: .init(tokens: 18_400, window: 200_000)
                ),
                entries: entries,
                turns: turns,
                before: before
            )
        }

        /// Builds a 240-entry mixed history (60 turns × 4 entries) containing native prose,
        /// 12 Markdown tables, 12 fenced code blocks, and 12 distinct HTML `rufi-visual` cards.
        static func makeMixedVisualHistory() -> ChatPage {
            var rng = SplitMix64(seed: seed ^ 0xA5A5_5A5A)
            var entries: [Entry] = []
            var turns: [Turn] = []
            entries.reserveCapacity(240)
            turns.reserveCapacity(60)

            var visualIndex = 0
            for turnNumber in 1...60 {
                let turnId = String(format: "tm-%03d", turnNumber)
                let baseSeq = (turnNumber - 1) * 4 + 1
                let baseMinute = (turnNumber - 1) * 4

                let tMsg = isoTimestamp(minuteOffset: baseMinute)
                let tTool = isoTimestamp(minuteOffset: baseMinute + 1)
                let tNote = isoTimestamp(minuteOffset: baseMinute + 2)
                let tReply = isoTimestamp(minuteOffset: baseMinute + 3)

                let msgText = exactASCII(
                    prefix: "Mixed fictional prompt #\(turnNumber):",
                    targetBytes: 180,
                    rng: &rng
                )
                let toolText = exactASCII(
                    prefix: "\(toolNames[(turnNumber - 1) % toolNames.count]) mixed_\(turnNumber)",
                    targetBytes: 64,
                    rng: &rng
                )
                let noteText = exactASCII(
                    prefix: "Mixed note #\(turnNumber) reviewing fictional series",
                    targetBytes: 64,
                    rng: &rng
                )

                let replyText: String
                if turnNumber % 5 == 0 {
                    // 12 distinct HTML visuals (turns 5, 10, ..., 60)
                    visualIndex += 1
                    let cardHeight = 140 + (visualIndex % 4) * 32
                    let valA = 60 + visualIndex * 3
                    let valB = 72 + visualIndex * 2
                    let html = """
                    <div id="fictional-vis-\(visualIndex)" class="rufi-card p-3" style="height:\(cardHeight)px">
                      <div class="text-sm font-semibold">Fictional Series #\(visualIndex)</div>
                      <table class="w-full text-xs mt-2">
                        <tr><td>Baseline A</td><td>\(valA) units</td></tr>
                        <tr><td>Baseline B</td><td>\(valB) units</td></tr>
                        <tr><td>Window</td><td>Turn \(turnNumber)</td></tr>
                      </table>
                    </div>
                    """
                    replyText = """
                    Fictional visual summary #\(visualIndex) for turn \(turnNumber): markers remained steady across the simulated window.

                    ```rufi-visual
                    \(html)
                    ```

                    Closing note #\(visualIndex): follow-up fictional check remains on schedule.
                    """
                } else if turnNumber % 5 == 2 {
                    // 12 Markdown tables (complexMarkdown -> HostedRowCell)
                    replyText = """
                    Fictional comparison table for turn \(turnNumber):

                    | Fictional Metric | Week 1 | Week 2 | Week 3 | Target |
                    |---|---:|---:|---:|---:|
                    | Resting index \(turnNumber) | \(62 + turnNumber % 7) | \(61 + turnNumber % 5) | \(60 + turnNumber % 4) | 60 |
                    | Sleep duration \(turnNumber) | 7.4h | 7.6h | 7.5h | 7.5h |
                    | Walk distance \(turnNumber) | 5.2km | 5.8km | 6.1km | 5.5km |
                    | Hydration score \(turnNumber) | 84 | 88 | 91 | 85 |
                    """
                } else if turnNumber % 5 == 3 {
                    // 12 Fenced code blocks (complexMarkdown -> HostedRowCell)
                    replyText = """
                    Structured fictional export for turn \(turnNumber):

                    ```json
                    {
                      "turn": \(turnNumber),
                      "window": "fictional-7d",
                      "stepsAvg": \(7_200 + turnNumber * 35),
                      "sleepMinutes": \(440 + turnNumber % 30),
                      "status": "steady"
                    }
                    ```
                    """
                } else {
                    // 24 Native prose replies (NativeMarkdownCell)
                    let p1 = exactASCII(
                        prefix: "Fictional prose **overview #\(turnNumber)**:",
                        targetBytes: 238,
                        rng: &rng
                    )
                    let p2 = exactASCII(
                        prefix: "Additional fictional context *turn \(turnNumber)*:",
                        targetBytes: 240,
                        rng: &rng
                    )
                    replyText = p1 + "\n\n" + p2
                }

                entries.append(Entry(
                    id: String(format: "em-m%03d", turnNumber),
                    seq: Double(baseSeq),
                    turnId: turnId,
                    kind: "message",
                    text: msgText,
                    activity: nil, detail: nil, status: nil,
                    createdAt: tMsg, updatedAt: tMsg,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: String(format: "em-t%03d", turnNumber),
                    seq: Double(baseSeq + 1),
                    turnId: turnId,
                    kind: "activity",
                    text: toolText,
                    activity: "tool", detail: nil, status: "done",
                    createdAt: tTool, updatedAt: tTool,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: String(format: "em-n%03d", turnNumber),
                    seq: Double(baseSeq + 2),
                    turnId: turnId,
                    kind: "activity",
                    text: noteText,
                    activity: "note", detail: nil, status: "done",
                    createdAt: tNote, updatedAt: tNote,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))
                entries.append(Entry(
                    id: String(format: "em-r%03d", turnNumber),
                    seq: Double(baseSeq + 3),
                    turnId: turnId,
                    kind: "reply",
                    text: replyText,
                    activity: nil, detail: nil, status: "done",
                    createdAt: tReply, updatedAt: tReply,
                    refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
                ))

                turns.append(Turn(
                    id: turnId,
                    model: "gpt-6-astra",
                    effort: "medium",
                    before: nil,
                    status: "completed",
                    endReason: nil, endText: nil, resetsAt: nil,
                    startedAt: tMsg,
                    endedAt: tReply,
                    stepsGone: nil
                ))
            }

            return ChatPage(
                revision: 240,
                chat: ChatInfo(
                    model: "gpt-6-astra",
                    effort: "medium",
                    context: .init(tokens: 24_800, window: 200_000)
                ),
                entries: entries,
                turns: turns,
                before: nil
            )
        }

        static func seedVisualPages(into cache: ChatCache, for pairing: Pairing) throws {
            struct ServedPage: Decodable {
                let headers: [String: String]
                let body: String
            }
            let fixtureURL = URL(filePath: #filePath)
                .deletingLastPathComponent()
                .appending(path: "Fixtures/visual-pages.json")
            let fixturePages = try JSONDecoder().decode([String: ServedPage].self, from: Data(contentsOf: fixtureURL))
            let cardFixture = try #require(fixturePages["/visual-card.html"])
            let frameFixture = try #require(fixturePages["/visual-frame.html"])
            cache.saveVisual(
                VisualPages.Page(headers: cardFixture.headers, body: Data(cardFixture.body.utf8)),
                named: "visual-card.html.json",
                for: pairing
            )
            cache.saveVisual(
                VisualPages.Page(headers: frameFixture.headers, body: Data(frameFixture.body.utf8)),
                named: "visual-frame.html.json",
                for: pairing
            )
        }
    }

    // MARK: - Mounted ChatCollectionView Host Helper

    private struct MountedHarness {
        let pairing: Pairing
        let tempDir: URL
        let shell: Shell
        let window: UIWindow
        let coordinator: ChatCollectionView.Coordinator
        let collectionView: ChatUICollectionView
        let topInset: CGFloat = 59
        let bottomInset: CGFloat = 100

        func makeCollectionViewStruct(
            rows: [ChatCollectionRow],
            bottomKey: ChatBottomKey,
            canLoadOlder: Bool = false,
            activityToggles: [String: (running: Bool, open: Bool)] = [:]
        ) -> ChatCollectionView {
            ChatCollectionView(
                shell: shell,
                chat: shell.chat,
                sheet: false,
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: canLoadOlder,
                topInset: topInset,
                bottomInset: bottomInset,
                dark: false,
                fontSize: 17,
                contentSizeCategory: .large,
                onOpenStep: { _ in },
                onOpenQuestion: { _ in },
                onExpandVisual: { _ in },
                activityToggles: activityToggles,
                onToggleActivity: { _, _, _ in }
            )
        }

        func projectAndApply(
            canLoadOlder: Bool = false,
            activityToggles: [String: (running: Bool, open: Bool)] = [:],
            activitySetting: String = "working",
            replyFlow: ReplyFlow = .paragraphs
        ) -> (breakdown: StageBreakdown, totalMs: Double, rows: [ChatCollectionRow]) {
            let transcript = shell.chat.transcript
            let outgoing = shell.chat.outgoing
            let live = shell.chat.status == .open && !shell.away
            let clockKey = shell.chat.clock?.key ?? transcript.running?.id
            let clockSince = shell.chat.clock?.since
            let startingSince = shell.chat.clock?.key == "starting" ? (shell.chat.clock?.since ?? .now) : nil

            var breakdown = StageBreakdown()
            let tAll = ContinuousClock.now

            let t0 = ContinuousClock.now
            let projection = shell.chat.projection()
            let lines = projection.lines
            breakdown.linesMs = ChatPerfBenchmarks.elapsedMs(since: t0)

            let t1 = ContinuousClock.now
            let stepsByTurn = projection.stepsByTurn
            breakdown.stepsByTurnMs = ChatPerfBenchmarks.elapsedMs(since: t1)

            let t2 = ContinuousClock.now
            let rows = shell.chat.collectionRows(
                projection: projection,
                outgoing: outgoing,
                canLoadOlder: canLoadOlder,
                olderStatus: shell.chat.older,
                startingSince: startingSince,
                away: shell.away,
                live: live,
                activitySetting: activitySetting,
                activityToggles: activityToggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: replyFlow
            )
            breakdown.collectionRowsMs = ChatPerfBenchmarks.elapsedMs(since: t2)

            let t3 = ContinuousClock.now
            let bottomKey = ChatView.bottomKey(
                transcript: transcript,
                lines: lines,
                stepsByTurn: stepsByTurn,
                outgoing: outgoing,
                starting: clockKey == "starting",
                live: live,
                replyFlow: replyFlow
            )
            breakdown.bottomKeyMs = ChatPerfBenchmarks.elapsedMs(since: t3)

            let nextView = makeCollectionViewStruct(
                rows: rows,
                bottomKey: bottomKey,
                canLoadOlder: canLoadOlder,
                activityToggles: activityToggles
            )
            let t4 = ContinuousClock.now
            coordinator.applyUpdate(nextView)
            collectionView.layoutIfNeeded()
            breakdown.applyUpdateMs = ChatPerfBenchmarks.elapsedMs(since: t4)

            let totalMs = ChatPerfBenchmarks.elapsedMs(since: tAll)
            return (breakdown, totalMs, rows)
        }

        func verifyMatchesUncached(
            rows: [ChatCollectionRow],
            canLoadOlder: Bool = false,
            activityToggles: [String: (running: Bool, open: Bool)] = [:],
            activitySetting: String = "working",
            replyFlow: ReplyFlow = .paragraphs
        ) {
            let transcript = shell.chat.transcript
            let cachedProj = shell.chat.projection()
            let freshProj = transcript.projected()
            #expect(cachedProj == freshProj)

            let outgoing = shell.chat.outgoing
            let live = shell.chat.status == .open && !shell.away
            let clockKey = shell.chat.clock?.key ?? transcript.running?.id
            let clockSince = shell.chat.clock?.since
            let startingSince = shell.chat.clock?.key == "starting" ? (shell.chat.clock?.since ?? .now) : nil
            let freshRows = ChatView.collectionRows(
                transcript: transcript,
                lines: freshProj.lines,
                stepsByTurn: freshProj.stepsByTurn,
                outgoing: outgoing,
                canLoadOlder: canLoadOlder,
                olderStatus: shell.chat.older,
                startingSince: startingSince,
                away: shell.away,
                live: live,
                activitySetting: activitySetting,
                activityToggles: activityToggles,
                clockKey: clockKey,
                clockSince: clockSince,
                replyFlow: replyFlow
            )
            #expect(rows.map(\.id) == freshRows.map(\.id))
            #expect(rows.map(\.signature) == freshRows.map(\.signature))
        }

        func tearDown() {
            shell.chat.end()
            LiveVisualPool.shared.clear(pairing: pairing)
            window.rootViewController = nil
            window.isHidden = true
            try? FileManager.default.removeItem(at: tempDir)
        }
    }

    private func makeMountedHarness(
        host: String,
        folderSuffix: String,
        seedVisualPages: Bool = false,
        cache: ChatCache? = nil
    ) async throws -> MountedHarness {
        let tempDir = FileManager.default.temporaryDirectory
            .appending(path: "perf-bench-\(folderSuffix)-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)

        let pairing = Pairing(
            origin: URL(string: "https://\(host)")!,
            app: "app-perf-\(folderSuffix)",
            person: .init(id: "asha", name: "Asha Fictional"),
            mac: "Asha's Mac",
            folder: "folder-\(folderSuffix)-\(UUID().uuidString)"
        )
        let activeCache: ChatCache?
        if let cache {
            activeCache = cache
        } else if seedVisualPages {
            let visualCache = ChatCache(folder: tempDir.appending(path: "visual-cache"))
            try PerfFixture.seedVisualPages(into: visualCache, for: pairing)
            activeCache = visualCache
        } else {
            activeCache = nil
        }

        let pending = Pending(file: tempDir.appending(path: "pending.json"))
        let outbox = Outbox(file: tempDir.appending(path: "outbox.json"))
        let shell = Shell(
            pairing: pairing,
            key: "perf-key",
            theme: Theme(),
            pending: pending,
            outbox: outbox,
            cache: activeCache,
            seen: { true },
            refresh: {},
            unpaired: {}
        )
        if seedVisualPages {
            shell.chat.pages.preferDisk = { true }
            await shell.chat.warmVisuals()
        }

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let vc = UIViewController()
        vc.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)

        let emptyView = ChatCollectionView(
            shell: shell,
            chat: shell.chat,
            sheet: false,
            rows: [],
            bottomKey: ChatBottomKey(lastLine: nil, lastLineLength: 0, outgoingIDs: [], starting: false),
            canLoadOlder: false,
            topInset: 59,
            bottomInset: 100,
            dark: false,
            fontSize: 17,
            contentSizeCategory: .large,
            onOpenStep: { _ in },
            onOpenQuestion: { _ in },
            onExpandVisual: { _ in }
        )
        let coordinator = emptyView.makeCoordinator()
        let collectionView = coordinator.makeCollectionView()
        collectionView.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        vc.view.addSubview(collectionView)
        window.rootViewController = vc
        window.makeKeyAndVisible()
        window.layoutIfNeeded()

        return MountedHarness(
            pairing: pairing,
            tempDir: tempDir,
            shell: shell,
            window: window,
            coordinator: coordinator,
            collectionView: collectionView
        )
    }

    private func emitJSON<T: Encodable>(_ tag: String, payload: T) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(payload)
        let text = String(decoding: data, as: UTF8.self)
        print("PERF_BENCHMARK_JSON:\(tag):\(text)")
    }

    // MARK: - Scenario 1: Transfer & Decode (StreamLine NDJSON)

    @Test func scenario1_transferAndDecode() throws {
        struct ArmResult: Codable {
            let name: String
            let lineCount: Int
            let wireBytes: Int
            let decodeTotalMs: Double
            let applyTotalMs: Double
            let stats: TimingStats
            let msPer100Lines: Double
        }
        struct Scenario1Report: Codable {
            let baseEntries: Int
            let arm1A: ArmResult
            let arm1B: ArmResult
            let wireRatio1BOver1A: Double
            let memory: MemorySnapshot
        }

        let part = String(repeating: "x", count: 64)
        let ts = "2026-12-02T01:59:00.000Z"
        let basePage = PerfFixture.makePrimaryControl(
            turnCount: 60,
            lastTurnRunning: true,
            lastReplyInitialText: "",
            revision: 100
        )
        #expect(basePage.entries.count == 240)

        // Build 100 compact .delta NDJSON lines (Arm 1A)
        let deltaLines: [String] = (1...100).map { i in
            #"{"type":"delta","revision":\#(100 + i),"entryId":"e-r060","text":"\#(part)","updatedAt":"\#(ts)"}"# + "\n"
        }
        // Build 100 cumulative thinking .update NDJSON lines (Arm 1B, 64 B -> 6,400 B)
        let thinkingLines: [String] = (1...100).map { i in
            let prefix = String(repeating: part, count: i)
            return #"{"type":"update","revision":100,"entries":[{"id":"t-060.aQ","seq":240.000001,"turnId":"t-060","kind":"reasoning","text":"\#(prefix)","activity":null,"detail":null,"status":"running","createdAt":"\#(ts)","updatedAt":"\#(ts)"}],"turns":[]}"# + "\n"
        }

        func runArm(name: String, ndjsonLines: [String]) throws -> (ArmResult, ChatModel) {
            let tempDir = FileManager.default.temporaryDirectory.appending(path: "perf-s1-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: tempDir) }

            let door = Door(origin: URL(string: "https://perf-s1.test")!, key: "perf-key")
            let chat = ChatModel(door: door, person: "asha", pending: Pending(file: tempDir.appending(path: "p.json")))
            chat.take(.snapshot(basePage), first: false)

            var wireBytes = 0
            var decodeTotal = 0.0
            var applyTotal = 0.0
            var perLineSamples: [Double] = []
            perLineSamples.reserveCapacity(ndjsonLines.count)

            for rawLine in ndjsonLines {
                wireBytes += rawLine.utf8.count
                let stripped = rawLine.hasSuffix("\n") ? String(rawLine.dropLast()) : rawLine

                let t0 = ContinuousClock.now
                let data = try #require(stripped.data(using: .utf8))
                let decoded = try JSONDecoder().decode(StreamLine.self, from: data)
                let dMs = Self.elapsedMs(since: t0)

                let t1 = ContinuousClock.now
                chat.take(decoded, first: false)
                let aMs = Self.elapsedMs(since: t1)

                decodeTotal += dMs
                applyTotal += aMs
                perLineSamples.append(dMs + aMs)
            }

            let stats = TimingStats.compute(from: perLineSamples)
            let result = ArmResult(
                name: name,
                lineCount: ndjsonLines.count,
                wireBytes: wireBytes,
                decodeTotalMs: decodeTotal,
                applyTotalMs: applyTotal,
                stats: stats,
                msPer100Lines: stats.totalMs * (100.0 / Double(ndjsonLines.count))
            )
            return (result, chat)
        }

        let (arm1A, chatA) = try runArm(name: "1A_compact_delta_64B", ndjsonLines: deltaLines)
        defer { chatA.end() }
        #expect(chatA.transcript.entries["e-r060"]?.text.utf8.count == 6_400)

        let (arm1B, chatB) = try runArm(name: "1B_cumulative_thinking_64B_to_6400B", ndjsonLines: thinkingLines)
        defer { chatB.end() }
        #expect(chatB.transcript.entries["t-060.aQ"]?.text.utf8.count == 6_400)

        let ratio = Double(arm1B.wireBytes) / Double(arm1A.wireBytes)
        #expect(ratio > 19.0 && ratio < 24.0)

        let report = Scenario1Report(
            baseEntries: basePage.entries.count,
            arm1A: arm1A,
            arm1B: arm1B,
            wireRatio1BOver1A: ratio,
            memory: MemorySnapshot.current()
        )
        try emitJSON("scenario1", payload: report)
    }

    // MARK: - Scenario 2: Live Generation (240-entry history + active turn)

    @Test func scenario2_liveGeneration() async throws {
        struct ArmReport: Codable {
            let name: String
            let sourceEvents: Int
            let updatesExecuted: Int
            let stats: TimingStats
            let msPer100Updates: Double
            let msPer100SourceEvents: Double
            let breakdown: StageBreakdown
            let rowCountAtEnd: Int
        }
        struct Scenario2Report: Codable {
            let baseEntries: Int
            let arm2A_quiet: ArmReport
            let arm2B_paragraphsRaw: ArmReport
            let arm2B_paragraphsBatched: ArmReport
            let arm2C_thinkingCollapsed: ArmReport
            let arm2C_thinkingExpanded: ArmReport
            let memory: MemorySnapshot
        }

        let basePage = PerfFixture.makePrimaryControl(
            turnCount: 60,
            lastTurnRunning: true,
            lastReplyInitialText: "",
            revision: 100
        )
        #expect(basePage.entries.count == 240)

        // Arm 2A: Quiet control (60 identical ticks with no new data)
        let arm2A: ArmReport = try await {
            let harness = try await makeMountedHarness(host: "perf-s2a.test", folderSuffix: "s2a")
            defer { harness.tearDown() }
            harness.shell.chat.take(.snapshot(basePage), first: false)
            _ = harness.projectAndApply()

            var samples: [Double] = []
            var totalBreakdown = StageBreakdown()
            var lastRowCount = 0
            for _ in 0..<60 {
                let (b, total, rows) = harness.projectAndApply()
                samples.append(total)
                totalBreakdown.linesMs += b.linesMs
                totalBreakdown.stepsByTurnMs += b.stepsByTurnMs
                totalBreakdown.collectionRowsMs += b.collectionRowsMs
                totalBreakdown.bottomKeyMs += b.bottomKeyMs
                totalBreakdown.applyUpdateMs += b.applyUpdateMs
                lastRowCount = rows.count
            }
            let stats = TimingStats.compute(from: samples)
            return ArmReport(
                name: "2A_quiet_control",
                sourceEvents: 60,
                updatesExecuted: 60,
                stats: stats,
                msPer100Updates: stats.totalMs * (100.0 / 60.0),
                msPer100SourceEvents: stats.totalMs * (100.0 / 60.0),
                breakdown: totalBreakdown,
                rowCountAtEnd: lastRowCount
            )
        }()

        // Build 100 streaming deltas: 10 finished paragraphs (9 deltas × 10 = 90) + 1 closing rufi-visual (10 deltas)
        var paragraphDeltas: [StreamLine] = []
        paragraphDeltas.reserveCapacity(100)
        var rev = 101
        for p in 1...10 {
            for c in 1...9 {
                let chunk: String
                if c == 1 {
                    chunk = "Paragraph \(p) fictional observation: "
                } else if c < 9 {
                    chunk = "steady trend chunk \(p).\(c) logged, "
                } else {
                    chunk = "confirmed within baseline range.\n\n"
                }
                paragraphDeltas.append(.delta(
                    revision: rev,
                    entryId: "e-r060",
                    text: chunk,
                    updatedAt: PerfFixture.isoTimestamp(minuteOffset: 240, secondOffset: rev - 100),
                    status: "running"
                ))
                rev += 1
            }
        }
        let visualChunks = [
            "```rufi-visual\n<div id=\"live-s2-vis\" class=\"rufi-card p-3\" style=\"height:160px\">",
            "<div class=\"font-semibold\">Fictional Live Visual</div>",
            "<table class=\"w-full text-xs mt-2\">",
            "<tr><td>Day 1</td><td>71</td></tr>",
            "<tr><td>Day 2</td><td>73</td></tr>",
            "<tr><td>Day 3</td><td>72</td></tr>",
            "<tr><td>Day 4</td><td>74</td></tr>",
            "<tr><td>Day 5</td><td>75</td></tr>",
            "</table>",
            "</div>\n```",
        ]
        for chunk in visualChunks {
            paragraphDeltas.append(.delta(
                revision: rev,
                entryId: "e-r060",
                text: chunk,
                updatedAt: PerfFixture.isoTimestamp(minuteOffset: 242, secondOffset: rev - 190),
                status: "running"
            ))
            rev += 1
        }
        #expect(paragraphDeltas.count == 100)

        // Arm 2B-raw: full projection + applyUpdate on every single delta (100 updates)
        let arm2BRaw: ArmReport = try await {
            let harness = try await makeMountedHarness(
                host: "perf-s2b-raw.test",
                folderSuffix: "s2b-raw",
                seedVisualPages: true
            )
            defer { harness.tearDown() }
            harness.shell.chat.take(.snapshot(basePage), first: false)
            _ = harness.projectAndApply()

            var samples: [Double] = []
            var totalBreakdown = StageBreakdown()
            var lastRows: [ChatCollectionRow] = []

            for delta in paragraphDeltas {
                harness.shell.chat.take(delta, first: false)
                let (b, total, rows) = harness.projectAndApply()
                samples.append(total)
                totalBreakdown.linesMs += b.linesMs
                totalBreakdown.stepsByTurnMs += b.stepsByTurnMs
                totalBreakdown.collectionRowsMs += b.collectionRowsMs
                totalBreakdown.bottomKeyMs += b.bottomKeyMs
                totalBreakdown.applyUpdateMs += b.applyUpdateMs
                lastRows = rows
            }

            let hasVisualRow = lastRows.contains { row in
                if case .visual = row.payload { return true }
                return false
            }
            #expect(hasVisualRow)
            harness.verifyMatchesUncached(rows: lastRows)
            let stats = TimingStats.compute(from: samples)
            return ArmReport(
                name: "2B_paragraphs_raw",
                sourceEvents: 100,
                updatesExecuted: samples.count,
                stats: stats,
                msPer100Updates: stats.totalMs,
                msPer100SourceEvents: stats.totalMs,
                breakdown: totalBreakdown,
                rowCountAtEnd: lastRows.count
            )
        }()

        // Arm 2B-batched: enqueueStreamLine + paragraph/fence/120ms coalesced flushes
        let arm2BBatched: ArmReport = try await {
            let harness = try await makeMountedHarness(
                host: "perf-s2b-batch.test",
                folderSuffix: "s2b-batch",
                seedVisualPages: true
            )
            defer { harness.tearDown() }
            harness.shell.chat.take(.snapshot(basePage), first: false)
            _ = harness.projectAndApply()

            var samples: [Double] = []
            var totalBreakdown = StageBreakdown()
            var lastRows: [ChatCollectionRow] = []
            var lastAppliedRev = harness.shell.chat.transcript.revision
            var bufferedSinceFlush = 0

            for (idx, delta) in paragraphDeltas.enumerated() {
                harness.shell.chat.enqueueStreamLine(delta)
                if harness.shell.chat.transcript.revision == lastAppliedRev {
                    bufferedSinceFlush += 1
                    // Deterministically model 120 ms timer flush at ~50 ms delta cadence (every 3rd delta)
                    if bufferedSinceFlush >= 3 || idx == paragraphDeltas.count - 1 {
                        harness.shell.chat.flushStreamBuffer()
                    }
                }
                if harness.shell.chat.transcript.revision != lastAppliedRev {
                    lastAppliedRev = harness.shell.chat.transcript.revision
                    bufferedSinceFlush = 0
                    let (b, total, rows) = harness.projectAndApply()
                    samples.append(total)
                    totalBreakdown.linesMs += b.linesMs
                    totalBreakdown.stepsByTurnMs += b.stepsByTurnMs
                    totalBreakdown.collectionRowsMs += b.collectionRowsMs
                    totalBreakdown.bottomKeyMs += b.bottomKeyMs
                    totalBreakdown.applyUpdateMs += b.applyUpdateMs
                    lastRows = rows
                }
            }
            harness.shell.chat.flushStreamBuffer()
            #expect(harness.shell.chat.transcript.revision == 200)
            harness.verifyMatchesUncached(rows: lastRows)
            let stats = TimingStats.compute(from: samples)
            return ArmReport(
                name: "2B_paragraphs_batched",
                sourceEvents: 100,
                updatesExecuted: samples.count,
                stats: stats,
                msPer100Updates: samples.isEmpty ? 0 : stats.totalMs * (100.0 / Double(samples.count)),
                msPer100SourceEvents: stats.totalMs,
                breakdown: totalBreakdown,
                rowCountAtEnd: lastRows.count
            )
        }()

        // Build 100 cumulative thinking updates (64 B -> ~6,400 B with bold headings every 25 updates)
        var thinkingUpdates: [StreamLine] = []
        thinkingUpdates.reserveCapacity(100)
        var cumulative = "**Phase 1: checking fictional baseline**\n"
        for i in 1...100 {
            if i == 26 || i == 51 || i == 76 {
                let phase = (i / 25) + 1
                cumulative += "\n\n**Phase \(phase): comparing fictional markers**\n"
            }
            cumulative += String(format: "step %03d fictional trend delta verified against baseline range; ", i)
            let ts = PerfFixture.isoTimestamp(minuteOffset: 240, secondOffset: i)
            let entry = Entry(
                id: "t-060.aQ",
                seq: 239.5,
                turnId: "t-060",
                kind: "reasoning",
                text: cumulative,
                activity: nil, detail: nil, status: "running",
                createdAt: PerfFixture.isoTimestamp(minuteOffset: 240, secondOffset: 0),
                updatedAt: ts,
                refs: nil, link: nil, agent: nil, from: nil, card: nil, answer: nil
            )
            thinkingUpdates.append(.update(revision: 100, entries: [entry], turns: [], chat: nil))
        }

        func runThinkingArm(name: String, expanded: Bool) async throws -> ArmReport {
            let harness = try await makeMountedHarness(
                host: "perf-s2c-\(expanded ? "exp" : "col").test",
                folderSuffix: "s2c-\(expanded ? "exp" : "col")"
            )
            defer { harness.tearDown() }
            harness.shell.chat.take(.snapshot(basePage), first: false)
            let toggles: [String: (running: Bool, open: Bool)] = expanded
                ? ["t-060": (running: true, open: true)]
                : [:]
            _ = harness.projectAndApply(activityToggles: toggles)

            var samples: [Double] = []
            var totalBreakdown = StageBreakdown()
            var lastRows: [ChatCollectionRow] = []

            for update in thinkingUpdates {
                harness.shell.chat.take(update, first: false)
                let (b, total, rows) = harness.projectAndApply(activityToggles: toggles)
                samples.append(total)
                totalBreakdown.linesMs += b.linesMs
                totalBreakdown.stepsByTurnMs += b.stepsByTurnMs
                totalBreakdown.collectionRowsMs += b.collectionRowsMs
                totalBreakdown.bottomKeyMs += b.bottomKeyMs
                totalBreakdown.applyUpdateMs += b.applyUpdateMs
                lastRows = rows
            }

            harness.verifyMatchesUncached(rows: lastRows, activityToggles: toggles)
            let stats = TimingStats.compute(from: samples)
            return ArmReport(
                name: name,
                sourceEvents: 100,
                updatesExecuted: samples.count,
                stats: stats,
                msPer100Updates: stats.totalMs,
                msPer100SourceEvents: stats.totalMs,
                breakdown: totalBreakdown,
                rowCountAtEnd: lastRows.count
            )
        }

        let arm2CCollapsed = try await runThinkingArm(name: "2C_thinking_collapsed", expanded: false)
        let arm2CExpanded = try await runThinkingArm(name: "2C_thinking_expanded", expanded: true)

        let report = Scenario2Report(
            baseEntries: basePage.entries.count,
            arm2A_quiet: arm2A,
            arm2B_paragraphsRaw: arm2BRaw,
            arm2B_paragraphsBatched: arm2BBatched,
            arm2C_thinkingCollapsed: arm2CCollapsed,
            arm2C_thinkingExpanded: arm2CExpanded,
            memory: MemorySnapshot.current()
        )
        try emitJSON("scenario2", payload: report)
    }

    // MARK: - Scenario 3: Static Mixed History Traversal (240 entries + 12 distinct visuals)

    @Test func scenario3_staticMixedHistoryTraversal() async throws {
        struct Scenario3Report: Codable {
            let entryCount: Int
            let rowCount: Int
            let distinctVisualRows: Int
            let contentHeightPt: Double
            let scrollStepPt: Double
            let totalScrollSteps: Int
            let stepStats: TimingStats
            let liveVisualControllersCreated: Int
            let poolCountAtEnd: Int
            let initialMountMs: Double
            let memoryBeforeScroll: MemorySnapshot
            let peakPhysFootprintMB: Double
            let peakResidentMB: Double
            let memoryPostScroll: MemorySnapshot
        }

        let mixedPage = PerfFixture.makeMixedVisualHistory()
        #expect(mixedPage.entries.count == 240)

        let harness = try await makeMountedHarness(
            host: "perf-s3.test",
            folderSuffix: "s3",
            seedVisualPages: true
        )
        defer { harness.tearDown() }

        let pairingKey = LiveVisualPool.pairingKey(for: harness.pairing)
        LiveVisualPool.shared.clear(pairing: harness.pairing)
        let createdBefore = LiveVisualController.createdCountByPairing[pairingKey, default: 0]

        harness.shell.chat.take(.snapshot(mixedPage), first: false)
        let (_, mountMs, rows) = harness.projectAndApply(canLoadOlder: false)
        let visualRowCount = rows.count(where: {
            if case .visual = $0.payload { return true }
            return false
        })
        #expect(visualRowCount == 12)

        let layout = try #require(harness.coordinator.layout)
        let cv = harness.collectionView
        let contentHeight = layout.contentSize.height
        let minY = -harness.topInset
        let maxY = max(minY, contentHeight - cv.bounds.height + harness.bottomInset)
        #expect(maxY > minY + 1_000)

        // Unpin before deterministic bottom -> top -> bottom scroll in 60 pt steps
        harness.coordinator.scrollViewWillBeginDragging(cv)
        cv.contentOffset = CGPoint(x: 0, y: maxY)
        harness.coordinator.scrollViewDidEndDragging(cv, willDecelerate: false)
        cv.layoutIfNeeded()

        var offsets: [CGFloat] = []
        let stepPt: CGFloat = 60
        var y = maxY
        while y > minY {
            y = max(minY, y - stepPt)
            offsets.append(y)
        }
        while y < maxY {
            y = min(maxY, y + stepPt)
            offsets.append(y)
        }

        let memBefore = MemorySnapshot.current()
        var peakPhys = memBefore.physFootprintMB
        var peakRSS = memBefore.residentMB
        var stepSamples: [Double] = []
        stepSamples.reserveCapacity(offsets.count)

        for targetY in offsets {
            let t0 = ContinuousClock.now
            cv.contentOffset = CGPoint(x: 0, y: targetY)
            cv.layoutIfNeeded()
            stepSamples.append(Self.elapsedMs(since: t0))

            let snap = MemorySnapshot.current()
            if snap.physFootprintMB > peakPhys { peakPhys = snap.physFootprintMB }
            if snap.residentMB > peakRSS { peakRSS = snap.residentMB }
        }

        let memPost = MemorySnapshot.current()
        let createdTotal = LiveVisualController.createdCountByPairing[pairingKey, default: 0] - createdBefore
        #expect(visualRowCount == 12)
        #expect(createdTotal >= 1)

        let report = Scenario3Report(
            entryCount: mixedPage.entries.count,
            rowCount: rows.count,
            distinctVisualRows: visualRowCount,
            contentHeightPt: Double(contentHeight),
            scrollStepPt: Double(stepPt),
            totalScrollSteps: offsets.count,
            stepStats: TimingStats.compute(from: stepSamples),
            liveVisualControllersCreated: createdTotal,
            poolCountAtEnd: LiveVisualPool.shared.count,
            initialMountMs: mountMs,
            memoryBeforeScroll: memBefore,
            peakPhysFootprintMB: peakPhys,
            peakResidentMB: peakRSS,
            memoryPostScroll: memPost
        )
        try emitJSON("scenario3", payload: report)
    }

    // MARK: - Scenario 4: Cold Open & Reconnect

    @Test func scenario4_coldOpenAndReconnect() async throws {
        struct ColdOpenReport: Codable {
            let entryCount: Int
            let rowCount: Int
            let cacheLoadMs: Double
            let snapshotApplyMs: Double
            let projectionMs: Double
            let layoutMs: Double
            let totalTTFPProxyMs: Double
            let projectionBreakdown: StageBreakdown
            let memoryAfterOpen: MemorySnapshot
        }
        struct ReconnectReport: Codable {
            let changedEntries: Int
            let takeMs: Double
            let projectionMs: Double
            let applyUpdateMs: Double
            let totalReconnectMs: Double
            let rowCountAfter: Int
            let memoryAfterReconnect: MemorySnapshot
        }
        struct Scenario4Report: Codable {
            let coldOpen60: ColdOpenReport
            let coldOpen240: ColdOpenReport
            let reconnect40Entries: ReconnectReport
            let peakPhysFootprintMB: Double
            let peakResidentMB: Double
        }

        var peakPhys = 0.0
        var peakRSS = 0.0
        func trackMemory() -> MemorySnapshot {
            let m = MemorySnapshot.current()
            if m.physFootprintMB > peakPhys { peakPhys = m.physFootprintMB }
            if m.residentMB > peakRSS { peakRSS = m.residentMB }
            return m
        }

        func runColdOpen(turnCount: Int, suffix: String) async throws -> (ColdOpenReport, MountedHarness) {
            // Reset static sizing/parse caches so every cold-open case starts genuinely cold.
            MarkdownAttributedRenderer.clearCaches()
            PlainMessageBubbleCell.clearSizeCache()
            CodeBlockCell.clearSizeCache()

            let page = PerfFixture.makePrimaryControl(turnCount: turnCount, revision: turnCount * 4)
            let harness = try await makeMountedHarness(host: "perf-s4-\(suffix).test", folderSuffix: "s4-\(suffix)")

            let cacheDir = harness.tempDir.appending(path: "disk-cache")
            let diskCache = ChatCache(folder: cacheDir)
            #expect(diskCache.save(page, for: harness.pairing))
            #expect(diskCache.saveHeights(["sample:key": 180.0], for: harness.pairing))

            // 1. Disk cache load + decode
            let tCache = ContinuousClock.now
            let loadedHeights = diskCache.loadHeights(for: harness.pairing)
            let loadedPage = try #require(diskCache.load(for: harness.pairing))
            let cacheLoadMs = Self.elapsedMs(since: tCache)
            #expect(loadedPage.entries.count == turnCount * 4)
            harness.shell.chat.heights = loadedHeights

            // 2. Transcript.apply(.snapshot)
            let tSnap = ContinuousClock.now
            harness.shell.chat.take(.snapshot(loadedPage), first: false)
            let snapshotApplyMs = Self.elapsedMs(since: tSnap)

            // 3 & 4. First projection + mounted ChatCollectionView.applyUpdate + layoutIfNeeded()
            let (breakdown, _, rows) = harness.projectAndApply()
            let projectionMs = breakdown.linesMs
                + breakdown.stepsByTurnMs
                + breakdown.collectionRowsMs
                + breakdown.bottomKeyMs
            let layoutMs = breakdown.applyUpdateMs
            let totalTTFP = cacheLoadMs + snapshotApplyMs + projectionMs + layoutMs

            let mem = trackMemory()
            let report = ColdOpenReport(
                entryCount: loadedPage.entries.count,
                rowCount: rows.count,
                cacheLoadMs: cacheLoadMs,
                snapshotApplyMs: snapshotApplyMs,
                projectionMs: projectionMs,
                layoutMs: layoutMs,
                totalTTFPProxyMs: totalTTFP,
                projectionBreakdown: breakdown,
                memoryAfterOpen: mem
            )
            return (report, harness)
        }

        let (cold60, harness60) = try await runColdOpen(turnCount: 15, suffix: "60")
        harness60.tearDown()

        let (cold240, harness240) = try await runColdOpen(turnCount: 60, suffix: "240")
        defer { harness240.tearDown() }

        // Reconnect catch-up .update containing 40 changed entries (36 updated + 4 new turn-61 entries)
        let existingEntries = harness240.shell.chat.transcript.order.suffix(36).compactMap {
            harness240.shell.chat.transcript.entries[$0]
        }
        var updatedEntries: [Entry] = existingEntries.map { e in
            var copy = e
            copy.text += " [synced]"
            copy.updatedAt = PerfFixture.isoTimestamp(minuteOffset: 245)
            return copy
        }
        let turn61Page = PerfFixture.makePrimaryControl(
            turnCount: 1,
            startingTurn: 61,
            startingSeq: 241,
            startingMinute: 240,
            revision: 280
        )
        updatedEntries.append(contentsOf: turn61Page.entries)
        #expect(updatedEntries.count == 40)

        let reconnectLine = StreamLine.update(
            revision: 280,
            entries: updatedEntries,
            turns: turn61Page.turns,
            chat: turn61Page.chat
        )

        let tTake = ContinuousClock.now
        harness240.shell.chat.take(reconnectLine, first: false)
        let takeMs = Self.elapsedMs(since: tTake)

        let (reBreakdown, _, reRows) = harness240.projectAndApply()
        harness240.verifyMatchesUncached(rows: reRows)
        let reProjMs = reBreakdown.linesMs
            + reBreakdown.stepsByTurnMs
            + reBreakdown.collectionRowsMs
            + reBreakdown.bottomKeyMs
        let reApplyMs = reBreakdown.applyUpdateMs
        let memAfter = trackMemory()

        let reconnectReport = ReconnectReport(
            changedEntries: updatedEntries.count,
            takeMs: takeMs,
            projectionMs: reProjMs,
            applyUpdateMs: reApplyMs,
            totalReconnectMs: takeMs + reProjMs + reApplyMs,
            rowCountAfter: reRows.count,
            memoryAfterReconnect: memAfter
        )

        let report = Scenario4Report(
            coldOpen60: cold60,
            coldOpen240: cold240,
            reconnect40Entries: reconnectReport,
            peakPhysFootprintMB: peakPhys,
            peakResidentMB: peakRSS
        )
        try emitJSON("scenario4", payload: report)
    }

    // MARK: - Scenario 5: Older History Pagination (before prepend)

    @Test func scenario5_olderHistoryPagination() async throws {
        struct PagePrependReport: Codable {
            let transition: String
            let totalEntriesAfter: Int
            let rowCountAfter: Int
            let transcriptAddOlderMs: Double
            let projectionMs: Double
            let applyUpdateMs: Double
            let totalPrependStallMs: Double
            let anchorDriftPt: Double
            let anchorDriftPx3x: Double
            let memoryAfter: MemorySnapshot
        }
        struct Scenario5Report: Codable {
            let initialEntries: Int
            let memoryAt60: MemorySnapshot
            let pages: [PagePrependReport]
            let worstAnchorDriftPx3x: Double
            let retainedPhysSlopeMBPer100Entries: Double
            let retainedRssSlopeMBPer100Entries: Double
            let screenScale: Double
        }

        // Start pagination from cold sizing caches while preserving within-scenario reuse across pages.
        MarkdownAttributedRenderer.clearCaches()
        PlainMessageBubbleCell.clearSizeCache()
        CodeBlockCell.clearSizeCache()

        let host = "perf-s5-\(UUID().uuidString.lowercased()).test"
        let pageNewest = PerfFixture.makePrimaryControl(
            turnCount: 15, startingTurn: 46, startingSeq: 181, startingMinute: 180,
            revision: 240, before: 181
        )
        let pageOlder1 = PerfFixture.makePrimaryControl(
            turnCount: 15, startingTurn: 31, startingSeq: 121, startingMinute: 120,
            revision: 240, before: 121
        )
        let pageOlder2 = PerfFixture.makePrimaryControl(
            turnCount: 15, startingTurn: 16, startingSeq: 61, startingMinute: 60,
            revision: 240, before: 61
        )
        let pageOlder3 = PerfFixture.makePrimaryControl(
            turnCount: 15, startingTurn: 1, startingSeq: 1, startingMinute: 0,
            revision: 240, before: nil
        )

        let encoder = JSONEncoder()
        let encodedByBefore: [String: String] = [
            "181": String(decoding: try encoder.encode(pageOlder1), as: UTF8.self),
            "121": String(decoding: try encoder.encode(pageOlder2), as: UTF8.self),
            "61": String(decoding: try encoder.encode(pageOlder3), as: UTF8.self),
        ]
        StandInDoor.register(host: host) { request in
            let beforeParam = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "before" })?.value ?? ""
            if let body = encodedByBefore[beforeParam] {
                return (200, body)
            }
            return (404, #"{"error":"not found"}"#)
        }
        defer { StandInDoor.unregister(host: host) }

        let harness = try await makeMountedHarness(host: host, folderSuffix: "s5")
        defer { harness.tearDown() }

        harness.shell.chat.take(.snapshot(pageNewest), first: false)
        let (_, _, initialRows) = harness.projectAndApply(canLoadOlder: true)
        let layout = try #require(harness.coordinator.layout)
        let cv = harness.collectionView

        // Scroll unpinned to mid-history
        let midY = max(-harness.topInset, (layout.contentSize.height - cv.bounds.height) * 0.5)
        harness.coordinator.scrollViewWillBeginDragging(cv)
        cv.contentOffset = CGPoint(x: 0, y: midY)
        harness.coordinator.scrollViewDidEndDragging(cv, willDecelerate: false)
        cv.layoutIfNeeded()
        #expect(!harness.coordinator.isPinned)

        let mem60 = MemorySnapshot.current()
        var memoryPoints: [(n: Double, phys: Double, rss: Double)] = [
            (60.0, mem60.physFootprintMB, mem60.residentMB)
        ]

        var currentRows = initialRows
        let olderPages: [(transition: String, page: ChatPage, expectedCount: Int)] = [
            ("60->120", pageOlder1, 120),
            ("120->180", pageOlder2, 180),
            ("180->240", pageOlder3, 240),
        ]

        var pageReports: [PagePrependReport] = []
        var worstDriftPx3x = 0.0

        for step in olderPages {
            // Capture the first visible content anchor row before prepend
            let visibleTopY = cv.contentOffset.y + harness.topInset
            let anchorRow = try #require(currentRows.first { row in
                guard row.isContentAnchor, let frame = layout.frame(for: row.id) else { return false }
                return frame.maxY >= visibleTopY
            })
            let anchorFrameBefore = try #require(layout.frame(for: anchorRow.id))
            let screenYBefore = anchorFrameBefore.minY - cv.contentOffset.y

            // 1. Measure pure Transcript.addOlder(.older) synchronously on exact copy
            var scratchTranscript = harness.shell.chat.transcript
            let windowToken = scratchTranscript.window
            let tOlder = ContinuousClock.now
            scratchTranscript.addOlder(step.page, window: windowToken)
            let addOlderMs = Self.elapsedMs(since: tOlder)
            #expect(scratchTranscript.entries.count == step.expectedCount)

            // 2. Apply exact older page through production ChatModel.loadOlder() backed by StandInDoor
            await harness.shell.chat.loadOlder()
            #expect(harness.shell.chat.transcript.entries.count == step.expectedCount)

            // 3. Measure projection + applyUpdate (synchronous measurement + reload + anchor restore)
            let canStillLoad = harness.shell.chat.transcript.before != nil
            let (breakdown, _, nextRows) = harness.projectAndApply(canLoadOlder: canStillLoad)
            harness.verifyMatchesUncached(rows: nextRows, canLoadOlder: canStillLoad)
            let projectionMs = breakdown.linesMs
                + breakdown.stepsByTurnMs
                + breakdown.collectionRowsMs
                + breakdown.bottomKeyMs
            let applyUpdateMs = breakdown.applyUpdateMs
            currentRows = nextRows

            // 4. Verify anchor preservation in physical pixels (3x scale)
            let anchorFrameAfter = try #require(layout.frame(for: anchorRow.id))
            let screenYAfter = anchorFrameAfter.minY - cv.contentOffset.y
            let driftPt = abs(Double(screenYAfter - screenYBefore))
            let driftPx3x = driftPt * 3.0
            if driftPx3x > worstDriftPx3x { worstDriftPx3x = driftPx3x }
            #expect(driftPx3x <= 1.0)

            let memNow = MemorySnapshot.current()
            memoryPoints.append((Double(step.expectedCount), memNow.physFootprintMB, memNow.residentMB))

            pageReports.append(PagePrependReport(
                transition: step.transition,
                totalEntriesAfter: step.expectedCount,
                rowCountAfter: nextRows.count,
                transcriptAddOlderMs: addOlderMs,
                projectionMs: projectionMs,
                applyUpdateMs: applyUpdateMs,
                totalPrependStallMs: addOlderMs + projectionMs + applyUpdateMs,
                anchorDriftPt: driftPt,
                anchorDriftPx3x: driftPx3x,
                memoryAfter: memNow
            ))
        }

        func slopePer100(_ pairs: [(x: Double, y: Double)]) -> Double {
            let count = Double(pairs.count)
            let meanX = pairs.map(\.x).reduce(0, +) / count
            let meanY = pairs.map(\.y).reduce(0, +) / count
            let num = pairs.reduce(0.0) { $0 + ($1.x - meanX) * ($1.y - meanY) }
            let den = pairs.reduce(0.0) { $0 + ($1.x - meanX) * ($1.x - meanX) }
            guard den > 0 else { return 0 }
            return 100.0 * (num / den)
        }

        let physSlope = slopePer100(memoryPoints.map { ($0.n, $0.phys) })
        let rssSlope = slopePer100(memoryPoints.map { ($0.n, $0.rss) })

        let report = Scenario5Report(
            initialEntries: 60,
            memoryAt60: mem60,
            pages: pageReports,
            worstAnchorDriftPx3x: worstDriftPx3x,
            retainedPhysSlopeMBPer100Entries: physSlope,
            retainedRssSlopeMBPer100Entries: rssSlope,
            screenScale: Double(harness.window.screen.scale)
        )
        try emitJSON("scenario5", payload: report)
    }
}
