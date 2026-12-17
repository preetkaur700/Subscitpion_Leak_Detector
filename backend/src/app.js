const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/authRoutes");
const googleAuthRoutes = require("./routes/googleAuthRoutes");
const gmailRoutes = require("./routes/gmailRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const aiRoutes = require("./routes/aiRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const fxRoutes = require("./routes/fxRoutes");
const subscriptionRoutes = require("./routes/subscriptionRoutes");
const receiptRoutes = require("./routes/receiptRoutes");
const smsRoutes = require("./routes/smsRoutes");
const webhookRoutes = require("./routes/webhookRoutes");
const bankRoutes = require("./modules/bankIntegration/bank.routes");
const upiRoutes = require("./modules/upi/upi.routes");
const usageRoutes = require("./routes/usageRoutes");
const app = express();

// Disable Express fingerprinting header
app.disable("x-powered-by");

// Trust reverse proxy (Google Cloud Run, AWS ALB, Nginx, Cloudflare) for client IP and HTTPS detection
app.set("trust proxy", 1);

// Standard HTTP Security Headers (defense-in-depth against clickjacking, sniffing, and XSS)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

const allowedOrigins = `${process.env.FRONTEND_URL || "http://localhost:5173"},${process.env.USAGE_EXTENSION_ORIGINS || ""}`
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""));

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, server-to-server, curl)
      if (!origin) return callback(null, true);

      const normalizedOrigin = origin.replace(/\/$/, "");
      if (allowedOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
      }

      // Local unpacked Chrome extensions can use a scoped bearer token in development.
      if (process.env.NODE_ENV !== "production" && /^chrome-extension:\/\/[a-p]{32}$/.test(normalizedOrigin)) return callback(null, true);

      // In non-production environments, allow localhost dev ports
      if (process.env.NODE_ENV !== "production" && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(normalizedOrigin)) {
        return callback(null, true);
      }

      return callback(new Error(`CORS policy does not allow access from origin: ${origin}`), false);
    },
    credentials: true,
  })
);

app.use(
  express.json({
    limit: "250kb",
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);



const { pool } = require("./config/db");

app.get("/", (req, res) => {
  res.json({
    message: "Subscription Leak Detector API is running"
  });
});

app.get(["/health", "/api/health"], async (req, res) => {
  let dbStatus = "connected";
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    dbStatus = `error: ${err.message}`;
  }

  const isHealthy = dbStatus === "connected";
  return res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? "ok" : "degraded",
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: dbStatus,
    environment: process.env.NODE_ENV || "development",
  });
});

// Root-level convenience redirects for verification and reset links
app.get("/verify-email", (req, res) => {
  const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";
  const appBase = (process.env.APP_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
  return res.redirect(`${appBase}/verify-email?token=${encodeURIComponent(token)}`);
});

app.get("/reset-password", (req, res) => {
  const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";
  const appBase = (process.env.APP_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
  return res.redirect(`${appBase}/reset-password?token=${encodeURIComponent(token)}`);
});

app.use("/api/auth", authRoutes);
app.use("/api/auth", googleAuthRoutes);
app.use("/api/gmail", gmailRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/fx", fxRoutes);
app.use("/api/receipts", receiptRoutes);
app.use("/api/sms", smsRoutes);
app.use("/api/webhooks", webhookRoutes);
app.use("/api/bank", bankRoutes);
app.use("/api/upi", upiRoutes);
app.use("/api/usage", usageRoutes);

module.exports = app;
