using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace backend.Migrations
{
    /// <inheritdoc />
    public partial class AddCommitmentRecordedPayments : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_CommitmentOccurrence_Kind",
                table: "CommitmentOccurrences");

            migrationBuilder.AddColumn<DateOnly>(
                name: "SlotAnchor",
                table: "CommitmentOccurrences",
                type: "date",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "UX_CommitmentOccurrences_Commitment_Slot",
                table: "CommitmentOccurrences",
                columns: new[] { "CommitmentId", "SlotAnchor" },
                unique: true,
                filter: "\"SlotAnchor\" IS NOT NULL");

            migrationBuilder.AddCheckConstraint(
                name: "CK_CommitmentOccurrence_Kind",
                table: "CommitmentOccurrences",
                sql: "\"Kind\" IN ('ConfirmationEvidence', 'RecordedPayment')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_CommitmentOccurrence_Slot",
                table: "CommitmentOccurrences",
                sql: "(\"Kind\" = 'ConfirmationEvidence' AND \"SlotAnchor\" IS NULL) OR (\"Kind\" = 'RecordedPayment' AND \"SlotAnchor\" IS NOT NULL)");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                """
                DO $migration$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "CommitmentOccurrences" WHERE "Kind" = 'RecordedPayment') THEN
                        RAISE EXCEPTION 'Cannot roll back commitment recorded payments while recorded payment links exist.';
                    END IF;
                END
                $migration$;
                """);

            migrationBuilder.DropIndex(
                name: "UX_CommitmentOccurrences_Commitment_Slot",
                table: "CommitmentOccurrences");

            migrationBuilder.DropCheckConstraint(
                name: "CK_CommitmentOccurrence_Kind",
                table: "CommitmentOccurrences");

            migrationBuilder.DropCheckConstraint(
                name: "CK_CommitmentOccurrence_Slot",
                table: "CommitmentOccurrences");

            migrationBuilder.DropColumn(
                name: "SlotAnchor",
                table: "CommitmentOccurrences");

            migrationBuilder.AddCheckConstraint(
                name: "CK_CommitmentOccurrence_Kind",
                table: "CommitmentOccurrences",
                sql: "\"Kind\" = 'ConfirmationEvidence'");
        }
    }
}
