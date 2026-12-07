import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TransactionsPage from "../transactions/pages/TransactionsPage";
import { useExpenses } from "../expenses/hooks/useExpenses";
import { useInflows } from "../inflows/hooks/useInflows";
import { useImportPreview } from "../importPreview/hooks/useImportPreview";
import { useActivityTimeline } from "./hooks/useActivityTimeline";
import { clearSession, establishSession } from "../../shared/auth/session";
import i18n from "../../shared/localization/i18n";
import { chooseRowAction, timelineFrom } from "../../test/rowActions";

vi.mock("../expenses/hooks/useExpenses", () => ({ useExpenses: vi.fn() }));
vi.mock("../inflows/hooks/useInflows", () => ({ useInflows: vi.fn() }));
vi.mock("../importPreview/hooks/useImportPreview", () => ({ useImportPreview: vi.fn() }));
vi.mock("./hooks/useActivityTimeline", () => ({ useActivityTimeline: vi.fn() }));

const idleTimeline = {
  items: [], hasMore: false, loading: false, error: false, refreshFailed: false, malformed: false,
  loadingMore: false, loadMoreFailed: false, loadMore: vi.fn(), refresh: vi.fn().mockResolvedValue({ stale: false }),
};
const idleImport = {
  preview: null, sourceType: "", loading: false, processing: false, error: "", confirming: false,
  confirmation: null, confirmationIssue: null, selectedCount: 0, selectSource: vi.fn(), upload: vi.fn(),
  cancel: vi.fn(), updateRow: vi.fn(), confirm: vi.fn(), clearForReupload: vi.fn(),
};
const lunch = { id: 42, description: "Lunch", category: "food", amount: "5.00", date: "2026-09-01" };
const oddAmount = { id: 43, description: "Odd", category: "bills", amount: "-5.00", date: "2026-09-02" };
const transfer = { id: 1, description: "Transfer from Savings", amount: 24.15, date: "2026-09-01" };
const unsafeTransfer = { id: 2, description: "Large transfer", amount: 2 ** 46, date: "2026-09-02" };
let expenses;
let cash;
let confirmSpy = null;

const failedTimeline = () => useActivityTimeline.mockImplementation(() => ({ ...idleTimeline, error: true }));

function renderPage() {
  return render(<I18nextProvider i18n={i18n}><TransactionsPage /></I18nextProvider>);
}
function mockLists(overrides = {}) {
  expenses = { expenses: [], loading: false, error: null, refresh: vi.fn().mockResolvedValue(undefined),
    addExpense: vi.fn().mockResolvedValue({ refreshFailed: false }), updateExpense: vi.fn(),
    deleteExpense: vi.fn().mockResolvedValue({ refreshFailed: false }), ...overrides.expenses };
  cash = { inflows: [], loading: false, error: null, refresh: vi.fn().mockResolvedValue({ stale: false }),
    createInflow: vi.fn().mockResolvedValue({ refreshFailed: false }), updateInflow: vi.fn(),
    deleteInflow: vi.fn().mockResolvedValue({ refreshFailed: false }), ...overrides.cash };
  useExpenses.mockImplementation(() => expenses);
  useInflows.mockImplementation(() => cash);
}
async function fillExpense(user, task, amount = "12.50") {
  await user.type(within(task).getByLabelText("Descripción"), "Synthetic meal");
  await user.type(within(task).getByLabelText("Monto"), amount);
  fireEvent.change(within(task).getByLabelText("Fecha"), { target: { value: "2026-09-01" } });
  await user.selectOptions(within(task).getByLabelText("Categoría"), "food");
}

beforeEach(async () => {
  sessionStorage.clear();
  establishSession("token", "owner@example.test");
  useActivityTimeline.mockImplementation(() => ({ ...idleTimeline, items: timelineFrom(expenses.expenses, cash.inflows) }));
  useImportPreview.mockReturnValue({ ...idleImport });
  mockLists();
  await i18n.changeLanguage("es");
});
afterEach(async () => {
  await i18n.changeLanguage("en");
  clearSession();
  sessionStorage.clear();
  confirmSpy?.mockRestore();
  confirmSpy = null;
});

describe("Activity spending in Spanish", () => {
  it("renders the page header, actions, and section headings in Spanish", () => {
    renderPage();

    expect(screen.getByRole("heading", { level: 1, name: "Movimientos" })).toBeInTheDocument();
    expect(screen.queryByText("Revisa los gastos registrados y el dinero que entra.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agregar gasto" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agregar depósito" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importar estado de cuenta" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Gastos" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actualizar" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Actualizar gastos" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actualizar depósitos" })).not.toBeInTheDocument();
    expect(screen.getByText("Todavía no hay movimientos. Agrega un gasto o un depósito para empezar.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add expense" })).not.toBeInTheDocument();
    expect(screen.queryByText("No expenses yet.")).not.toBeInTheDocument();
  });

  it("renders the timeline filter controls in Spanish", async () => {
    const user = userEvent.setup();
    renderPage();

    expect(screen.getByLabelText("Buscar movimientos")).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Filtros" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("Tipo", { selector: "select" })).not.toBeVisible();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const period = screen.getByRole("group", { name: "Periodo" });
    expect(within(period).getAllByRole("button").map((button) => button.textContent)).toEqual(
      ["Todo", "Últimos 7 días", "Últimos 30 días", "Este mes", "Personalizado"]);
    expect(screen.getByLabelText("Tipo")).toBeVisible();
    await user.click(within(period).getByRole("button", { name: "Personalizado" }));
    expect(screen.getByLabelText("Desde")).toBeVisible();
    expect(screen.getByLabelText("Hasta")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "2026-09-01" } });
    expect(await screen.findByRole("button", { name: "Quitar filtro: Desde 2026-09-01" })).toBeVisible();
  });

  it("renders the timeline-failure expense table with the row menu and review state in Spanish", async () => {
    const user = userEvent.setup();
    failedTimeline();
    mockLists({ expenses: { expenses: [lunch, oddAmount] } });
    renderPage();

    const table = screen.getByRole("region", { name: "Tabla de gastos" });
    for (const name of ["Descripción", "Monto (USD)", "Fecha", "Categoría", "Acciones"]) {
      expect(within(table).getByRole("columnheader", { name })).toBeInTheDocument();
    }
    expect(within(table).getByRole("cell", { name: "5.00" })).toBeInTheDocument();
    expect(within(table).getByText("01/09/2026")).toBeInTheDocument();
    expect(within(table).getByText("Supermercado")).toBeInTheDocument();
    expect(within(table).getByText("Servicios")).toBeInTheDocument();
    expect(within(table).queryByText("Groceries")).not.toBeInTheDocument();
    expect(within(table).queryByText("Bills")).not.toBeInTheDocument();
    expect(within(table).getByText("Monto exacto no disponible")).toBeInTheDocument();
    await user.click(within(table).getByRole("button", { name: /^Acciones del gasto Lunch, 01\/09\/2026 \(número 42\)$/ }));
    expect(within(table).getByRole("button", { name: "Editar gasto Lunch, 01/09/2026 (número 42)" })).toBeEnabled();
    expect(within(table).getByRole("button", { name: "Eliminar gasto Lunch, 01/09/2026 (número 42)" })).toBeEnabled();
    await user.click(within(table).getByRole("button", { name: /^Acciones del gasto Odd/ }));
    expect(within(table).getByRole("button", { name: "Editar gasto Odd, 02/09/2026 (número 43)" })).toBeDisabled();
  });

  it("renders the add-expense form, its validation messages, and the saved feedback in Spanish", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Agregar gasto" }));
    const task = document.getElementById("add-expense-task");

    expect(within(task).getByRole("heading", { name: "Agregar gasto" })).toBeInTheDocument();
    expect(within(task).getByRole("group", { name: "Nuevo gasto" })).toBeInTheDocument();
    expect(within(task).getByPlaceholderText("Descripción")).toBeInTheDocument();
    expect(within(task).getByPlaceholderText("Monto")).toBeInTheDocument();
    expect(within(within(task).getByLabelText("Categoría")).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["Categoría", "Supermercado", "Transporte", "Servicios", "Entretenimiento", "Otra"]);
    await user.selectOptions(within(task).getByLabelText("Categoría"), "other");
    expect(within(task).getByLabelText("Categoría personalizada")).toBeInTheDocument();
    await user.selectOptions(within(task).getByLabelText("Categoría"), "");

    await user.click(within(task).getByRole("button", { name: "Guardar gasto" }));
    expect(within(task).getByRole("alert")).toHaveTextContent("Completa los campos obligatorios del gasto.");

    await fillExpense(user, task, "1.001");
    await user.click(within(task).getByRole("button", { name: "Guardar gasto" }));
    expect(within(task).getByRole("alert"))
      .toHaveTextContent("Ingresa un monto mayor que cero, con hasta dos decimales (máximo 9999999999999999.99).");
    expect(expenses.addExpense).not.toHaveBeenCalled();

    await user.clear(within(task).getByLabelText("Monto"));
    await user.type(within(task).getByLabelText("Monto"), "12.50");
    await user.click(within(task).getByRole("button", { name: "Guardar gasto" }));
    expect(expenses.addExpense).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ amount: "12.50", date: "2026-09-01", category: "food" }));
    expect(screen.getByRole("status")).toHaveTextContent("Gasto guardado.");
  });

  it("reports a saved expense whose refresh failed in Spanish", async () => {
    const user = userEvent.setup();
    mockLists({ expenses: { addExpense: vi.fn().mockResolvedValue({ refreshFailed: true }) } });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Agregar gasto" }));
    const task = document.getElementById("add-expense-task");
    await fillExpense(user, task);

    await user.click(within(task).getByRole("button", { name: "Guardar gasto" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "Gasto guardado. No pudimos actualizar la lista, así que actualízala antes de hacer otro cambio.");
  });

  it("renders the inline expense edit controls in Spanish", async () => {
    const user = userEvent.setup();
    mockLists({ expenses: { expenses: [lunch] } });
    renderPage();

    await chooseRowAction(user, /^Editar gasto Lunch, .* \(número 42\)$/);

    expect(screen.getByRole("group", { name: "Editar gasto" })).toBeVisible();
    expect(screen.getByLabelText("Editar descripción")).toHaveValue("Lunch");
    expect(screen.getByLabelText("Editar monto")).toHaveValue("5.00");
    expect(screen.getByLabelText("Editar fecha")).toHaveValue("2026-09-01");
    expect(screen.getByLabelText("Editar categoría")).toHaveValue("food");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeEnabled();
    await user.selectOptions(screen.getByLabelText("Editar categoría"), "other");
    expect(screen.getByLabelText("Editar categoría personalizada")).toHaveAttribute("placeholder", "Categoría personalizada");
    fireEvent.change(screen.getByLabelText("Editar monto"), { target: { value: "abc" } });
    expect(screen.getByText("Ingresa un monto exacto válido.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
  });

  it("asks for the expense delete confirmation and reports the result in Spanish", async () => {
    const user = userEvent.setup();
    confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockLists({ expenses: { expenses: [lunch] } });
    renderPage();

    await chooseRowAction(user, /^Eliminar gasto Lunch, .* \(número 42\)$/);

    expect(confirmSpy).toHaveBeenCalledExactlyOnceWith("¿Eliminar este gasto?");
    expect(expenses.deleteExpense).toHaveBeenCalledExactlyOnceWith(42);
    expect(screen.getByRole("status")).toHaveTextContent("Gasto eliminado.");
  });

  it("renders the expense loading and load-failure states in Spanish", () => {
    mockLists({ expenses: { loading: true } });
    const view = renderPage();
    expect(screen.getByText("Cargando gastos…")).toBeInTheDocument();
    view.unmount();

    mockLists({ expenses: { expenses: [lunch], loading: true } });
    const refreshing = renderPage();
    expect(screen.getByText("Actualizando gastos…")).toBeInTheDocument();
    refreshing.unmount();

    mockLists({ expenses: { error: new Error("offline") } });
    renderPage();
    expect(screen.getByText("No pudimos cargar tus gastos.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Intentar de nuevo" })).toBeInTheDocument();
  });
});

describe("Activity cash in in Spanish", () => {
  it("renders the cash-in disclaimer when idle and the timeline-failure table with the row menu in Spanish", async () => {
    const user = userEvent.setup();
    failedTimeline();
    mockLists({ cash: { inflows: [transfer, unsafeTransfer] } });
    renderPage();

    expect(screen.getByText(/Dinero que entró a tu cuenta, incluidas transferencias y devoluciones\./)).toBeVisible();
    expect(screen.getByRole("button", { name: "Actualizar" })).toBeVisible();
    expect(screen.queryByLabelText("Buscar depósitos")).not.toBeInTheDocument();
    const table = screen.getByRole("region", { name: "Tabla de depósitos" });
    for (const name of ["Descripción", "Monto", "Fecha", "Acciones"]) {
      expect(within(table).getByRole("columnheader", { name })).toBeInTheDocument();
    }
    expect(within(table).getByText("USD 24.15")).toBeInTheDocument();
    expect(within(table).getByText("01/09/2026")).toBeInTheDocument();
    expect(within(table).getByText("Monto exacto no disponible")).toBeInTheDocument();
    await user.click(within(table).getByRole("button", { name: /^Acciones del depósito Transfer from Savings/ }));
    expect(within(table).getByRole("button", { name: "Editar depósito Transfer from Savings, 01/09/2026 (número 1)" })).toBeEnabled();
    expect(within(table).getByRole("button", { name: "Eliminar depósito Transfer from Savings, 01/09/2026 (número 1)" })).toBeEnabled();
  });

  it("renders the cash-in loading and failure states in Spanish", () => {
    mockLists({ cash: { loading: true } });
    const loading = renderPage();
    expect(screen.getByText("Cargando depósitos…")).toBeInTheDocument();
    loading.unmount();

    mockLists({ cash: { inflows: [transfer], loading: true } });
    const refreshing = renderPage();
    expect(screen.getByText("Actualizando depósitos…")).toBeInTheDocument();
    refreshing.unmount();

    mockLists({ cash: { error: new Error("offline") } });
    renderPage();
    expect(screen.getByText("No pudimos cargar tus depósitos. Selecciona Actualizar para intentarlo de nuevo.")).toBeInTheDocument();
  });

  it("renders the cash-in form, its field errors, and the saved feedback in Spanish", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Agregar depósito" }));
    const form = screen.getByRole("form", { name: "Agregar depósito" });

    expect(within(form).getByRole("group", { name: "Detalles del depósito" })).toBeInTheDocument();
    expect(within(form).getByLabelText("Monto")).toBeInTheDocument();
    fireEvent.submit(form);

    expect(within(form).getByRole("alert")).toHaveTextContent("Revisa los campos marcados.");
    expect(within(form).getByLabelText("Descripción")).toHaveAccessibleDescription("Ingresa una descripción de 1 a 500 caracteres.");
    expect(within(form).getByLabelText("Monto")).toHaveAccessibleDescription(
      "Ingresa un monto mayor que cero, con hasta dos decimales (máximo 9999999999999999.99).");
    expect(cash.createInflow).not.toHaveBeenCalled();

    await user.type(within(form).getByLabelText("Descripción"), "Reembolso");
    await user.type(within(form).getByLabelText("Monto"), "10.00");
    fireEvent.change(within(form).getByLabelText("Fecha"), { target: { value: "2026-09-02" } });
    fireEvent.submit(form);

    await waitFor(() => expect(cash.createInflow).toHaveBeenCalledExactlyOnceWith(
      { description: "Reembolso", amount: "10.00", date: "2026-09-02" }));
    expect(await screen.findByText(
      "Depósito guardado. Los reportes usan la fecha del depósito.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver reportes" })).toHaveAttribute("href", "/analytics");
  });

  it("renders the cash-in edit warning and amount-review guidance in Spanish", async () => {
    const user = userEvent.setup();
    mockLists({ cash: { inflows: [unsafeTransfer] } });
    renderPage();

    await chooseRowAction(user, /^Editar depósito Large transfer, .* \(número 2\)$/);
    const form = screen.getByRole("form", { name: "Editar depósito" });

    expect(within(form).getByText(/Los cambios también actualizan tus reportes\./)).toBeVisible();
    expect(within(form).getByText("Monto exacto no disponible.")).toBeVisible();
    expect(within(form).getByText(/Ingresa de nuevo el monto exacto antes de guardar\./)).toBeVisible();
    expect(within(form).getByRole("button", { name: "Guardar cambios" })).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
  });

  it("renders the cash-in delete confirmation and result in Spanish", async () => {
    const user = userEvent.setup();
    mockLists({ cash: { inflows: [transfer] } });
    renderPage();

    await chooseRowAction(user, /^Eliminar depósito Transfer from Savings, .* \(número 1\)$/);
    const confirmation = screen.getByRole("group", { name: "¿Eliminar depósito: Transfer from Savings (01/09/2026)?" });

    expect(within(confirmation).getByText(/Esto elimina el depósito y lo quita de tus reportes\./)).toBeInTheDocument();
    expect(within(confirmation).getByText(/Si este depósito vino de una importación/)).toBeInTheDocument();
    expect(within(confirmation).getByRole("button", { name: "Cancelar" })).toBeInTheDocument();

    await user.click(within(confirmation).getByRole("button", { name: "Sí, eliminar depósito" }));

    expect(cash.deleteInflow).toHaveBeenCalledExactlyOnceWith(1);
    expect(await screen.findByText("Depósito eliminado. Tus reportes se actualizarán."))
      .toBeInTheDocument();
  });

  it("keeps the English cash-in menu names unchanged after switching back from Spanish", async () => {
    const user = userEvent.setup();
    mockLists({ cash: { inflows: [transfer] } });
    await i18n.changeLanguage("en");
    renderPage();
    await chooseRowAction(user, /^Edit deposit Transfer from Savings, .* \(number 1\)$/);

    expect(screen.getByRole("form", { name: "Edit deposit" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "Transactions" })).toBeVisible();
  });

  it("localizes the timeline row actions and the expense missing message", async () => {
    const user = userEvent.setup();
    mockLists({ expenses: { expenses: [lunch], deleteExpense: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { response: { status: 404 } })) } });
    useActivityTimeline.mockImplementation(() => ({ ...idleTimeline, items: [
      { kind: "expense", recordId: 42, date: "2026-09-01", amount: "5.00", description: "Lunch", category: "food", paycheck: null },
    ] }));
    confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();

    const region = screen.getByRole("region", { name: "Todos los movimientos" });
    await user.click(within(region).getByRole("button", { name: /^Acciones del gasto Lunch, .* \(número 42\)$/ }));
    expect(within(region).getByRole("button", { name: /^Editar gasto Lunch, .* \(número 42\)$/ })).toHaveTextContent("Editar");
    await user.click(within(region).getByRole("button", { name: /^Eliminar gasto Lunch/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Este gasto ya no está disponible.");
  });
});
