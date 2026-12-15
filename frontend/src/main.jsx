import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import App from "./App";
import "./index.css";
import "./styles/theme.css";
import { applyThemeToDocument, getInitialTheme } from "./utils/theme";
import { registerServiceWorker } from "./services/pushNotificationService";

applyThemeToDocument(getInitialTheme());

// Register background service worker (does NOT prompt for permission)
if (typeof window !== "undefined") {
  registerServiceWorker();
}

ReactDOM.createRoot(
  document.getElementById("root")
).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);