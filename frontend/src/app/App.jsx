import { lazy, Suspense, useSyncExternalStore } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { getSessionSnapshot, subscribeToSession } from "../shared/auth/session";
import { getBootStatus, signOut, subscribeToBootRefresh } from "../shared/auth/webSession";

import AuthPage from "../features/auth/components/AuthPage";
import RequestReferenceNotice from "../shared/ui/RequestReferenceNotice";
import AppShell from "./AppShell";
import BootScreen from "./BootScreen";
import ProtectedRoute from "./ProtectedRoute";
import PlanLayout from "./PlanLayout";

const TransactionsPage = lazy(() => import("../features/transactions/pages/TransactionsPage"));
const BudgetsPage = lazy(() => import("../features/budgetLimits/pages/BudgetsPage"));
const AnalyticsPage = lazy(() => import("../features/analytics/pages/AnalyticsPage"));
const CommitmentsPage = lazy(() => import("../features/commitments/pages/CommitmentsPage"));
const PaychecksPage = lazy(() => import("../features/paychecks/pages/PaychecksPage"));
const ConfirmEmailPage = lazy(() => import("../features/auth/components/ConfirmEmailPage"));
const ForgotPasswordPage = lazy(() => import("../features/auth/components/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("../features/auth/components/ResetPasswordPage"));
const OverviewPage = lazy(() => import("./pages/OverviewPage"));
const InvestingPage = lazy(() => import("./pages/InvestingPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const MorePage = lazy(() => import("./pages/MorePage"));

export default function App() {
  const session = useSyncExternalStore(subscribeToSession, getSessionSnapshot);
  const isLoggedIn = session.signedIn;
  // While the page-load refresh may still restore a session, show a loading view
  // rather than the sign-in page. With a stored sign-in it lasts until the refresh
  // settles, however slow the server is (see webSession.js).
  const boot = useSyncExternalStore(subscribeToBootRefresh, getBootStatus);
  const awaitingSession = boot.pending && !isLoggedIn;
  const loadingView = <BootScreen status={boot} />;

  return (
    <>
      <RequestReferenceNotice />
      <Routes>
        <Route
          path="/"
          element={
            isLoggedIn ? (
              <Navigate to="/overview" replace />
            ) : awaitingSession ? loadingView : (
              <AuthPage />
            )
          }
        />

        <Route path="/confirm-email" element={<Suspense fallback={null}><ConfirmEmailPage /></Suspense>} />
        <Route path="/forgot-password" element={<Suspense fallback={null}><ForgotPasswordPage /></Suspense>} />
        <Route path="/reset-password" element={<Suspense fallback={null}><ResetPasswordPage /></Suspense>} />

        <Route element={<ProtectedRoute key={session.generation} isAuthenticated={isLoggedIn} isPending={awaitingSession} pendingElement={loadingView} />}>
          <Route element={<AppShell email={session.email} onLogout={signOut} />}>
            <Route path="/overview" element={<OverviewPage />} />
            <Route path="/transactions" element={<TransactionsPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route element={<PlanLayout />}>
              <Route path="/plan" element={<BudgetsPage key="plan" />} />
              <Route path="/budgets" element={<BudgetsPage />} />
              <Route path="/commitments" element={<CommitmentsPage />} />
              <Route path="/paychecks" element={<PaychecksPage />} />
            </Route>
            <Route path="/more" element={<MorePage />} />
            <Route path="/investing" element={<InvestingPage />} />
            <Route path="/settings" element={<SettingsPage email={session.email} />} />
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </>
  );
}
