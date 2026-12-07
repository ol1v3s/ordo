using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using BudgetPlanner.Import;
using BudgetPlanner.Models;

namespace BudgetPlanner.Commitments;

public enum CommitmentChangeState
{
    WithinExpectation,
    IsolatedOutlier,
    PossibleChange,
    ProposedChange,
    NotSeenRecently,
    PossiblyEnded,
    MatchingUnavailable
}

public enum CommitmentMatchingUnavailableReason
{
    InsufficientConfirmationEvidence,
    InconsistentConfirmationIdentity,
    SharedActiveIdentity
}

public sealed record CommitmentChangeObservation(
    Expense Expense,
    DateOnly SlotAnchor,
    int TimingOffsetDays,
    bool IsWithinTimingWindow);

public sealed record CommitmentAmountChangeAssessment(
    CommitmentChangeState State,
    string? Fingerprint,
    CommitmentAmountMode? ProposedMode,
    decimal? ProposedAmount,
    decimal? ProposedMinimumAmount,
    decimal? ProposedMaximumAmount,
    decimal? ObservedMedianAmount,
    IReadOnlyList<CommitmentChangeObservation> Evidence);

public sealed record CommitmentTimingChangeAssessment(
    CommitmentChangeState State,
    string? Fingerprint,
    CommitmentTimingKind? ProposedTimingKind,
    DayOfWeek? ProposedDayOfWeek,
    int? ProposedDay,
    int? ProposedMonth,
    int? ProposedWindowBeforeDays,
    int? ProposedWindowAfterDays,
    IReadOnlyList<CommitmentChangeObservation> Evidence);

public sealed record CommitmentMissingAssessment(
    CommitmentChangeState State,
    string? Fingerprint,
    IReadOnlyList<DateOnly> MissedSlotAnchors);

public sealed record CommitmentChangeDetection(
    Guid CommitmentId,
    string AlgorithmVersion,
    bool IsMatchingAvailable,
    CommitmentMatchingUnavailableReason? UnavailableReason,
    string? NormalizedDescription,
    string? CanonicalCategory,
    IReadOnlyList<CommitmentChangeObservation> Observations,
    CommitmentAmountChangeAssessment Amount,
    CommitmentTimingChangeAssessment Timing,
    CommitmentMissingAssessment Missing);

public sealed record CommitmentDueSlot(
    Commitment Commitment,
    DateOnly SlotAnchor,
    DateOnly WindowStart,
    DateOnly WindowEnd,
    bool IsLate,
    DateOnly PrefillDate,
    string PrefillDescription,
    string PrefillCategory);

// The due slot of one Active commitment plus the rule that decides whether an
// expense date may be linked to it as a RecordedPayment: after the latest
// confirmation, on or before today, inside the slot's plausibility envelope,
// and strictly nearest to its anchor by the same helper AssignExpenses uses.
public sealed class CommitmentPaymentWindow
{
    private readonly Func<DateOnly, bool> _isEligibleDate;

    internal CommitmentPaymentWindow(CommitmentDueSlot dueSlot, Func<DateOnly, bool> isEligibleDate)
    {
        DueSlot = dueSlot;
        _isEligibleDate = isEligibleDate;
    }

    public CommitmentDueSlot DueSlot { get; }
    public bool IsEligibleDate(DateOnly date) => _isEligibleDate(date);
}

public interface ICommitmentChangeDetector
{
    IReadOnlyList<CommitmentChangeDetection> Detect(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today);

    IReadOnlyList<CommitmentDueSlot> DetectDueSlots(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today);

    CommitmentPaymentWindow? FindPaymentWindow(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today,
        Guid commitmentId);
}

public sealed class CommitmentChangeDetector : ICommitmentChangeDetector
{
    public const string AlgorithmVersion = "commitment-change-v1";
    private static readonly byte[] FingerprintDomain = "ordo.commitment-change.v1\0"u8.ToArray();

    public IReadOnlyList<CommitmentChangeDetection> Detect(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today)
    {
        return PrepareActive(ownerId, commitments, expenses, today).Select(prepared =>
        {
            if (prepared.UnavailableReason is { } reason)
                return Unavailable(prepared.Commitment, reason);
            return DetectOne(prepared, today);
        }).ToArray();
    }

    // A due slot is the one open slot an Expense dated today would be credited
    // to by the same assignment rules Detect uses. Fails closed on any doubt.
    public IReadOnlyList<CommitmentDueSlot> DetectDueSlots(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today)
    {
        var all = expenses.ToArray();
        var later = all.Where(value => value.UserId == ownerId && value.Date > today).ToArray();
        var due = new List<CommitmentDueSlot>();
        foreach (var prepared in PrepareActive(ownerId, commitments, all, today))
        {
            if (prepared.UnavailableReason is not null) continue;
            var slot = FindDueSlot(prepared, later, today);
            if (slot is not null) due.Add(slot);
        }
        return due;
    }

    public CommitmentPaymentWindow? FindPaymentWindow(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today,
        Guid commitmentId)
    {
        var all = expenses.ToArray();
        var later = all.Where(value => value.UserId == ownerId && value.Date > today).ToArray();
        var prepared = PrepareActive(ownerId, commitments, all, today)
            .SingleOrDefault(value => value.Commitment.Id == commitmentId);
        if (prepared is null || prepared.UnavailableReason is not null) return null;
        var due = FindDueSlot(prepared, later, today);
        if (due is null) return null;
        var commitment = prepared.Commitment;
        var latestConfirmationDate = prepared.Confirmation[^1].Date;
        var slot = prepared.Slots.Single(value => value.Anchor == due.SlotAnchor);
        return new CommitmentPaymentWindow(due, date =>
            date > latestConfirmationDate
            && date <= today
            && date >= PlausibilityStart(commitment, due.SlotAnchor)
            && date <= PlausibilityEnd(commitment, due.SlotAnchor)
            && ReferenceEquals(NearestSlot(commitment, prepared.Slots, date).Slot, slot));
    }

    private static CommitmentDueSlot? FindDueSlot(
        PreparedCommitment prepared,
        IReadOnlyList<Expense> later,
        DateOnly today)
    {
        var commitment = prepared.Commitment;
        var identity = prepared.Identity!;
        var latestConfirmationDate = prepared.Confirmation[^1].Date;
        if (today <= latestConfirmationDate) return null;

        var candidates = prepared.Slots
            .Where(slot => today >= PlausibilityStart(commitment, slot.Anchor)
                && today <= PlausibilityEnd(commitment, slot.Anchor))
            .Select(slot => (Slot: slot, Distance: Math.Abs(today.DayNumber - slot.Anchor.DayNumber)))
            .OrderBy(value => value.Distance)
            .ToArray();
        if (candidates.Length == 0) return null;
        if (candidates.Length > 1 && candidates[0].Distance == candidates[1].Distance) return null;

        var due = candidates[0].Slot;
        var windowStart = due.Anchor.AddDays(-commitment.WindowBeforeDays);
        var windowEnd = AcceptedWindowEnd(commitment, due.Anchor);
        if (today < windowStart) return null;
        if (due.IsAmbiguous || due.Expenses.Count > 0 || due.Payments.Count > 0) return null;
        if (CoveredByEarlyPayment(commitment, due.Anchor, latestConfirmationDate)) return null;
        var plausibilityStart = PlausibilityStart(commitment, due.Anchor);
        var plausibilityEnd = PlausibilityEnd(commitment, due.Anchor);
        if (later.Any(value => value.Date >= plausibilityStart
                && value.Date <= plausibilityEnd
                && !prepared.ClaimedExpenseIds.Contains(value.Id)
                && MatchesIdentity(value, identity)))
            return null;

        var prefill = prepared.Confirmation[^1];
        if (!MatchesIdentity(prefill, identity)) return null;
        return new CommitmentDueSlot(
            commitment,
            due.Anchor,
            windowStart,
            windowEnd,
            today > windowEnd,
            today,
            prefill.Description,
            prefill.Category);
    }

    // Detect starts slots after the latest confirmation, so a payment made early
    // across a period boundary leaves the slot it paid looking open. Treat that
    // slot as covered when the confirmation is nearest to it, or tied.
    private static bool CoveredByEarlyPayment(
        Commitment commitment,
        DateOnly anchor,
        DateOnly latestConfirmationDate)
    {
        if (latestConfirmationDate < PlausibilityStart(commitment, anchor)
            || latestConfirmationDate > PlausibilityEnd(commitment, anchor))
            return false;
        var previous = PreviousAnchor(commitment, anchor);
        return Math.Abs(latestConfirmationDate.DayNumber - anchor.DayNumber)
            <= Math.Abs(latestConfirmationDate.DayNumber - previous.DayNumber);
    }

    private static DateOnly PreviousAnchor(Commitment commitment, DateOnly anchor) =>
        commitment.Cadence switch
        {
            CommitmentCadence.Weekly => anchor.AddDays(-7),
            CommitmentCadence.Monthly => MonthlyAnchor(
                anchor.Month == 1 ? anchor.Year - 1 : anchor.Year,
                anchor.Month == 1 ? 12 : anchor.Month - 1,
                commitment),
            CommitmentCadence.Yearly => YearlyAnchor(anchor.Year - 1, commitment),
            _ => throw new InvalidOperationException("Unsupported commitment cadence.")
        };

    private static bool MatchesIdentity(Expense expense, ObservationIdentity identity) =>
        ExpenseInputRules.NormalizeDescriptionForComparison(expense.Description) == identity.Description
        && ExpenseInputRules.NormalizeCategory(expense.Category) == identity.Category;

    private static IReadOnlyList<PreparedCommitment> PrepareActive(
        string ownerId,
        IEnumerable<Commitment> commitments,
        IEnumerable<Expense> expenses,
        DateOnly today)
    {
        var ownedCommitments = commitments
            .Where(value => value.OwnerId == ownerId)
            .ToArray();
        var ownedActive = ownedCommitments
            .Where(value => value.Lifecycle == CommitmentLifecycle.Active)
            .OrderBy(value => value.Id)
            .ToArray();
        // Every linked expense (confirmation evidence or a recorded payment, on
        // any lifecycle) leaves every auto-match pool and the later-payment check.
        var claimedExpenseIds = ownedCommitments
            .SelectMany(value => value.Occurrences)
            .Where(value => value.Kind is CommitmentOccurrenceKind.ConfirmationEvidence
                or CommitmentOccurrenceKind.RecordedPayment)
            .Select(value => value.ExpenseId)
            .ToHashSet();
        var ownedExpenses = expenses
            .Where(value => value.UserId == ownerId && value.Date <= today)
            .ToArray();
        var identities = ownedActive.ToDictionary(value => value.Id, DeriveIdentity);
        var shared = identities
            .Where(value => value.Value.Identity is not null)
            .GroupBy(value => value.Value.Identity!)
            .Where(group => group.Count() > 1)
            .SelectMany(group => group.Select(value => value.Key))
            .ToHashSet();

        return ownedActive.Select(commitment =>
        {
            var identityResult = identities[commitment.Id];
            if (identityResult.Identity is null)
                return PreparedCommitment.Unavailable(commitment, identityResult.Reason!.Value, claimedExpenseIds);
            if (shared.Contains(commitment.Id))
                return PreparedCommitment.Unavailable(
                    commitment, CommitmentMatchingUnavailableReason.SharedActiveIdentity, claimedExpenseIds);
            return Prepare(
                commitment,
                identityResult.Identity,
                ownedExpenses,
                claimedExpenseIds,
                today);
        }).ToArray();
    }

    private static IdentityResult DeriveIdentity(Commitment commitment)
    {
        var evidence = commitment.Occurrences
            .Where(value => value.Kind == CommitmentOccurrenceKind.ConfirmationEvidence && value.Expense is not null)
            .Select(value => value.Expense!)
            .Where(value => value.UserId == commitment.OwnerId)
            .OrderBy(value => value.Date).ThenBy(value => value.Id)
            .ToArray();
        if (evidence.Length < 2)
            return new(null, CommitmentMatchingUnavailableReason.InsufficientConfirmationEvidence);
        var identities = evidence.Select(value => new ObservationIdentity(
                ExpenseInputRules.NormalizeDescriptionForComparison(value.Description),
                ExpenseInputRules.NormalizeCategory(value.Category)))
            .Distinct()
            .ToArray();
        return identities.Length == 1
            ? new IdentityResult(identities[0], null)
            : new IdentityResult(null, CommitmentMatchingUnavailableReason.InconsistentConfirmationIdentity);
    }

    private static PreparedCommitment Prepare(
        Commitment commitment,
        ObservationIdentity identity,
        IReadOnlyList<Expense> ownedExpenses,
        IReadOnlySet<int> claimedExpenseIds,
        DateOnly today)
    {
        var ownedById = ownedExpenses.ToDictionary(value => value.Id);
        var confirmation = commitment.Occurrences
            .Where(value => value.Kind == CommitmentOccurrenceKind.ConfirmationEvidence && value.Expense is not null)
            .Select(value => value.Expense!)
            .Where(value => value.UserId == commitment.OwnerId)
            .OrderBy(value => value.Date).ThenBy(value => value.Id)
            .ToArray();
        var latestConfirmationDate = confirmation[^1].Date;
        var slots = BuildSlots(commitment, latestConfirmationDate, today).ToArray();
        var eligible = ownedExpenses
            .Where(value => value.Date > latestConfirmationDate)
            .Where(value => !claimedExpenseIds.Contains(value.Id))
            .Where(value => MatchesIdentity(value, identity))
            .OrderBy(value => value.Date).ThenBy(value => value.Id)
            .ToArray();

        // A recorded payment is resolved against the owner's own expenses dated
        // on or before today and placed by its current date, not its stored
        // SlotAnchor. It fills its slot (paid) but is never an observation.
        var payments = commitment.Occurrences
            .Where(value => value.Kind == CommitmentOccurrenceKind.RecordedPayment)
            .Select(value => ownedById.GetValueOrDefault(value.ExpenseId))
            .OfType<Expense>()
            .Where(value => value.Date > latestConfirmationDate)
            .OrderBy(value => value.Date).ThenBy(value => value.Id)
            .ToArray();

        AssignExpenses(commitment, slots, eligible, slot => slot.Expenses);
        AssignExpenses(commitment, slots, payments, slot => slot.Payments);
        foreach (var slot in slots.Where(value => value.Expenses.Count + value.Payments.Count > 1))
            slot.IsAmbiguous = true;
        return new PreparedCommitment(commitment, identity, null, confirmation, slots, claimedExpenseIds);
    }

    private static CommitmentChangeDetection DetectOne(PreparedCommitment prepared, DateOnly today)
    {
        var commitment = prepared.Commitment;
        var identity = prepared.Identity!;
        var confirmation = prepared.Confirmation;
        var slots = prepared.Slots;
        var observations = slots
            .Where(value => !value.IsAmbiguous && value.Expenses.Count == 1)
            .Select(value => ToObservation(commitment, value, value.Expenses[0]))
            .ToArray();
        var amount = AssessAmount(commitment, identity, confirmation, slots, observations, today);
        var timing = AssessTiming(commitment, identity, confirmation, slots, observations, today);
        var missing = AssessMissing(commitment, identity, confirmation, slots, observations, today);
        return new CommitmentChangeDetection(
            commitment.Id,
            AlgorithmVersion,
            true,
            null,
            identity.Description,
            identity.Category,
            observations,
            amount,
            timing,
            missing);
    }

    private static IEnumerable<OccurrenceSlot> BuildSlots(
        Commitment commitment,
        DateOnly latestConfirmationDate,
        DateOnly today)
    {
        var anchor = NextAnchor(commitment, latestConfirmationDate);
        var guard = 0;
        while (PlausibilityStart(commitment, anchor) <= today && guard++ < 10000)
        {
            yield return new OccurrenceSlot(anchor);
            anchor = NextAnchor(commitment, anchor);
        }
    }

    private static DateOnly NextAnchor(Commitment commitment, DateOnly after)
    {
        return commitment.Cadence switch
        {
            CommitmentCadence.Weekly => WeekdayInNextCalendarWeek(
                after,
                commitment.ExpectedDayOfWeek!.Value),
            CommitmentCadence.Monthly => MonthlyAnchor(
                after.Month == 12 ? after.Year + 1 : after.Year,
                after.Month == 12 ? 1 : after.Month + 1,
                commitment),
            CommitmentCadence.Yearly => YearlyAnchor(after.Year + 1, commitment),
            _ => throw new InvalidOperationException("Unsupported commitment cadence.")
        };
    }

    private static DateOnly WeekdayInNextCalendarWeek(DateOnly after, DayOfWeek weekday)
    {
        var daysSinceMonday = ((int)after.DayOfWeek + 6) % 7;
        var nextMonday = after.AddDays(7 - daysSinceMonday);
        var daysAfterMonday = ((int)weekday + 6) % 7;
        return nextMonday.AddDays(daysAfterMonday);
    }

    private static DateOnly MonthlyAnchor(int year, int month, Commitment commitment)
    {
        var day = commitment.TimingKind == CommitmentTimingKind.MonthEnd
            ? DateTime.DaysInMonth(year, month)
            : Math.Min(commitment.ExpectedDay!.Value, DateTime.DaysInMonth(year, month));
        return new DateOnly(year, month, day);
    }

    private static DateOnly YearlyAnchor(int year, Commitment commitment)
    {
        var month = commitment.ExpectedMonth!.Value;
        var day = Math.Min(commitment.ExpectedDay!.Value, DateTime.DaysInMonth(year, month));
        return new DateOnly(year, month, day);
    }

    private static DateOnly PlausibilityStart(Commitment commitment, DateOnly anchor) =>
        anchor.AddDays(-Math.Max(commitment.WindowBeforeDays, DefaultPlausibilityDays(commitment.Cadence)));

    private static DateOnly PlausibilityEnd(Commitment commitment, DateOnly anchor) =>
        anchor.AddDays(Math.Max(commitment.WindowAfterDays, DefaultPlausibilityDays(commitment.Cadence)));

    private static int DefaultPlausibilityDays(CommitmentCadence cadence) =>
        cadence == CommitmentCadence.Weekly ? 3 : 6;

    private static void AssignExpenses(
        Commitment commitment,
        IReadOnlyList<OccurrenceSlot> slots,
        IReadOnlyList<Expense> expenses,
        Func<OccurrenceSlot, List<Expense>> target)
    {
        foreach (var expense in expenses)
        {
            var nearest = NearestSlot(commitment, slots, expense.Date);
            if (nearest.Slot is not null)
            {
                target(nearest.Slot).Add(expense);
                continue;
            }
            foreach (var slot in nearest.Tied) slot.IsAmbiguous = true;
        }
    }

    // The one nearest-slot rule shared by auto-matching and payment linking:
    // the slot whose plausibility envelope holds the date and whose anchor is
    // strictly nearest. A tie returns no slot and every tied slot.
    private static NearestSlotResult NearestSlot(
        Commitment commitment,
        IReadOnlyList<OccurrenceSlot> slots,
        DateOnly date)
    {
        var candidates = slots
            .Where(slot => date >= PlausibilityStart(commitment, slot.Anchor)
                && date <= PlausibilityEnd(commitment, slot.Anchor))
            .Select(slot => (Slot: slot, Distance: Math.Abs(date.DayNumber - slot.Anchor.DayNumber)))
            .OrderBy(value => value.Distance)
            .ToArray();
        if (candidates.Length == 0) return new(null, []);
        var tied = candidates.Where(value => value.Distance == candidates[0].Distance)
            .Select(value => value.Slot).ToArray();
        return tied.Length > 1 ? new(null, tied) : new(tied[0], tied);
    }

    private static CommitmentChangeObservation ToObservation(
        Commitment commitment,
        OccurrenceSlot slot,
        Expense expense)
    {
        var offset = expense.Date.DayNumber - slot.Anchor.DayNumber;
        return new CommitmentChangeObservation(
            expense,
            slot.Anchor,
            offset,
            offset >= -commitment.WindowBeforeDays && offset <= commitment.WindowAfterDays);
    }

    private static CommitmentAmountChangeAssessment AssessAmount(
        Commitment commitment,
        ObservationIdentity identity,
        IReadOnlyList<Expense> confirmation,
        IReadOnlyList<OccurrenceSlot> slots,
        IReadOnlyList<CommitmentChangeObservation> observations,
        DateOnly today)
    {
        var byAnchor = observations.ToDictionary(value => value.SlotAnchor);
        var run = new List<CommitmentChangeObservation>();
        foreach (var slot in slots)
        {
            if (slot.IsPaid) continue;
            if (slot.IsAmbiguous || !byAnchor.TryGetValue(slot.Anchor, out var observation))
            {
                if (slot.IsAmbiguous || AcceptedWindowEnd(commitment, slot.Anchor) < today) run.Clear();
                continue;
            }
            if (AmountWithin(commitment, observation.Expense.Amount)) run.Clear();
            else run.Add(observation);
        }
        var state = RunState(run.Count);
        if (state == CommitmentChangeState.WithinExpectation)
            return new(state, null, null, null, null, null, null, []);
        var evidence = run.TakeLast(6).ToArray();
        var amounts = evidence.Select(value => value.Expense.Amount).Order().ToArray();
        var median = LowerMedian(amounts);
        var proposedMode = amounts[0] == amounts[^1] ? CommitmentAmountMode.Fixed : CommitmentAmountMode.Range;
        var result = new CommitmentAmountChangeAssessment(
            state,
            null,
            state == CommitmentChangeState.ProposedChange ? proposedMode : null,
            state == CommitmentChangeState.ProposedChange && proposedMode == CommitmentAmountMode.Fixed ? amounts[0] : null,
            state == CommitmentChangeState.ProposedChange && proposedMode == CommitmentAmountMode.Range ? amounts[0] : null,
            state == CommitmentChangeState.ProposedChange && proposedMode == CommitmentAmountMode.Range ? amounts[^1] : null,
            median,
            evidence);
        return result with { Fingerprint = Fingerprint(commitment, identity, confirmation, slots, observations, "amount", result, today) };
    }

    private static CommitmentTimingChangeAssessment AssessTiming(
        Commitment commitment,
        ObservationIdentity identity,
        IReadOnlyList<Expense> confirmation,
        IReadOnlyList<OccurrenceSlot> slots,
        IReadOnlyList<CommitmentChangeObservation> observations,
        DateOnly today)
    {
        var byAnchor = observations.ToDictionary(value => value.SlotAnchor);
        var run = new List<CommitmentChangeObservation>();
        var direction = 0;
        foreach (var slot in slots)
        {
            if (slot.IsPaid) continue;
            if (slot.IsAmbiguous || !byAnchor.TryGetValue(slot.Anchor, out var observation))
            {
                if (slot.IsAmbiguous || AcceptedWindowEnd(commitment, slot.Anchor) < today)
                {
                    run.Clear();
                    direction = 0;
                }
                continue;
            }
            var currentDirection = observation.TimingOffsetDays < -commitment.WindowBeforeDays ? -1
                : observation.TimingOffsetDays > commitment.WindowAfterDays ? 1 : 0;
            if (currentDirection == 0)
            {
                run.Clear();
                direction = 0;
            }
            else if (direction == 0 || direction == currentDirection)
            {
                direction = currentDirection;
                run.Add(observation);
            }
            else
            {
                run.Clear();
                run.Add(observation);
                direction = currentDirection;
            }
        }
        var state = RunState(run.Count);
        if (state == CommitmentChangeState.WithinExpectation)
            return new(state, null, null, null, null, null, null, null, []);
        var evidence = run.TakeLast(6).ToArray();
        var proposal = state == CommitmentChangeState.ProposedChange
            ? DeriveTimingProposal(commitment, evidence)
            : default;
        var result = new CommitmentTimingChangeAssessment(
            state,
            null,
            proposal?.Kind,
            proposal?.DayOfWeek,
            proposal?.Day,
            proposal?.Month,
            proposal?.WindowBefore,
            proposal?.WindowAfter,
            evidence);
        return result with { Fingerprint = Fingerprint(commitment, identity, confirmation, slots, observations, "timing", result, today) };
    }

    private static CommitmentMissingAssessment AssessMissing(
        Commitment commitment,
        ObservationIdentity identity,
        IReadOnlyList<Expense> confirmation,
        IReadOnlyList<OccurrenceSlot> slots,
        IReadOnlyList<CommitmentChangeObservation> observations,
        DateOnly today)
    {
        var observed = observations.Select(value => value.SlotAnchor).ToHashSet();
        var missed = new List<DateOnly>();
        foreach (var slot in slots)
        {
            if (AcceptedWindowEnd(commitment, slot.Anchor) >= today) continue;
            if (slot.IsAmbiguous || slot.IsPaid || observed.Contains(slot.Anchor)) missed.Clear();
            else missed.Add(slot.Anchor);
        }
        var threshold = commitment.Cadence == CommitmentCadence.Yearly ? (NotSeen: 1, Ended: 2) : (NotSeen: 2, Ended: 3);
        var state = missed.Count >= threshold.Ended ? CommitmentChangeState.PossiblyEnded
            : missed.Count >= threshold.NotSeen ? CommitmentChangeState.NotSeenRecently
            : CommitmentChangeState.WithinExpectation;
        if (state == CommitmentChangeState.WithinExpectation)
            return new(state, null, missed);
        var result = new CommitmentMissingAssessment(state, null, missed);
        return result with { Fingerprint = Fingerprint(commitment, identity, confirmation, slots, observations, "missing", result, today) };
    }

    private static DateOnly AcceptedWindowEnd(Commitment commitment, DateOnly anchor) =>
        anchor.AddDays(commitment.WindowAfterDays);

    private static bool AmountWithin(Commitment commitment, decimal amount) =>
        commitment.AmountMode == CommitmentAmountMode.Fixed
            ? amount == commitment.ExpectedAmount
            : amount >= commitment.ExpectedMinimumAmount && amount <= commitment.ExpectedMaximumAmount;

    private static CommitmentChangeState RunState(int count) => count switch
    {
        0 => CommitmentChangeState.WithinExpectation,
        1 => CommitmentChangeState.IsolatedOutlier,
        2 => CommitmentChangeState.PossibleChange,
        _ => CommitmentChangeState.ProposedChange
    };

    private static decimal LowerMedian(IReadOnlyList<decimal> values) => values[(values.Count - 1) / 2];

    private static TimingProposal DeriveTimingProposal(
        Commitment commitment,
        IReadOnlyList<CommitmentChangeObservation> evidence)
    {
        var offsets = evidence.Select(value => value.TimingOffsetDays).Order().ToArray();
        var medianOffset = offsets[(offsets.Length - 1) / 2];
        if (commitment.Cadence == CommitmentCadence.Weekly)
        {
            var day = (DayOfWeek)(((int)commitment.ExpectedDayOfWeek!.Value + medianOffset % 7 + 7) % 7);
            return WithWindows(CommitmentTimingKind.Weekday, day, null, null, evidence,
                value => SignedWeekdayOffset(day, value.Expense.Date.DayOfWeek));
        }
        if (commitment.Cadence == CommitmentCadence.Monthly)
        {
            var monthEndOffsets = evidence.Select(value => DateTime.DaysInMonth(
                value.Expense.Date.Year, value.Expense.Date.Month) - value.Expense.Date.Day).ToArray();
            if (monthEndOffsets.All(value => value <= 3) && monthEndOffsets.Max() - monthEndOffsets.Min() <= 2)
                return WithWindows(CommitmentTimingKind.MonthEnd, null, null, null, evidence,
                    value => value.Expense.Date.DayNumber - new DateOnly(
                        value.Expense.Date.Year,
                        value.Expense.Date.Month,
                        DateTime.DaysInMonth(value.Expense.Date.Year, value.Expense.Date.Month)).DayNumber);
            var days = evidence.Select(value => value.Expense.Date.Day).Order().ToArray();
            var day = days[(days.Length - 1) / 2];
            return WithWindows(CommitmentTimingKind.DayOfMonth, null, day, null, evidence,
                value => value.Expense.Date.DayNumber - new DateOnly(
                    value.Expense.Date.Year,
                    value.Expense.Date.Month,
                    Math.Min(day, DateTime.DaysInMonth(value.Expense.Date.Year, value.Expense.Date.Month))).DayNumber);
        }
        var reference = YearlyAnchor(2000, commitment).AddDays(medianOffset);
        return WithWindows(CommitmentTimingKind.MonthAndDay, null, reference.Day, reference.Month, evidence,
            value => value.Expense.Date.DayNumber - new DateOnly(
                value.Expense.Date.Year,
                reference.Month,
                Math.Min(reference.Day, DateTime.DaysInMonth(value.Expense.Date.Year, reference.Month))).DayNumber);
    }

    private static TimingProposal WithWindows(
        CommitmentTimingKind kind,
        DayOfWeek? weekday,
        int? day,
        int? month,
        IReadOnlyList<CommitmentChangeObservation> evidence,
        Func<CommitmentChangeObservation, int> offset)
    {
        var offsets = evidence.Select(offset).ToArray();
        return new TimingProposal(kind, weekday, day, month, Math.Max(0, -offsets.Min()), Math.Max(0, offsets.Max()));
    }

    private static int SignedWeekdayOffset(DayOfWeek expected, DayOfWeek actual) =>
        ((int)actual - (int)expected + 10) % 7 - 3;

    private static string Fingerprint(
        Commitment commitment,
        ObservationIdentity identity,
        IReadOnlyList<Expense> confirmation,
        IReadOnlyList<OccurrenceSlot> slots,
        IReadOnlyList<CommitmentChangeObservation> observations,
        string kind,
        object result,
        DateOnly today)
    {
        using var stream = new MemoryStream();
        stream.Write(FingerprintDomain);
        Write(stream, AlgorithmVersion);
        stream.Write(commitment.Id.ToByteArray());
        Write(stream, kind);
        Write(stream, commitment.Lifecycle.ToString());
        Write(stream, commitment.Cadence.ToString());
        Write(stream, commitment.TimingKind.ToString());
        Write(stream, commitment.ExpectedDayOfWeek?.ToString() ?? "");
        Write(stream, commitment.ExpectedDay ?? -1);
        Write(stream, commitment.ExpectedMonth ?? -1);
        Write(stream, commitment.WindowBeforeDays);
        Write(stream, commitment.WindowAfterDays);
        Write(stream, commitment.AmountMode.ToString());
        Write(stream, commitment.ExpectedAmount);
        Write(stream, commitment.ExpectedMinimumAmount);
        Write(stream, commitment.ExpectedMaximumAmount);
        Write(stream, identity.Description);
        Write(stream, identity.Category);
        Write(stream, confirmation.Count);
        foreach (var expense in confirmation)
        {
            Write(stream, expense.Id);
            stream.Write(expense.CommitmentEvidenceRevision.ToByteArray());
        }
        Write(stream, observations.Count);
        foreach (var observation in observations.OrderBy(value => value.SlotAnchor).ThenBy(value => value.Expense.Id))
        {
            Write(stream, observation.Expense.Id);
            stream.Write(observation.Expense.CommitmentEvidenceRevision.ToByteArray());
        }
        if (kind == "missing")
        {
            var relevantSlots = slots.Where(value =>
                    AcceptedWindowEnd(commitment, value.Anchor) < today
                    && (value.IsAmbiguous || value.Expenses.Count == 0)
                    && !value.IsPaid)
                .ToArray();
            Write(stream, relevantSlots.Length);
            foreach (var slot in relevantSlots)
                Write(stream, slot.Anchor.DayNumber);
        }
        // Written only when a slot is paid, so fingerprints without recorded
        // payments stay byte-identical to commitment-change-v1.
        var paid = slots.Where(value => value.IsPaid).ToArray();
        if (paid.Length > 0)
        {
            Write(stream, "recorded-payments");
            Write(stream, paid.Length);
            foreach (var slot in paid)
            {
                Write(stream, slot.Anchor.DayNumber);
                Write(stream, slot.Payments[0].Id);
                stream.Write(slot.Payments[0].CommitmentEvidenceRevision.ToByteArray());
            }
        }
        WriteResult(stream, result);
        return Convert.ToHexStringLower(SHA256.HashData(stream.ToArray()));
    }

    private static void WriteResult(Stream stream, object result)
    {
        switch (result)
        {
            case CommitmentAmountChangeAssessment amount:
                Write(stream, amount.State.ToString());
                Write(stream, amount.ProposedMode?.ToString() ?? "");
                Write(stream, amount.ProposedAmount);
                Write(stream, amount.ProposedMinimumAmount);
                Write(stream, amount.ProposedMaximumAmount);
                Write(stream, amount.ObservedMedianAmount);
                break;
            case CommitmentTimingChangeAssessment timing:
                Write(stream, timing.State.ToString());
                Write(stream, timing.ProposedTimingKind?.ToString() ?? "");
                Write(stream, timing.ProposedDayOfWeek?.ToString() ?? "");
                Write(stream, timing.ProposedDay ?? -1);
                Write(stream, timing.ProposedMonth ?? -1);
                Write(stream, timing.ProposedWindowBeforeDays ?? -1);
                Write(stream, timing.ProposedWindowAfterDays ?? -1);
                break;
            case CommitmentMissingAssessment missing:
                Write(stream, missing.State.ToString());
                foreach (var anchor in missing.MissedSlotAnchors) Write(stream, anchor.DayNumber);
                break;
            default:
                throw new InvalidOperationException("Unsupported commitment change fingerprint result.");
        }
    }

    private static void Write(Stream stream, string value)
    {
        var bytes = Encoding.UTF8.GetBytes(value);
        Write(stream, bytes.Length);
        stream.Write(bytes);
    }

    private static void Write(Stream stream, int value)
    {
        Span<byte> bytes = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(bytes, value);
        stream.Write(bytes);
    }

    private static void Write(Stream stream, decimal? value)
    {
        Write(stream, value?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "");
    }

    private static CommitmentChangeDetection Unavailable(
        Commitment commitment,
        CommitmentMatchingUnavailableReason reason) => new(
        commitment.Id,
        AlgorithmVersion,
        false,
        reason,
        null,
        null,
        [],
        new(CommitmentChangeState.MatchingUnavailable, null, null, null, null, null, null, []),
        new(CommitmentChangeState.MatchingUnavailable, null, null, null, null, null, null, null, []),
        new(CommitmentChangeState.MatchingUnavailable, null, []));

    private sealed record ObservationIdentity(string Description, string Category);
    private sealed record PreparedCommitment(
        Commitment Commitment,
        ObservationIdentity? Identity,
        CommitmentMatchingUnavailableReason? UnavailableReason,
        IReadOnlyList<Expense> Confirmation,
        IReadOnlyList<OccurrenceSlot> Slots,
        IReadOnlySet<int> ClaimedExpenseIds)
    {
        public static PreparedCommitment Unavailable(
            Commitment commitment,
            CommitmentMatchingUnavailableReason reason,
            IReadOnlySet<int> claimedExpenseIds) =>
            new(commitment, null, reason, [], [], claimedExpenseIds);
    }
    private sealed record IdentityResult(
        ObservationIdentity? Identity,
        CommitmentMatchingUnavailableReason? Reason);
    private sealed class OccurrenceSlot(DateOnly anchor)
    {
        public DateOnly Anchor { get; } = anchor;
        public List<Expense> Expenses { get; } = [];
        public List<Expense> Payments { get; } = [];
        public bool IsAmbiguous { get; set; }
        public bool IsPaid => !IsAmbiguous && Payments.Count == 1 && Expenses.Count == 0;
    }
    private sealed record NearestSlotResult(OccurrenceSlot? Slot, IReadOnlyList<OccurrenceSlot> Tied);
    private sealed record TimingProposal(
        CommitmentTimingKind Kind,
        DayOfWeek? DayOfWeek,
        int? Day,
        int? Month,
        int WindowBefore,
        int WindowAfter);
}
