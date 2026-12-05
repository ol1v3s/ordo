import { Suspense, useSyncExternalStore } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { getSessionSnapshot, subscribeToSession } from "../shared/auth/session";
import { getBootStatus, signOut, subscribeToBootRefresh } from "../shared/auth/webSession";

import AuthPage from "../features/auth/components/AuthPage";
import RequestReferenceNotice from "../shared/ui/RequestReferenceNotice";
import AppShell from "./AppShell";
import BootScreen from "./BootScreen";
import ProtectedRoute from "./ProtectedRoute";
import PlanLayout from "./PlanLayout";
import { lazyPage } from "./pageLoaders";

const TransactionsPage = lazyPage("transactions");
const BudgetsPage = lazyPage("budgets");
const AnalyticsPage = lazyPage("analytics");
const CommitmentsPage = lazyPage("commitments");
const PaychecksPage = lazyPage("paychecks");
const ConfirmEmailPage = lazyPage("confirmEmail");
const ForgotPasswordPage = lazyPage("forgotPassword");
const ResetPasswordPage = lazyPage("resetPassword");
const OverviewPage = lazyPage("overview");
const InvestingPage = lazyPage("investing");
const SettingsPage = lazyPage("settings");
const MorePage = lazyPage("more");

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
