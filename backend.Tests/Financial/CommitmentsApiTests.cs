using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using BudgetPlanner.Data;
using BudgetPlanner.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

namespace BudgetPlanner.Tests.Financial;

[Collection("Environment variable tests")]
public sealed class CommitmentsApiTests
{
    [Fact]
    public async Task Endpoints_require_authentication()
    {
        await using var app = new FinancialApiTestApplication();
        using var client = app.CreateTestClient();

        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/commitment-candidates")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/commitments")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/commitment-changes")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await client.PostAsJsonAsync("/api/commitment-candidates/dismiss", new { fingerprint = new string('0', 64) })).StatusCode);
        foreach (var path in new[]
        {
            $"/api/commitment-changes/{Guid.NewGuid()}/amount/accept",
            $"/api/commitment-changes/{Guid.NewGuid()}/timing/accept",
            $"/api/commitment-changes/{Guid.NewGuid()}/missing/mark-ended",
            $"/api/commitment-changes/{Guid.NewGuid()}/amount/keep",
            $"/api/commitment-changes/{Guid.NewGuid()}/amount/reconsider"
        })
            Assert.Equal(HttpStatusCode.Unauthorized,
                (await client.PostAsJsonAsync(path, new { fingerprint = new string('0', 64) })).StatusCode);
    }

    [Fact]
    public async Task Change_read_is_self_contained_owner_scoped_explainable_and_deterministic()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("change-owner@example.com");
        using var other = await app.CreateAuthenticatedUserAsync("change-other@example.com");

        var confirmation = new List<Expense>();
        foreach (var date in new[] { new DateOnly(2026, 5, 10), new DateOnly(2026, 6, 10), new DateOnly(2026, 7, 10) })
            confirmation.Add(await app.SeedExpenseAsync(owner.Id, "  Membership  ", 10m, date, " Bills "));
        var observations = new List<Expense>();
        foreach (var date in new[] { new DateOnly(2026, 8, 12), new DateOnly(2026, 9, 12), new DateOnly(2026, 10, 12) })
            observations.Add(await app.SeedExpenseAsync(owner.Id, "membership", 12m, date, "bills"));
        await SeedImportedProvenanceAsync(app, owner.Id, observations[0].Id);
        await SeedImportedProvenanceAsync(app, other.Id, observations[1].Id);
        var changedId = await SeedCommitmentAsync(
            app, owner.Id, confirmation, name: "Edited display name", category: "custom display");

        var missingConfirmation = new List<Expense>();
        foreach (var date in new[] { new DateOnly(2026, 5, 20), new DateOnly(2026, 6, 20), new DateOnly(2026, 7, 20) })
            missingConfirmation.Add(await app.SeedExpenseAsync(owner.Id, "insurance", 25m, date, "bills"));
        var missingId = await SeedCommitmentAsync(
            app, owner.Id, missingConfirmation, name: "Insurance", expectedDay: 20, expectedAmount: 25m);

        var otherEvidence = new[]
        {
            await app.SeedExpenseAsync(other.Id, "FOREIGN SECRET", 999m, new DateOnly(2026, 6, 10), "private"),
            await app.SeedExpenseAsync(other.Id, "FOREIGN SECRET", 999m, new DateOnly(2026, 7, 10), "private")
        };
        await SeedCommitmentAsync(app, other.Id, otherEvidence, name: "FOREIGN COMMITMENT", category: "private");

        var first = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");
        var second = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");

        Assert.Equal("2026-10-29", first.GetProperty("evaluatedOn").GetString());
        var changes = first.GetProperty("changes").EnumerateArray().ToDictionary(
            value => value.GetProperty("commitment").GetProperty("id").GetGuid());
        Assert.Equal(2, changes.Count);
        var changed = changes[changedId];
        var snapshot = changed.GetProperty("commitment");
        Assert.Equal("Edited display name", snapshot.GetProperty("name").GetString());
        Assert.Equal("custom display", snapshot.GetProperty("category").GetString());
        Assert.Equal("active", snapshot.GetProperty("lifecycle").GetString());
        Assert.Equal("monthly", snapshot.GetProperty("cadence").GetString());
        Assert.Equal("dayofmonth", snapshot.GetProperty("timingKind").GetString());
        Assert.Equal(10, snapshot.GetProperty("expectedDay").GetInt32());
        Assert.Equal("fixed", snapshot.GetProperty("amountMode").GetString());
        Assert.Equal(10m, snapshot.GetProperty("expectedAmount").GetDecimal());
        Assert.Equal(JsonValueKind.Null, snapshot.GetProperty("expectedDayOfWeek").ValueKind);
        Assert.Equal(JsonValueKind.Null, snapshot.GetProperty("expectedMonth").ValueKind);
        Assert.Equal(0, snapshot.GetProperty("windowBeforeDays").GetInt32());
        Assert.Equal(0, snapshot.GetProperty("windowAfterDays").GetInt32());
        Assert.Equal(JsonValueKind.Null, snapshot.GetProperty("expectedMinimumAmount").ValueKind);
        Assert.Equal(JsonValueKind.Null, snapshot.GetProperty("expectedMaximumAmount").ValueKind);
        Assert.Equal(
            new[]
            {
                "amountMode", "cadence", "category", "expectedAmount", "expectedDay", "expectedDayOfWeek",
                "expectedMaximumAmount", "expectedMinimumAmount", "expectedMonth", "id", "lifecycle", "name",
                "timingKind", "windowAfterDays", "windowBeforeDays"
            },
            snapshot.EnumerateObject().Select(value => value.Name).OrderBy(value => value));
        Assert.False(snapshot.TryGetProperty("updatedAt", out _));
        Assert.Equal("commitment-change-v1", changed.GetProperty("algorithmVersion").GetString());
        Assert.True(changed.GetProperty("isMatchingAvailable").GetBoolean());
        Assert.Equal(JsonValueKind.Null, changed.GetProperty("unavailableReason").ValueKind);
        Assert.Equal("membership", changed.GetProperty("normalizedDescription").GetString());
        Assert.Equal("bills", changed.GetProperty("canonicalCategory").GetString());

        var emitted = changed.GetProperty("observations").EnumerateArray().ToArray();
        Assert.Equal(3, emitted.Length);
        Assert.Equal(observations[0].Id, emitted[0].GetProperty("expenseId").GetInt32());
        Assert.Equal("2026-08-12", emitted[0].GetProperty("date").GetString());
        Assert.Equal("12.00", emitted[0].GetProperty("amount").GetString());
        Assert.Equal("membership", emitted[0].GetProperty("description").GetString());
        Assert.Equal("bills", emitted[0].GetProperty("category").GetString());
        Assert.Equal("sunflower_pdf", emitted[0].GetProperty("source").GetString());
        Assert.Equal("2026-08-10", emitted[0].GetProperty("slotAnchor").GetString());
        Assert.Equal(2, emitted[0].GetProperty("timingOffsetDays").GetInt32());
        Assert.False(emitted[0].GetProperty("isWithinTimingWindow").GetBoolean());
        Assert.All(emitted.Skip(1), value => Assert.Equal("manual", value.GetProperty("source").GetString()));
        var amount = changed.GetProperty("amount");
        Assert.Equal("proposed_change", amount.GetProperty("state").GetString());
        Assert.Equal("pending", amount.GetProperty("decisionState").GetString());
        Assert.Equal("fixed", amount.GetProperty("proposedMode").GetString());
        Assert.Equal("12.00", amount.GetProperty("proposedAmount").GetString());
        Assert.Equal(JsonValueKind.Null, amount.GetProperty("proposedMinimumAmount").ValueKind);
        Assert.Equal(JsonValueKind.Null, amount.GetProperty("proposedMaximumAmount").ValueKind);
        Assert.Equal("12.00", amount.GetProperty("observedMedianAmount").GetString());
        Assert.Equal(64, amount.GetProperty("fingerprint").GetString()!.Length);
        Assert.Equal(observations.Select(value => value.Id),
            amount.GetProperty("evidenceExpenseIds").EnumerateArray().Select(value => value.GetInt32()));
        var timing = changed.GetProperty("timing");
        Assert.Equal("proposed_change", timing.GetProperty("state").GetString());
        Assert.Equal("pending", timing.GetProperty("decisionState").GetString());
        Assert.Equal("dayofmonth", timing.GetProperty("proposedTimingKind").GetString());
        Assert.Equal(12, timing.GetProperty("proposedDay").GetInt32());
        Assert.Equal(0, timing.GetProperty("proposedWindowBeforeDays").GetInt32());
        Assert.Equal(0, timing.GetProperty("proposedWindowAfterDays").GetInt32());
        Assert.Equal(64, timing.GetProperty("fingerprint").GetString()!.Length);
        Assert.Equal(observations.Select(value => value.Id),
            timing.GetProperty("evidenceExpenseIds").EnumerateArray().Select(value => value.GetInt32()));

        var missing = changes[missingId].GetProperty("missing");
        Assert.Equal("possibly_ended", missing.GetProperty("state").GetString());
        Assert.Equal("pending", missing.GetProperty("decisionState").GetString());
        Assert.Equal(3, missing.GetProperty("missedSlotAnchors").GetArrayLength());
        Assert.Equal(
            new[] { "2026-08-20", "2026-09-20", "2026-10-20" },
            missing.GetProperty("missedSlotAnchors").EnumerateArray().Select(value => value.GetString()));
        Assert.Equal(64, missing.GetProperty("fingerprint").GetString()!.Length);
        Assert.Equal(
            amount.GetProperty("fingerprint").GetString(),
            second.GetProperty("changes").EnumerateArray()
                .Single(value => value.GetProperty("commitment").GetProperty("id").GetGuid() == changedId)
                .GetProperty("amount").GetProperty("fingerprint").GetString());
        Assert.DoesNotContain("FOREIGN", first.ToString(), StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("private", first.ToString(), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Change_read_returns_all_matching_unavailable_reasons_as_data()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 29, 12, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("unavailable@example.com");

        var one = await app.SeedExpenseAsync(owner.Id, "single", 10m, new DateOnly(2026, 7, 10), "bills");
        var insufficientId = await SeedCommitmentAsync(app, owner.Id, [one], name: "Insufficient");
        var inconsistentId = await SeedCommitmentAsync(app, owner.Id,
            [
                await app.SeedExpenseAsync(owner.Id, "first", 10m, new DateOnly(2026, 6, 10), "bills"),
                await app.SeedExpenseAsync(owner.Id, "second", 10m, new DateOnly(2026, 7, 10), "bills")
            ], name: "Inconsistent");
        var sharedAId = await SeedCommitmentAsync(app, owner.Id,
            [
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 4, 10), "bills"),
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 5, 10), "bills")
            ], name: "Shared A");
        var sharedBId = await SeedCommitmentAsync(app, owner.Id,
            [
                await app.SeedExpenseAsync(owner.Id, " SHARED ", 10m, new DateOnly(2026, 6, 10), " BILLS "),
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 7, 10), "bills")
            ], name: "Shared B");

        var body = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");
        var changes = body.GetProperty("changes").EnumerateArray().ToDictionary(
            value => value.GetProperty("commitment").GetProperty("id").GetGuid());

        AssertUnavailable(changes[insufficientId], "insufficient_confirmation_evidence");
        AssertUnavailable(changes[inconsistentId], "inconsistent_confirmation_identity");
        AssertUnavailable(changes[sharedAId], "shared_active_identity");
        AssertUnavailable(changes[sharedBId], "shared_active_identity");
    }

    [Fact]
    public async Task Change_read_withholds_inactive_commitments_and_excludes_their_confirmation_expenses()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 29, 12, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("lifecycle-change@example.com");

        var activeId = await SeedCommitmentAsync(app, owner.Id,
            [
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 4, 10), "bills"),
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 5, 10), "bills")
            ], name: "Active");
        await SeedCommitmentAsync(app, owner.Id,
            [
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 6, 10), "bills"),
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 7, 10), "bills")
            ], name: "Paused", lifecycle: CommitmentLifecycle.Paused);
        await SeedCommitmentAsync(app, owner.Id,
            [
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 3, 10), "bills"),
                await app.SeedExpenseAsync(owner.Id, "shared", 10m, new DateOnly(2026, 8, 10), "bills")
            ], name: "Ended", lifecycle: CommitmentLifecycle.Ended);

        var body = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");
        var change = Assert.Single(body.GetProperty("changes").EnumerateArray());

        Assert.Equal(activeId, change.GetProperty("commitment").GetProperty("id").GetGuid());
        Assert.True(change.GetProperty("isMatchingAvailable").GetBoolean());
        Assert.Empty(change.GetProperty("observations").EnumerateArray());
    }

    [Fact]
    public async Task Change_read_fails_closed_for_foreign_linked_confirmation_evidence()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 29, 12, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("foreign-link-owner@example.com");
        using var other = await app.CreateAuthenticatedUserAsync("foreign-link-other@example.com");
        var foreign = new[]
        {
            await app.SeedExpenseAsync(other.Id, "FOREIGN DESCRIPTION", 50m, new DateOnly(2026, 6, 10), "SECRET CATEGORY"),
            await app.SeedExpenseAsync(other.Id, "FOREIGN DESCRIPTION", 50m, new DateOnly(2026, 7, 10), "SECRET CATEGORY")
        };
        await SeedCommitmentAsync(app, owner.Id, foreign, name: "Owner display");

        var body = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");
        var change = Assert.Single(body.GetProperty("changes").EnumerateArray());

        AssertUnavailable(change, "insufficient_confirmation_evidence");
        Assert.DoesNotContain("FOREIGN DESCRIPTION", body.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("SECRET CATEGORY", body.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Change_read_recomputes_after_expense_edit_and_delete_without_persisting_derived_state()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 29, 12, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("change-recompute@example.com");
        var confirmation = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        await SeedCommitmentAsync(app, owner.Id, confirmation);
        var observed = await app.SeedExpenseAsync(owner.Id, "membership", 12m, new DateOnly(2026, 8, 10), "bills");

        var first = Assert.Single((await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes"))
            .GetProperty("changes").EnumerateArray());
        var firstFingerprint = first.GetProperty("amount").GetProperty("fingerprint").GetString();
        using var update = await owner.Client.PutAsJsonAsync($"/api/expenses/{observed.Id}", new
        {
            id = observed.Id,
            description = observed.Description,
            amount = 13m,
            date = observed.Date.ToString("yyyy-MM-dd"),
            category = observed.Category
        });
        update.EnsureSuccessStatusCode();
        var edited = Assert.Single((await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes"))
            .GetProperty("changes").EnumerateArray());
        Assert.NotEqual(firstFingerprint, edited.GetProperty("amount").GetProperty("fingerprint").GetString());

        Assert.Equal(HttpStatusCode.NoContent, (await owner.Client.DeleteAsync($"/api/expenses/{observed.Id}")).StatusCode);
        var deleted = Assert.Single((await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes"))
            .GetProperty("changes").EnumerateArray());
        Assert.Empty(deleted.GetProperty("observations").EnumerateArray());
        Assert.Equal("within_expectation", deleted.GetProperty("amount").GetProperty("state").GetString());
        Assert.Equal(JsonValueKind.Null, deleted.GetProperty("amount").GetProperty("fingerprint").ValueKind);

        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Equal(2, await context.CommitmentOccurrences.CountAsync());
    }

    [Fact]
    public async Task Recorded_payment_rows_are_excluded_from_evidence_and_fill_their_slot_in_change_reads()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 29, 12, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("recorded-payment-inert@example.com");
        var confirmation = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(app, owner.Id, confirmation);
        var payment = await app.SeedExpenseAsync(owner.Id, "BANK TEXT 123", 10m, new DateOnly(2026, 8, 10), "misc");
        var beforeChanges = (await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes")).ToString();

        using (var scope = app.Services.CreateScope())
        {
            var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
            context.CommitmentOccurrences.Add(new CommitmentOccurrence
            {
                CommitmentId = commitmentId,
                ExpenseId = payment.Id,
                Kind = CommitmentOccurrenceKind.RecordedPayment,
                SlotAnchor = new DateOnly(2026, 8, 10),
                LinkedAt = new DateTime(2026, 8, 29, 0, 0, 0, DateTimeKind.Utc)
            });
            await context.SaveChangesAsync();
        }

        var commitment = Assert.Single((await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitments"))
            .EnumerateArray());
        var evidenceIds = commitment.GetProperty("evidence").EnumerateArray()
            .Select(value => value.GetProperty("expenseId").GetInt32()).ToArray();
        Assert.Equal(confirmation.Select(value => value.Id), evidenceIds);
        Assert.NotEqual(beforeChanges,
            (await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes")).ToString());
        var missing = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("missing");
        Assert.Empty(missing.GetProperty("missedSlotAnchors").EnumerateArray());
    }

    [Fact]
    public async Task Change_read_without_active_commitments_returns_dated_empty_collection()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 29, 12, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("empty-changes@example.com");

        var body = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");

        Assert.Equal("2026-08-29", body.GetProperty("evaluatedOn").GetString());
        Assert.Empty(body.GetProperty("changes").EnumerateArray());
    }

    [Fact]
    public async Task Keep_and_reconsider_are_exact_idempotent_owner_scoped_decisions()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("keep-change-owner@example.com");
        using var other = await app.CreateAuthenticatedUserAsync("keep-change-other@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 5, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(app, owner.Id, evidence);
        foreach (var date in new[] { new DateOnly(2026, 8, 10), new DateOnly(2026, 9, 10), new DateOnly(2026, 10, 10) })
            await app.SeedExpenseAsync(owner.Id, "membership", 12m, date, "bills");
        var amount = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("amount");
        var fingerprint = amount.GetProperty("fingerprint").GetString()!;

        foreach (var path in new[]
        {
            $"/api/commitment-changes/{commitmentId}/amount/accept",
            $"/api/commitment-changes/{commitmentId}/timing/accept",
            $"/api/commitment-changes/{commitmentId}/missing/mark-ended",
            $"/api/commitment-changes/{commitmentId}/amount/keep",
            $"/api/commitment-changes/{commitmentId}/amount/reconsider"
        })
            Assert.Equal(HttpStatusCode.NotFound,
                (await other.Client.PostAsJsonAsync(path, new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/unknown/keep", new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/keep", new { fingerprint = "invalid" })).StatusCode);

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/keep", new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/keep", new { fingerprint })).StatusCode);
        var kept = ChangeFor(await GetChangesAsync(owner.Client), commitmentId);
        Assert.Equal("kept", kept.GetProperty("amount").GetProperty("decisionState").GetString());
        Assert.Equal(JsonValueKind.Null, kept.GetProperty("timing").GetProperty("decisionState").ValueKind);

        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/reconsider",
                new { fingerprint = new string('f', 64) })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/reconsider", new { fingerprint })).StatusCode);
        Assert.Equal("pending", ChangeFor(await GetChangesAsync(owner.Client), commitmentId)
            .GetProperty("amount").GetProperty("decisionState").GetString());
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/reconsider", new { fingerprint })).StatusCode);

        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Empty(await context.CommitmentChangeDismissals.ToListAsync());
    }

    [Fact]
    public async Task Changed_evidence_resurfaces_a_kept_assessment_and_leaves_the_old_record_inert()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("resurface-change@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 5, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(app, owner.Id, evidence);
        var observations = new List<Expense>();
        foreach (var date in new[] { new DateOnly(2026, 8, 10), new DateOnly(2026, 9, 10), new DateOnly(2026, 10, 10) })
            observations.Add(await app.SeedExpenseAsync(owner.Id, "membership", 12m, date, "bills"));
        var originalFingerprint = ChangeFor(await GetChangesAsync(owner.Client), commitmentId)
            .GetProperty("amount").GetProperty("fingerprint").GetString()!;
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/keep",
                new { fingerprint = originalFingerprint })).StatusCode);

        using (var update = await owner.Client.PutAsJsonAsync($"/api/expenses/{observations[^1].Id}", new
        {
            id = observations[^1].Id,
            description = observations[^1].Description,
            amount = 13m,
            date = observations[^1].Date.ToString("yyyy-MM-dd"),
            category = observations[^1].Category
        }))
            update.EnsureSuccessStatusCode();
        var current = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("amount");

        Assert.NotEqual(originalFingerprint, current.GetProperty("fingerprint").GetString());
        Assert.Equal("pending", current.GetProperty("decisionState").GetString());
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/reconsider",
                new { fingerprint = originalFingerprint })).StatusCode);
        using var scope = app.Services.CreateScope();
        var dismissal = Assert.Single(await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .CommitmentChangeDismissals.AsNoTracking().ToListAsync());
        Assert.Equal(Convert.FromHexString(originalFingerprint), dismissal.EvidenceFingerprint);
    }

    [Fact]
    public async Task Accept_amount_and_timing_recompute_and_mutate_only_the_selected_baseline()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("accept-change@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 5, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(
            app, owner.Id, evidence, name: "Custom name", category: "custom category");
        foreach (var date in new[] { new DateOnly(2026, 8, 12), new DateOnly(2026, 9, 12), new DateOnly(2026, 10, 12) })
            await app.SeedExpenseAsync(owner.Id, "membership", 12m, date, "bills");
        var initial = ChangeFor(await GetChangesAsync(owner.Client), commitmentId);
        var amountFingerprint = initial.GetProperty("amount").GetProperty("fingerprint").GetString()!;
        var initialTimingFingerprint = initial.GetProperty("timing").GetProperty("fingerprint").GetString()!;

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/accept",
                new { fingerprint = amountFingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/accept",
                new { fingerprint = amountFingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/timing/accept",
                new { fingerprint = initialTimingFingerprint })).StatusCode);

        var afterAmount = ChangeFor(await GetChangesAsync(owner.Client), commitmentId);
        var timingFingerprint = afterAmount.GetProperty("timing").GetProperty("fingerprint").GetString()!;
        Assert.NotEqual(initialTimingFingerprint, timingFingerprint);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/timing/accept",
                new { fingerprint = timingFingerprint })).StatusCode);

        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var persisted = await context.Commitments.SingleAsync(value => value.Id == commitmentId);
        Assert.Equal("Custom name", persisted.Name);
        Assert.Equal("custom category", persisted.Category);
        Assert.Equal(CommitmentLifecycle.Active, persisted.Lifecycle);
        Assert.Equal(CommitmentCadence.Monthly, persisted.Cadence);
        Assert.Equal(CommitmentAmountMode.Fixed, persisted.AmountMode);
        Assert.Equal(12m, persisted.ExpectedAmount);
        Assert.Null(persisted.ExpectedMinimumAmount);
        Assert.Null(persisted.ExpectedMaximumAmount);
        Assert.Equal(CommitmentTimingKind.DayOfMonth, persisted.TimingKind);
        Assert.Equal(12, persisted.ExpectedDay);
        Assert.Equal(0, persisted.WindowBeforeDays);
        Assert.Equal(0, persisted.WindowAfterDays);
        Assert.True(persisted.UpdatedAt > new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc));
    }

    [Fact]
    public async Task Accept_amount_copies_a_proposed_range_and_clears_the_fixed_value()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("accept-range-change@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 5, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(app, owner.Id, evidence);
        foreach (var observation in new[]
                 {
                     (Date: new DateOnly(2026, 8, 10), Amount: 12m),
                     (Date: new DateOnly(2026, 9, 10), Amount: 15m),
                     (Date: new DateOnly(2026, 10, 10), Amount: 13m)
                 })
            await app.SeedExpenseAsync(owner.Id, "membership", observation.Amount, observation.Date, "bills");
        var amount = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("amount");
        Assert.Equal("range", amount.GetProperty("proposedMode").GetString());
        var fingerprint = amount.GetProperty("fingerprint").GetString()!;

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/amount/accept", new { fingerprint })).StatusCode);

        using var scope = app.Services.CreateScope();
        var persisted = await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .Commitments.SingleAsync(value => value.Id == commitmentId);
        Assert.Equal(CommitmentAmountMode.Range, persisted.AmountMode);
        Assert.Null(persisted.ExpectedAmount);
        Assert.Equal(12m, persisted.ExpectedMinimumAmount);
        Assert.Equal(15m, persisted.ExpectedMaximumAmount);
        Assert.Equal(10, persisted.ExpectedDay);
        Assert.Equal(CommitmentLifecycle.Active, persisted.Lifecycle);
    }

    [Theory]
    [InlineData("weekly")]
    [InlineData("month_end")]
    [InlineData("yearly")]
    public async Task Accept_timing_copies_each_supported_proposal_shape_without_changing_cadence_or_amount(
        string scenario)
    {
        var now = scenario == "weekly"
            ? new DateTimeOffset(2026, 10, 22, 18, 0, 0, TimeSpan.Zero)
            : scenario == "yearly"
                ? new DateTimeOffset(2026, 3, 10, 18, 0, 0, TimeSpan.Zero)
                : new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero);
        var cadence = scenario switch
        {
            "weekly" => CommitmentCadence.Weekly,
            "yearly" => CommitmentCadence.Yearly,
            _ => CommitmentCadence.Monthly
        };
        var timingKind = scenario switch
        {
            "weekly" => CommitmentTimingKind.Weekday,
            "yearly" => CommitmentTimingKind.MonthAndDay,
            _ => CommitmentTimingKind.MonthEnd
        };
        var evidenceDates = scenario switch
        {
            "weekly" => new[] { new DateOnly(2026, 9, 21), new DateOnly(2026, 9, 28) },
            "yearly" => new[] { new DateOnly(2022, 2, 28), new DateOnly(2023, 2, 28) },
            _ => new[] { new DateOnly(2026, 6, 30), new DateOnly(2026, 7, 31) }
        };
        var observationDates = scenario switch
        {
            "weekly" => new[] { new DateOnly(2026, 10, 7), new DateOnly(2026, 10, 14), new DateOnly(2026, 10, 21) },
            "yearly" => new[] { new DateOnly(2024, 3, 2), new DateOnly(2025, 3, 2), new DateOnly(2026, 3, 2) },
            _ => new[] { new DateOnly(2026, 8, 28), new DateOnly(2026, 9, 27), new DateOnly(2026, 10, 28) }
        };
        await using var app = new ClockedCommitmentFinancialApiTestApplication(new FixedCommitmentTimeProvider(now));
        using var owner = await app.CreateAuthenticatedUserAsync($"accept-{scenario}-change@example.com");
        var evidence = new List<Expense>();
        foreach (var date in evidenceDates)
            evidence.Add(await app.SeedExpenseAsync(owner.Id, scenario, 10m, date, "bills"));
        var commitmentId = await SeedCommitmentAsync(
            app,
            owner.Id,
            evidence,
            name: $"{scenario} display",
            expectedDay: scenario == "yearly" ? 28 : 10,
            cadence: cadence,
            timingKind: timingKind,
            expectedDayOfWeek: scenario == "weekly" ? DayOfWeek.Monday : null,
            expectedMonth: scenario == "yearly" ? 2 : null);
        foreach (var date in observationDates)
            await app.SeedExpenseAsync(owner.Id, scenario, 10m, date, "bills");
        var timing = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("timing");
        Assert.Equal("proposed_change", timing.GetProperty("state").GetString());
        var fingerprint = timing.GetProperty("fingerprint").GetString()!;

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/timing/accept", new { fingerprint })).StatusCode);

        using var scope = app.Services.CreateScope();
        var persisted = await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .Commitments.SingleAsync(value => value.Id == commitmentId);
        Assert.Equal(timing.GetProperty("proposedTimingKind").GetString(),
            persisted.TimingKind.ToString().ToLowerInvariant());
        Assert.Equal(NullableEnumName(persisted.ExpectedDayOfWeek),
            NullableString(timing.GetProperty("proposedDayOfWeek")));
        Assert.Equal(persisted.ExpectedDay, NullableInt(timing.GetProperty("proposedDay")));
        Assert.Equal(persisted.ExpectedMonth, NullableInt(timing.GetProperty("proposedMonth")));
        Assert.Equal(timing.GetProperty("proposedWindowBeforeDays").GetInt32(), persisted.WindowBeforeDays);
        Assert.Equal(timing.GetProperty("proposedWindowAfterDays").GetInt32(), persisted.WindowAfterDays);
        Assert.Equal(cadence, persisted.Cadence);
        Assert.Equal(CommitmentAmountMode.Fixed, persisted.AmountMode);
        Assert.Equal(10m, persisted.ExpectedAmount);
        Assert.Equal(CommitmentLifecycle.Active, persisted.Lifecycle);
        Assert.Equal($"{scenario} display", persisted.Name);
    }

    [Fact]
    public async Task Stale_accept_is_rejected_after_evidence_changes_without_mutating_commitment()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("stale-change@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 5, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(app, owner.Id, evidence);
        var observations = new List<Expense>();
        foreach (var date in new[] { new DateOnly(2026, 8, 10), new DateOnly(2026, 9, 10), new DateOnly(2026, 10, 10) })
            observations.Add(await app.SeedExpenseAsync(owner.Id, "membership", 12m, date, "bills"));
        var fingerprint = ChangeFor(await GetChangesAsync(owner.Client), commitmentId)
            .GetProperty("amount").GetProperty("fingerprint").GetString()!;

        using (var update = await owner.Client.PutAsJsonAsync($"/api/expenses/{observations[^1].Id}", new
        {
            id = observations[^1].Id,
            description = observations[^1].Description,
            amount = 13m,
            date = observations[^1].Date.ToString("yyyy-MM-dd"),
            category = observations[^1].Category
        }))
            update.EnsureSuccessStatusCode();
        var response = await owner.Client.PostAsJsonAsync(
            $"/api/commitment-changes/{commitmentId}/amount/accept", new { fingerprint });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("change_proposal_changed",
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString());
        using var scope = app.Services.CreateScope();
        var persisted = await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .Commitments.SingleAsync(value => value.Id == commitmentId);
        Assert.Equal(10m, persisted.ExpectedAmount);
    }

    [Fact]
    public async Task Mark_ended_requires_the_exact_current_possibly_ended_assessment()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("end-change@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "insurance", 25m, new DateOnly(2026, 5, 20), "bills"),
            await app.SeedExpenseAsync(owner.Id, "insurance", 25m, new DateOnly(2026, 6, 20), "bills"),
            await app.SeedExpenseAsync(owner.Id, "insurance", 25m, new DateOnly(2026, 7, 20), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(
            app, owner.Id, evidence, name: "Insurance", expectedDay: 20, expectedAmount: 25m);
        var fingerprint = ChangeFor(await GetChangesAsync(owner.Client), commitmentId)
            .GetProperty("missing").GetProperty("fingerprint").GetString()!;

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/missing/mark-ended", new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/missing/mark-ended", new { fingerprint })).StatusCode);
        using var scope = app.Services.CreateScope();
        var persisted = await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .Commitments.SingleAsync(value => value.Id == commitmentId);
        Assert.Equal(CommitmentLifecycle.Ended, persisted.Lifecycle);
        Assert.Equal(25m, persisted.ExpectedAmount);
        Assert.Equal(20, persisted.ExpectedDay);
    }

    [Fact]
    public async Task Not_seen_recently_can_be_kept_but_cannot_mark_the_commitment_ended()
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 9, 29, 18, 0, 0, TimeSpan.Zero));
        await using var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        using var owner = await app.CreateAuthenticatedUserAsync("not-seen-change@example.com");
        var evidence = new[]
        {
            await app.SeedExpenseAsync(owner.Id, "insurance", 25m, new DateOnly(2026, 5, 20), "bills"),
            await app.SeedExpenseAsync(owner.Id, "insurance", 25m, new DateOnly(2026, 6, 20), "bills"),
            await app.SeedExpenseAsync(owner.Id, "insurance", 25m, new DateOnly(2026, 7, 20), "bills")
        };
        var commitmentId = await SeedCommitmentAsync(
            app, owner.Id, evidence, name: "Insurance", expectedDay: 20, expectedAmount: 25m);
        var missing = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("missing");
        Assert.Equal("not_seen_recently", missing.GetProperty("state").GetString());
        var fingerprint = missing.GetProperty("fingerprint").GetString()!;

        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/missing/mark-ended", new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/missing/keep", new { fingerprint })).StatusCode);
        Assert.Equal("kept", ChangeFor(await GetChangesAsync(owner.Client), commitmentId)
            .GetProperty("missing").GetProperty("decisionState").GetString());
        clock.SetUtcNow(new DateTimeOffset(2026, 10, 29, 18, 0, 0, TimeSpan.Zero));
        var advanced = ChangeFor(await GetChangesAsync(owner.Client), commitmentId).GetProperty("missing");
        Assert.Equal("possibly_ended", advanced.GetProperty("state").GetString());
        Assert.Equal("pending", advanced.GetProperty("decisionState").GetString());
        Assert.NotEqual(fingerprint, advanced.GetProperty("fingerprint").GetString());
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync(
                $"/api/commitment-changes/{commitmentId}/missing/keep", new { fingerprint })).StatusCode);
        using var scope = app.Services.CreateScope();
        Assert.Equal(CommitmentLifecycle.Active,
            (await scope.ServiceProvider.GetRequiredService<BudgetContext>()
                .Commitments.SingleAsync(value => value.Id == commitmentId)).Lifecycle);
    }

    [Fact]
    public async Task Candidate_read_is_owner_scoped_explainable_and_deterministic()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("candidate-owner@example.com");
        using var other = await app.CreateAuthenticatedUserAsync("candidate-other@example.com");
        var dates = RecentMonthlyDates();
        var ownedExpenses = new List<BudgetPlanner.Models.Expense>();
        for (var index = 0; index < dates.Length; index++)
        {
            ownedExpenses.Add(await app.SeedExpenseAsync(
                owner.Id, "  Gym   Club ", 20m + index, dates[index], " Health "));
            await app.SeedExpenseAsync(other.Id, "hidden", 99m, dates[index], "bills");
        }
        using (var provenanceScope = app.Services.CreateScope())
        {
            var context = provenanceScope.ServiceProvider.GetRequiredService<BudgetContext>();
            var now = DateTime.UtcNow;
            context.ImportPreviewBatches.Add(new BudgetPlanner.Models.ImportPreviewBatch
            {
                Id = Guid.NewGuid(),
                OwnerId = owner.Id,
                SourceType = "sunflower_pdf",
                ParserRuleVersion = "test-v1",
                DocumentDigest = new byte[32],
                CreatedAt = now.AddHours(-1),
                ExpiresAt = now.AddHours(1),
                Lifecycle = BudgetPlanner.Models.ImportPreviewLifecycle.Confirmed,
                ConfirmedAt = now,
                Provenance =
                [
                    new BudgetPlanner.Models.ImportExpenseProvenance
                    {
                        SourceRowOrdinal = 1,
                        ExpenseId = ownedExpenses[0].Id
                    }
                ]
            });
            await context.SaveChangesAsync();
        }

        var first = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");
        var second = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");

        var candidate = Assert.Single(first.GetProperty("candidates").EnumerateArray());
        Assert.Empty(first.GetProperty("dismissedCandidates").EnumerateArray());
        Assert.Equal("monthly", candidate.GetProperty("cadence").GetString());
        Assert.Equal("health", candidate.GetProperty("category").GetString());
        Assert.Equal("variable", candidate.GetProperty("observedAmountMode").GetString());
        Assert.Equal(JsonValueKind.String, candidate.GetProperty("observedMedianAmount").ValueKind);
        Assert.Equal(JsonValueKind.String, candidate.GetProperty("observedMinimumAmount").ValueKind);
        Assert.Equal(JsonValueKind.String, candidate.GetProperty("observedMaximumAmount").ValueKind);
        Assert.Equal(3, candidate.GetProperty("occurrenceCount").GetInt32());
        Assert.Equal("consecutive_calendar_months", candidate.GetProperty("evidenceRule").GetString());
        Assert.Equal(3, candidate.GetProperty("evidence").GetArrayLength());
        var evidenceRows = candidate.GetProperty("evidence").EnumerateArray().ToArray();
        Assert.All(evidenceRows, evidence => Assert.Equal(JsonValueKind.String, evidence.GetProperty("amount").ValueKind));
        Assert.Equal("sunflower_pdf", evidenceRows[0].GetProperty("source").GetString());
        Assert.All(evidenceRows.Skip(1), evidence =>
            Assert.Equal("manual", evidence.GetProperty("source").GetString()));
        Assert.All(evidenceRows, evidence =>
            Assert.False(evidence.TryGetProperty("commitmentEvidenceRevision", out _)));
        Assert.Equal(64, candidate.GetProperty("fingerprint").GetString()!.Length);
        Assert.Equal(
            candidate.GetProperty("fingerprint").GetString(),
            Assert.Single(second.GetProperty("candidates").EnumerateArray())
                .GetProperty("fingerprint").GetString());
        Assert.DoesNotContain("hidden", first.ToString(), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Candidate_response_preserves_high_value_expense_amounts_as_exact_strings()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("high-candidate@example.com");
        foreach (var date in RecentMonthlyDates())
            await app.SeedExpenseAsync(owner.Id, "maximum membership", 9999999999999999.99m, date, "bills");

        var body = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");
        var candidate = Assert.Single(body.GetProperty("candidates").EnumerateArray());

        Assert.Equal("9999999999999999.99", candidate.GetProperty("observedMedianAmount").GetString());
        Assert.Equal("9999999999999999.99", candidate.GetProperty("observedMinimumAmount").GetString());
        Assert.Equal("9999999999999999.99", candidate.GetProperty("observedMaximumAmount").GetString());
        Assert.All(candidate.GetProperty("evidence").EnumerateArray(), evidence =>
            Assert.Equal("9999999999999999.99", evidence.GetProperty("amount").GetString()));
    }

    [Fact]
    public async Task Dismiss_and_reconsider_are_reversible_and_idempotent()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("dismiss@example.com");
        await SeedMonthlyCandidateAsync(app, owner.Id);
        var fingerprint = await CandidateFingerprintAsync(owner.Client);

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync("/api/commitment-candidates/dismiss", new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync("/api/commitment-candidates/dismiss", new { fingerprint })).StatusCode);
        var dismissed = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");
        Assert.Empty(dismissed.GetProperty("candidates").EnumerateArray());
        Assert.Single(dismissed.GetProperty("dismissedCandidates").EnumerateArray());

        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync("/api/commitment-candidates/reconsider", new { fingerprint })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.PostAsJsonAsync("/api/commitment-candidates/reconsider", new { fingerprint })).StatusCode);
        var reconsidered = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");
        Assert.Single(reconsidered.GetProperty("candidates").EnumerateArray());
        Assert.Empty(reconsidered.GetProperty("dismissedCandidates").EnumerateArray());
    }

    [Fact]
    public async Task Material_expense_edit_invalidates_stale_candidate_and_dismissal()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("stale@example.com");
        var expenses = await SeedMonthlyCandidateAsync(app, owner.Id);
        var oldFingerprint = await CandidateFingerprintAsync(owner.Client);
        await owner.Client.PostAsJsonAsync("/api/commitment-candidates/dismiss", new { fingerprint = oldFingerprint });

        var edited = expenses[1];
        var update = await owner.Client.PutAsJsonAsync($"/api/expenses/{edited.Id}", new
        {
            id = edited.Id,
            description = "membership",
            amount = 12m,
            date = edited.Date.ToString("yyyy-MM-dd"),
            category = "bills"
        });
        Assert.Equal(HttpStatusCode.NoContent, update.StatusCode);

        var stale = await owner.Client.PostAsJsonAsync(
            "/api/commitment-candidates/reconsider",
            new { fingerprint = oldFingerprint });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        var current = await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");
        var newCandidate = Assert.Single(current.GetProperty("candidates").EnumerateArray());
        Assert.NotEqual(oldFingerprint, newCandidate.GetProperty("fingerprint").GetString());
        Assert.Empty(current.GetProperty("dismissedCandidates").EnumerateArray());
        using var scope = app.Services.CreateScope();
        Assert.Empty(await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .CommitmentCandidateDismissals.ToListAsync());
    }

    [Fact]
    public async Task Confirmation_is_server_resolved_persists_links_and_is_retry_safe()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("confirm@example.com");
        var expenses = await SeedMonthlyCandidateAsync(app, owner.Id);
        var fingerprint = await CandidateFingerprintAsync(owner.Client);
        var request = FixedConfirmation(fingerprint);

        var firstResponse = await owner.Client.PostAsJsonAsync("/api/commitment-candidates/confirm", request);
        var first = await firstResponse.Content.ReadFromJsonAsync<JsonElement>();
        var retryResponse = await owner.Client.PostAsJsonAsync("/api/commitment-candidates/confirm", request);
        var retry = await retryResponse.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(HttpStatusCode.Created, firstResponse.StatusCode);
        Assert.False(first.GetProperty("alreadyConfirmed").GetBoolean());
        Assert.Equal(HttpStatusCode.OK, retryResponse.StatusCode);
        Assert.True(retry.GetProperty("alreadyConfirmed").GetBoolean());
        Assert.Equal(
            first.GetProperty("commitment").GetProperty("id").GetGuid(),
            retry.GetProperty("commitment").GetProperty("id").GetGuid());
        Assert.Equal(3, first.GetProperty("commitment").GetProperty("evidence").GetArrayLength());

        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Single(await context.Commitments.ToListAsync());
        Assert.Equal(expenses.Count, await context.CommitmentOccurrences.CountAsync());
        Assert.Empty((await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates"))
            .GetProperty("candidates").EnumerateArray());
    }

    [Fact]
    public async Task Dismissed_or_stale_candidate_cannot_be_confirmed()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("confirm-conflict@example.com");
        var expenses = await SeedMonthlyCandidateAsync(app, owner.Id);
        var fingerprint = await CandidateFingerprintAsync(owner.Client);
        await owner.Client.PostAsJsonAsync("/api/commitment-candidates/dismiss", new { fingerprint });
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync("/api/commitment-candidates/confirm", FixedConfirmation(fingerprint))).StatusCode);

        await owner.Client.PostAsJsonAsync("/api/commitment-candidates/reconsider", new { fingerprint });
        var expense = expenses[0];
        await owner.Client.PutAsJsonAsync($"/api/expenses/{expense.Id}", new
        {
            id = expense.Id,
            description = expense.Description,
            amount = 11m,
            date = expense.Date.ToString("yyyy-MM-dd"),
            category = expense.Category
        });
        Assert.Equal(HttpStatusCode.Conflict,
            (await owner.Client.PostAsJsonAsync("/api/commitment-candidates/confirm", FixedConfirmation(fingerprint))).StatusCode);
    }

    [Fact]
    public async Task Commands_reject_invalid_fingerprints_and_expectation_shapes()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("invalid-commitment@example.com");
        await SeedMonthlyCandidateAsync(app, owner.Id);
        var fingerprint = await CandidateFingerprintAsync(owner.Client);

        var invalidFingerprint = await owner.Client.PostAsJsonAsync(
            "/api/commitment-candidates/dismiss",
            new { fingerprint = "not-a-fingerprint" });
        Assert.Equal(HttpStatusCode.BadRequest, invalidFingerprint.StatusCode);
        Assert.Equal("fingerprint_invalid", (await invalidFingerprint.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("code").GetString());
        Assert.Equal("application/problem+json", invalidFingerprint.Content.Headers.ContentType?.MediaType);

        var invalidExpectation = await owner.Client.PostAsJsonAsync(
            "/api/commitment-candidates/confirm",
            new
            {
                fingerprint,
                name = "Membership",
                category = "bills",
                cadence = "weekly",
                timingKind = "dayOfMonth",
                expectedDayOfWeek = (string?)null,
                expectedDay = (int?)null,
                expectedMonth = (int?)null,
                windowBeforeDays = -1,
                windowAfterDays = 0,
                amountMode = "range",
                expectedAmount = 10m,
                expectedMinimumAmount = (decimal?)null,
                expectedMaximumAmount = (decimal?)null
            });
        Assert.Equal(HttpStatusCode.BadRequest, invalidExpectation.StatusCode);
        Assert.Equal("timing_invalid", (await invalidExpectation.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("code").GetString());
    }

    [Fact]
    public async Task Commitment_update_and_lifecycle_are_owned_validated_and_do_not_edit_expenses()
    {
        await using var app = new FinancialApiTestApplication();
        using var owner = await app.CreateAuthenticatedUserAsync("edit-owner@example.com");
        using var other = await app.CreateAuthenticatedUserAsync("edit-other@example.com");
        var expenses = await SeedMonthlyCandidateAsync(app, owner.Id);
        var fingerprint = await CandidateFingerprintAsync(owner.Client);
        var confirmation = await owner.Client.PostAsJsonAsync(
            "/api/commitment-candidates/confirm",
            FixedConfirmation(fingerprint));
        var confirmed = await confirmation.Content.ReadFromJsonAsync<JsonElement>();
        var id = confirmed.GetProperty("commitment").GetProperty("id").GetGuid();

        var update = await owner.Client.PutAsJsonAsync($"/api/commitments/{id}", new
        {
            name = "  Updated membership ",
            category = " Home   Bills ",
            cadence = "monthly",
            timingKind = "monthEnd",
            expectedDayOfWeek = (string?)null,
            expectedDay = (int?)null,
            expectedMonth = (int?)null,
            windowBeforeDays = 3,
            windowAfterDays = 0,
            amountMode = "range",
            expectedAmount = (decimal?)null,
            expectedMinimumAmount = 9m,
            expectedMaximumAmount = 15m
        });
        var updated = await update.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        Assert.Equal("Updated membership", updated.GetProperty("name").GetString());
        Assert.Equal("home bills", updated.GetProperty("category").GetString());
        Assert.Equal("range", updated.GetProperty("amountMode").GetString());

        var lifecycle = await owner.Client.PatchAsJsonAsync(
            $"/api/commitments/{id}/lifecycle",
            new { lifecycle = "paused" });
        Assert.Equal("paused", (await lifecycle.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("lifecycle").GetString());
        Assert.Equal(HttpStatusCode.NotFound,
            (await other.Client.PatchAsJsonAsync($"/api/commitments/{id}/lifecycle", new { lifecycle = "ended" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await owner.Client.PatchAsJsonAsync($"/api/commitments/{id}/lifecycle", new { lifecycle = "automatic" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await owner.Client.PatchAsJsonAsync($"/api/commitments/{id}/lifecycle", new { lifecycle = "1" })).StatusCode);
        Assert.Empty((await other.Client.GetFromJsonAsync<JsonElement>("/api/commitments")).EnumerateArray());
        foreach (var expense in expenses)
        {
            var persisted = await app.FindExpenseAsync(expense.Id);
            Assert.Equal(expense.Amount, persisted!.Amount);
            Assert.Equal(expense.Description, persisted.Description);
        }
    }

    [Fact]
    public async Task Payment_candidates_list_only_eligible_unclaimed_owner_expenses_nearest_first()
    {
        var (app, owner, commitmentId, confirmation) = await SeedDuePaymentAsync("payment-candidates@example.com");
        await using var _ = app;
        using var __ = owner;
        var near = await app.SeedExpenseAsync(owner.Id, "CARD 1", 12m, new DateOnly(2026, 8, 9), "misc");
        var today = await app.SeedExpenseAsync(owner.Id, "CARD 2", 10m, new DateOnly(2026, 8, 12), "misc");
        var after = await app.SeedExpenseAsync(owner.Id, "CARD 3", 10m, new DateOnly(2026, 8, 11), "misc");
        await app.SeedExpenseAsync(owner.Id, "future", 10m, new DateOnly(2026, 8, 13), "misc");
        await app.SeedExpenseAsync(owner.Id, "old", 10m, new DateOnly(2026, 7, 9), "misc");
        await app.SeedExpenseAsync(owner.Id, "outside", 10m, new DateOnly(2026, 8, 3), "misc");
        using var other = await app.CreateAuthenticatedUserAsync("payment-candidates-other@example.com");
        await app.SeedExpenseAsync(other.Id, "theirs", 10m, new DateOnly(2026, 8, 10), "misc");

        var response = await owner.Client.GetFromJsonAsync<JsonElement>(
            $"/api/commitments/{commitmentId}/payment-candidates?slotAnchor=2026-08-10");
        Assert.Equal("2026-08-10", response.GetProperty("slotAnchor").GetString());
        var candidates = response.GetProperty("candidates").EnumerateArray().ToArray();
        Assert.Equal([after.Id, near.Id, today.Id], candidates.Select(value => value.GetProperty("expenseId").GetInt32()));
        Assert.False(candidates[1].GetProperty("isAmountExpected").GetBoolean());
        Assert.True(candidates[0].GetProperty("isAmountExpected").GetBoolean());
        Assert.Equal("12.00", candidates[1].GetProperty("amount").GetString());
        Assert.DoesNotContain(owner.Id, response.ToString(), StringComparison.Ordinal);

        await AssertProblemAsync(await owner.Client.GetAsync(
            $"/api/commitments/{commitmentId}/payment-candidates?slotAnchor=2026-09-10"), 409, "payment_slot_unavailable");
        await AssertProblemAsync(await owner.Client.GetAsync(
            $"/api/commitments/{commitmentId}/payment-candidates"), 400, "payment_request_invalid");
        await AssertProblemAsync(await other.Client.GetAsync(
            $"/api/commitments/{commitmentId}/payment-candidates?slotAnchor=2026-08-10"), 404, "commitment_not_found");

        Assert.Equal(HttpStatusCode.Created, (await LinkAsync(owner.Client, commitmentId, near.Id)).StatusCode);
        await AssertProblemAsync(await owner.Client.GetAsync(
            $"/api/commitments/{commitmentId}/payment-candidates?slotAnchor=2026-08-10"), 409, "payment_slot_unavailable");
        var candidateRead = (await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates")).ToString();
        Assert.DoesNotContain($"\"expenseId\":{near.Id},", candidateRead, StringComparison.Ordinal);
        Assert.Equal(confirmation.Select(value => value.Id), (await owner.Client.GetFromJsonAsync<JsonElement>("/api/commitments"))
            .EnumerateArray().Single().GetProperty("evidence").EnumerateArray()
            .Select(value => value.GetProperty("expenseId").GetInt32()));
    }

    [Fact]
    public async Task Linking_a_payment_is_owner_scoped_retry_safe_and_fails_closed()
    {
        var (app, owner, commitmentId, confirmation) = await SeedDuePaymentAsync("payment-link@example.com");
        await using var _ = app;
        using var __ = owner;
        var chosen = await app.SeedExpenseAsync(owner.Id, "CARD 1", 10m, new DateOnly(2026, 8, 11), "misc");
        var second = await app.SeedExpenseAsync(owner.Id, "CARD 2", 10m, new DateOnly(2026, 8, 9), "misc");
        var future = await app.SeedExpenseAsync(owner.Id, "CARD 3", 10m, new DateOnly(2026, 8, 13), "misc");
        using var other = await app.CreateAuthenticatedUserAsync("payment-link-other@example.com");
        var theirs = await app.SeedExpenseAsync(other.Id, "theirs", 10m, new DateOnly(2026, 8, 10), "misc");

        await AssertProblemAsync(await other.Client.PostAsJsonAsync($"/api/commitments/{commitmentId}/payments",
            new { expenseId = chosen.Id, slotAnchor = "2026-08-10" }), 404, "commitment_not_found");
        await AssertProblemAsync(await owner.Client.PostAsJsonAsync($"/api/commitments/{commitmentId}/payments",
            new { slotAnchor = "2026-08-10" }), 400, "payment_request_invalid");
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, theirs.Id), 409, "payment_expense_unavailable");
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, 999999), 409, "payment_expense_unavailable");
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, confirmation[0].Id), 409, "payment_expense_unavailable");
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, future.Id), 400, "payment_date_invalid");
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, chosen.Id, "2026-07-10"), 409, "payment_slot_unavailable");

        var created = await LinkAsync(owner.Client, commitmentId, chosen.Id);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var body = await created.Content.ReadAsStringAsync();
        Assert.DoesNotContain(owner.Id, body, StringComparison.Ordinal);
        var retry = await LinkAsync(owner.Client, commitmentId, chosen.Id);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        Assert.True((await retry.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("alreadyLinked").GetBoolean());
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, chosen.Id, "2026-09-10"), 409, "payment_expense_unavailable");
        await AssertProblemAsync(await LinkAsync(owner.Client, commitmentId, second.Id), 409, "payment_slot_unavailable");

        using (var scope = app.Services.CreateScope())
        {
            var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
            var link = await context.CommitmentOccurrences.AsNoTracking().SingleAsync(value => value.ExpenseId == chosen.Id);
            Assert.Equal(CommitmentOccurrenceKind.RecordedPayment, link.Kind);
            Assert.Equal(new DateOnly(2026, 8, 10), link.SlotAnchor);
        }

        var paused = await SeedCommitmentAsync(app, owner.Id,
            [await app.SeedExpenseAsync(owner.Id, "gym", 5m, new DateOnly(2026, 6, 12), "health"),
             await app.SeedExpenseAsync(owner.Id, "gym", 5m, new DateOnly(2026, 7, 12), "health")],
            name: "Gym", category: "health", expectedDay: 12, expectedAmount: 5m, lifecycle: CommitmentLifecycle.Paused);
        await AssertProblemAsync(await LinkAsync(owner.Client, paused, second.Id, "2026-08-12"), 409, "commitment_not_active");
    }

    [Fact]
    public async Task Unlink_removes_only_payment_links_and_never_shows_ownership()
    {
        var (app, owner, commitmentId, confirmation) = await SeedDuePaymentAsync("payment-unlink@example.com");
        await using var _ = app;
        using var __ = owner;
        var chosen = await app.SeedExpenseAsync(owner.Id, "CARD 1", 10m, new DateOnly(2026, 8, 11), "misc");
        using var other = await app.CreateAuthenticatedUserAsync("payment-unlink-other@example.com");
        var theirs = await app.SeedExpenseAsync(other.Id, "theirs", 10m, new DateOnly(2026, 8, 10), "misc");
        Assert.Equal(HttpStatusCode.Created, (await LinkAsync(owner.Client, commitmentId, chosen.Id)).StatusCode);

        await AssertProblemAsync(await other.Client.DeleteAsync($"/api/commitments/{commitmentId}/payments/{chosen.Id}"),
            404, "commitment_not_found");
        await AssertProblemAsync(await owner.Client.DeleteAsync($"/api/commitments/{commitmentId}/payments/{confirmation[0].Id}"),
            409, "payment_link_protected");
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.DeleteAsync($"/api/commitments/{commitmentId}/payments/{theirs.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.DeleteAsync($"/api/commitments/{commitmentId}/payments/999999")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.DeleteAsync($"/api/commitments/{commitmentId}/payments/{chosen.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await owner.Client.DeleteAsync($"/api/commitments/{commitmentId}/payments/{chosen.Id}")).StatusCode);

        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.Equal(confirmation.Select(value => value.Id).Order(),
            await context.CommitmentOccurrences.Select(value => value.ExpenseId).OrderBy(value => value).ToListAsync());
        Assert.True(await context.Expenses.AnyAsync(value => value.Id == chosen.Id));
        var candidates = await owner.Client.GetFromJsonAsync<JsonElement>(
            $"/api/commitments/{commitmentId}/payment-candidates?slotAnchor=2026-08-10");
        Assert.Contains(chosen.Id, candidates.GetProperty("candidates").EnumerateArray()
            .Select(value => value.GetProperty("expenseId").GetInt32()));
    }

    [Fact]
    public async Task Commitment_reads_list_only_the_owners_recorded_payments_newest_first()
    {
        var (app, owner, commitmentId, confirmation) = await SeedDuePaymentAsync("payment-list@example.com");
        await using var _ = app;
        using var __ = owner;
        using var other = await app.CreateAuthenticatedUserAsync("payment-list-other@example.com");
        var theirs = await app.SeedExpenseAsync(other.Id, "theirs", 10m, new DateOnly(2026, 5, 10), "misc");
        var older = await app.SeedExpenseAsync(owner.Id, "OLD CARD", 11m, new DateOnly(2026, 4, 10), "misc");
        var newer = await app.SeedExpenseAsync(owner.Id, "CARD 1", 12m, new DateOnly(2026, 8, 11), "misc");
        Assert.Empty((await ReadCommitmentAsync(owner.Client)).GetProperty("payments").EnumerateArray());
        Assert.Equal(HttpStatusCode.Created, (await LinkAsync(owner.Client, commitmentId, newer.Id)).StatusCode);
        using (var scope = app.Services.CreateScope())
        {
            var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
            context.CommitmentOccurrences.AddRange(
                new CommitmentOccurrence
                {
                    CommitmentId = commitmentId,
                    ExpenseId = older.Id,
                    Kind = CommitmentOccurrenceKind.RecordedPayment,
                    SlotAnchor = new DateOnly(2026, 4, 10)
                },
                // A link to another user's transaction must never be shown.
                new CommitmentOccurrence
                {
                    CommitmentId = commitmentId,
                    ExpenseId = theirs.Id,
                    Kind = CommitmentOccurrenceKind.RecordedPayment,
                    SlotAnchor = new DateOnly(2026, 5, 10)
                });
            await context.SaveChangesAsync();
        }

        var commitment = await ReadCommitmentAsync(owner.Client);
        var payments = commitment.GetProperty("payments").EnumerateArray().ToArray();
        Assert.Equal([newer.Id, older.Id], payments.Select(value => value.GetProperty("expenseId").GetInt32()));
        Assert.Equal("2026-08-11", payments[0].GetProperty("date").GetString());
        Assert.Equal("2026-08-10", payments[0].GetProperty("slotAnchor").GetString());
        Assert.Equal("12.00", payments[0].GetProperty("amount").GetString());
        Assert.Equal("CARD 1", payments[0].GetProperty("description").GetString());
        Assert.Equal("misc", payments[0].GetProperty("category").GetString());
        Assert.Equal("manual", payments[0].GetProperty("source").GetString());
        Assert.Equal(confirmation.Select(value => value.Id), commitment.GetProperty("evidence").EnumerateArray()
            .Select(value => value.GetProperty("expenseId").GetInt32()));

        var update = await owner.Client.PutAsJsonAsync($"/api/commitments/{commitmentId}", new
        {
            name = "Membership",
            category = "bills",
            cadence = "monthly",
            timingKind = "dayOfMonth",
            expectedDay = 10,
            windowBeforeDays = 2,
            windowAfterDays = 2,
            amountMode = "fixed",
            expectedAmount = 10m
        });
        update.EnsureSuccessStatusCode();
        Assert.Equal(2, (await update.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("payments").GetArrayLength());
        var lifecycle = await owner.Client.PatchAsJsonAsync(
            $"/api/commitments/{commitmentId}/lifecycle", new { lifecycle = "paused" });
        lifecycle.EnsureSuccessStatusCode();
        Assert.Equal(2, (await lifecycle.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("payments").GetArrayLength());
    }

    [Fact]
    public async Task Unlinking_a_listed_payment_removes_it_and_returns_the_due_row()
    {
        var (app, owner, commitmentId, _) = await SeedDuePaymentAsync("payment-due-return@example.com");
        await using var ___ = app;
        using var __ = owner;
        var chosen = await app.SeedExpenseAsync(owner.Id, "CARD 1", 10m, new DateOnly(2026, 8, 11), "misc");
        async Task<Guid[]> DueAsync() =>
            (await owner.Client.GetFromJsonAsync<JsonElement>("/api/home?activityThroughDate=2026-08-12"))
                .GetProperty("commitmentDueAttention").GetProperty("items").EnumerateArray()
                .Select(value => value.GetProperty("commitmentId").GetGuid()).ToArray();
        Assert.Equal([commitmentId], await DueAsync());

        Assert.Equal(HttpStatusCode.Created, (await LinkAsync(owner.Client, commitmentId, chosen.Id)).StatusCode);
        Assert.Empty(await DueAsync());
        var listed = Assert.Single((await ReadCommitmentAsync(owner.Client)).GetProperty("payments").EnumerateArray());

        Assert.Equal(HttpStatusCode.NoContent, (await owner.Client.DeleteAsync(
            $"/api/commitments/{commitmentId}/payments/{listed.GetProperty("expenseId").GetInt32()}")).StatusCode);
        Assert.Empty((await ReadCommitmentAsync(owner.Client)).GetProperty("payments").EnumerateArray());
        Assert.Equal([commitmentId], await DueAsync());
        using var scope = app.Services.CreateScope();
        Assert.True(await scope.ServiceProvider.GetRequiredService<BudgetContext>()
            .Expenses.AnyAsync(value => value.Id == chosen.Id));
    }

    private static async Task<JsonElement> ReadCommitmentAsync(HttpClient client) =>
        (await client.GetFromJsonAsync<JsonElement>("/api/commitments")).EnumerateArray().Single();

    [Fact]
    public async Task Editing_a_linked_expense_keeps_the_link_and_bumps_its_evidence_revision()
    {
        var (app, owner, commitmentId, _) = await SeedDuePaymentAsync("payment-edit@example.com");
        await using var ___ = app;
        using var __ = owner;
        var chosen = await app.SeedExpenseAsync(owner.Id, "CARD 1", 10m, new DateOnly(2026, 8, 11), "misc");
        Assert.Equal(HttpStatusCode.Created, (await LinkAsync(owner.Client, commitmentId, chosen.Id)).StatusCode);

        var edit = await owner.Client.PutAsJsonAsync($"/api/expenses/{chosen.Id}", new
        {
            id = chosen.Id,
            description = "CARD 1",
            amount = 11.5m,
            date = "2026-08-11",
            category = "misc"
        });
        Assert.Equal(HttpStatusCode.NoContent, edit.StatusCode);

        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        Assert.NotEqual(chosen.CommitmentEvidenceRevision,
            (await context.Expenses.AsNoTracking().SingleAsync(value => value.Id == chosen.Id)).CommitmentEvidenceRevision);
        Assert.True(await context.CommitmentOccurrences.AnyAsync(value =>
            value.ExpenseId == chosen.Id && value.Kind == CommitmentOccurrenceKind.RecordedPayment));
    }

    private static async Task<(ClockedCommitmentFinancialApiTestApplication App, TestUser Owner, Guid CommitmentId, Expense[] Confirmation)>
        SeedDuePaymentAsync(string email)
    {
        var clock = new FixedCommitmentTimeProvider(new DateTimeOffset(2026, 8, 12, 12, 0, 0, TimeSpan.Zero));
        var app = new ClockedCommitmentFinancialApiTestApplication(clock);
        var owner = await app.CreateAuthenticatedUserAsync(email);
        Expense[] confirmation =
        [
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 6, 10), "bills"),
            await app.SeedExpenseAsync(owner.Id, "membership", 10m, new DateOnly(2026, 7, 10), "bills")
        ];
        return (app, owner, await SeedCommitmentAsync(app, owner.Id, confirmation), confirmation);
    }

    private static Task<HttpResponseMessage> LinkAsync(HttpClient client, Guid commitmentId, int expenseId, string slotAnchor = "2026-08-10") =>
        client.PostAsJsonAsync($"/api/commitments/{commitmentId}/payments", new { expenseId, slotAnchor });

    private static async Task AssertProblemAsync(HttpResponseMessage response, int status, string code)
    {
        Assert.Equal(status, (int)response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(code, problem.GetProperty("code").GetString());
    }

    private static async Task<List<BudgetPlanner.Models.Expense>> SeedMonthlyCandidateAsync(
        FinancialApiTestApplication app,
        string ownerId)
    {
        var result = new List<BudgetPlanner.Models.Expense>();
        foreach (var date in RecentMonthlyDates())
            result.Add(await app.SeedExpenseAsync(ownerId, "membership", 10m, date, "bills"));
        return result;
    }

    private static async Task<Guid> SeedCommitmentAsync(
        FinancialApiTestApplicationBase app,
        string ownerId,
        IEnumerable<Expense> evidence,
        string name = "Membership",
        string category = "bills",
        int expectedDay = 10,
        decimal expectedAmount = 10m,
        CommitmentLifecycle lifecycle = CommitmentLifecycle.Active,
        CommitmentCadence cadence = CommitmentCadence.Monthly,
        CommitmentTimingKind timingKind = CommitmentTimingKind.DayOfMonth,
        DayOfWeek? expectedDayOfWeek = null,
        int? expectedMonth = null)
    {
        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var commitment = new Commitment
        {
            Id = Guid.NewGuid(),
            OwnerId = ownerId,
            Name = name,
            Category = category,
            Lifecycle = lifecycle,
            Cadence = cadence,
            TimingKind = timingKind,
            ExpectedDayOfWeek = expectedDayOfWeek,
            ExpectedDay = timingKind is CommitmentTimingKind.DayOfMonth or CommitmentTimingKind.MonthAndDay
                ? expectedDay
                : null,
            ExpectedMonth = expectedMonth,
            WindowBeforeDays = 0,
            WindowAfterDays = 0,
            AmountMode = CommitmentAmountMode.Fixed,
            ExpectedAmount = expectedAmount,
            CreatedAt = now,
            UpdatedAt = now,
            Occurrences = evidence.Select(expense => new CommitmentOccurrence
            {
                ExpenseId = expense.Id,
                Kind = CommitmentOccurrenceKind.ConfirmationEvidence,
                LinkedAt = now
            }).ToList()
        };
        context.Commitments.Add(commitment);
        await context.SaveChangesAsync();
        return commitment.Id;
    }

    private static async Task SeedImportedProvenanceAsync(
        FinancialApiTestApplicationBase app,
        string ownerId,
        int expenseId)
    {
        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<BudgetContext>();
        var now = new DateTime(2026, 10, 29, 0, 0, 0, DateTimeKind.Utc);
        var digest = new byte[32];
        BitConverter.GetBytes(expenseId).CopyTo(digest, 0);
        context.ImportPreviewBatches.Add(new ImportPreviewBatch
        {
            Id = Guid.NewGuid(),
            OwnerId = ownerId,
            SourceType = "sunflower_pdf",
            ParserRuleVersion = "change-read-test-v1",
            DocumentDigest = digest,
            CreatedAt = now.AddHours(-1),
            ExpiresAt = now.AddHours(1),
            Lifecycle = ImportPreviewLifecycle.Confirmed,
            ConfirmedAt = now,
            Provenance =
            [
                new ImportExpenseProvenance
                {
                    SourceRowOrdinal = 1,
                    ExpenseId = expenseId
                }
            ]
        });
        await context.SaveChangesAsync();
    }

    private static void AssertUnavailable(JsonElement change, string reason)
    {
        Assert.False(change.GetProperty("isMatchingAvailable").GetBoolean());
        Assert.Equal(reason, change.GetProperty("unavailableReason").GetString());
        Assert.Equal(JsonValueKind.Null, change.GetProperty("normalizedDescription").ValueKind);
        Assert.Equal(JsonValueKind.Null, change.GetProperty("canonicalCategory").ValueKind);
        Assert.Empty(change.GetProperty("observations").EnumerateArray());
        Assert.Equal("matching_unavailable", change.GetProperty("amount").GetProperty("state").GetString());
        Assert.Equal("matching_unavailable", change.GetProperty("timing").GetProperty("state").GetString());
        Assert.Equal("matching_unavailable", change.GetProperty("missing").GetProperty("state").GetString());
        Assert.Equal(JsonValueKind.Null, change.GetProperty("amount").GetProperty("decisionState").ValueKind);
        Assert.Equal(JsonValueKind.Null, change.GetProperty("timing").GetProperty("decisionState").ValueKind);
        Assert.Equal(JsonValueKind.Null, change.GetProperty("missing").GetProperty("decisionState").ValueKind);
    }

    private static DateOnly[] RecentMonthlyDates()
    {
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var currentMonthAnchor = new DateOnly(today.Year, today.Month, 10);
        var latest = currentMonthAnchor <= today
            ? currentMonthAnchor
            : currentMonthAnchor.AddMonths(-1);
        return [latest.AddMonths(-2), latest.AddMonths(-1), latest];
    }

    private static async Task<string> CandidateFingerprintAsync(HttpClient client)
    {
        var response = await client.GetFromJsonAsync<JsonElement>("/api/commitment-candidates");
        return Assert.Single(response.GetProperty("candidates").EnumerateArray())
            .GetProperty("fingerprint").GetString()!;
    }

    private static async Task<JsonElement> GetChangesAsync(HttpClient client) =>
        await client.GetFromJsonAsync<JsonElement>("/api/commitment-changes");

    private static JsonElement ChangeFor(JsonElement response, Guid commitmentId) =>
        response.GetProperty("changes").EnumerateArray().Single(value =>
            value.GetProperty("commitment").GetProperty("id").GetGuid() == commitmentId);

    private static string? NullableString(JsonElement value) =>
        value.ValueKind == JsonValueKind.Null ? null : value.GetString();

    private static int? NullableInt(JsonElement value) =>
        value.ValueKind == JsonValueKind.Null ? null : value.GetInt32();

    private static string? NullableEnumName<T>(T? value) where T : struct, Enum =>
        value?.ToString().ToLowerInvariant();

    private static object FixedConfirmation(string fingerprint) => new
    {
        fingerprint,
        name = "Membership",
        category = "bills",
        cadence = "monthly",
        timingKind = "dayOfMonth",
        expectedDayOfWeek = (string?)null,
        expectedDay = 10,
        expectedMonth = (int?)null,
        windowBeforeDays = 0,
        windowAfterDays = 0,
        amountMode = "fixed",
        expectedAmount = "10.00",
        expectedMinimumAmount = (string?)null,
        expectedMaximumAmount = (string?)null
    };
}

internal sealed class ClockedCommitmentFinancialApiTestApplication(FixedCommitmentTimeProvider clock)
    : FinancialApiTestApplication
{
    protected override void ConfigureAdditionalServices(IServiceCollection services)
    {
        services.RemoveAll<TimeProvider>();
        services.AddSingleton<TimeProvider>(clock);
    }
}

internal sealed class FixedCommitmentTimeProvider(DateTimeOffset utcNow) : TimeProvider
{
    private DateTimeOffset _utcNow = utcNow;

    public override DateTimeOffset GetUtcNow() => _utcNow;

    public void SetUtcNow(DateTimeOffset value) => _utcNow = value;
}
