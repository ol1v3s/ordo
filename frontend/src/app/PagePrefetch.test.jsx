import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppShell from "./AppShell";
import { LocaleProvider } from "../shared/localization/LocaleProvider";
import { lazyPage, pageLoaders, resetPagePrefetchForTests, schedulePagePrefetch } from "./pageLoaders";

const names = ["overview", "transactions", "analytics", "budgets", "commitments", "paychecks", "investing", "settings", "more"];
const makeLoaders = () => Object.fromEntries(
  [...names, "confirmEmail", "forgotPassword", "resetPassword"].map((n) => [n, vi.fn(() => Promise.resolve({}))]),
);

describe("signed-in page prefetch", () => {
  beforeEach(() => {
    vi.stubGlobal("scrollTo", vi.fn());
    resetPagePrefetchForTests();
    vi.stubGlobal("requestIdleCallback", (fn) => fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("loads the signed-in pages once and skips the auth pages", () => {
    const loaders = makeLoaders();
    schedulePagePrefetch(loaders);
    schedulePagePrefetch(loaders);
    for (const n of names) expect(loaders[n]).toHaveBeenCalledTimes(1);
    for (const n of ["confirmEmail", "forgotPassword", "resetPassword"]) expect(loaders[n]).not.toHaveBeenCalled();
  });

  it("falls back to a timer without requestIdleCallback", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const loaders = makeLoaders();
    schedulePagePrefetch(loaders);
    expect(loaders.overview).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(loaders.overview).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("swallows a failed or throwing prefetch", async () => {
    const loaders = makeLoaders();
    loaders.overview.mockRejectedValue(new TypeError("Failed to fetch dynamically imported module"));
    loaders.analytics.mockImplementation(() => { throw new Error("sync"); });
    // An unhandled rejection would fail the run, so reaching the end proves it was caught.
    expect(() => schedulePagePrefetch(loaders)).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    expect(loaders.paychecks).toHaveBeenCalled();
  });

  it("starts after the shell mounts (shell is signed-in only)", () => {
    const spy = vi.spyOn(window, "requestIdleCallback");
    render(<LocaleProvider><MemoryRouter><AppShell email="a@b.c" onLogout={() => {}} /></MemoryRouter></LocaleProvider>);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("renders a prefetched page without suspending", async () => {
    const Page = () => <h1>Loaded page</h1>;
    const loaders = makeLoaders();
    loaders.more.mockResolvedValue({ default: Page });
    schedulePagePrefetch(loaders);
    await Promise.resolve();
    await Promise.resolve();
    const More = lazyPage("more");
    render(<More />);
    expect(screen.getByRole("heading", { name: "Loaded page" })).toBeInTheDocument();
    expect(pageLoaders.more).toBeTypeOf("function");
  });
});
