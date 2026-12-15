import { Routes, Route } from "react-router-dom";

import Home from "./pages/Home";
import HomeLanding from "./pages/HomeLanding";
import Login from "./pages/Login";
import Register from "./pages/Register";
import GoogleSuccess from "./pages/GoogleSuccess";
import Dashboard from "./pages/Dashboard";
import ConnectGmail from "./pages/ConnectGmail";
import GmailConnected from "./pages/GmailConnected";
import DashboardMain from "./pages/DashboardMain";
import PaymentsHistory from "./pages/PaymentsHistory";
import SubscriptionsList from "./pages/SubscriptionsList";
import Analytics from "./pages/Analytics";
import Insights from "./pages/Insights";
import Settings from "./pages/Settings";
import Notifications from "./pages/Notifications";
import Terms from "./pages/Terms";
import Privacy from "./pages/Privacy";
import VerifyEmail from "./pages/VerifyEmail";
import SecuritySetup from "./pages/SecuritySetup";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import SmsImport from "./pages/SmsImport";
import SourceOnboarding from "./pages/SourceOnboarding";
import SourceSetup from "./pages/SourceSetup";
import BankSandboxConsent from "./pages/BankSandboxConsent";
import BankCallback from "./pages/BankCallback";

import { CurrencyProvider } from "./context/CurrencyContext";
import { AuthProvider } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <CurrencyProvider>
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
        <Route path="/bank/sandbox-consent" element={<BankSandboxConsent />} />
        <Route path="/bank/callback" element={<BankCallback />} />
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
        </CurrencyProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
