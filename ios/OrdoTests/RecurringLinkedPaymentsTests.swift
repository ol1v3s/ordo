import Foundation
import Testing
@testable import Ordo

private let id = RecurringFixtures.id1

private func linked(_ expenseIds: [Int]) -> RecurringSnapshot {
    RecurringFixtures.snapshot(commitments: [
        RecurringFixtures.commitment(payments: expenseIds.map { RecurringFixtures.evidence($0) })
    ])
}

private func body(payments: String?) -> Data {
    let extra = payments.map { ",\"payments\":\($0)" } ?? ""
    return Data("""
    [{"id":"\(id)","name":"Synthetic Rent","category":"bills","lifecycle":"paused","amountMode":"fixed",
      "expectedAmount":12.34,"evidence":[]\(extra)}]
    """.utf8)
}

@MainActor private final class Count { var value = 0 }

@Suite struct RecurringLinkedPaymentsDecodingTests {
    @Test func readsPaymentsInServerOrder() throws {
        let rows = """
        [{"expenseId":9,"date":"2026-10-02","amount":"12.34","description":"CARD 9","category":"food","source":"manual","slotAnchor":"2026-10-01"},
         {"expenseId":4,"date":"2026-09-02","amount":"10.00","description":"CARD 4","category":"bills","source":"manual","slotAnchor":"2026-09-01"}]
        """
        let commitment = try #require(try CommitmentsValidation.parseCommitments(body(payments: rows)).first)
        #expect(commitment.payments.map(\.expenseId) == [9, 4])
        #expect(commitment.payments.first?.date == CalendarDate("2026-10-02"))
        #expect(commitment.payments.first?.amount == RecurringFixtures.money("12.34"))
        #expect(commitment.payments.first?.text == "CARD 9")
        #expect(commitment.evidence.isEmpty)
    }

    @Test func aResponseWithoutPaymentsHasNone() throws {
        #expect(try CommitmentsValidation.parseCommitments(body(payments: nil)).first?.payments == [])
        #expect(try CommitmentsValidation.parseCommitments(body(payments: "[]")).first?.payments == [])
    }

    @Test func unusablePaymentsMakeTheResponseMalformed() {
        for payments in ["{}", #"[{"expenseId":0}]"#] {
            #expect(throws: CommitmentsValidation.ParseError.malformed) {
                try CommitmentsValidation.parseCommitments(body(payments: payments))
            }
        }
    }
}

@MainActor @Suite struct RecurringUnlinkTests {
    @Test func asksFirstAndCancelSendsNothing() async {
        let service = ScriptedRecurringService(loads: [{ linked([7]) }])
        let model = await RecurringFixtures.loaded(service)
        model.requestUnlink(expenseId: 7, from: id)
        #expect(model.unlinkTarget == .init(commitmentId: id, expenseId: 7))
        model.cancelUnlink()
        #expect(model.unlinkTarget == nil && service.writes.isEmpty)
    }

    @Test func confirmingUnlinksAndReadsTheListsAndHomeAgain() async throws {
        let service = ScriptedRecurringService(loads: [{ linked([7, 3]) }, { linked([3]) }])
        let home = Count()
        let model = await RecurringFixtures.loaded(service, refreshOthers: { home.value += 1 })
        model.requestUnlink(expenseId: 7, from: id)
        model.confirmUnlink(try #require(model.unlinkTarget))
        await model.settled()
        #expect(service.writes.map(\.operation) == [.unlinkPayment(id: id, expenseId: 7)])
        #expect(model.notice == .paymentUnlinked && model.writePhase == .idle)
        #expect(model.commitment(id: id)?.payments.map(\.expenseId) == [3])
        #expect(service.loadCount == 2 && service.changeLoadCount == 2 && home.value == 1)
    }

    @Test func aPaymentThatIsNotListedCannotBeUnlinked() async {
        let service = ScriptedRecurringService(loads: [{ linked([7]) }])
        let model = await RecurringFixtures.loaded(service)
        model.requestUnlink(expenseId: 8, from: id)
        model.confirmUnlink(.init(commitmentId: id, expenseId: 8))
        #expect(model.unlinkTarget == nil && service.writes.isEmpty)
    }

    @Test func theConfirmationClosesWhenThePaymentIsGone() async {
        let service = ScriptedRecurringService(loads: [{ linked([7]) }, { linked([]) }])
        let model = await RecurringFixtures.loaded(service)
        model.requestUnlink(expenseId: 7, from: id)
        await model.refresh()
        #expect(model.unlinkTarget == nil)
    }

    @Test func aRefusalStaysVisibleAndKeepsThePayment() async {
        let service = ScriptedRecurringService(loads: [{ linked([7]) }],
                                               performs: [{ _ in throw APIError.commitmentConflict("payment_link_protected") }])
        let model = await RecurringFixtures.loaded(service)
        model.confirmUnlink(.init(commitmentId: id, expenseId: 7))
        await model.settled()
        #expect(model.notice == .error("payment_link_protected"))
        #expect(model.commitment(id: id)?.payments.map(\.expenseId) == [7])
    }

    @Test func anUnknownOutcomeRetriesTheSameUnlink() async {
        let service = ScriptedRecurringService(loads: [{ linked([7]) }],
                                               performs: [{ _ in throw APIError.server(500) }, { _ in }])
        let model = await RecurringFixtures.loaded(service)
        model.confirmUnlink(.init(commitmentId: id, expenseId: 7))
        await model.settled()
        #expect(model.writePhase == .uncertain)
        model.retry()
        await model.settled()
        let expected = CommitmentWrite.Operation.unlinkPayment(id: id, expenseId: 7)
        #expect(service.writes.map(\.operation) == [expected, expected])
        #expect(model.notice == .paymentUnlinked)
    }
}

@Suite struct RecurringUnlinkPresentationTests {
    @Test func copyNamesThePaymentAndSaysTheTransactionStays() {
        let en = RecurringPresenter(l10n: L10n(language: .en))
        let es = RecurringPresenter(l10n: L10n(language: .es))
        #expect(en.unlinkLabel(RecurringFixtures.evidence()).hasPrefix("Unlink Synthetic, "))
        #expect(es.unlinkLabel(RecurringFixtures.evidence()).hasPrefix("Desvincular Synthetic, "))
        #expect(en.l10n.string(.commitmentsPaymentsPrompt) == "Unlink this payment? The transaction stays.")
        #expect(es.l10n.string(.commitmentsPaymentsPrompt) == "¿Quitar este vínculo? La transacción se conserva.")
        #expect(RecurringPresenter.noticeKey(.paymentUnlinked) == .commitmentsFeedbackNoticesPaymentUnlinked)
        #expect(RecurringPresenter.noticeTone(.paymentUnlinked) == .success)
    }

    @Test func unlinkingIsADeleteWithoutABody() async throws {
        let transport = StubTransport()
        let api = OrdoAPI(baseURL: URL(string: "http://localhost:5298")!, transport: transport)
        let path = "/api/commitments/\(id)/payments/7"
        transport.route(path) { _ in StubResponse(204, Data()) }
        try await api.unlinkCommitmentPayment(accessToken: "access-1", id: id, expenseId: 7)
        let request = try #require(transport.requests(path).first)
        #expect(request.httpMethod == "DELETE" && request.httpBody == nil)
    }
}
