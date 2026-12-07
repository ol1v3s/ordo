using BudgetPlanner.Commitments;
using BudgetPlanner.Contracts.Commitments;
using BudgetPlanner.Data;
using BudgetPlanner.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace BudgetPlanner.Tests.Financial;

[Collection("Environment variable tests")]
[Trait("Category", "PostgreSQL")]
public sealed class PostgreSqlCommitmentPaymentLinkTests
{
    private static readonly DateOnly Slot = new(2026, 8, 10);
    private readonly FixedCommitmentTimeProvider _clock = new(new DateTimeOffset(2026, 8, 12, 12, 0, 0, TimeSpan.Zero));

    [PostgreSqlFact]
    public async Task Concurrent_links_to_one_due_slot_leave_one_winner()
    {
        await using var app = new PostgreSqlFinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("payment-race@example.com");
        var commitmentId = await SeedDueCommitmentAsync(app, owner.Id);
        var first = await app.SeedExpenseAsync(owner.Id, "CARD 1", 10m, new DateOnly(2026, 8, 11), "misc");
        var second = await app.SeedExpenseAsync(owner.Id, "CARD 2", 10m, new DateOnly(2026, 8, 9), "misc");

        var results = await Task.WhenAll(
            LinkAsync(app, owner.Id, commitmentId, first.Id),
            LinkAsync(app, owner.Id, commitmentId, second.Id));

        Assert.Single(results, value => value.IsSuccess && !value.Value!.AlreadyLinked);
        var loser = Assert.Single(results, value => !value.IsSuccess);
        Assert.Contains(loser.Error!.Code, new[] { "payment_conflict", "payment_slot_unavailable" });
        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Equal(1, await context.CommitmentOccurrences.CountAsync(value =>
            value.Kind == CommitmentOccurrenceKind.RecordedPayment));
    }

    [PostgreSqlFact]
    public async Task Concurrent_confirm_candidate_and_link_claim_one_expense_once()
    {
        await using var app = new PostgreSqlFinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("payment-confirm-race@example.com");
        var commitmentId = await SeedDueCommitmentAsync(app, owner.Id);
        Expense? shared = null;
        foreach (var month in new[] { 4, 5, 6, 7, 8 })
            shared = await app.SeedExpenseAsync(owner.Id, "streaming", 7m, new DateOnly(2026, month, 11), "fun");
        await using var readScope = app.Services.CreateAsyncScope();
        var candidates = await Service(readScope).GetCandidatesAsync(owner.Id, CancellationToken.None);
        var candidate = Assert.Single(candidates.Candidates);

        var confirm = Task.Run(async () =>
        {
            await using var scope = app.Services.CreateAsyncScope();
            return (await Service(scope).ConfirmAsync(owner.Id, new ConfirmCommitmentRequest(
                candidate.Fingerprint, "Streaming", "fun", candidate.Cadence, candidate.TimingKind,
                candidate.ExpectedDayOfWeek, candidate.ExpectedDay, candidate.ExpectedMonth,
                candidate.WindowBeforeDays, candidate.WindowAfterDays, "Fixed", 7m, null, null),
                CancellationToken.None)).IsSuccess;
        });
        var link = LinkAsync(app, owner.Id, commitmentId, shared!.Id);
        await Task.WhenAll(confirm, link);

        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Equal(1, await context.CommitmentOccurrences.CountAsync(value => value.ExpenseId == shared.Id));
        Assert.True(confirm.Result || link.Result.IsSuccess);
        if (!link.Result.IsSuccess)
            Assert.Contains(link.Result.Error!.Code, new[] { "payment_conflict", "payment_expense_unavailable" });
    }

    [PostgreSqlFact]
    public async Task Deleting_a_linked_expense_cascades_and_reopens_the_due_slot()
    {
        await using var app = new PostgreSqlFinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("payment-cascade@example.com");
        var commitmentId = await SeedDueCommitmentAsync(app, owner.Id);
        var chosen = await app.SeedExpenseAsync(owner.Id, "CARD 1", 10m, new DateOnly(2026, 8, 11), "misc");
        Assert.True((await LinkAsync(app, owner.Id, commitmentId, chosen.Id)).IsSuccess);

        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Equal("payment_slot_unavailable", (await Service(scope).ListPaymentCandidatesAsync(
            owner.Id, commitmentId, Slot, CancellationToken.None)).Error!.Code);
        await context.Database.ExecuteSqlInterpolatedAsync($"""DELETE FROM "Expenses" WHERE "Id" = {chosen.Id}""");

        Assert.False(await context.CommitmentOccurrences.AnyAsync(value => value.ExpenseId == chosen.Id));
        Assert.True((await Service(scope).ListPaymentCandidatesAsync(
            owner.Id, commitmentId, Slot, CancellationToken.None)).IsSuccess);
    }

    private Task<CommitmentOperation<CommitmentPaymentResponse>> LinkAsync(
        PostgreSqlFinancialApiTestApplication app, string ownerId, Guid commitmentId, int expenseId) =>
        Task.Run(async () =>
        {
            await using var scope = app.Services.CreateAsyncScope();
            return await Service(scope).LinkPaymentAsync(
                ownerId, commitmentId, new LinkCommitmentPaymentRequest(expenseId, Slot), CancellationToken.None);
        });

    private CommitmentService Service(AsyncServiceScope scope) => new(
        scope.ServiceProvider.GetRequiredService<BudgetContext>(),
        scope.ServiceProvider.GetRequiredService<ICommitmentDetector>(),
        new CommitmentChangeDetector(),
        _clock);

    private static async Task<Guid> SeedDueCommitmentAsync(PostgreSqlFinancialApiTestApplication app, string ownerId)
    {
        var evidence = new[]
        {
            await app.SeedExpenseAsync(ownerId, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(ownerId, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var commitment = new Commitment
        {
            Id = Guid.NewGuid(), OwnerId = ownerId, Name = "Membership", Category = "bills",
            Lifecycle = CommitmentLifecycle.Active, Cadence = CommitmentCadence.Monthly,
            TimingKind = CommitmentTimingKind.DayOfMonth, ExpectedDay = 10, WindowBeforeDays = 0, WindowAfterDays = 0,
            AmountMode = CommitmentAmountMode.Fixed, ExpectedAmount = 10m, CreatedAt = now, UpdatedAt = now,
            Occurrences = evidence.Select(expense => new CommitmentOccurrence
            {
                ExpenseId = expense.Id, Kind = CommitmentOccurrenceKind.ConfirmationEvidence, LinkedAt = now
            }).ToList()
        };
        context.Commitments.Add(commitment);
        await context.SaveChangesAsync();
        return commitment.Id;
    }
}
