require("dotenv").config();

const app = require("./app");
const { initializeDatabase } = require("./config/db");
const { startBackgroundSync } = require("./services/gmailBackgroundSync");
const { validateEmailConfig, verifyConnection } = require("./services/emailService");

const PORT = process.env.PORT || 5000;

function validateEnvironmentSecurity() {
  const isProd = process.env.NODE_ENV === "production";
  const errors = [];

  if (!process.env.JWT_SECRET) {
    errors.push("JWT_SECRET must be set.");
  } else if (isProd && process.env.JWT_SECRET.length < 32) {
    errors.push("JWT_SECRET must be at least 32 characters long in production.");
  }

  if (isProd && !process.env.ENCRYPTION_KEY) {
    errors.push("ENCRYPTION_KEY must be set in production.");
  }

  if (isProd && !process.env.DB_PASSWORD) {
    errors.push("DB_PASSWORD must be configured in production.");
  }

  if (isProd && process.env.FRONTEND_URL && (process.env.FRONTEND_URL.includes("localhost") || process.env.FRONTEND_URL.includes("127.0.0.1"))) {
    console.warn("[Security] WARNING: FRONTEND_URL is pointing to localhost in production mode!");
  }

  if (isProd && process.env.REQUIRE_PRODUCTION_EMAIL === "true") {
    const emailCheck = validateEmailConfig();
    if (!emailCheck.valid) {
      errors.push(`Production email required (REQUIRE_PRODUCTION_EMAIL=true): ${emailCheck.errors.join(", ")}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Environment security configuration error:\n- ${errors.join("\n- ")}`);
  }
}

async function startServer() {
  try {
    validateEnvironmentSecurity();
    await initializeDatabase();
    console.log("MySQL connected and user table is ready");

    // Validate email service configuration without exposing secret credentials
    const emailStatus = validateEmailConfig();
    if (emailStatus.isConfigured) {
      console.log(
        `[EmailService] Configured with host: ${emailStatus.maskedConfig.host}:${emailStatus.maskedConfig.port} (secure: ${emailStatus.maskedConfig.secure})`
      );
      // Run non-blocking background connection probe
      verifyConnection()
        .then((probe) => {
          if (probe.ok) {
            console.log("[EmailService] SMTP provider connection & authentication verified.");
          } else {
            console.warn(`[EmailService] SMTP verification probe notice (${probe.reason}): ${probe.message}`);
          }
        })
        .catch((err) => {
          console.warn("[EmailService] SMTP background verification notice:", err.message);
        });
    } else {
      if (process.env.NODE_ENV === "production") {
        console.warn("[EmailService] CRITICAL WARNING: Running in production but SMTP credentials are not configured!");
      } else {
        console.log("[EmailService] Running in local development without SMTP credentials (emails will be skipped).");
      }
    }

    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      // Start background sync without blocking Express server
      startBackgroundSync();
    });
  } catch (error) {
    console.error(`Unable to start server: ${error.message}`);
    process.exit(1);
  }
}

startServer();
