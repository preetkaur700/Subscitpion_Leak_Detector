const REQUIRED_TEST_DB_ENV = [
  "SUBSENSE_TEST_DB_HOST",
  "SUBSENSE_TEST_DB_PORT",
  "SUBSENSE_TEST_DB_USER",
  "SUBSENSE_TEST_DB_NAME",
  "SUBSENSE_TEST_DB_DISPOSABLE",
];

/**
 * Returns an explicit test-only MySQL configuration or throws before any
 * database module is loaded. This helper intentionally never reads DB_* or
 * dotenv configuration, so there is no production-credential fallback.
 */
function getDisposableTestDatabaseConfig(env = process.env) {
  if (env.NODE_ENV !== "test") {
    throw new Error("Database integration tests require NODE_ENV=test.");
  }

  const missing = REQUIRED_TEST_DB_ENV.filter((key) => !String(env[key] || "").trim());
  if (missing.length) {
    throw new Error(`Missing explicit test database settings: ${missing.join(", ")}`);
  }

  if (env.SUBSENSE_TEST_DB_DISPOSABLE !== "I_CONFIRM_DISPOSABLE_TEST_DATABASE") {
    throw new Error("Test database disposable confirmation is missing or invalid.");
  }

  const host = String(env.SUBSENSE_TEST_DB_HOST).trim().toLowerCase();
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error("Disposable test database must be on the local machine.");
  }

  const database = String(env.SUBSENSE_TEST_DB_NAME).trim();
  if (!/^subsense_test_[a-z0-9_]+$/i.test(database)) {
    throw new Error("Test database name must begin with subsense_test_.");
  }

  const port = Number(env.SUBSENSE_TEST_DB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Test database port must be a valid TCP port.");
  }

  return {
    host,
    port,
    user: String(env.SUBSENSE_TEST_DB_USER),
    password: String(env.SUBSENSE_TEST_DB_PASSWORD || ""),
    database,
    timezone: "Z",
    dateStrings: ["DATE"],
    connectTimeout: 10000,
  };
}

module.exports = { getDisposableTestDatabaseConfig };
