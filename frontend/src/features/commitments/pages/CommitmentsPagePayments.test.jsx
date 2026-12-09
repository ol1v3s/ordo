import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import i18n from "../../../shared/localization/i18n";
import { commitmentsApi } from "../api/commitmentsApi";
import CommitmentsPage from "./CommitmentsPage";

vi.mock("../api/commitmentsApi", () => ({
  commitmentsApi: {
    getCandidates: vi.fn(), getCommitments: vi.fn(), getChanges: vi.fn(),
    unlinkPayment: vi.fn(), updateLifecycle: vi.fn(),
  },
}));

const payment = (expenseId, date, description) => ({
  expenseId, date, amount: "1200.00", description, category: "food", source: "manual", slotAnchor: date,
});
const newer = payment(12, "2026-07-02", "CARD 7731");
const older = payment(11, "2026-06-02", "CARD 5520");

const commitment = {
  id: "commitment-1", name: "Rent", category: "housing", lifecycle: "active", cadence: "monthly",
  timingKind: "dayofmonth", expectedDayOfWeek: null, expectedDay: 1, expectedMonth: null,
  windowBeforeDays: 1, windowAfterDays: 1, amountMode: "fixed", expectedAmount: 1200,
  expectedMinimumAmount: null, expectedMaximumAmount: null,
  evidence: [{ expenseId: 1, date: "2026-05-01", amount: "1200.00", description: "Rent transfer", category: "housing", source: "manual" }],
  payments: [newer, older],
};

let current;

async function renderPage() {
  const user = userEvent.setup();
  render(<MemoryRouter><CommitmentsPage /></MemoryRouter>);
  await screen.findByRole("heading", { name: "Rent" });
  return user;
}

const list = (heading = "Linked payments") => screen.getByRole("heading", { name: heading }).closest("div");

describe("linked payments on a recurring expense", () => {
  beforeEach(async () => {
    await act(() => i18n.changeLanguage("en"));
    current = [commitment];
    commitmentsApi.getCandidates.mockResolvedValue({ data: { candidates: [], dismissedCandidates: [] } });
    commitmentsApi.getCommitments.mockImplementation(async () => ({ data: current }));
    commitmentsApi.getChanges.mockResolvedValue({ data: { changes: [], evaluatedOn: "2026-07-10" } });
    commitmentsApi.unlinkPayment.mockImplementation(async (_id, expenseId) => {
      current = current.map((item) => ({ ...item, payments: item.payments.filter((value) => value.expenseId !== expenseId) }));
      return { data: "" };
    });
  });
  afterEach(async () => {
    cleanup();
    vi.clearAllMocks();
    await act(() => i18n.changeLanguage("en"));
  });

  it("lists payments newest first under the matching expenses, which have no unlink", async () => {
    await renderPage();
    const rows = within(list()).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("CARD 7731");
    expect(rows[0]).toHaveTextContent("Jul 2, 2026 · Groceries");
    expect(rows[0]).toHaveTextContent("$1,200.00");
    expect(rows[1]).toHaveTextContent("CARD 5520");
    const matching = screen.getByRole("heading", { name: "Matching expenses" });
    expect(matching.compareDocumentPosition(screen.getByRole("heading", { name: "Linked payments" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(matching.closest("div")).queryByRole("button")).not.toBeInTheDocument();
  });

  it("asks first, cancels without a request, then unlinks and reads everything again", async () => {
    const user = await renderPage();
    const name = "Unlink CARD 7731, Jul 2, 2026";
    await user.click(screen.getByRole("button", { name }));
    const confirmation = screen.getByRole("group", { name });
    expect(confirmation).toHaveTextContent("Unlink this payment? The transaction stays.");
    expect(within(confirmation).getByRole("button", { name: "Unlink" })).toHaveFocus();
    await user.click(within(confirmation).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name })).not.toBeInTheDocument();
    expect(commitmentsApi.unlinkPayment).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name })).toHaveFocus());

    await user.click(screen.getByRole("button", { name }));
    await user.click(within(screen.getByRole("group", { name })).getByRole("button", { name: "Unlink" }));
    expect(commitmentsApi.unlinkPayment).toHaveBeenCalledWith("commitment-1", 12);
    expect(await screen.findByText("Payment unlinked.")).toBeInTheDocument();
    expect(screen.queryByText("CARD 7731")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unlink CARD 5520, Jun 2, 2026" })).toBeEnabled();
    for (const read of [commitmentsApi.getCommitments, commitmentsApi.getCandidates, commitmentsApi.getChanges])
      expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps the payment and shows the error when unlinking fails", async () => {
    commitmentsApi.unlinkPayment.mockRejectedValue({ response: { status: 500, data: {} } });
    const user = await renderPage();
    const name = "Unlink CARD 7731, Jul 2, 2026";
    await user.click(screen.getByRole("button", { name }));
    await user.click(within(screen.getByRole("group", { name })).getByRole("button", { name: "Unlink" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("group", { name })).toBeInTheDocument();
    expect(screen.getByText("CARD 7731")).toBeInTheDocument();
  });

  it("keeps the list after another change and unlinks from a paused expense", async () => {
    commitmentsApi.updateLifecycle.mockImplementation(async (_id, lifecycle) => {
      current = current.map((item) => ({ ...item, lifecycle }));
      return { data: current[0] };
    });
    const user = await renderPage();
    await user.click(screen.getByRole("button", { name: "Actions for Rent" }));
    await user.click(screen.getByRole("button", { name: "Pause Rent" }));
    await screen.findByRole("button", { name: "Reactivate Rent" });
    expect(within(list()).getAllByRole("listitem")).toHaveLength(2);

    const name = "Unlink CARD 5520, Jun 2, 2026";
    await user.click(screen.getByRole("button", { name }));
    await user.click(within(screen.getByRole("group", { name })).getByRole("button", { name: "Unlink" }));
    await screen.findByText("Payment unlinked.");
    expect(within(list()).getAllByRole("listitem")).toHaveLength(1);
  });

  it("shows no list without payments, including an older response without the field", async () => {
    current = [{ ...commitment, payments: undefined }];
    await renderPage();
    expect(screen.queryByRole("heading", { name: "Linked payments" })).not.toBeInTheDocument();
  });

  it("works in Spanish", async () => {
    await act(() => i18n.changeLanguage("es"));
    const user = await renderPage();
    expect(within(list("Transacciones vinculadas")).getAllByRole("listitem")).toHaveLength(2);
    const button = screen.getByRole("button", { name: /^Desvincular CARD 7731, / });
    await user.click(button);
    const confirmation = screen.getByRole("group", { name: /^Desvincular CARD 7731, / });
    expect(confirmation).toHaveTextContent("¿Quitar este vínculo? La transacción se conserva.");
    expect(within(confirmation).getByRole("button", { name: "Cancelar" })).toBeEnabled();
    await user.click(within(confirmation).getByRole("button", { name: "Desvincular" }));
    expect(await screen.findByText("Vínculo eliminado.")).toBeInTheDocument();
    expect(screen.queryByText("CARD 7731")).not.toBeInTheDocument();
  });
});
