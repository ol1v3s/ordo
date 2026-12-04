using System.Data.Common;
using BudgetPlanner.Contracts.Home;

namespace BudgetPlanner.Home;

public sealed record HomeReadResult(HomeResponse? Response)
{
    public bool IsUnavailable => Response is null;
}

public interface IHomeReadService
{
    Task<HomeReadResult> GetAsync(
        string ownerId,
        DateOnly activityThroughDate,
        CancellationToken cancellationToken);
}

public interface IHomeActivityReader
{
    Task<HomeRecentActivitySectionResponse> ReadAsync(
        string ownerId,
        DateOnly throughDate,
        CancellationToken cancellationToken);
}

public sealed record HomePaycheckReadResult(
    HomeUpcomingSectionResponse Upcoming,
    HomePaycheckAttentionSectionResponse PaycheckAttention);

public interface IHomePaycheckReader
{
    Task<HomePaycheckReadResult> ReadAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken);
}

public sealed record HomeAttentionReadResult(
    HomeAttentionSectionResponse Attention,
    HomeCommitmentDueAttentionSectionResponse CommitmentDueAttention);

public interface IHomeAttentionReader
{
    Task<HomeAttentionReadResult> ReadAsync(
        string ownerId,
        DateOnly evaluatedOn,
        DateOnly activityThroughDate,
        CancellationToken cancellationToken);
}

public sealed class HomeReadService(
    IHomeAttentionReader attention,
    IHomeActivityReader activity,
    IHomePaycheckReader paychecks,
    TimeProvider clock,
    ILogger<HomeReadService> logger) : IHomeReadService
{
    public async Task<HomeReadResult> GetAsync(
        string ownerId,
        DateOnly activityThroughDate,
        CancellationToken cancellationToken)
    {
        var generatedAt = clock.GetUtcNow();
        var upcomingEvaluatedOn = DateOnly.FromDateTime(generatedAt.UtcDateTime);

        var (needsAttention, commitmentDue) = await ReadAttentionAsync(
            ownerId, upcomingEvaluatedOn, activityThroughDate, cancellationToken);
        var recentActivity = await ReadActivityAsync(ownerId, activityThroughDate, cancellationToken);
        var (comingUp, paycheckAttention) = await ReadPaychecksAsync(ownerId, upcomingEvaluatedOn, cancellationToken);

        if (needsAttention.Availability.State == "unavailable"
            && recentActivity.Items is null && comingUp.Items is null
            && paycheckAttention.Items is null
            && commitmentDue.Items is null)
            return new HomeReadResult(null);

        return new HomeReadResult(new HomeResponse(
            generatedAt,
            "USD",
            new HomeEvaluationsResponse(activityThroughDate, upcomingEvaluatedOn),
            needsAttention,
            recentActivity,
            comingUp,
            paycheckAttention,
            commitmentDue));
    }

    private async Task<(HomeAttentionSectionResponse, HomeCommitmentDueAttentionSectionResponse)> ReadAttentionAsync(
        string ownerId,
        DateOnly evaluatedOn,
        DateOnly activityThroughDate,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await attention.ReadAsync(ownerId, evaluatedOn, activityThroughDate, cancellationToken);
            return (result.Attention, result.CommitmentDueAttention);
        }
        catch (Exception exception) when (IsRecoverable(exception))
        {
            logger.LogWarning(
                "Home section {Section} is unavailable after {FailureType}.",
                "attention",
                exception.GetType().Name);
            return (
                HomeAttentionSectionResponse.Unavailable(evaluatedOn),
                HomeCommitmentDueAttentionSectionResponse.Unavailable(evaluatedOn));
        }
    }

    private async Task<HomeRecentActivitySectionResponse> ReadActivityAsync(
        string ownerId,
        DateOnly throughDate,
        CancellationToken cancellationToken)
    {
        try
        {
            return await activity.ReadAsync(ownerId, throughDate, cancellationToken);
        }
        catch (Exception exception) when (IsRecoverable(exception))
        {
            logger.LogWarning(
                "Home section {Section} is unavailable after {FailureType}.",
                "recent_activity",
                exception.GetType().Name);
            return new HomeRecentActivitySectionResponse(Unavailable(), null);
        }
    }

    private async Task<(HomeUpcomingSectionResponse, HomePaycheckAttentionSectionResponse)> ReadPaychecksAsync(
        string ownerId,
        DateOnly evaluatedOn,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await paychecks.ReadAsync(ownerId, evaluatedOn, cancellationToken);
            return (result.Upcoming, result.PaycheckAttention);
        }
        catch (Exception exception) when (IsRecoverable(exception))
        {
            logger.LogWarning(
                "Home section {Section} is unavailable after {FailureType}.",
                "upcoming",
                exception.GetType().Name);
            return (
                new HomeUpcomingSectionResponse(Unavailable(), SafeHorizon(evaluatedOn), null),
                HomePaycheckAttentionSectionResponse.Unavailable(evaluatedOn));
        }
    }

    private static bool IsRecoverable(Exception exception) =>
        exception is DbException or TimeoutException or HomeSectionUnavailableException;

    private static HomeSectionAvailabilityResponse Unavailable() =>
        new("unavailable", "source_unavailable");

    private static HomeUpcomingHorizonResponse SafeHorizon(DateOnly evaluatedOn)
    {
        try
        {
            return new(evaluatedOn, evaluatedOn.AddDays(13));
        }
        catch (ArgumentOutOfRangeException exception)
        {
            throw new InvalidOperationException("The captured Home evaluation date cannot form a 14-day horizon.", exception);
        }
    }
}

public sealed class HomeSectionUnavailableException : Exception
{
    public HomeSectionUnavailableException(string message, Exception innerException)
        : base(message, innerException) { }
}
