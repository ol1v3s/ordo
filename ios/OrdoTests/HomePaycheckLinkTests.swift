import Foundation
import Testing
@testable import Ordo

@Suite struct ReceiptTargetTests {
    private let slots = PaycheckFixtures.profile().slots
    private func date(_ text: String) -> CalendarDate { PaycheckFixtures.date(text) }

    @Test func clampsTodayIntoTheSlotRange() {
        let current = slots[0]
        #expect(ReceiptSlotPicker.clampedDate(current, today: date("2026-10-10")) == date("2026-10-15"))
        #expect(ReceiptSlotPicker.clampedDate(current, today: date("2026-10-16")) == date("2026-10-16"))
        #expect(ReceiptSlotPicker.clampedDate(current, today: date("2026-10-30")) == date("2026-10-18"))
    }

    @Test func targetIsOfferedAndAgreedOnly() {
        #expect(ReceiptSlotPicker.target(slots, anchor: date("2026-10-02"), today: date("2026-10-14")) == slots[1])
        #expect(ReceiptSlotPicker.target(slots, anchor: date("2026-09-18"), today: date("2026-10-14")) == nil)
        let overlapping = [slots[0], PaycheckFixtures.slot(.previous, anchor: "2026-10-02", from: "2026-10-01", to: "2026-10-16")]
        #expect(ReceiptSlotPicker.target(overlapping, anchor: date("2026-10-02"), today: date("2026-10-14")) == nil)
    }

    @Test func initialDraftUsesTheTargetDate() {
        let profile = PaycheckFixtures.profile()
        let due = ReceiptDraft.initial(for: profile, today: date("2026-10-14"), slotAnchor: date("2026-10-16"))
        #expect(due.slotAnchor == date("2026-10-16") && due.date == date("2026-10-15"))
        let missed = ReceiptDraft.initial(for: profile, today: date("2026-10-14"), slotAnchor: date("2026-10-02"))
        #expect(missed.slotAnchor == date("2026-10-02") && missed.date == date("2026-10-04"))
        let none = ReceiptDraft.initial(for: profile, today: date("2026-10-14"), slotAnchor: date("2026-09-18"))
        #expect(none.date == date("2026-10-14"))
    }
}

@MainActor @Suite struct HomeOriginReceiptTests {
    @Test func beginsFromHomeWithTheTargetPayDate() async {
        let model = await PaycheckFixtures.loaded(ScriptedPaychecksService())
        model.beginReceipt(model.snapshot!.profiles[0], slotAnchor: PaycheckFixtures.date("2026-10-02"), origin: .home)
        #expect(model.receiptOrigin == .home)
        #expect(model.isSheetPresented)
        #expect(model.receipt?.draft.slotAnchor == PaycheckFixtures.date("2026-10-02"))
        #expect(model.receipt?.draft.date == PaycheckFixtures.date("2026-10-04"))
        #expect(!model.targetUnavailable)
    }

    @Test func aPayDateThatIsNotOfferedOpensWithDefaultsAndANote() async {
        let model = await PaycheckFixtures.loaded(ScriptedPaychecksService())
        model.beginReceipt(model.snapshot!.profiles[0], slotAnchor: PaycheckFixtures.date("2026-09-18"), origin: .home)
        #expect(model.targetUnavailable)
        #expect(model.receipt?.draft.date == PaycheckFixtures.date("2026-10-14"))
        #expect(model.receipt?.draft.slotAnchor == PaycheckFixtures.date("2026-10-16"))
    }

    @Test func theExistingCallKeepsPaychecksOriginAndNoNote() async {
        let model = await PaycheckFixtures.loaded(ScriptedPaychecksService())
        model.beginReceipt(model.snapshot!.profiles[0])
        #expect(model.receiptOrigin == .paychecks)
        #expect(!model.targetUnavailable)
    }

    @Test func guardsRefuseAnotherFormAndOtherWrites() async {
        let model = await PaycheckFixtures.loaded(ScriptedPaychecksService())
        let profile = model.snapshot!.profiles[0]
        model.beginReceipt(profile, slotAnchor: PaycheckFixtures.date("2026-10-16"), origin: .home)
        model.beginReceipt(profile, slotAnchor: PaycheckFixtures.date("2026-10-02"), origin: .paychecks)
        #expect(model.receiptOrigin == .home)
        let busy = await PaycheckFixtures.loaded(ScriptedPaychecksService(), other: { true })
        busy.beginReceipt(busy.snapshot!.profiles[0], slotAnchor: PaycheckFixtures.date("2026-10-16"), origin: .home)
        #expect(busy.receipt == nil)
    }

    @Test func linkingFromHomeRecordsAndRaisesTheNoticeForHome() async {
        let service = ScriptedPaychecksService()
        let model = await PaycheckFixtures.loaded(service)
        model.beginReceipt(model.snapshot!.profiles[0], slotAnchor: PaycheckFixtures.date("2026-10-16"), origin: .home)
        model.submitReceipt()
        await model.settled()
        #expect(await waitUntil { await MainActor.run { model.notice == .receiptRecorded } })
        #expect(model.receiptOrigin == .home)
        #expect(!model.isSheetPresented)
        #expect(service.writes.count == 1)
    }

    @Test func aLaterNonReceiptWriteResetsTheOrigin() async {
        let model = await PaycheckFixtures.loaded(ScriptedPaychecksService())
        let profile = model.snapshot!.profiles[0]
        model.beginReceipt(profile, slotAnchor: PaycheckFixtures.date("2026-10-16"), origin: .home)
        model.cancelReceipt()
        model.perform(.pause, on: profile)
        await model.settled()
        #expect(model.receiptOrigin == .paychecks)
    }
}
