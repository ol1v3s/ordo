import { createElement, lazy } from "react";

// One import() factory per page, shared by lazy() in App.jsx and the prefetch below,
// so a prefetched chunk is the same module the page later renders.
export const pageLoaders = {
  transactions: () => import("../features/transactions/pages/TransactionsPage"),
  budgets: () => import("../features/budgetLimits/pages/BudgetsPage"),
  analytics: () => import("../features/analytics/pages/AnalyticsPage"),
  commitments: () => import("../features/commitments/pages/CommitmentsPage"),
  paychecks: () => import("../features/paychecks/pages/PaychecksPage"),
  confirmEmail: () => import("../features/auth/components/ConfirmEmailPage"),
  forgotPassword: () => import("../features/auth/components/ForgotPasswordPage"),
  resetPassword: () => import("../features/auth/components/ResetPasswordPage"),
  overview: () => import("./pages/OverviewPage"),
  investing: () => import("./pages/InvestingPage"),
  settings: () => import("./pages/SettingsPage"),
  more: () => import("./pages/MorePage"),
};

// Page components whose file has loaded. lazy() still suspends once on its first render
// even for a loaded module, which delays the first visit; rendering the loaded component
// directly avoids that.
const loaded = {};

function load(loaders, name) {
  return Promise.resolve(loaders[name]()).then((module) => {
    if (module?.default) loaded[name] = module.default;
    return module;
  });
}

export function lazyPage(name) {
  const Lazy = lazy(() => load(pageLoaders, name));
  return function Page(props) {
    return createElement(loaded[name] ?? Lazy, props);
  };
}

const SIGNED_IN_PAGES = [
  "transactions",
  "budgets",
  "analytics",
  "commitments",
  "paychecks",
  "overview",
  "investing",
  "settings",
  "more",
];

const PREFETCH_DELAY_MS = 1500;
let prefetchScheduled = false;

export function resetPagePrefetchForTests() {
  prefetchScheduled = false;
  for (const name of Object.keys(loaded)) delete loaded[name];
}

// Once per page load, after the load event plus a short delay and then browser idle, fetch the signed-in page files so the
// first visit does not wait on the network. Auth pages are not fetched. Errors are
// swallowed: a real navigation hits the same import and reaches the error boundary.
export function schedulePagePrefetch(loaders = pageLoaders) {
  if (prefetchScheduled || typeof window === "undefined") return;
  prefetchScheduled = true;
  const run = () => {
    for (const name of SIGNED_IN_PAGES) {
      try {
        load(loaders, name).catch(() => {});
      } catch {
        // ignore
      }
    }
  };
  const whenIdle = () => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run);
    else window.setTimeout(run, 200);
  };
  // Stay out of the first load's way: wait for the window load event, then a short delay.
  const afterLoad = () => window.setTimeout(whenIdle, PREFETCH_DELAY_MS);
  if (document.readyState === "complete") afterLoad();
  else window.addEventListener("load", afterLoad, { once: true });
}
