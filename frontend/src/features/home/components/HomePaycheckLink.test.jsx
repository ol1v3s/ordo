import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomePaycheckLink from "./HomePaycheckLink";
import i18n from "../../../shared/localization/i18n";
import { paychecksApi } from "../../paychecks/api/paychecksApi";
import { inflowsApi } from "../../inflows/api/inflowsApi";
import { clearSession, establishSession } from "../../../shared/auth/session";
import { makeCandidateResponse, makePaycheck, makePaychecksResponse } from "../../paychecks/test/paycheckFixtures";

vi.mock("../../paychecks/api/paychecksApi", () => ({ paychecksApi: { getCandidates: vi.fn(), getPaychecks: vi.fn(), recordReceipt: vi.fn() } }));
vi.mock("../../inflows/api/inflowsApi", () => ({ inflowsApi: { getAll: vi.fn() } }));

const response = (data) => ({ data });
const profile = makePaycheck();
const onLinked = vi.fn();
const onClose = vi.fn();
function load(paychecks = [profile]) {
  paychecksApi.getCandidates.mockResolvedValue(response(makeCandidateResponse({ candidates: [], dismissedCandidates: [] })));
  paychecksApi.getPaychecks.mockResolvedValue(response(makePaychecksResponse({ paychecks })));
}
function renderLink(anchor = "2026-08-10", id = profile.id) {
  return render(<MemoryRouter><HomePaycheckLink profileId={id} slotAnchor={anchor} name="Acme Payroll" onLinked={onLinked} onClose={onClose} /></MemoryRouter>);
}
const panel = () => screen.findByRole("region", { name: "Deposit to link to Acme Payroll" });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 7, 10, 12) });
  establishSession("test-token", "owner@example.test");
  load();
  paychecksApi.recordReceipt.mockResolvedValue(response({ paycheck: profile, alreadyRecorded: false }));
  inflowsApi.getAll.mockResolvedValue(response([]));
});
afterEach(async () => { vi.useRealTimers(); clearSession(); await i18n.changeLanguage("en"); });

describe("HomePaycheckLink", () => {
  it("reads paycheck data on mount and preselects the due slot with today's date", async () => {
    renderLink();
    expect(paychecksApi.getPaychecks).toHaveBeenCalledTimes(1);
    const form = within(await panel());
    expect(form.getByRole("combobox", { name: "Expected paycheck date" })).toHaveValue("2026-08-10");
    expect(form.getByLabelText("Date")).toHaveValue("2026-08-10");
  });

  it("posts the previous slot with the last day of its range for a missed pay date", async () => {
    const user = userEvent.setup();
    renderLink("2026-07-10");
    const form = within(await panel());
    expect(form.getByRole("combobox", { name: "Expected paycheck date" })).toHaveValue("2026-07-10");
    expect(form.getByLabelText("Date")).toHaveValue("2026-07-11");
    await user.click(form.getByRole("button", { name: "Add deposit" }));
    expect(paychecksApi.recordReceipt).toHaveBeenCalledExactlyOnceWith(profile.id, {
      slotAnchor: "2026-07-10",
      newInflow: { description: "Acme Payroll", amount: "2500", date: "2026-07-11" },
    });
    await vi.waitFor(() => expect(onLinked).toHaveBeenCalledTimes(1));
  });

  it("opens with no preselect and a note when the pay date is not offered", async () => {
    renderLink("2026-06-10");
    const form = within(await panel());
    expect(form.getByText("That pay date can’t be linked here. Choose a pay date below.")).toBeInTheDocument();
    expect(form.getByRole("combobox", { name: "Expected paycheck date" })).toHaveValue("2026-08-10");
    expect(form.getByLabelText("Date")).toHaveValue("2026-08-10");
  });

  it.each([
    ["ended", makePaycheck({ lifecycle: "ended" })],
    ["paused", makePaycheck({ lifecycle: "paused" })],
    ["without slots", makePaycheck({ receiptSlots: [] })],
  ])("shows a message and no form for a schedule that is %s", async (_label, schedule) => {
    load([schedule]);
    renderLink();
    expect(await screen.findByText(/can’t be linked here\. Open paychecks/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Deposit to link/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Open paychecks" })).toHaveAttribute("href", "/paychecks");
  });

  it("shows a missing schedule as unavailable", async () => {
    renderLink("2026-08-10", "00000000-0000-0000-0000-000000000000");
    expect(await screen.findByText(/can’t be linked here\. Open paychecks/)).toBeInTheDocument();
  });

  it("offers Try again, Open paychecks and Cancel when the load fails", async () => {
    const user = userEvent.setup();
    paychecksApi.getPaychecks.mockRejectedValueOnce(new Error("down"));
    renderLink();
    expect(await screen.findByText(/couldn’t load your paychecks/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open paychecks" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await panel();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a definite conflict in an alert and keeps the form", async () => {
    const user = userEvent.setup();
    paychecksApi.recordReceipt.mockRejectedValueOnce({ response: { status: 409, data: { code: "receipt_conflict" } } });
    renderLink();
    await user.click(within(await panel()).getByRole("button", { name: "Add deposit" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /Deposit to link/ })).toBeInTheDocument();
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("closes the form and keeps the error when the schedule is no longer active", async () => {
    const user = userEvent.setup();
    paychecksApi.recordReceipt.mockRejectedValueOnce({ response: { status: 409, data: { code: "paycheck_not_active" } } });
    renderLink();
    await user.click(within(await panel()).getByRole("button", { name: "Add deposit" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Deposit to link/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Open paychecks" })).toBeInTheDocument();
  });

  it("blocks submit after an uncertain write and Check again only re-reads paychecks", async () => {
    const user = userEvent.setup();
    paychecksApi.recordReceipt.mockRejectedValueOnce(new Error("response lost"));
    renderLink();
    const form = within(await panel());
    await user.click(form.getByRole("button", { name: "Add deposit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t confirm whether that worked");
    expect(form.getByRole("button", { name: "Add deposit" })).toBeDisabled();
    const reads = paychecksApi.getPaychecks.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await vi.waitFor(() => expect(paychecksApi.getPaychecks.mock.calls.length).toBe(reads + 1));
    await vi.waitFor(() => expect(form.getByRole("button", { name: "Add deposit" })).toBeEnabled());
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("shows the check-again notice and warns when the pay date is no longer offered", async () => {
    const user = userEvent.setup();
    paychecksApi.recordReceipt.mockRejectedValueOnce(new Error("response lost"));
    renderLink();
    const form = within(await panel());
    await user.click(form.getByRole("button", { name: "Add deposit" }));
    await screen.findByRole("alert");
    expect(screen.queryByText(/may already be linked/)).toBeNull();
    load([makePaycheck({ receiptSlots: makePaycheck().receiptSlots.filter((slot) => slot.anchor !== "2026-08-10") })]);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    const notice = await screen.findByText(/Paychecks reloaded/);
    expect(notice).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText(/A deposit may already be linked to that pay date/)).toBeInTheDocument();
  });

  it("does not warn about a linked deposit when nothing changed on re-read", async () => {
    const user = userEvent.setup();
    paychecksApi.recordReceipt.mockRejectedValueOnce(new Error("response lost"));
    renderLink();
    await user.click(within(await panel()).getByRole("button", { name: "Add deposit" }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(/Paychecks reloaded/)).toBeInTheDocument();
    expect(screen.queryByText(/may already be linked/)).toBeNull();
  });

  it("shows Spanish copy", async () => {
    await i18n.changeLanguage("es");
    load([makePaycheck({ receiptSlots: [] })]);
    renderLink();
    expect(await screen.findByText(/no se puede vincular aquí/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
  });
});
