import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OverviewPage from "./OverviewPage";
import { homeApi } from "../../features/home/api/homeApi";
import { paychecksApi } from "../../features/paychecks/api/paychecksApi";
import { commitmentsApi } from "../../features/commitments/api/commitmentsApi";
import { expensesApi } from "../../features/expenses/api/expensesApi";
import { inflowsApi } from "../../features/inflows/api/inflowsApi";
import { isHomeAttentionSection } from "../../features/home/utils/homePresentation";
import { makeCandidateResponse, makePaycheck, makePaychecksResponse } from "../../features/paychecks/test/paycheckFixtures";
import { clearSession, establishSession } from "../../shared/auth/session";
import i18n from "../../shared/localization/i18n";

vi.mock("../../features/home/api/homeApi", () => ({ homeApi: { getHome: vi.fn() } }));
vi.mock("../../features/paychecks/api/paychecksApi", () => ({ paychecksApi: { getPaychecks: vi.fn(), getCandidates: vi.fn(), recordReceipt: vi.fn() } }));
vi.mock("../../features/commitments/api/commitmentsApi", () => ({ commitmentsApi: { getPaymentCandidates: vi.fn(), linkPayment: vi.fn(), unlinkPayment: vi.fn(), getCommitments: vi.fn() } }));
vi.mock("../../features/expenses/api/expensesApi", () => ({ expensesApi: { create: vi.fn() } }));
vi.mock("../../features/inflows/api/inflowsApi", () => ({ inflowsApi: { create: vi.fn(), getAll: vi.fn() } }));

const response = (data) => ({ data });
const availableUpcoming = (items = []) => ({
  availability: { state: "available", reasonCode: null },
  horizon: { from: "2026-09-01", through: "2026-09-14" },
  items,
});
const availableAttention = (items = [], budgetItems = []) => ({
  availability: { state: "available", reasonCode: null },
  kindsEvaluated: ["commitment_change_review", "budget_attention"],
  items, budgetItems,
  familyAvailability: {
    commitment_change_review: { state: "available", reasonCode: null },
    budget_attention: { state: "available", reasonCode: null },
  },
  evaluatedOn: "2026-09-01",
});
const home = (items = [], upcoming = availableUpcoming(), attention = availableAttention()) => ({
  generatedAt: "2026-09-01T12:00:00Z", currencyCode: "USD",
  evaluations: { activityThroughDate: "2026-09-01", upcomingEvaluatedOn: "2026-09-01" },
  attention,
  upcoming,
  recentActivity: { availability: { state: "available", reasonCode: null }, items },
});
const projection = (overrides = {}) => ({
  kind: "paycheck_projection",
  paycheckProfileId: "b375a2a2-3f95-43b0-985e-a9360237b0b7",
  displayName: "Primary paycheck",
  cadence: "biweekly",
  anchorDate: "2026-09-12",
  earliestExpectedDate: "2026-09-11",
  latestExpectedDate: "2026-09-13",
  amount: { mode: "fixed", fixedAmount: "9999999999999999.99", minimumAmount: null, maximumAmount: null },
  ...overrides,
});
function renderPage() {
  return render(<I18nextProvider i18n={i18n}><MemoryRouter><OverviewPage /></MemoryRouter></I18nextProvider>);
}

beforeEach(() => {
  sessionStorage.clear();
  establishSession("test-token", "owner@example.test");
  homeApi.getHome.mockResolvedValue(response(home([
    { kind: "account_inflow", recordId: 2, date: "2026-08-31", amount: "12.34", description: "Cash deposit", category: null, paycheck: null },
    { kind: "expense", recordId: 1, date: "2026-08-30", amount: "9999999999999999.99", description: "Rent", category: "Housing", paycheck: null },
  ])));
  expensesApi.create.mockResolvedValue({ data: {} });
  inflowsApi.create.mockResolvedValue({ data: {} });
  paychecksApi.getPaychecks.mockReset();
});
afterEach(async () => { clearSession(); sessionStorage.clear(); await i18n.changeLanguage("en"); });

const pcItem = (overrides = {}) => ({
  kind: "paycheck_expected", paycheckProfileId: "b375a2a2-3f95-43b0-985e-a9360237b0b7",
  displayName: "Primary paycheck", cadence: "biweekly", anchorDate: "2026-09-02",
  earliestExpectedDate: "2026-09-01", latestExpectedDate: "2026-09-03",
  amount: { mode: "fixed", fixedAmount: "100.00", minimumAmount: null, maximumAmount: null },
  ...overrides,
});
const pcSection = (items, state = "available") => ({
  availability: { state, reasonCode: state === "available" ? null : "source_unavailable" },
  evaluatedOn: "2026-09-01", items: state === "available" ? items : null,
});
const withPaycheck = (paycheckAttention, attention = availableAttention()) =>
  ({ ...home([], availableUpcoming(), attention), paycheckAttention });

describe("paycheck attention on Home", () => {
  it("shows paycheck rows first, then existing rows, with a Link action on paycheck rows", async () => {
    const attention = availableAttention([], [
      { kind: "budget_attention", category: "Groceries", state: "over_limit", spentAmount: "110.00", limitAmount: "100.00" },
    ]);
    homeApi.getHome.mockResolvedValue(response(withPaycheck(pcSection([
      pcItem({ kind: "paycheck_unrecorded", displayName: "Old pay", anchorDate: "2026-08-20", earliestExpectedDate: "2026-08-19", latestExpectedDate: "2026-08-21" }),
      pcItem(),
    ]), attention)));
    renderPage();
    const list = await screen.findByRole("list", { name: "Items needing attention" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Old pay not recorded (expected");
    expect(rows[1]).toHaveTextContent("Primary paycheck expected");
    expect(rows[2]).toHaveTextContent("Groceries");
    expect(within(rows[0]).getByRole("button", { name: "Link a deposit to Old pay" })).toBeInTheDocument();
    expect(within(rows[1]).getByRole("button", { name: "Link a deposit to Primary paycheck" })).toBeInTheDocument();
    expect(within(rows[2]).queryByRole("button", { name: /Link a deposit/ })).toBeNull();
  });

  it("renders up to three paycheck rows", async () => {
    const many = ["a", "b", "c"].map((n) => pcItem({ displayName: `Pay ${n}` }));
    homeApi.getHome.mockResolvedValue(response(withPaycheck(pcSection(many))));
    renderPage();
    const list = await screen.findByRole("list", { name: "Items needing attention" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  });

  it("hides the card when paychecks are absent (older server) and all families are empty", async () => {
    homeApi.getHome.mockResolvedValue(response(home()));
    renderPage();
    await screen.findByRole("heading", { name: "Recent transactions" });
    expect(screen.queryByRole("heading", { name: "Needs your attention" })).not.toBeInTheDocument();
  });

  it("hides the card when the paycheck section is available and empty", async () => {
    homeApi.getHome.mockResolvedValue(response(withPaycheck(pcSection([]))));
    renderPage();
    await screen.findByRole("heading", { name: "Recent transactions" });
    expect(screen.queryByRole("heading", { name: "Needs your attention" })).not.toBeInTheDocument();
  });

  it("keeps the card with a partial note when only paycheck attention is unavailable", async () => {
    homeApi.getHome.mockResolvedValue(response(withPaycheck(pcSection(null, "unavailable"))));
    renderPage();
    expect(await screen.findByText("We couldn’t check some items. The rest are shown.")).toBeInTheDocument();
  });

  it("treats a malformed paycheck section as unavailable", async () => {
    homeApi.getHome.mockResolvedValue(response(withPaycheck({ ...pcSection([pcItem()]), evaluatedOn: "bad" })));
    renderPage();
    expect(await screen.findByText("We couldn’t check some items. The rest are shown.")).toBeInTheDocument();
  });

  it("shows paycheck rows alone when the existing attention section is unavailable", async () => {
    const down = { state: "unavailable", reasonCode: "source_unavailable" };
    const attention = { ...availableAttention(), availability: down, kindsEvaluated: [], items: null, budgetItems: null,
      familyAvailability: { commitment_change_review: down, budget_attention: down } };
    homeApi.getHome.mockResolvedValue(response(withPaycheck(pcSection([pcItem()]), attention)));
    renderPage();
    expect(await screen.findByText(/Primary paycheck expected/)).toBeInTheDocument();
  });
});

describe("capture-first Home", () => {
  it("uses only the Home endpoint, preserves server row order, and formats exact mixed activity", async () => {
    renderPage();
    expect(await screen.findByText("Cash deposit")).toBeInTheDocument();
    expect(screen.getByText("Rent")).toBeInTheDocument();
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);
    expect(screen.getByText("+$12.34")).toBeInTheDocument();
    expect(screen.getByText("−$9,999,999,999,999,999.99")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Upcoming paychecks" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Needs your attention" })).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing needs your attention right now.")).not.toBeInTheDocument();
    expect(screen.getByText("No upcoming paychecks to show.")).toBeInTheDocument();
    const headingOrder = screen.getAllByRole("heading").map((heading) => heading.textContent);
    expect(headingOrder.indexOf("Recent transactions")).toBeLessThan(headingOrder.indexOf("Upcoming paychecks"));
    expect(paychecksApi.getPaychecks).not.toHaveBeenCalled();
  });

  it("renders grouped pending reviews in server order and links beyond the two-group presentation bound", async () => {
    const attention = availableAttention(["a", "b", "c"].map((id, index) => ({
        kind: "commitment_change_review", commitmentId: `b375a2a2-3f95-43b0-985e-a9360237b0${id}7`,
        commitmentName: `Commitment ${index + 1}`,
        reviews: [{ dimension: index === 0 ? "amount" : "missing", state: index === 0 ? "proposed_change" : "possibly_ended" }],
      })));
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming(), attention)));
    renderPage();
    const list = await screen.findByRole("list", { name: "Items needing attention" });
    expect(within(list).getByText("Commitment 1")).toBeInTheDocument();
    expect(within(list).getByText("Commitment 2")).toBeInTheDocument();
    expect(within(list).queryByText("Commitment 3")).not.toBeInTheDocument();
    expect(within(list).getByText("Amount change to review")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See all 3 items to review" })).toHaveAttribute("href", "/commitments#changes-review-heading");
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);
    expect(paychecksApi.getPaychecks).not.toHaveBeenCalled();
  });

  it("localizes attention copy while preserving the user-entered commitment name", async () => {
    await i18n.changeLanguage("es");
    const attention = availableAttention([{
        kind: "commitment_change_review", commitmentId: "b375a2a2-3f95-43b0-985e-a9360237b0b7",
        commitmentName: "Mi Gimnasio", reviews: [{ dimension: "timing", state: "proposed_change" }],
      }]);
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming(), attention)));
    renderPage();
    expect(await screen.findByRole("heading", { name: "Requiere tu atención" })).toBeInTheDocument();
    expect(screen.getByText("Mi Gimnasio")).toBeInTheDocument();
    expect(screen.getByText("Cambio de fecha por revisar")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Revisar gastos recurrentes" }))
      .toHaveAttribute("href", "/commitments#changes-review-heading");
  });

  it("words an over-limit budget alert in Spanish with Por encima del límite", async () => {
    await i18n.changeLanguage("es");
    const attention = availableAttention([], [
      { kind: "budget_attention", category: "Groceries", state: "over_limit", spentAmount: "110.00", limitAmount: "100.00" },
    ]);
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming(), attention)));

    renderPage();

    const list = await screen.findByRole("list", { name: "Elementos que requieren atención" });
    expect(within(list).getByText("Groceries")).toBeInTheDocument();
    expect(within(list).getByText("Pasaste el límite: gastaste USD 110.00 de USD 100.00.")).toBeInTheDocument();
  });

  it("shows localized labels for stored category keys in budget alerts and recent activity", async () => {
    const attention = availableAttention([], [
      { kind: "budget_attention", category: "bills", state: "over_limit", spentAmount: "110.00", limitAmount: "100.00" },
      { kind: "budget_attention", category: "home repair", state: "at_limit", spentAmount: "50.00", limitAmount: "50.00" },
    ]);
    homeApi.getHome.mockResolvedValue(response(home([
      { kind: "expense", recordId: 1, date: "2026-08-30", amount: "9.00", description: "Power", category: "bills", paycheck: null },
      { kind: "expense", recordId: 2, date: "2026-08-29", amount: "8.00", description: "Roof", category: "home repair", paycheck: null },
    ], availableUpcoming(), attention)));

    renderPage();

    const list = await screen.findByRole("list", { name: "Items needing attention" });
    expect(within(list).getByText("Bills")).toBeInTheDocument();
    expect(within(list).getByText("home repair")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Open Bills budget" })).toHaveAttribute("href", "/budgets");
    expect(within(list).getByRole("link", { name: "Open home repair budget" })).toHaveAttribute("href", "/budgets");
    expect(screen.getByText("Power").closest("li")).toHaveTextContent("· Bills");
    expect(screen.getByText("Roof").closest("li")).toHaveTextContent("· home repair");
  });

  it("shows the Spanish label for stored category keys and leaves custom categories as stored", async () => {
    await i18n.changeLanguage("es");
    const attention = availableAttention([], [
      { kind: "budget_attention", category: "bills", state: "over_limit", spentAmount: "110.00", limitAmount: "100.00" },
      { kind: "budget_attention", category: "home repair", state: "at_limit", spentAmount: "50.00", limitAmount: "50.00" },
    ]);
    homeApi.getHome.mockResolvedValue(response(home([
      { kind: "expense", recordId: 1, date: "2026-08-30", amount: "9.00", description: "Power", category: "entertainment", paycheck: null },
      { kind: "expense", recordId: 2, date: "2026-08-29", amount: "8.00", description: "Roof", category: "home repair", paycheck: null },
    ], availableUpcoming(), attention)));

    renderPage();

    const list = await screen.findByRole("list", { name: "Elementos que requieren atención" });
    expect(within(list).getByText("Servicios")).toBeInTheDocument();
    expect(within(list).queryByText("bills")).not.toBeInTheDocument();
    expect(within(list).getByText("home repair")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Abrir el presupuesto de Servicios" })).toHaveAttribute("href", "/budgets");
    expect(within(list).getByRole("link", { name: "Abrir el presupuesto de home repair" })).toHaveAttribute("href", "/budgets");
    expect(screen.getByText("Power").closest("li")).toHaveTextContent("· Entretenimiento");
    expect(screen.getByText("Roof").closest("li")).toHaveTextContent("· home repair");
    expect(screen.queryByText(/entertainment/)).not.toBeInTheDocument();
  });

  it("orders budget alerts with commitment reviews and applies the shared two-row cap", async () => {
    const attention = availableAttention(
      ["a", "b", "c"].map((id, index) => ({
        kind: "commitment_change_review", commitmentId: `c375a2a2-3f95-43b0-985e-a9360237b0${id}7`,
        commitmentName: `Commitment ${index + 1}`,
        reviews: [{ dimension: "amount", state: "proposed_change" }],
      })),
      [
        { kind: "budget_attention", category: "Pet supplies", state: "over_limit", spentAmount: "110.00", limitAmount: "100.00" },
        { kind: "budget_attention", category: "Food", state: "at_limit", spentAmount: "50.00", limitAmount: "50.00" },
      ],
    );
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming(), attention)));

    renderPage();

    const list = await screen.findByRole("list", { name: "Items needing attention" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("Pet supplies")).toBeInTheDocument();
    expect(within(list).getByText("Over limit: $110.00 spent of $100.00.")).toBeInTheDocument();
    expect(within(list).getByText("Commitment 1")).toBeInTheDocument();
    expect(within(list).queryByText("Commitment 2")).not.toBeInTheDocument();
    expect(within(list).queryByText("Groceries")).not.toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Open Pet supplies budget" })).toHaveAttribute("href", "/budgets");
    expect(screen.getByRole("link", { name: "See all 3 items to review" }))
      .toHaveAttribute("href", "/commitments#changes-review-heading");
  });

  it("shows trustworthy commitment reviews and a partial warning when budget attention is unavailable", async () => {
    const attention = {
      ...availableAttention([{
        kind: "commitment_change_review", commitmentId: "b375a2a2-3f95-43b0-985e-a9360237b0b7",
        commitmentName: "Gym plan", reviews: [{ dimension: "timing", state: "proposed_change" }],
      }]),
      kindsEvaluated: ["commitment_change_review"],
      budgetItems: null,
      familyAvailability: {
        commitment_change_review: { state: "available", reasonCode: null },
        budget_attention: { state: "unavailable", reasonCode: "source_unavailable" },
      },
    };
    expect(isHomeAttentionSection(attention, "2026-09-01")).toBe(true);
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming(), attention)));

    renderPage();

    expect(await screen.findByText("Gym plan")).toBeInTheDocument();
    expect(screen.getByText("We couldn’t check some items. The rest are shown.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /budget/i })).not.toBeInTheDocument();
  });

  it("shows budget attention when commitment evaluation fails and localizes its action in Spanish", async () => {
    await i18n.changeLanguage("es");
    const attention = {
      ...availableAttention(null, [{
        kind: "budget_attention", category: "Salud", state: "zero_limit_spending",
        spentAmount: "1.25", limitAmount: "0.00",
      }]),
      kindsEvaluated: ["budget_attention"],
      items: null,
      familyAvailability: {
        commitment_change_review: { state: "unavailable", reasonCode: "source_unavailable" },
        budget_attention: { state: "available", reasonCode: null },
      },
    };
    expect(isHomeAttentionSection(attention, "2026-09-01")).toBe(true);
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming(), attention)));

    renderPage();

    const list = await screen.findByRole("list", { name: "Elementos que requieren atención" });
    expect(within(list).getByText("Gastaste USD 1.25 con un límite en cero.")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Abrir el presupuesto de Salud" })).toHaveAttribute("href", "/budgets");
    expect(screen.getByText("No pudimos revisar algunos elementos. Se muestran los demás.")).toBeInTheDocument();
  });

  it("renders at most two server-ordered overlapping expectations with exact amounts and dates", async () => {
    const first = projection();
    const second = projection({
      paycheckProfileId: "c375a2a2-3f95-43b0-985e-a9360237b0b7",
      displayName: "Second paycheck",
      cadence: "monthly",
      anchorDate: "2026-09-10",
      earliestExpectedDate: "2026-09-09",
      latestExpectedDate: "2026-09-12",
      amount: { mode: "range", fixedAmount: null, minimumAmount: "1234.56", maximumAmount: "1234.57" },
    });
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming([first, second]))));
    renderPage();

    const list = await screen.findByRole("list", { name: "Expected paychecks" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAccessibleName(/Primary paycheck.*Expected amount: \$9,999,999,999,999,999\.99/);
    expect(items[0]).toHaveTextContent("Expected between Sep 11, 2026 and Sep 13, 2026");
    expect(items[0]).toHaveTextContent("Every two weeks");
    expect(items[0]).toHaveAccessibleName(/How often: Every two weeks/);
    expect(items[1]).toHaveAccessibleName(/Second paycheck.*Expected range: \$1,234\.56–\$1,234\.57/);
    expect(items[1]).toHaveTextContent("Expected between Sep 9, 2026 and Sep 12, 2026");
    expect(items[1]).toHaveTextContent("Monthly");
    expect(screen.getByRole("link", { name: "View paychecks" })).toHaveAttribute("href", "/paychecks");
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);
    expect(paychecksApi.getPaychecks).not.toHaveBeenCalled();

    const activity = screen.getByRole("region", { name: "Recent transactions" });
    expect(within(activity).queryByText("Primary paycheck")).not.toBeInTheDocument();
    const comingUp = screen.getByRole("region", { name: "Upcoming paychecks" });
    expect(comingUp.textContent).not.toMatch(/received|late|available|balance|safe to spend|(?<!not included in your )totals?/i);
    expect(comingUp.textContent).not.toMatch(/\+\$/);
  });

  it("shows only one-day wording and treats more than two records as malformed", async () => {
    const oneDay = projection({
      earliestExpectedDate: "2026-09-12", anchorDate: "2026-09-12", latestExpectedDate: "2026-09-12",
    });
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming([oneDay]))));
    const view = renderPage();
    const list = await screen.findByRole("list", { name: "Expected paychecks" });
    expect(within(list).getByText("Expected Sep 12, 2026")).toBeInTheDocument();
    expect(within(list).queryByText(/Expected window/)).not.toBeInTheDocument();

    view.unmount();
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming([oneDay, oneDay, oneDay]))));
    renderPage();
    expect(await screen.findByText("We couldn’t check the expected paychecks, so they’re hidden.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Expected paychecks" })).not.toBeInTheDocument();
  });

  it("keeps Recent Activity usable when Upcoming is unavailable or malformed", async () => {
    homeApi.getHome.mockResolvedValue(response(home([
      { kind: "expense", recordId: 10, date: "2026-09-01", amount: "12.00", description: "Still visible", category: "food", paycheck: null },
    ], { availability: { state: "unavailable", reasonCode: "source_unavailable" }, horizon: { from: "2026-09-01", through: "2026-09-14" }, items: null })));
    const view = renderPage();
    expect(await screen.findByText("Still visible")).toBeInTheDocument();
    expect(screen.getByText("Upcoming paychecks aren’t available right now.")).toBeInTheDocument();

    view.unmount();
    homeApi.getHome.mockResolvedValue(response(home([
      { kind: "expense", recordId: 11, date: "2026-09-01", amount: "13.00", description: "Still visible when malformed", category: "food", paycheck: null },
    ], availableUpcoming([projection({ amount: { mode: "fixed", fixedAmount: "1.0", minimumAmount: null, maximumAmount: null } })]))));
    renderPage();
    expect(await screen.findByText("Still visible when malformed")).toBeInTheDocument();
    expect(screen.getByText("We couldn’t check the expected paychecks, so they’re hidden.")).toBeInTheDocument();
  });

  it("keeps valid Home sections available when the attention envelope is from an older backend", async () => {
    homeApi.getHome.mockResolvedValue(response(home([
      { kind: "expense", recordId: 12, date: "2026-09-01", amount: "13.00", description: "Activity survives version skew", category: "food", paycheck: null },
    ], availableUpcoming([projection()]), {
      availability: { state: "available", reasonCode: null },
      kindsEvaluated: [],
      items: [],
    })));

    renderPage();

    expect(await screen.findByText("Activity survives version skew")).toBeInTheDocument();
    expect(screen.getByText("We couldn’t check these items, so they’re hidden.")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Expected paychecks" })).toBeInTheDocument();
    expect(screen.getByText("Primary paycheck")).toBeInTheDocument();
  });

  it("localizes expected money, dates, section labels, and accessible rows in Spanish", async () => {
    await i18n.changeLanguage("es");
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming([projection({
      earliestExpectedDate: "2026-09-12", anchorDate: "2026-09-12", latestExpectedDate: "2026-09-12",
    })]))));
    renderPage();
    const list = await screen.findByRole("list", { name: "Pagos de nómina esperados" });
    expect(screen.getByRole("heading", { name: "Próximos pagos de nómina" })).toBeInTheDocument();
    expect(within(list).getByText("USD 9,999,999,999,999,999.99")).toBeInTheDocument();
    expect(within(list).getByText("Esperado para el 12 sep 2026")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver pagos de nómina" })).toHaveAttribute("href", "/paychecks");
    expect(within(list).getByRole("listitem")).toHaveAccessibleName(/Primary paycheck.*Monto esperado/);
  });

  it("renders separate loading and whole-Home failure states without fabricated expectations", async () => {
    let resolveHome;
    homeApi.getHome.mockReturnValue(new Promise((resolve) => { resolveHome = resolve; }));
    const view = renderPage();
    expect(screen.getByText("Loading expected paychecks…")).toBeInTheDocument();
    expect(screen.getByText("Loading attention items…")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Expected paychecks" })).not.toBeInTheDocument();
    resolveHome(response(home()));
    await screen.findByText("No upcoming paychecks to show.");
    view.unmount();
    homeApi.getHome.mockRejectedValue(new Error("offline"));
    renderPage();
    expect(await screen.findByText("Upcoming paychecks aren’t available because Home couldn’t load.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Expected paychecks" })).not.toBeInTheDocument();
  });

  it("blocks the other capture while one is open and performs a Home refresh after success", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(screen.getByRole("button", { name: "Add deposit" })).toBeDisabled();
    await user.type(screen.getByLabelText("Description"), "Lunch");
    await user.type(screen.getByLabelText("Amount"), "12.50");
    await user.type(screen.getByLabelText("Date"), "2026-09-01");
    await user.selectOptions(screen.getByLabelText("Category"), "food");
    await user.click(screen.getByRole("button", { name: "Save expense" }));
    await screen.findByText("Expense saved.");
    expect(expensesApi.create).toHaveBeenCalledWith({ description: "lunch", amount: "12.50", date: "2026-09-01", category: "food" });
    expect(homeApi.getHome).toHaveBeenCalledTimes(2);
  });

  it("restores focus to the Home capture action after cancel", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = screen.getByRole("button", { name: "Add expense" });
    await user.click(opener);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("records only a source marker for an unknown write and sends recovery to Activity", async () => {
    const user = userEvent.setup();
    expensesApi.create.mockRejectedValue(new Error("network outcome unknown"));
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    await user.type(screen.getByLabelText("Description"), "Lunch");
    await user.type(screen.getByLabelText("Amount"), "12.50");
    await user.type(screen.getByLabelText("Date"), "2026-09-01");
    await user.selectOptions(screen.getByLabelText("Category"), "food");
    await user.click(screen.getByRole("button", { name: "Save expense" }));
    expect(await screen.findByRole("link", { name: "Open Transactions to check" })).toHaveAttribute("href", "/transactions");
    expect(sessionStorage.getItem("ordo-home-uncertain-write:owner%40example.test")).toBe("expense");
    expect(sessionStorage.length).toBe(1);
    expect(screen.getByRole("button", { name: "Add deposit" })).toBeDisabled();
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("link", { name: "Open Transactions to check" })).toHaveFocus());
  });

  it("keeps a create 404 on the unknown path: marker recorded and no missing wording", async () => {
    const user = userEvent.setup();
    expensesApi.create.mockRejectedValue({ response: { status: 404 } });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    await user.type(screen.getByLabelText("Description"), "Lunch");
    await user.type(screen.getByLabelText("Amount"), "12.50");
    await user.type(screen.getByLabelText("Date"), "2026-09-01");
    await user.selectOptions(screen.getByLabelText("Category"), "food");
    await user.click(screen.getByRole("button", { name: "Save expense" }));
    expect(await screen.findByRole("link", { name: "Open Transactions to check" })).toHaveAttribute("href", "/transactions");
    expect(sessionStorage.getItem("ordo-home-uncertain-write:owner%40example.test")).toBe("expense");
    expect(screen.queryByText(/no longer available/)).not.toBeInTheDocument();
  });

  it("keeps an unknown Cash In marker through a successful Home read and focuses the Activity handoff", async () => {
    const user = userEvent.setup();
    homeApi.getHome.mockRejectedValueOnce(new Error("Home unavailable")).mockResolvedValue(response(home()));
    inflowsApi.create.mockRejectedValue(new Error("network outcome unknown"));
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add deposit" }));
    const cashForm = screen.getByRole("form", { name: "Add deposit" });
    await user.type(within(cashForm).getByLabelText("Description"), "Refund");
    await user.type(within(cashForm).getByLabelText("Amount"), "3.45");
    fireEvent.change(within(cashForm).getByLabelText("Date"), { target: { value: "2026-09-01" } });
    await user.click(within(cashForm).getByRole("button", { name: "Add deposit" }));

    const handoff = await screen.findByRole("link", { name: "Open Transactions to check" });
    await waitFor(() => expect(handoff).toHaveFocus());
    expect(inflowsApi.create).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem("ordo-home-uncertain-write:owner%40example.test")).toBe("account_inflow");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(homeApi.getHome).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("link", { name: "Open Transactions to check" })).toBeInTheDocument();
    expect(sessionStorage.getItem("ordo-home-uncertain-write:owner%40example.test")).toBe("account_inflow");
    expect(screen.getByRole("button", { name: "Add expense" })).toBeDisabled();
  });

  it("does not create a marker for client-side validation", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    await user.click(screen.getByRole("button", { name: "Save expense" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Complete the required expense fields.");
    expect(expensesApi.create).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it("keeps a confirmed write gated when the Home refresh fails", async () => {
    const user = userEvent.setup();
    homeApi.getHome.mockResolvedValueOnce(response(home())).mockRejectedValueOnce(new Error("offline"));
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add deposit" }));
    const cashForm = screen.getByRole("form", { name: "Add deposit" });
    await user.type(within(cashForm).getByLabelText("Description"), "Refund");
    await user.type(within(cashForm).getByLabelText("Amount"), "3.45");
    fireEvent.change(within(cashForm).getByLabelText("Date"), { target: { value: "2026-09-01" } });
    await user.click(within(cashForm).getByRole("button", { name: "Add deposit" }));
    expect(await screen.findByText(/Deposit saved\. Home didn’t update/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add expense" })).toBeDisabled();
    expect(sessionStorage.length).toBe(0);
  });

  it("has one h1, no intro or Capture heading, and a labelled Capture region", async () => {
    renderPage();
    await screen.findByText("Cash deposit");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Home"]);
    expect(screen.queryByRole("heading", { name: "Add a transaction" })).not.toBeInTheDocument();
    expect(screen.queryByText("Keep today’s money activity current.")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Add a transaction" })).toBeInTheDocument();
  });

  it("exposes a single Add disclosure that toggles the expense-first options group", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = screen.getByRole("button", { name: "Add" });
    const group = document.getElementById("home-add-options");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "home-add-options");
    expect(group).toHaveAttribute("data-collapsed", "true");
    const labels = within(group).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["Add expense", "Add deposit"]);
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(group).not.toHaveAttribute("data-collapsed");
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(group).toHaveAttribute("data-collapsed", "true");
  });

  it("forces the Add group open while a capture is active and announces the lock once", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = screen.getByRole("button", { name: "Add" });
    await user.click(toggle);
    await user.click(toggle);
    const opener = screen.getByRole("button", { name: "Add deposit" });
    await user.click(toggle);
    await user.click(opener);
    expect(toggle).toHaveAttribute("aria-disabled", "true");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleDescription("Finish or cancel what you’re adding first.");
    expect(screen.getAllByText("Finish or cancel what you’re adding first.").filter((n) => n.classList.contains("sr-only"))).toHaveLength(1);
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("home-add-options")).not.toHaveAttribute("data-collapsed");
    const form = screen.getByRole("form", { name: "Add deposit" });
    await user.click(within(form).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(document.getElementById("home-add-options")).not.toHaveAttribute("data-collapsed");
  });

  it("shows only the value in Coming Up amounts and one compact meta line per row", async () => {
    const second = projection({
      paycheckProfileId: "c375a2a2-3f95-43b0-985e-a9360237b0b7", displayName: "Second paycheck", cadence: "monthly",
      anchorDate: "2026-09-10", earliestExpectedDate: "2026-09-09", latestExpectedDate: "2026-09-12",
      amount: { mode: "range", fixedAmount: null, minimumAmount: "1234.56", maximumAmount: "1234.57" },
    });
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming([projection(), second]))));
    renderPage();
    const list = await screen.findByRole("list", { name: "Expected paychecks" });
    const items = within(list).getAllByRole("listitem");
    for (const item of items) expect(item.querySelectorAll(".ui-list-row__meta")).toHaveLength(1);
    expect(items[0].querySelector(".ui-list-row__amount")).toHaveTextContent(/^\$9,999,999,999,999,999\.99$/);
    expect(items[1].querySelector(".ui-list-row__amount")).toHaveTextContent(/^\$1,234\.56–\$1,234\.57$/);
    expect(items[0].querySelector(".ui-list-row__meta")).toHaveTextContent("Every two weeks · Expected between Sep 11, 2026 and Sep 13, 2026");
    expect(list).not.toHaveTextContent("+");
  });

  it("localizes the Add entry and Capture region in Spanish", async () => {
    await i18n.changeLanguage("es");
    homeApi.getHome.mockResolvedValue(response(home([], availableUpcoming([projection()]))));
    renderPage();
    expect(screen.getByRole("button", { name: "Agregar" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Agregar un movimiento" })).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "Pagos de nómina esperados" });
    expect(list).toHaveTextContent("Cada dos semanas");
  });

  it("renders the recovery heading as a level-2 heading", async () => {
    const user = userEvent.setup();
    expensesApi.create.mockRejectedValue(new Error("network outcome unknown"));
    renderPage();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    await user.type(screen.getByLabelText("Description"), "Lunch");
    await user.type(screen.getByLabelText("Amount"), "12.50");
    await user.type(screen.getByLabelText("Date"), "2026-09-01");
    await user.selectOptions(screen.getByLabelText("Category"), "food");
    await user.click(screen.getByRole("button", { name: "Save expense" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Check the complete list of transactions" })).toBeInTheDocument();
  });
});

describe("linking a paycheck deposit from Home", () => {
  const profile = makePaycheck({ receiptSlots: [
    { relation: "current", anchor: "2026-09-02", earliestExpectedDate: "2026-09-01", latestExpectedDate: "2026-09-03" },
    { relation: "previous", anchor: "2026-08-19", earliestExpectedDate: "2026-08-18", latestExpectedDate: "2026-08-20" },
  ] });
  const dueItem = pcItem({ paycheckProfileId: profile.id, displayName: "Acme Payroll" });
  const homeWith = (items) => response(withPaycheck(pcSection(items)));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 2, 12) });
    homeApi.getHome.mockResolvedValue(homeWith([dueItem]));
    paychecksApi.getCandidates.mockResolvedValue(response(makeCandidateResponse({ candidates: [], dismissedCandidates: [] })));
    paychecksApi.getPaychecks.mockResolvedValue(response(makePaychecksResponse({ paychecks: [profile] })));
    paychecksApi.recordReceipt.mockResolvedValue(response({ paycheck: profile, alreadyRecorded: false }));
    inflowsApi.getAll.mockResolvedValue(response([]));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("reads no paycheck data until Link is used, then opens the form inline", async () => {
    const user = userEvent.setup();
    renderPage();
    const link = await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" });
    expect(paychecksApi.getPaychecks).not.toHaveBeenCalled();
    await user.click(link);
    const form = await screen.findByRole("region", { name: "Deposit to link to Acme Payroll" });
    expect(link).toHaveAttribute("aria-expanded", "true");
    expect(within(form).getByLabelText("Date")).toHaveValue("2026-09-02");
    const capture = Array.from(document.querySelectorAll("#home-add-options button"));
    expect(capture).toHaveLength(2);
    capture.forEach((button) => expect(button).toBeDisabled());
  });

  it("moves focus into the link area when Link opens", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const area = await screen.findByRole("group", { name: "Link a deposit to Acme Payroll" });
    await vi.waitFor(() => expect(area).toContainElement(document.activeElement));
  });

  it("disables Link while an expense is being added", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" });
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(screen.getByRole("button", { name: "Link a deposit to Acme Payroll" })).toBeDisabled();
  });

  it("links the deposit, refreshes Home and keeps a status message when the section empties", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const form = await screen.findByRole("region", { name: "Deposit to link to Acme Payroll" });
    homeApi.getHome.mockResolvedValue(homeWith([]));
    await user.click(within(form).getByRole("button", { name: "Add deposit" }));
    const status = await screen.findByText("Deposit linked.");
    expect(paychecksApi.recordReceipt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Link a deposit to Acme Payroll" })).toBeNull();
    expect(screen.queryByRole("region", { name: /Deposit to link/ })).toBeNull();
    await vi.waitFor(() => expect(status.parentElement).toHaveFocus());
  });

  it("cancels back to the row's Link button and refreshes Home", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" }));
    const form = await screen.findByRole("region", { name: "Deposit to link to Acme Payroll" });
    const reads = homeApi.getHome.mock.calls.length;
    await user.click(within(form).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(homeApi.getHome.mock.calls.length).toBe(reads + 1));
    const link = await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" });
    expect(link).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(() => expect(link).toHaveFocus());
  });

  it("does not refresh Home while the form is open", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Link a deposit to Acme Payroll" }));
    await screen.findByRole("region", { name: "Deposit to link to Acme Payroll" });
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);
  });

  it("uses Spanish labels", async () => {
    await i18n.changeLanguage("es");
    renderPage();
    expect(await screen.findByRole("button", { name: "Vincular un depósito a Acme Payroll" })).toHaveTextContent("Vincular");
  });
});

describe("recording a due recurring expense from Home", () => {
  const due = (overrides = {}) => ({
    kind: "commitment_due", commitmentId: "c375a2a2-3f95-43b0-985e-a9360237b0b7", commitmentName: "Rent",
    cadence: "monthly", slotAnchor: "2026-09-01", windowStart: "2026-09-01", windowEnd: "2026-09-03", isLate: false,
    prefillDate: "2026-09-01", prefillDescription: "rent payment", prefillCategory: "bills",
    expectedAmount: "1200.00", expectedMinimumAmount: null, expectedMaximumAmount: null,
    ...overrides,
  });
  const dueSection = (items, state = "available") => ({
    availability: { state, reasonCode: state === "available" ? null : "source_unavailable" },
    evaluatedOn: "2026-09-01", items: state === "available" ? items : null,
  });
  const homeWithDue = (commitmentDueAttention, extra = {}) =>
    response({ ...home([], availableUpcoming(), availableAttention()), commitmentDueAttention, ...extra });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 1, 12) });
    homeApi.getHome.mockReset();
    homeApi.getHome.mockResolvedValueOnce(homeWithDue(dueSection([due()])))
      .mockResolvedValue(homeWithDue(dueSection([])));
    expensesApi.create.mockReset();
    expensesApi.create.mockResolvedValue({ data: {} });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("orders paycheck, due, then review rows for at most seven rows", async () => {
    const pay = ["a", "b", "c"].map((letter, index) => pcItem({
      paycheckProfileId: `${letter}375a2a2-3f95-43b0-985e-a9360237b0b7`, displayName: `Pay ${index}`,
    }));
    const reviews = ["1", "2", "3"].map((digit) => ({
      kind: "commitment_change_review", commitmentId: `0000000${digit}-3f95-43b0-985e-a9360237b0b7`,
      commitmentName: `Review ${digit}`, reviews: [{ dimension: "amount", state: "proposed_change" }],
    }));
    homeApi.getHome.mockReset();
    homeApi.getHome.mockResolvedValue(response({
      ...home([], availableUpcoming(), availableAttention(reviews)),
      paycheckAttention: pcSection(pay),
      commitmentDueAttention: dueSection([due(), due({ commitmentId: "d375a2a2-3f95-43b0-985e-a9360237b0b7", commitmentName: "Phone", isLate: true, windowEnd: "2026-08-31", windowStart: "2026-08-28", slotAnchor: "2026-08-28" })]),
    }));
    renderPage();
    const list = await screen.findByRole("list", { name: "Items needing attention" });
    const titles = within(list).getAllByRole("listitem").map((row) => row.textContent);
    expect(titles).toHaveLength(7);
    expect(titles[0]).toContain("Pay 0");
    expect(titles[3]).toContain("Rent");
    expect(titles[4]).toContain("Phone");
    expect(titles[4]).toContain("Late");
    expect(titles[5]).toContain("Review 1");
  });

  it("opens a prefilled form, saves an ordinary expense and refreshes only after it closes", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Record Rent payment" }));
    const area = await screen.findByRole("group", { name: "Record Rent payment" });
    expect(within(area).getByLabelText("Description")).toHaveValue("rent payment");
    expect(within(area).getByLabelText("Amount")).toHaveValue("1200.00");
    expect(within(area).getByLabelText("Date")).toHaveValue("2026-09-01");
    expect(within(area).getByLabelText("Category")).toHaveValue("bills");
    Array.from(document.querySelectorAll("#home-add-options button")).forEach((button) => expect(button).toBeDisabled());
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);

    await user.click(within(area).getByRole("button", { name: "Save expense" }));

    await screen.findByText("Payment recorded.");
    expect(expensesApi.create).toHaveBeenCalledWith({ description: "rent payment", amount: "1200.00", date: "2026-09-01", category: "bills" });
    expect(homeApi.getHome).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Record Rent payment" })).not.toBeInTheDocument();
  });

  it("leaves a range amount blank and shows the range and an edit note", async () => {
    homeApi.getHome.mockReset();
    homeApi.getHome.mockResolvedValue(homeWithDue(dueSection([due({
      prefillCategory: "Utilities", expectedAmount: null, expectedMinimumAmount: "20.00", expectedMaximumAmount: "30.50",
    })])));
    const user = userEvent.setup();
    renderPage();
    const button = await screen.findByRole("button", { name: "Record Rent payment" });
    expect(button).toHaveTextContent("Record payment");
    await user.click(button);
    const area = await screen.findByRole("group", { name: "Record Rent payment" });
    expect(within(area).getByLabelText("Amount")).toHaveValue("");
    expect(within(area).getByText(/Expected range: \$20\.00–\$30\.50/)).toBeInTheDocument();
    expect(within(area).getByLabelText("Category")).toHaveValue("other");
    expect(within(area).queryByText(/may stay in Needs your attention/)).not.toBeInTheDocument();
    await user.type(within(area).getByLabelText("Description"), " extra");
    expect(within(area).getByText(/may stay in Needs your attention/)).toBeInTheDocument();
    await user.click(within(area).getByRole("button", { name: "Save expense" }));
    expect(expensesApi.create).not.toHaveBeenCalled();
  });

  it("keeps Confirm disabled after an unknown outcome until Home re-reads", async () => {
    expensesApi.create.mockRejectedValue(new Error("network"));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Record Rent payment" }));
    const area = await screen.findByRole("group", { name: "Record Rent payment" });
    await user.click(within(area).getByRole("button", { name: "Save expense" }));
    await screen.findByText(/couldn’t confirm whether the payment was saved/);
    expect(screen.getByRole("button", { name: "Record Rent payment" })).toBeDisabled();
    expect(homeApi.getHome).toHaveBeenCalledTimes(1);
    expect(expensesApi.create).toHaveBeenCalledTimes(1);
  });

  it("treats a malformed due section as partial and keeps other rows", async () => {
    homeApi.getHome.mockReset();
    homeApi.getHome.mockResolvedValue(homeWithDue(dueSection([due({ prefillDate: "2026-09-02" })])));
    renderPage();
    expect(await screen.findByText("We couldn’t check some items. The rest are shown.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record Rent payment" })).not.toBeInTheDocument();
  });

  describe("linking a transaction to a due recurring expense", () => {
    const candidates = { data: { candidates: [{ expenseId: 11, date: "2026-09-02", amount: "1200.00", description: "Landlord",
      category: "bills", source: "manual", daysFromAnchor: 1, isAmountExpected: true }] } };
    beforeEach(() => {
      commitmentsApi.getPaymentCandidates.mockReset().mockResolvedValue(candidates);
      commitmentsApi.linkPayment.mockReset().mockResolvedValue({ data: { alreadyLinked: false } });
      commitmentsApi.unlinkPayment.mockReset().mockResolvedValue({});
      commitmentsApi.getCommitments.mockReset();
    });
    const open = async (user) => {
      await user.click(await screen.findByRole("button", { name: "Link a transaction to Rent" }));
      return screen.findByRole("group", { name: "Link a transaction to Rent" });
    };

    it("opens in place, reads candidates only then, and guards other tasks", async () => {
      const user = userEvent.setup();
      renderPage();
      const button = await screen.findByRole("button", { name: "Link a transaction to Rent" });
      expect(commitmentsApi.getPaymentCandidates).not.toHaveBeenCalled();
      const area = await open(user);
      expect(button).toHaveAttribute("aria-expanded", "true");
      expect(await within(area).findByRole("radio", { name: /Landlord/ })).toBeInTheDocument();
      expect(button).toBeDisabled();
      expect(screen.getByRole("button", { name: "Record Rent payment" })).toBeDisabled();
      Array.from(document.querySelectorAll("#home-add-options button")).forEach((b) => expect(b).toBeDisabled());
    });

    it("disables Link while another task is open", async () => {
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole("button", { name: "Record Rent payment" }));
      expect(screen.getByRole("button", { name: "Link a transaction to Rent" })).toBeDisabled();
    });

    it("links, refreshes Home, removes the row and shows a focused Linked notice", async () => {
      const user = userEvent.setup();
      renderPage();
      const area = await open(user);
      await user.click(await within(area).findByRole("radio", { name: /Landlord/ }));
      await user.click(within(area).getByRole("button", { name: "Link transaction" }));
      expect(commitmentsApi.linkPayment).toHaveBeenCalledWith("c375a2a2-3f95-43b0-985e-a9360237b0b7", { expenseId: 11, slotAnchor: "2026-09-01" });
      const notice = (await screen.findByText("Linked.")).closest("div[role=status]");
      await waitFor(() => expect(notice).toHaveFocus());
      expect(homeApi.getHome).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("button", { name: "Link a transaction to Rent" })).toBeNull();
    });

    it("Undo removes the link, refreshes Home and shows Link removed", async () => {
      const user = userEvent.setup();
      renderPage();
      const area = await open(user);
      await user.click(await within(area).findByRole("radio", { name: /Landlord/ }));
      await user.click(within(area).getByRole("button", { name: "Link transaction" }));
      await user.click(await screen.findByRole("button", { name: "Undo link to Rent" }));
      expect(commitmentsApi.unlinkPayment).toHaveBeenCalledWith("c375a2a2-3f95-43b0-985e-a9360237b0b7", 11);
      expect(await screen.findByText("Link removed.")).toBeInTheDocument();
      expect(homeApi.getHome).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole("button", { name: /Undo link/ })).toBeNull();
    });

    it("keeps Undo and shows an error when removing fails", async () => {
      commitmentsApi.unlinkPayment.mockRejectedValue(new Error("network"));
      const user = userEvent.setup();
      renderPage();
      const area = await open(user);
      await user.click(await within(area).findByRole("radio", { name: /Landlord/ }));
      await user.click(within(area).getByRole("button", { name: "Link transaction" }));
      await user.click(await screen.findByRole("button", { name: "Undo link to Rent" }));
      expect(await screen.findByText(/couldn’t complete that/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Undo link to Rent" })).toBeEnabled();
      expect(homeApi.getHome).toHaveBeenCalledTimes(2);
    });

    it("shows a stale error, then Close refreshes Home", async () => {
      commitmentsApi.linkPayment.mockRejectedValue(Object.assign(new Error("x"), { response: { status: 409, data: { code: "payment_slot_unavailable" } } }));
      const user = userEvent.setup();
      renderPage();
      const area = await open(user);
      await user.click(await within(area).findByRole("radio", { name: /Landlord/ }));
      await user.click(within(area).getByRole("button", { name: "Link transaction" }));
      expect(await screen.findByText(/no longer due/)).toBeInTheDocument();
      await user.click(within(area).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(homeApi.getHome).toHaveBeenCalledTimes(2));
    });

    // Link Landlord (11) and get no answer back.
    const linkUnclear = async (user) => {
      const area = await open(user);
      await user.click(await within(area).findByRole("radio", { name: /Landlord/ }));
      commitmentsApi.linkPayment.mockRejectedValueOnce(new Error("network"));
      await user.click(within(area).getByRole("button", { name: "Link transaction" }));
      await screen.findByText(/couldn’t confirm whether the link was saved/);
      return area;
    };
    const expectLinkedWithUndo = async () => {
      const notice = (await screen.findByText("Linked.")).closest("div[role=status]");
      await waitFor(() => expect(notice).toHaveFocus());
      expect(homeApi.getHome).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("group", { name: "Link a transaction to Rent" })).toBeNull();
      return notice;
    };

    it("keeps the picker on an unknown outcome and does not refresh Home", async () => {
      const user = userEvent.setup();
      renderPage();
      const area = await linkUnclear(user);
      expect(within(area).getByRole("button", { name: "Try again" })).toBeEnabled();
      expect(within(area).getByRole("button", { name: "Check again" })).toBeEnabled();
      expect(within(area).getByRole("button", { name: "Cancel" })).toBeEnabled();
      expect(within(area).queryByRole("button", { name: "Link transaction" })).toBeNull();
      expect(homeApi.getHome).toHaveBeenCalledTimes(1);
    });

    it("Try again after an unknown outcome shows a focused Linked notice with working Undo", async () => {
      const user = userEvent.setup();
      renderPage();
      const area = await linkUnclear(user);
      commitmentsApi.linkPayment.mockResolvedValueOnce({ data: { commitmentId: "c375a2a2-3f95-43b0-985e-a9360237b0b7",
        expenseId: 11, slotAnchor: "2026-09-01", alreadyLinked: true } });
      await user.click(within(area).getByRole("button", { name: "Try again" }));
      expect(commitmentsApi.linkPayment).toHaveBeenLastCalledWith("c375a2a2-3f95-43b0-985e-a9360237b0b7", { expenseId: 11, slotAnchor: "2026-09-01" });
      await expectLinkedWithUndo();
      await user.click(screen.getByRole("button", { name: "Undo link to Rent" }));
      expect(commitmentsApi.unlinkPayment).toHaveBeenCalledWith("c375a2a2-3f95-43b0-985e-a9360237b0b7", 11);
      expect(await screen.findByText("Link removed.")).toBeInTheDocument();
      expect(homeApi.getHome).toHaveBeenCalledTimes(3);
    });

    it("Check again finds the saved link and shows a focused Linked notice with working Undo", async () => {
      const user = userEvent.setup();
      renderPage();
      const area = await linkUnclear(user);
      commitmentsApi.getCommitments.mockResolvedValueOnce({ data: [{ id: "c375a2a2-3f95-43b0-985e-a9360237b0b7", name: "Rent",
        payments: [{ expenseId: 11, date: "2026-09-02", amount: "1200.00", description: "Landlord", category: "bills",
          source: "manual", slotAnchor: "2026-09-01" }] }] });
      await user.click(within(area).getByRole("button", { name: "Check again" }));
      await expectLinkedWithUndo();
      expect(commitmentsApi.linkPayment).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole("button", { name: "Undo link to Rent" }));
      expect(commitmentsApi.unlinkPayment).toHaveBeenCalledWith("c375a2a2-3f95-43b0-985e-a9360237b0b7", 11);
      expect(await screen.findByText("Link removed.")).toBeInTheDocument();
    });

    it("renders the Link action and notice in Spanish", async () => {
      await i18n.changeLanguage("es");
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole("button", { name: "Vincular una transacción a Rent" }));
      await user.click(await screen.findByRole("radio", { name: /Landlord/ }));
      await user.click(screen.getByRole("button", { name: "Vincular transacción" }));
      expect(await screen.findByText("Vinculado.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Deshacer el vínculo con Rent" })).toBeInTheDocument();
    });
  });
});
