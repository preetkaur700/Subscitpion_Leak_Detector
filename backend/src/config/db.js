const mysql = require("mysql2/promise");
const { getDisposableTestDatabaseConfig } = require("../../test/helpers/testDatabaseSafety");

const isTestRuntime = process.env.NODE_ENV === "test";
// In test mode, only the dedicated test variables are consulted. This throws
// synchronously before pool creation if configuration is absent or unsafe.
const disposableTestConfig = isTestRuntime ? getDisposableTestDatabaseConfig(process.env) : null;

const requiredSettings = ["DB_HOST", "DB_USER", "DB_NAME"];

function validateDatabaseConfig() {
  if (isTestRuntime) {
    // getDisposableTestDatabaseConfig already validated explicit test-only
    // settings. DB_* values are deliberately ignored in this mode.
    return;
  }

  const missing = requiredSettings.filter((name) => !process.env[name]);

  if (missing.length > 0) {
    throw new Error(`Missing database settings: ${missing.join(", ")}`);
  }
}

const rawPool = mysql.createPool({
  ...(isTestRuntime
    ? disposableTestConfig
    : {
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
      }),
  // Store and read timestamps as UTC. The client converts them to the
  // user's display timezone, avoiding AM/PM shifts from MySQL defaults.
  // Return DATE columns (e.g. next_billing_date) as calendar-only YYYY-MM-DD strings.
  timezone: "Z",
  dateStrings: ["DATE"],
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  connectTimeout: isTestRuntime
    ? disposableTestConfig.connectTimeout
    : Number(process.env.DB_CONNECT_TIMEOUT_MS || 10000),
});

// Prove the selected schema before exposing query/connection methods in test
// mode. All application services use this exported facade, so no test write
// can reach MySQL until SELECT DATABASE() has matched the guarded name.
const testDatabaseIdentityReady = isTestRuntime
  ? (async () => {
      let connection;
      try {
        connection = await rawPool.getConnection();
        const [rows] = await connection.query("SELECT DATABASE() AS database_name");
        if (rows[0]?.database_name !== disposableTestConfig.database) {
          throw new Error("Connected database identity does not match the guarded disposable test database.");
        }
      } finally {
        connection?.release();
      }
    })().catch(async (error) => {
      await rawPool.end().catch(() => {});
      throw error;
    })
  : Promise.resolve();

const pool = new Proxy(rawPool, {
  get(target, property) {
    const value = Reflect.get(target, property, target);
    if (property === "query" || property === "execute" || property === "getConnection") {
      return async (...args) => {
        if (isTestRuntime) await testDatabaseIdentityReady;
        return value.apply(target, args);
      };
    }
    if (property === "end") {
      return (...args) => value.apply(target, args);
    }
    return typeof value === "function" ? value.bind(target) : value;
  },
});

async function initializeDatabase() {
  validateDatabaseConfig();
  if (process.env.NODE_ENV === "production") {
    const { validateEncryptionKey } = require("../utils/encryption");
    validateEncryptionKey({ required: true });
  }

  const connection = await pool.getConnection();
  try {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(255) NOT NULL,
        password_hash VARCHAR(255) NULL,
        google_id VARCHAR(255) NULL,
        profile_picture TEXT NULL,
        refresh_token_encrypted TEXT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY users_email_unique (email),
        UNIQUE KEY users_google_id_unique (google_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Ensure upgrades below also work for a brand-new database.
    await connection.query(`
      CREATE TABLE IF NOT EXISTS payments (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id BIGINT UNSIGNED NOT NULL,
        payment_type VARCHAR(30) NOT NULL DEFAULT 'payment',
        service_name VARCHAR(255) NOT NULL DEFAULT 'Unknown',
        amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        currency VARCHAR(10) NOT NULL DEFAULT 'INR',
        billing_cycle VARCHAR(50) NULL,
        next_billing_date DATE NULL,
        payment_id VARCHAR(255) NULL,
        email_id VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY payments_user_email_unique (user_id, email_id),
        CONSTRAINT payments_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [paymentColumns] = await connection.query("SHOW COLUMNS FROM payments");
    const paymentColumnNames = new Set(paymentColumns.map((column) => column.Field));
    if (!paymentColumnNames.has("email_id")) {
      await connection.query("ALTER TABLE payments ADD COLUMN email_id VARCHAR(255) NULL");
    }
    if (!paymentColumnNames.has("payment_id")) {
      await connection.query("ALTER TABLE payments ADD COLUMN payment_id VARCHAR(255) NULL");
    }
    const [paymentIndexes] = await connection.query(
      "SHOW INDEX FROM payments WHERE Key_name IN ('payments_user_email_unique', 'payments_user_account_scope_email_unique')"
    );
    if (paymentIndexes.length === 0) {
      await connection.query("ALTER TABLE payments ADD UNIQUE KEY payments_user_email_unique (user_id, email_id)");
    }

    // Upgrade the earlier Google-only users table without removing existing data.
    const [columns] = await connection.query("SHOW COLUMNS FROM users");
    const columnNames = new Set(columns.map((column) => column.Field));
    // Existing installations may have used a signed INT/BIGINT primary key.
    // Foreign-key columns must match it exactly, so reuse MySQL's actual type.
    const userIdType = columns.find((column) => column.Field === "id")?.Type || "BIGINT UNSIGNED";

    if (!columnNames.has("name")) {
      await connection.query("ALTER TABLE users ADD COLUMN name VARCHAR(120) NULL AFTER id");
    }

    if (!columnNames.has("password_hash")) {
      await connection.query(
        "ALTER TABLE users ADD COLUMN password_hash VARCHAR(255) NULL AFTER email"
      );
    }

    if (!columnNames.has("profile_picture")) {
      await connection.query(
        "ALTER TABLE users ADD COLUMN profile_picture TEXT NULL AFTER google_id"
      );
    }

    if (!columnNames.has("updated_at")) {
      await connection.query(
        "ALTER TABLE users ADD COLUMN updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"
      );
    }

    if (!columnNames.has("gmail_last_synced_at")) {
      await connection.query(
        "ALTER TABLE users ADD COLUMN gmail_last_synced_at TIMESTAMP NULL DEFAULT NULL"
      );
    }

    if (!columnNames.has("gmail_email")) {
      await connection.query("ALTER TABLE users ADD COLUMN gmail_email VARCHAR(255) NULL AFTER gmail_last_synced_at");
    }

    const securityUpgrades = [
      ["email_verified", "TINYINT(1) NOT NULL DEFAULT 0"],
      ["failed_login_attempts", "TINYINT UNSIGNED NOT NULL DEFAULT 0"],
      ["locked_until", "DATETIME NULL DEFAULT NULL"],
      ["password_changed_at", "DATETIME NULL DEFAULT NULL"],
      ["two_factor_enabled", "TINYINT(1) NOT NULL DEFAULT 0"],
      ["two_factor_enabled_at", "DATETIME NULL"],
      ["two_factor_secret_encrypted", "TEXT NULL"],
      ["two_factor_pending_secret_encrypted", "TEXT NULL"],
      ["two_factor_pending_expires_at", "DATETIME NULL"],
      ["two_factor_pending_attempts", "TINYINT UNSIGNED NOT NULL DEFAULT 0"],
      ["two_factor_last_step", "BIGINT NULL"],
      ["two_factor_otp_send_count", "TINYINT UNSIGNED NOT NULL DEFAULT 0"],
      ["two_factor_otp_send_window_started_at", "DATETIME NULL"],
      ["two_factor_otp_failed_attempts", "TINYINT UNSIGNED NOT NULL DEFAULT 0"],
      ["two_factor_otp_failed_window_started_at", "DATETIME NULL"],
      ["gmail_sync_status", "VARCHAR(30) NOT NULL DEFAULT 'idle'"],
      ["gmail_last_error", "TEXT NULL DEFAULT NULL"],
      ["email_delivery_status", "VARCHAR(30) NOT NULL DEFAULT 'pending'"],
      ["email_bounce_reason", "VARCHAR(255) NULL DEFAULT NULL"],
      ["email_bounce_code", "VARCHAR(50) NULL DEFAULT NULL"],
      ["last_verification_sent_at", "DATETIME NULL DEFAULT NULL"],
      ["resend_count_hourly", "TINYINT UNSIGNED NOT NULL DEFAULT 0"],
      ["resend_window_start", "DATETIME NULL DEFAULT NULL"],
      ["last_email_message_id", "VARCHAR(255) NULL DEFAULT NULL"],
    ];
    for (const [name, definition] of securityUpgrades) {
      if (!columnNames.has(name)) await connection.query(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
    }

    // Google has already verified the identity behind Google Sign-In.
    await connection.query("UPDATE users SET email_verified = 1 WHERE google_id IS NOT NULL AND email_verified = 0");

    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        token_hash CHAR(64) NOT NULL,
        sendgrid_message_id VARCHAR(255) NULL,
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id), UNIQUE KEY verification_token_hash_unique (token_hash),
        KEY verification_user_id_index (user_id), KEY verification_expires_at_index (expires_at),
        KEY verification_sg_msg_id_index (sendgrid_message_id),
        CONSTRAINT verification_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [tokenCols] = await connection.query("SHOW COLUMNS FROM email_verification_tokens");
    const tokenColNames = new Set(tokenCols.map((c) => c.Field));
    if (!tokenColNames.has("sendgrid_message_id")) {
      await connection.query("ALTER TABLE email_verification_tokens ADD COLUMN sendgrid_message_id VARCHAR(255) NULL AFTER token_hash");
    }
    const [tokenIndexes] = await connection.query("SHOW INDEX FROM email_verification_tokens WHERE Key_name = 'verification_sg_msg_id_index'");
    if (tokenIndexes.length === 0) {
      await connection.query("ALTER TABLE email_verification_tokens ADD KEY verification_sg_msg_id_index (sendgrid_message_id)");
    }
    await connection.query(`
      CREATE TABLE IF NOT EXISTS registration_sessions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        reference_hash CHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY reg_sessions_ref_hash_unique (reference_hash),
        KEY reg_sessions_user_id_index (user_id),
        KEY reg_sessions_expires_at_index (expires_at),
        CONSTRAINT reg_sessions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_suppressions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        email VARCHAR(255) NOT NULL,
        reason VARCHAR(100) NOT NULL,
        bounce_code VARCHAR(50) NULL,
        source VARCHAR(50) NOT NULL DEFAULT 'sendgrid',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY email_suppressions_email_unique (email),
        KEY email_suppressions_reason_index (reason)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_delivery_events (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        sg_event_id VARCHAR(100) NULL,
        sg_message_id VARCHAR(100) NULL,
        email VARCHAR(255) NOT NULL,
        event VARCHAR(50) NOT NULL,
        bounce_classification VARCHAR(100) NULL,
        reason TEXT NULL,
        status VARCHAR(50) NULL,
        response TEXT NULL,
        payload JSON NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY email_delivery_events_sg_event_id_unique (sg_event_id),
        KEY email_delivery_events_email_index (email),
        KEY email_delivery_events_event_index (event)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        token_hash CHAR(64) NOT NULL,
        purpose VARCHAR(24) NOT NULL DEFAULT 'reset',
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id), UNIQUE KEY reset_token_hash_unique (token_hash),
        KEY reset_user_id_index (user_id), KEY reset_expires_at_index (expires_at),
        CONSTRAINT reset_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    const [passwordTokenColumns] = await connection.query("SHOW COLUMNS FROM password_reset_tokens");
    if (!passwordTokenColumns.some((column) => column.Field === "purpose")) {
      await connection.query("ALTER TABLE password_reset_tokens ADD COLUMN purpose VARCHAR(24) NOT NULL DEFAULT 'reset' AFTER token_hash");
    }
    await connection.query(`
      CREATE TABLE IF NOT EXISTS password_reset_sessions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        reference_hash CHAR(64) NOT NULL,
        status ENUM('pending', 'completed') NOT NULL DEFAULT 'pending',
        expires_at DATETIME NOT NULL,
        completed_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY reset_sessions_ref_hash_unique (reference_hash),
        KEY reset_sessions_user_id_index (user_id),
        KEY reset_sessions_expires_at_index (expires_at),
        CONSTRAINT reset_sessions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        id CHAR(36) NOT NULL,
        user_id ${userIdType} NOT NULL,
        refresh_token_hash CHAR(64) NOT NULL,
        device_name VARCHAR(160) NULL,
        ip_address VARCHAR(64) NULL,
        user_agent VARCHAR(512) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_used_at DATETIME NOT NULL,
        expires_at DATETIME NOT NULL,
        revoked_at DATETIME NULL DEFAULT NULL,
        PRIMARY KEY (id), KEY sessions_user_id_index (user_id), KEY sessions_expires_at_index (expires_at),
        CONSTRAINT sessions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS two_factor_backup_codes (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        code_hash CHAR(64) NOT NULL,
        used_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY two_factor_backup_hash_unique (user_id, code_hash),
        KEY two_factor_backup_user_used_index (user_id, used_at),
        CONSTRAINT two_factor_backup_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS two_factor_login_challenges (
        id CHAR(36) NOT NULL,
        user_id ${userIdType} NOT NULL,
        token_hash CHAR(64) NOT NULL,
        remember_me TINYINT(1) NOT NULL DEFAULT 0,
        attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY two_factor_challenge_token_unique (token_hash),
        KEY two_factor_challenge_user_expiry_index (user_id, expires_at),
        CONSTRAINT two_factor_challenge_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_otp_challenges (
        id CHAR(36) NOT NULL,
        user_id ${userIdType} NOT NULL,
        purpose ENUM('login', 'enable', 'disable') NOT NULL,
        token_hash CHAR(64) NOT NULL,
        otp_hash CHAR(64) NOT NULL,
        remember_me TINYINT(1) NOT NULL DEFAULT 0,
        attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
        resend_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
        resend_after DATETIME NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY email_otp_token_unique (token_hash),
        UNIQUE KEY email_otp_user_purpose_unique (user_id, purpose),
        KEY email_otp_expiry_index (expires_at),
        CONSTRAINT email_otp_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS two_factor_security_events (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        event_type VARCHAR(40) NOT NULL,
        ip_address VARCHAR(64) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY two_factor_events_user_created_index (user_id, created_at),
        CONSTRAINT two_factor_events_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS payments (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id BIGINT UNSIGNED NOT NULL,
        payment_type VARCHAR(30) NOT NULL DEFAULT 'payment',
        service_name VARCHAR(255) NOT NULL DEFAULT 'Unknown',
        amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        currency VARCHAR(10) NOT NULL DEFAULT 'INR',
        billing_cycle VARCHAR(50) NULL,
        next_billing_date DATE NULL,
        payment_id VARCHAR(255) NULL,
        email_id VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY payments_user_email_unique (user_id, email_id),
        CONSTRAINT payments_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [paymentColumnsAfterCreate] = await connection.query("SHOW COLUMNS FROM payments");
    const paymentColumnNamesAfterCreate = new Set(paymentColumnsAfterCreate.map((column) => column.Field));
    const paymentUpgrades = [
      ["source", "VARCHAR(30) NOT NULL DEFAULT 'gmail'"],
      ["category", "VARCHAR(80) NOT NULL DEFAULT 'Other'"],
      ["confidence", "TINYINT UNSIGNED NOT NULL DEFAULT 80"],
      ["ignored_at", "TIMESTAMP NULL DEFAULT NULL"],
      ["payment_date", "DATETIME NULL DEFAULT NULL"],
      ["payment_status", "VARCHAR(30) NOT NULL DEFAULT 'completed'"],
      ["subscription_status", "VARCHAR(20) NOT NULL DEFAULT 'active'"],
      ["gmail_account_email", "VARCHAR(255) NULL"],
      ["gmail_connection_id", "BIGINT UNSIGNED NULL"],
      ["normalized_merchant", "VARCHAR(255) NULL"],
      ["source_id", "VARCHAR(255) NULL"],
      ["provider_subscription_id", "VARCHAR(160) NULL DEFAULT NULL"],
      ["renewal_type", "VARCHAR(24) NULL DEFAULT NULL"],
      ["transaction_direction", "VARCHAR(24) NULL DEFAULT NULL"],
      ["bank_name", "VARCHAR(120) NULL DEFAULT NULL"],
      ["account_last4", "VARCHAR(8) NULL DEFAULT NULL"],
      ["transaction_fingerprint", "CHAR(64) NULL DEFAULT NULL"],
      ["related_payment_id", "BIGINT UNSIGNED NULL DEFAULT NULL"],
      ["metadata", "JSON NULL"],
      ["account_scope_key", `VARCHAR(320) GENERATED ALWAYS AS (
        CASE
          WHEN LOWER(source) = 'gmail' THEN
            CASE
              WHEN gmail_account_email IS NOT NULL AND gmail_account_email != '' THEN CONCAT('gmail-email:', LOWER(gmail_account_email))
              WHEN gmail_connection_id IS NOT NULL THEN CONCAT('gmail-connection:', gmail_connection_id)
              ELSE 'gmail-unassigned'
            END
          ELSE CONCAT('source:', LOWER(COALESCE(source, '')))
        END
      ) STORED`],
    ];
    for (const [name, definition] of paymentUpgrades) {
      if (!paymentColumnNamesAfterCreate.has(name)) {
        await connection.query(`ALTER TABLE payments ADD COLUMN ${name} ${definition}`);
      }
    }

    const [existingIndexes] = await connection.query("SHOW INDEX FROM payments");
    const indexNames = new Set(existingIndexes.map((i) => i.Key_name));
    if (!indexNames.has("payments_user_gmail_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_gmail_index (user_id, gmail_account_email)");
    }
    if (!indexNames.has("payments_user_conn_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_conn_index (user_id, gmail_connection_id)");
    }
    if (!indexNames.has("payments_user_account_scope_source_id_unique")) {
      await connection.query(
        "ALTER TABLE payments ADD UNIQUE KEY payments_user_account_scope_source_id_unique (user_id, account_scope_key, source_id)"
      );
    }
    if (!indexNames.has("payments_user_account_scope_email_unique")) {
      await connection.query(
        "ALTER TABLE payments ADD UNIQUE KEY payments_user_account_scope_email_unique (user_id, account_scope_key, email_id)"
      );
    }
    if (indexNames.has("payments_user_source_conn_source_id_unique")) {
      await connection.query("ALTER TABLE payments DROP INDEX payments_user_source_conn_source_id_unique");
    }
    if (indexNames.has("payments_user_conn_email_unique")) {
      await connection.query("ALTER TABLE payments DROP INDEX payments_user_conn_email_unique");
    }
    if (indexNames.has("payments_user_source_id_unique")) {
      await connection.query("ALTER TABLE payments DROP INDEX payments_user_source_id_unique");
    }
    if (indexNames.has("payments_user_email_unique")) {
      await connection.query("ALTER TABLE payments DROP INDEX payments_user_email_unique");
    }
    if (!indexNames.has("payments_user_status_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_status_index (user_id, payment_status)");
    }
    if (!indexNames.has("payments_user_fingerprint_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_fingerprint_index (user_id, transaction_fingerprint)");
    }
    if (!indexNames.has("payments_user_payment_id_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_payment_id_index (user_id, payment_id)");
    }

    await connection.query(`
      UPDATE payments
      SET payment_status = CASE
        WHEN category IN ('NEEDS_REVIEW', 'UNKNOWN') OR payment_type IN ('needs_review', 'unknown') THEN 'needs_review'
        WHEN category = 'FAILED' THEN 'failed'
        WHEN category = 'PENDING' THEN 'pending'
        WHEN category = 'UNPAID' THEN 'unpaid'
        WHEN category = 'TRIAL' THEN 'trial'
        ELSE 'completed'
      END
      WHERE payment_status IS NULL OR payment_status = ''
    `);

    // Backfill source_id from email_id or id for existing records
    await connection.query(`
      UPDATE payments
      SET source_id = email_id
      WHERE source_id IS NULL AND email_id IS NOT NULL AND email_id != ''
    `);
    await connection.query(`
      UPDATE payments
      SET source_id = CONCAT('manual_', id)
      WHERE source_id IS NULL AND source = 'manual'
    `);
    await connection.query(`
      UPDATE payments
      SET source_id = CONCAT('legacy_', id)
      WHERE source_id IS NULL
    `);

    // Backfill normalized_merchant dynamically using algorithmic normalization
    const { normalizeMerchantName } = require("../utils/merchantNormalizer");
    const [unnormalizedRows] = await connection.query(
      "SELECT id, service_name FROM payments WHERE normalized_merchant IS NULL OR normalized_merchant = ''"
    );
    for (const row of unnormalizedRows) {
      const norm = normalizeMerchantName(row.service_name);
      await connection.query("UPDATE payments SET normalized_merchant = ? WHERE id = ?", [norm, row.id]);
    }

    // Upgrade payment_type column if it was restricted to ENUM or defaulted to one_time_payment
    const paymentTypeCol = paymentColumnsAfterCreate.find((c) => c.Field === "payment_type");
    if (
      paymentTypeCol &&
      (paymentTypeCol.Type.startsWith("enum") || paymentTypeCol.Default === "one_time_payment")
    ) {
      await connection.query("ALTER TABLE payments MODIFY COLUMN payment_type VARCHAR(30) NOT NULL DEFAULT 'payment'");
    }

    if (!indexNames.has("payments_user_type_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_type_index (user_id, payment_type)");
    }
    if (!indexNames.has("payments_user_cat_index")) {
      await connection.query("ALTER TABLE payments ADD KEY payments_user_cat_index (user_id, category)");
    }

    // Standardize existing payments categories to match classification
    await connection.query(`
      UPDATE payments
      SET category = 'PAYMENT'
      WHERE payment_type = 'payment' AND (category = 'Other' OR category IS NULL OR category = '')
    `);
    await connection.query(`
      UPDATE payments
      SET category = 'SUBSCRIPTION'
      WHERE payment_type = 'subscription' AND (category = 'Other' OR category IS NULL OR category = '')
    `);

    // -------------------------------------------------------------
    // Separate Subscriptions Entity Table
    // -------------------------------------------------------------
    await connection.query(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        service_name VARCHAR(255) NOT NULL,
        normalized_merchant VARCHAR(255) NOT NULL,
        amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        currency VARCHAR(10) NOT NULL DEFAULT 'INR',
        billing_cycle VARCHAR(50) NULL,
        next_billing_date DATE NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'active',
        source VARCHAR(30) NOT NULL DEFAULT 'gmail',
        source_id VARCHAR(255) NULL,
        gmail_account_email VARCHAR(255) NULL,
        gmail_connection_id BIGINT UNSIGNED NULL,
        account_scope_key VARCHAR(320) GENERATED ALWAYS AS (
          CASE
            WHEN LOWER(source) = 'gmail' THEN
              CASE
                WHEN gmail_account_email IS NOT NULL AND gmail_account_email != '' THEN CONCAT('gmail-email:', LOWER(gmail_account_email))
                WHEN gmail_connection_id IS NOT NULL THEN CONCAT('gmail-connection:', gmail_connection_id)
                ELSE 'gmail-unassigned'
              END
            ELSE CONCAT('source:', LOWER(COALESCE(source, '')))
          END
        ) STORED,
        last_payment_date DATETIME NULL,
        last_payment_id VARCHAR(255) NULL,
        last_email_id VARCHAR(255) NULL,
        category VARCHAR(80) NOT NULL DEFAULT 'SUBSCRIPTION',
        confidence TINYINT UNSIGNED NOT NULL DEFAULT 90,
        metadata JSON NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY subscriptions_user_account_scope_merchant_index (user_id, account_scope_key, normalized_merchant),
        KEY subscriptions_user_id_index (user_id),
        KEY subscriptions_user_status_index (user_id, status),
        CONSTRAINT subscriptions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [subscriptionColumns] = await connection.query("SHOW COLUMNS FROM subscriptions");
    const subscriptionColumnNames = new Set(subscriptionColumns.map((column) => column.Field));
    const subscriptionStatusCol = subscriptionColumns.find((c) => c.Field === "status");
    if (subscriptionStatusCol && /varchar\((\d+)\)/i.test(subscriptionStatusCol.Type)) {
      const len = Number(subscriptionStatusCol.Type.match(/varchar\((\d+)\)/i)[1]);
      if (len < 30) {
        await connection.query("ALTER TABLE subscriptions MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'active'");
      }
    }
    const historicalSubUpgrades = [
      ["historical_source", "VARCHAR(40) NULL DEFAULT NULL"],
      ["first_detected_at", "DATETIME NULL DEFAULT NULL"],
      ["last_detected_at", "DATETIME NULL DEFAULT NULL"],
      ["cancellation_date", "DATETIME NULL DEFAULT NULL"],
      ["cancellation_evidence", "VARCHAR(500) NULL DEFAULT NULL"],
      ["status_confidence", "TINYINT UNSIGNED NULL DEFAULT NULL"],
      ["status_verified_at", "DATETIME NULL DEFAULT NULL"],
      ["status_evidence", "JSON NULL"],
      ["historical_email_ids", "JSON NULL"],
      ["provider_subscription_id", "VARCHAR(160) NULL DEFAULT NULL"],
      ["plan_name", "VARCHAR(180) NULL DEFAULT NULL"],
      ["renewal_type", "VARCHAR(24) NOT NULL DEFAULT 'not_detected'"],
      ["sources_json", "JSON NULL"],
      ["evidence_summary", "VARCHAR(500) NULL DEFAULT NULL"],
    ];
    for (const [colName, colDef] of historicalSubUpgrades) {
      if (!subscriptionColumnNames.has(colName)) {
        await connection.query(`ALTER TABLE subscriptions ADD COLUMN ${colName} ${colDef}`);
      }
    }
    if (!subscriptionColumnNames.has("account_scope_key")) {
      await connection.query(`
        ALTER TABLE subscriptions ADD COLUMN account_scope_key VARCHAR(320) GENERATED ALWAYS AS (
          CASE
            WHEN LOWER(source) = 'gmail' THEN
              CASE
                WHEN gmail_account_email IS NOT NULL AND gmail_account_email != '' THEN CONCAT('gmail-email:', LOWER(gmail_account_email))
                WHEN gmail_connection_id IS NOT NULL THEN CONCAT('gmail-connection:', gmail_connection_id)
                ELSE 'gmail-unassigned'
              END
            ELSE CONCAT('source:', LOWER(COALESCE(source, '')))
          END
        ) STORED
      `);
    }
    const [subscriptionIndexes] = await connection.query("SHOW INDEX FROM subscriptions");
    const subscriptionIndexNames = new Set(subscriptionIndexes.map((index) => index.Key_name));
    // Existing users can have multiple legitimate subscription rows for the
    // same merchant (including manual and receipt records). Keep those rows
    // and use a non-unique index for account-scoped lookups.
    if (subscriptionIndexNames.has("subscriptions_user_account_scope_merchant_unique")) {
      await connection.query("ALTER TABLE subscriptions DROP INDEX subscriptions_user_account_scope_merchant_unique");
    }
    if (!subscriptionIndexNames.has("subscriptions_user_account_scope_merchant_index")) {
      await connection.query(
        "ALTER TABLE subscriptions ADD KEY subscriptions_user_account_scope_merchant_index (user_id, account_scope_key, normalized_merchant)"
      );
    }
    if (subscriptionIndexNames.has("subscriptions_user_source_conn_merchant_unique")) {
      await connection.query("ALTER TABLE subscriptions DROP INDEX subscriptions_user_source_conn_merchant_unique");
    }
    if (subscriptionIndexNames.has("subscriptions_user_merchant_unique")) {
      await connection.query("ALTER TABLE subscriptions DROP INDEX subscriptions_user_merchant_unique");
    }

    // Usage entries are separate from payment history and remain user scoped.
    await connection.query(`
      CREATE TABLE IF NOT EXISTS subscription_usage_tracking (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        subscription_id BIGINT UNSIGNED NOT NULL,
        source VARCHAR(32) NOT NULL DEFAULT 'browser_extension',
        enabled TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_seen_at TIMESTAMP NULL,
        active_minutes INT UNSIGNED NOT NULL DEFAULT 0,
        enabled_since TIMESTAMP NULL,
        connection_token_id VARCHAR(64) NULL,
        manual_usage_days TINYINT UNSIGNED NULL,
        manual_last_used_date DATE NULL,
        manual_updated_at TIMESTAMP NULL,
        PRIMARY KEY (id),
        UNIQUE KEY subscription_usage_tracking_user_subscription_source (user_id, subscription_id, source),
        UNIQUE KEY subscription_usage_tracking_id_user_unique (id, user_id),
        KEY subscription_usage_tracking_user_index (user_id, enabled),
        CONSTRAINT subscription_usage_tracking_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT subscription_usage_tracking_subscription_fk FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS subscription_usage_events (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        tracking_id BIGINT UNSIGNED NOT NULL,
        user_id ${userIdType} NOT NULL,
        activity_date DATE NOT NULL,
        active_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        domain VARCHAR(190) NOT NULL DEFAULT '',
        event_key VARCHAR(80) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY subscription_usage_event_tracking_date_index (tracking_id, activity_date),
        KEY subscription_usage_event_user_date_index (user_id, activity_date),
        CONSTRAINT subscription_usage_event_tracking_user_fk FOREIGN KEY (tracking_id, user_id)
          REFERENCES subscription_usage_tracking(id, user_id) ON DELETE CASCADE,
        CONSTRAINT subscription_usage_event_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS subscription_usage_coverage (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        tracking_id BIGINT UNSIGNED NOT NULL,
        user_id ${userIdType} NOT NULL,
        coverage_date DATE NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY subscription_usage_coverage_tracking_date_unique (tracking_id, coverage_date),
        KEY subscription_usage_coverage_user_date_index (user_id, coverage_date),
        CONSTRAINT subscription_usage_coverage_tracking_user_fk FOREIGN KEY (tracking_id, user_id)
          REFERENCES subscription_usage_tracking(id, user_id) ON DELETE CASCADE,
        CONSTRAINT subscription_usage_coverage_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    // Upgrade databases created before automatic browser tracking.
    const [usageTrackingCols] = await connection.query("SHOW COLUMNS FROM subscription_usage_tracking");
    const usageTrackingNames = new Set(usageTrackingCols.map((column) => column.Field));
    if (!usageTrackingNames.has("last_seen_at")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN last_seen_at TIMESTAMP NULL");
    if (!usageTrackingNames.has("active_minutes")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN active_minutes INT UNSIGNED NOT NULL DEFAULT 0");
    if (!usageTrackingNames.has("enabled_since")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN enabled_since TIMESTAMP NULL");
    if (!usageTrackingNames.has("connection_token_id")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN connection_token_id VARCHAR(64) NULL");
    if (!usageTrackingNames.has("manual_usage_days")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN manual_usage_days TINYINT UNSIGNED NULL");
    if (!usageTrackingNames.has("manual_last_used_date")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN manual_last_used_date DATE NULL");
    if (!usageTrackingNames.has("manual_updated_at")) await connection.query("ALTER TABLE subscription_usage_tracking ADD COLUMN manual_updated_at TIMESTAMP NULL");
    await connection.query("UPDATE subscription_usage_tracking SET enabled_since = created_at WHERE enabled = 1 AND source = 'browser_extension' AND enabled_since IS NULL");
    const [usageEventCols] = await connection.query("SHOW COLUMNS FROM subscription_usage_events");
    const usageEventNames = new Set(usageEventCols.map((column) => column.Field));
    if (!usageEventNames.has("active_minutes")) await connection.query("ALTER TABLE subscription_usage_events ADD COLUMN active_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0");
    if (!usageEventNames.has("domain")) await connection.query("ALTER TABLE subscription_usage_events ADD COLUMN domain VARCHAR(190) NOT NULL DEFAULT ''");
    if (!usageEventNames.has("event_key")) await connection.query("ALTER TABLE subscription_usage_events ADD COLUMN event_key VARCHAR(80) NULL");
    const [usageEventIndexes] = await connection.query("SHOW INDEX FROM subscription_usage_events WHERE Key_name = 'subscription_usage_event_key_unique'");
    if (!usageEventIndexes.length) await connection.query("ALTER TABLE subscription_usage_events ADD UNIQUE KEY subscription_usage_event_key_unique (user_id, event_key)");

    // Idempotent initial backfill of subscriptions from existing recurring payments
    await connection.query(`
      INSERT IGNORE INTO subscriptions (
        user_id, service_name, normalized_merchant, amount, currency, billing_cycle,
        next_billing_date, status, source, source_id, gmail_account_email, gmail_connection_id,
        last_payment_date, last_payment_id, last_email_id, category, confidence, metadata, created_at
      )
      SELECT 
        p.user_id, p.service_name, p.normalized_merchant, p.amount, p.currency, p.billing_cycle,
        p.next_billing_date, p.subscription_status, p.source, p.source_id, p.gmail_account_email, p.gmail_connection_id,
        p.payment_date, p.payment_id, p.email_id, 'SUBSCRIPTION', p.confidence, p.metadata, p.created_at
      FROM payments p
      INNER JOIN (
        SELECT user_id, account_scope_key, normalized_merchant, MAX(id) as max_id
        FROM payments
        WHERE payment_type = 'subscription' AND payment_status = 'completed' AND normalized_merchant IS NOT NULL AND normalized_merchant != ''
        GROUP BY user_id, account_scope_key, normalized_merchant
      ) latest ON p.id = latest.max_id AND p.account_scope_key = latest.account_scope_key
      WHERE NOT EXISTS (
        SELECT 1 FROM subscriptions s
        WHERE s.user_id = p.user_id
          AND s.account_scope_key COLLATE utf8mb4_unicode_ci = p.account_scope_key COLLATE utf8mb4_unicode_ci
          AND s.normalized_merchant COLLATE utf8mb4_unicode_ci = p.normalized_merchant COLLATE utf8mb4_unicode_ci
      )
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS gmail_connections (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        email VARCHAR(255) NOT NULL,
        refresh_token_encrypted TEXT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        sync_status VARCHAR(30) NOT NULL DEFAULT 'idle',
        last_synced_at TIMESTAMP NULL DEFAULT NULL,
        last_error TEXT NULL DEFAULT NULL,
        detection_version VARCHAR(32) NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY gmail_connections_user_email_unique (user_id, email),
        KEY gmail_connections_user_id_index (user_id),
        CONSTRAINT gmail_connections_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `);

    const [gcCols] = await connection.query("SHOW COLUMNS FROM gmail_connections");
    const gcColNames = new Set(gcCols.map((c) => c.Field));
    if (!gcColNames.has("detection_version")) {
      await connection.query("ALTER TABLE gmail_connections ADD COLUMN detection_version VARCHAR(32) NULL DEFAULT NULL");
    }


    // Sync existing users' active Gmail connections into gmail_connections table
    await connection.query(`
      INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, last_synced_at, last_error)
      SELECT id, gmail_email, refresh_token_encrypted, 1, COALESCE(gmail_sync_status, 'active'), gmail_last_synced_at, gmail_last_error
      FROM users
      WHERE gmail_email IS NOT NULL AND refresh_token_encrypted IS NOT NULL
      ON DUPLICATE KEY UPDATE
        refresh_token_encrypted = VALUES(refresh_token_encrypted),
        is_active = 1,
        sync_status = VALUES(sync_status),
        last_synced_at = VALUES(last_synced_at)
    `);



    // Populate ownership only from exact mailbox metadata stored on each row.
    await connection.query(`
      UPDATE payments p
      JOIN gmail_connections gc ON p.user_id = gc.user_id
       AND LOWER(p.gmail_account_email) COLLATE utf8mb4_unicode_ci = LOWER(gc.email) COLLATE utf8mb4_unicode_ci
      SET p.gmail_connection_id = gc.id
      WHERE p.gmail_connection_id IS NULL AND p.gmail_account_email IS NOT NULL
    `);

    // A subscription may inherit explicit mailbox metadata from the payment
    // email it already references. Never guess from users.gmail_email.
    await connection.query(`
      UPDATE subscriptions s
      JOIN payments p ON p.user_id = s.user_id
       AND p.email_id COLLATE utf8mb4_unicode_ci = s.last_email_id COLLATE utf8mb4_unicode_ci
      SET s.gmail_account_email = p.gmail_account_email
      WHERE s.source = 'gmail'
        AND (s.gmail_account_email IS NULL OR s.gmail_account_email = '')
        AND p.gmail_account_email IS NOT NULL AND p.gmail_account_email != ''
    `);
    await connection.query(`
      UPDATE subscriptions s
      JOIN gmail_connections gc
        ON s.user_id = gc.user_id
       AND LOWER(s.gmail_account_email) COLLATE utf8mb4_unicode_ci = LOWER(gc.email) COLLATE utf8mb4_unicode_ci
      SET s.gmail_connection_id = gc.id
      WHERE s.source = 'gmail'
        AND s.gmail_connection_id IS NULL
        AND s.gmail_account_email IS NOT NULL
    `);

    const [[unownedPayments]] = await connection.query(
      "SELECT COUNT(*) AS count FROM payments WHERE source = 'gmail' AND gmail_connection_id IS NULL AND (gmail_account_email IS NULL OR gmail_account_email = '')"
    );
    const [[unownedSubscriptions]] = await connection.query(
      "SELECT COUNT(*) AS count FROM subscriptions WHERE source = 'gmail' AND gmail_connection_id IS NULL AND (gmail_account_email IS NULL OR gmail_account_email = '')"
    );
    if (Number(unownedPayments?.count) || Number(unownedSubscriptions?.count)) {
      console.warn(
        `[AccountIsolation] Ownership review required: ${unownedPayments.count} Gmail payment(s), ${unownedSubscriptions.count} Gmail subscription(s) have no reliable mailbox metadata and were left unchanged.`
      );
    }

    await connection.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        type VARCHAR(50) NOT NULL,
        title VARCHAR(255) NOT NULL,
        message TEXT NOT NULL,
        severity ENUM('info', 'warning', 'danger', 'success') NOT NULL DEFAULT 'info',
        related_payment_id BIGINT UNSIGNED NULL,
        subscription_ref VARCHAR(255) NULL,
        is_read TINYINT(1) NOT NULL DEFAULT 0,
        dedup_key VARCHAR(191) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY notifications_user_dedup_unique (user_id, dedup_key),
        KEY notifications_user_read_index (user_id, is_read, created_at),
        CONSTRAINT notifications_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -------------------------------------------------------------
    // Schema upgrades for Web Push, Gmail Webhook & Concurrent Sync
    // -------------------------------------------------------------
    const [connCols] = await connection.query("SHOW COLUMNS FROM gmail_connections");
    const connColNames = new Set(connCols.map((c) => c.Field));
    const connUpgrades = [
      ["history_id", "VARCHAR(64) NULL"],
      ["watch_expiration", "TIMESTAMP NULL DEFAULT NULL"],
      ["watch_resource_id", "VARCHAR(255) NULL"],
      ["last_webhook_at", "TIMESTAMP NULL DEFAULT NULL"],
      ["retry_after", "TIMESTAMP NULL DEFAULT NULL"],
      ["sync_attempts", "INT UNSIGNED NOT NULL DEFAULT 0"],
    ];
    for (const [colName, colDef] of connUpgrades) {
      if (!connColNames.has(colName)) {
        await connection.query(`ALTER TABLE gmail_connections ADD COLUMN ${colName} ${colDef}`);
      }
    }

    const [userCols] = await connection.query("SHOW COLUMNS FROM users");
    const userColNames = new Set(userCols.map((c) => c.Field));
    const userPushUpgrades = [
      ["browser_notifications_enabled", "TINYINT(1) NOT NULL DEFAULT 1"],
      ["gmail_history_id", "VARCHAR(64) NULL"],
      ["gmail_watch_expiration", "TIMESTAMP NULL DEFAULT NULL"],
      ["base_currency", "VARCHAR(10) NOT NULL DEFAULT 'INR'"],
    ];
    for (const [colName, colDef] of userPushUpgrades) {
      if (!userColNames.has(colName)) {
        await connection.query(`ALTER TABLE users ADD COLUMN ${colName} ${colDef}`);
      }
    }

    await connection.query(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        endpoint TEXT NOT NULL,
        p256dh VARCHAR(255) NOT NULL,
        auth VARCHAR(255) NOT NULL,
        user_agent VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY push_subscriptions_user_id_index (user_id),
        CONSTRAINT push_subscriptions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS exchange_rates (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        base_currency VARCHAR(10) NOT NULL,
        target_currency VARCHAR(10) NOT NULL,
        rate DECIMAL(18, 8) NOT NULL,
        rate_date DATE NOT NULL,
        source VARCHAR(50) NOT NULL DEFAULT 'open.er-api.com',
        fetched_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY exchange_rates_base_target_unique (base_currency, target_currency),
        KEY exchange_rates_base_fetched_index (base_currency, fetched_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS user_currencies (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        code VARCHAR(10) NOT NULL,
        name VARCHAR(100) NOT NULL,
        symbol VARCHAR(10) NOT NULL,
        decimal_precision TINYINT UNSIGNED NOT NULL DEFAULT 2,
        currency_type ENUM('iso', 'custom') NOT NULL DEFAULT 'custom',
        provider_supported TINYINT(1) NOT NULL DEFAULT 0,
        manual_rate DECIMAL(18, 8) NULL,
        rate_source VARCHAR(50) NOT NULL DEFAULT 'manual',
        rate_updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY unique_user_currency (user_id, code),
        KEY user_currencies_user_id_index (user_id),
        CONSTRAINT user_currencies_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -------------------------------------------------------------
    // Phase 3 Multi-Source Connection State Tracking
    // -------------------------------------------------------------
    await connection.query(`
      CREATE TABLE IF NOT EXISTS source_connections (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        source VARCHAR(50) NOT NULL,
        status ENUM('connected', 'not_connected', 'not_configured', 'error') NOT NULL DEFAULT 'not_connected',
        account_identifier VARCHAR(255) NULL,
        last_synced_at TIMESTAMP NULL DEFAULT NULL,
        last_error TEXT NULL DEFAULT NULL,
        sync_metadata JSON NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY source_connections_user_source_unique (user_id, source),
        KEY source_connections_user_id_index (user_id),
        CONSTRAINT source_connections_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS user_source_preferences (
        user_id ${userIdType} NOT NULL,
        selected_sources JSON NOT NULL,
        onboarding_completed_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id),
        CONSTRAINT user_source_preferences_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (migration_key VARCHAR(190) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    const [sourcePreferenceMigration] = await connection.query("SELECT migration_key FROM schema_migrations WHERE migration_key = ?", ["backfill_user_source_preferences_v1"]);
    if (!sourcePreferenceMigration.length) {
      // Mark accounts present during the one-time migration as already onboarded.
      await connection.query(`
        INSERT IGNORE INTO user_source_preferences (user_id, selected_sources, onboarding_completed_at)
        SELECT id, JSON_ARRAY(), UTC_TIMESTAMP() FROM users
      `);
      await connection.query("INSERT IGNORE INTO schema_migrations (migration_key) VALUES (?)", ["backfill_user_source_preferences_v1"]);
    }
    // -------------------------------------------------------------
    // Receipts Entity Table (Uploaded subscription & payment proof)
    // -------------------------------------------------------------
    await connection.query(`
      CREATE TABLE IF NOT EXISTS sms_imports (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        content_hash CHAR(64) NOT NULL,
        extracted_data JSON NOT NULL,
        original_extracted_data JSON NULL,
        field_corrections JSON NULL,
        sender_info VARCHAR(255) NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'awaiting_review',
        payment_id BIGINT UNSIGNED NULL,
        subscription_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY sms_import_user_hash_unique (user_id, content_hash),
        KEY sms_import_user_created_index (user_id, created_at),
        CONSTRAINT sms_import_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    const [smsImportColumns] = await connection.query("SHOW COLUMNS FROM sms_imports");
    const smsImportColumnNames = new Set(smsImportColumns.map((column) => column.Field));
    if (!smsImportColumnNames.has("original_extracted_data")) {
      await connection.query("ALTER TABLE sms_imports ADD COLUMN original_extracted_data JSON NULL");
      await connection.query("UPDATE sms_imports SET original_extracted_data = extracted_data WHERE original_extracted_data IS NULL");
    }
    if (!smsImportColumnNames.has("field_corrections")) {
      await connection.query("ALTER TABLE sms_imports ADD COLUMN field_corrections JSON NULL");
    }
    const smsImportUpgrades = [
      ["raw_text", "TEXT NULL"],
      ["fingerprint", "CHAR(64) NULL DEFAULT NULL"],
      ["parsing_method", "VARCHAR(40) NULL DEFAULT NULL"],
      ["batch_id", "VARCHAR(64) NULL DEFAULT NULL"],
      ["possible_matches_json", "JSON NULL"],
      ["device_id", "VARCHAR(128) NULL DEFAULT NULL"],
      ["ingest_mode", "VARCHAR(24) NULL DEFAULT NULL"],
      ["scan_job_id", "BIGINT UNSIGNED NULL DEFAULT NULL"],
    ];
    for (const [colName, colDef] of smsImportUpgrades) {
      if (!smsImportColumnNames.has(colName)) {
        await connection.query(`ALTER TABLE sms_imports ADD COLUMN ${colName} ${colDef}`);
      }
    }
    const [smsIndexes] = await connection.query("SHOW INDEX FROM sms_imports");
    const smsIndexNames = new Set(smsIndexes.map((idx) => idx.Key_name));
    if (!smsIndexNames.has("sms_import_user_fp_index")) {
      await connection.query("ALTER TABLE sms_imports ADD KEY sms_import_user_fp_index (user_id, fingerprint)");
    }
    if (!smsIndexNames.has("sms_import_user_scan_index")) {
      await connection.query("ALTER TABLE sms_imports ADD KEY sms_import_user_scan_index (user_id, scan_job_id)");
    }

    await connection.query(`
      CREATE TABLE IF NOT EXISTS mobile_devices (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        device_id VARCHAR(128) NOT NULL,
        device_name VARCHAR(120) NULL,
        platform VARCHAR(24) NOT NULL DEFAULT 'android',
        app_version VARCHAR(32) NULL,
        auto_sms_enabled TINYINT(1) NOT NULL DEFAULT 1,
        read_sms_granted TINYINT(1) NOT NULL DEFAULT 0,
        receive_sms_granted TINYINT(1) NOT NULL DEFAULT 0,
        last_sync_at DATETIME NULL DEFAULT NULL,
        revoked_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY mobile_devices_user_device_unique (user_id, device_id),
        KEY mobile_devices_user_idx (user_id, revoked_at),
        CONSTRAINT mobile_devices_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS sms_scan_jobs (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        device_id VARCHAR(128) NOT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'running',
        total_candidates INT NOT NULL DEFAULT 0,
        processed_count INT NOT NULL DEFAULT 0,
        saved_count INT NOT NULL DEFAULT 0,
        duplicate_count INT NOT NULL DEFAULT 0,
        needs_review_count INT NOT NULL DEFAULT 0,
        rejected_count INT NOT NULL DEFAULT 0,
        subscriptions_detected INT NOT NULL DEFAULT 0,
        lookback_days INT NOT NULL DEFAULT 365,
        last_batch_at DATETIME NULL DEFAULT NULL,
        completed_at DATETIME NULL DEFAULT NULL,
        error_message VARCHAR(255) NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY sms_scan_jobs_user_created_idx (user_id, created_at),
        KEY sms_scan_jobs_user_device_idx (user_id, device_id, status),
        CONSTRAINT sms_scan_jobs_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS receipts (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        original_filename VARCHAR(255) NOT NULL,
        storage_path VARCHAR(500) NOT NULL,
        mime_type VARCHAR(100) NOT NULL,
        file_size BIGINT UNSIGNED NOT NULL,
        file_hash VARCHAR(64) NOT NULL,
        extracted_data JSON NULL,
        merchant_name VARCHAR(255) NULL,
        amount DECIMAL(12,2) NULL,
        currency VARCHAR(10) NULL,
        invoice_reference VARCHAR(255) NULL,
        payment_date DATE NULL,
        billing_cycle VARCHAR(50) NULL,
        next_renewal_date DATE NULL,
        status ENUM('pending', 'processed', 'saved_subscription', 'saved_payment', 'saved_both', 'rejected') NOT NULL DEFAULT 'pending',
        saved_subscription_id BIGINT UNSIGNED NULL,
        saved_payment_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY receipts_user_idx (user_id),
        KEY receipts_user_hash_idx (user_id, file_hash),
        KEY receipts_user_ref_idx (user_id, invoice_reference),
        CONSTRAINT receipts_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -------------------------------------------------------------
    // Historical Subscription Recovery Scan Jobs Table
    // -------------------------------------------------------------
    await connection.query(`
      CREATE TABLE IF NOT EXISTS historical_scan_jobs (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        gmail_connection_id BIGINT UNSIGNED NULL,
        account_email VARCHAR(255) NULL,
        lookback_months INT NOT NULL DEFAULT 24,
        scan_start_date DATE NULL,
        scan_end_date DATE NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'queued',
        scanned_emails INT UNSIGNED NOT NULL DEFAULT 0,
        total_candidates INT UNSIGNED NOT NULL DEFAULT 0,
        matched_subscriptions INT UNSIGNED NOT NULL DEFAULT 0,
        new_payments_found INT UNSIGNED NOT NULL DEFAULT 0,
        retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
        error_code VARCHAR(64) NULL,
        error_message TEXT NULL,
        started_at DATETIME NULL,
        completed_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY historical_scan_jobs_user_status_idx (user_id, status),
        KEY historical_scan_jobs_user_conn_idx (user_id, gmail_connection_id, created_at),
        CONSTRAINT historical_scan_jobs_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -------------------------------------------------------------
    // Isolated Bank Account / Account Aggregator Integration Tables
    // -------------------------------------------------------------
    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_connections (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        provider VARCHAR(64) NOT NULL,
        mode VARCHAR(24) NOT NULL DEFAULT 'sandbox',
        external_reference VARCHAR(191) NOT NULL,
        provider_reference_encrypted TEXT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'Pending',
        last_synced_at DATETIME NULL DEFAULT NULL,
        last_error VARCHAR(255) NULL DEFAULT NULL,
        revoked_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY bank_connections_user_ext_ref_unique (user_id, external_reference),
        KEY bank_connections_user_status_idx (user_id, status),
        CONSTRAINT bank_connections_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_accounts (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        connection_id BIGINT UNSIGNED NOT NULL,
        user_id ${userIdType} NOT NULL,
        external_account_id VARCHAR(191) NOT NULL,
        masked_account_number VARCHAR(64) NOT NULL,
        account_type VARCHAR(32) NOT NULL DEFAULT 'Savings',
        bank_name VARCHAR(120) NOT NULL,
        is_selected TINYINT(1) NOT NULL DEFAULT 1,
        status VARCHAR(24) NOT NULL DEFAULT 'Active',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY bank_accounts_conn_ext_unique (connection_id, external_account_id),
        KEY bank_accounts_user_status_idx (user_id, status),
        CONSTRAINT bank_accounts_connection_fk FOREIGN KEY (connection_id) REFERENCES bank_connections(id) ON DELETE CASCADE,
        CONSTRAINT bank_accounts_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_consents (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        connection_id BIGINT UNSIGNED NOT NULL,
        user_id ${userIdType} NOT NULL,
        consent_reference VARCHAR(191) NOT NULL,
        purpose VARCHAR(255) NOT NULL,
        data_from DATE NOT NULL,
        data_to DATE NOT NULL,
        fetch_frequency VARCHAR(32) NOT NULL DEFAULT 'DAILY',
        status VARCHAR(24) NOT NULL DEFAULT 'Pending',
        expires_at DATETIME NOT NULL,
        revoked_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY bank_consents_user_ref_unique (user_id, consent_reference),
        KEY bank_consents_conn_status_idx (connection_id, status, expires_at),
        CONSTRAINT bank_consents_connection_fk FOREIGN KEY (connection_id) REFERENCES bank_connections(id) ON DELETE CASCADE,
        CONSTRAINT bank_consents_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_transactions (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        account_id BIGINT UNSIGNED NOT NULL,
        external_transaction_id VARCHAR(191) NOT NULL,
        merchant VARCHAR(191) NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        currency VARCHAR(10) NOT NULL DEFAULT 'INR',
        transaction_date DATE NOT NULL,
        direction VARCHAR(16) NOT NULL DEFAULT 'Debit',
        category VARCHAR(64) NOT NULL DEFAULT 'Other',
        transaction_hash CHAR(64) NOT NULL,
        source VARCHAR(24) NOT NULL DEFAULT 'Bank',
        environment VARCHAR(24) NOT NULL DEFAULT 'sandbox',
        payment_rail VARCHAR(24) NOT NULL DEFAULT 'OTHER',
        payment_status VARCHAR(24) NOT NULL DEFAULT 'completed',
        upi_reference VARCHAR(120) NULL DEFAULT NULL,
        upi_reference_hash CHAR(64) NULL DEFAULT NULL,
        upi_reference_encrypted TEXT NULL,
        upi_vpa VARCHAR(150) NULL DEFAULT NULL,
        upi_vpa_encrypted TEXT NULL,
        narration_summary VARCHAR(255) NULL DEFAULT NULL,
        narration_summary_encrypted TEXT NULL,
        recurring_classification VARCHAR(32) NULL DEFAULT NULL,
        merchant_needs_review TINYINT(1) NOT NULL DEFAULT 0,
        extraction_confidence TINYINT UNSIGNED NULL DEFAULT NULL,
        statement_import_id BIGINT UNSIGNED NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY bank_transactions_user_acct_ext_unique (user_id, account_id, external_transaction_id),
        UNIQUE KEY bank_transactions_user_hash_unique (user_id, transaction_hash),
        KEY bank_transactions_user_merchant_date_idx (user_id, merchant, transaction_date),
        KEY bank_transactions_user_rail_status_idx (user_id, payment_rail, payment_status, transaction_date),
        KEY bank_transactions_user_recurring_idx (user_id, recurring_classification),
        KEY bank_transactions_user_ref_hash_idx (user_id, upi_reference_hash),
        CONSTRAINT bank_transactions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT bank_transactions_account_fk FOREIGN KEY (account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [btCols] = await connection.query("SHOW COLUMNS FROM bank_transactions");
    const btColNames = new Set(btCols.map((c) => c.Field));
    const btUpgrades = [
      ["payment_rail", "VARCHAR(24) NOT NULL DEFAULT 'OTHER' AFTER environment"],
      ["payment_status", "VARCHAR(24) NOT NULL DEFAULT 'completed' AFTER payment_rail"],
      ["upi_reference", "VARCHAR(120) NULL DEFAULT NULL AFTER payment_status"],
      ["upi_reference_hash", "CHAR(64) NULL DEFAULT NULL AFTER upi_reference"],
      ["upi_reference_encrypted", "TEXT NULL AFTER upi_reference_hash"],
      ["upi_vpa", "VARCHAR(150) NULL DEFAULT NULL AFTER upi_reference_encrypted"],
      ["upi_vpa_encrypted", "TEXT NULL AFTER upi_vpa"],
      ["narration_summary", "VARCHAR(255) NULL DEFAULT NULL AFTER upi_vpa_encrypted"],
      ["narration_summary_encrypted", "TEXT NULL AFTER narration_summary"],
      ["recurring_classification", "VARCHAR(32) NULL DEFAULT NULL AFTER payment_status"],
      ["merchant_needs_review", "TINYINT(1) NOT NULL DEFAULT 0 AFTER recurring_classification"],
      ["extraction_confidence", "TINYINT UNSIGNED NULL DEFAULT NULL AFTER merchant_needs_review"],
      ["statement_import_id", "BIGINT UNSIGNED NULL DEFAULT NULL AFTER environment"],
    ];
    for (const [colName, colDef] of btUpgrades) {
      if (!btColNames.has(colName)) {
        await connection.query(`ALTER TABLE bank_transactions ADD COLUMN ${colName} ${colDef}`);
      }
    }
    const [btIdx] = await connection.query("SHOW INDEX FROM bank_transactions");
    const btIdxNames = new Set(btIdx.map((i) => i.Key_name));
    if (!btIdxNames.has("bank_transactions_user_rail_status_idx")) {
      await connection.query(
        "ALTER TABLE bank_transactions ADD KEY bank_transactions_user_rail_status_idx (user_id, payment_rail, payment_status, transaction_date)"
      );
    }
    if (!btIdxNames.has("bank_transactions_user_recurring_idx")) {
      await connection.query(
        "ALTER TABLE bank_transactions ADD KEY bank_transactions_user_recurring_idx (user_id, recurring_classification)"
      );
    }
    if (!btIdxNames.has("bank_transactions_user_ref_hash_idx")) {
      await connection.query(
        "ALTER TABLE bank_transactions ADD KEY bank_transactions_user_ref_hash_idx (user_id, upi_reference_hash)"
      );
    }
    if (!btIdxNames.has("bank_transactions_user_stmt_idx")) {
      await connection.query(
        "ALTER TABLE bank_transactions ADD KEY bank_transactions_user_stmt_idx (user_id, statement_import_id)"
      );
    }

    await connection.query(`
      CREATE TABLE IF NOT EXISTS bank_statement_imports (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id ${userIdType} NOT NULL,
        original_filename VARCHAR(255) NOT NULL,
        file_hash CHAR(64) NOT NULL,
        mime_type VARCHAR(120) NOT NULL,
        file_size BIGINT UNSIGNED NOT NULL,
        file_format VARCHAR(16) NOT NULL,
        bank_name VARCHAR(120) NULL DEFAULT NULL,
        account_last4 VARCHAR(8) NULL DEFAULT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
        total_parsed INT UNSIGNED NOT NULL DEFAULT 0,
        imported_count INT UNSIGNED NOT NULL DEFAULT 0,
        duplicate_count INT UNSIGNED NOT NULL DEFAULT 0,
        excluded_count INT UNSIGNED NOT NULL DEFAULT 0,
        warnings_json JSON NULL,
        parsed_preview_encrypted LONGTEXT NULL,
        expires_at DATETIME NOT NULL,
        imported_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY bank_statement_imports_user_status_idx (user_id, status, expires_at),
        KEY bank_statement_imports_user_hash_idx (user_id, file_hash),
        CONSTRAINT bank_statement_imports_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const { runDataAuditCorrectionMigration } = require("../services/dataAuditCorrectionService");
    await runDataAuditCorrectionMigration(connection);

    // One-time safe backfill of payment_rail and payment_status on pre-existing bank_transactions rows
    const [railMig] = await connection.query(
      "SELECT migration_key FROM audit_migrations WHERE migration_key = 'bank_transactions_rail_backfill_v1' LIMIT 1"
    );
    if (railMig.length === 0) {
      const { detectPaymentRail, normalizeBankPaymentStatus } = require("../modules/bankIntegration/bank.normalizer");
      let sandboxDescById = new Map();
      if (process.env.NODE_ENV !== "production") {
        try {
          const { loadSandboxDatasetFile } = require("../modules/bankIntegration/sandboxDataset");
          const ds = loadSandboxDatasetFile();
          sandboxDescById = new Map((ds.transactions || []).map((t) => [t.transactionId, t]));
        } catch {}
      }

      const [existingBt] = await connection.query(
        "SELECT id, external_transaction_id, merchant, direction, category, payment_rail, payment_status FROM bank_transactions"
      );
      let updatedCount = 0;
      for (const row of existingBt) {
        const sbxRow = sandboxDescById.get(row.external_transaction_id);
        const rail = detectPaymentRail({
          paymentRail: sbxRow?.paymentRail,
          narration: sbxRow?.description || row.merchant,
          merchant: row.merchant,
          categoryHint: row.category,
        });
        const status = normalizeBankPaymentStatus(
          { status: sbxRow?.status, narration: sbxRow?.description || "" },
          row.direction,
          row.category
        );
        const summary = sbxRow?.description ? String(sbxRow.description).slice(0, 255) : null;
        await connection.query(
          "UPDATE bank_transactions SET payment_rail = ?, payment_status = ?, narration_summary = COALESCE(narration_summary, ?) WHERE id = ?",
          [rail, status, summary, row.id]
        );
        updatedCount += 1;
      }
      await connection.query(
        "INSERT INTO audit_migrations (migration_key, report_json) VALUES ('bank_transactions_rail_backfill_v1', ?)",
        [JSON.stringify({ updatedCount })]
      );
    }

    // Safely migrate legacy one_time_payment / ONE_TIME rows with full table backup while preserving payment records
    const [removeOneTimeMig] = await connection.query(
      "SELECT migration_key FROM audit_migrations WHERE migration_key = 'remove_one_time_classification_v1' LIMIT 1"
    );
    if (removeOneTimeMig.length === 0) {
      await connection.query("DROP TABLE IF EXISTS payments_one_time_backup_20261213");
      await connection.query(`
        CREATE TABLE payments_one_time_backup_20261213 AS
        SELECT * FROM payments
        WHERE payment_type = 'one_time_payment' OR category = 'ONE_TIME'
      `);
      const [typeUpdate] = await connection.query(`
        UPDATE payments
        SET payment_type = 'payment'
        WHERE payment_type = 'one_time_payment'
      `);
      const [catUpdate] = await connection.query(`
        UPDATE payments
        SET category = 'PAYMENT'
        WHERE category = 'ONE_TIME'
      `);
      await connection.query(
        "INSERT INTO audit_migrations (migration_key, report_json) VALUES ('remove_one_time_classification_v1', ?)",
        [
          JSON.stringify({
            updatedPaymentTypes: typeUpdate?.affectedRows || 0,
            updatedCategories: catUpdate?.affectedRows || 0,
          }),
        ]
      );
    }

    // Phase 1 UPI Transaction Detection: create DB backups and run additive backfill
    // Preserves ALL existing payments and subscriptions records.
    const [phase1UpiMig] = await connection.query(
      "SELECT migration_key FROM audit_migrations WHERE migration_key = 'phase1_upi_transaction_detection_v1' LIMIT 1"
    );
    if (phase1UpiMig.length === 0) {
      await connection.query("DROP TABLE IF EXISTS bank_transactions_phase1_upi_backup_20261213");
      await connection.query("CREATE TABLE bank_transactions_phase1_upi_backup_20261213 AS SELECT * FROM bank_transactions");
      await connection.query("DROP TABLE IF EXISTS payments_phase1_upi_backup_20261213");
      await connection.query("CREATE TABLE payments_phase1_upi_backup_20261213 AS SELECT * FROM payments");
      await connection.query("DROP TABLE IF EXISTS subscriptions_phase1_upi_backup_20261213");
      await connection.query("CREATE TABLE subscriptions_phase1_upi_backup_20261213 AS SELECT * FROM subscriptions");

      const { parseUpiNarration, extractBankReference } = require("../modules/bankIntegration/bank.normalizer");
      const [upiRows] = await connection.query(
        "SELECT id, external_transaction_id, merchant, payment_rail, upi_reference, upi_vpa, narration_summary FROM bank_transactions"
      );
      let backfilledRefs = 0;
      for (const row of upiRows) {
        if (row.payment_rail === "UPI" && (!row.upi_reference || !row.upi_vpa)) {
          const parsed = parseUpiNarration(row.narration_summary || row.merchant || "");
          const ref = row.upi_reference || extractBankReference({
            upiReference: parsed.upiReference,
            narration: row.narration_summary || "",
            externalTransactionId: row.external_transaction_id,
          });
          const vpa = row.upi_vpa || parsed.upiVpa || null;
          if (ref !== row.upi_reference || vpa !== row.upi_vpa) {
            await connection.query(
              "UPDATE bank_transactions SET upi_reference = COALESCE(upi_reference, ?), upi_vpa = COALESCE(upi_vpa, ?) WHERE id = ?",
              [ref, vpa, row.id]
            );
            backfilledRefs += 1;
          }
        }
      }

      await connection.query(
        "INSERT INTO audit_migrations (migration_key, report_json) VALUES ('phase1_upi_transaction_detection_v1', ?)",
        [JSON.stringify({ backfilledRefs, backupTablesCreated: 3 })]
      );
    }

    // Phase 1 Security Hardening: backup bank_transactions, hash/mask/encrypt sensitive UPI fields idempotently
    const [secHardMig] = await connection.query(
      "SELECT migration_key FROM audit_migrations WHERE migration_key = 'phase1_upi_security_hardening_v1' LIMIT 1"
    );
    if (secHardMig.length === 0) {
      await connection.query("DROP TABLE IF EXISTS bank_transactions_security_backup_20261213");
      await connection.query(
        "CREATE TABLE bank_transactions_security_backup_20261213 AS SELECT * FROM bank_transactions"
      );

      const {
        hashReference,
        maskUpiReference,
        maskUpiVpa,
        redactBankNarration,
      } = require("../modules/bankIntegration/bank.normalizer");
      const { safeEncrypt } = require("../utils/encryption");

      const [existingRows] = await connection.query(
        `SELECT id, upi_reference, upi_reference_hash, upi_reference_encrypted,
                upi_vpa, upi_vpa_encrypted, narration_summary, narration_summary_encrypted
         FROM bank_transactions`
      );

      let hardenedCount = 0;
      for (const r of existingRows) {
        const rawRef = r.upi_reference && !String(r.upi_reference).startsWith("•") ? String(r.upi_reference) : null;
        const nextHash = r.upi_reference_hash || (rawRef ? hashReference(rawRef) : null);
        const nextRef = r.upi_reference ? maskUpiReference(r.upi_reference) : null;
        const nextRefEnc = r.upi_reference_encrypted || (rawRef ? safeEncrypt(rawRef) : null);

        const rawVpa = r.upi_vpa && !String(r.upi_vpa).includes("•") ? String(r.upi_vpa) : null;
        const nextVpa = r.upi_vpa ? maskUpiVpa(r.upi_vpa) : null;
        const nextVpaEnc = r.upi_vpa_encrypted || (rawVpa ? safeEncrypt(rawVpa) : null);

        const nextNarr = r.narration_summary ? redactBankNarration(r.narration_summary) : null;
        const nextNarrEnc = r.narration_summary_encrypted || (r.narration_summary ? safeEncrypt(r.narration_summary) : null);

        if (
          nextHash !== r.upi_reference_hash ||
          nextRef !== r.upi_reference ||
          nextRefEnc !== r.upi_reference_encrypted ||
          nextVpa !== r.upi_vpa ||
          nextVpaEnc !== r.upi_vpa_encrypted ||
          nextNarr !== r.narration_summary ||
          nextNarrEnc !== r.narration_summary_encrypted
        ) {
          await connection.query(
            `UPDATE bank_transactions
             SET upi_reference = ?, upi_reference_hash = ?, upi_reference_encrypted = ?,
                 upi_vpa = ?, upi_vpa_encrypted = ?, narration_summary = ?, narration_summary_encrypted = ?
             WHERE id = ?`,
            [nextRef, nextHash, nextRefEnc, nextVpa, nextVpaEnc, nextNarr, nextNarrEnc, r.id]
          );
          hardenedCount += 1;
        }
      }

      await connection.query(
        "INSERT INTO audit_migrations (migration_key, report_json) VALUES ('phase1_upi_security_hardening_v1', ?)",
        [JSON.stringify({ hardenedCount, backupTable: "bank_transactions_security_backup_20261213" })]
      );
    }
  } finally {
    connection.release();
  }
}

module.exports = { pool, initializeDatabase };
