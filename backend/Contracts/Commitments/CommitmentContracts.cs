namespace BudgetPlanner.Contracts.Commitments;

public sealed record CommitmentError(string Code, string Message);

public sealed record CommitmentEvidenceResponse(
    int ExpenseId,
    DateOnly Date,
    string Amount,
    string Description,
    string Category,
    string Source);

/// <summary>A transaction the owner linked as a payment. Read-only.</summary>
public sealed record CommitmentRecordedPaymentResponse(
    int ExpenseId,
    DateOnly Date,
    string Amount,
    string Description,
    string Category,
    string Source,
    DateOnly SlotAnchor);

public sealed record CommitmentCandidateResponse(
    string Fingerprint,
    string AlgorithmVersion,
    string Description,
    string Category,
    string Cadence,
    string TimingKind,
    string? ExpectedDayOfWeek,
    int? ExpectedDay,
    int? ExpectedMonth,
    int WindowBeforeDays,
    int WindowAfterDays,
    string ObservedAmountMode,
    string ObservedMedianAmount,
    string ObservedMinimumAmount,
    string ObservedMaximumAmount,
    DateOnly CoveredFrom,
    DateOnly CoveredTo,
    int OccurrenceCount,
    string EvidenceRule,
    IReadOnlyList<CommitmentEvidenceResponse> Evidence);

public sealed record CommitmentCandidatesResponse(
    IReadOnlyList<CommitmentCandidateResponse> Candidates,
    IReadOnlyList<CommitmentCandidateResponse> DismissedCandidates);

public sealed record CandidateDecisionRequest(string? Fingerprint);

public sealed record ConfirmCommitmentRequest(
    string? Fingerprint,
    string? Name,
    string? Category,
    string? Cadence,
    string? TimingKind,
    string? ExpectedDayOfWeek,
    int? ExpectedDay,
    int? ExpectedMonth,
    int WindowBeforeDays,
    int WindowAfterDays,
    string? AmountMode,
    decimal? ExpectedAmount,
    decimal? ExpectedMinimumAmount,
    decimal? ExpectedMaximumAmount);

public sealed record UpdateCommitmentRequest(
    string? Name,
    string? Category,
    string? Cadence,
    string? TimingKind,
    string? ExpectedDayOfWeek,
    int? ExpectedDay,
    int? ExpectedMonth,
    int WindowBeforeDays,
    int WindowAfterDays,
    string? AmountMode,
    decimal? ExpectedAmount,
    decimal? ExpectedMinimumAmount,
    decimal? ExpectedMaximumAmount);

public sealed record UpdateCommitmentLifecycleRequest(string? Lifecycle);

public sealed record CommitmentResponse(
    Guid Id,
    string Name,
    string Category,
    string Lifecycle,
    string Cadence,
    string TimingKind,
    string? ExpectedDayOfWeek,
    int? ExpectedDay,
    int? ExpectedMonth,
    int WindowBeforeDays,
    int WindowAfterDays,
    string AmountMode,
    decimal? ExpectedAmount,
    decimal? ExpectedMinimumAmount,
    decimal? ExpectedMaximumAmount,
    DateTime CreatedAt,
    DateTime UpdatedAt,
    IReadOnlyList<CommitmentEvidenceResponse> Evidence,
    IReadOnlyList<CommitmentRecordedPaymentResponse> Payments);

public sealed record ConfirmCommitmentResponse(
    CommitmentResponse Commitment,
    bool AlreadyConfirmed);

public sealed record CommitmentPaymentCandidateResponse(
    int ExpenseId,
    DateOnly Date,
    string Amount,
    string Description,
    string Category,
    string Source,
    int DaysFromAnchor,
    bool IsAmountExpected);

public sealed record CommitmentPaymentCandidatesResponse(
    Guid CommitmentId,
    DateOnly SlotAnchor,
    DateOnly WindowStart,
    DateOnly WindowEnd,
    IReadOnlyList<CommitmentPaymentCandidateResponse> Candidates);

public sealed record LinkCommitmentPaymentRequest(int? ExpenseId, DateOnly? SlotAnchor);

public sealed record CommitmentPaymentResponse(
    Guid CommitmentId,
    int ExpenseId,
    DateOnly SlotAnchor,
    bool AlreadyLinked);
