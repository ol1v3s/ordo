using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using BudgetPlanner.Contracts.Commitments;
using BudgetPlanner.Data;
using BudgetPlanner.Import;
using BudgetPlanner.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace BudgetPlanner.Commitments;

public sealed record CommitmentOperation<T>(T? Value, CommitmentError? Error)
{
    public bool IsSuccess => Error is null;
    public static CommitmentOperation<T> Success(T value) => new(value, null);
    public static CommitmentOperation<T> Failure(string code, string message) =>
        new(default, new CommitmentError(code, message));
}

public interface ICommitmentService
{
    Task<CommitmentCandidatesResponse> GetCandidatesAsync(string ownerId, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> DismissAsync(string ownerId, CandidateDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> ReconsiderAsync(string ownerId, CandidateDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<ConfirmCommitmentResponse>> ConfirmAsync(string ownerId, ConfirmCommitmentRequest request, CancellationToken cancellationToken);
    Task<IReadOnlyList<CommitmentResponse>> GetCommitmentsAsync(string ownerId, CancellationToken cancellationToken);
    Task<CommitmentChangesResponse> GetChangesAsync(string ownerId, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> AcceptAmountChangeAsync(
        string ownerId, Guid commitmentId, CommitmentChangeDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> AcceptTimingChangeAsync(
        string ownerId, Guid commitmentId, CommitmentChangeDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> MarkEndedFromChangeAsync(
        string ownerId, Guid commitmentId, CommitmentChangeDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> KeepChangeAsync(
        string ownerId, Guid commitmentId, string? dimension,
        CommitmentChangeDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> ReconsiderChangeAsync(
        string ownerId, Guid commitmentId, string? dimension,
        CommitmentChangeDecisionRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<CommitmentResponse>> UpdateAsync(string ownerId, Guid id, UpdateCommitmentRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<CommitmentResponse>> UpdateLifecycleAsync(string ownerId, Guid id, UpdateCommitmentLifecycleRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<CommitmentPaymentCandidatesResponse>> ListPaymentCandidatesAsync(string ownerId, Guid id, DateOnly? slotAnchor, CancellationToken cancellationToken);
    Task<CommitmentOperation<CommitmentPaymentResponse>> LinkPaymentAsync(string ownerId, Guid id, LinkCommitmentPaymentRequest request, CancellationToken cancellationToken);
    Task<CommitmentOperation<bool>> UnlinkPaymentAsync(string ownerId, Guid id, int expenseId, CancellationToken cancellationToken);
}

public interface ICommitmentChangeReadService
{
    Task<CommitmentChangesResponse> EvaluateChangesAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken);

    Task<CommitmentHomeEvaluation> EvaluateHomeCommitmentsAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken);
}

public sealed record CommitmentHomeEvaluation(
    CommitmentChangesResponse Changes,
    IReadOnlyList<CommitmentDueSlot> DueSlots);

public sealed class CommitmentService(
    BudgetContext context,
    ICommitmentDetector detector,
    ICommitmentChangeDetector changeDetector,
    TimeProvider clock) : ICommitmentService, ICommitmentChangeReadService
{
    public async Task<CommitmentCandidatesResponse> GetCandidatesAsync(
        string ownerId,
        CancellationToken cancellationToken)
    {
        var state = await LoadCandidateStateAsync(ownerId, cancellationToken);
        var available = state.Detected
            .Where(candidate => candidate.Evidence.All(expense => !state.LinkedExpenseIds.Contains(expense.Id)))
            .ToArray();
        var currentFingerprints = available
            .Select(candidate => FingerprintKey(candidate.EvidenceFingerprint)).ToHashSet();
        var obsolete = state.Dismissals
            .Where(dismissal => !currentFingerprints.Contains(FingerprintKey(dismissal.EvidenceFingerprint)))
            .ToArray();
        if (obsolete.Length > 0)
        {
            context.CommitmentCandidateDismissals.RemoveRange(obsolete);
            await context.SaveChangesAsync(cancellationToken);
        }

        var dismissedKeys = state.Dismissals.Except(obsolete)
            .Select(dismissal => FingerprintKey(dismissal.EvidenceFingerprint)).ToHashSet();
        return new CommitmentCandidatesResponse(
            available.Where(candidate => !dismissedKeys.Contains(FingerprintKey(candidate.EvidenceFingerprint)))
                .Select(candidate => ToCandidateResponse(candidate, state.ImportedExpenseIds)).ToArray(),
            available.Where(candidate => dismissedKeys.Contains(FingerprintKey(candidate.EvidenceFingerprint)))
                .Select(candidate => ToCandidateResponse(candidate, state.ImportedExpenseIds)).ToArray());
    }

    public async Task<CommitmentOperation<bool>> DismissAsync(
        string ownerId,
        CandidateDecisionRequest request,
        CancellationToken cancellationToken)
    {
        if (!TryParseFingerprint(request.Fingerprint, out var fingerprint)) return InvalidFingerprint<bool>();
        await using var transaction = await BeginSerializableTransactionAsync(cancellationToken);
        try
        {
            var state = await LoadCandidateStateAsync(ownerId, cancellationToken);
            var candidate = FindAvailableCandidate(state, fingerprint);
            if (candidate is null)
            {
                await RollbackAsync(transaction);
                return CandidateChanged<bool>();
            }
            if (state.Dismissals.Any(value => FingerprintsEqual(value.EvidenceFingerprint, fingerprint)))
            {
                await CommitAsync(transaction, cancellationToken);
                return CommitmentOperation<bool>.Success(true);
            }
            context.CommitmentCandidateDismissals.Add(new CommitmentCandidateDismissal
            {
                Id = Guid.NewGuid(),
                OwnerId = ownerId,
                AlgorithmVersion = candidate.AlgorithmVersion,
                Cadence = candidate.Cadence,
                EvidenceFingerprint = candidate.EvidenceFingerprint,
                DismissedAt = clock.GetUtcNow().UtcDateTime
            });
            await context.SaveChangesAsync(cancellationToken);
            await CommitAsync(transaction, cancellationToken);
            return CommitmentOperation<bool>.Success(true);
        }
        catch (Exception exception) when (IsConcurrencyConflict(exception))
        {
            await RollbackAsync(transaction);
            context.ChangeTracker.Clear();
            var persisted = await context.CommitmentCandidateDismissals.AsNoTracking().AnyAsync(value =>
                value.OwnerId == ownerId
                && value.EvidenceFingerprint.SequenceEqual(fingerprint),
                cancellationToken);
            return persisted
                ? CommitmentOperation<bool>.Success(true)
                : CandidateChanged<bool>();
        }
    }

    public async Task<CommitmentOperation<bool>> ReconsiderAsync(
        string ownerId,
        CandidateDecisionRequest request,
        CancellationToken cancellationToken)
    {
        if (!TryParseFingerprint(request.Fingerprint, out var fingerprint)) return InvalidFingerprint<bool>();
        await using var transaction = await BeginSerializableTransactionAsync(cancellationToken);
        try
        {
            var state = await LoadCandidateStateAsync(ownerId, cancellationToken);
            if (FindAvailableCandidate(state, fingerprint) is null)
            {
                await RollbackAsync(transaction);
                return CandidateChanged<bool>();
            }
            var dismissal = state.Dismissals.SingleOrDefault(value =>
                FingerprintsEqual(value.EvidenceFingerprint, fingerprint));
            if (dismissal is not null)
            {
                context.CommitmentCandidateDismissals.Remove(dismissal);
                await context.SaveChangesAsync(cancellationToken);
            }
            await CommitAsync(transaction, cancellationToken);
            return CommitmentOperation<bool>.Success(true);
        }
        catch (Exception exception) when (IsConcurrencyConflict(exception))
        {
            await RollbackAsync(transaction);
            context.ChangeTracker.Clear();
            var state = await LoadCandidateStateAsync(ownerId, cancellationToken);
            return FindAvailableCandidate(state, fingerprint) is not null
                && state.Dismissals.All(value => !FingerprintsEqual(value.EvidenceFingerprint, fingerprint))
                ? CommitmentOperation<bool>.Success(true)
                : CandidateChanged<bool>();
        }
    }

    public async Task<CommitmentOperation<ConfirmCommitmentResponse>> ConfirmAsync(
        string ownerId,
        ConfirmCommitmentRequest request,
        CancellationToken cancellationToken)
    {
        if (!TryParseFingerprint(request.Fingerprint, out var fingerprint))
            return InvalidFingerprint<ConfirmCommitmentResponse>();
        var expectation = ValidateExpectation(request);
        if (!expectation.IsSuccess)
            return CommitmentOperation<ConfirmCommitmentResponse>.Failure(
                expectation.Error!.Code,
                expectation.Error.Message);

        await using var transaction = await BeginSerializableTransactionAsync(cancellationToken);
        try
        {
            var existing = await FindByOriginAsync(ownerId, fingerprint, cancellationToken);
            if (existing is not null)
            {
                await CommitAsync(transaction, cancellationToken);
                return CommitmentOperation<ConfirmCommitmentResponse>.Success(
                    new ConfirmCommitmentResponse(await ToCommitmentResponseAsync(existing, cancellationToken), true));
            }

            var state = await LoadCandidateStateAsync(ownerId, cancellationToken);
            var candidate = FindAvailableCandidate(state, fingerprint);
            if (candidate is null)
            {
                await RollbackAsync(transaction);
                return CandidateChanged<ConfirmCommitmentResponse>();
            }
            if (state.Dismissals.Any(value => FingerprintsEqual(value.EvidenceFingerprint, fingerprint)))
            {
                await RollbackAsync(transaction);
                return CommitmentOperation<ConfirmCommitmentResponse>.Failure(
                    "candidate_dismissed",
                    "Reconsider this candidate before confirming it.");
            }

            var values = expectation.Value!;
            var now = clock.GetUtcNow().UtcDateTime;
            var commitment = new Commitment
            {
                Id = Guid.NewGuid(),
                OwnerId = ownerId,
                Name = values.Name,
                Category = values.Category,
                Lifecycle = CommitmentLifecycle.Active,
                Cadence = values.Cadence,
                TimingKind = values.TimingKind,
                ExpectedDayOfWeek = values.ExpectedDayOfWeek,
                ExpectedDay = values.ExpectedDay,
                ExpectedMonth = values.ExpectedMonth,
                WindowBeforeDays = values.WindowBeforeDays,
                WindowAfterDays = values.WindowAfterDays,
                AmountMode = values.AmountMode,
                ExpectedAmount = values.ExpectedAmount,
                ExpectedMinimumAmount = values.ExpectedMinimumAmount,
                ExpectedMaximumAmount = values.ExpectedMaximumAmount,
                OriginAlgorithmVersion = candidate.AlgorithmVersion,
                OriginEvidenceFingerprint = candidate.EvidenceFingerprint,
                CreatedAt = now,
                UpdatedAt = now,
                Occurrences = candidate.Evidence.Select(expense => new CommitmentOccurrence
                {
                    ExpenseId = expense.Id,
                    Kind = CommitmentOccurrenceKind.ConfirmationEvidence,
                    LinkedAt = now
                }).ToList()
            };
            context.Commitments.Add(commitment);
            await context.SaveChangesAsync(cancellationToken);
            await CommitAsync(transaction, cancellationToken);
            return CommitmentOperation<ConfirmCommitmentResponse>.Success(
                new ConfirmCommitmentResponse(await ToCommitmentResponseAsync(commitment, cancellationToken), false));
        }
        catch (Exception exception) when (IsConcurrencyConflict(exception))
        {
            await RollbackAsync(transaction);
            context.ChangeTracker.Clear();
            var existing = await FindByOriginAsync(ownerId, fingerprint, cancellationToken);
            return existing is null
                ? CommitmentOperation<ConfirmCommitmentResponse>.Failure(
                    "confirmation_conflict",
                    "The candidate was changed or confirmed by another request.")
                : CommitmentOperation<ConfirmCommitmentResponse>.Success(
                    new ConfirmCommitmentResponse(await ToCommitmentResponseAsync(existing, cancellationToken), true));
        }
    }

    public async Task<IReadOnlyList<CommitmentResponse>> GetCommitmentsAsync(
        string ownerId,
        CancellationToken cancellationToken)
    {
        var commitments = await context.Commitments.AsNoTracking()
            .Where(value => value.OwnerId == ownerId)
            .Include(value => value.Occurrences).ThenInclude(value => value.Expense)
            .OrderBy(value => value.Name).ThenBy(value => value.Id)
            .ToListAsync(cancellationToken);
        var importedIds = await LoadImportedExpenseIdsAsync(ownerId, cancellationToken);
        return commitments.Select(value => ToCommitmentResponse(value, importedIds)).ToArray();
    }

    public async Task<CommitmentChangesResponse> GetChangesAsync(
        string ownerId,
        CancellationToken cancellationToken)
    {
        var evaluatedOn = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        return await EvaluateChangesAsync(ownerId, evaluatedOn, cancellationToken);
    }

    public async Task<CommitmentChangesResponse> EvaluateChangesAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken)
    {
        var state = await LoadChangeStateAsync(ownerId, evaluatedOn, cancellationToken);
        return ToChangesResponse(state, evaluatedOn);
    }

    public async Task<CommitmentHomeEvaluation> EvaluateHomeCommitmentsAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken)
    {
        var state = await LoadChangeStateAsync(ownerId, evaluatedOn, cancellationToken, includeDueSlots: true);
        return new CommitmentHomeEvaluation(ToChangesResponse(state, evaluatedOn), state.DueSlots);
    }

    private static CommitmentChangesResponse ToChangesResponse(ChangeState state, DateOnly evaluatedOn)
    {
        var commitmentsById = state.Commitments.ToDictionary(value => value.Id);
        return new CommitmentChangesResponse(
            evaluatedOn,
            state.Detections.Select(detection => ToChangeResponse(
                detection,
                commitmentsById[detection.CommitmentId],
                state.ImportedExpenseIds,
                state.Dismissals)).ToArray());
    }

    public Task<CommitmentOperation<bool>> AcceptAmountChangeAsync(
        string ownerId,
        Guid commitmentId,
        CommitmentChangeDecisionRequest request,
        CancellationToken cancellationToken) =>
        ApplyChangeDecisionAsync(ownerId, commitmentId, CommitmentChangeDimension.Amount,
            ChangeDecisionAction.Accept, request, cancellationToken);

    public Task<CommitmentOperation<bool>> AcceptTimingChangeAsync(
        string ownerId,
        Guid commitmentId,
        CommitmentChangeDecisionRequest request,
        CancellationToken cancellationToken) =>
        ApplyChangeDecisionAsync(ownerId, commitmentId, CommitmentChangeDimension.Timing,
            ChangeDecisionAction.Accept, request, cancellationToken);

    public Task<CommitmentOperation<bool>> MarkEndedFromChangeAsync(
        string ownerId,
        Guid commitmentId,
        CommitmentChangeDecisionRequest request,
        CancellationToken cancellationToken) =>
        ApplyChangeDecisionAsync(ownerId, commitmentId, CommitmentChangeDimension.Missing,
            ChangeDecisionAction.MarkEnded, request, cancellationToken);

    public Task<CommitmentOperation<bool>> KeepChangeAsync(
        string ownerId,
        Guid commitmentId,
        string? dimension,
        CommitmentChangeDecisionRequest request,
        CancellationToken cancellationToken) =>
        TryParseChangeDimension(dimension, out var parsed)
            ? ApplyChangeDecisionAsync(ownerId, commitmentId, parsed, ChangeDecisionAction.Keep, request, cancellationToken)
            : Task.FromResult(InvalidChangeDimension());

    public Task<CommitmentOperation<bool>> ReconsiderChangeAsync(
        string ownerId,
        Guid commitmentId,
        string? dimension,
        CommitmentChangeDecisionRequest request,
        CancellationToken cancellationToken) =>
        TryParseChangeDimension(dimension, out var parsed)
            ? ApplyChangeDecisionAsync(ownerId, commitmentId, parsed, ChangeDecisionAction.Reconsider, request, cancellationToken)
            : Task.FromResult(InvalidChangeDimension());

    private async Task<CommitmentOperation<bool>> ApplyChangeDecisionAsync(
        string ownerId,
        Guid commitmentId,
        CommitmentChangeDimension dimension,
        ChangeDecisionAction action,
        CommitmentChangeDecisionRequest request,
        CancellationToken cancellationToken)
    {
        if (!TryParseFingerprint(request.Fingerprint, out var fingerprint))
            return InvalidChangeFingerprint();

        await using var transaction = await BeginSerializableTransactionAsync(cancellationToken);
        try
        {
            var now = clock.GetUtcNow().UtcDateTime;
            var evaluatedOn = DateOnly.FromDateTime(now);
            var state = await LoadChangeStateAsync(ownerId, evaluatedOn, cancellationToken);
            if (state.Commitments.All(value => value.Id != commitmentId))
            {
                await RollbackAsync(transaction);
                return NotFound<bool>();
            }

            var detection = state.Detections.SingleOrDefault(value => value.CommitmentId == commitmentId);
            if (detection is null
                || !IsEligible(detection, dimension, action)
                || !CurrentFingerprintMatches(detection, dimension, fingerprint))
            {
                await RollbackAsync(transaction);
                return ChangeProposalChanged();
            }

            var dismissal = state.Dismissals.SingleOrDefault(value =>
                value.CommitmentId == commitmentId
                && value.AlgorithmVersion == detection.AlgorithmVersion
                && value.Dimension == dimension
                && FingerprintsEqual(value.EvidenceFingerprint, fingerprint));

            if (action == ChangeDecisionAction.Keep)
            {
                if (dismissal is null)
                {
                    context.CommitmentChangeDismissals.Add(new CommitmentChangeDismissal
                    {
                        Id = Guid.NewGuid(),
                        OwnerId = ownerId,
                        CommitmentId = commitmentId,
                        AlgorithmVersion = detection.AlgorithmVersion,
                        Dimension = dimension,
                        EvidenceFingerprint = fingerprint,
                        DismissedAt = now
                    });
                    await context.SaveChangesAsync(cancellationToken);
                }
            }
            else if (action == ChangeDecisionAction.Reconsider)
            {
                if (dismissal is null)
                {
                    await RollbackAsync(transaction);
                    return ChangeProposalChanged();
                }
                context.CommitmentChangeDismissals.Remove(dismissal);
                await context.SaveChangesAsync(cancellationToken);
            }
            else
            {
                var commitment = await context.Commitments.SingleAsync(value =>
                    value.Id == commitmentId && value.OwnerId == ownerId, cancellationToken);
                ApplyAcceptedChange(commitment, detection, dimension, action);
                commitment.UpdatedAt = now;
                await context.SaveChangesAsync(cancellationToken);
            }

            await CommitAsync(transaction, cancellationToken);
            return CommitmentOperation<bool>.Success(true);
        }
        catch (Exception exception) when (IsConcurrencyConflict(exception))
        {
            await RollbackAsync(transaction);
            context.ChangeTracker.Clear();
            return ChangeProposalChanged();
        }
    }

    public async Task<CommitmentOperation<CommitmentResponse>> UpdateAsync(
        string ownerId,
        Guid id,
        UpdateCommitmentRequest request,
        CancellationToken cancellationToken)
    {
        var commitment = await context.Commitments
            .Include(value => value.Occurrences).ThenInclude(value => value.Expense)
            .SingleOrDefaultAsync(value => value.Id == id && value.OwnerId == ownerId, cancellationToken);
        if (commitment is null) return NotFound<CommitmentResponse>();
        var expectation = ValidateExpectation(request);
        if (!expectation.IsSuccess)
            return CommitmentOperation<CommitmentResponse>.Failure(expectation.Error!.Code, expectation.Error.Message);
        var values = expectation.Value!;
        ApplyExpectation(commitment, values);
        commitment.UpdatedAt = clock.GetUtcNow().UtcDateTime;
        await context.SaveChangesAsync(cancellationToken);
        return CommitmentOperation<CommitmentResponse>.Success(
            ToCommitmentResponse(commitment, await LoadImportedExpenseIdsAsync(ownerId, cancellationToken)));
    }

    public async Task<CommitmentOperation<CommitmentResponse>> UpdateLifecycleAsync(
        string ownerId,
        Guid id,
        UpdateCommitmentLifecycleRequest request,
        CancellationToken cancellationToken)
    {
        var commitment = await context.Commitments
            .Include(value => value.Occurrences).ThenInclude(value => value.Expense)
            .SingleOrDefaultAsync(value => value.Id == id && value.OwnerId == ownerId, cancellationToken);
        if (commitment is null) return NotFound<CommitmentResponse>();
        if (!TryParseEnumName(request.Lifecycle, out CommitmentLifecycle lifecycle))
            return CommitmentOperation<CommitmentResponse>.Failure(
                "lifecycle_invalid",
                "Lifecycle must be active, paused, or ended.");
        commitment.Lifecycle = lifecycle;
        commitment.UpdatedAt = clock.GetUtcNow().UtcDateTime;
        await context.SaveChangesAsync(cancellationToken);
        return CommitmentOperation<CommitmentResponse>.Success(
            ToCommitmentResponse(commitment, await LoadImportedExpenseIdsAsync(ownerId, cancellationToken)));
    }

    private const int MaxPaymentCandidates = 50;

    public async Task<CommitmentOperation<CommitmentPaymentCandidatesResponse>> ListPaymentCandidatesAsync(
        string ownerId,
        Guid id,
        DateOnly? slotAnchor,
        CancellationToken cancellationToken)
    {
        if (slotAnchor is null) return PaymentRequestInvalid<CommitmentPaymentCandidatesResponse>();
        var evaluatedOn = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        var inputs = await LoadDueInputsAsync(ownerId, evaluatedOn, cancellationToken);
        var commitment = inputs.Commitments.SingleOrDefault(value => value.Id == id);
        if (commitment is null) return NotFound<CommitmentPaymentCandidatesResponse>();
        if (commitment.Lifecycle != CommitmentLifecycle.Active) return NotActive<CommitmentPaymentCandidatesResponse>();
        var window = FindPaymentWindow(ownerId, inputs, evaluatedOn, id);
        if (window is null || window.DueSlot.SlotAnchor != slotAnchor.Value)
            return SlotUnavailable<CommitmentPaymentCandidatesResponse>();

        var claimed = inputs.Commitments.SelectMany(value => value.Occurrences)
            .Select(value => value.ExpenseId).ToHashSet();
        var imported = await LoadImportedExpenseIdsAsync(ownerId, cancellationToken);
        var anchor = window.DueSlot.SlotAnchor;
        var candidates = inputs.Expenses
            .Where(value => !claimed.Contains(value.Id) && window.IsEligibleDate(value.Date))
            .OrderBy(value => Math.Abs(value.Date.DayNumber - anchor.DayNumber))
            .ThenByDescending(value => value.Date)
            .ThenBy(value => value.Id)
            .Take(MaxPaymentCandidates)
            .Select(value => new CommitmentPaymentCandidateResponse(
                value.Id,
                value.Date,
                FormatAmount(value.Amount),
                value.Description,
                value.Category,
                imported.Contains(value.Id) ? "sunflower_pdf" : "manual",
                value.Date.DayNumber - anchor.DayNumber,
                IsAmountExpected(commitment, value.Amount)))
            .ToArray();
        return CommitmentOperation<CommitmentPaymentCandidatesResponse>.Success(new(
            id, anchor, window.DueSlot.WindowStart, window.DueSlot.WindowEnd, candidates));
    }

    public async Task<CommitmentOperation<CommitmentPaymentResponse>> LinkPaymentAsync(
        string ownerId,
        Guid id,
        LinkCommitmentPaymentRequest request,
        CancellationToken cancellationToken)
    {
        if (request.ExpenseId is not > 0 || request.SlotAnchor is null)
            return PaymentRequestInvalid<CommitmentPaymentResponse>();
        var expenseId = request.ExpenseId.Value;
        var slotAnchor = request.SlotAnchor.Value;
        var evaluatedOn = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);

        await using var transaction = await BeginSerializableTransactionAsync(cancellationToken);
        try
        {
            if (!await context.Commitments.AnyAsync(value => value.Id == id && value.OwnerId == ownerId, cancellationToken))
            {
                await RollbackAsync(transaction);
                return NotFound<CommitmentPaymentResponse>();
            }
            var existing = await context.CommitmentOccurrences.AsNoTracking()
                .SingleOrDefaultAsync(value => value.ExpenseId == expenseId, cancellationToken);
            if (existing is not null)
            {
                await RollbackAsync(transaction);
                return IsSamePayment(existing, id, slotAnchor)
                    ? CommitmentOperation<CommitmentPaymentResponse>.Success(new(id, expenseId, slotAnchor, true))
                    : ExpenseUnavailable<CommitmentPaymentResponse>();
            }

            var inputs = await LoadDueInputsAsync(ownerId, evaluatedOn, cancellationToken);
            var commitment = inputs.Commitments.Single(value => value.Id == id);
            if (commitment.Lifecycle != CommitmentLifecycle.Active)
            {
                await RollbackAsync(transaction);
                return NotActive<CommitmentPaymentResponse>();
            }
            var expense = await context.Expenses.AsNoTracking()
                .SingleOrDefaultAsync(value => value.Id == expenseId && value.UserId == ownerId, cancellationToken);
            if (expense is null)
            {
                await RollbackAsync(transaction);
                return ExpenseUnavailable<CommitmentPaymentResponse>();
            }
            var window = FindPaymentWindow(ownerId, inputs, evaluatedOn, id);
            if (window is null || window.DueSlot.SlotAnchor != slotAnchor)
            {
                await RollbackAsync(transaction);
                return SlotUnavailable<CommitmentPaymentResponse>();
            }
            if (!window.IsEligibleDate(expense.Date))
            {
                await RollbackAsync(transaction);
                return CommitmentOperation<CommitmentPaymentResponse>.Failure(
                    "payment_date_invalid",
                    "That transaction is not nearest to this due date. Choose another.");
            }

            context.CommitmentOccurrences.Add(new CommitmentOccurrence
            {
                CommitmentId = id,
                ExpenseId = expenseId,
                Kind = CommitmentOccurrenceKind.RecordedPayment,
                SlotAnchor = slotAnchor,
                LinkedAt = clock.GetUtcNow().UtcDateTime
            });
            await context.SaveChangesAsync(cancellationToken);
            await CommitAsync(transaction, cancellationToken);
            return CommitmentOperation<CommitmentPaymentResponse>.Success(new(id, expenseId, slotAnchor, false));
        }
        catch (Exception exception) when (IsPaymentConflict(exception))
        {
            await RollbackAsync(transaction);
            context.ChangeTracker.Clear();
            var winner = await context.CommitmentOccurrences.AsNoTracking()
                .SingleOrDefaultAsync(value => value.ExpenseId == expenseId, cancellationToken);
            if (winner is not null && IsSamePayment(winner, id, slotAnchor))
                return CommitmentOperation<CommitmentPaymentResponse>.Success(new(id, expenseId, slotAnchor, true));
            if (winner is not null) return ExpenseUnavailable<CommitmentPaymentResponse>();
            return CommitmentOperation<CommitmentPaymentResponse>.Failure(
                "payment_conflict",
                "The due payment changed in another request. Refresh and try again.");
        }
        catch (DbUpdateException)
        {
            await RollbackAsync(transaction);
            context.ChangeTracker.Clear();
            return CommitmentOperation<CommitmentPaymentResponse>.Failure(
                "payment_failed",
                "The payment could not be linked.");
        }
    }

    public async Task<CommitmentOperation<bool>> UnlinkPaymentAsync(
        string ownerId,
        Guid id,
        int expenseId,
        CancellationToken cancellationToken)
    {
        if (!await context.Commitments.AnyAsync(value => value.Id == id && value.OwnerId == ownerId, cancellationToken))
            return NotFound<bool>();
        var occurrence = await context.CommitmentOccurrences
            .SingleOrDefaultAsync(value => value.CommitmentId == id && value.ExpenseId == expenseId, cancellationToken);
        if (occurrence is null) return CommitmentOperation<bool>.Success(true);
        if (occurrence.Kind != CommitmentOccurrenceKind.RecordedPayment)
            return CommitmentOperation<bool>.Failure(
                "payment_link_protected",
                "Confirmation evidence cannot be unlinked here.");
        context.CommitmentOccurrences.Remove(occurrence);
        try
        {
            await context.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            // Already removed by another request: unlink is idempotent.
            context.ChangeTracker.Clear();
        }
        return CommitmentOperation<bool>.Success(true);
    }

    private CommitmentPaymentWindow? FindPaymentWindow(
        string ownerId,
        DueInputs inputs,
        DateOnly evaluatedOn,
        Guid id) =>
        changeDetector.FindPaymentWindow(
            ownerId, inputs.Commitments, inputs.Expenses.Concat(inputs.Later), evaluatedOn, id);

    private static bool IsSamePayment(CommitmentOccurrence occurrence, Guid id, DateOnly slotAnchor) =>
        occurrence.CommitmentId == id
        && occurrence.Kind == CommitmentOccurrenceKind.RecordedPayment
        && occurrence.SlotAnchor == slotAnchor;

    private static bool IsAmountExpected(Commitment commitment, decimal amount) =>
        commitment.AmountMode == CommitmentAmountMode.Fixed
            ? amount == commitment.ExpectedAmount
            : amount >= commitment.ExpectedMinimumAmount && amount <= commitment.ExpectedMaximumAmount;

    // Loads exactly what EvaluateHomeCommitmentsAsync feeds DetectDueSlots,
    // including the later-expense horizon, so a link recomputes Home's due slot.
    private async Task<DueInputs> LoadDueInputsAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken)
    {
        var (commitments, expenses) = await LoadChangeInputsAsync(ownerId, evaluatedOn, cancellationToken);
        return new DueInputs(commitments, expenses,
            await LoadLaterExpensesAsync(ownerId, commitments, evaluatedOn, cancellationToken));
    }

    private async Task<(List<Commitment> Commitments, List<Expense> Expenses)> LoadChangeInputsAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken)
    {
        var commitments = await context.Commitments.AsNoTracking()
            .Where(value => value.OwnerId == ownerId)
            .Include(value => value.Occurrences)
            .OrderBy(value => value.Id)
            .ToListAsync(cancellationToken);
        var expenses = await context.Expenses.AsNoTracking()
            .Where(value => value.UserId == ownerId && value.Date <= evaluatedOn)
            .ToListAsync(cancellationToken);
        var expensesById = expenses.ToDictionary(value => value.Id);
        foreach (var occurrence in commitments.SelectMany(value => value.Occurrences))
            occurrence.Expense = expensesById.GetValueOrDefault(occurrence.ExpenseId);
        return (commitments, expenses);
    }

    // Expenses dated after evaluatedOn only hide a due slot (a payment
    // recorded ahead of time); they never feed Detect.
    private async Task<List<Expense>> LoadLaterExpensesAsync(
        string ownerId,
        IReadOnlyList<Commitment> commitments,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken)
    {
        var laterThrough = LaterExpenseHorizon(commitments, evaluatedOn);
        return await context.Expenses.AsNoTracking()
            .Where(value => value.UserId == ownerId
                && value.Date > evaluatedOn
                && value.Date <= laterThrough)
            .ToListAsync(cancellationToken);
    }

    private async Task<CandidateState> LoadCandidateStateAsync(string ownerId, CancellationToken cancellationToken)
    {
        var expenses = await context.Expenses.AsNoTracking()
            .Where(expense => expense.UserId == ownerId)
            .ToListAsync(cancellationToken);
        var detected = detector.Detect(expenses, DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime));
        var linked = await context.CommitmentOccurrences.AsNoTracking()
            .Where(value => value.Commitment!.OwnerId == ownerId)
            .Select(value => value.ExpenseId)
            .ToHashSetAsync(cancellationToken);
        var dismissals = await context.CommitmentCandidateDismissals
            .Where(value => value.OwnerId == ownerId)
            .ToListAsync(cancellationToken);
        return new CandidateState(
            detected,
            linked,
            dismissals,
            await LoadImportedExpenseIdsAsync(ownerId, cancellationToken));
    }

    private async Task<ChangeState> LoadChangeStateAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken,
        bool includeDueSlots = false)
    {
        var (commitments, expenses) = await LoadChangeInputsAsync(ownerId, evaluatedOn, cancellationToken);

        IReadOnlyList<CommitmentDueSlot> dueSlots = [];
        if (includeDueSlots)
        {
            var later = await LoadLaterExpensesAsync(ownerId, commitments, evaluatedOn, cancellationToken);
            dueSlots = changeDetector.DetectDueSlots(
                ownerId, commitments, expenses.Concat(later), evaluatedOn);
        }

        return new ChangeState(
            commitments,
            changeDetector.Detect(ownerId, commitments, expenses, evaluatedOn),
            await context.CommitmentChangeDismissals.AsNoTracking()
                .Where(value => value.OwnerId == ownerId)
                .ToListAsync(cancellationToken),
            await LoadImportedExpenseIdsAsync(ownerId, cancellationToken),
            dueSlots);
    }

    // A due slot's plausibility envelope ends at most
    // max(before, default) + max(after, default) days after evaluatedOn.
    private static DateOnly LaterExpenseHorizon(IEnumerable<Commitment> commitments, DateOnly evaluatedOn)
    {
        long reach = 0;
        foreach (var commitment in commitments.Where(value => value.Lifecycle == CommitmentLifecycle.Active))
        {
            var defaultDays = commitment.Cadence == CommitmentCadence.Weekly ? 3 : 6;
            reach = Math.Max(reach,
                (long)Math.Max(commitment.WindowBeforeDays, defaultDays)
                + Math.Max(commitment.WindowAfterDays, defaultDays));
        }
        var last = (long)DateOnly.MaxValue.DayNumber;
        return DateOnly.FromDayNumber((int)Math.Min(last, evaluatedOn.DayNumber + reach));
    }

    private async Task<HashSet<int>> LoadImportedExpenseIdsAsync(string ownerId, CancellationToken cancellationToken) =>
        await context.ImportExpenseProvenances.AsNoTracking()
            .Where(value => value.ExpenseId != null
                && value.Batch!.OwnerId == ownerId
                && value.Expense!.UserId == ownerId)
            .Select(value => value.ExpenseId!.Value)
            .ToHashSetAsync(cancellationToken);

    private static CommitmentCandidate? FindAvailableCandidate(CandidateState state, byte[] fingerprint) =>
        state.Detected.SingleOrDefault(candidate =>
            candidate.Evidence.All(expense => !state.LinkedExpenseIds.Contains(expense.Id))
            && FingerprintsEqual(candidate.EvidenceFingerprint, fingerprint));

    private async Task<Commitment?> FindByOriginAsync(
        string ownerId,
        byte[] fingerprint,
        CancellationToken cancellationToken) =>
        await context.Commitments
            .Include(value => value.Occurrences).ThenInclude(value => value.Expense)
            .SingleOrDefaultAsync(value =>
                value.OwnerId == ownerId
                && value.OriginEvidenceFingerprint != null
                && value.OriginEvidenceFingerprint.SequenceEqual(fingerprint),
                cancellationToken);

    private async Task<CommitmentResponse> ToCommitmentResponseAsync(
        Commitment commitment,
        CancellationToken cancellationToken)
    {
        var loaded = await context.Commitments.AsNoTracking()
            .Include(value => value.Occurrences).ThenInclude(value => value.Expense)
            .SingleAsync(value => value.Id == commitment.Id, cancellationToken);
        return ToCommitmentResponse(
            loaded,
            await LoadImportedExpenseIdsAsync(commitment.OwnerId, cancellationToken));
    }

    private static CommitmentCandidateResponse ToCandidateResponse(
        CommitmentCandidate candidate,
        IReadOnlySet<int> importedExpenseIds) => new(
        FingerprintKey(candidate.EvidenceFingerprint),
        candidate.AlgorithmVersion,
        candidate.Description,
        candidate.Category,
        candidate.Cadence.ToString().ToLowerInvariant(),
        candidate.TimingKind.ToString().ToLowerInvariant(),
        candidate.ExpectedDayOfWeek?.ToString().ToLowerInvariant(),
        candidate.ExpectedDay,
        candidate.ExpectedMonth,
        candidate.WindowBeforeDays,
        candidate.WindowAfterDays,
        candidate.HasFixedObservedAmount ? "fixed" : "variable",
        FormatAmount(candidate.ObservedMedianAmount),
        FormatAmount(candidate.ObservedMinimumAmount),
        FormatAmount(candidate.ObservedMaximumAmount),
        candidate.Evidence[0].Date,
        candidate.Evidence[^1].Date,
        candidate.Evidence.Count,
        candidate.Cadence switch
        {
            CommitmentCadence.Monthly => "consecutive_calendar_months",
            CommitmentCadence.Weekly => "weekly_six_to_eight_day_gaps",
            CommitmentCadence.Yearly => "consecutive_years_same_month",
            _ => throw new InvalidOperationException("Unsupported commitment cadence.")
        },
        candidate.Evidence.Select(expense => ToEvidenceResponse(expense, importedExpenseIds)).ToArray());

    private static CommitmentResponse ToCommitmentResponse(
        Commitment commitment,
        IReadOnlySet<int> importedExpenseIds) => new(
        commitment.Id,
        commitment.Name,
        commitment.Category,
        commitment.Lifecycle.ToString().ToLowerInvariant(),
        commitment.Cadence.ToString().ToLowerInvariant(),
        commitment.TimingKind.ToString().ToLowerInvariant(),
        commitment.ExpectedDayOfWeek?.ToString().ToLowerInvariant(),
        commitment.ExpectedDay,
        commitment.ExpectedMonth,
        commitment.WindowBeforeDays,
        commitment.WindowAfterDays,
        commitment.AmountMode.ToString().ToLowerInvariant(),
        commitment.ExpectedAmount,
        commitment.ExpectedMinimumAmount,
        commitment.ExpectedMaximumAmount,
        commitment.CreatedAt,
        commitment.UpdatedAt,
        commitment.Occurrences
            .Where(value => value.Kind == CommitmentOccurrenceKind.ConfirmationEvidence && value.Expense is not null)
            .OrderBy(value => value.Expense!.Date).ThenBy(value => value.ExpenseId)
            .Select(value => ToEvidenceResponse(value.Expense!, importedExpenseIds)).ToArray(),
        commitment.Occurrences
            .Where(value => value.Kind == CommitmentOccurrenceKind.RecordedPayment
                && value.Expense?.UserId == commitment.OwnerId)
            .OrderByDescending(value => value.Expense!.Date).ThenByDescending(value => value.ExpenseId)
            .Select(value => ToRecordedPaymentResponse(value, importedExpenseIds)).ToArray());

    private static CommitmentRecordedPaymentResponse ToRecordedPaymentResponse(
        CommitmentOccurrence occurrence,
        IReadOnlySet<int> importedExpenseIds)
    {
        var expense = ToEvidenceResponse(occurrence.Expense!, importedExpenseIds);
        return new(expense.ExpenseId, expense.Date, expense.Amount, expense.Description, expense.Category,
            expense.Source, occurrence.SlotAnchor!.Value);
    }

    private static CommitmentChangeResponse ToChangeResponse(
        CommitmentChangeDetection detection,
        Commitment commitment,
        IReadOnlySet<int> importedExpenseIds,
        IReadOnlyList<CommitmentChangeDismissal> dismissals) => new(
        new CommitmentChangeSnapshotResponse(
            commitment.Id,
            commitment.Name,
            commitment.Category,
            EnumName(commitment.Lifecycle),
            EnumName(commitment.Cadence),
            EnumName(commitment.TimingKind),
            commitment.ExpectedDayOfWeek is null ? null : EnumName(commitment.ExpectedDayOfWeek.Value),
            commitment.ExpectedDay,
            commitment.ExpectedMonth,
            commitment.WindowBeforeDays,
            commitment.WindowAfterDays,
            EnumName(commitment.AmountMode),
            commitment.ExpectedAmount,
            commitment.ExpectedMinimumAmount,
            commitment.ExpectedMaximumAmount),
        detection.AlgorithmVersion,
        detection.IsMatchingAvailable,
        detection.UnavailableReason is null ? null : MatchingUnavailableReasonName(detection.UnavailableReason.Value),
        detection.NormalizedDescription,
        detection.CanonicalCategory,
        detection.Observations.Select(value => ToChangeObservationResponse(value, importedExpenseIds)).ToArray(),
        new CommitmentAmountChangeResponse(
            ChangeStateName(detection.Amount.State),
            detection.Amount.Fingerprint,
            DecisionState(detection, CommitmentChangeDimension.Amount, detection.Amount.Fingerprint, dismissals),
            detection.Amount.ProposedMode is null ? null : EnumName(detection.Amount.ProposedMode.Value),
            FormatAmount(detection.Amount.ProposedAmount),
            FormatAmount(detection.Amount.ProposedMinimumAmount),
            FormatAmount(detection.Amount.ProposedMaximumAmount),
            FormatAmount(detection.Amount.ObservedMedianAmount),
            detection.Amount.Evidence.Select(value => value.Expense.Id).ToArray()),
        new CommitmentTimingChangeResponse(
            ChangeStateName(detection.Timing.State),
            detection.Timing.Fingerprint,
            DecisionState(detection, CommitmentChangeDimension.Timing, detection.Timing.Fingerprint, dismissals),
            detection.Timing.ProposedTimingKind is null ? null : EnumName(detection.Timing.ProposedTimingKind.Value),
            detection.Timing.ProposedDayOfWeek is null ? null : EnumName(detection.Timing.ProposedDayOfWeek.Value),
            detection.Timing.ProposedDay,
            detection.Timing.ProposedMonth,
            detection.Timing.ProposedWindowBeforeDays,
            detection.Timing.ProposedWindowAfterDays,
            detection.Timing.Evidence.Select(value => value.Expense.Id).ToArray()),
        new CommitmentMissingResponse(
            ChangeStateName(detection.Missing.State),
            detection.Missing.Fingerprint,
            DecisionState(detection, CommitmentChangeDimension.Missing, detection.Missing.Fingerprint, dismissals),
            detection.Missing.MissedSlotAnchors));

    private static string? DecisionState(
        CommitmentChangeDetection detection,
        CommitmentChangeDimension dimension,
        string? fingerprintText,
        IReadOnlyList<CommitmentChangeDismissal> dismissals)
    {
        if (!IsEligible(detection, dimension, ChangeDecisionAction.Keep)
            || !TryParseFingerprint(fingerprintText, out var fingerprint))
            return null;

        return dismissals.Any(value =>
            value.CommitmentId == detection.CommitmentId
            && value.AlgorithmVersion == detection.AlgorithmVersion
            && value.Dimension == dimension
            && FingerprintsEqual(value.EvidenceFingerprint, fingerprint))
            ? "kept"
            : "pending";
    }

    private static bool IsEligible(
        CommitmentChangeDetection detection,
        CommitmentChangeDimension dimension,
        ChangeDecisionAction action) => dimension switch
        {
            CommitmentChangeDimension.Amount =>
                action != ChangeDecisionAction.MarkEnded
                && detection.Amount.State == CommitmentChangeState.ProposedChange,
            CommitmentChangeDimension.Timing =>
                action != ChangeDecisionAction.MarkEnded
                && detection.Timing.State == CommitmentChangeState.ProposedChange,
            CommitmentChangeDimension.Missing when action == ChangeDecisionAction.MarkEnded =>
                detection.Missing.State == CommitmentChangeState.PossiblyEnded,
            CommitmentChangeDimension.Missing when action is ChangeDecisionAction.Keep or ChangeDecisionAction.Reconsider =>
                detection.Missing.State is CommitmentChangeState.NotSeenRecently or CommitmentChangeState.PossiblyEnded,
            _ => false
        };

    private static bool CurrentFingerprintMatches(
        CommitmentChangeDetection detection,
        CommitmentChangeDimension dimension,
        byte[] fingerprint)
    {
        var current = dimension switch
        {
            CommitmentChangeDimension.Amount => detection.Amount.Fingerprint,
            CommitmentChangeDimension.Timing => detection.Timing.Fingerprint,
            CommitmentChangeDimension.Missing => detection.Missing.Fingerprint,
            _ => null
        };
        return TryParseFingerprint(current, out var currentFingerprint)
            && FingerprintsEqual(currentFingerprint, fingerprint);
    }

    private static void ApplyAcceptedChange(
        Commitment commitment,
        CommitmentChangeDetection detection,
        CommitmentChangeDimension dimension,
        ChangeDecisionAction action)
    {
        if (action == ChangeDecisionAction.MarkEnded)
        {
            commitment.Lifecycle = CommitmentLifecycle.Ended;
            return;
        }

        if (dimension == CommitmentChangeDimension.Amount)
        {
            commitment.AmountMode = detection.Amount.ProposedMode
                ?? throw new InvalidOperationException("An eligible amount proposal must have an amount mode.");
            commitment.ExpectedAmount = detection.Amount.ProposedAmount;
            commitment.ExpectedMinimumAmount = detection.Amount.ProposedMinimumAmount;
            commitment.ExpectedMaximumAmount = detection.Amount.ProposedMaximumAmount;
            return;
        }

        if (dimension == CommitmentChangeDimension.Timing)
        {
            commitment.TimingKind = detection.Timing.ProposedTimingKind
                ?? throw new InvalidOperationException("An eligible timing proposal must have a timing kind.");
            commitment.ExpectedDayOfWeek = detection.Timing.ProposedDayOfWeek;
            commitment.ExpectedDay = detection.Timing.ProposedDay;
            commitment.ExpectedMonth = detection.Timing.ProposedMonth;
            commitment.WindowBeforeDays = detection.Timing.ProposedWindowBeforeDays
                ?? throw new InvalidOperationException("An eligible timing proposal must have a before window.");
            commitment.WindowAfterDays = detection.Timing.ProposedWindowAfterDays
                ?? throw new InvalidOperationException("An eligible timing proposal must have an after window.");
        }
    }

    private static bool TryParseChangeDimension(string? value, out CommitmentChangeDimension dimension)
    {
        dimension = default;
        return value is not null
            && Enum.GetNames<CommitmentChangeDimension>()
                .Any(name => name.Equals(value, StringComparison.OrdinalIgnoreCase))
            && Enum.TryParse(value, true, out dimension);
    }

    private static CommitmentChangeObservationResponse ToChangeObservationResponse(
        CommitmentChangeObservation observation,
        IReadOnlySet<int> importedExpenseIds) => new(
        observation.Expense.Id,
        observation.Expense.Date,
        FormatAmount(observation.Expense.Amount),
        observation.Expense.Description,
        observation.Expense.Category,
        importedExpenseIds.Contains(observation.Expense.Id) ? "sunflower_pdf" : "manual",
        observation.SlotAnchor,
        observation.TimingOffsetDays,
        observation.IsWithinTimingWindow);

    private static string EnumName<T>(T value) where T : struct, Enum =>
        value.ToString().ToLowerInvariant();

    private static string ChangeStateName(CommitmentChangeState value) => value switch
    {
        CommitmentChangeState.WithinExpectation => "within_expectation",
        CommitmentChangeState.IsolatedOutlier => "isolated_outlier",
        CommitmentChangeState.PossibleChange => "possible_change",
        CommitmentChangeState.ProposedChange => "proposed_change",
        CommitmentChangeState.NotSeenRecently => "not_seen_recently",
        CommitmentChangeState.PossiblyEnded => "possibly_ended",
        CommitmentChangeState.MatchingUnavailable => "matching_unavailable",
        _ => throw new InvalidOperationException($"Unsupported commitment change value '{value}'.")
    };

    private static string MatchingUnavailableReasonName(CommitmentMatchingUnavailableReason value) => value switch
    {
        CommitmentMatchingUnavailableReason.InsufficientConfirmationEvidence => "insufficient_confirmation_evidence",
        CommitmentMatchingUnavailableReason.InconsistentConfirmationIdentity => "inconsistent_confirmation_identity",
        CommitmentMatchingUnavailableReason.SharedActiveIdentity => "shared_active_identity",
        _ => throw new InvalidOperationException($"Unsupported matching-unavailable reason '{value}'.")
    };

    private static CommitmentEvidenceResponse ToEvidenceResponse(Expense expense, IReadOnlySet<int> importedExpenseIds) =>
        new(expense.Id, expense.Date, FormatAmount(expense.Amount), expense.Description, expense.Category,
            importedExpenseIds.Contains(expense.Id) ? "sunflower_pdf" : "manual");

    private static string FormatAmount(decimal amount) => amount.ToString("0.00", CultureInfo.InvariantCulture);

    private static string? FormatAmount(decimal? amount) =>
        amount?.ToString("0.00", CultureInfo.InvariantCulture);

    private static CommitmentOperation<Expectation> ValidateExpectation(ConfirmCommitmentRequest request) =>
        ValidateExpectation(
            request.Name, request.Category, request.Cadence, request.TimingKind,
            request.ExpectedDayOfWeek, request.ExpectedDay, request.ExpectedMonth,
            request.WindowBeforeDays, request.WindowAfterDays, request.AmountMode,
            request.ExpectedAmount, request.ExpectedMinimumAmount, request.ExpectedMaximumAmount);

    private static CommitmentOperation<Expectation> ValidateExpectation(UpdateCommitmentRequest request) =>
        ValidateExpectation(
            request.Name, request.Category, request.Cadence, request.TimingKind,
            request.ExpectedDayOfWeek, request.ExpectedDay, request.ExpectedMonth,
            request.WindowBeforeDays, request.WindowAfterDays, request.AmountMode,
            request.ExpectedAmount, request.ExpectedMinimumAmount, request.ExpectedMaximumAmount);

    private static CommitmentOperation<Expectation> ValidateExpectation(
        string? name,
        string? category,
        string? cadenceText,
        string? timingText,
        string? weekdayText,
        int? day,
        int? month,
        int windowBefore,
        int windowAfter,
        string? amountModeText,
        decimal? expectedAmount,
        decimal? minimumAmount,
        decimal? maximumAmount)
    {
        var normalizedName = ExpenseInputRules.NormalizeDescription(name);
        var normalizedCategory = ExpenseInputRules.NormalizeCategory(category);
        if (normalizedName.Length is 0 or > 500)
            return InvalidExpectation("name_invalid", "Name is required and must be 500 characters or fewer.");
        if (normalizedCategory.Length is 0 or > 100 || normalizedCategory == "other")
            return InvalidExpectation("category_invalid", "Category is invalid.");
        if (!TryParseEnumName(cadenceText, out CommitmentCadence cadence))
            return InvalidExpectation("cadence_invalid", "Cadence must be weekly, monthly, or yearly.");
        if (!TryParseEnumName(timingText, out CommitmentTimingKind timingKind))
            return InvalidExpectation("timing_invalid", "Timing kind is invalid.");
        DayOfWeek? weekday = null;
        if (weekdayText is not null)
        {
            if (!TryParseEnumName(weekdayText, out DayOfWeek parsedWeekday))
                return InvalidExpectation("timing_invalid", "Expected weekday is invalid.");
            weekday = parsedWeekday;
        }
        if (!IsValidTiming(cadence, timingKind, weekday, day, month) || windowBefore < 0 || windowAfter < 0)
            return InvalidExpectation("timing_invalid", "Timing fields do not match the selected cadence.");
        if (!TryParseEnumName(amountModeText, out CommitmentAmountMode amountMode)
            || !IsValidAmount(amountMode, expectedAmount, minimumAmount, maximumAmount))
            return InvalidExpectation("amount_invalid", "Amount fields do not match the selected amount mode.");
        return CommitmentOperation<Expectation>.Success(new Expectation(
            normalizedName, normalizedCategory, cadence, timingKind, weekday, day, month,
            windowBefore, windowAfter, amountMode, expectedAmount, minimumAmount, maximumAmount));
    }

    private static bool IsValidTiming(
        CommitmentCadence cadence,
        CommitmentTimingKind timing,
        DayOfWeek? weekday,
        int? day,
        int? month) =>
        cadence switch
        {
            CommitmentCadence.Weekly => timing == CommitmentTimingKind.Weekday
                && weekday is not null && day is null && month is null,
            CommitmentCadence.Monthly when timing == CommitmentTimingKind.DayOfMonth =>
                weekday is null && day is >= 1 and <= 31 && month is null,
            CommitmentCadence.Monthly when timing == CommitmentTimingKind.MonthEnd =>
                weekday is null && day is null && month is null,
            CommitmentCadence.Yearly => timing == CommitmentTimingKind.MonthAndDay
                && weekday is null && month is >= 1 and <= 12 && day is not null
                && day >= 1 && day <= DateTime.DaysInMonth(2000, month.Value),
            _ => false
        };

    private static bool IsValidAmount(
        CommitmentAmountMode mode,
        decimal? expected,
        decimal? minimum,
        decimal? maximum) => mode switch
    {
        CommitmentAmountMode.Fixed => IsValidMoney(expected) && minimum is null && maximum is null,
        CommitmentAmountMode.Range => expected is null && IsValidMoney(minimum) && IsValidMoney(maximum)
            && maximum >= minimum,
        _ => false
    };

    private static bool IsValidMoney(decimal? amount) =>
        amount is > 0m and <= ExpenseInputRules.MaximumAmount && decimal.Round(amount.Value, 2) == amount;

    private static void ApplyExpectation(Commitment commitment, Expectation values)
    {
        commitment.Name = values.Name;
        commitment.Category = values.Category;
        commitment.Cadence = values.Cadence;
        commitment.TimingKind = values.TimingKind;
        commitment.ExpectedDayOfWeek = values.ExpectedDayOfWeek;
        commitment.ExpectedDay = values.ExpectedDay;
        commitment.ExpectedMonth = values.ExpectedMonth;
        commitment.WindowBeforeDays = values.WindowBeforeDays;
        commitment.WindowAfterDays = values.WindowAfterDays;
        commitment.AmountMode = values.AmountMode;
        commitment.ExpectedAmount = values.ExpectedAmount;
        commitment.ExpectedMinimumAmount = values.ExpectedMinimumAmount;
        commitment.ExpectedMaximumAmount = values.ExpectedMaximumAmount;
    }

    private async Task<IDbContextTransaction?> BeginSerializableTransactionAsync(CancellationToken cancellationToken) =>
        context.Database.IsRelational()
            ? await context.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken)
            : null;

    private static Task CommitAsync(IDbContextTransaction? transaction, CancellationToken cancellationToken) =>
        transaction is null ? Task.CompletedTask : transaction.CommitAsync(cancellationToken);

    private static Task RollbackAsync(IDbContextTransaction? transaction) =>
        transaction is null ? Task.CompletedTask : transaction.RollbackAsync(CancellationToken.None);

    private static bool TryParseFingerprint(string? value, out byte[] fingerprint)
    {
        fingerprint = [];
        if (value is null || value.Length != 64) return false;
        try
        {
            fingerprint = Convert.FromHexString(value);
            return fingerprint.Length == 32;
        }
        catch (FormatException)
        {
            return false;
        }
    }

    private static bool TryParseEnumName<T>(string? value, out T parsed)
        where T : struct, Enum
    {
        parsed = default;
        return value is not null
            && Enum.GetNames<T>().Any(name => name.Equals(value, StringComparison.OrdinalIgnoreCase))
            && Enum.TryParse(value, true, out parsed);
    }

    private static string FingerprintKey(byte[] fingerprint) => Convert.ToHexStringLower(fingerprint);
    private static bool FingerprintsEqual(byte[] left, byte[] right) =>
        left.Length == right.Length && CryptographicOperations.FixedTimeEquals(left, right);
    private static bool IsConcurrencyConflict(Exception exception) =>
        exception is DbUpdateConcurrencyException
        || FindPostgresException(exception)?.SqlState is
            PostgresErrorCodes.UniqueViolation or PostgresErrorCodes.SerializationFailure;

    private static PostgresException? FindPostgresException(Exception? exception)
    {
        while (exception is not null)
        {
            if (exception is PostgresException postgres) return postgres;
            exception = exception.InnerException;
        }
        return null;
    }

    private static bool IsPaymentConflict(Exception exception) =>
        exception is DbUpdateConcurrencyException
        || FindPostgresException(exception)?.SqlState is
            PostgresErrorCodes.UniqueViolation or PostgresErrorCodes.SerializationFailure
            or PostgresErrorCodes.DeadlockDetected;

    private static CommitmentOperation<T> PaymentRequestInvalid<T>() =>
        CommitmentOperation<T>.Failure("payment_request_invalid", "Provide an expense and the due date to link.");
    private static CommitmentOperation<T> NotActive<T>() =>
        CommitmentOperation<T>.Failure("commitment_not_active", "Only an active commitment can record a payment.");
    private static CommitmentOperation<T> SlotUnavailable<T>() =>
        CommitmentOperation<T>.Failure("payment_slot_unavailable", "That payment is no longer due. Refresh and try again.");
    private static CommitmentOperation<T> ExpenseUnavailable<T>() =>
        CommitmentOperation<T>.Failure("payment_expense_unavailable", "That transaction is unavailable. Refresh and choose again.");
    private static CommitmentOperation<T> InvalidFingerprint<T>() =>
        CommitmentOperation<T>.Failure("fingerprint_invalid", "Candidate fingerprint is invalid.");
    private static CommitmentOperation<T> CandidateChanged<T>() =>
        CommitmentOperation<T>.Failure("candidate_changed", "The candidate changed or is no longer available.");
    private static CommitmentOperation<T> NotFound<T>() =>
        CommitmentOperation<T>.Failure("commitment_not_found", "Commitment was not found.");
    private static CommitmentOperation<bool> InvalidChangeFingerprint() =>
        CommitmentOperation<bool>.Failure("fingerprint_invalid", "Change proposal fingerprint is invalid.");
    private static CommitmentOperation<bool> InvalidChangeDimension() =>
        CommitmentOperation<bool>.Failure("dimension_invalid", "Dimension must be amount, timing, or missing.");
    private static CommitmentOperation<bool> ChangeProposalChanged() =>
        CommitmentOperation<bool>.Failure(
            "change_proposal_changed",
            "The change proposal changed or is no longer available.");
    private static CommitmentOperation<Expectation> InvalidExpectation(string code, string message) =>
        CommitmentOperation<Expectation>.Failure(code, message);

    private sealed record CandidateState(
        IReadOnlyList<CommitmentCandidate> Detected,
        HashSet<int> LinkedExpenseIds,
        IReadOnlyList<CommitmentCandidateDismissal> Dismissals,
        HashSet<int> ImportedExpenseIds);

    private sealed record DueInputs(
        List<Commitment> Commitments,
        List<Expense> Expenses,
        List<Expense> Later);

    private sealed record ChangeState(
        IReadOnlyList<Commitment> Commitments,
        IReadOnlyList<CommitmentChangeDetection> Detections,
        IReadOnlyList<CommitmentChangeDismissal> Dismissals,
        HashSet<int> ImportedExpenseIds,
        IReadOnlyList<CommitmentDueSlot> DueSlots);

    private enum ChangeDecisionAction
    {
        Accept,
        MarkEnded,
        Keep,
        Reconsider
    }

    private sealed record Expectation(
        string Name,
        string Category,
        CommitmentCadence Cadence,
        CommitmentTimingKind TimingKind,
        DayOfWeek? ExpectedDayOfWeek,
        int? ExpectedDay,
        int? ExpectedMonth,
        int WindowBeforeDays,
        int WindowAfterDays,
        CommitmentAmountMode AmountMode,
        decimal? ExpectedAmount,
        decimal? ExpectedMinimumAmount,
        decimal? ExpectedMaximumAmount);
}
