import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCommitments } from "../hooks/useCommitments";
import CommitmentsPage from "./CommitmentsPage";
import { MemoryRouter } from "react-router-dom";
import "../../../shared/localization/i18n";

vi.mock("../hooks/useCommitments", () => ({ useCommitments: vi.fn() }));

const evidence = [
  { expenseId: 1, date: "2026-05-15", amount: 20, description: "Gym membership", category: "health", source: "manual" },
  { expenseId: 2, date: "2026-06-15", amount: 20, description: "Gym membership", category: "health", source: "sunflower_pdf" },
  { expenseId: 3, date: "2026-07-15", amount: 20, description: "Gym membership", category: "health", source: "manual" },
];

const candidate = {
  fingerprint: "fingerprint-1", algorithmVersion: "commitment-v1", description: "Gym membership", category: "health",
  cadence: "monthly", timingKind: "dayofmonth", expectedDayOfWeek: null, expectedDay: 15, expectedMonth: null,
  windowBeforeDays: 0, windowAfterDays: 0, observedAmountMode: "fixed", observedMedianAmount: 20,
  observedMinimumAmount: 20, observedMaximumAmount: 20, coveredFrom: "2026-05-15", coveredTo: "2026-07-15",
  occurrenceCount: 3, evidenceRule: "consecutive_calendar_months", evidence,
};

const dismissedCandidate = {
  ...candidate, fingerprint: "fingerprint-2", description: "Streaming service",
  evidence: evidence.map((item) => ({ ...item, description: "Streaming service" })),
};

const commitment = {
  id: "commitment-1", name: "Rent", category: "housing", lifecycle: "active", cadence: "monthly",
  timingKind: "dayofmonth", expectedDayOfWeek: null, expectedDay: 1, expectedMonth: null,
  windowBeforeDays: 1, windowAfterDays: 1, amountMode: "fixed", expectedAmount: 1200,
  expectedMinimumAmount: null, expectedMaximumAmount: null,
  evidence: evidence.map((item) => ({ ...item, description: "Rent", amount: 1200, category: "housing" })),
};

const commitmentChange = {
  commitment: { ...commitment, name: "Gym plan", expectedAmount: 20, expectedDay: 15 },
  algorithmVersion: "commitment-change-v1", observations: evidence,
  amount: {
    state: "proposed_change", fingerprint: "amount-fingerprint", decisionState: "pending",
    proposedMode: "fixed", proposedAmount: 25, proposedMinimumAmount: null, proposedMaximumAmount: null,
    evidenceExpenseIds: [1, 2],
  },
  timing: {
    state: "proposed_change", fingerprint: "timing-fingerprint", decisionState: "kept",
    proposedTimingKind: "dayofmonth", proposedDayOfWeek: null, proposedDay: 17, proposedMonth: null,
    proposedWindowBeforeDays: 0, proposedWindowAfterDays: 0, evidenceExpenseIds: [2, 3],
  },
  missing: { state: "within_expectation", fingerprint: null, decisionState: null, missedSlotAnchors: [] },
};

function state(overrides = {}) {
  return {
    candidates: [candidate], dismissedCandidates: [dismissedCandidate], commitments: [commitment], commitmentChanges: [],
    changeEvaluatedOn: "2026-10-29", loading: false, loadError: null, actionError: null, notice: null, busyKey: null,
    refresh: vi.fn(), clearMessages: vi.fn(), dismissCandidate: vi.fn().mockResolvedValue(null),
    reconsiderCandidate: vi.fn().mockResolvedValue(null), confirmCandidate: vi.fn().mockResolvedValue({ alreadyConfirmed: false }),
    updateCommitment: vi.fn().mockResolvedValue({ id: commitment.id }), updateLifecycle: vi.fn().mockResolvedValue({ id: commitment.id }),
    acceptAmountChange: vi.fn().mockResolvedValue(null), acceptTimingChange: vi.fn().mockResolvedValue(null),
    markEndedFromChange: vi.fn().mockResolvedValue(null), keepChange: vi.fn().mockResolvedValue(null),
    reconsiderChange: vi.fn().mockResolvedValue(null), ...overrides,
  };
}

const card = (name) => screen.getByRole("heading", { name, exact: true }).closest("li");
const disclosure = (name) => screen.getByLabelText(`Details for ${name}`).closest("details");
const historyHeading = (name) => screen.getByRole("heading", { level: 2, name: new RegExp(`^${name} \\(\\d+\\)$`) });
const history = (name) => historyHeading(name).closest("section");
const historyButton = (name) => within(historyHeading(name)).getByRole("button");
async function menuAction(user, name, action) {
  await user.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  await user.click(screen.getByRole("button", { name: action }));
}

function renderCommitmentsPage(initialEntries = ["/commitments"]) {
  return render(<CommitmentsPage />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>,
  });
}

beforeEach(() => useCommitments.mockReturnValue(state()));
afterEach(() => document.documentElement.removeAttribute("data-theme"));

describe("Commitments workspace", () => {
  it("focuses the pending review heading when Home hands off through its hash target", async () => {
    renderCommitmentsPage(["/commitments#changes-review-heading"]);
    const heading = await screen.findByRole("heading", { name: "Changes to review" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("puts active saved commitments and decision work before closed history while preserving every disclosure", async () => {
    const user = userEvent.setup();
    const paused = { ...commitment, id: "commitment-2", name: "Paused rent", lifecycle: "paused" };
    const ended = { ...commitment, id: "commitment-3", name: "Ended rent", lifecycle: "ended" };
    useCommitments.mockReturnValue(state({ commitments: [commitment, paused, ended], commitmentChanges: [commitmentChange] }));
    renderCommitmentsPage();

    const headings = [
      screen.getByRole("heading", { level: 2, name: "Your recurring expenses" }),
      screen.getByRole("heading", { level: 2, name: "Changes to review" }),
      screen.getByRole("heading", { level: 2, name: "Possible recurring expenses" }),
      historyHeading("Paused recurring expenses"), historyHeading("Ended recurring expenses"), historyHeading("Reviewed changes"),
      historyHeading("Dismissed possible recurring expenses"),
    ];
    for (let index = 0; index < headings.length - 1; index += 1) {
      expect(headings[index].compareDocumentPosition(headings[index + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    const saved = within(card("Rent"));
    expect(saved.getByText("Active")).toBeVisible();
    expect(saved.getByText("Expected amount")).toBeVisible();
    expect(saved.getAllByText("$1,200.00")[0]).toBeVisible();
    expect(saved.getByText("Housing · Monthly")).toBeVisible();
    expect(saved.getByText("Day 1, up to 1 day early or 1 day late")).toBeVisible();
    expect(saved.getByRole("button", { name: "Actions for Rent" })).toBeVisible();
    expect(saved.getByRole("button", { name: "Edit Rent", hidden: true })).not.toBeVisible();
    expect(saved.getByRole("button", { name: "Pause Rent", hidden: true })).not.toBeVisible();
    expect(saved.getByText("Matching expenses", { selector: "h4" })).not.toBeVisible();
    expect(disclosure("Rent")).not.toHaveAttribute("open");
    await user.click(saved.getByLabelText("Details for Rent"));
    expect(saved.getByText("3 matching expenses")).toBeVisible();
    expect(saved.getByText("Matching expenses", { selector: "h4" })).toBeVisible();
    expect(saved.getByText("Sunflower statement")).toBeVisible();
    expect(saved.getByText("May 15, 2026 · Housing")).toBeVisible();
    expect(saved.queryByText(/revision/i)).not.toBeInTheDocument();

    const possible = within(card("Gym membership"));
    expect(possible.getAllByText("Observed amount")[0]).toBeVisible();
    expect(possible.getAllByText("$20.00")[0]).toBeVisible();
    expect(possible.getByText("Based on 3 expenses")).toBeVisible();
    expect(possible.getByText("commitment-v1")).not.toBeVisible();
    expect(disclosure("Gym membership")).not.toHaveAttribute("open");
    await user.click(possible.getByLabelText("Details for Gym membership"));
    expect(possible.getByText("3 expenses · Consecutive calendar months")).toBeVisible();
    expect(possible.getByText("Same every time")).toBeVisible();
    expect(possible.getByText("commitment-v1")).toBeVisible();
    expect(possible.getByText("Health · Monthly")).toBeVisible();
    expect(possible.getByText("Sunflower statement")).toBeVisible();

    for (const name of ["Paused recurring expenses", "Ended recurring expenses", "Reviewed changes", "Dismissed possible recurring expenses"]) {
      expect(historyButton(name)).toHaveAttribute("aria-expanded", "false");
    }
    expect(screen.getByRole("heading", { name: "Paused rent", hidden: true })).not.toBeVisible();
    expect(screen.getByRole("heading", { name: "Ended rent", hidden: true })).not.toBeVisible();
    expect(screen.getByRole("heading", { name: "Streaming service", hidden: true })).not.toBeVisible();
    await user.click(historyButton("Paused recurring expenses"));
    await user.click(historyButton("Ended recurring expenses"));
    await user.click(historyButton("Reviewed changes"));
    await user.click(historyButton("Dismissed possible recurring expenses"));
    expect(screen.getByRole("heading", { name: "Paused rent" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Ended rent" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Streaming service" })).toBeVisible();
    expect(within(history("Reviewed changes")).getByText("Saved details")).toBeVisible();
    expect(within(history("Reviewed changes")).getByText("Observed change")).toBeVisible();
  });

  it("keeps the complete month-end timing pattern visible for saved commitments and disclosed for candidates", async () => {
    const user = userEvent.setup();
    const monthEndCandidate = { ...candidate, timingKind: "monthend", expectedDay: null, windowBeforeDays: 2, windowAfterDays: 1 };
    const monthEndCommitment = { ...commitment, timingKind: "monthend", expectedDay: null, windowBeforeDays: 2, windowAfterDays: 1 };
    useCommitments.mockReturnValue(state({ candidates: [monthEndCandidate], commitments: [monthEndCommitment], dismissedCandidates: [] }));
    renderCommitmentsPage();

    expect(within(card("Rent")).getByText("Month end, up to 2 days early or 1 day late")).toBeVisible();
    const possible = within(card("Gym membership"));
    expect(possible.getByText("Month end, up to 2 days early or 1 day late")).not.toBeVisible();
    await user.click(possible.getByLabelText("Details for Gym membership"));
    expect(possible.getByText("Month end, up to 2 days early or 1 day late")).toBeVisible();
  });

  it("keeps the legacy English wording for a count of one", async () => {
    const user = userEvent.setup();
    const single = { ...candidate, occurrenceCount: 1, windowBeforeDays: 1, windowAfterDays: 1, evidence: [evidence[0]] };
    const change = {
      ...commitmentChange,
      commitment: { ...commitmentChange.commitment, windowBeforeDays: 1, windowAfterDays: 1 },
      timing: { ...commitmentChange.timing, decisionState: "pending", proposedWindowBeforeDays: 1, proposedWindowAfterDays: 1 },
    };
    useCommitments.mockReturnValue(state({ candidates: [single], dismissedCandidates: [], commitments: [commitment], commitmentChanges: [change] }));
    renderCommitmentsPage();

    const possible = within(card("Gym membership"));
    expect(possible.getByText("Based on 1 expense")).toBeVisible();
    await user.click(possible.getByLabelText("Details for Gym membership"));
    expect(possible.getByText("1 expense · Consecutive calendar months")).toBeVisible();
    expect(possible.getByText("Day 15, up to 1 day early or 1 day late")).toBeVisible();
    expect(within(card("Rent")).getByText("Day 1, up to 1 day early or 1 day late")).toBeVisible();
    expect(screen.getByText("Day 15 · 1 day before / 1 day after")).toBeVisible();
    expect(screen.getByText("Day 17 · 1 day before / 1 day after")).toBeVisible();
  });

  it("preserves a typed confirmation draft across disclosure, theme, resize, refresh, and stale-data errors", async () => {
    const user = userEvent.setup();
    let current = state();
    useCommitments.mockImplementation(() => current);
    const { rerender } = renderCommitmentsPage();
    await user.click(screen.getByRole("button", { name: "Review and confirm: Gym membership" }));
    const form = screen.getByRole("form", { name: "Confirm recurring expense" });
    const name = within(form).getByLabelText("Name");
    expect(name).toHaveFocus();
    await user.clear(name);
    await user.type(name, "Draft gym plan");
    expect(form.closest("details")).toBeNull();
    await user.click(screen.getByLabelText("Details for Gym membership"));
    await user.click(screen.getByLabelText("Details for Gym membership"));
    document.documentElement.dataset.theme = "dark";
    act(() => window.dispatchEvent(new Event("resize")));

    current = { ...current, loading: true };
    rerender(<CommitmentsPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Refreshing recurring expenses");
    expect(screen.getByLabelText("Name")).toHaveValue("Draft gym plan");
    expect(screen.getByLabelText("Name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    current = { ...current, loading: false, busyKey: "confirm:fingerprint-1" };
    rerender(<CommitmentsPage />);
    expect(screen.getByLabelText("Name")).toBeDisabled();
    expect(screen.getByLabelText("Category")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    current = { ...current, busyKey: null, loadError: "Something went wrong. Try again." };
    rerender(<CommitmentsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByText(/What you see may be out of date/)).toBeVisible();
    expect(screen.getByLabelText("Name")).toHaveValue("Draft gym plan");
    expect(screen.getByRole("button", { name: "Confirm recurring expense" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Edit Rent", hidden: true })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Confirm recurring expense" })).not.toBeInTheDocument();
    await waitFor(() => expect(document.getElementById("commitments-feedback")).toHaveFocus());
  });

  it("keeps an inactive draft visible and prevents its history from closing", async () => {
    const user = userEvent.setup();
    let current = state({ commitments: [{ ...commitment, lifecycle: "paused", name: "Paused rent" }], candidates: [] });
    useCommitments.mockImplementation(() => current);
    const { rerender } = renderCommitmentsPage();
    const pausedSummary = historyButton("Paused recurring expenses");
    await user.click(pausedSummary);
    await menuAction(user, "Paused rent", "Edit Paused rent");
    const form = screen.getByRole("form", { name: "Save changes" });
    expect(history("Paused recurring expenses")).toContainElement(form);
    expect(disclosure("Paused rent")).not.toContainElement(form);
    expect(pausedSummary).toHaveAttribute("aria-disabled", "true");
    await user.clear(within(form).getByLabelText("Name"));
    await user.type(within(form).getByLabelText("Name"), "Paused draft");
    await user.click(pausedSummary);
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
    current = { ...current, loading: true };
    rerender(<CommitmentsPage />);
    expect(screen.getByLabelText("Name")).toHaveValue("Paused draft");
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
  });

  it("preserves a dirty edit when the same commitment moves from active to paused during refresh", async () => {
    const user = userEvent.setup();
    let current = state({ candidates: [] });
    useCommitments.mockImplementation(() => current);
    const { rerender } = renderCommitmentsPage();
    await menuAction(user, "Rent", "Edit Rent");
    const originalForm = screen.getByRole("form", { name: "Save changes" });
    await user.clear(within(originalForm).getByLabelText("Name"));
    await user.type(within(originalForm).getByLabelText("Name"), "Moved rent draft");
    await user.clear(within(originalForm).getByLabelText("Category"));
    await user.type(within(originalForm).getByLabelText("Category"), "home");

    current = { ...current, commitments: [{ ...commitment, lifecycle: "paused" }] };
    rerender(<CommitmentsPage />);

    const movedForm = screen.getByRole("form", { name: "Save changes" });
    const pausedSummary = historyButton("Paused recurring expenses");
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");
    expect(history("Paused recurring expenses")).toContainElement(movedForm);
    expect(pausedSummary).toHaveAttribute("aria-disabled", "true");
    expect(within(movedForm).getByLabelText("Name")).toHaveValue("Moved rent draft");
    expect(within(movedForm).getByLabelText("Category")).toHaveValue("home");
    await user.click(pausedSummary);
    expect(pausedSummary).toHaveAttribute("aria-expanded", "true");

    await user.click(within(movedForm).getByRole("button", { name: "Save changes" }));
    expect(current.updateCommitment).toHaveBeenCalledExactlyOnceWith("commitment-1", {
      name: "Moved rent draft", category: "home", cadence: "monthly", timingKind: "dayofmonth",
      expectedDayOfWeek: null, expectedDay: 1, expectedMonth: null, windowBeforeDays: 1, windowAfterDays: 1,
      amountMode: "fixed", expectedAmount: 1200, expectedMinimumAmount: null, expectedMaximumAmount: null,
    });
  });

  it("submits the exact candidate fingerprint and unchanged expectation payload", async () => {
    const user = userEvent.setup();
    const current = state();
    useCommitments.mockReturnValue(current);
    renderCommitmentsPage();
    await user.click(screen.getByRole("button", { name: "Review and confirm: Gym membership" }));
    const form = screen.getByRole("form", { name: "Confirm recurring expense" });
    const name = within(form).getByLabelText("Name");
    expect(within(form).getByLabelText("Expected day")).toHaveValue(15);
    await user.clear(name);
    await user.type(name, "Gym plan");
    await user.click(within(form).getByRole("button", { name: "Confirm recurring expense" }));
    expect(current.confirmCandidate).toHaveBeenCalledExactlyOnceWith({
      fingerprint: "fingerprint-1", name: "Gym plan", category: "health", cadence: "monthly", timingKind: "dayofmonth",
      expectedDayOfWeek: null, expectedDay: 15, expectedMonth: null, windowBeforeDays: 0, windowAfterDays: 0,
      amountMode: "fixed", expectedAmount: "20.00", expectedMinimumAmount: null, expectedMaximumAmount: null,
    });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Confirm recurring expense" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Your recurring expenses" })).toHaveFocus());
  });

  it("edits a saved expectation with its existing payload contract and restores cancel focus", async () => {
    const user = userEvent.setup();
    const current = state();
    useCommitments.mockReturnValue(current);
    renderCommitmentsPage();
    await menuAction(user, "Rent", "Edit Rent");
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Rent" })).toHaveFocus());
    await menuAction(user, "Rent", "Edit Rent");
    const form = screen.getByRole("form", { name: "Save changes" });
    await user.clear(within(form).getByLabelText("Name"));
    await user.type(within(form).getByLabelText("Name"), "Apartment rent");
    await user.click(within(form).getByRole("button", { name: "Save changes" }));
    expect(current.updateCommitment).toHaveBeenCalledExactlyOnceWith("commitment-1", {
      name: "Apartment rent", category: "housing", cadence: "monthly", timingKind: "dayofmonth", expectedDayOfWeek: null,
      expectedDay: 1, expectedMonth: null, windowBeforeDays: 1, windowAfterDays: 1, amountMode: "fixed",
      expectedAmount: 1200, expectedMinimumAmount: null, expectedMaximumAmount: null,
    });
  });

  it("uses the exact pause, reactivate, ended-to-paused, and confirmed-end lifecycle transitions", async () => {
    const user = userEvent.setup();
    const paused = { ...commitment, id: "commitment-2", name: "Paused rent", lifecycle: "paused" };
    const ended = { ...commitment, id: "commitment-3", name: "Ended rent", lifecycle: "ended" };
    const current = state({ commitments: [commitment, paused, ended], candidates: [] });
    useCommitments.mockReturnValue(current);
    renderCommitmentsPage();
    await menuAction(user, "Rent", "Pause Rent");
    expect(current.updateLifecycle).toHaveBeenLastCalledWith("commitment-1", "paused");
    // A successful pause auto-opens the Paused disclosure.
    expect(historyButton("Paused recurring expenses")).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Reactivate Paused rent" }));
    expect(current.updateLifecycle).toHaveBeenLastCalledWith("commitment-2", "active");
    await user.click(historyButton("Ended recurring expenses"));
    await menuAction(user, "Ended rent", "Pause Ended rent");
    expect(current.updateLifecycle).toHaveBeenLastCalledWith("commitment-3", "paused");
    await menuAction(user, "Rent", "End Rent");
    const confirmation = screen.getByRole("group", { name: "End Rent" });
    expect(confirmation.closest("details")).toBeNull();
    expect(within(confirmation).getByRole("button", { name: "Yes, end it" })).toHaveFocus();
    await user.click(within(confirmation).getByRole("button", { name: "Yes, end it" }));
    expect(current.updateLifecycle).toHaveBeenLastCalledWith("commitment-1", "ended");
  });

  it("locks competing actions during edit and restores the actions menu trigger after cancelling edit and end", async () => {
    const user = userEvent.setup();
    useCommitments.mockReturnValue(state({ commitmentChanges: [commitmentChange] }));
    renderCommitmentsPage();
    await menuAction(user, "Rent", "Edit Rent");
    expect(screen.getByRole("button", { name: "Review and confirm: Gym membership" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Dismiss: Gym membership", hidden: true })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Use the new details: amount for Gym plan" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Rent" })).toHaveFocus());
    await menuAction(user, "Rent", "End Rent");
    expect(screen.getByRole("button", { name: "Yes, end it" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel ending" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Rent" })).toHaveFocus());
    expect(disclosure("Rent")).not.toHaveAttribute("open");
  });

  it("dismisses and reconsiders only exact candidate fingerprints and focuses the disclosed destination", async () => {
    const user = userEvent.setup();
    const current = state();
    useCommitments.mockReturnValue(current);
    renderCommitmentsPage();
    await menuAction(user, "Gym membership", "Dismiss: Gym membership");
    expect(current.dismissCandidate).toHaveBeenCalledExactlyOnceWith("fingerprint-1");
    expect(historyButton("Dismissed possible recurring expenses")).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(historyButton("Dismissed possible recurring expenses")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Review again: Streaming service" }));
    expect(current.reconsiderCandidate).toHaveBeenCalledExactlyOnceWith("fingerprint-2");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Possible recurring expenses" })).toHaveFocus());
  });

  it("clears a candidate task when refreshed evidence replaces its fingerprint but retains it while the record remains", async () => {
    const user = userEvent.setup();
    let current = state();
    useCommitments.mockImplementation(() => current);
    const { rerender } = renderCommitmentsPage();
    await user.click(screen.getByRole("button", { name: "Review and confirm: Gym membership" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Stale draft");
    current = { ...current, loadError: "Refresh failed" };
    rerender(<CommitmentsPage />);
    expect(screen.getByLabelText("Name")).toHaveValue("Stale draft");
    current = { ...current, loadError: null, candidates: [{ ...candidate, fingerprint: "replacement-fingerprint" }] };
    rerender(<CommitmentsPage />);
    await waitFor(() => expect(screen.queryByRole("form", { name: "Confirm recurring expense" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Review and confirm: Gym membership" })).toBeEnabled();
  });

  it("shows honest empty, refresh, and retry states without inventing forecasts or manual creation", async () => {
    const user = userEvent.setup();
    let current = state({ candidates: [], dismissedCandidates: [], commitments: [], commitmentChanges: [] });
    useCommitments.mockImplementation(() => current);
    const { rerender } = renderCommitmentsPage();
    expect(screen.getByText("No recurring expenses yet. Confirm a possible one to add it.")).toBeInTheDocument();
    expect(screen.getByText("No recurring expense changes to review.")).toBeInTheDocument();
    expect(screen.getByText("No possible recurring expenses to review.")).toBeInTheDocument();
    expect(screen.getByText("No reviewed changes.")).not.toBeVisible();
    expect(screen.getByText("No dismissed possible recurring expenses.")).not.toBeVisible();
    expect(screen.queryByRole("button", { name: /add|create.*(commitment|recurring expense)/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/next payment|next commitment|upcoming commitment/i)).not.toBeInTheDocument();

    current = { ...current, loading: true };
    rerender(<CommitmentsPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Refreshing recurring expenses");
    expect(screen.getByRole("heading", { name: "Your recurring expenses" })).toBeInTheDocument();
    current = { ...current, loading: false, loadError: "Something went wrong. Try again." };
    rerender(<CommitmentsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByRole("button", { name: "Refresh recurring expenses" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Refresh recurring expenses" }));
    expect(current.refresh).toHaveBeenCalledTimes(1);
  });

  it("shows initial loading and a retryable initial error without false empty content", async () => {
    const refresh = vi.fn();
    useCommitments.mockReturnValue(state({ loading: true, candidates: [], dismissedCandidates: [], commitments: [], refresh }));
    const { rerender } = renderCommitmentsPage();
    expect(screen.getByRole("status")).toHaveTextContent("Loading recurring expenses");
    expect(screen.queryByRole("heading", { name: "Your recurring expenses" })).not.toBeInTheDocument();
    useCommitments.mockReturnValue(state({ loading: false, loadError: "Something went wrong. Try again.", candidates: [], dismissedCandidates: [], commitments: [], refresh }));
    rerender(<CommitmentsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.queryByText("No recurring expenses yet. Confirm a possible one to add it.")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("renders every status message in one area in a fixed order with its role and the recovery action last", () => {
    let current = state();
    useCommitments.mockImplementation(() => current);
    const { rerender } = renderCommitmentsPage();
    current = state({ loading: true, busyKey: "lifecycle:commitment-1", loadError: "Load failed.", actionError: "Action failed.", notice: "Saved it." });
    rerender(<CommitmentsPage />);
    const area = document.getElementById("commitments-feedback");
    expect([...area.children].map((node) => node.textContent)).toEqual([
      "Load failed.", expect.stringContaining("may be out of date"), "Action failed.", "Saved it.",
      "Refreshing recurring expenses…", "Saving your decision…", "Refresh recurring expenses",
    ]);
    expect([...area.querySelectorAll("[role]")].map((node) => node.getAttribute("role"))).toEqual(["alert", "alert", "status", "status", "status"]);
    expect(area.lastElementChild).toContainElement(screen.getByRole("button", { name: "Refresh recurring expenses" }));
  });

  it("exposes each record action in one place: a primary button for reactivate and review, the rest in the menu", async () => {
    const user = userEvent.setup();
    const paused = { ...commitment, id: "commitment-2", name: "Paused rent", lifecycle: "paused" };
    const ended = { ...commitment, id: "commitment-3", name: "Ended rent", lifecycle: "ended" };
    useCommitments.mockReturnValue(state({ commitments: [commitment, paused, ended] }));
    renderCommitmentsPage();
    await user.click(historyButton("Paused recurring expenses"));
    await user.click(historyButton("Ended recurring expenses"));
    const menuNames = (name) => within(card(name)).getAllByRole("button", { hidden: true }).map((button) => button.getAttribute("aria-label"))
      .filter((label) => label && !label.startsWith("Actions for") && !label.startsWith("Details for"));
    expect(menuNames("Rent")).toEqual(["Edit Rent", "Pause Rent", "End Rent"]);
    expect(menuNames("Paused rent")).toEqual(["Reactivate Paused rent", "Edit Paused rent", "End Paused rent"]);
    expect(menuNames("Ended rent")).toEqual(["Reactivate Ended rent", "Edit Ended rent", "Pause Ended rent"]);
    expect(within(card("Paused rent")).getByRole("button", { name: "Reactivate Paused rent" })).toBeVisible();
    expect(within(card("Gym membership")).getByRole("button", { name: "Review and confirm: Gym membership" })).toBeVisible();
    expect(within(card("Gym membership")).getByRole("button", { name: "Dismiss: Gym membership", hidden: true })).not.toBeVisible();
  });

  it("keeps headings out of summaries and announces locked history as a disabled button with the lock note", async () => {
    const user = userEvent.setup();
    const { container } = renderCommitmentsPage();
    expect(container.querySelector("summary h2, summary h3")).toBeNull();
    useCommitments.mockReturnValue(state({ busyKey: "reconsider:fingerprint-2" }));
    cleanup();
    renderCommitmentsPage();
    const button = historyButton("Dismissed possible recurring expenses");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAccessibleDescription("Dismissed possible recurring expenses stay open while a decision is saving.");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
  });
});
