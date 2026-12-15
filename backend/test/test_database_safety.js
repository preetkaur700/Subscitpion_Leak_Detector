const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { getDisposableTestDatabaseConfig } = require("./helpers/testDatabaseSafety");

const safeEnv = {
  NODE_ENV: "test",
  SUBSENSE_TEST_DB_HOST: "127.0.0.1",
  SUBSENSE_TEST_DB_PORT: "3306",
  SUBSENSE_TEST_DB_USER: "subsense_test_user",
  SUBSENSE_TEST_DB_PASSWORD: "synthetic-only",
  SUBSENSE_TEST_DB_NAME: "subsense_test_phase2",
  SUBSENSE_TEST_DB_DISPOSABLE: "I_CONFIRM_DISPOSABLE_TEST_DATABASE",
  // These must never be used as a fallback by the guard.
  DB_HOST: "production.example.invalid",
  DB_NAME: "production_database",
  DB_USER: "production_user",
  DB_PASSWORD: "not-used",
};

test("test database guard accepts only explicit local disposable configuration", () => {
  const config = getDisposableTestDatabaseConfig(safeEnv);
  assert.deepEqual(
    { host: config.host, port: config.port, database: config.database, user: config.user },
    { host: "127.0.0.1", port: 3306, database: "subsense_test_phase2", user: "subsense_test_user" }
  );
  assert.equal(config.password, "synthetic-only");
});

test("test database guard rejects missing explicit settings despite production DB_* values", () => {
  const env = { ...safeEnv };
  delete env.SUBSENSE_TEST_DB_HOST;
  assert.throws(() => getDisposableTestDatabaseConfig(env), /Missing explicit test database settings/);
});

test("test database guard rejects non-test runtime", () => {
  assert.throws(() => getDisposableTestDatabaseConfig({ ...safeEnv, NODE_ENV: "production" }), /NODE_ENV=test/);
});

test("test database guard rejects remote hosts and non-test database names", () => {
  assert.throws(() => getDisposableTestDatabaseConfig({ ...safeEnv, SUBSENSE_TEST_DB_HOST: "db.example.com" }), /local machine/);
  assert.throws(() => getDisposableTestDatabaseConfig({ ...safeEnv, SUBSENSE_TEST_DB_NAME: "production_database" }), /subsense_test_/);
  assert.throws(
    () => getDisposableTestDatabaseConfig({ ...safeEnv, SUBSENSE_TEST_DB_NAME: "subscription_leak_detector" }),
    /subsense_test_/
  );
});

test("test database guard requires explicit disposable confirmation", () => {
  assert.throws(() => getDisposableTestDatabaseConfig({ ...safeEnv, SUBSENSE_TEST_DB_DISPOSABLE: "true" }), /confirmation/);
});

test("database connection layer rejects normal DB_* configuration in test mode before connecting", () => {
  const childEnv = {
    NODE_ENV: "test",
    DB_HOST: "synthetic-production-host.invalid",
    DB_PORT: "3306",
    DB_USER: "synthetic-production-user",
    DB_PASSWORD: "synthetic-not-a-secret",
    DB_NAME: "subscription_leak_detector",
  };
  const result = spawnSync(
    process.execPath,
    ["-e", 'require("./src/config/db")'],
    { cwd: path.resolve(__dirname, ".."), env: childEnv, encoding: "utf8", timeout: 5000 }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing explicit test database settings/);
  assert.doesNotMatch(result.stderr, /ECONNREFUSED|ENOTFOUND|connect ETIMEDOUT/);
});
