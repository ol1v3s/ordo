import Foundation
import Testing
@testable import Ordo

/// Link a transaction from a due recurring expense on Home (#368): decoding, view model, guards, Undo, copy.
final class StubPaymentService: CommitmentPaymentService, @unchecked Sendable {
    var candidatesResult: Result<Data, Error> = .success(HomeCommitmentLinkTests.candidatesJSON())
    var linkResults: [Result<Void, Error>] = [.success(())]
    var unlinkResult: Result<Void, Error> = .success(())
    private(set) var linkBodies: [Data] = []
    private(set) var unlinked: [(String, Int)] = []

    func candidates(commitmentId: String, slotAnchor: CalendarDate) async throws -> Data { try candidatesResult.get() }
    func link(commitmentId: String, body: Data) async throws {
        linkBodies.append(body)
        let result = linkResults.count > 1 ? linkResults.removeFirst() : linkResults[0]
        try result.get()
    }
    func unlink(commitmentId: String, expenseId: Int) async throws {
        unlinked.append((commitmentId, expenseId))
        try unlinkResult.get()
    }
}

@MainActor @Suite struct HomeCommitmentLinkTests {
    nonisolated static func candidatesJSON(_ overrides: [String: Any]? = nil) -> Data {
        var first: [String: Any] = ["expenseId": 7, "date": "2026-10-15", "amount": "1200.00", "description": "Landlord",
                                    "category": "bills", "source": "manual", "daysFromAnchor": 0, "isAmountExpected": true]
        for (k, v) in overrides ?? [:] { first[k] = v }
        let second: [String: Any] = ["expenseId": 8, "date": "2026-10-16", "amount": "90.00", "description": "Other",
                                     "category": NSNull(), "source": "import", "daysFromAnchor": 1, "isAmountExpected": false]
        let root: [String: Any] = ["commitmentId": HomeCommitmentDueTests.commitmentId, "slotAnchor": "2026-10-15",
                                   "windowStart": "2026-10-15", "windowEnd": "2026-10-16", "candidates": [first, second]]
        return try! JSONSerialization.data(withJSONObject: root)
    }

    final class Box { var due: CommitmentDueState? = .available([]) }

    func make(_ service: StubPaymentService, busy: Bool = false, box: Box = Box()) -> LinkCommitmentPaymentViewModel {
        let model = LinkCommitmentPaymentViewModel(service: service, readDue: { box.due }, isOtherBusy: { busy })
        return model
    }

    func item() throws -> CommitmentDueItem { try HomeCommitmentDueTests.item() }

    // MARK: Decoding

    @Test func decodesCandidates() throws {
        let list = try #require(PaymentCandidatesValidation.parse(Self.candidatesJSON()))
        #expect(list.count == 2)
        #expect(list[0].expenseId == 7 && list[0].amount.text == "1200.00" && list[0].isAmountExpected)
        #expect(list[0].date.isoString == "2026-10-15")
        #expect(list[1].category == nil && !list[1].isAmountExpected)
    }

    @Test func malformedCandidatesFail() {
        #expect(PaymentCandidatesValidation.parse(Self.candidatesJSON(["amount": "12"])) == nil)
        #expect(PaymentCandidatesValidation.parse(Self.candidatesJSON(["date": "nope"])) == nil)
        #expect(PaymentCandidatesValidation.parse(Self.candidatesJSON(["isAmountExpected": "yes"])) == nil)
        #expect(PaymentCandidatesValidation.parse(Data("[]".utf8)) == nil)
    }

    @Test func linkBodyIsExact() {
        let date = CalendarDate("2026-10-15")!
        #expect(String(decoding: PaymentCandidatesValidation.linkBody(expenseId: 7, slotAnchor: date), as: UTF8.self)
                == "{\"expenseId\":7,\"slotAnchor\":\"2026-10-15\"}")
    }

    // MARK: States

    @Test func loadsCandidatesAndWarnsOnUnexpectedAmount() async throws {
        let model = make(StubPaymentService())
        await model.begin(try item())
        #expect(model.phase == .ready && model.isSheetPresented && model.candidates.count == 2)
        model.select(7)
        #expect(model.selectedCandidate?.isAmountExpected == true)
        model.select(8)
        #expect(model.selectedCandidate?.isAmountExpected == false)
        model.select(99)
        #expect(model.selectedExpenseId == 8)
    }

    @Test func malformedOrFailedReadIsLoadFailed() async throws {
        let service = StubPaymentService()
        service.candidatesResult = .failure(APIError.server(500))
        let model = make(service)
        await model.begin(try item())
        #expect(model.phase == .loadFailed)
        service.candidatesResult = .success(Data("{}".utf8))
        await model.reload()
        #expect(model.phase == .loadFailed)
        service.candidatesResult = .success(Self.candidatesJSON())
        await model.reload()
        #expect(model.phase == .ready)
    }

    @Test func submitNeedsASelection() async throws {
        let service = StubPaymentService()
        let model = make(service)
        await model.begin(try item())
        #expect(!model.canSubmit)
        await model.submit()
        #expect(service.linkBodies.isEmpty)
    }

    @Test func successClosesTheSheetAndShowsLinked() async throws {
        let service = StubPaymentService()
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        #expect(service.linkBodies.count == 1)
        #expect(String(decoding: service.linkBodies[0], as: UTF8.self).contains("\"expenseId\":7"))
        #expect(model.phase == .idle && !model.isSheetPresented && model.notice == .linked && model.canUndo)
    }

    @Test(arguments: [
        ("payment_slot_unavailable", L10nKey.homeLinkPaymentErrorsSlotUnavailable),
        ("payment_expense_unavailable", .homeLinkPaymentErrorsExpenseUnavailable),
        ("payment_conflict", .homeLinkPaymentErrorsConflict),
        ("commitment_not_active", .homeLinkPaymentErrorsNotActive),
        ("commitment_not_found", .homeLinkPaymentErrorsNotFound),
        ("payment_request_invalid", .homeLinkPaymentErrorsInvalid),
        ("payment_date_invalid", .homeLinkPaymentErrorsInvalid),
        ("payment_link_protected", .homeLinkPaymentErrorsProtected),
        ("something_else", .homeLinkPaymentErrorsFailed),
    ]) func refusalCodesMapToCopy(code: String, key: L10nKey) async throws {
        #expect(LinkCommitmentPaymentViewModel.errorKey(code) == key)
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.commitmentConflict(code))]
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        #expect(model.phase == .ready && model.hasError && model.errorCode == code && model.notice == nil)
    }

    @Test func notFoundAndGenericRefusals() async throws {
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.commitmentNotFound)]
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        #expect(model.errorCode == "commitment_not_found")
        service.linkResults = [.failure(APIError.commitmentRejected(nil))]
        await model.submit()
        #expect(model.hasError && LinkCommitmentPaymentViewModel.errorKey(model.errorCode) == .homeLinkPaymentErrorsFailed)
    }

    @Test func unknownOutcomeRetriesTheSameBytes() async throws {
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.server(500)), .success(())]
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        #expect(model.phase == .uncertain && model.isWriting && model.canRetry && model.canCheck)
        await model.retry()
        #expect(service.linkBodies.count == 2 && service.linkBodies[0] == service.linkBodies[1])
        #expect(model.notice == .linked && model.phase == .idle)
    }

    @Test func offlineIsUnknown() async throws {
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.offline)]
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        #expect(model.phase == .uncertain)
        model.close()
        #expect(!model.isSheetPresented && model.showsStatusOnHome && model.isWriting)
    }

    @Test func checkFindsTheLinkWhenTheRowIsGone() async throws {
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.server(503))]
        let box = Box()
        let model = make(service, box: box)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        box.due = .available([])
        await model.check()
        #expect(model.notice == .linked && model.phase == .idle)
    }

    @Test func checkWithTheRowStillDueReturnsToTheList() async throws {
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.server(503))]
        let box = Box()
        box.due = .available([try item()])
        let model = make(service, box: box)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        await model.check()
        #expect(model.phase == .ready && model.checkFoundNothing && model.notice == nil)
    }

    @Test func checkStaysUnknownWhenHomeIsUnreadable() async throws {
        let service = StubPaymentService()
        service.linkResults = [.failure(APIError.server(503))]
        let box = Box()
        box.due = nil
        let model = make(service, box: box)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        await model.check()
        #expect(model.phase == .uncertain)
    }

    // MARK: Guards

    @Test func otherBusyBlocksOpeningAndSubmitting() async throws {
        let busy = make(StubPaymentService(), busy: true)
        await busy.begin(try item())
        #expect(busy.phase == .idle && !busy.isSheetPresented)

        let model = make(StubPaymentService())
        await model.begin(try item())
        model.select(7)
        model.isOtherBusy = { true }
        #expect(!model.canSubmit)
        await model.submit()
        #expect(model.phase == .ready)
    }

    @Test func secondOpenWhileOpenIsIgnored() async throws {
        let model = make(StubPaymentService())
        await model.begin(try item())
        #expect(!model.canBegin)
    }

    // MARK: Undo

    @Test func undoRemovesTheLink() async throws {
        let service = StubPaymentService()
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        await model.undo()
        #expect(service.unlinked.count == 1 && service.unlinked[0].1 == 7)
        #expect(model.notice == .removed && !model.canUndo)
    }

    @Test func undoFailureShowsAnError() async throws {
        let service = StubPaymentService()
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        service.unlinkResult = .failure(APIError.commitmentConflict("payment_link_protected"))
        await model.undo()
        #expect(model.notice == .error("payment_link_protected") && !model.canUndo)
    }

    @Test func undoUnknownKeepsUndoAvailable() async throws {
        let service = StubPaymentService()
        let model = make(service)
        await model.begin(try item())
        model.select(7)
        await model.submit()
        service.unlinkResult = .failure(APIError.server(500))
        await model.undo()
        #expect(model.notice == .error(nil) && model.canUndo)
    }

    @Test func signOutClearsEverything() async throws {
        let model = make(StubPaymentService())
        await model.begin(try item())
        model.signOutReset()
        #expect(model.phase == .idle && model.target == nil && model.notice == nil && !model.isSheetPresented)
    }

    // MARK: Copy

    @Test(arguments: AppLanguage.allCases)
    func keysExistInEveryLanguage(language: AppLanguage) {
        let l10n = L10n(language: language)
        let keys = L10nKey.allCases.filter { $0.rawValue.hasPrefix("home.linkPayment.") }
        #expect(keys.count == 28)
        for key in keys { #expect(l10n.hasTranslation(key), "\(key.rawValue) \(language.rawValue)") }
        #expect(l10n.string(.homeLinkPaymentFor, "Rent").contains("Rent"))
        #expect(l10n.string(.homeLinkPaymentIntro, "Rent", "Oct 15").contains("Oct 15"))
        #expect(L10n(language: .es).string(.homeLinkPaymentUndo) != L10n(language: .en).string(.homeLinkPaymentUndo))
    }

    @Test func noticeKeys() {
        #expect(LinkCommitmentPaymentViewModel.noticeKey(.linked) == .homeLinkPaymentLinked)
        #expect(LinkCommitmentPaymentViewModel.noticeKey(.removed) == .homeLinkPaymentRemoved)
        #expect(LinkCommitmentPaymentViewModel.noticeKey(.error(nil)) == .homeLinkPaymentErrorsFailed)
    }
}
