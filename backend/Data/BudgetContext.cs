using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using BudgetPlanner.Models;

namespace BudgetPlanner.Data;

public class BudgetContext : IdentityDbContext<ApplicationUser>, IDataProtectionKeyContext
{
    public BudgetContext(DbContextOptions<BudgetContext> options) : base(options) {}

    public DbSet<Expense> Expenses { get; set; }
    public DbSet<AccountInflow> AccountInflows { get; set; }
    public DbSet<BudgetLimit> BudgetLimits { get; set; }
    public DbSet<DataProtectionKey> DataProtectionKeys { get; set; }
    public DbSet<ImportPreviewBatch> ImportPreviewBatches { get; set; }
    public DbSet<ImportPreviewRow> ImportPreviewRows { get; set; }
    public DbSet<ImportExpenseProvenance> ImportExpenseProvenances { get; set; }
    public DbSet<ImportInflowProvenance> ImportInflowProvenances { get; set; }
    public DbSet<Commitment> Commitments { get; set; }
    public DbSet<CommitmentOccurrence> CommitmentOccurrences { get; set; }
    public DbSet<CommitmentCandidateDismissal> CommitmentCandidateDismissals { get; set; }
    public DbSet<CommitmentChangeDismissal> CommitmentChangeDismissals { get; set; }
    public DbSet<PaycheckProfile> PaycheckProfiles { get; set; }
    public DbSet<PaycheckOccurrence> PaycheckOccurrences { get; set; }
    public DbSet<PaycheckCandidateDismissal> PaycheckCandidateDismissals { get; set; }
    public DbSet<DeviceSession> DeviceSessions { get; set; }
    public DbSet<CreateRequestReceipt> CreateRequestReceipts { get; set; }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<Expense>()
            .Property(e => e.Amount)
            .HasColumnType("numeric(18,2)");

        modelBuilder.Entity<Expense>()
            .Property(e => e.Date)
            .HasColumnType("date");

        modelBuilder.Entity<Expense>()
            .Property(e => e.CommitmentEvidenceRevision)
            .HasDefaultValueSql("gen_random_uuid()");

        modelBuilder.Entity<BudgetLimit>()
            .Property(b => b.LimitAmount)
            .HasColumnType("numeric(18,2)");

        modelBuilder.Entity<BudgetLimit>()
            .HasIndex(b => b.UserId);

        modelBuilder.Entity<BudgetLimit>()
            .HasIndex(b => new { b.UserId, b.Category, b.MonthYear })
            .IsUnique();

        modelBuilder.Entity<Expense>()
            .HasOne(e => e.User)
            .WithMany()
            .HasForeignKey(e => e.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<AccountInflow>(inflow =>
        {
            inflow.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_AccountInflow_PositiveAmount",
                    "\"Amount\" > 0");
                table.HasCheckConstraint(
                    "CK_AccountInflow_Description",
                    "length(btrim(\"Description\")) > 0");
            });
            inflow.Property(value => value.Description).HasMaxLength(500);
            inflow.Property(value => value.Amount).HasColumnType("numeric(18,2)");
            inflow.Property(value => value.Date).HasColumnType("date");
            inflow.Property(value => value.PaycheckEvidenceRevision)
                .HasDefaultValueSql("gen_random_uuid()");
            inflow.HasAlternateKey(value => new { value.Id, value.OwnerId })
                .HasName("AK_AccountInflows_Id_OwnerId");
            inflow.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            inflow.HasIndex(value => new { value.OwnerId, value.Date });
        });

        modelBuilder.Entity<ImportPreviewBatch>(batch =>
        {
            batch.ToTable(table =>
            {
                table.HasCheckConstraint("CK_ImportPreviewBatch_DigestLength", "octet_length(\"DocumentDigest\") = 32");
                table.HasCheckConstraint("CK_ImportPreviewBatch_Expiry", "\"ExpiresAt\" > \"CreatedAt\"");
                table.HasCheckConstraint("CK_ImportPreviewBatch_SourceType", "\"SourceType\" = 'sunflower_pdf'");
                table.HasCheckConstraint(
                    "CK_ImportPreviewBatch_ConfirmedAt",
                    "(\"Lifecycle\" = 'Confirmed' AND \"ConfirmedAt\" IS NOT NULL) OR " +
                    "(\"Lifecycle\" <> 'Confirmed' AND \"ConfirmedAt\" IS NULL)");
            });
            batch.Property(value => value.SourceType).HasMaxLength(50);
            batch.Property(value => value.ParserRuleVersion).HasMaxLength(100);
            batch.Property(value => value.DocumentDigest).HasColumnType("bytea").HasMaxLength(32);
            batch.Property(value => value.Lifecycle).HasConversion<string>().HasMaxLength(20);
            batch.HasAlternateKey(value => new { value.Id, value.OwnerId })
                .HasName("AK_ImportPreviewBatches_Id_OwnerId");
            batch.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            batch.HasIndex(value => new { value.OwnerId, value.SourceType, value.DocumentDigest })
                .IsUnique()
                .HasFilter("\"Lifecycle\" = 'Open'");
            batch.HasIndex(value => new
                {
                    value.OwnerId,
                    value.SourceType,
                    value.ParserRuleVersion,
                    value.DocumentDigest
                }, "IX_ImportPreviewBatches_ConfirmedDocument")
                .IsUnique()
                .HasDatabaseName("IX_ImportPreviewBatches_ConfirmedDocument")
                .HasFilter("\"Lifecycle\" = 'Confirmed'");
            batch.HasIndex(value => new
                {
                    value.OwnerId,
                    value.SourceType,
                    value.ParserRuleVersion,
                    value.DocumentDigest
                }, "IX_ImportPreviewBatches_ActiveDocument")
                .IsUnique()
                .HasDatabaseName("IX_ImportPreviewBatches_ActiveDocument")
                .HasFilter("\"Lifecycle\" IN ('Open', 'Confirmed')");
            batch.HasIndex(value => value.ExpiresAt);
        });

        modelBuilder.Entity<ImportPreviewRow>(row =>
        {
            row.ToTable(table => table.HasCheckConstraint(
                "CK_ImportPreviewRow_PositiveAmount", "\"Amount\" IS NULL OR \"Amount\" > 0"));
            row.Property(value => value.Amount).HasColumnType("numeric(18,2)");
            row.Property(value => value.PostedDate).HasColumnType("date");
            row.Property(value => value.Direction).HasConversion<string>().HasMaxLength(20);
            row.Property(value => value.SourceDescription).HasMaxLength(500);
            row.Property(value => value.SourceSection).HasMaxLength(100);
            row.Property(value => value.Classification).HasConversion<string>().HasMaxLength(30);
            row.Property(value => value.ValidationErrorCodes).HasColumnType("jsonb");
            row.Property(value => value.WarningCodes).HasColumnType("jsonb");
            row.Property(value => value.DuplicateExpenseIds).HasColumnType("jsonb");
            row.Property(value => value.EditableExpenseDescription).HasMaxLength(500);
            row.Property(value => value.Category).HasMaxLength(100);
            row.HasOne(value => value.Batch).WithMany(value => value.Rows).HasForeignKey(value => value.BatchId)
                .OnDelete(DeleteBehavior.Cascade);
            row.HasIndex(value => new { value.BatchId, value.SourceRowOrdinal }).IsUnique();
        });

        modelBuilder.Entity<ImportExpenseProvenance>(provenance =>
        {
            provenance.ToTable(table => table.HasCheckConstraint(
                "CK_ImportExpenseProvenance_PositiveSourceRowOrdinal",
                "\"SourceRowOrdinal\" > 0"));
            provenance.HasKey(value => new { value.BatchId, value.SourceRowOrdinal });
            provenance.HasOne(value => value.Batch)
                .WithMany(value => value.Provenance)
                .HasForeignKey(value => value.BatchId)
                .OnDelete(DeleteBehavior.Cascade);
            provenance.HasOne(value => value.Expense)
                .WithMany()
                .HasForeignKey(value => value.ExpenseId)
                .OnDelete(DeleteBehavior.SetNull);
            provenance.HasIndex(value => value.ExpenseId)
                .IsUnique()
                .HasFilter("\"ExpenseId\" IS NOT NULL");
        });

        modelBuilder.Entity<ImportInflowProvenance>(provenance =>
        {
            provenance.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_ImportInflowProvenance_PositiveSourceRowOrdinal",
                    "\"SourceRowOrdinal\" > 0");
                table.HasCheckConstraint(
                    "CK_ImportInflowProvenance_OwnerConsistency",
                    "(\"AccountInflowId\" IS NULL AND \"AccountInflowOwnerId\" IS NULL) OR " +
                    "(\"AccountInflowId\" IS NOT NULL AND \"AccountInflowOwnerId\" IS NOT NULL AND " +
                    "\"AccountInflowOwnerId\" = \"OwnerId\")");
            });
            provenance.HasKey(value => new { value.BatchId, value.SourceRowOrdinal });
            provenance.HasOne(value => value.Batch)
                .WithMany(value => value.InflowProvenance)
                .HasForeignKey(value => new { value.BatchId, value.OwnerId })
                .HasPrincipalKey(value => new { value.Id, value.OwnerId })
                .HasConstraintName("FK_ImportInflowProvenance_Batch_Owner")
                .OnDelete(DeleteBehavior.Cascade);
            provenance.HasOne(value => value.AccountInflow)
                .WithMany()
                .HasForeignKey(value => new { value.AccountInflowId, value.AccountInflowOwnerId })
                .HasPrincipalKey(value => new { value.Id, value.OwnerId })
                .HasConstraintName("FK_ImportInflowProvenance_AccountInflow_Owner")
                .OnDelete(DeleteBehavior.SetNull);
            provenance.HasIndex(value => value.AccountInflowId)
                .IsUnique()
                .HasFilter("\"AccountInflowId\" IS NOT NULL");
        });

        modelBuilder.Entity<Commitment>(commitment =>
        {
            commitment.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_Commitment_Text",
                    "length(btrim(\"Name\")) > 0 AND length(btrim(\"Category\")) > 0");
                table.HasCheckConstraint(
                    "CK_Commitment_Enums",
                    "\"Lifecycle\" IN ('Active', 'Paused', 'Ended') AND " +
                    "\"Cadence\" IN ('Weekly', 'Monthly', 'Yearly') AND " +
                    "\"TimingKind\" IN ('Weekday', 'DayOfMonth', 'MonthEnd', 'MonthAndDay') AND " +
                    "\"AmountMode\" IN ('Fixed', 'Range')");
                table.HasCheckConstraint(
                    "CK_Commitment_Timing",
                    "(\"Cadence\" = 'Weekly' AND \"TimingKind\" = 'Weekday' AND \"ExpectedDayOfWeek\" IS NOT NULL AND \"ExpectedDayOfWeek\" IN ('Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday') AND \"ExpectedDay\" IS NULL AND \"ExpectedMonth\" IS NULL) OR " +
                    "(\"Cadence\" = 'Monthly' AND \"TimingKind\" = 'DayOfMonth' AND \"ExpectedDayOfWeek\" IS NULL AND \"ExpectedDay\" IS NOT NULL AND \"ExpectedDay\" BETWEEN 1 AND 31 AND \"ExpectedMonth\" IS NULL) OR " +
                    "(\"Cadence\" = 'Monthly' AND \"TimingKind\" = 'MonthEnd' AND \"ExpectedDayOfWeek\" IS NULL AND \"ExpectedDay\" IS NULL AND \"ExpectedMonth\" IS NULL) OR " +
                    "(\"Cadence\" = 'Yearly' AND \"TimingKind\" = 'MonthAndDay' AND \"ExpectedDayOfWeek\" IS NULL AND \"ExpectedMonth\" IS NOT NULL AND \"ExpectedMonth\" BETWEEN 1 AND 12 AND \"ExpectedDay\" IS NOT NULL AND \"ExpectedDay\" BETWEEN 1 AND " +
                    "CASE WHEN \"ExpectedMonth\" = 2 THEN 29 WHEN \"ExpectedMonth\" IN (4, 6, 9, 11) THEN 30 ELSE 31 END)");
                table.HasCheckConstraint(
                    "CK_Commitment_Windows",
                    "\"WindowBeforeDays\" >= 0 AND \"WindowAfterDays\" >= 0");
                table.HasCheckConstraint(
                    "CK_Commitment_Amount",
                    "(\"AmountMode\" = 'Fixed' AND \"ExpectedAmount\" IS NOT NULL AND \"ExpectedAmount\" > 0 AND \"ExpectedMinimumAmount\" IS NULL AND \"ExpectedMaximumAmount\" IS NULL) OR " +
                    "(\"AmountMode\" = 'Range' AND \"ExpectedAmount\" IS NULL AND \"ExpectedMinimumAmount\" IS NOT NULL AND \"ExpectedMinimumAmount\" > 0 AND \"ExpectedMaximumAmount\" IS NOT NULL AND \"ExpectedMaximumAmount\" >= \"ExpectedMinimumAmount\")");
                table.HasCheckConstraint(
                    "CK_Commitment_Origin",
                    "(\"OriginAlgorithmVersion\" IS NULL AND \"OriginEvidenceFingerprint\" IS NULL) OR " +
                    "(\"OriginAlgorithmVersion\" IS NOT NULL AND length(btrim(\"OriginAlgorithmVersion\")) > 0 AND \"OriginEvidenceFingerprint\" IS NOT NULL AND octet_length(\"OriginEvidenceFingerprint\") = 32)");
                table.HasCheckConstraint(
                    "CK_Commitment_Timestamps",
                    "\"UpdatedAt\" >= \"CreatedAt\"");
            });
            commitment.Property(value => value.Name).HasMaxLength(500);
            commitment.Property(value => value.Category).HasMaxLength(100);
            commitment.Property(value => value.Lifecycle).HasConversion<string>().HasMaxLength(20);
            commitment.Property(value => value.Cadence).HasConversion<string>().HasMaxLength(20);
            commitment.Property(value => value.TimingKind).HasConversion<string>().HasMaxLength(30);
            commitment.Property(value => value.ExpectedDayOfWeek).HasConversion<string>().HasMaxLength(20);
            commitment.Property(value => value.AmountMode).HasConversion<string>().HasMaxLength(20);
            commitment.Property(value => value.ExpectedAmount).HasColumnType("numeric(18,2)");
            commitment.Property(value => value.ExpectedMinimumAmount).HasColumnType("numeric(18,2)");
            commitment.Property(value => value.ExpectedMaximumAmount).HasColumnType("numeric(18,2)");
            commitment.Property(value => value.OriginAlgorithmVersion).HasMaxLength(100);
            commitment.Property(value => value.OriginEvidenceFingerprint).HasColumnType("bytea").HasMaxLength(32);
            commitment.HasAlternateKey(value => new { value.Id, value.OwnerId })
                .HasName("AK_Commitments_Id_OwnerId");
            commitment.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            commitment.HasIndex(value => new { value.OwnerId, value.OriginEvidenceFingerprint })
                .IsUnique()
                .HasDatabaseName("UX_Commitments_Owner_OriginFingerprint")
                .HasFilter("\"OriginEvidenceFingerprint\" IS NOT NULL");
        });

        modelBuilder.Entity<CommitmentOccurrence>(occurrence =>
        {
            occurrence.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_CommitmentOccurrence_Kind",
                    "\"Kind\" IN ('ConfirmationEvidence', 'RecordedPayment')");
                table.HasCheckConstraint(
                    "CK_CommitmentOccurrence_Slot",
                    "(\"Kind\" = 'ConfirmationEvidence' AND \"SlotAnchor\" IS NULL) OR (\"Kind\" = 'RecordedPayment' AND \"SlotAnchor\" IS NOT NULL)");
            });
            occurrence.HasKey(value => new { value.CommitmentId, value.ExpenseId });
            occurrence.Property(value => value.Kind).HasConversion<string>().HasMaxLength(30);
            occurrence.HasOne(value => value.Commitment).WithMany(value => value.Occurrences)
                .HasForeignKey(value => value.CommitmentId).OnDelete(DeleteBehavior.Cascade);
            occurrence.HasOne(value => value.Expense).WithMany()
                .HasForeignKey(value => value.ExpenseId).OnDelete(DeleteBehavior.Cascade);
            occurrence.HasIndex(value => value.ExpenseId).IsUnique();
            occurrence.HasIndex(value => new { value.CommitmentId, value.SlotAnchor })
                .IsUnique()
                .HasDatabaseName("UX_CommitmentOccurrences_Commitment_Slot")
                .HasFilter("\"SlotAnchor\" IS NOT NULL");
        });

        modelBuilder.Entity<CommitmentCandidateDismissal>(dismissal =>
        {
            dismissal.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_CommitmentCandidateDismissal_FingerprintLength",
                    "octet_length(\"EvidenceFingerprint\") = 32");
                table.HasCheckConstraint(
                    "CK_CommitmentCandidateDismissal_Cadence",
                    "\"Cadence\" IN ('Weekly', 'Monthly', 'Yearly')");
                table.HasCheckConstraint(
                    "CK_CommitmentCandidateDismissal_AlgorithmVersion",
                    "length(btrim(\"AlgorithmVersion\")) > 0");
            });
            dismissal.Property(value => value.AlgorithmVersion).HasMaxLength(100);
            dismissal.Property(value => value.Cadence).HasConversion<string>().HasMaxLength(20);
            dismissal.Property(value => value.EvidenceFingerprint).HasColumnType("bytea").HasMaxLength(32);
            dismissal.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            dismissal.HasIndex(value => new
            {
                value.OwnerId,
                value.AlgorithmVersion,
                value.Cadence,
                value.EvidenceFingerprint
            }).IsUnique().HasDatabaseName("UX_CandidateDismissals_Owner_Origin");
        });

        modelBuilder.Entity<CommitmentChangeDismissal>(dismissal =>
        {
            dismissal.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_CommitmentChangeDismissal_FingerprintLength",
                    "octet_length(\"EvidenceFingerprint\") = 32");
                table.HasCheckConstraint(
                    "CK_CommitmentChangeDismissal_Dimension",
                    "\"Dimension\" IN ('Amount', 'Timing', 'Missing')");
                table.HasCheckConstraint(
                    "CK_CommitmentChangeDismissal_AlgorithmVersion",
                    "length(btrim(\"AlgorithmVersion\")) > 0");
            });
            dismissal.Property(value => value.AlgorithmVersion).HasMaxLength(100);
            dismissal.Property(value => value.Dimension).HasConversion<string>().HasMaxLength(20);
            dismissal.Property(value => value.EvidenceFingerprint).HasColumnType("bytea").HasMaxLength(32);
            dismissal.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            dismissal.HasOne(value => value.Commitment).WithMany()
                .HasForeignKey(value => new { value.CommitmentId, value.OwnerId })
                .HasPrincipalKey(value => new { value.Id, value.OwnerId })
                .OnDelete(DeleteBehavior.Cascade);
            dismissal.HasIndex(value => new { value.OwnerId, value.CommitmentId })
                .HasDatabaseName("IX_CommitmentChangeDismissals_Owner_Commitment");
            dismissal.HasIndex(value => new
            {
                value.OwnerId,
                value.CommitmentId,
                value.AlgorithmVersion,
                value.Dimension,
                value.EvidenceFingerprint
            }).IsUnique().HasDatabaseName("UX_CommitmentChangeDismissals_Owner_Assessment");
        });

        modelBuilder.Entity<PaycheckProfile>(profile =>
        {
            profile.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Text", "length(btrim(\"DisplayName\")) > 0");
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Enums",
                    "\"Lifecycle\" IN ('Active', 'Paused', 'Ended') AND " +
                    "\"Cadence\" IN ('Weekly', 'Biweekly', 'Semimonthly', 'Monthly') AND " +
                    "\"AmountMode\" IN ('Fixed', 'Range')");
                // Explicit IS NOT NULL guards keep PostgreSQL CHECK's unknown result
                // from accepting incomplete nullable schedule shapes.
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Schedule",
                    "(\"Cadence\" IN ('Weekly', 'Biweekly') AND \"ReferenceAnchorDate\" IS NOT NULL AND \"FirstMonthAnchor\" IS NULL AND \"SecondMonthAnchor\" IS NULL) OR " +
                    "(\"Cadence\" = 'Monthly' AND \"ReferenceAnchorDate\" IS NULL AND \"FirstMonthAnchor\" IS NOT NULL AND \"FirstMonthAnchor\" BETWEEN 1 AND 31 AND \"SecondMonthAnchor\" IS NULL) OR " +
                    "(\"Cadence\" = 'Semimonthly' AND \"ReferenceAnchorDate\" IS NULL AND \"FirstMonthAnchor\" IS NOT NULL AND \"SecondMonthAnchor\" IS NOT NULL AND " +
                    "\"FirstMonthAnchor\" BETWEEN 1 AND 31 AND \"SecondMonthAnchor\" BETWEEN 1 AND 31 AND \"FirstMonthAnchor\" < \"SecondMonthAnchor\" AND " +
                    "LEAST(\"SecondMonthAnchor\", 28) - LEAST(\"FirstMonthAnchor\", 28) >= 7 AND 28 - LEAST(\"SecondMonthAnchor\", 28) + LEAST(\"FirstMonthAnchor\", 28) >= 7)");
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Windows",
                    "\"WindowBeforeDays\" BETWEEN 0 AND 3 AND \"WindowAfterDays\" BETWEEN 0 AND 3");
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Amount",
                    "(\"AmountMode\" = 'Fixed' AND \"ExpectedAmount\" IS NOT NULL AND \"ExpectedAmount\" > 0 AND \"ExpectedMinimumAmount\" IS NULL AND \"ExpectedMaximumAmount\" IS NULL) OR " +
                    "(\"AmountMode\" = 'Range' AND \"ExpectedAmount\" IS NULL AND \"ExpectedMinimumAmount\" IS NOT NULL AND \"ExpectedMinimumAmount\" > 0 AND " +
                    "\"ExpectedMaximumAmount\" IS NOT NULL AND \"ExpectedMaximumAmount\" > \"ExpectedMinimumAmount\")");
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Origin",
                    "(\"OriginAlgorithmVersion\" IS NULL AND \"OriginEvidenceFingerprint\" IS NULL) OR " +
                    "(\"OriginAlgorithmVersion\" IS NOT NULL AND length(btrim(\"OriginAlgorithmVersion\")) > 0 AND \"OriginEvidenceFingerprint\" IS NOT NULL AND octet_length(\"OriginEvidenceFingerprint\") = 32)");
                table.HasCheckConstraint(
                    "CK_PaycheckProfile_Timestamps", "\"UpdatedAt\" >= \"CreatedAt\"");
            });
            profile.Property(value => value.DisplayName).HasMaxLength(500);
            profile.Property(value => value.Lifecycle).HasConversion<string>().HasMaxLength(20);
            profile.Property(value => value.Cadence).HasConversion<string>().HasMaxLength(20);
            profile.Property(value => value.ReferenceAnchorDate).HasColumnType("date");
            profile.Property(value => value.AmountMode).HasConversion<string>().HasMaxLength(20);
            profile.Property(value => value.ExpectedAmount).HasColumnType("numeric(18,2)");
            profile.Property(value => value.ExpectedMinimumAmount).HasColumnType("numeric(18,2)");
            profile.Property(value => value.ExpectedMaximumAmount).HasColumnType("numeric(18,2)");
            profile.Property(value => value.OriginAlgorithmVersion).HasMaxLength(100);
            profile.Property(value => value.OriginEvidenceFingerprint).HasColumnType("bytea").HasMaxLength(32);
            profile.HasAlternateKey(value => new { value.Id, value.OwnerId })
                .HasName("AK_PaycheckProfiles_Id_OwnerId");
            profile.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            profile.HasIndex(value => value.OwnerId);
            profile.HasIndex(value => new { value.OwnerId, value.OriginAlgorithmVersion, value.OriginEvidenceFingerprint })
                .IsUnique().HasDatabaseName("UX_PaycheckProfiles_Owner_Origin")
                .HasFilter("\"OriginEvidenceFingerprint\" IS NOT NULL");
        });

        modelBuilder.Entity<PaycheckOccurrence>(occurrence =>
        {
            occurrence.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_PaycheckOccurrence_Kind",
                    "\"Kind\" IN ('ConfirmationEvidence', 'RecordedReceipt')");
                table.HasCheckConstraint(
                    "CK_PaycheckOccurrence_EvidenceRevision",
                    "\"EvidenceRevisionAtAssignment\" <> '00000000-0000-0000-0000-000000000000'::uuid");
                table.HasCheckConstraint(
                    "CK_PaycheckOccurrence_TimingOffset",
                    "\"Kind\" = 'RecordedReceipt' OR \"TimingOffsetDays\" BETWEEN -3 AND 3");
            });
            occurrence.HasKey(value => new { value.PaycheckProfileId, value.AccountInflowId });
            occurrence.Property(value => value.Kind).HasConversion<string>().HasMaxLength(30);
            occurrence.Property(value => value.SlotAnchor).HasColumnType("date");
            occurrence.HasOne(value => value.PaycheckProfile).WithMany(value => value.Occurrences)
                .HasForeignKey(value => new { value.PaycheckProfileId, value.OwnerId })
                .HasPrincipalKey(value => new { value.Id, value.OwnerId })
                .HasConstraintName("FK_PaycheckOccurrence_Profile_Owner")
                .OnDelete(DeleteBehavior.Cascade);
            occurrence.HasOne(value => value.AccountInflow).WithMany()
                .HasForeignKey(value => new { value.AccountInflowId, value.OwnerId })
                .HasPrincipalKey(value => new { value.Id, value.OwnerId })
                .HasConstraintName("FK_PaycheckOccurrence_AccountInflow_Owner")
                .OnDelete(DeleteBehavior.Cascade);
            occurrence.HasIndex(value => value.AccountInflowId).IsUnique();
            occurrence.HasIndex(value => new { value.PaycheckProfileId, value.SlotAnchor })
                .IsUnique().HasDatabaseName("UX_PaycheckOccurrences_Profile_Slot");
        });

        modelBuilder.Entity<PaycheckCandidateDismissal>(dismissal =>
        {
            dismissal.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_PaycheckCandidateDismissal_AlgorithmVersion", "length(btrim(\"AlgorithmVersion\")) > 0");
                table.HasCheckConstraint(
                    "CK_PaycheckCandidateDismissal_Cadence", "\"Cadence\" IN ('Weekly', 'Biweekly', 'Semimonthly', 'Monthly')");
                table.HasCheckConstraint(
                    "CK_PaycheckCandidateDismissal_FingerprintLength", "octet_length(\"EvidenceFingerprint\") = 32");
            });
            dismissal.Property(value => value.AlgorithmVersion).HasMaxLength(100);
            dismissal.Property(value => value.Cadence).HasConversion<string>().HasMaxLength(20);
            dismissal.Property(value => value.EvidenceFingerprint).HasColumnType("bytea").HasMaxLength(32);
            dismissal.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            dismissal.HasIndex(value => new { value.OwnerId, value.AlgorithmVersion, value.Cadence, value.EvidenceFingerprint })
                .IsUnique().HasDatabaseName("UX_PaycheckCandidateDismissals_Owner_Origin");
        });

        modelBuilder.Entity<DeviceSession>(session =>
        {
            session.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_DeviceSession_SecretHash", "octet_length(\"SecretHash\") = 32");
                table.HasCheckConstraint(
                    "CK_DeviceSession_StampHash", "octet_length(\"SecurityStampHash\") = 32");
                table.HasCheckConstraint(
                    "CK_DeviceSession_Expiry", "\"AbsoluteExpiresAt\" > \"CreatedAt\"");
                table.HasCheckConstraint(
                    "CK_DeviceSession_LastUsed", "\"LastUsedAt\" >= \"CreatedAt\"");
            });
            session.Property(value => value.SecretHash).HasColumnType("bytea").HasMaxLength(32)
                .IsConcurrencyToken();
            session.Property(value => value.SecurityStampHash).HasColumnType("bytea").HasMaxLength(32);
            session.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            session.HasIndex(value => value.OwnerId);
        });

        modelBuilder.Entity<CreateRequestReceipt>(receipt =>
        {
            receipt.ToTable(table =>
            {
                table.HasCheckConstraint(
                    "CK_CreateRequestReceipt_Kind",
                    "\"RecordKind\" IN ('Expense', 'AccountInflow')");
                table.HasCheckConstraint(
                    "CK_CreateRequestReceipt_Fingerprint",
                    "octet_length(\"RequestFingerprint\") = 32");
                table.HasCheckConstraint(
                    "CK_CreateRequestReceipt_KindLink",
                    "(\"RecordKind\" = 'Expense' AND \"AccountInflowId\" IS NULL AND \"AccountInflowOwnerId\" IS NULL) OR " +
                    "(\"RecordKind\" = 'AccountInflow' AND \"ExpenseId\" IS NULL)");
                table.HasCheckConstraint(
                    "CK_CreateRequestReceipt_InflowOwner",
                    "(\"AccountInflowId\" IS NULL AND \"AccountInflowOwnerId\" IS NULL) OR " +
                    "(\"AccountInflowId\" IS NOT NULL AND \"AccountInflowOwnerId\" = \"OwnerId\")");
            });
            receipt.HasKey(value => new { value.OwnerId, value.RequestKey });
            receipt.Property(value => value.RecordKind).HasMaxLength(20);
            receipt.Property(value => value.RequestFingerprint).HasColumnType("bytea").HasMaxLength(32);
            receipt.HasOne(value => value.Owner).WithMany().HasForeignKey(value => value.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);
            receipt.HasOne(value => value.Expense)
                .WithMany()
                .HasForeignKey(value => value.ExpenseId)
                .OnDelete(DeleteBehavior.SetNull);
            receipt.HasOne(value => value.AccountInflow)
                .WithMany()
                .HasForeignKey(value => new { value.AccountInflowId, value.AccountInflowOwnerId })
                .HasPrincipalKey(value => new { value.Id, value.OwnerId })
                .HasConstraintName("FK_CreateRequestReceipts_AccountInflow_Owner")
                .OnDelete(DeleteBehavior.SetNull);
            receipt.HasIndex(value => value.ExpenseId)
                .IsUnique()
                .HasFilter("\"ExpenseId\" IS NOT NULL");
            receipt.HasIndex(value => value.AccountInflowId)
                .IsUnique()
                .HasFilter("\"AccountInflowId\" IS NOT NULL");
        });

        modelBuilder.Entity<BudgetLimit>()
            .HasOne(b => b.User)
            .WithMany()
            .HasForeignKey(b => b.UserId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
