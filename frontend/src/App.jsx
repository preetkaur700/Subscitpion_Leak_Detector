import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";

const HomeLanding = lazy(() => import("./pages/HomeLanding"));
const Login = lazy(() => import("./pages/Login"));
const Register = lazy(() => import("./pages/Register"));
const GoogleSuccess = lazy(() => import("./pages/GoogleSuccess"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const ConnectGmail = lazy(() => import("./pages/ConnectGmail"));
const GmailConnected = lazy(() => import("./pages/GmailConnected"));
const DashboardMain = lazy(() => import("./pages/DashboardMain"));
const PaymentsHistory = lazy(() => import("./pages/PaymentsHistory"));
const SubscriptionsList = lazy(() => import("./pages/SubscriptionsList"));
const Analytics = lazy(() => import("./pages/Analytics"));
const Insights = lazy(() => import("./pages/Insights"));
const Settings = lazy(() => import("./pages/Settings"));
const Notifications = lazy(() => import("./pages/Notifications"));
const Terms = lazy(() => import("./pages/Terms"));
const Privacy = lazy(() => import("./pages/Privacy"));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail"));
const SecuritySetup = lazy(() => import("./pages/SecuritySetup"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const SmsImport = lazy(() => import("./pages/SmsImport"));
const SourceOnboarding = lazy(() => import("./pages/SourceOnboarding"));
const SourceSetup = lazy(() => import("./pages/SourceSetup"));

import { CurrencyProvider } from "./context/CurrencyContext";
import { AuthProvider } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <CurrencyProvider>
        <Suspense fallback={null}>
        <Routes>
        <Route path="/" element={<HomeLanding />} />
        <Route path="/home" element={<HomeLanding />} />
        <Route path="/login" element={<Login />} />
        <Route path="/google-success" element={<GoogleSuccess />} />
        <Route path="/register" element={<Register />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/security-setup" element={<SecuritySetup />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/connect-gmail" element={<ConnectGmail />} />
        <Route path="/gmail-connected" element={<GmailConnected />} />
        <Route element={<Dashboard />}>
          <Route path="/dashboard" element={<DashboardMain />} />
          <Route path="/payments" element={<PaymentsHistory />} />
          <Route path="/import-sms" element={<SmsImport />} />
          <Route path="/subscriptions" element={<SubscriptionsList />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/insights" element={<Insights />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/manage-data-sources" element={<SourceOnboarding managed />} />
          <Route path="/source-onboarding/setup" element={<SourceSetup />} />
          <Route path="/notifications" element={<Notifications />} />
        </Route>
      </Routes>
        </Suspense>
        </CurrencyProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
