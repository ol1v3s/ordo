import Foundation
import Observation

/// Candidate expenses for one due slot (`GET /api/commitments/{id}/payment-candidates`).
struct PaymentCandidate: Equatable, Sendable, Identifiable {
    let expenseId: Int
    let date: CalendarDate
    let amount: Money
    let description: String
    let category: String?
    /// False when the amount is outside what the recurring expense expects: a warning, never a block.
    let isAmountExpected: Bool
    var id: Int { expenseId }
}

enum PaymentCandidatesValidation {
    /// Strict: any malformed field fails the whole read.
    static func parse(_ data: Data) -> [PaymentCandidate]? {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let list = root["candidates"] as? [[String: Any]] else { return nil }
        var result: [PaymentCandidate] = []
        for item in list {
            guard let id = item["expenseId"] as? Int, let dateText = item["date"] as? String, let date = CalendarDate(dateText),
                  let amountText = item["amount"] as? String, let amount = Money.parse(amountText, allowZero: true),
                  let description = item["description"] as? String, let expected = item["isAmountExpected"] as? Bool
            else { return nil }
            result.append(PaymentCandidate(expenseId: id, date: date, amount: amount, description: description,
                                           category: item["category"] as? String, isAmountExpected: expected))
        }
        return result
    }

    static func linkBody(expenseId: Int, slotAnchor: CalendarDate) -> Data {
        Data("{\"expenseId\":\(expenseId),\"slotAnchor\":\"\(slotAnchor.isoString)\"}".utf8)
    }
}

/// Reads candidates and sends the link or unlink. Throws `APIError` for refusals and unknown outcomes.
protocol CommitmentPaymentService: Sendable {
    func candidates(commitmentId: String, slotAnchor: CalendarDate) async throws -> Data
    func link(commitmentId: String, body: Data) async throws
    func unlink(commitmentId: String, expenseId: Int) async throws
}

/// Link an existing expense as the payment of a due recurring expense, from Home.
///
/// A link is idempotent on the server (a repeat answers `200 alreadyLinked`), so Retry sends the
/// same frozen bytes. Check reads Home again: when the due row is gone the link landed.
@MainActor @Observable
final class LinkCommitmentPaymentViewModel {
    enum Phase: Equatable { case idle, loading, ready, loadFailed, submitting, uncertain, checking }
    enum Notice: Equatable {
        case linked
        case removed
        case error(String?)
    }

    struct Target: Equatable {
        let commitmentId: String
        let name: String
        let slotAnchor: CalendarDate
    }

    private(set) var phase: Phase = .idle
    private(set) var target: Target?
    private(set) var candidates: [PaymentCandidate] = []
    var selectedExpenseId: Int?
    /// Definitive refusal of the last link attempt (`nil` code: generic copy).
    private(set) var errorCode: String?
    private(set) var hasError = false
    private(set) var checkFoundNothing = false
    private(set) var isSheetPresented = false
    private(set) var notice: Notice?
    private(set) var isUndoing = false
    private var linked: (commitmentId: String, expenseId: Int)?
    private var frozen: (commitmentId: String, body: Data)?
    private var generation = 0

    @ObservationIgnored private let service: CommitmentPaymentService
    /// Reads Home (and the dependent lists) again; returns the due state afterwards, nil when unreadable.
    @ObservationIgnored private let readDue: @MainActor () async -> CommitmentDueState?
    /// Another form, sheet or write is open elsewhere in the app.
    @ObservationIgnored var isOtherBusy: @MainActor () -> Bool

    init(service: CommitmentPaymentService,
         readDue: @escaping @MainActor () async -> CommitmentDueState? = { nil },
         isOtherBusy: @escaping @MainActor () -> Bool = { false }) {
        self.service = service
        self.readDue = readDue
        self.isOtherBusy = isOtherBusy
    }

    /// A request is on its way or its outcome is unknown: one write at a time across the app.
    var isWriting: Bool { phase == .submitting || phase == .uncertain || phase == .checking || isUndoing }
    var canBegin: Bool { phase == .idle && !isUndoing && !isOtherBusy() }
    var canSubmit: Bool { phase == .ready && selectedExpenseId != nil && !isOtherBusy() }
    var canRetry: Bool { phase == .uncertain && !isOtherBusy() }
    var canCheck: Bool { phase == .uncertain }
    var selectedCandidate: PaymentCandidate? { candidates.first { $0.expenseId == selectedExpenseId } }
    var canUndo: Bool { linked != nil && !isUndoing && !isOtherBusy() }
    /// Home shows Retry / Check when the sheet was closed on an unknown outcome.
    var showsStatusOnHome: Bool { !isSheetPresented && (phase == .uncertain || phase == .checking) }

    // MARK: Opening

    func begin(_ item: CommitmentDueItem) async {
        guard canBegin else { return }
        generation += 1
        let started = generation
        target = Target(commitmentId: item.commitmentId, name: item.name, slotAnchor: item.slotAnchor)
        candidates = []
        selectedExpenseId = nil
        errorCode = nil
        hasError = false
        checkFoundNothing = false
        notice = nil
        linked = nil
        phase = .loading
        isSheetPresented = true
        await loadCandidates(generation: started)
    }

    func reload() async {
        guard phase == .loadFailed || phase == .ready, target != nil else { return }
        generation += 1
        phase = .loading
        await loadCandidates(generation: generation)
    }

    private func loadCandidates(generation started: Int) async {
        guard let target else { return }
        let service = self.service
        let data: Data?
        do { data = try await service.candidates(commitmentId: target.commitmentId, slotAnchor: target.slotAnchor) } catch { data = nil }
        guard started == generation, phase == .loading else { return }
        guard let data, let parsed = PaymentCandidatesValidation.parse(data) else {
            phase = .loadFailed
            return
        }
        candidates = parsed
        if let selected = selectedExpenseId, !parsed.contains(where: { $0.expenseId == selected }) { selectedExpenseId = nil }
        phase = .ready
    }

    func select(_ id: Int) {
        guard phase == .ready, candidates.contains(where: { $0.expenseId == id }) else { return }
        selectedExpenseId = id
        hasError = false
        errorCode = nil
    }

    /// Closing is refused while a request is in flight. An unknown outcome stays on Home.
    func close() {
        switch phase {
        case .submitting, .checking: return
        case .uncertain: isSheetPresented = false
        default: reset()
        }
    }

    func sheetDismissed() { close() }

    private func reset() {
        generation += 1
        phase = .idle
        isSheetPresented = false
        target = nil
        candidates = []
        selectedExpenseId = nil
        frozen = nil
        hasError = false
        errorCode = nil
        checkFoundNothing = false
    }

    // MARK: Writing

    /// Synchronous up to the send, so a second tap is refused.
    func submit() async {
        guard canSubmit, let target, let id = selectedExpenseId else { return }
        frozen = (target.commitmentId, PaymentCandidatesValidation.linkBody(expenseId: id, slotAnchor: target.slotAnchor))
        hasError = false
        errorCode = nil
        checkFoundNothing = false
        await send()
    }

    func retry() async {
        guard canRetry, frozen != nil else { return }
        checkFoundNothing = false
        await send()
    }

    private func send() async {
        guard let frozen, let id = selectedExpenseId else { return }
        phase = .submitting
        let service = self.service
        let outcome: Result<Void, Error>
        do { try await service.link(commitmentId: frozen.commitmentId, body: frozen.body); outcome = .success(()) } catch { outcome = .failure(error) }
        switch outcome {
        case .success:
            await finishLinked(commitmentId: frozen.commitmentId, expenseId: id)
        case .failure(let error):
            switch Self.classify(error) {
            case .refused(let code):
                phase = .ready
                hasError = true
                errorCode = code
                self.frozen = nil
            case .uncertain:
                phase = .uncertain
            }
        }
    }

    enum Classified: Equatable { case refused(String?), uncertain }

    nonisolated static func classify(_ error: Error) -> Classified {
        switch error as? APIError {
        case .commitmentRejected(let code)?, .commitmentConflict(let code)?: return .refused(code)
        case .commitmentNotFound?: return .refused("commitment_not_found")
        default: return .uncertain
        }
    }

    private func finishLinked(commitmentId: String, expenseId: Int) async {
        linked = (commitmentId, expenseId)
        reset()
        notice = .linked
        _ = await readDue()
    }

    /// Reads Home: the due row gone means the link landed; otherwise back to the list.
    func check() async {
        guard canCheck, let target, let id = selectedExpenseId else { return }
        phase = .checking
        let due = await readDue()
        guard case .available(let items)? = due else {
            phase = .uncertain
            return
        }
        if items.contains(where: { $0.commitmentId == target.commitmentId && $0.slotAnchor == target.slotAnchor }) {
            frozen = nil
            checkFoundNothing = true
            phase = .loading
            generation += 1
            isSheetPresented = true
            await loadCandidates(generation: generation)
        } else {
            linked = (target.commitmentId, id)
            reset()
            notice = .linked
        }
    }

    // MARK: Undo

    func dismissNotice() {
        guard !isUndoing else { return }
        notice = nil
        linked = nil
    }

    func undo() async {
        guard canUndo, let linked else { return }
        isUndoing = true
        let service = self.service
        do {
            try await service.unlink(commitmentId: linked.commitmentId, expenseId: linked.expenseId)
            self.linked = nil
            isUndoing = false
            notice = .removed
            _ = await readDue()
        } catch {
            isUndoing = false
            switch Self.classify(error) {
            case .refused(let code): notice = .error(code); self.linked = nil
            case .uncertain: notice = .error(nil)
            }
        }
    }

    func signOutReset() {
        reset()
        notice = nil
        linked = nil
        isUndoing = false
    }
}

extension LinkCommitmentPaymentViewModel {
    /// Copy for a refusal code; unknown codes use the generic line.
    static func errorKey(_ code: String?) -> L10nKey {
        switch code {
        case "payment_slot_unavailable": .homeLinkPaymentErrorsSlotUnavailable
        case "payment_expense_unavailable": .homeLinkPaymentErrorsExpenseUnavailable
        case "payment_conflict": .homeLinkPaymentErrorsConflict
        case "commitment_not_active": .homeLinkPaymentErrorsNotActive
        case "commitment_not_found": .homeLinkPaymentErrorsNotFound
        case "payment_request_invalid", "payment_date_invalid": .homeLinkPaymentErrorsInvalid
        case "payment_link_protected": .homeLinkPaymentErrorsProtected
        default: .homeLinkPaymentErrorsFailed
        }
    }

    static func noticeKey(_ notice: Notice) -> L10nKey {
        switch notice {
        case .linked: .homeLinkPaymentLinked
        case .removed: .homeLinkPaymentRemoved
        case .error(let code): errorKey(code)
        }
    }
}
