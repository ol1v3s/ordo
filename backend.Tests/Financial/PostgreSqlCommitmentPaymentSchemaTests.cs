using BudgetPlanner.Data;
using BudgetPlanner.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Xunit;

namespace BudgetPlanner.Tests.Financial;

[Collection("Environment variable tests")]
[Trait("Category", "PostgreSQL")]
public sealed class PostgreSqlCommitmentPaymentSchemaTests
{
    private const string PreviousMigration = "20261103150620_AddBudgetLimitUniqueness";
    private const string TargetMigration = "20261205024037_AddCommitmentRecordedPayments";

    [PostgreSqlFact]
    public async Task Migration_is_additive_preserves_evidence_and_leaves_no_pending_model_changes()
    {
        await using var app = new PostgreSqlFinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("commitment-payment-migration@example.com");
        var expense = await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills");
        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var migrator = context.GetService<IMigrator>();
        await migrator.MigrateAsync(PreviousMigration);
        var commitmentId = await SeedCommitmentAsync(context, owner.Id);
        await InsertLegacyEvidenceAsync(context, commitmentId, expense.Id);

        await migrator.MigrateAsync(TargetMigration);

        Assert.Equal(app.GetDefinedMigrations(), await app.GetAppliedMigrationsAsync());
        Assert.False(context.Database.HasPendingModelChanges());
        var occurrence = await context.CommitmentOccurrences.AsNoTracking().SingleAsync();
        Assert.Equal(CommitmentOccurrenceKind.ConfirmationEvidence, occurrence.Kind);
        Assert.Equal(expense.Id, occurrence.ExpenseId);
        Assert.Null(occurrence.SlotAnchor);

        var checks = await context.Database.SqlQueryRaw<string>(
            """
            SELECT pg_get_constraintdef(c.oid) AS "Value"
            FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
            WHERE t.relname = 'CommitmentOccurrences' AND c.contype = 'c'
              AND c.conname IN ('CK_CommitmentOccurrence_Kind', 'CK_CommitmentOccurrence_Slot')
            ORDER BY c.conname
            """).ToListAsync();
        Assert.Equal(2, checks.Count);
        Assert.Contains("RecordedPayment", checks[0], StringComparison.Ordinal);
        Assert.Contains("IS NOT NULL", checks[1], StringComparison.Ordinal);
        var index = await context.Database.SqlQueryRaw<string>(
            """
            SELECT indexdef AS "Value" FROM pg_indexes
            WHERE tablename = 'CommitmentOccurrences' AND indexname = 'UX_CommitmentOccurrences_Commitment_Slot'
            """).SingleAsync();
        Assert.Contains("UNIQUE", index, StringComparison.Ordinal);
        Assert.Contains("\"SlotAnchor\" IS NOT NULL", index, StringComparison.Ordinal);
    }

    [PostgreSqlFact]
    public async Task Checks_enforce_kind_and_slot_shape_and_one_payment_per_commitment_slot()
    {
        await using var app = new PostgreSqlFinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("commitment-payment-constraints@example.com");
        var expenses = new List<Expense>();
        for (var day = 1; day <= 6; day++)
            expenses.Add(await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 8, day), "bills"));
        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var commitmentId = await SeedCommitmentAsync(context, owner.Id);
        var secondCommitmentId = await SeedCommitmentAsync(context, owner.Id);
        var slot = new DateOnly(2026, 8, 10);

        Task Insert(Guid commitment, int expenseId, string kind, DateOnly? slotAnchor) =>
            context.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "CommitmentOccurrences" ("CommitmentId", "ExpenseId", "Kind", "SlotAnchor", "LinkedAt")
                VALUES ({commitment}, {expenseId}, {kind}, {slotAnchor}, {DateTime.UtcNow})
                """);

        await Insert(commitmentId, expenses[0].Id, "ConfirmationEvidence", null);
        await Insert(commitmentId, expenses[1].Id, "ConfirmationEvidence", null);
        await Insert(commitmentId, expenses[2].Id, "RecordedPayment", slot);
        await Insert(secondCommitmentId, expenses[3].Id, "RecordedPayment", slot);

        var duplicate = await Assert.ThrowsAsync<PostgresException>(() =>
            Insert(commitmentId, expenses[4].Id, "RecordedPayment", slot));
        Assert.Equal(PostgresErrorCodes.UniqueViolation, duplicate.SqlState);
        Assert.Equal("UX_CommitmentOccurrences_Commitment_Slot", duplicate.ConstraintName);

        foreach (var (kind, slotAnchor, constraint) in new (string, DateOnly?, string)[]
        {
            ("ConfirmationEvidence", slot.AddMonths(1), "CK_CommitmentOccurrence_Slot"),
            ("RecordedPayment", null, "CK_CommitmentOccurrence_Slot"),
            ("Other", null, "CK_CommitmentOccurrence_Kind")
        })
        {
            var invalid = await Assert.ThrowsAsync<PostgresException>(() =>
                Insert(commitmentId, expenses[5].Id, kind, slotAnchor));
            Assert.Equal(PostgresErrorCodes.CheckViolation, invalid.SqlState);
            Assert.Equal(constraint, invalid.ConstraintName);
        }

        var payments = await context.CommitmentOccurrences.AsNoTracking()
            .Where(value => value.Kind == CommitmentOccurrenceKind.RecordedPayment)
            .ToListAsync();
        Assert.Equal(2, payments.Count);
        Assert.All(payments, value => Assert.Equal(slot, value.SlotAnchor));
    }

    [PostgreSqlFact]
    public async Task Down_refuses_while_recorded_payments_exist_and_restores_the_old_check_once_clear()
    {
        await using var app = new PostgreSqlFinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("commitment-payment-down@example.com");
        var evidence = await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills");
        var paid = await app.SeedExpenseAsync(owner.Id, "BANK TEXT", 10m, new DateOnly(2026, 8, 10), "misc");
        await using var scope = app.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var migrator = context.GetService<IMigrator>();
        var commitmentId = await SeedCommitmentAsync(context, owner.Id);
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "CommitmentOccurrences" ("CommitmentId", "ExpenseId", "Kind", "SlotAnchor", "LinkedAt")
            VALUES ({commitmentId}, {evidence.Id}, 'ConfirmationEvidence', NULL, {DateTime.UtcNow}),
                   ({commitmentId}, {paid.Id}, 'RecordedPayment', {new DateOnly(2026, 8, 10)}, {DateTime.UtcNow})
            """);

        var failure = await Assert.ThrowsAnyAsync<Exception>(() => migrator.MigrateAsync(PreviousMigration));

        Assert.Contains("recorded payment links exist", failure.ToString(), StringComparison.Ordinal);
        Assert.Contains(TargetMigration, await context.Database.GetAppliedMigrationsAsync());
        Assert.Equal(2, await context.CommitmentOccurrences.CountAsync());

        await context.Database.ExecuteSqlRawAsync(
            "DELETE FROM \"CommitmentOccurrences\" WHERE \"Kind\" = 'RecordedPayment'");
        await migrator.MigrateAsync(PreviousMigration);

        Assert.DoesNotContain(TargetMigration, await context.Database.GetAppliedMigrationsAsync());
        var restored = await Assert.ThrowsAsync<PostgresException>(() =>
            context.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "CommitmentOccurrences" ("CommitmentId", "ExpenseId", "Kind", "LinkedAt")
                VALUES ({commitmentId}, {paid.Id}, 'RecordedPayment', {DateTime.UtcNow})
                """));
        Assert.Equal("CK_CommitmentOccurrence_Kind", restored.ConstraintName);

        await migrator.MigrateAsync(TargetMigration);
        Assert.Equal(app.GetDefinedMigrations(), await app.GetAppliedMigrationsAsync());
    }

    private static async Task<Guid> SeedCommitmentAsync(BudgetContext context, string ownerId)
    {
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var commitment = new Commitment
        {
            Id = Guid.NewGuid(),
            OwnerId = ownerId,
            Name = "Membership",
            Category = "bills",
            Lifecycle = CommitmentLifecycle.Active,
            Cadence = CommitmentCadence.Monthly,
            TimingKind = CommitmentTimingKind.DayOfMonth,
            ExpectedDay = 10,
            WindowBeforeDays = 0,
            WindowAfterDays = 0,
            AmountMode = CommitmentAmountMode.Fixed,
            ExpectedAmount = 10m,
            CreatedAt = now,
            UpdatedAt = now
        };
        context.Commitments.Add(commitment);
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        return commitment.Id;
    }

    private static Task InsertLegacyEvidenceAsync(BudgetContext context, Guid commitmentId, int expenseId) =>
        context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "CommitmentOccurrences" ("CommitmentId", "ExpenseId", "Kind", "LinkedAt")
            VALUES ({commitmentId}, {expenseId}, 'ConfirmationEvidence', {DateTime.UtcNow})
            """);
}
