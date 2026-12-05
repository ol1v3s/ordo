import { lazy, Suspense } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppErrorBoundary from "./AppErrorBoundary";
import { LocaleProvider } from "../shared/localization/LocaleProvider";
import i18n from "../shared/localization/i18n";

describe("page chunk that fails to load", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(async () => {
    vi.restoreAllMocks();
    await i18n.changeLanguage("en");
  });

  it("shows the Reload fallback from the error boundary", async () => {
    // A deploy removed the file, so the import fails (the rewrite serves index.html).
    const Missing = lazy(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")));
    render(
      <LocaleProvider>
        <AppErrorBoundary>
          <Suspense fallback={null}><Missing /></Suspense>
        </AppErrorBoundary>
      </LocaleProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByRole("button")).toBeInTheDocument();
  });
});
