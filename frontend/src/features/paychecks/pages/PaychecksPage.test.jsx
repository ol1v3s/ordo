import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PaychecksPage from "./PaychecksPage";
import "../../../shared/localization/i18n";
import { paychecksApi } from "../api/paychecksApi";
import { inflowsApi } from "../../inflows/api/inflowsApi";
import { clearSession, establishSession } from "../../../shared/auth/session";
import { dismissSuggestion, readDismissals, resetDismissalsForTests } from "../utils/suggestionDismissals";
import { makeCandidate, makeCandidateResponse, makePaycheck, makePaychecksResponse } from "../test/paycheckFixtures";

vi.mock("../api/paychecksApi", () => ({ paychecksApi: {
  getCandidates: vi.fn(), getPaychecks: vi.fn(), confirmCandidate: vi.fn(),
  dismissCandidate: vi.fn(), reconsiderCandidate: vi.fn(), createPaycheck: vi.fn(),
  updatePaycheck: vi.fn(), updateLifecycle: vi.fn(), recordReceipt: vi.fn(), removeReceipt: vi.fn(),
} }));
vi.mock("../../inflows/api/inflowsApi", () => ({ inflowsApi: { getAll: vi.fn() } }));
const response = (data) => ({ data });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const card = (name) => screen.getByRole("heading", { name, exact: true }).closest("li");
const disclosure = (name) => screen.getByLabelText(name).closest("details");
const historyHeading = (name) => screen.getByRole("heading", { level: 2, name: new RegExp(`^${name} \\(\\d+\\)$`) });
const history = (name) => historyHeading(name).closest("section");
const historyButton = (name) => within(historyHeading(name)).getByRole("button");
async function menuAction(user, name, action) {
  await user.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  await user.click(screen.getByRole("button", { name: action }));
}

function loadState({ candidates = [makeCandidate()], dismissedCandidates = [], paychecks = [makePaycheck()] } = {}) {
  paychecksApi.getCandidates.mockResolvedValue(response(makeCandidateResponse({ candidates, dismissedCandidates })));
  paychecksApi.getPaychecks.mockResolvedValue(response(makePaychecksResponse({ paychecks })));
}
async function renderPage() {
  render(<PaychecksPage />);
  await screen.findByRole("heading", { name: "Your pay schedules" });
}
async function fillManual(user, name = "Manual salary") {
  await user.click(screen.getByRole("button", { name: "Add pay schedule manually" }));
  const form = screen.getByRole("form", { name: "Create pay schedule" });
  await user.type(within(form).getByLabelText("Display name"), name);
  await user.type(within(form).getByLabelText("Day of the month you’re paid"), "10");
  await user.type(within(form).getByLabelText("Fixed amount"), "2500.00");
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  loadState();
  paychecksApi.confirmCandidate.mockResolvedValue(response({ paycheck: makePaycheck(), alreadyConfirmed: false }));
  paychecksApi.dismissCandidate.mockResolvedValue(response(null));
  paychecksApi.reconsiderCandidate.mockResolvedValue(response(null));
  paychecksApi.createPaycheck.mockResolvedValue(response(makePaycheck({ source: "manual", origin: null, evidence: [] })));
  paychecksApi.updatePaycheck.mockResolvedValue(response(makePaycheck()));
  paychecksApi.updateLifecycle.mockResolvedValue(response(makePaycheck()));
  paychecksApi.recordReceipt.mockResolvedValue(response({ paycheck: makePaycheck(), alreadyRecorded: false }));
  paychecksApi.removeReceipt.mockResolvedValue(response(makePaycheck()));
  inflowsApi.getAll.mockResolvedValue(response([]));
});

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
});

describe("Paychecks page", () => {
  it("separates lifecycle/candidate groups, exact evidence and evaluation dates; projects only active profiles", async () => {
    const user = userEvent.setup();
    const active = makePaycheck();
    active.evidence[0].editedSinceConfirmation = true;
    const paused = makePaycheck({ id: "22222222-2222-2222-2222-222222222222", displayName: "Paused pay", lifecycle: "paused" });
    const ended = makePaycheck({ id: "33333333-3333-3333-3333-333333333333", displayName: "Ended pay", lifecycle: "ended", nextProjection: null });
    const dismissed = makeCandidate({ fingerprint: "d".repeat(64), normalizedDescriptionIdentity: "old payroll" });
    loadState({ paychecks: [active, paused, ended], dismissedCandidates: [dismissed] });
    paychecksApi.getCandidates.mockResolvedValue(response(makeCandidateResponse({ evaluatedOn: "2026-07-13", dismissedCandidates: [dismissed] })));
    await renderPage();
    expect(screen.getByRole("group", { name: "Active pay schedules" })).toBeInTheDocument();
    expect(historyButton("Paused pay schedules")).toHaveAttribute("aria-expanded", "false");
    expect(historyButton("Ended pay schedules")).toHaveAttribute("aria-expanded", "false");
    await user.click(historyButton("Paused pay schedules"));
    await user.click(historyButton("Ended pay schedules"));
    expect(historyButton("Dismissed possible paychecks")).toHaveAttribute("aria-expanded", "false");
    await user.click(historyButton("Dismissed possible paychecks"));
    expect(screen.getByRole("group", { name: "Paused pay schedules" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Ended pay schedules" })).toBeInTheDocument();
    expect(screen.getAllByText("Expected, not guaranteed.")).toHaveLength(1);
    expect(screen.getByText("Paused pay schedules have no expected dates.")).toBeInTheDocument();
    expect(screen.getByText("Ended pay schedules have no expected dates.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "old payroll" })).toBeInTheDocument();
    const profile = within(card("Acme Payroll"));
    expect(profile.getByText("Active")).toBeVisible();
    expect(profile.getByText("Expected amount")).toBeVisible();
    expect(profile.getAllByText("$2,500.00").length).toBeGreaterThan(0);
    expect(profile.getByText("Monthly")).toBeVisible();
    expect(profile.getByText("Aug 9, 2026–Aug 11, 2026")).toBeVisible();
    expect(profile.getByRole("button", { name: "Actions for Acme Payroll" })).toBeVisible();
    expect(profile.getByRole("button", { name: "Edit Acme Payroll", hidden: true })).not.toBeVisible();
    expect(profile.getByRole("button", { name: "Pause Acme Payroll", hidden: true })).not.toBeVisible();
    expect(profile.getByText("Confirmed from deposits")).not.toBeVisible();
    expect(disclosure("Details for Acme Payroll")).not.toHaveAttribute("open");
    expect(profile.getByLabelText("Details for Acme Payroll")).toHaveProperty("tabIndex", 0);
    await user.click(profile.getByLabelText("Details for Acme Payroll"));
    expect(profile.getByText("Pay dates").closest("div")).toHaveTextContent("Monthly, day 10");
    expect(profile.getByText("Pay schedules checked on").closest("div")).toHaveTextContent("Jul 12, 2026");
    expect(profile.getByText("Why we suggested this").closest("div")).toHaveTextContent("paycheck-candidate-v1");
    expect(profile.getByText("Expected paycheck details").closest("div")).toHaveTextContent("paycheck-projector-v1");
    expect(profile.getByText("Linked paycheck deposits").closest("div")).toHaveTextContent("Linked paycheck deposits3");
    expect(profile.getByText("Linked paycheck deposits (3)")).toBeVisible();
    expect(profile.getByText(/Edited since this deposit was linked\. The pay schedule is unchanged/)).toBeVisible();
    expect(profile.getAllByRole("listitem")).toHaveLength(3);
    expect(profile.getByText(/May 10, 2026/, { selector: "time" })).toHaveAttribute("datetime", "2026-05-10");
    const candidate = within(card("acme payroll"));
    expect(candidate.getByText("Observed deposits")).toBeVisible();
    expect(candidate.getByText("Monthly")).toBeVisible();
    expect(candidate.getByText("Based on 3 deposits")).toBeVisible();
    expect(candidate.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeVisible();
    expect(candidate.getByRole("button", { name: "Dismiss: acme payroll", hidden: true })).not.toBeVisible();
    expect(candidate.getByText("Why we suggested this")).not.toBeVisible();
    expect(disclosure("Details for acme payroll")).not.toHaveAttribute("open");
    expect(candidate.getByLabelText("Details for acme payroll")).toHaveProperty("tabIndex", 0);
    await user.click(candidate.getByLabelText("Details for acme payroll"));
    expect(candidate.getByText("Checked on").closest("div")).toHaveTextContent("Jul 13, 2026");
    expect(candidate.getByText("Deposits to review (3)")).toBeVisible();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
  });

  it("orders active profiles and possible paychecks before closed history disclosures", async () => {
    const activeWithoutProjection = makePaycheck({ nextProjection: null });
    const paused = makePaycheck({ id: "22222222-2222-2222-2222-222222222222", displayName: "Paused pay", lifecycle: "paused", nextProjection: null });
    const ended = makePaycheck({ id: "33333333-3333-3333-3333-333333333333", displayName: "Ended pay", lifecycle: "ended", nextProjection: null });
    const dismissed = makeCandidate({ fingerprint: "d".repeat(64), normalizedDescriptionIdentity: "old payroll" });
    loadState({ paychecks: [activeWithoutProjection, paused, ended], dismissedCandidates: [dismissed] });

    await renderPage();

    const headings = [
      screen.getByRole("heading", { level: 2, name: "Your pay schedules" }),
      screen.getByRole("heading", { level: 2, name: "Possible paychecks" }),
      historyHeading("Paused pay schedules"),
      historyHeading("Ended pay schedules"),
      historyHeading("Dismissed possible paychecks"),
    ];
    for (let index = 0; index < headings.length - 1; index += 1) {
      expect(headings[index].compareDocumentPosition(headings[index + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    for (const name of ["Paused pay schedules", "Ended pay schedules", "Dismissed possible paychecks"]) {
      expect(historyButton(name)).toHaveAttribute("aria-expanded", "false");
      expect(historyHeading(name)).toHaveAccessibleName(`${name} (1)`);
      expect(historyButton(name)).toHaveProperty("tabIndex", 0);
    }
    const profile = within(card("Acme Payroll"));
    expect(profile.getByText("No expected dates available. Expected, not guaranteed.")).toBeVisible();
  });

  it("keeps review drafts outside read-only details across disclosure, theme, and rerender changes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PaychecksPage />);
    await screen.findByRole("heading", { name: "Your pay schedules" });
    await user.click(screen.getByRole("button", { name: "Review and confirm: acme payroll" }));
    const form = screen.getByRole("form", { name: "Save pay schedule" });
    const name = within(form).getByLabelText("Display name");
    await user.clear(name);
    await user.type(name, "Draft payroll");
    expect(form.closest("details")).toBeNull();

    const candidateDetails = disclosure("Details for acme payroll");
    await user.click(screen.getByLabelText("Details for acme payroll"));
    expect(candidateDetails).toHaveAttribute("open");
    await user.click(screen.getByLabelText("Details for acme payroll"));
    expect(candidateDetails).not.toHaveAttribute("open");
    document.documentElement.dataset.theme = "dark";
    rerender(<PaychecksPage />);

    expect(screen.getByRole("form", { name: "Save pay schedule" })).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toHaveValue("Draft payroll");
    expect(disclosure("Details for acme payroll")).not.toHaveAttribute("open");
    document.documentElement.removeAttribute("data-theme");
  });

  it("keeps an inactive edit visible and its history open until the draft is finished", async () => {
    const user = userEvent.setup();
    const paused = makePaycheck({ displayName: "Paused pay", lifecycle: "paused", nextProjection: null });
    loadState({ paychecks: [paused] });
    const { rerender } = render(<PaychecksPage />);
    await screen.findByRole("heading", { name: "Your pay schedules" });

    const pausedHistory = history("Paused pay schedules");
    const pausedSummary = historyButton("Paused pay schedules");
    await user.click(pausedSummary);
    await menuAction(user, "Paused pay", "Edit Paused pay");
    const form = screen.getByRole("form", { name: "Save changes" });
    const profileDetails = disclosure("Details for Paused pay");
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
    expect(pausedSummary).toHaveAttribute("aria-disabled", "true");
    expect(pausedHistory).toContainElement(form);
    expect(profileDetails).not.toContainElement(form);

    await user.clear(within(form).getByLabelText("Display name"));
    await user.type(within(form).getByLabelText("Display name"), "Paused draft");
    await user.click(pausedSummary);
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
    document.documentElement.dataset.theme = "light";
    rerender(<PaychecksPage />);
    expect(screen.getByRole("form", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toHaveValue("Paused draft");
    expect(historyButton("Paused pay schedules")).toHaveAttribute("aria-expanded", "true");
    document.documentElement.removeAttribute("data-theme");
  });

  it("shows initial loading and durable load error, then retries to intentional empty states", async () => {
    const pending = deferred();
    paychecksApi.getCandidates.mockReturnValue(pending.promise);
    render(<PaychecksPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading paychecks");
    await act(async () => pending.reject(new Error("offline")));
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t load your paychecks");
    loadState({ candidates: [], dismissedCandidates: [], paychecks: [] });
    await userEvent.setup().click(screen.getByRole("button", { name: "Refresh paychecks" }));
    expect(await screen.findByText("No pay schedules yet")).toBeInTheDocument();
    expect(screen.getByText(/No possible paychecks to review/)).toBeInTheDocument();
    expect(screen.getByText("No dismissed possible paychecks.")).toBeInTheDocument();
  });

  it.each([true, false])("handles the candidates/profiles-only empty combination (candidates=%s)", async (candidatesOnly) => {
    loadState({ candidates: candidatesOnly ? [makeCandidate()] : [], paychecks: candidatesOnly ? [] : [makePaycheck()] });
    await renderPage();
    expect(Boolean(screen.queryByText("No pay schedules yet"))).toBe(candidatesOnly);
    expect(Boolean(screen.queryByText(/No possible paychecks to review/))).toBe(!candidatesOnly);
  });

  it("requires explicit fixed confirmation and sends the exact candidate schedule and accepted decimal", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(within(card("acme payroll")).getByRole("button", { name: "Review and confirm: acme payroll" }));
    const form = within(screen.getByRole("form", { name: "Save pay schedule" }));
    expect(form.queryByLabelText("How often")).not.toBeInTheDocument();
    expect(form.getByText("Monthly, day 10")).toBeInTheDocument();
    await user.clear(form.getByLabelText("Display name"));
    await user.type(form.getByLabelText("Display name"), "Acme salary");
    await user.clear(form.getByLabelText("Fixed amount"));
    await user.type(form.getByLabelText("Fixed amount"), "2500.10");
    loadState({ candidates: [], paychecks: [makePaycheck({ displayName: "Acme salary" })] });
    await user.click(form.getByRole("button", { name: "Save pay schedule" }));
    expect(paychecksApi.confirmCandidate).toHaveBeenCalledExactlyOnceWith({
      algorithmVersion: "paycheck-candidate-v1", fingerprint: makeCandidate().fingerprint,
      displayName: "Acme salary", schedule: makeCandidate().schedule, windowBeforeDays: 1, windowAfterDays: 1,
      amount: { mode: "fixed", fixedAmount: "2500.10", minimumAmount: null, maximumAmount: null },
    });
    expect(await screen.findByRole("heading", { name: "Acme salary" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Your pay schedules" })).toHaveFocus());
  });

  it("requires typed bounds for variable candidates and refreshes exact dismissal/reconsideration decisions", async () => {
    const user = userEvent.setup();
    const variable = makeCandidate({ fingerprint: "c".repeat(64), observedAmount: { mode: "variable", fixedAmount: null, minimumAmount: 1800, maximumAmount: 2600, lowerMedianAmount: 2100 } });
    const other = makeCandidate({ fingerprint: "d".repeat(64), normalizedDescriptionIdentity: "other payroll" });
    loadState({ candidates: [variable, other], paychecks: [] });
    await renderPage();
    const variableCard = within(card("acme payroll"));
    expect(variableCard.getByText(/Past amounts, not an expected range/)).toBeVisible();
    await user.click(variableCard.getByRole("button", { name: "Review and confirm: acme payroll" }));
    const form = within(screen.getByRole("form", { name: "Save pay schedule" }));
    expect(form.getByLabelText("Minimum amount")).toHaveValue("");
    expect(form.getByLabelText("Maximum amount")).toHaveValue("");
    await user.click(form.getByRole("button", { name: "Save pay schedule" }));
    expect(paychecksApi.confirmCandidate).not.toHaveBeenCalled();
    expect(form.getByRole("alert")).toHaveTextContent("Check the highlighted fields");
    await user.type(form.getByLabelText("Minimum amount"), "1800.00");
    await user.type(form.getByLabelText("Maximum amount"), "2600.25");
    loadState({ candidates: [other] });
    await user.click(form.getByRole("button", { name: "Save pay schedule" }));
    expect(paychecksApi.confirmCandidate).toHaveBeenCalledWith(expect.objectContaining({ amount: { mode: "range", fixedAmount: null, minimumAmount: "1800.00", maximumAmount: "2600.25" } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Dismiss: other payroll", hidden: true })).toBeEnabled());
    loadState({ candidates: [], dismissedCandidates: [other] });
    await menuAction(user, "other payroll", "Dismiss: other payroll");
    await screen.findByRole("button", { name: "Review again: other payroll" });
    expect(historyButton("Dismissed possible paychecks")).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(historyButton("Dismissed possible paychecks")).toHaveFocus());
    const tuple = { algorithmVersion: other.algorithmVersion, cadence: "monthly", fingerprint: other.fingerprint };
    expect(paychecksApi.dismissCandidate).toHaveBeenCalledExactlyOnceWith(tuple);
    loadState({ candidates: [other] });
    await user.click(screen.getByRole("button", { name: "Review again: other payroll" }));
    expect(paychecksApi.reconsiderCandidate).toHaveBeenCalledExactlyOnceWith(tuple);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Possible paychecks" })).toHaveFocus());
  });

  it("keeps a known manual creation successful when refresh fails, without offering repeat submission", async () => {
    const user = userEvent.setup();
    await renderPage();
    const form = await fillManual(user);
    paychecksApi.getCandidates.mockRejectedValue(new Error("refresh failed"));
    await user.click(within(form).getByRole("button", { name: "Create pay schedule" }));
    expect(paychecksApi.createPaycheck).toHaveBeenCalledExactlyOnceWith({
      displayName: "Manual salary", schedule: makeCandidate().schedule, windowBeforeDays: 0, windowAfterDays: 0,
      amount: { mode: "fixed", fixedAmount: "2500.00", minimumAmount: null, maximumAmount: null },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t load your paychecks");
    expect(screen.getByRole("status")).toHaveTextContent("Pay schedule created");
    expect(screen.queryByRole("form", { name: "Create pay schedule" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add pay schedule manually" })).toBeDisabled();
  });

  it("disables conflicting actions while saving and protects an uncertain manual result until checked", async () => {
    const user = userEvent.setup();
    const pending = deferred();
    paychecksApi.createPaycheck.mockReturnValue(pending.promise);
    await renderPage();
    const form = await fillManual(user);
    await user.click(within(form).getByRole("button", { name: "Create pay schedule" }));
    expect(screen.getByText("Saving your decision…").closest("details")).toBeNull();
    expect(form.closest("details")).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss: acme payroll", hidden: true })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit Acme Payroll", hidden: true })).toBeDisabled();
    await act(async () => pending.reject(new Error("network lost")));
    const uncertain = await screen.findByRole("alert");
    expect(uncertain).toHaveTextContent("couldn’t confirm whether the pay schedule was saved");
    expect(uncertain.closest("details")).toBeNull();
    expect(within(form).getByRole("button", { name: "Create pay schedule" })).toBeDisabled();
    expect(within(form).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(paychecksApi.createPaycheck).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Refresh paychecks" }));
    await waitFor(() => expect(within(form).getByRole("button", { name: "Create pay schedule" })).toBeEnabled());
    expect(screen.getByRole("status")).toHaveTextContent("Check your pay schedules");
    expect(paychecksApi.createPaycheck).toHaveBeenCalledTimes(1);
  });

  it("records actual cash in for a server-provided slot with exact mismatch warnings", async () => {
    const user = userEvent.setup();
    const profile = makePaycheck();
    loadState({ paychecks: [profile] });
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const panel = screen.getByRole("region", { name: "Deposit to link to Acme Payroll" });
    const form = within(panel).getByRole("form", { name: "Add deposit" });
    expect(within(form).getByLabelText("Description")).toHaveValue("Acme Payroll");
    expect(within(form).getByLabelText("Amount")).toHaveValue("2500");
    await user.clear(within(form).getByLabelText("Amount"));
    await user.type(within(form).getByLabelText("Amount"), "2600.25");
    await user.clear(within(form).getByLabelText("Date"));
    await user.type(within(form).getByLabelText("Date"), "2026-08-15");
    expect(within(panel).getByText(/This amount differs from the expected amount/)).toBeVisible();
    expect(within(panel).getByText(/This date is outside the expected dates/)).toBeVisible();
    loadState({ paychecks: [makePaycheck({ receiptSlots: [] })] });
    await user.click(within(form).getByRole("button", { name: "Add deposit" }));
    expect(paychecksApi.recordReceipt).toHaveBeenCalledExactlyOnceWith(profile.id, {
      slotAnchor: "2026-08-10",
      newInflow: { description: "Acme Payroll", amount: "2600.25", date: "2026-08-15" },
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Deposit linked to this pay schedule.");
  });

  it("defaults the slot to the pay date the deposit date belongs to and lets a manual pick stick", async () => {
    const user = userEvent.setup();
    loadState({ paychecks: [makePaycheck()] });
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const panel = screen.getByRole("region", { name: "Deposit to link to Acme Payroll" });
    const slot = within(panel).getAllByRole("combobox")[0];
    const date = within(panel).getByLabelText("Date");
    await user.clear(date);
    await user.type(date, "2026-07-10");
    expect(slot).toHaveValue("2026-07-10");
    await user.clear(date);
    await user.type(date, "2026-08-10");
    expect(slot).toHaveValue("2026-08-10");
    await user.selectOptions(slot, "2026-07-10");
    await user.clear(within(panel).getByLabelText("Amount"));
    await user.type(within(panel).getByLabelText("Amount"), "10");
    expect(slot).toHaveValue("2026-07-10");
  });

  it("re-picks the slot when a different existing deposit is chosen", async () => {
    const user = userEvent.setup();
    const profile = makePaycheck();
    loadState({ paychecks: [profile] });
    inflowsApi.getAll.mockResolvedValue({ data: [
      { id: 501, description: "Old deposit", amount: 2500, date: "2026-07-10" },
      { id: 502, description: "New deposit", amount: 2500, date: "2026-08-10" },
    ] });
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const panel = screen.getByRole("region", { name: "Deposit to link to Acme Payroll" });
    await user.click(within(panel).getByRole("radio", { name: "Use a saved deposit" }));
    const slot = within(panel).getAllByRole("combobox")[0];
    await user.click(await within(panel).findByRole("radio", { name: /Old deposit/ }));
    expect(slot).toHaveValue("2026-07-10");
    await user.click(within(panel).getByRole("radio", { name: /New deposit/ }));
    expect(slot).toHaveValue("2026-08-10");
  });

  it("preserves the exact receipt draft and slot after an uncertain result is checked", async () => {
    const user = userEvent.setup();
    const profile = makePaycheck();
    paychecksApi.recordReceipt.mockRejectedValueOnce(new Error("response lost"));
    loadState({ paychecks: [profile] });
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const panel = screen.getByRole("region", { name: "Deposit to link to Acme Payroll" });
    const form = within(panel).getByRole("form", { name: "Add deposit" });
    await user.clear(within(form).getByLabelText("Date"));
    await user.type(within(form).getByLabelText("Date"), "2026-08-10");
    await user.click(within(form).getByRole("button", { name: "Add deposit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t confirm whether that worked");
    expect(within(form).getByRole("button", { name: "Add deposit" })).toBeDisabled();

    loadState({ paychecks: [makePaycheck({ receiptSlots: [] })] });
    await user.click(screen.getByRole("button", { name: "Refresh paychecks" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Check the linked deposits");
    expect(within(panel).getByRole("combobox", { name: "Expected paycheck date" })).toHaveValue("2026-08-10");
    expect(within(panel).getByRole("option", { name: /previously selected/ })).toBeInTheDocument();
    expect(within(form).getByLabelText("Date")).toHaveValue("2026-08-10");
    expect(within(form).getByRole("button", { name: "Add deposit" })).toBeEnabled();

    await user.click(within(form).getByRole("button", { name: "Add deposit" }));
    expect(paychecksApi.recordReceipt).toHaveBeenCalledTimes(2);
    expect(paychecksApi.recordReceipt).toHaveBeenNthCalledWith(2, profile.id, {
      slotAnchor: "2026-08-10",
      newInflow: { description: "Acme Payroll", amount: "2500", date: "2026-08-10" },
    });
  });

  it("lazily selects an unlinked existing inflow and preserves server ordering", async () => {
    const user = userEvent.setup();
    const profile = makePaycheck();
    inflowsApi.getAll.mockResolvedValue(response([
      { id: 201, description: "First available", amount: 2400, date: "2026-08-10" },
      { id: 101, description: "Already linked", amount: 2500, date: "2026-05-10" },
      { id: 202, description: "Second available", amount: 2600, date: "2026-08-12" },
    ]));
    loadState({ paychecks: [profile] });
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    await user.click(screen.getByRole("radio", { name: "Use a saved deposit" }));
    expect(await screen.findByRole("radio", { name: /First available/ })).toBeInTheDocument();
    expect(screen.queryByText("Already linked")).not.toBeInTheDocument();
    const choices = screen.getAllByRole("radio", { name: /available/ });
    expect(choices.map((choice) => choice.value)).toEqual(["201", "202"]);
    await user.click(choices[0]);
    expect(screen.getByText(/This amount differs from the expected amount/)).toBeVisible();
    loadState({ paychecks: [makePaycheck({ receiptSlots: [] })] });
    await user.click(screen.getByRole("button", { name: "Link this deposit" }));
    expect(paychecksApi.recordReceipt).toHaveBeenCalledExactlyOnceWith(profile.id, {
      slotAnchor: "2026-08-10", existingInflowId: 201,
    });
    // Page load, the lazy panel read, and the refresh after the recorded link.
    expect(inflowsApi.getAll).toHaveBeenCalledTimes(3);
  });

  it("requires explicit confirmation before removing only a recorded-receipt link", async () => {
    const user = userEvent.setup();
    const evidence = makePaycheck().evidence;
    const receipt = { ...evidence[0], assignmentKind: "recorded_receipt", accountInflowId: 301, description: "Actual payroll" };
    const profile = makePaycheck({ evidence: [evidence[1], receipt] });
    loadState({ paychecks: [profile] });
    await renderPage();
    await user.click(screen.getByLabelText("Details for Acme Payroll"));
    expect(screen.getByText("Confirmation history")).toBeVisible();
    expect(screen.getByText("Linked by you")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove deposit link" }));
    expect(paychecksApi.removeReceipt).not.toHaveBeenCalled();
    expect(screen.getByText(/deposit stays in Transactions/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Yes, remove link" })).toHaveFocus();
    loadState({ paychecks: [makePaycheck({ evidence: [evidence[1]] })] });
    await user.click(screen.getByRole("button", { name: "Yes, remove link" }));
    expect(paychecksApi.removeReceipt).toHaveBeenCalledExactlyOnceWith(profile.id, 301);
  });

  it("closes a stale review with a visible conflict and requires explicit review of replacement evidence", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Review and confirm: acme payroll" }));
    paychecksApi.confirmCandidate.mockRejectedValue({ response: { status: 409, data: { code: "candidate_changed" } } });
    loadState({ candidates: [makeCandidate({ fingerprint: "e".repeat(64) })] });
    await user.click(screen.getByRole("button", { name: "Save pay schedule" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the latest deposits");
    await waitFor(() => expect(screen.queryByRole("form", { name: "Save pay schedule" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeEnabled();
    expect(paychecksApi.confirmCandidate).toHaveBeenCalledTimes(1);
  });

  it("pauses an ended profile from Details and opens the paused destination history", async () => {
    const user = userEvent.setup();
    const ended = makePaycheck({ displayName: "Ended pay", lifecycle: "ended", nextProjection: null });
    loadState({ paychecks: [ended] });
    await renderPage();

    expect(historyHeading("Ended pay schedules")).toHaveAccessibleName("Ended pay schedules (1)");
    expect(historyButton("Ended pay schedules")).toHaveAttribute("aria-expanded", "false");
    await user.click(historyButton("Ended pay schedules"));
    await user.click(screen.getByLabelText("Details for Ended pay"));
    const endedCard = within(card("Ended pay"));
    expect(endedCard.getByText("Why we suggested this").closest("div")).toHaveTextContent("paycheck-candidate-v1");

    loadState({ paychecks: [{ ...ended, lifecycle: "paused" }] });
    await menuAction(user, "Ended pay", "Pause Ended pay");

    expect(paychecksApi.updateLifecycle).toHaveBeenCalledExactlyOnceWith(ended.id, "paused");
    expect(await screen.findByRole("group", { name: "Paused pay schedules" })).toHaveTextContent("Ended pay");
    expect(historyButton("Paused pay schedules")).toHaveAttribute("aria-expanded", "true");
  });

  it.each([
    ["no longer includes the profile", [], null],
    ["shows the profile already ended", [makePaycheck({ lifecycle: "ended", nextProjection: null })], "Ended pay schedules (1)"],
    ["shows the profile now paused", [makePaycheck({ lifecycle: "paused", nextProjection: null })], "Paused pay schedules (1)"],
  ])("clears an orphaned end confirmation when the refresh %s", async (_state, refreshedPaychecks, destinationHeading) => {
    const user = userEvent.setup();
    const active = makePaycheck();
    loadState({ paychecks: [active] });
    await renderPage();
    await user.click(screen.getByLabelText("Details for Acme Payroll"));
    await menuAction(user, "Acme Payroll", "End Acme Payroll");
    expect(screen.getByRole("button", { name: "Yes, end it" })).toHaveFocus();

    paychecksApi.updateLifecycle.mockRejectedValueOnce({ response: { status: 404, data: { code: "paycheck_not_found" } } });
    loadState({ paychecks: refreshedPaychecks });
    await user.click(screen.getByRole("button", { name: "Yes, end it" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That pay schedule is no longer available. Check the current pay schedules.");
    expect(alert.closest("details")).toBeNull();
    await waitFor(() => expect(screen.queryByRole("group", { name: "End Acme Payroll" })).not.toBeInTheDocument());
    expect(paychecksApi.updateLifecycle).toHaveBeenCalledExactlyOnceWith(active.id, "ended");
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add pay schedule manually" })).toBeEnabled();
    if (destinationHeading) expect(screen.getByRole("heading", { level: 2, name: destinationHeading })).toBeInTheDocument();
    else {
      expect(screen.queryByRole("heading", { level: 2, name: "Ended pay schedules (1)" })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { level: 2, name: "Paused pay schedules (1)" })).not.toBeInTheDocument();
    }
  });

  it("retains end confirmation when a stale refresh keeps the same profile card", async () => {
    const user = userEvent.setup();
    const active = makePaycheck();
    loadState({ paychecks: [active] });
    await renderPage();
    await user.click(screen.getByLabelText("Details for Acme Payroll"));
    await menuAction(user, "Acme Payroll", "End Acme Payroll");

    paychecksApi.updateLifecycle.mockRejectedValueOnce({ response: { status: 404, data: { code: "paycheck_not_found" } } });
    loadState({ paychecks: [active] });
    await user.click(screen.getByRole("button", { name: "Yes, end it" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That pay schedule is no longer available. Check the current pay schedules.");
    expect(screen.getByRole("group", { name: "End Acme Payroll" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel ending" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add pay schedule manually" })).toBeDisabled();
  });

  it("retains end confirmation and task locks when its stale-state refresh fails", async () => {
    const user = userEvent.setup();
    const active = makePaycheck();
    loadState({ paychecks: [active] });
    await renderPage();
    await user.click(screen.getByLabelText("Details for Acme Payroll"));
    await menuAction(user, "Acme Payroll", "End Acme Payroll");

    paychecksApi.updateLifecycle.mockRejectedValueOnce({ response: { status: 404, data: { code: "paycheck_not_found" } } });
    paychecksApi.getCandidates.mockRejectedValueOnce(new Error("refresh failed"));
    paychecksApi.getPaychecks.mockRejectedValueOnce(new Error("refresh failed"));
    await user.click(screen.getByRole("button", { name: "Yes, end it" }));

    const errors = await screen.findAllByRole("alert");
    expect(errors.map((alert) => alert.textContent).join(" ")).toContain("That pay schedule is no longer available. Check the current pay schedules.");
    expect(errors.map((alert) => alert.textContent).join(" ")).toContain("We couldn’t load your paychecks");
    errors.forEach((alert) => expect(alert.closest("details")).toBeNull());
    expect(screen.getByRole("group", { name: "End Acme Payroll" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel ending" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Refresh paychecks" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add pay schedule manually" })).toBeDisabled();

    loadState({ paychecks: [active] });
    await user.click(screen.getByRole("button", { name: "Refresh paychecks" }));
    expect(screen.getByRole("group", { name: "End Acme Payroll" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel ending" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Acme Payroll" })).toHaveFocus());
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add pay schedule manually" })).toBeEnabled();
  });

  it("preserves edit restrictions and restores focus for cancel, then moves profiles through lifecycle groups", async () => {
    const user = userEvent.setup();
    await renderPage();
    await menuAction(user, "Acme Payroll", "Edit Acme Payroll");
    expect(screen.getByLabelText("Display name")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Acme Payroll" })).toHaveFocus());
    await menuAction(user, "Acme Payroll", "Edit Acme Payroll");
    await user.clear(screen.getByLabelText("Display name"));
    await user.type(screen.getByLabelText("Display name"), "Renamed payroll");
    const profile = makePaycheck({ displayName: "Renamed payroll" });
    loadState({ paychecks: [profile] });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(paychecksApi.updatePaycheck).toHaveBeenCalledExactlyOnceWith(profile.id, {
      displayName: "Renamed payroll", windowBeforeDays: 1, windowAfterDays: 1,
      amount: { mode: "fixed", fixedAmount: "2500", minimumAmount: null, maximumAmount: null },
    });
    await screen.findByRole("button", { name: "Actions for Renamed payroll" });
    // Save moves focus to the heading on the next frame; opening the menu first lets that blur close it.
    await waitFor(() => expect(screen.getByRole("heading", { name: "Your pay schedules" })).toHaveFocus());
    loadState({ paychecks: [{ ...profile, lifecycle: "paused", nextProjection: null }] });
    await menuAction(user, "Renamed payroll", "Pause Renamed payroll");
    const pausedGroup = await screen.findByRole("group", { name: "Paused pay schedules" });
    expect(pausedGroup).toHaveTextContent("Renamed payroll");
    const pausedHistory = history("Paused pay schedules");
    const pausedSummary = historyButton("Paused pay schedules");
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
    expect(paychecksApi.updateLifecycle).toHaveBeenLastCalledWith(profile.id, "paused");
    await user.click(screen.getByLabelText("Details for Renamed payroll"));
    const profileDetails = disclosure("Details for Renamed payroll");
    await menuAction(user, "Renamed payroll", "End Renamed payroll");
    const confirmEnd = screen.getByRole("button", { name: "Yes, end it" });
    expect(confirmEnd).toHaveFocus();
    expect(profileDetails).not.toContainElement(confirmEnd);
    expect(pausedHistory).toContainElement(confirmEnd);
    expect(pausedSummary).toHaveAttribute("aria-disabled", "true");
    await user.click(pausedSummary);
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Cancel ending" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Renamed payroll" })).toHaveFocus());
    await menuAction(user, "Renamed payroll", "End Renamed payroll");
    loadState({ paychecks: [{ ...profile, lifecycle: "ended", nextProjection: null }] });
    await user.click(screen.getByRole("button", { name: "Yes, end it" }));
    expect(await screen.findByRole("group", { name: "Ended pay schedules" })).toHaveTextContent("Renamed payroll");
    expect(paychecksApi.updateLifecycle).toHaveBeenLastCalledWith(profile.id, "ended");
    loadState({ paychecks: [profile] });
    await user.click(screen.getByRole("button", { name: "Reactivate Renamed payroll" }));
    expect(await screen.findByRole("group", { name: "Active pay schedules" })).toHaveTextContent("Renamed payroll");
    expect(paychecksApi.updateLifecycle).toHaveBeenLastCalledWith(profile.id, "active");
  });

  it("does not let delayed lifecycle focus steal focus from an immediate end confirmation", async () => {
    const user = userEvent.setup();
    const frames = [];
    const animationFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });

    try {
      const profile = makePaycheck();
      await renderPage();
      loadState({ paychecks: [{ ...profile, lifecycle: "paused", nextProjection: null }] });
      await menuAction(user, "Acme Payroll", "Pause Acme Payroll");
      await screen.findByRole("group", { name: "Paused pay schedules" });
      await user.click(screen.getByLabelText("Details for Acme Payroll"));
      await menuAction(user, "Acme Payroll", "End Acme Payroll");
      const confirmation = screen.getByRole("button", { name: "Yes, end it" });
      expect(confirmation).toHaveFocus();

      act(() => {
        frames.splice(0).forEach((callback) => callback(performance.now()));
      });
      expect(confirmation).toHaveFocus();
    } finally {
      animationFrame.mockRestore();
    }
  });

  it("returns focus to the row's own control after cancelling the receipt panel", async () => {
    const user = userEvent.setup();
    loadState();
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    expect(screen.queryByRole("button", { name: "Actions for Acme Payroll" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Link a deposit to Acme Payroll" })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("region", { name: "Deposit to link to Acme Payroll" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" })).toHaveFocus());
  });

  it("keeps the uncertain-create alert, acknowledgement and Refresh inside the single status area", async () => {
    const user = userEvent.setup();
    loadState();
    paychecksApi.createPaycheck.mockRejectedValue(new Error("network lost"));
    await renderPage();
    await user.click((await fillManual(user)).querySelector('button[type="submit"]') ?? screen.getByRole("button", { name: "Create pay schedule" }));
    const area = document.getElementById("paychecks-feedback");
    await waitFor(() => expect(within(area).getByRole("alert")).toBeInTheDocument());
    expect(within(area).getByRole("button", { name: "I checked my pay schedules. Let me try again" })).toBeInTheDocument();
    expect(within(area).getByRole("button", { name: "Refresh paychecks" })).toBeInTheDocument();
  });

  it("shows initial Loading inside the single status area", async () => {
    const pending = deferred();
    paychecksApi.getCandidates.mockReturnValue(pending.promise);
    paychecksApi.getPaychecks.mockReturnValue(pending.promise);
    render(<PaychecksPage />);
    expect(within(document.getElementById("paychecks-feedback")).getByText("Loading paychecks…")).toBeInTheDocument();
  });

  it("exposes each record action in one place: visible primary only, the rest in the actions menu", async () => {
    loadState({ paychecks: [makePaycheck(), makePaycheck({ id: "22222222-2222-2222-2222-222222222222", displayName: "Paused pay", lifecycle: "paused", nextProjection: null })] });
    await renderPage();
    const names = (name) => within(screen.getByRole("heading", { name, exact: true, hidden: true }).closest("li")).getAllByRole("button", { hidden: true }).map((button) => button.getAttribute("aria-label"))
      .filter((label) => label && !label.startsWith("Actions for") && !label.startsWith("Details for"));
    expect(names("Acme Payroll")).toEqual(["Link a deposit to Acme Payroll", "Edit Acme Payroll", "Pause Acme Payroll", "End Acme Payroll"]);
    expect(names("Paused pay")).toEqual(["Reactivate Paused pay", "Edit Paused pay", "End Paused pay"]);
    expect(screen.getAllByText("Expected, not guaranteed.")).toHaveLength(1);
  });

  it("shows Reactivate as the visible action for an ended paycheck with Edit and Pause in the menu", async () => {
    const user = userEvent.setup();
    loadState({ paychecks: [makePaycheck({ id: "33333333-3333-3333-3333-333333333333", displayName: "Ended pay", lifecycle: "ended", nextProjection: null })] });
    await renderPage();
    await user.click(historyButton("Ended pay schedules"));
    expect(screen.getByRole("button", { name: "Reactivate Ended pay" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Actions for Ended pay" }));
    expect(screen.getByRole("button", { name: "Edit Ended pay" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Pause Ended pay" })).toBeVisible();
  });

  it("shows Review and confirm as the visible candidate action with Dismiss in the menu", async () => {
    const user = userEvent.setup();
    loadState({ paychecks: [] });
    await renderPage();
    expect(screen.getByRole("button", { name: "Review and confirm: acme payroll" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Actions for acme payroll" }));
    expect(screen.getByRole("button", { name: "Dismiss: acme payroll" })).toBeVisible();
  });
});

describe("Paycheck match suggestions", () => {
  const b64 = (value) => btoa(JSON.stringify(value)).replace(/=+$/, "");
  const token = `${b64({ alg: "HS256" })}.${b64({ "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier": "user-suggest" })}.sig`;
  const session = { signedIn: true, id: "test-sign-in", email: "owner@example.com" };
  const deposit = (id, overrides = {}) => ({ id, description: `Payroll deposit ${id}`, amount: 2500, date: "2026-08-10", ...overrides });
  const paycheck = () => makePaycheck({ evidence: [] });
  const suggestionRegion = () => screen.getByRole("region", { name: "Deposits that may match a pay schedule" });
  const dismissedKey = (id) => `${paycheck().id}|2026-08-10|${id}`;

  beforeEach(() => {
    localStorage.clear();
    clearSession();
    resetDismissalsForTests();
    establishSession(token, "owner@example.com");
    loadState({ paychecks: [paycheck()], candidates: [] });
  });
  afterEach(() => { localStorage.clear(); clearSession(); resetDismissalsForTests(); });

  it("renders a match and its reasons without sending any write", async () => {
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    await renderPage();
    const region = suggestionRegion();
    expect(within(region).getByRole("heading", { name: "Payroll deposit 1" })).toBeInTheDocument();
    expect(within(region).getByText("May match Acme Payroll")).toBeInTheDocument();
    expect(within(region).getByText(/equals the expected amount/)).toBeInTheDocument();
    expect(within(region).getByText(/is within the expected dates/)).toBeInTheDocument();
    expect(within(region).getByText(/Nothing is linked until you choose Link/)).toBeInTheDocument();
    for (const method of ["recordReceipt", "confirmCandidate", "dismissCandidate", "createPaycheck", "updatePaycheck", "updateLifecycle", "removeReceipt"])
      expect(paychecksApi[method]).not.toHaveBeenCalled();
  });

  it("is hidden when nothing matches, a deposit is outside the window, or the amount differs", async () => {
    inflowsApi.getAll.mockResolvedValue(response([deposit(1, { date: "2026-08-20" }), deposit(2, { amount: 2500.01 })]));
    await renderPage();
    expect(screen.queryByRole("region", { name: "Deposits that may match a pay schedule" })).not.toBeInTheDocument();
  });

  it("shows nothing when two deposits fit the same slot, even if one was dismissed earlier", async () => {
    dismissSuggestion(session, dismissedKey(2));
    inflowsApi.getAll.mockResolvedValue(response([deposit(1), deposit(2)]));
    await renderPage();
    expect(screen.queryByRole("region", { name: "Deposits that may match a pay schedule" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Dismissed matches/)).not.toBeInTheDocument();
    expect(readDismissals(session).has(dismissedKey(2))).toBe(true);
  });

  it("links with exactly one POST from an explicit click, then the row disappears after the refresh", async () => {
    const user = userEvent.setup();
    const profile = paycheck();
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    await renderPage();
    const linked = makePaycheck({ evidence: [{ ...makePaycheck().evidence[0], accountInflowId: 1, assignmentKind: "recorded_receipt" }],
      receiptSlots: makePaycheck().receiptSlots.slice(1) });
    paychecksApi.recordReceipt.mockImplementation(async () => {
      loadState({ paychecks: [linked], candidates: [] });
      return response({ paycheck: linked, alreadyRecorded: false });
    });
    await user.click(screen.getByRole("button", { name: "Link to Acme Payroll: Payroll deposit 1 · Aug 10, 2026" }));
    expect(paychecksApi.recordReceipt).toHaveBeenCalledExactlyOnceWith(profile.id, { slotAnchor: "2026-08-10", existingInflowId: 1 });
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Link to Acme Payroll/ })).not.toBeInTheDocument());
    expect(paychecksApi.recordReceipt).toHaveBeenCalledTimes(1);
  });

  it("dismisses without any API call, lists it under Dismissed matches, and shows it again", async () => {
    const user = userEvent.setup();
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    await renderPage();
    await user.click(screen.getByRole("button", { name: "Actions for Payroll deposit 1" }));
    await user.click(screen.getByRole("button", { name: "Dismiss match for Payroll deposit 1 · Aug 10, 2026" }));
    expect(paychecksApi.recordReceipt).not.toHaveBeenCalled();
    expect(readDismissals(session).has(dismissedKey(1))).toBe(true);
    expect(JSON.stringify([...Object.entries(localStorage)])).not.toContain("Payroll");
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Deposits that may match a pay schedule" })).toHaveFocus());
    expect(screen.queryByRole("button", { name: /^Link to Acme Payroll/ })).not.toBeInTheDocument();
    const region = suggestionRegion();
    expect(within(region).getByRole("heading", { level: 2, name: /^Dismissed matches \(1\)$/ })).toBeInTheDocument();
    await user.click(within(region).getByRole("button", { name: "Show again: Payroll deposit 1 · Aug 10, 2026" }));
    expect(readDismissals(session).size).toBe(0);
    expect(await screen.findByRole("button", { name: /^Link to Acme Payroll/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Deposits that may match a pay schedule" })).toHaveFocus());
    expect(paychecksApi.recordReceipt).not.toHaveBeenCalled();
  });

  it("keeps a dismissed match hidden after a reload and prunes only dismissals that no longer apply", async () => {
    dismissSuggestion(session, dismissedKey(1));
    dismissSuggestion(session, dismissedKey(99));
    dismissSuggestion(session, `missing-schedule|2026-08-10|1`);
    dismissSuggestion(session, `${paycheck().id}|2026-01-10|1`);
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    await renderPage();
    expect(screen.queryByRole("button", { name: /^Link to Acme Payroll/ })).not.toBeInTheDocument();
    await waitFor(() => expect([...readDismissals(session)]).toEqual([dismissedKey(1)]));
  });

  it("does not prune dismissals when the deposits read failed", async () => {
    dismissSuggestion(session, dismissedKey(99));
    inflowsApi.getAll.mockRejectedValue(new Error("network"));
    await renderPage();
    expect(readDismissals(session).has(dismissedKey(99))).toBe(true);
  });

  it("shows a quiet message when only the deposits read fails while the rest of the page works", async () => {
    inflowsApi.getAll.mockRejectedValue(new Error("network"));
    await renderPage();
    expect(screen.getByText(/couldn’t check your deposits for matches/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Acme Payroll" })).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t load your paychecks/)).not.toBeInTheDocument();
  });

  it("disables Link and Dismiss while a receipt panel is open", async () => {
    const user = userEvent.setup();
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    await renderPage();
    expect(screen.getByRole("button", { name: /^Link to Acme Payroll/ })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" }));
    expect(screen.getByRole("button", { name: /^Link to Acme Payroll/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Actions for Payroll deposit 1" })).toBeDisabled();
  });

  it("disables Link while a write is saving and after an uncertain link until a refresh", async () => {
    const user = userEvent.setup();
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    paychecksApi.recordReceipt.mockRejectedValue(new Error("network"));
    await renderPage();
    await user.click(screen.getByRole("button", { name: /^Link to Acme Payroll/ }));
    expect(await screen.findByText(/couldn’t confirm/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Link to Acme Payroll/ })).toBeDisabled();
    expect(paychecksApi.recordReceipt).toHaveBeenCalledTimes(1);
  });

  it("refreshes after a 409 conflict and drops a match whose slot is no longer open", async () => {
    const user = userEvent.setup();
    inflowsApi.getAll.mockResolvedValue(response([deposit(1)]));
    paychecksApi.recordReceipt.mockRejectedValue({ response: { status: 409, data: { code: "receipt_conflict" } } });
    await renderPage();
    const taken = makePaycheck({ evidence: [], receiptSlots: makePaycheck().receiptSlots.slice(1) });
    loadState({ paychecks: [taken], candidates: [] });
    await user.click(screen.getByRole("button", { name: /^Link to Acme Payroll/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Link to Acme Payroll/ })).not.toBeInTheDocument());
    expect(paychecksApi.getPaychecks.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("can suggest a deposit that is also evidence of a possible paycheck without touching the candidate", async () => {
    const user = userEvent.setup();
    loadState({ paychecks: [paycheck()], candidates: [makeCandidate()] });
    inflowsApi.getAll.mockResolvedValue(response([deposit(103)]));
    await renderPage();
    expect(screen.getByRole("heading", { name: "Possible paychecks" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Link to Acme Payroll/ }));
    expect(paychecksApi.recordReceipt).toHaveBeenCalledExactlyOnceWith(paycheck().id, { slotAnchor: "2026-08-10", existingInflowId: 103 });
    expect(paychecksApi.confirmCandidate).not.toHaveBeenCalled();
    expect(paychecksApi.dismissCandidate).not.toHaveBeenCalled();
  });
});
