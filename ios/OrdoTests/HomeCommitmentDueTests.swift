import Foundation
import Testing
@testable import Ordo

/// Due recurring expenses on Home (#365): decoding, row order and the prefilled Add expense form.
@Suite struct HomeCommitmentDueTests {
    static let commitmentId = "c375a2a2-3f95-43b0-985e-a9360237b0b7"

    static func dueItem(_ overrides: [String: Any] = [:]) -> [String: Any] {
        var item: [String: Any] = [
            "kind": "commitment_due", "commitmentId": commitmentId, "commitmentName": "Rent",
            "cadence": "monthly", "slotAnchor": "2026-10-15", "windowStart": "2026-10-15", "windowEnd": "2026-10-16",
            "isLate": true, "prefillDate": "2026-10-17", "prefillDescription": "rent payment", "prefillCategory": "bills",
            "expectedAmount": "1200.00", "expectedMinimumAmount": NSNull(), "expectedMaximumAmount": NSNull(),
        ]
        for (key, value) in overrides { item[key] = value }
        return item
    }

    static func snapshot(items: [[String: Any]]?, evaluatedOn: String = "2026-10-17") throws -> HomeSnapshot {
        var root = try JSONSerialization.jsonObject(with: Fixtures.data("home-available-empty")) as! [String: Any]
        let availability: [String: Any] = items == nil
            ? ["state": "unavailable", "reasonCode": "source_unavailable"]
            : ["state": "available", "reasonCode": NSNull()]
        var section: [String: Any] = ["availability": availability, "evaluatedOn": evaluatedOn]
        if let items { section["items"] = items } else { section["items"] = NSNull() }
        root["commitmentDueAttention"] = section
        return try HomeValidation.parse(JSONSerialization.data(withJSONObject: root))
    }

    static func item(_ overrides: [String: Any] = [:]) throws -> CommitmentDueItem {
        guard case .available(let items) = try snapshot(items: [dueItem(overrides)]).commitmentDue, let first = items.first else {
            throw CocoaError(.coderInvalidValue)
        }
        return first
    }

    @Test func decodesAnAvailableItem() throws {
        let item = try Self.item()
        #expect(item.name == "Rent")
        #expect(item.isLate)
        #expect(item.prefillDate.isoString == "2026-10-17")
        #expect(item.amount == .fixed(Money.parse("1200.00")!))
    }

    @Test func absentUnavailableAndMalformedSections() throws {
        #expect(try Fixtures.snapshot("home-available-empty").commitmentDue == .absent)
        #expect(try Self.snapshot(items: nil).commitmentDue == .unavailable)
        #expect(try Self.snapshot(items: [Self.dueItem(["prefillDate": "2026-10-16"])]).commitmentDue == .unavailable)
        #expect(try Self.snapshot(items: [Self.dueItem(["isLate": false])]).commitmentDue == .unavailable)
        #expect(try Self.snapshot(items: [Self.dueItem(["expectedMinimumAmount": "1.00"])]).commitmentDue == .unavailable)
        #expect(try Self.snapshot(items: [Self.dueItem()], evaluatedOn: "2026-10-16").commitmentDue == .unavailable)
        let three = ["a", "b", "c"].map { Self.dueItem(["commitmentId": "\($0)375a2a2-3f95-43b0-985e-a9360237b0b7"]) }
        #expect(try Self.snapshot(items: three).commitmentDue == .unavailable)
    }

    @Test func unknownKindsAreSkippedAndRangesDecode() throws {
        let range = Self.dueItem(["expectedAmount": NSNull(), "expectedMinimumAmount": "20.00", "expectedMaximumAmount": "30.50"])
        guard case .available(let items) = try Self.snapshot(items: [["kind": "future_kind"], range]).commitmentDue else {
            Issue.record("due"); return
        }
        #expect(items.count == 1)
        #expect(items[0].amount == .range(minimum: Money.parse("20.00")!, maximum: Money.parse("30.50")!))
    }

    @Test func rowsOrderPaychecksThenDueThenReviewsAndUnavailableIsPartial() throws {
        let due = try Self.item()
        let review = CommitmentAttentionItem(id: "3f1c2a54-9a7e-4c1d-8b0e-0a1b2c3d4e5f", name: "Plan",
                                             reviews: [ReviewReason(dimension: .amount, state: "proposed_change")])
        let attention = SectionState.available(AttentionContent(commitmentItems: [review], budgetItems: [], isPartial: false))
        let rows = HomePresenter.allRows(attention, .absent, .available([due]))
        #expect(rows == [.commitmentDue(due), .commitment(review)])
        let empty = SectionState.available(AttentionContent(commitmentItems: [], budgetItems: [], isPartial: false))
        #expect(HomePresenter.showsAttention(empty, .absent, .unavailable))
        #expect(HomePresenter.attentionNotice(empty, .absent, .unavailable) == .partial)
        #expect(HomePresenter.attentionNotice(.unavailable, .absent, .available([due])) == .partial)
        #expect(!HomePresenter.showsAttention(empty, .absent, .available([])))
    }

    @Test func rowCopyAndConfirmTitle() throws {
        let presenter = HomePresenter(l10n: L10n(language: .en), currencyCode: "USD")
        let late = try Self.item()
        #expect(presenter.detail(for: .commitmentDue(late)).hasPrefix("Late — was due"))
        #expect(presenter.detail(for: .commitmentDue(late)).hasSuffix("$1,200.00"))
        #expect(presenter.confirmTitle(late) == "Confirm")
        let range = try Self.item(["expectedAmount": NSNull(), "expectedMinimumAmount": "20.00", "expectedMaximumAmount": "30.50"])
        #expect(presenter.confirmTitle(range) == "Record payment")
    }
}

@MainActor @Suite struct HomeCommitmentDueCaptureTests {
    private func model() -> CaptureViewModel {
        CaptureViewModel(service: ScriptedCaptureService([], onSend: { _ in }), store: InMemoryPendingSaveStore(),
                         invalidationMark: UserDefaults(suiteName: "ordo.tests.\(UUID().uuidString)")!,
                         language: .en, deviceLocale: CaptureFixtures.english,
                         now: { CaptureFixtures.fixedNow }, timeZone: CaptureFixtures.utc)
    }

    @Test func prefillsFromTheServerDateNotTheDeviceDate() throws {
        let model = model()
        model.beginCommitmentPayment(try HomeCommitmentDueTests.item())
        #expect(model.phase == .editing && model.isSheetPresented && model.kind == .expense)
        #expect(model.draft.date.isoString == "2026-10-17")
        #expect(model.draft.description == "rent payment")
        #expect(model.draft.amountText == "1200.00")
        #expect(model.draft.category == .bills)
        #expect(!model.prefillEdited)
        model.edit { $0.description = "Rent  payment " }
        #expect(!model.prefillEdited)
        model.edit { $0.date = CalendarDate("2026-10-16")! }
        #expect(model.prefillEdited)
        model.cancelEditing()
        #expect(model.prefill == nil)
    }

    @Test func rangeLeavesTheAmountBlankAndKeepsACustomCategory() throws {
        let model = model()
        model.beginCommitmentPayment(try HomeCommitmentDueTests.item([
            "expectedAmount": NSNull(), "expectedMinimumAmount": "20.00", "expectedMaximumAmount": "30.50",
            "prefillCategory": " Utilities ",
        ]))
        #expect(model.draft.amountText.isEmpty)
        #expect(model.draft.category == .custom)
        #expect(model.draft.customCategory == "Utilities")
        model.cancelEditing()
        model.begin(.expense)
        #expect(model.prefill == nil)
    }
}
