import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearSession, establishSession } from "../auth/session";
import { clearAll } from "./readCache";
import { expensesApi } from "../../features/expenses/api/expensesApi";
import { inflowsApi } from "../../features/inflows/api/inflowsApi";
import { activityTimelineApi } from "../../features/activity/api/activityTimelineApi";
import { homeApi } from "../../features/home/api/homeApi";
import { useExpenses } from "../../features/expenses/hooks/useExpenses";
import { useInflows } from "../../features/inflows/hooks/useInflows";
import { useActivityTimeline } from "../../features/activity/hooks/useActivityTimeline";
import { useHomeData } from "../../features/home/hooks/useHomeData";

vi.mock("../../features/expenses/api/expensesApi", () => ({
  expensesApi: { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../features/inflows/api/inflowsApi", () => ({
  inflowsApi: { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../features/activity/api/activityTimelineApi", () => ({ activityTimelineApi: { get: vi.fn() } }));
vi.mock("../../features/home/api/homeApi", () => ({ homeApi: { getHome: vi.fn() } }));
vi.mock("../../features/home/utils/homePresentation", () => ({ isHomeResponse: () => true }));
vi.mock("../../features/activity/utils/timelinePresentation", async (importOriginal) => ({
  ...(await importOriginal()),
  isActivityTimelinePage: () => true,
}));

function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}
const rows = (...ids) => ids.map((id) => ({ id, description: `row ${id}` }));
const item = (id) => ({ kind: "expense", recordId: id });
const page = (ids, hasMore = false, nextCursor = null) => ({
  data: { currencyCode: "USD", items: ids.map(item), page: { limit: 20, hasMore, nextCursor } },
});

describe("page read cache in hooks (#366)", () => {
  beforeEach(() => {
    clearSession();
    localStorage.clear();
    clearAll();
    establishSession("token", "a@example.invalid");
    vi.clearAllMocks();
  });
  afterEach(() => clearSession());

  it("shows cached expenses on a return visit with no spinner, and reads again", async () => {
    expensesApi.getAll.mockResolvedValueOnce({ data: rows(1) });
    const first = renderHook(() => useExpenses());
    await waitFor(() => expect(first.result.current.expenses).toEqual(rows(1)));
    first.unmount();

    const again = deferred();
    expensesApi.getAll.mockReturnValueOnce(again.promise);
    const second = renderHook(() => useExpenses());
    expect(second.result.current.expenses).toEqual(rows(1));
    expect(second.result.current.loading).toBe(false);
    expect(expensesApi.getAll).toHaveBeenCalledTimes(2);
    await act(() => again.resolve({ data: rows(1, 2) }));
    expect(second.result.current.expenses).toEqual(rows(1, 2));
  });

  it("does not store a GET that started before a write and finished after it", async () => {
    const slow = deferred();
    expensesApi.getAll.mockReturnValueOnce(slow.promise);
    const first = renderHook(() => useExpenses());
    clearAll(); // the write (the client clears the cache when a write runs)
    await act(() => slow.resolve({ data: rows(1) }));
    first.unmount();

    expensesApi.getAll.mockReturnValueOnce(new Promise(() => {}));
    const second = renderHook(() => useExpenses());
    expect(second.result.current.expenses).toEqual([]);
    expect(second.result.current.loading).toBe(true);
  });

  it("shows fresh data after a write and a remount", async () => {
    expensesApi.getAll.mockResolvedValueOnce({ data: rows(1) });
    const first = renderHook(() => useExpenses());
    await waitFor(() => expect(first.result.current.expenses).toEqual(rows(1)));
    expensesApi.create.mockImplementation(async () => { clearAll(); return { data: {} }; });
    expensesApi.getAll.mockResolvedValueOnce({ data: rows(1, 2) });
    await act(() => first.result.current.addExpense({}));
    first.unmount();

    expensesApi.getAll.mockReturnValueOnce(new Promise(() => {}));
    const second = renderHook(() => useExpenses());
    expect(second.result.current.expenses).toEqual(rows(1, 2));
  });

  it("never shows the old user's data after another user signs in", async () => {
    inflowsApi.getAll.mockResolvedValueOnce({ data: rows(1) });
    const first = renderHook(() => useInflows());
    await waitFor(() => expect(first.result.current.inflows).toEqual(rows(1)));
    first.unmount();

    act(() => { clearSession(); establishSession("token-b", "b@example.invalid"); });
    inflowsApi.getAll.mockReturnValueOnce(new Promise(() => {}));
    const second = renderHook(() => useInflows());
    expect(second.result.current.inflows).toEqual([]);
    expect(second.result.current.loading).toBe(true);
  });

  it("shows cached inflows on a return visit and reads again", async () => {
    inflowsApi.getAll.mockResolvedValueOnce({ data: rows(1) });
    const first = renderHook(() => useInflows());
    await waitFor(() => expect(first.result.current.inflows).toEqual(rows(1)));
    first.unmount();

    inflowsApi.getAll.mockReturnValueOnce(new Promise(() => {}));
    const second = renderHook(() => useInflows());
    expect(second.result.current.inflows).toEqual(rows(1));
    expect(second.result.current.loading).toBe(false);
    await waitFor(() => expect(inflowsApi.getAll).toHaveBeenCalledTimes(2));
  });

  it("shows cached Home data on a return visit and reads again", async () => {
    const data = { generatedAt: "2026-08-14T00:00:00Z", marker: 1 };
    homeApi.getHome.mockResolvedValueOnce({ data });
    const first = renderHook(() => useHomeData());
    await waitFor(() => expect(first.result.current.data).toEqual(data));
    first.unmount();

    homeApi.getHome.mockReturnValueOnce(new Promise(() => {}));
    const second = renderHook(() => useHomeData());
    expect(second.result.current.data).toEqual(data);
    expect(second.result.current.loading).toBe(false);
    expect(homeApi.getHome).toHaveBeenCalledTimes(2);
  });

  it("caches only the first timeline page, never Load more pages", async () => {
    activityTimelineApi.get
      .mockResolvedValueOnce(page(["a"], true, "c1"))
      .mockResolvedValueOnce(page(["b"], false, null));
    const first = renderHook(() => useActivityTimeline());
    await waitFor(() => expect(first.result.current.items).toHaveLength(1));
    await act(() => first.result.current.loadMore());
    expect(first.result.current.items).toHaveLength(2);
    first.unmount();

    activityTimelineApi.get.mockReturnValueOnce(new Promise(() => {}));
    const second = renderHook(() => useActivityTimeline());
    expect(second.result.current.items.map((row) => row.recordId)).toEqual(["a"]);
    expect(second.result.current.hasMore).toBe(true);
    await waitFor(() => expect(activityTimelineApi.get).toHaveBeenCalledTimes(3));
  });
});
