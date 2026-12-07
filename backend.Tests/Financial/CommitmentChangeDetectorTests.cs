using BudgetPlanner.Commitments;
using BudgetPlanner.Models;
using Xunit;

namespace BudgetPlanner.Tests.Financial;

public sealed class CommitmentChangeDetectorTests
{
    private const string Owner = "owner";
    private readonly CommitmentChangeDetector _detector = new();

    [Fact]
    public void Matching_uses_confirmation_identity_normalization_and_owner_scope()
    {
        var commitment = Monthly();
        var expenses = new[]
        {
            Expense(10, new DateOnly(2026, 3, 16), 10m, "  GYM   CLUB ", " Health "),
            Expense(11, new DateOnly(2026, 4, 15), 10m, "gym club", "health", "other"),
            Expense(12, new DateOnly(2026, 4, 15), 10m, "different", "health")
        };

        var result = Detect(commitment, expenses, new DateOnly(2026, 4, 20));

        Assert.True(result.IsMatchingAvailable);
        var observation = Assert.Single(result.Observations);
        Assert.Equal(10, observation.Expense.Id);
        Assert.Equal("gym club", result.NormalizedDescription);
        Assert.Equal("health", result.CanonicalCategory);
    }

    [Theory]
    [InlineData(false, CommitmentMatchingUnavailableReason.InsufficientConfirmationEvidence)]
    [InlineData(true, CommitmentMatchingUnavailableReason.InconsistentConfirmationIdentity)]
    public void Matching_requires_two_consistent_surviving_confirmation_expenses(
        bool addInconsistentEvidence,
        CommitmentMatchingUnavailableReason reason)
    {
        var commitment = Monthly();
        commitment.Occurrences.RemoveAt(0);
        if (addInconsistentEvidence)
            commitment.Occurrences.Add(Link(Expense(99, new DateOnly(2026, 2, 15), 10m, "other")));

        var result = Detect(commitment, [], new DateOnly(2026, 4, 20));

        Assert.False(result.IsMatchingAvailable);
        Assert.Equal(reason, result.UnavailableReason);
    }

    [Fact]
    public void Shared_identity_fails_closed_only_for_active_commitments()
    {
        var first = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000001"));
        var second = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000002"));

        var shared = _detector.Detect(Owner, [first, second], [], new DateOnly(2026, 4, 20));

        Assert.All(shared, value =>
        {
            Assert.False(value.IsMatchingAvailable);
            Assert.Equal(CommitmentMatchingUnavailableReason.SharedActiveIdentity, value.UnavailableReason);
        });

        second.Lifecycle = CommitmentLifecycle.Paused;
        var withoutPaused = _detector.Detect(Owner, [first, second], [], new DateOnly(2026, 4, 20));
        Assert.True(Assert.Single(withoutPaused).IsMatchingAvailable);
    }

    [Fact]
    public void Confirmation_evidence_for_another_active_commitment_is_never_reused()
    {
        var target = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000001"));
        var other = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000002"));
        var linkedFutureExpense = Expense(10, new DateOnly(2026, 3, 15), 10m);
        other.Name = "Different commitment";
        other.Category = "different category";
        other.Occurrences = [Link(linkedFutureExpense)];

        var results = _detector.Detect(
            Owner,
            [target, other],
            [linkedFutureExpense],
            new DateOnly(2026, 3, 20));

        var targetResult = Assert.Single(results, value => value.CommitmentId == target.Id);
        Assert.Empty(targetResult.Observations);
        Assert.Equal(
            CommitmentMatchingUnavailableReason.InsufficientConfirmationEvidence,
            Assert.Single(results, value => value.CommitmentId == other.Id).UnavailableReason);
    }

    [Theory]
    [InlineData(CommitmentLifecycle.Paused)]
    [InlineData(CommitmentLifecycle.Ended)]
    public void Paused_or_ended_same_identity_confirmation_evidence_is_never_reused(
        CommitmentLifecycle lifecycle)
    {
        var target = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000001"));
        var inactive = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000002"));
        var march = Expense(10, new DateOnly(2026, 3, 15), 10m);
        var april = Expense(11, new DateOnly(2026, 4, 15), 10m);
        inactive.Lifecycle = lifecycle;
        inactive.Occurrences = [Link(march), Link(april)];

        var result = Assert.Single(_detector.Detect(
            Owner,
            [target, inactive],
            [march, april],
            new DateOnly(2026, 4, 20)));

        Assert.True(result.IsMatchingAvailable);
        Assert.Empty(result.Observations);
    }

    [Fact]
    public void Identical_unlinked_expense_remains_eligible_when_linked_expenses_are_excluded()
    {
        var target = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000001"));
        var paused = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000002"));
        var linkedMarch = Expense(10, new DateOnly(2026, 3, 15), 10m);
        var linkedApril = Expense(11, new DateOnly(2026, 4, 15), 10m);
        var unlinkedMay = Expense(12, new DateOnly(2026, 5, 15), 10m);
        paused.Lifecycle = CommitmentLifecycle.Paused;
        paused.Occurrences = [Link(linkedMarch), Link(linkedApril)];

        var result = Assert.Single(_detector.Detect(
            Owner,
            [target, paused],
            [linkedMarch, linkedApril, unlinkedMay],
            new DateOnly(2026, 5, 20)));

        Assert.Equal(12, Assert.Single(result.Observations).Expense.Id);
    }

    [Fact]
    public void Monthly_plausibility_is_bounded_to_six_days_and_far_evidence_is_ignored()
    {
        var commitment = Monthly();
        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 21), 11m),
            Expense(11, new DateOnly(2026, 4, 22), 11m)
        ], new DateOnly(2026, 4, 25));

        var observation = Assert.Single(result.Observations);
        Assert.Equal(10, observation.Expense.Id);
        Assert.Equal(6, observation.TimingOffsetDays);
    }

    [Fact]
    public void Weekly_plausibility_uses_the_nearest_anchor_with_three_day_edges()
    {
        var commitment = Weekly();
        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 5), 11m),
            Expense(11, new DateOnly(2026, 3, 13), 11m)
        ], new DateOnly(2026, 3, 15));

        Assert.Collection(result.Observations,
            observation =>
            {
                Assert.Equal(10, observation.Expense.Id);
                Assert.Equal(new DateOnly(2026, 3, 2), observation.SlotAnchor);
                Assert.Equal(3, observation.TimingOffsetDays);
            },
            observation =>
            {
                Assert.Equal(11, observation.Expense.Id);
                Assert.Equal(new DateOnly(2026, 3, 16), observation.SlotAnchor);
                Assert.Equal(-3, observation.TimingOffsetDays);
            });
    }

    [Fact]
    public void Weekly_first_slot_uses_edited_weekday_in_next_week_when_confirmation_is_earlier()
    {
        var commitment = WeeklyWithLatestConfirmation(new DateOnly(2026, 3, 2));
        commitment.ExpectedDayOfWeek = DayOfWeek.Friday;

        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 3, 13), 10m)], new DateOnly(2026, 3, 14));

        Assert.Equal(new DateOnly(2026, 3, 13), Assert.Single(result.Observations).SlotAnchor);
    }

    [Fact]
    public void Weekly_first_slot_uses_edited_weekday_in_next_week_when_confirmation_is_later()
    {
        var commitment = WeeklyWithLatestConfirmation(new DateOnly(2026, 3, 6));
        commitment.ExpectedDayOfWeek = DayOfWeek.Monday;

        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 3, 9), 10m)], new DateOnly(2026, 3, 10));

        Assert.Equal(new DateOnly(2026, 3, 9), Assert.Single(result.Observations).SlotAnchor);
    }

    [Fact]
    public void Weekly_first_slot_preserves_next_iso_week_across_year_boundary()
    {
        var commitment = WeeklyWithLatestConfirmation(new DateOnly(2025, 12, 29));
        commitment.ExpectedDayOfWeek = DayOfWeek.Friday;

        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 1, 9), 10m)], new DateOnly(2026, 1, 10));

        Assert.Equal(new DateOnly(2026, 1, 9), Assert.Single(result.Observations).SlotAnchor);
    }

    [Fact]
    public void Explicit_larger_window_expands_plausibility_and_nearest_anchor_wins_overlap()
    {
        var commitment = Monthly();
        commitment.WindowBeforeDays = 20;
        commitment.WindowAfterDays = 20;

        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 3, 29), 10m)], new DateOnly(2026, 4, 2));

        var observation = Assert.Single(result.Observations);
        Assert.Equal(new DateOnly(2026, 3, 15), observation.SlotAnchor);
    }

    [Fact]
    public void Equidistant_overlapping_slot_tie_is_ambiguous_and_not_missing()
    {
        var commitment = Monthly();
        commitment.Occurrences = Confirmation(commitment, new DateOnly(2026, 2, 15));
        commitment.WindowBeforeDays = 20;
        commitment.WindowAfterDays = 20;

        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 4, 30), 10m)], new DateOnly(2026, 6, 1));

        Assert.Empty(result.Observations);
        Assert.Equal(CommitmentChangeState.WithinExpectation, result.Missing.State);
    }

    [Fact]
    public void Multiple_expenses_in_one_slot_are_ambiguous_and_never_count_as_missing()
    {
        var commitment = Monthly();
        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 14), 10m),
            Expense(11, new DateOnly(2026, 3, 16), 10m)
        ], new DateOnly(2026, 4, 1));

        Assert.Empty(result.Observations);
        Assert.Equal(CommitmentChangeState.WithinExpectation, result.Missing.State);
    }

    [Theory]
    [InlineData(1, CommitmentChangeState.IsolatedOutlier)]
    [InlineData(2, CommitmentChangeState.PossibleChange)]
    [InlineData(3, CommitmentChangeState.ProposedChange)]
    public void Fixed_amount_uses_one_two_three_consecutive_deviation_states(
        int count,
        CommitmentChangeState state)
    {
        var commitment = Monthly();
        var expenses = Enumerable.Range(1, count)
            .Select(index => Expense(10 + index, new DateOnly(2026, 2 + index, 15), 12m))
            .ToArray();

        var result = Detect(commitment, expenses, new DateOnly(2026, 2 + count, 20));

        Assert.Equal(state, result.Amount.State);
        Assert.Equal(count, result.Amount.Evidence.Count);
        Assert.NotNull(result.Amount.Fingerprint);
        if (count == 3)
        {
            Assert.Equal(CommitmentAmountMode.Fixed, result.Amount.ProposedMode);
            Assert.Equal(12m, result.Amount.ProposedAmount);
        }
    }

    [Fact]
    public void Variable_deviation_run_proposes_observed_range_and_lower_median()
    {
        var commitment = Monthly();
        commitment.AmountMode = CommitmentAmountMode.Range;
        commitment.ExpectedAmount = null;
        commitment.ExpectedMinimumAmount = 9m;
        commitment.ExpectedMaximumAmount = 11m;

        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 15), 13m),
            Expense(11, new DateOnly(2026, 4, 15), 12m),
            Expense(12, new DateOnly(2026, 5, 15), 15m)
        ], new DateOnly(2026, 5, 20));

        Assert.Equal(CommitmentChangeState.ProposedChange, result.Amount.State);
        Assert.Equal(CommitmentAmountMode.Range, result.Amount.ProposedMode);
        Assert.Equal(12m, result.Amount.ProposedMinimumAmount);
        Assert.Equal(15m, result.Amount.ProposedMaximumAmount);
        Assert.Equal(13m, result.Amount.ObservedMedianAmount);
    }

    [Fact]
    public void Baseline_amount_or_closed_gap_breaks_amount_run()
    {
        var commitment = Monthly();
        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 15), 12m),
            Expense(11, new DateOnly(2026, 4, 15), 10m),
            Expense(12, new DateOnly(2026, 6, 15), 12m)
        ], new DateOnly(2026, 6, 20));

        Assert.Equal(CommitmentChangeState.IsolatedOutlier, result.Amount.State);
        Assert.Equal(12, Assert.Single(result.Amount.Evidence).Expense.Id);
    }

    [Fact]
    public void Ambiguous_current_slot_immediately_breaks_an_amount_run()
    {
        var commitment = Monthly();
        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 15), 12m),
            Expense(11, new DateOnly(2026, 4, 14), 12m),
            Expense(12, new DateOnly(2026, 4, 16), 12m)
        ], new DateOnly(2026, 4, 16));

        Assert.Equal(CommitmentChangeState.WithinExpectation, result.Amount.State);
        Assert.Equal(CommitmentChangeState.WithinExpectation, result.Timing.State);
    }

    [Theory]
    [InlineData(1, CommitmentChangeState.IsolatedOutlier)]
    [InlineData(2, CommitmentChangeState.PossibleChange)]
    [InlineData(3, CommitmentChangeState.ProposedChange)]
    public void Timing_uses_one_two_three_same_side_deviation_states(
        int count,
        CommitmentChangeState state)
    {
        var commitment = Monthly();
        var expenses = Enumerable.Range(1, count)
            .Select(index => Expense(10 + index, new DateOnly(2026, 2 + index, 18), 10m))
            .ToArray();

        var result = Detect(commitment, expenses, new DateOnly(2026, 2 + count, 20));

        Assert.Equal(state, result.Timing.State);
        if (count == 3)
        {
            Assert.Equal(CommitmentTimingKind.DayOfMonth, result.Timing.ProposedTimingKind);
            Assert.Equal(18, result.Timing.ProposedDay);
            Assert.Equal(0, result.Timing.ProposedWindowBeforeDays);
            Assert.Equal(0, result.Timing.ProposedWindowAfterDays);
        }
    }

    [Fact]
    public void Timing_direction_change_breaks_the_run()
    {
        var commitment = Monthly();
        var result = Detect(commitment,
        [
            Expense(10, new DateOnly(2026, 3, 18), 10m),
            Expense(11, new DateOnly(2026, 4, 12), 10m)
        ], new DateOnly(2026, 4, 20));

        Assert.Equal(CommitmentChangeState.IsolatedOutlier, result.Timing.State);
        Assert.Equal(11, Assert.Single(result.Timing.Evidence).Expense.Id);
    }

    [Theory]
    [InlineData(CommitmentCadence.Weekly, 1, CommitmentChangeState.WithinExpectation)]
    [InlineData(CommitmentCadence.Weekly, 2, CommitmentChangeState.NotSeenRecently)]
    [InlineData(CommitmentCadence.Weekly, 3, CommitmentChangeState.PossiblyEnded)]
    [InlineData(CommitmentCadence.Monthly, 1, CommitmentChangeState.WithinExpectation)]
    [InlineData(CommitmentCadence.Monthly, 2, CommitmentChangeState.NotSeenRecently)]
    [InlineData(CommitmentCadence.Monthly, 3, CommitmentChangeState.PossiblyEnded)]
    [InlineData(CommitmentCadence.Yearly, 1, CommitmentChangeState.NotSeenRecently)]
    [InlineData(CommitmentCadence.Yearly, 2, CommitmentChangeState.PossiblyEnded)]
    public void Missing_thresholds_are_cadence_aware(
        CommitmentCadence cadence,
        int missed,
        CommitmentChangeState state)
    {
        var commitment = cadence switch
        {
            CommitmentCadence.Weekly => Weekly(),
            CommitmentCadence.Monthly => Monthly(),
            _ => Yearly()
        };
        var latest = commitment.Occurrences.Max(value => value.Expense!.Date);
        var today = cadence switch
        {
            CommitmentCadence.Weekly => latest.AddDays(7 * missed + 4),
            CommitmentCadence.Monthly => latest.AddMonths(missed).AddDays(4),
            _ => latest.AddYears(missed).AddDays(7)
        };

        var result = Detect(commitment, [], today);

        Assert.Equal(state, result.Missing.State);
        Assert.Equal(missed, result.Missing.MissedSlotAnchors.Count);
        Assert.Equal(state == CommitmentChangeState.WithinExpectation, result.Missing.Fingerprint is null);
    }

    [Fact]
    public void Late_but_plausible_observation_is_timing_evidence_not_missing()
    {
        var commitment = Monthly();
        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 3, 20), 10m)], new DateOnly(2026, 3, 25));

        Assert.Equal(CommitmentChangeState.IsolatedOutlier, result.Timing.State);
        Assert.Equal(CommitmentChangeState.WithinExpectation, result.Missing.State);
    }

    [Fact]
    public void Yearly_february_29_anchor_clamps_in_non_leap_year()
    {
        var commitment = Yearly();
        commitment.ExpectedDay = 29;
        var result = Detect(commitment,
        [Expense(10, new DateOnly(2027, 2, 28), 100m)], new DateOnly(2027, 3, 5));

        Assert.Equal(new DateOnly(2027, 2, 28), Assert.Single(result.Observations).SlotAnchor);
        Assert.Equal(CommitmentChangeState.WithinExpectation, result.Timing.State);
    }

    [Fact]
    public void Far_away_yearly_identity_match_does_not_suppress_missing()
    {
        var commitment = Yearly();
        var result = Detect(commitment,
        [Expense(10, new DateOnly(2026, 9, 1), 100m)], new DateOnly(2027, 3, 7));

        Assert.Empty(result.Observations);
        Assert.Equal(CommitmentChangeState.NotSeenRecently, result.Missing.State);
        Assert.Equal(new DateOnly(2027, 2, 28), Assert.Single(result.Missing.MissedSlotAnchors));
    }

    [Fact]
    public void Fingerprint_ignores_presentation_edits_but_tracks_semantics_and_evidence_revision()
    {
        var commitment = Monthly();
        var expenses = new[]
        {
            Expense(10, new DateOnly(2026, 3, 15), 12m),
            Expense(11, new DateOnly(2026, 4, 15), 12m)
        };
        var first = Detect(commitment, expenses, new DateOnly(2026, 4, 20)).Amount.Fingerprint;

        commitment.Name = "Presentation only";
        commitment.Category = "display category";
        commitment.UpdatedAt = commitment.UpdatedAt.AddDays(1);
        var presentationEdit = Detect(commitment, expenses, new DateOnly(2026, 4, 20)).Amount.Fingerprint;
        Assert.Equal(first, presentationEdit);

        commitment.ExpectedAmount = 9m;
        var baselineEdit = Detect(commitment, expenses, new DateOnly(2026, 4, 20)).Amount.Fingerprint;
        Assert.NotEqual(first, baselineEdit);

        commitment.ExpectedAmount = 10m;
        expenses[0].CommitmentEvidenceRevision = Guid.NewGuid();
        var evidenceEdit = Detect(commitment, expenses, new DateOnly(2026, 4, 20)).Amount.Fingerprint;
        Assert.NotEqual(first, evidenceEdit);

        expenses[0].CommitmentEvidenceRevision = Guid.Parse("00000000-0000-0000-0000-000000000010");
        commitment.Occurrences[0].Expense!.CommitmentEvidenceRevision = Guid.NewGuid();
        var confirmationEdit = Detect(commitment, expenses, new DateOnly(2026, 4, 20)).Amount.Fingerprint;
        Assert.NotEqual(first, confirmationEdit);
    }

    [Fact]
    public void Missing_fingerprint_is_stable_within_the_same_closed_slot()
    {
        var commitment = Monthly();

        var first = Detect(commitment, [], new DateOnly(2026, 4, 20)).Missing.Fingerprint;
        var laterSameSlot = Detect(commitment, [], new DateOnly(2026, 4, 25)).Missing.Fingerprint;

        Assert.Equal(first, laterSameSlot);
    }

    [Theory]
    [InlineData("2026-03-14", null, false)]
    [InlineData("2026-03-15", "2026-03-15", false)]
    [InlineData("2026-03-18", "2026-03-15", true)]
    [InlineData("2026-03-21", "2026-03-15", true)]
    [InlineData("2026-03-22", null, false)]
    public void Due_slot_spans_accepted_window_start_to_plausibility_end(
        string today,
        string? anchor,
        bool isLate)
    {
        var due = _detector.DetectDueSlots(Owner, [Monthly()], [], DateOnly.Parse(today));

        if (anchor is null)
        {
            Assert.Empty(due);
            return;
        }
        var slot = Assert.Single(due);
        Assert.Equal(DateOnly.Parse(anchor), slot.SlotAnchor);
        Assert.Equal(DateOnly.Parse(anchor), slot.WindowStart);
        Assert.Equal(DateOnly.Parse(anchor), slot.WindowEnd);
        Assert.Equal(isLate, slot.IsLate);
        Assert.Equal(DateOnly.Parse(today), slot.PrefillDate);
        Assert.Equal("gym club", slot.PrefillDescription);
        Assert.Equal("health", slot.PrefillCategory);
    }

    [Fact]
    public void Due_prefill_uses_the_latest_confirmation_text_that_normalizes_to_the_identity()
    {
        var commitment = Monthly();
        commitment.Occurrences =
        [
            Link(Expense(1, new DateOnly(2026, 1, 15), 10m, "gym club", "health")),
            Link(Expense(2, new DateOnly(2026, 2, 15), 10m, "  GYM   Club ", " Health "))
        ];

        var slot = Assert.Single(_detector.DetectDueSlots(Owner, [commitment], [], new DateOnly(2026, 3, 15)));

        Assert.Equal("  GYM   Club ", slot.PrefillDescription);
        Assert.Equal(" Health ", slot.PrefillCategory);
    }

    [Fact]
    public void Due_slot_is_never_the_previous_slot_when_an_expense_today_goes_to_the_next()
    {
        var commitment = WeeklyWithLatestConfirmation(new DateOnly(2026, 2, 23));
        commitment.WindowAfterDays = 5;
        var saturday = new DateOnly(2026, 3, 7);

        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment], [], saturday));

        commitment.WindowBeforeDays = 2;
        var slot = Assert.Single(_detector.DetectDueSlots(Owner, [commitment], [], saturday));
        Assert.Equal(new DateOnly(2026, 3, 9), slot.SlotAnchor);
        Assert.False(slot.IsLate);
    }

    [Fact]
    public void Due_slot_handles_month_end_and_yearly_february_29()
    {
        var monthEnd = Monthly();
        monthEnd.TimingKind = CommitmentTimingKind.MonthEnd;
        monthEnd.ExpectedDay = null;
        monthEnd.Occurrences = [Link(Expense(1, new DateOnly(2026, 1, 31), 10m)), Link(Expense(2, new DateOnly(2026, 2, 28), 10m))];
        Assert.Equal(new DateOnly(2026, 3, 31),
            Assert.Single(_detector.DetectDueSlots(Owner, [monthEnd], [], new DateOnly(2026, 3, 31))).SlotAnchor);

        var yearly = Yearly();
        yearly.ExpectedDay = 29;
        Assert.Equal(new DateOnly(2027, 2, 28),
            Assert.Single(_detector.DetectDueSlots(Owner, [yearly], [], new DateOnly(2027, 2, 28))).SlotAnchor);

        yearly.Occurrences = [Link(Expense(1, new DateOnly(2026, 2, 28), 100m)), Link(Expense(2, new DateOnly(2027, 2, 28), 100m))];
        Assert.Equal(new DateOnly(2028, 2, 29),
            Assert.Single(_detector.DetectDueSlots(Owner, [yearly], [], new DateOnly(2028, 2, 29))).SlotAnchor);
    }

    [Fact]
    public void Due_slot_fails_closed_on_ties_ambiguity_and_assigned_payments()
    {
        var wide = Monthly();
        wide.WindowBeforeDays = 20;
        wide.WindowAfterDays = 20;
        Assert.Empty(_detector.DetectDueSlots(Owner, [wide], [], new DateOnly(2026, 4, 30)));

        var commitment = Monthly();
        var today = new DateOnly(2026, 3, 16);
        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment],
            [Expense(10, new DateOnly(2026, 3, 13), 10m), Expense(11, new DateOnly(2026, 3, 14), 10m)], today));
        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment],
            [Expense(10, new DateOnly(2026, 3, 14), 99m)], today));
    }

    [Fact]
    public void Due_slot_requires_today_after_the_latest_confirmation()
    {
        var commitment = WeeklyWithLatestConfirmation(new DateOnly(2026, 3, 1));
        commitment.WindowBeforeDays = 3;

        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment], [], new DateOnly(2026, 3, 1)));
    }

    [Fact]
    public void Early_payment_across_a_period_boundary_covers_the_slot()
    {
        var weekly = WeeklyWithLatestConfirmation(new DateOnly(2026, 3, 1));
        Assert.Empty(_detector.DetectDueSlots(Owner, [weekly], [], new DateOnly(2026, 3, 2)));
        Assert.Equal(new DateOnly(2026, 3, 9),
            Assert.Single(_detector.DetectDueSlots(Owner, [weekly], [], new DateOnly(2026, 3, 9))).SlotAnchor);

        var monthly = Monthly();
        monthly.ExpectedDay = 1;
        monthly.Occurrences = Confirmation(monthly, new DateOnly(2026, 1, 30));
        Assert.Empty(_detector.DetectDueSlots(Owner, [monthly], [], new DateOnly(2026, 2, 1)));
        Assert.Equal(new DateOnly(2026, 3, 1),
            Assert.Single(_detector.DetectDueSlots(Owner, [monthly], [], new DateOnly(2026, 3, 1))).SlotAnchor);

        var yearly = Yearly();
        yearly.ExpectedMonth = 1;
        yearly.ExpectedDay = 2;
        yearly.Occurrences = [Link(Expense(1, new DateOnly(2024, 12, 30), 100m)), Link(Expense(2, new DateOnly(2025, 12, 30), 100m))];
        Assert.Empty(_detector.DetectDueSlots(Owner, [yearly], [], new DateOnly(2026, 1, 2)));

        var tie = Monthly();
        tie.ExpectedDay = 1;
        tie.WindowBeforeDays = 14;
        tie.Occurrences = Confirmation(tie, new DateOnly(2026, 2, 15));
        Assert.Empty(_detector.DetectDueSlots(Owner, [tie], [], new DateOnly(2026, 3, 1)));
    }

    [Fact]
    public void Identity_expense_dated_after_today_inside_the_slot_envelope_hides_the_row()
    {
        var commitment = Monthly();
        var today = new DateOnly(2026, 3, 15);

        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment],
            [Expense(10, new DateOnly(2026, 3, 17), 10m)], today));
        Assert.Single(_detector.DetectDueSlots(Owner, [commitment],
        [
            Expense(10, new DateOnly(2026, 3, 17), 10m, "other"),
            Expense(11, new DateOnly(2026, 3, 17), 10m, owner: "other"),
            Expense(12, new DateOnly(2026, 3, 22), 10m)
        ], today));
    }

    [Fact]
    public void Paused_ended_unavailable_shared_and_foreign_commitments_are_never_due()
    {
        var today = new DateOnly(2026, 3, 15);
        foreach (var lifecycle in new[] { CommitmentLifecycle.Paused, CommitmentLifecycle.Ended })
        {
            var inactive = Monthly();
            inactive.Lifecycle = lifecycle;
            Assert.Empty(_detector.DetectDueSlots(Owner, [inactive], [], today));
        }

        var single = Monthly();
        single.Occurrences.RemoveAt(0);
        Assert.Empty(_detector.DetectDueSlots(Owner, [single], [], today));

        var first = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000001"));
        var second = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000002"));
        Assert.Empty(_detector.DetectDueSlots(Owner, [first, second], [], today));

        Assert.Empty(_detector.DetectDueSlots("someone-else", [Monthly()], [], today));
    }

    [Fact]
    public void Recording_the_prefilled_expense_removes_the_due_slot_without_opening_another()
    {
        var builders = new Func<Commitment>[] { Weekly, () => Monthly(), MonthEnd, Yearly };
        var windows = new[] { (0, 0), (2, 5), (5, 0), (20, 20), (0, 9) };
        var checkedSlots = 0;
        foreach (var build in builders)
        foreach (var (before, after) in windows)
        {
            var commitment = build();
            commitment.WindowBeforeDays = before;
            commitment.WindowAfterDays = after;
            var latest = commitment.Occurrences.Max(value => value.Expense!.Date);
            var horizon = commitment.Cadence == CommitmentCadence.Yearly ? 800 : 120;
            for (var offset = 1; offset <= horizon; offset++)
            {
                var today = latest.AddDays(offset);
                var due = _detector.DetectDueSlots(Owner, [commitment], [], today);
                if (due.Count == 0) continue;
                var slot = Assert.Single(due);
                Assert.InRange(today, slot.WindowStart, slot.SlotAnchor.AddDays(Math.Max(
                    after, commitment.Cadence == CommitmentCadence.Weekly ? 3 : 6)));
                var paid = Expense(500, slot.PrefillDate, 10m, slot.PrefillDescription, slot.PrefillCategory);

                Assert.Empty(_detector.DetectDueSlots(Owner, [commitment], [paid], today));
                var observation = Assert.Single(Assert.Single(
                    _detector.Detect(Owner, [commitment], [paid], today)).Observations);
                Assert.Equal(slot.SlotAnchor, observation.SlotAnchor);
                checkedSlots++;
            }
        }
        Assert.True(checkedSlots > 100);
    }

    // Golden fixture: Detect output and fingerprints must not change when the
    // due-slot rule shares the detector's preparation step (#365).
    private const string PaymentFixtureSha256 = "8786CF4963BA569ECC0470521C6CEA63FE1410345FC29C2BA8E8511D26E9F7EC";

    [Fact]
    public void Recorded_payment_with_other_text_fills_its_slot_without_feeding_amount_or_timing()
    {
        var today = new DateOnly(2026, 4, 30);
        var payment = Expense(50, new DateOnly(2026, 3, 18), 99m, "BANK TEXT 123", "misc");
        var unlinked = Single(_detector.Detect(Owner, [Monthly()], [payment], today));
        Assert.Equal(CommitmentChangeState.NotSeenRecently, unlinked.Missing.State);

        var commitment = Monthly();
        commitment.Occurrences.Add(Payment(payment));
        var detection = Single(_detector.Detect(Owner, [commitment], [payment], today));
        Assert.Empty(detection.Observations);
        Assert.Equal([new DateOnly(2026, 4, 15)], detection.Missing.MissedSlotAnchors);
        Assert.Equal(CommitmentChangeState.WithinExpectation, detection.Missing.State);
        Assert.Equal(CommitmentChangeState.WithinExpectation, detection.Amount.State);
        Assert.Equal(CommitmentChangeState.WithinExpectation, detection.Timing.State);
        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment], [payment], new DateOnly(2026, 3, 19)));
    }

    [Fact]
    public void Amount_deviation_run_continues_across_a_paid_slot()
    {
        var commitment = Monthly();
        var march = Expense(70, new DateOnly(2026, 3, 15), 12m);
        var paid = Expense(71, new DateOnly(2026, 4, 16), 99m, "BANK TEXT", "misc");
        var may = Expense(72, new DateOnly(2026, 5, 15), 12m);
        commitment.Occurrences.Add(Payment(paid));

        var detection = Single(_detector.Detect(Owner, [commitment], [march, paid, may], new DateOnly(2026, 5, 20)));

        Assert.Equal(CommitmentChangeState.PossibleChange, detection.Amount.State);
        Assert.Equal(2, detection.Amount.Evidence.Count);
    }

    [Fact]
    public void Recorded_payment_plus_a_matching_expense_in_one_slot_is_ambiguous_and_not_missing()
    {
        var commitment = Monthly();
        var payment = Expense(50, new DateOnly(2026, 3, 14), 10m, "BANK TEXT", "misc");
        var matching = Expense(51, new DateOnly(2026, 3, 16), 10m);
        commitment.Occurrences.Add(Payment(payment));
        var detection = Single(_detector.Detect(Owner, [commitment], [payment, matching], new DateOnly(2026, 4, 30)));
        Assert.Empty(detection.Observations);
        Assert.Equal([new DateOnly(2026, 4, 15)], detection.Missing.MissedSlotAnchors);
        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment], [payment, matching], new DateOnly(2026, 3, 17)));
    }

    [Fact]
    public void Recorded_payment_on_a_paused_or_ended_commitment_still_leaves_every_other_pool()
    {
        foreach (var lifecycle in new[] { CommitmentLifecycle.Paused, CommitmentLifecycle.Ended })
        {
            var inactive = Monthly(Guid.Parse("00000000-0000-0000-0000-0000000000aa"));
            inactive.Lifecycle = lifecycle;
            var active = Monthly(Guid.Parse("00000000-0000-0000-0000-0000000000bb"));
            var linked = Expense(60, new DateOnly(2026, 3, 15), 10m);
            var later = Expense(61, new DateOnly(2026, 3, 18), 10m);
            inactive.Occurrences.Add(Payment(linked));
            inactive.Occurrences.Add(Payment(later));

            var detection = Single(_detector.Detect(Owner, [inactive, active], [linked], new DateOnly(2026, 3, 30)));
            Assert.Empty(detection.Observations);
            var due = Assert.Single(_detector.DetectDueSlots(
                Owner, [inactive, active], [linked, later], new DateOnly(2026, 3, 16)));
            Assert.Equal(active.Id, due.Commitment.Id);
        }
    }

    [Fact]
    public void Stale_payment_anchors_after_a_timing_change_are_ambiguous_and_fail_closed()
    {
        var commitment = Monthly();
        var first = Expense(50, new DateOnly(2026, 3, 13), 10m, "bank a", "misc");
        var second = Expense(51, new DateOnly(2026, 3, 17), 10m, "bank b", "misc");
        commitment.Occurrences.Add(Payment(first, new DateOnly(2026, 3, 10)));
        commitment.Occurrences.Add(Payment(second, new DateOnly(2026, 3, 20)));
        var detection = Single(_detector.Detect(Owner, [commitment], [first, second], new DateOnly(2026, 4, 30)));
        Assert.Empty(detection.Observations);
        Assert.Equal([new DateOnly(2026, 4, 15)], detection.Missing.MissedSlotAnchors);
        Assert.Empty(_detector.DetectDueSlots(Owner, [commitment], [first, second], new DateOnly(2026, 3, 18)));
    }

    [Fact]
    public void Recorded_payment_moved_after_today_drops_out_and_the_due_row_returns()
    {
        var commitment = Monthly();
        var moved = Expense(50, new DateOnly(2026, 3, 20), 10m);
        commitment.Occurrences.Add(Payment(moved, new DateOnly(2026, 3, 15)));
        var due = Assert.Single(_detector.DetectDueSlots(Owner, [commitment], [moved], new DateOnly(2026, 3, 16)));
        Assert.Equal(new DateOnly(2026, 3, 15), due.SlotAnchor);
    }

    [Fact]
    public void Payment_window_accepts_only_dates_strictly_nearest_to_the_current_due_slot()
    {
        var commitment = Monthly();
        commitment.WindowBeforeDays = 20;
        commitment.WindowAfterDays = 20;
        commitment.Occurrences = Confirmation(commitment, new DateOnly(2026, 1, 15));
        var today = new DateOnly(2026, 3, 10);
        var window = _detector.FindPaymentWindow(Owner, [commitment], [], today, commitment.Id);
        Assert.NotNull(window);
        Assert.Equal(new DateOnly(2026, 3, 15), window.DueSlot.SlotAnchor);
        Assert.True(window.IsEligibleDate(new DateOnly(2026, 3, 2)));
        Assert.True(window.IsEligibleDate(today));
        Assert.False(window.IsEligibleDate(new DateOnly(2026, 3, 1)));
        Assert.False(window.IsEligibleDate(new DateOnly(2026, 2, 28)));
        Assert.False(window.IsEligibleDate(today.AddDays(1)));
        Assert.False(window.IsEligibleDate(new DateOnly(2026, 1, 15)));

        Assert.Null(_detector.FindPaymentWindow(Owner, [commitment], [], today, Guid.NewGuid()));
        Assert.Null(_detector.FindPaymentWindow("someone-else", [commitment], [], today, commitment.Id));
        commitment.Lifecycle = CommitmentLifecycle.Paused;
        Assert.Null(_detector.FindPaymentWindow(Owner, [commitment], [], today, commitment.Id));
    }

    [Fact]
    public void Detect_output_with_recorded_payments_matches_its_pinned_fixture()
    {
        var builder = new System.Text.StringBuilder();
        var builders = new Func<Commitment>[] { Weekly, () => Monthly(), MonthEnd, Yearly };
        foreach (var build in builders)
        {
            var commitment = build();
            var latest = commitment.Occurrences.Max(value => value.Expense!.Date);
            var anchors = GoldenAnchors(commitment, latest, 4);
            var paid = Expense(700, anchors[0].AddDays(1), 42m, "bank text", "misc");
            var observed = Expense(701, anchors[1], 10m);
            var edited = Expense(702, anchors[2], 10m, "other bank", "misc");
            edited.CommitmentEvidenceRevision = Guid.Parse("00000000-0000-0000-0000-00000000beef");
            commitment.Occurrences.Add(Payment(paid));
            commitment.Occurrences.Add(Payment(edited));
            Expense[] expenses = [paid, observed, edited];
            AppendScenario(builder, commitment.Cadence.ToString(), [commitment], expenses, anchors[3].AddDays(30));
            AppendScenario(builder, commitment.Cadence + "-due", [commitment], expenses, anchors[3]);
        }
        var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(builder.ToString())));
        Assert.Equal(PaymentFixtureSha256, hash);
    }

    private static CommitmentChangeDetection Single(IReadOnlyList<CommitmentChangeDetection> detections) =>
        Assert.Single(detections);

    private const string DetectGoldenSha256 = "B1B10896548A7CD796DADADC7E249B70197A5D01A3DBEED4A98991964C7BEF2F";

    [Fact]
    public void Detect_output_and_fingerprints_match_the_golden_fixture()
    {
        var builder = new System.Text.StringBuilder();
        foreach (var (name, commitments, expenses, today) in GoldenScenarios())
        {
            builder.Append(name).Append('@').Append(today.ToString("O")).Append('\n');
            foreach (var detection in _detector.Detect(Owner, commitments, expenses, today))
                AppendDetection(builder, detection);
        }
        var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(builder.ToString())));

        Assert.Equal(DetectGoldenSha256, hash);
    }

    [Fact]
    public void Recorded_payments_to_expenses_outside_the_pool_keep_the_golden_hash()
    {
        var golden = new System.Text.StringBuilder();
        foreach (var (name, commitments, expenses, today) in GoldenScenarios())
        {
            foreach (var commitment in commitments)
                commitment.Occurrences.Add(Payment(Expense(9000 + commitment.Occurrences.Count, today, 10m, "other text")));
            golden.Append(name).Append('@').Append(today.ToString("O")).Append('\n');
            foreach (var detection in _detector.Detect(Owner, commitments, expenses, today))
                AppendDetection(golden, detection);
        }
        Assert.Equal(DetectGoldenSha256, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(golden.ToString()))));
    }

    private void AppendScenario(
        System.Text.StringBuilder builder,
        string name,
        Commitment[] commitments,
        Expense[] expenses,
        DateOnly today)
    {
        builder.Append(name).Append('@').Append(today.ToString("O")).Append('\n');
        foreach (var detection in _detector.Detect(Owner, commitments, expenses, today))
            AppendDetection(builder, detection);
        foreach (var slot in _detector.DetectDueSlots(Owner, commitments, expenses, today))
            builder.Append(string.Join('|', "due", slot.Commitment.Id,
                slot.SlotAnchor.ToString("O"), slot.WindowStart.ToString("O"), slot.WindowEnd.ToString("O"),
                slot.IsLate, slot.PrefillDate.ToString("O"), slot.PrefillDescription, slot.PrefillCategory))
                .Append('\n');
    }

    private static CommitmentOccurrence Payment(Expense expense, DateOnly? slotAnchor = null) => new()
    {
        ExpenseId = expense.Id,
        Expense = expense,
        Kind = CommitmentOccurrenceKind.RecordedPayment,
        SlotAnchor = slotAnchor ?? expense.Date
    };

    private static IEnumerable<(string Name, Commitment[] Commitments, Expense[] Expenses, DateOnly Today)> GoldenScenarios()
    {
        var windows = new[] { (0, 0), (2, 5), (20, 20) };
        var cadences = new Func<Commitment>[] { Weekly, () => Monthly(), MonthEnd, Yearly };
        var patterns = new[] { "on_time", "amount_drift", "late", "early", "missing", "ambiguous", "range" };
        for (var c = 0; c < cadences.Length; c++)
        foreach (var (before, after) in windows)
        foreach (var pattern in patterns)
        {
            var commitment = cadences[c]();
            commitment.WindowBeforeDays = before;
            commitment.WindowAfterDays = after;
            if (pattern == "range")
            {
                commitment.AmountMode = CommitmentAmountMode.Range;
                commitment.ExpectedAmount = null;
                commitment.ExpectedMinimumAmount = 9m;
                commitment.ExpectedMaximumAmount = 12m;
            }
            var latest = commitment.Occurrences.Max(value => value.Expense!.Date);
            var anchors = GoldenAnchors(commitment, latest, 4);
            var expenses = new List<Expense>();
            var id = 100;
            foreach (var anchor in anchors)
            {
                switch (pattern)
                {
                    case "on_time": expenses.Add(Expense(id++, anchor, commitment.ExpectedAmount ?? 10m)); break;
                    case "amount_drift": expenses.Add(Expense(id++, anchor, 25m)); break;
                    case "late": expenses.Add(Expense(id++, anchor.AddDays(2), 10m)); break;
                    case "early": expenses.Add(Expense(id++, anchor.AddDays(-2), 10m)); break;
                    case "ambiguous":
                        expenses.Add(Expense(id++, anchor, 10m));
                        expenses.Add(Expense(id++, anchor.AddDays(1), 10m));
                        break;
                    case "range": expenses.Add(Expense(id++, anchor, 13m)); break;
                }
            }
            expenses.Add(Expense(id++, anchors[0], 10m, "someone else", owner: "other"));
            foreach (var offset in new[] { 0, 1, 3, 10, 40, 400, 1200 })
                yield return ($"{c}-{before}-{after}-{pattern}", [commitment], expenses.ToArray(), latest.AddDays(offset));
        }

        var first = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000001"));
        var second = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000002"));
        yield return ("shared", [first, second], [], new DateOnly(2026, 4, 20));
        var paused = Monthly(Guid.Parse("00000000-0000-0000-0000-000000000003"));
        paused.Lifecycle = CommitmentLifecycle.Paused;
        yield return ("paused", [paused], [], new DateOnly(2026, 4, 20));
        var single = Monthly();
        single.Occurrences.RemoveAt(0);
        yield return ("single", [single], [], new DateOnly(2026, 4, 20));
    }

    private static Commitment MonthEnd()
    {
        var commitment = Monthly();
        commitment.TimingKind = CommitmentTimingKind.MonthEnd;
        commitment.ExpectedDay = null;
        commitment.Occurrences = [Link(Expense(1, new DateOnly(2026, 1, 31), 10m)), Link(Expense(2, new DateOnly(2026, 2, 28), 10m))];
        return commitment;
    }

    private static DateOnly[] GoldenAnchors(Commitment commitment, DateOnly latest, int count)
    {
        var anchors = new List<DateOnly>();
        var current = latest;
        for (var i = 0; i < count; i++)
        {
            current = commitment.Cadence switch
            {
                CommitmentCadence.Weekly => current.AddDays(7),
                CommitmentCadence.Monthly when commitment.TimingKind == CommitmentTimingKind.MonthEnd =>
                    new DateOnly(current.AddMonths(1).Year, current.AddMonths(1).Month,
                        DateTime.DaysInMonth(current.AddMonths(1).Year, current.AddMonths(1).Month)),
                CommitmentCadence.Monthly => current.AddMonths(1),
                _ => current.AddYears(1)
            };
            anchors.Add(current);
        }
        return anchors.ToArray();
    }

    private static void AppendDetection(System.Text.StringBuilder builder, CommitmentChangeDetection detection)
    {
        builder.Append(string.Join('|',
            detection.CommitmentId, detection.AlgorithmVersion, detection.IsMatchingAvailable,
            detection.UnavailableReason, detection.NormalizedDescription, detection.CanonicalCategory)).Append('\n');
        foreach (var observation in detection.Observations)
            AppendObservation(builder, "obs", observation);
        var amount = detection.Amount;
        builder.Append(string.Join('|', "amount", amount.State, amount.Fingerprint, amount.ProposedMode,
            amount.ProposedAmount, amount.ProposedMinimumAmount, amount.ProposedMaximumAmount,
            amount.ObservedMedianAmount)).Append('\n');
        foreach (var observation in amount.Evidence) AppendObservation(builder, "amount-ev", observation);
        var timing = detection.Timing;
        builder.Append(string.Join('|', "timing", timing.State, timing.Fingerprint, timing.ProposedTimingKind,
            timing.ProposedDayOfWeek, timing.ProposedDay, timing.ProposedMonth,
            timing.ProposedWindowBeforeDays, timing.ProposedWindowAfterDays)).Append('\n');
        foreach (var observation in timing.Evidence) AppendObservation(builder, "timing-ev", observation);
        var missing = detection.Missing;
        builder.Append(string.Join('|', "missing", missing.State, missing.Fingerprint,
            string.Join(',', missing.MissedSlotAnchors.Select(value => value.ToString("O"))))).Append('\n');
    }

    private static void AppendObservation(
        System.Text.StringBuilder builder,
        string label,
        CommitmentChangeObservation observation) =>
        builder.Append(string.Join('|', label, observation.Expense.Id, observation.SlotAnchor.ToString("O"),
            observation.TimingOffsetDays, observation.IsWithinTimingWindow)).Append('\n');

    private CommitmentChangeDetection Detect(
        Commitment commitment,
        IEnumerable<Expense> expenses,
        DateOnly today) => Assert.Single(_detector.Detect(Owner, [commitment], expenses, today));

    private static Commitment Monthly(Guid? id = null)
    {
        var commitment = Base(id);
        commitment.Cadence = CommitmentCadence.Monthly;
        commitment.TimingKind = CommitmentTimingKind.DayOfMonth;
        commitment.ExpectedDay = 15;
        commitment.Occurrences = Confirmation(commitment, new DateOnly(2026, 2, 15));
        return commitment;
    }

    private static Commitment Weekly()
    {
        var commitment = Base();
        commitment.Cadence = CommitmentCadence.Weekly;
        commitment.TimingKind = CommitmentTimingKind.Weekday;
        commitment.ExpectedDayOfWeek = DayOfWeek.Monday;
        commitment.Occurrences = Confirmation(commitment, new DateOnly(2026, 2, 23));
        return commitment;
    }

    private static Commitment WeeklyWithLatestConfirmation(DateOnly latest)
    {
        var commitment = Weekly();
        commitment.Occurrences =
        [
            Link(Expense(1, latest.AddDays(-7), 10m)),
            Link(Expense(2, latest, 10m))
        ];
        return commitment;
    }

    private static Commitment Yearly()
    {
        var commitment = Base();
        commitment.Cadence = CommitmentCadence.Yearly;
        commitment.TimingKind = CommitmentTimingKind.MonthAndDay;
        commitment.ExpectedMonth = 2;
        commitment.ExpectedDay = 28;
        commitment.ExpectedAmount = 100m;
        commitment.Occurrences =
        [
            Link(Expense(1, new DateOnly(2025, 2, 28), 100m)),
            Link(Expense(2, new DateOnly(2026, 2, 28), 100m))
        ];
        return commitment;
    }

    private static Commitment Base(Guid? id = null) => new()
    {
        Id = id ?? Guid.Parse("10000000-0000-0000-0000-000000000001"),
        OwnerId = Owner,
        Name = "Gym club",
        Category = "health",
        Lifecycle = CommitmentLifecycle.Active,
        WindowBeforeDays = 0,
        WindowAfterDays = 0,
        AmountMode = CommitmentAmountMode.Fixed,
        ExpectedAmount = 10m,
        CreatedAt = new DateTime(2026, 2, 15, 0, 0, 0, DateTimeKind.Utc),
        UpdatedAt = new DateTime(2026, 2, 15, 0, 0, 0, DateTimeKind.Utc)
    };

    private static List<CommitmentOccurrence> Confirmation(Commitment commitment, DateOnly latest) =>
    [
        Link(Expense(1, latest.AddMonths(-1), commitment.ExpectedAmount ?? 10m)),
        Link(Expense(2, latest, commitment.ExpectedAmount ?? 10m))
    ];

    private static CommitmentOccurrence Link(Expense expense) => new()
    {
        ExpenseId = expense.Id,
        Expense = expense,
        Kind = CommitmentOccurrenceKind.ConfirmationEvidence
    };

    private static Expense Expense(
        int id,
        DateOnly date,
        decimal amount,
        string description = "gym club",
        string category = "health",
        string owner = Owner) => new()
        {
            Id = id,
            UserId = owner,
            Date = date,
            Amount = amount,
            Description = description,
            Category = category,
            CommitmentEvidenceRevision = Guid.Parse($"00000000-0000-0000-0000-{id:D12}")
        };
}
