import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomeCommitmentLink from "./HomeCommitmentLink";
import i18n from "../../../shared/localization/i18n";
import { commitmentsApi } from "../../commitments/api/commitmentsApi";
import { clearSession, establishSession } from "../../../shared/auth/session";

vi.mock("../../commitments/api/commitmentsApi", () => ({
  commitmentsApi: { getPaymentCandidates: vi.fn(), linkPayment: vi.fn() },
}));

const item = { commitmentId: "c375a2a2-3f95-43b0-985e-a9360237b0b7", commitmentName: "Rent", slotAnchor: "2026-09-01" };
const candidate = (overrides = {}) => ({
  expenseId: 11, date: "2026-09-02", amount: "1200.00", description: "Landlord", category: "bills",
  source: "manual", daysFromAnchor: 1, isAmountExpected: true, ...overrides,
});
const listed = (candidates) => ({ data: { commitmentId: item.commitmentId, slotAnchor: item.slotAnchor, candidates } });
const failure = (status, code) => Object.assign(new Error("x"), { response: { status, data: { code } } });
const onLinked = vi.fn();
const onClose = vi.fn();
const renderLink = () => render(<HomeCommitmentLink item={item} onLinked={onLinked} onClose={onClose} />);

beforeEach(() => {
  vi.resetAllMocks();
  establishSession("test-token", "owner@example.test");
  commitmentsApi.getPaymentCandidates.mockResolvedValue(listed([candidate(), candidate({ expenseId: 12, description: "Other", amount: "900.00", isAmountExpected: false })]));
  commitmentsApi.linkPayment.mockResolvedValue({ data: { alreadyLinked: false } });
});
afterEach(async () => { clearSession(); await i18n.changeLanguage("en"); });

describe("HomeCommitmentLink", () => {
  it("loads candidates on mount and lists date, description and amount", async () => {
    renderLink();
    const group = await screen.findByRole("group", { name: "Link a transaction to Rent" });
    expect(await within(group).findByRole("radio", { name: /Landlord · \$1,200\.00/ })).not.toBeChecked();
    expect(commitmentsApi.getPaymentCandidates).toHaveBeenCalledWith(item.commitmentId, "2026-09-01");
    expect(within(group).getByRole("button", { name: "Link transaction" })).toBeDisabled();
  });

  it("warns when the chosen amount differs and still links", async () => {
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Other/ }));
    expect(screen.getByText(/isn’t the amount you expected/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(commitmentsApi.linkPayment).toHaveBeenCalledWith(item.commitmentId, { expenseId: 12, slotAnchor: "2026-09-01" });
    expect(onLinked).toHaveBeenCalledWith(12);
  });

  it("shows an empty state with Check again", async () => {
    commitmentsApi.getPaymentCandidates.mockResolvedValue(listed([]));
    renderLink();
    expect(await screen.findByText(/No unlinked expense matches/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it.each([
    ["commitment_not_active", /isn’t active/],
    ["payment_slot_unavailable", /no longer due/],
  ])("hides the form on %s", async (code, text) => {
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    commitmentsApi.linkPayment.mockRejectedValue(failure(409, code));
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(onLinked).not.toHaveBeenCalled();
  });

  it.each([
    ["payment_conflict", /already linked elsewhere/],
    ["payment_expense_unavailable", /no longer available/],
  ])("keeps the form and offers Check again on %s", async (code, text) => {
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    commitmentsApi.linkPayment.mockRejectedValue(failure(409, code));
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(commitmentsApi.getPaymentCandidates).toHaveBeenCalledTimes(2);
    await screen.findByRole("radio", { name: /Landlord/ });
    expect(screen.queryByText(text)).toBeNull();
  });

  it("blocks resubmitting after an unknown outcome until Check again", async () => {
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    commitmentsApi.linkPayment.mockRejectedValue(new Error("network"));
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(await screen.findByText(/couldn’t confirm whether the link was saved/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Link transaction" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByRole("radio", { name: /Landlord/ });
    expect(screen.queryByText(/couldn’t confirm/)).toBeNull();
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(1);
  });

  it("treats a server error as unknown", async () => {
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    commitmentsApi.linkPayment.mockRejectedValue(failure(500, "payment_failed"));
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(await screen.findByText(/couldn’t confirm whether the link was saved/)).toBeInTheDocument();
  });

  it("offers Try again when candidates fail to load, and Cancel closes", async () => {
    const user = userEvent.setup();
    commitmentsApi.getPaymentCandidates.mockRejectedValueOnce(failure(500, null));
    renderLink();
    expect(await screen.findByText(/couldn’t complete that/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("radio", { name: /Landlord/ });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("is localized in Spanish", async () => {
    await i18n.changeLanguage("es");
    renderLink();
    expect(await screen.findByRole("group", { name: "Vincular una transacción a Rent" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Vincular transacción" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /2 sep 2026 · Landlord/ })).toBeInTheDocument();
  });
});
