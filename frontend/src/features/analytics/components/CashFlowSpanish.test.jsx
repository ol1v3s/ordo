import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CashFlowCategories from "./CashFlowCategories";
import CashFlowSummary from "./CashFlowSummary";
import CashFlowTrendChart from "./CashFlowTrendChart";
import CashFlowPaceChart from "./CashFlowPaceChart";
import CashFlowCategoryTrendChart from "./CashFlowCategoryTrendChart";
import i18n from "../../../shared/localization/i18n";
import { cashFlowFixture } from "../testFixtures";

let renderedChart;
let renderedDonut;
let renderedLine;
let renderedStack;
vi.mock("react-chartjs-2", () => ({
  Bar: (props) => { if (props.options.scales.x.stacked && props.data.datasets[0].stack === undefined) renderedStack = props; else renderedChart = props; return <canvas data-testid="trend-canvas" />; },
  Line: (props) => { renderedLine = props; return <canvas data-testid="pace-canvas" />; },
  Doughnut: (props) => { renderedDonut = props; return <canvas data-testid="donut-canvas" />; },
}));

describe("cash-flow components in Spanish", () => {
  beforeEach(async () => { await i18n.changeLanguage("es"); });
  afterEach(async () => { await act(async () => { await i18n.changeLanguage("en"); }); });

  it("renders the summary with recorded cash in and spending kept distinct and the month names localized", () => {
    const data = cashFlowFixture("2026-08", { spentMinor: "30000", netMinor: "-15000" });
    render(<CashFlowSummary data={data} />);
    const card = screen.getByRole("region", { name: "Depósitos y gastos que registraste" });
    expect(card).toHaveTextContent("agosto de 2026");
    expect(card).toHaveTextContent("Hasta el 14 de agosto de 2026");
    expect(card).toHaveTextContent("Basado en tus movimientos registrados.");
    expect(card).toHaveTextContent("DepósitosUSD 150.00");
    expect(card).toHaveTextContent("GastadoUSD 300.00");
    expect(within(card).getByRole("heading", { name: "Depósitos menos gastos" })).toBeInTheDocument();
    expect(card).toHaveTextContent("−USD 150.00");
    expect(card).toHaveTextContent("Total de depósitos menos total gastado");
    const breakdown = screen.getByRole("list", { name: "Desglose de los depósitos" });
    expect(breakdown).toHaveTextContent("Pagos de nómina confirmados USD 120.00");
    expect(breakdown).toHaveTextContent("Otros depósitos USD 30.00");
    expect(screen.queryByText(/Through|Deposits|Spent/)).not.toBeInTheDocument();
  });

  it("keeps the explanatory disclosure and its counts in Spanish without calling an expectation recorded", () => {
    render(<CashFlowSummary data={cashFlowFixture("2026-08", { editedPaycheckInflowCount: 1 })} />);
    const disclosure = screen.getByText("Acerca de estas cifras").closest("details");
    expect(disclosure).not.toHaveAttribute("open");
    expect(disclosure).toHaveTextContent("no es un saldo de la cuenta, ahorros ni dinero disponible para gastar");
    expect(disclosure).toHaveTextContent("incluidos los activos, en pausa y finalizados");
    expect(disclosure).toHaveTextContent("un depósito no se cuenta como ingreso");
    expect(disclosure).toHaveTextContent("No se incluyen los presupuestos, los pagos de nómina esperados, los gastos recurrentes esperados ni las vistas previas de importación sin guardar");
    expect(disclosure).toHaveTextContent("Gastado como porcentaje de los depósitos66.7%");
    expect(disclosure).toHaveTextContent("Depósitos registrados3 (vinculados a un calendario de nómina: 2, otros: 1)");
    expect(disclosure).toHaveTextContent("Gastos registrados2");
    expect(disclosure).toHaveTextContent("Calendarios de nómina con depósitos vinculados1");
    expect(disclosure).toHaveTextContent("Depósitos vinculados editados después de vincularlos1");
    expect(disclosure).toHaveTextContent("los porcentajes redondeados pueden no sumar 100.0%");
  });

  it("omits the through-date note for a past month and shows it as a Spanish month label", () => {
    render(<CashFlowSummary data={{ ...cashFlowFixture("2026-07"), throughDate: "2026-08-14" }} />);
    const card = screen.getByRole("region", { name: "Depósitos y gastos que registraste" });
    expect(card).toHaveTextContent("julio de 2026");
    expect(card).not.toHaveTextContent("Hasta el");
  });

  it("states a recorded zero in Spanish and marks percentages not applicable without cash in", () => {
    render(<CashFlowSummary data={cashFlowFixture("2026-08", {
      cashInMinor: "0", paycheckCashInMinor: "0", otherCashInMinor: "0", spentMinor: "0", netMinor: "0",
    })} />);
    expect(screen.getByText("No hay depósitos registrados")).toBeInTheDocument();
    expect(screen.getByText("No hay gastos registrados")).toBeInTheDocument();
    expect(screen.getAllByText("No aplica: no hay depósitos registrados")).toHaveLength(3);
    expect(screen.queryByText(/not available|no disponible/i)).not.toBeInTheDocument();
  });

  it("renders the category ranking and its empty state in Spanish with known category keys localized", () => {
    const data = cashFlowFixture("2026-08", { spentMinor: "0" });
    data.categories = [{ category: "food", amountMinor: "1" }];
    const { unmount } = render(<CashFlowCategories data={data} />);
    const region = screen.getByRole("region", { name: "Dónde se gastó" });
    expect(region).toHaveTextContent("Ordenado por monto");
    expect(within(region).getByRole("listitem")).toHaveTextContent("SupermercadoUSD 0.01 · No aplica");
    unmount();
    render(<CashFlowCategories data={{ ...data, categories: [] }} />);
    expect(screen.getByText("No hay gastos registrados")).toBeInTheDocument();
  });

  it("localizes known and uncategorized keys and shows a custom category as it displayed before, in the same order", () => {
    const data = cashFlowFixture("2026-08", { spentMinor: "0" });
    data.categories = [
      { category: "bills", amountMinor: "500" },
      { category: "uncategorized", amountMinor: "400" },
      { category: "home repair", amountMinor: "300" },
      { category: "other", amountMinor: "200" },
    ];
    render(<CashFlowCategories data={data} />);
    const rows = within(screen.getByRole("region", { name: "Dónde se gastó" })).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("strong").textContent)).toEqual(["Servicios", "Sin categoría", "Home Repair", "Otra"]);
  });

  it("gives the chart Spanish dataset labels, month ticks, tooltips, and axis, with the currency code unchanged", () => {
    render(<CashFlowTrendChart data={cashFlowFixture()} />);
    expect(renderedChart.data.labels).toEqual([
      ["mar", "2026"], ["abr", "2026"], ["may", "2026"], ["jun", "2026"], ["jul", "2026"], ["ago", "2026", "A la fecha"],
    ]);
    expect(renderedChart.data.datasets.map(({ label }) => label))
      .toEqual(["Pagos de nómina confirmados", "Otros depósitos", "Gastado", "Depósitos menos gastos"]);
    expect(renderedChart.data.datasets.map(({ data }) => data[5])).toEqual([120, 30, 100, 50]);
    expect(renderedChart.options.scales.y.title.text).toBe("USD");
    const callbacks = renderedChart.options.plugins.tooltip.callbacks;
    expect(callbacks.title([{ dataIndex: 4 }])).toBe("julio de 2026");
    expect(callbacks.title([{ dataIndex: 5 }])).toBe("agosto de 2026");
    expect(callbacks.title([])).toBe("");
    expect(callbacks.label({ dataset: renderedChart.data.datasets[1], datasetIndex: 1, dataIndex: 5 }))
      .toBe("Otros depósitos: USD\u00a030.00");
    expect(callbacks.footer([{ dataIndex: 5 }])).toBe("Depósitos: USD\u00a0150.00");
  });

  it("keeps tooltip amounts exact from the cash-flow strings in Spanish", () => {
    const data = cashFlowFixture("2026-08", { cashInMinor: "999999999999999999", otherCashInMinor: "999999999999999999", paycheckCashInMinor: "0" });
    render(<CashFlowTrendChart data={data} />);
    const callbacks = renderedChart.options.plugins.tooltip.callbacks;
    expect(callbacks.label({ dataset: renderedChart.data.datasets[1], datasetIndex: 1, dataIndex: 5 }))
      .toBe("Otros depósitos: USD\u00a09,999,999,999,999,999.99");
    expect(callbacks.footer([{ dataIndex: 5 }])).toBe("Depósitos: USD\u00a09,999,999,999,999,999.99");
  });

  it("renders the chart heading, legend, month-to-date note, kicker, and accessible table in Spanish", () => {
    render(<CashFlowTrendChart data={cashFlowFixture()} />);
    const region = screen.getByRole("region", { name: "Depósitos y gastos a lo largo del tiempo" });
    expect(region).toHaveTextContent("Seis meses calendario");
    expect(within(region).getByRole("list", { name: "Leyenda del gráfico" })).toHaveTextContent("Pagos de nómina confirmadosOtros depósitosGastado");
    expect(screen.getByText("A la fecha: este mes hasta hoy")).toBeInTheDocument();
    const disclosure = screen.getByText("Ver datos del gráfico").closest("details");
    const table = within(disclosure).getByRole("table", { hidden: true });
    expect(within(table).getByText("Depósitos y gastos por mes, en dólares estadounidenses")).toBeInTheDocument();
    const rows = within(table).getAllByRole("row", { hidden: true });
    expect(rows[0]).toHaveTextContent("MesDepósitosPagos de nómina confirmadosOtros depósitosGastadoDepósitos menos gastosNota del periodo");
    expect(rows[1]).toHaveTextContent("marzo de 2026USD 0.00USD 0.00USD 0.00USD 0.00USD 0.00No hay depósitos registrados · No hay gastos registrados");
    expect(rows[6]).toHaveTextContent("agosto de 2026USD 150.00USD 120.00USD 30.00USD 100.00+USD 50.00Hasta el 14 de agosto de 2026");
  });

  it("uses count-aware Spanish kickers at the representable-calendar floor", () => {
    const data = cashFlowFixture();
    const bucket = (month, to) => ({ ...data.selected, month, from: `${month}-01`, to });
    data.months = [bucket("0001-01", "0001-01-31")];
    const { unmount } = render(<CashFlowTrendChart data={data} />);
    expect(screen.getByText("1 mes calendario desde enero de 0001")).toBeInTheDocument();
    expect(renderedChart.data.labels).toEqual([["ene", "0001"]]);
    unmount();
    data.months = [bucket("0001-01", "0001-01-31"), bucket("0001-02", "0001-02-28")];
    render(<CashFlowTrendChart data={data} />);
    expect(screen.getByText("2 meses calendario desde enero de 0001")).toBeInTheDocument();
  });

  it("follows a language change at runtime and keeps the English count-aware kicker", async () => {
    const data = cashFlowFixture();
    data.months = [{ ...data.selected, month: "0001-01", from: "0001-01-01", to: "0001-01-31" }, { ...data.selected, month: "0001-02", from: "0001-02-01", to: "0001-02-28" }];
    render(<CashFlowTrendChart data={data} />);
    expect(screen.getByText("2 meses calendario desde enero de 0001")).toBeInTheDocument();
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(screen.getByText("2 calendar months from January 0001")).toBeInTheDocument();
    expect(renderedChart.data.labels).toEqual([["Jan", "0001"], ["Feb", "0001"]]);
  });

  it("localizes the donut and the net line, with Spanish percent format", () => {
    const data = cashFlowFixture("2026-08", { spentMinor: "30000" });
    data.categories = [{ category: "food", amountMinor: "10000" }, { category: "rent", amountMinor: "20000" }];
    render(<><CashFlowCategories data={data} /><CashFlowTrendChart data={data} /></>);
    expect(renderedDonut.options.plugins.title.text).toBe("Parte del gasto por categoría");
    expect(renderedDonut.data.labels).toContain("Supermercado");
    expect(renderedDonut.options.plugins.tooltip.callbacks.label({ dataIndex: 1 })).toMatch(/USD\s100\.00\s·\s33\.3\s?%/);
    expect(renderedChart.data.datasets[3].label).toBe("Depósitos menos gastos");
  });
  it("renders the pace and category trend sections in Spanish", () => {
    const data = cashFlowFixture("2026-08", { spentMinor: "30000", netMinor: "-15000" });
    render(<><CashFlowPaceChart data={data} /><CashFlowCategoryTrendChart data={data} /></>);
    expect(screen.getByRole("heading", { name: "Ritmo de gasto" })).toBeInTheDocument();
    expect(screen.getByText("Por día del mes")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Categorías a lo largo del tiempo" })).toBeInTheDocument();
    expect(screen.getAllByText("Ver datos del gráfico")).toHaveLength(2);
    const label = renderedLine.options.plugins.tooltip.callbacks.label({ datasetIndex: 0, dataIndex: 2 });
    expect(label.replace(/\s/g, " ")).toBe("agosto de 2026: USD 30.00 ese día, USD 30.00 acumulado");
    expect(renderedStack.options.plugins.tooltip.callbacks.footer([{ dataIndex: 5 }]).replace(/\s/g, " ")).toBe("Gastado: USD 300.00");
  });
});
