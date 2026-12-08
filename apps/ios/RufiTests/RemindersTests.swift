import Foundation
import Testing
@testable import Rufi

/// An unpaired iPhone clears every pending and delivered reminder, and tapping
/// Taken writes the whole dose group to the outbox before the notice goes.
struct RemindersTests {
    static let calendar = Calendar.phone(in: TimeZone(identifier: "Asia/Kolkata")!)
    /// 2 Nov 2026, 13:10 in India.
    static let now = calendar.date(from: DateComponents(year: 2026, month: 11, day: 2, hour: 13, minute: 10))!

    /// iOS's notification center, as the app sees it.
    final class StandInCenter: NoticeCenter {
        var pending: [String: Notice] = [:]
        var delivered: [Notice] = []
        /// Runs as delivered notices are removed.
        var removing: (([String]) -> Void)?

        func add(_ notice: Notice) async throws { pending[notice.id] = notice }
        func pendingIDs() async -> [String] { Array(pending.keys) }
        func removePending(_ ids: [String]) { for id in ids { pending[id] = nil } }
        func deliveredNotices() async -> [Notice] { delivered }
        func removeDelivered(_ ids: [String]) {
            removing?(ids)
            delivered.removeAll { ids.contains($0.id) }
        }
    }

    static func notice(_ at: String, _ medicines: [String] = ["mu-amox"]) -> Notice {
        Notice(id: "dose:\(at)", title: "", body: "", at: DateComponents(), medicines: medicines)
    }

    @Test func theMacSayingUnpairedRemovesEveryPendingAndDeliveredNotice() async {
        let center = StandInCenter()
        center.pending["dose:2026-11-02T21:00"] = Self.notice("2026-11-02T21:00")
        center.delivered = [Self.notice("2026-11-02T08:00")]
        var told = false
        let reminders = Reminders(center: center, calendar: Self.calendar, now: { Self.now }) { _ throws(Door.Problem) in
            throw .unpaired
        } unpaired: { told = true }

        await reminders.refresh()

        #expect(center.pending.isEmpty && center.delivered.isEmpty)
        #expect(told)
    }

    @Test func stoppingCancelsAnInFlightRefreshAndRemovesNotices() async {
        let center = StandInCenter()
        center.pending["dose:2026-11-02T21:00"] = Self.notice("2026-11-02T21:00")
        center.delivered = [Self.notice("2026-11-02T08:00")]
        let (entered, enter) = AsyncStream<Void>.makeStream()
        var cancelled = false
        var told = false
        let reminders = Reminders(center: center, calendar: Self.calendar, now: { Self.now }) { _ throws(Door.Problem) in
            enter.yield()
            enter.finish()
            do {
                try await Task.sleep(for: .seconds(60))
            } catch {
                cancelled = Task.isCancelled
                throw .unreachable
            }
            return ReminderPlan(show: .count, ring: .iphone, doses: [])
        } unpaired: { told = true }

        let refreshing = Task { await reminders.refresh() }
        var iterator = entered.makeAsyncIterator()
        _ = await iterator.next()

        await reminders.stop()
        await refreshing.value

        #expect(cancelled)
        #expect(center.pending.isEmpty && center.delivered.isEmpty)
        #expect(reminders.until == nil)
        #expect(!told)
    }

    @Test func takenOnANoticeWritesItsWholeGroupToTheOutboxBeforeTheNoticeGoes() throws {
        let center = StandInCenter()
        let notice = Self.notice("2026-11-02T21:00", ["mu-amox", "mu-met"])
        center.delivered = [notice]
        let file = OutboxTests.file()
        let outbox = Outbox(file: file)
        var kept: [UnsentLog] = []
        center.removing = { _ in kept = Outbox(file: file).logs }
        let reminders = Reminders(center: center, calendar: Self.calendar, now: { Self.now },
                                  plan: { _ throws(Door.Problem) in ReminderPlan(show: .count, ring: .iphone, doses: []) },
                                  unpaired: {})

        try reminders.log(.taken, notice: notice.id,
            medicines: [.init(id: "mu-amox", label: "Amoxicillin 500 mg"), .init(id: "mu-met", label: "Metformin 500 mg")],
            pairing: OutboxTests.pairing, into: outbox)

        #expect(kept.map(\.medicine) == ["mu-amox", "mu-met"])
        #expect(kept.allSatisfy { $0.doseAt == "2026-11-02T21:00" && $0.state == .taken && $0.made == .init(OutboxTests.pairing) })
        #expect(Set(kept.map(\.id)).count == 2)
        // 13:10 in India, as the Mac takes an instant.
        #expect(kept.first?.loggedAt == "2026-11-02T07:40:00.000Z")
        // Taken when tapped, so the Mac shows the time.
        #expect(kept.allSatisfy { $0.takenAt == "2026-11-02T07:40:00.000Z" })
        #expect(center.delivered.isEmpty)
    }

    @Test func medicineNamesStayOffNoticesUnlessChosen() {
        let dose = ReminderPlan.Dose(
            at: "2026-11-02T21:00",
            medicines: [.init(id: "mu-amox", name: "Amoxicillin", strength: "500 mg", amount: "1 capsule")],
            logged: []
        )
        for show in [ReminderPlan.Show.time, .count] {
            let notice = Notices.of(ReminderPlan(show: show, ring: .iphone, doses: [dose]),
                                    now: Self.now, calendar: Self.calendar).first
            #expect(notice != nil)
            #expect(notice?.body.isEmpty == true)
            #expect(notice?.title.contains("Amoxicillin") == false && notice?.title.contains("500 mg") == false)
        }
        let named = Notices.of(ReminderPlan(show: .names, ring: .iphone, doses: [dose]),
                               now: Self.now, calendar: Self.calendar).first
        #expect(named?.body.contains("Amoxicillin") == true)
    }
}
