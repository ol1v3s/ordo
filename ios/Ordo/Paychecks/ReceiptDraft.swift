import Foundation

enum ReceiptField: Int, Comparable, Sendable {
    case description, amount, date
    static func < (a: ReceiptField, b: ReceiptField) -> Bool { a.rawValue < b.rawValue }
}

enum ReceiptWarning: Equatable, Sendable {
    case dateOutsideWindow, amountNeedsReview, expectedAmountNeedsReview
    case differsFromFixed, expectedRangeNeedsReview, outsideRange
}

enum ReceiptSlotPicker {
    /// Today clamped into the slot's expected range, so the picker lands on that slot.
    static func clampedDate(_ slot: PaycheckSlot, today: CalendarDate) -> CalendarDate {
        if today < slot.earliest { return slot.earliest }
        if today > slot.latest { return slot.latest }
        return today
    }

    /// The offered slot with this anchor, only when the picker agrees with the clamped date.
    static func target(_ slots: [PaycheckSlot], anchor: CalendarDate, today: CalendarDate) -> PaycheckSlot? {
        guard let slot = slots.first(where: { $0.anchor == anchor }) else { return nil }
        return pick(slots, for: clampedDate(slot, today: today))?.anchor == anchor ? slot : nil
    }

    /// The offered slot a deposit belongs to: the one whose expected range contains the date, else
    /// the nearest anchor (a tie picks the earlier one). No slots gives nil.
    static func pick(_ slots: [PaycheckSlot], for date: CalendarDate) -> PaycheckSlot? {
        if let inRange = slots.first(where: { $0.earliest <= date && date <= $0.latest }) { return inRange }
        return slots.min { lhs, rhs in
            let left = abs(date.days(since: lhs.anchor)), right = abs(date.days(since: rhs.anchor))
            return left != right ? left < right : lhs.anchor < rhs.anchor
        }
    }
}

/// The "Link a deposit" form: which slot, and a new deposit or a saved one.
struct ReceiptDraft: Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    enum Source: Equatable, Sendable { case new, existing }

    var slotAnchor: CalendarDate?
    var source: Source = .new
    var descriptionText: String
    var amountText: String
    var date: CalendarDate
    var existingInflowId: Int?
    var search = ""

    var description: String { "ReceiptDraft(redacted)" }
    var debugDescription: String { description }

    /// Defaults: the schedule's name, its exact fixed amount (never a needs-review amount), the
    /// device's today and the slot that today belongs to.
    /// With `slotAnchor` (from Home), an offered pay date sets the date to today clamped into that
    /// slot's range; a pay date that is not offered falls back to the defaults.
    static func initial(for profile: PaycheckProfile, today: CalendarDate, slotAnchor: CalendarDate? = nil) -> ReceiptDraft {
        var amount = ""
        if case .fixed(.exact(let money)) = profile.amount { amount = money.text }
        var date = today
        if let slotAnchor, let target = ReceiptSlotPicker.target(profile.slots, anchor: slotAnchor, today: today) {
            date = ReceiptSlotPicker.clampedDate(target, today: today)
        }
        return ReceiptDraft(slotAnchor: ReceiptSlotPicker.pick(profile.slots, for: date)?.anchor, descriptionText: profile.name,
                            amountText: amount, date: date)
    }
}

enum ReceiptValidation {
    struct Failure: Error, Equatable { let fields: Set<ReceiptField>; var first: ReceiptField? { fields.min() } }

    /// Same rules as Add deposit: a trimmed description of 1 to 500 UTF-16 units and an exact
    /// positive amount of at most two decimals.
    static func validateNew(_ draft: ReceiptDraft, language: AppLanguage, deviceLocale: Locale)
        -> Result<(description: String, amount: Money), Failure> {
        var invalid = Set<ReceiptField>()
        let text = CaptureValidation.normalizeDescription(draft.descriptionText)
        if !(1...CaptureValidation.maximumDescriptionUnits).contains(text.utf16.count) { invalid.insert(.description) }
        let money = AmountInput.parse(draft.amountText, language: language, deviceLocale: deviceLocale)
        if money == nil { invalid.insert(.amount) }
        guard invalid.isEmpty, let money else { return .failure(Failure(fields: invalid)) }
        return .success((text, money))
    }

    /// Advisory only, never blocking. `amount` is nil when nothing was entered. Exact cents and
    /// calendar-date comparisons.
    static func warnings(profile: PaycheckProfile, slot: PaycheckSlot?, amount: PaycheckMoney?,
                         date: CalendarDate?) -> [ReceiptWarning] {
        guard let slot else { return [] }
        var result: [ReceiptWarning] = []
        if let date, date < slot.earliest || date > slot.latest { result.append(.dateOutsideWindow) }
        guard let amount else { return result }
        guard let observed = amount.money else { return result + [.amountNeedsReview] }
        switch profile.amount {
        case .fixed(let expected):
            if let expected = expected.money {
                if expected.cents != observed.cents { result.append(.differsFromFixed) }
            } else {
                result.append(.expectedAmountNeedsReview)
            }
        case .range(let minimum, let maximum):
            if let low = minimum.money, let high = maximum.money {
                if observed.cents < low.cents || observed.cents > high.cents { result.append(.outsideRange) }
            } else {
                result.append(.expectedRangeNeedsReview)
            }
        case .unavailable:
            result.append(.expectedRangeNeedsReview)
        }
        return result
    }
}

enum LinkableDeposits {
    /// Saved deposits that no schedule has claimed (any lifecycle, any evidence kind), in server
    /// order, filtered by a case-insensitive "contains" on the trimmed search text.
    static func list(deposits: [SavedDeposit], snapshot: PaychecksSnapshot, search: String) -> [SavedDeposit] {
        let claimed = snapshot.claimedInflowIds
        let needle = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return deposits.filter { deposit in
            !claimed.contains(deposit.id) && (needle.isEmpty || deposit.text.lowercased().contains(needle))
        }
    }
}
