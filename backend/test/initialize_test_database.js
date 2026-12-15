const mysql = require("mysql2/promise");
const { getDisposableTestDatabaseConfig } = require("./helpers/testDatabaseSafety");

async function main() {
  // Validate only dedicated test variables before creating any connection.
  const testConfig = getDisposableTestDatabaseConfig(process.env);
  const probe = await mysql.createConnection(testConfig);
  try {
    const [rows] = await probe.query("SELECT DATABASE() AS database_name");
    const actualDatabase = rows[0]?.database_name;
    if (actualDatabase !== testConfig.database) {
      throw new Error("Connected database identity does not match the guarded test database name.");
    }
  } finally {
    await probe.end();
  }

  // The application initializer reads DB_* at module load. Populate those
  // values exclusively from the already validated test-only configuration.
  process.env.DB_HOST = testConfig.host;
  process.env.DB_PORT = String(testConfig.port);
  process.env.DB_USER = testConfig.user;
  process.env.DB_PASSWORD = testConfig.password;
  process.env.DB_NAME = testConfig.database;
  process.env.NODE_ENV = "test";

  const { initializeDatabase, pool } = require("../src/config/db");
  try {
    await initializeDatabase();
    console.log(`Initialized schema in verified disposable database: ${testConfig.database}`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(`Test database initialization stopped: ${error.message}`);
  process.exitCode = 1;
});
