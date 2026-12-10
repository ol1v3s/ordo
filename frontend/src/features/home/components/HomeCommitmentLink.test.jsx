import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomeCommitmentLink from "./HomeCommitmentLink";
import i18n from "../../../shared/localization/i18n";
import { commitmentsApi } from "../../commitments/api/commitmentsApi";
import { clearSession, establishSession } from "../../../shared/auth/session";

vi.mock("../../commitments/api/commitmentsApi", () => ({
  commitmentsApi: { getPaymentCandidates: vi.fn(), linkPayment: vi.fn(), getCommitments: vi.fn() },
}));

const item = { commitmentId: "c375a2a2-3f95-43b0-985e-a9360237b0b7", commitmentName: "Rent", slotAnchor: "2026-09-01" };
const candidate = (overrides = {}) => ({
  expenseId: 11, date: "2026-09-02", amount: "1200.00", description: "Landlord", category: "bills",
  source: "manual", daysFromAnchor: 1, isAmountExpected: true, ...overrides,
});
const listed = (candidates) => ({ data: { commitmentId: item.commitmentId, slotAnchor: item.slotAnchor, candidates } });
const failure = (status, code) => Object.assign(new Error("x"), { response: { status, data: { code } } });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
// GET /api/commitments: one item per recurring expense, with its linked payments (#377).
const payment = (expenseId, slotAnchor = item.slotAnchor) => ({
  expenseId, date: "2026-09-02", amount: "1200.00", description: "Landlord", category: "bills", source: "manual", slotAnchor,
});
const commitmentsWith = (payments) => ({ data: [
  { id: "0b0f7c1e-2d7e-4f7a-9a51-6c1b7d1e2f30", name: "Gym", payments: [payment(11)] },
  { id: item.commitmentId, name: "Rent", payments },
] });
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

  // Link Landlord (11) and get no answer back.
  const linkUnclear = async (user) => {
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    commitmentsApi.linkPayment.mockRejectedValueOnce(new Error("network"));
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    await screen.findByText(/couldn’t confirm whether the link was saved/);
  };

  it("locks the choice after an unknown outcome and offers Try again, Check again and Cancel", async () => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    expect(screen.getByText("We couldn’t confirm whether the link was saved. Try again or check again.")).toBeInTheDocument();
    screen.getAllByRole("radio").forEach((radio) => expect(radio).toBeDisabled());
    expect(screen.queryByRole("button", { name: "Link transaction" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(1);
    expect(onLinked).not.toHaveBeenCalled();
  });

  it.each([false, true])("Try again re-sends the same link and hands off (alreadyLinked: %s)", async (alreadyLinked) => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    commitmentsApi.linkPayment.mockResolvedValueOnce({ data: { commitmentId: item.commitmentId, expenseId: 11, slotAnchor: "2026-09-01", alreadyLinked } });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(2);
    expect(commitmentsApi.linkPayment).toHaveBeenLastCalledWith(item.commitmentId, { expenseId: 11, slotAnchor: "2026-09-01" });
    expect(onLinked).toHaveBeenCalledWith(11);
  });

  it("shows a refused Try again as a normal link error and unlocks the list", async () => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    commitmentsApi.linkPayment.mockRejectedValueOnce(failure(409, "payment_conflict"));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/already linked elsewhere/)).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t confirm/)).toBeNull();
    screen.getAllByRole("radio").forEach((radio) => expect(radio).toBeEnabled());
    expect(screen.getByRole("button", { name: "Link transaction" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("stays unclear when Try again is unclear again", async () => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    commitmentsApi.linkPayment.mockRejectedValueOnce(failure(503, null));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled());
    expect(screen.getByText(/couldn’t confirm whether the link was saved/)).toHaveFocus();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    screen.getAllByRole("radio").forEach((radio) => expect(radio).toBeDisabled());
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(2);
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("hands off when Check again finds the exact link", async () => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    commitmentsApi.getCommitments.mockResolvedValueOnce(commitmentsWith([payment(10, "2026-08-01"), payment(11)]));
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(onLinked).toHaveBeenCalledWith(11);
    expect(commitmentsApi.getPaymentCandidates).toHaveBeenCalledTimes(1);
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no link", []],
    ["a different expense on that date", [payment(12)]],
    ["the same expense for another date", [payment(11, "2026-08-01")]],
  ])("shows Not linked yet and reloads the list when Check again finds %s", async (_, payments) => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    commitmentsApi.getCommitments.mockResolvedValueOnce(commitmentsWith(payments));
    await user.click(screen.getByRole("button", { name: "Check again" }));
    const note = await screen.findByText("Not linked yet. Choose a transaction to try again.");
    await waitFor(() => expect(commitmentsApi.getPaymentCandidates).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Link transaction" })).toBeEnabled());
    expect(note).toHaveFocus();
    expect(screen.getByText("Not linked yet. Choose a transaction to try again.")).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t confirm/)).toBeNull();
    screen.getAllByRole("radio").forEach((radio) => expect(radio).toBeEnabled());
    expect(onLinked).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(screen.queryByText(/Not linked yet/)).toBeNull();
    expect(onLinked).toHaveBeenCalledWith(11);
  });

  it.each([
    ["no answer", () => Promise.reject(new Error("network"))],
    ["a server error", () => Promise.reject(failure(500, null))],
    ["a refused read", () => Promise.reject(failure(401, null))],
    ["an unreadable answer", () => Promise.resolve({ data: { commitments: [] } })],
    ["payments missing", () => Promise.resolve({ data: [{ id: item.commitmentId, name: "Rent" }] })],
  ])("stays unclear when the check fails with %s", async (_, answer) => {
    const user = userEvent.setup();
    renderLink();
    await linkUnclear(user);
    commitmentsApi.getCommitments.mockImplementationOnce(answer);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled());
    expect(screen.getByText(/couldn’t confirm whether the link was saved/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.queryByText(/Not linked yet/)).toBeNull();
    expect(commitmentsApi.getPaymentCandidates).toHaveBeenCalledTimes(1);
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("sends nothing on a second click and turns Cancel off while waiting", async () => {
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    const first = deferred();
    commitmentsApi.linkPayment.mockReturnValueOnce(first.promise);
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(1);
    await act(async () => first.reject(new Error("network")));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();

    const retry = deferred();
    commitmentsApi.linkPayment.mockReturnValueOnce(retry.promise);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(2);
    expect(commitmentsApi.getCommitments).not.toHaveBeenCalled();
    await act(async () => retry.reject(new Error("network")));

    const check = deferred();
    commitmentsApi.getCommitments.mockReturnValueOnce(check.promise);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(commitmentsApi.getCommitments).toHaveBeenCalledTimes(1);
    expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(2);
    await act(async () => check.reject(new Error("network")));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores a link result that arrives after the picker closed", async () => {
    const user = userEvent.setup();
    const { unmount } = renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    const late = deferred();
    commitmentsApi.linkPayment.mockReturnValueOnce(late.promise);
    await user.click(screen.getByRole("button", { name: "Link transaction" }));
    unmount();
    await act(async () => late.resolve({ data: { alreadyLinked: false } }));
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("ignores a check result that arrives after the picker closed", async () => {
    const user = userEvent.setup();
    const { unmount } = renderLink();
    await linkUnclear(user);
    const late = deferred();
    commitmentsApi.getCommitments.mockReturnValueOnce(late.promise);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    unmount();
    await act(async () => late.resolve(commitmentsWith([])));
    expect(onLinked).not.toHaveBeenCalled();
    expect(commitmentsApi.getPaymentCandidates).toHaveBeenCalledTimes(1);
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

  it("words the unclear result and its actions in Spanish", async () => {
    await i18n.changeLanguage("es");
    const user = userEvent.setup();
    renderLink();
    await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
    commitmentsApi.linkPayment.mockRejectedValueOnce(new Error("network"));
    await user.click(screen.getByRole("button", { name: "Vincular transacción" }));
    expect(await screen.findByText("No pudimos confirmar si se guardó el vínculo. Inténtalo de nuevo o comprueba de nuevo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Intentar de nuevo" })).toBeEnabled();
    commitmentsApi.getCommitments.mockResolvedValueOnce(commitmentsWith([]));
    await user.click(screen.getByRole("button", { name: "Comprobar de nuevo" }));
    expect(await screen.findByText("Aún no está vinculado. Elige una transacción para intentarlo de nuevo.")).toBeInTheDocument();
  });
});
