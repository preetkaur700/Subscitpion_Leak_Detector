#!/usr/bin/env node
/*
 * Full application-data reset while preserving schema, migrations, and FX reference data.
 * Default is a read-only inventory. Actual reset requires both --execute and
 * --confirm=RESET_ALL_APPLICATION_DATA after explicit user approval.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
require('../node_modules/dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const mysql = require('../node_modules/mysql2/promise');

const CONFIRM = '--confirm=RESET_ALL_APPLICATION_DATA';
const PRESERVE_TABLES = ['exchange_rates', 'audit_migrations', 'schema_migrations'];
const EXPECTED = {
  audit_migrations: 6, bank_accounts: 4, bank_connections: 2, bank_consents: 2,
  bank_statement_imports: 0, bank_transactions: 278,
  bank_transactions_phase1_upi_backup_20261213: 278,
  bank_transactions_security_backup_20261213: 278,
  email_delivery_events: 0, email_otp_challenges: 0, email_suppressions: 0,
  email_verification_tokens: 0, exchange_rates: 996, gmail_connections: 4,
  historical_scan_jobs: 1, mobile_devices: 0, notifications: 32,
  password_reset_sessions: 0, password_reset_tokens: 0, payments: 48,
  payments_one_time_backup_20261213: 4, payments_phase1_upi_backup_20261213: 48,
  push_subscriptions: 0, receipts: 6, registration_sessions: 0, schema_migrations: 1,
  sessions: 24, sms_imports: 1, sms_scan_jobs: 0, source_connections: 0,
  subscription_usage_events: 0, subscription_usage_tracking: 2, subscriptions: 26,
  subscriptions_audit_backup_20261213: 581, subscriptions_phase1_upi_backup_20261213: 26,
  two_factor_backup_codes: 10, two_factor_login_challenges: 0,
  two_factor_security_events: 23, user_currencies: 0, user_source_preferences: 6, users: 6,
};
const DELETE_ORDER = [
  'subscription_usage_events', 'bank_transactions',
  'bank_transactions_phase1_upi_backup_20261213', 'bank_transactions_security_backup_20261213',
  'bank_statement_imports', 'bank_consents', 'bank_accounts', 'bank_connections',
  'email_otp_challenges', 'email_verification_tokens', 'email_delivery_events', 'email_suppressions',
  'historical_scan_jobs', 'mobile_devices', 'notifications', 'password_reset_sessions',
  'password_reset_tokens', 'registration_sessions', 'sessions', 'two_factor_backup_codes',
  'two_factor_login_challenges', 'two_factor_security_events', 'payments_one_time_backup_20261213',
  'payments_phase1_upi_backup_20261213', 'payments', 'receipts', 'sms_imports', 'sms_scan_jobs',
  'source_connections', 'subscription_usage_tracking', 'subscriptions_audit_backup_20261213',
  'subscriptions_phase1_upi_backup_20261213', 'subscriptions', 'push_subscriptions',
  'user_currencies', 'user_source_preferences', 'gmail_connections', 'users',
];
const RECEIPT_FILES = [
  'receipt_18_1796145013860_5183e9d2eba8.pdf',
  'receipt_18_1796145016554_ca917f476cb4.pdf',
  'receipt_18_1797184444028_2383bb6ea195.pdf',
  'receipt_18_1797184446742_e9e2da5d5870.pdf',
  'receipt_18_1797186041957_c75b9801a160.pdf',
  'receipt_18_1797186043583_36013d8cc02e.pdf',
  'receipt_18_1797186293530_0079317fa15d.pdf',
  'receipt_18_1797186294913_c02464187811.pdf',
  'receipt_18_1797186487957_a50fb44b218d.pdf',
  'receipt_18_1797186489222_d665dc74709e.pdf',
  'receipt_18_1797188207860_c8fb1e8935b9.pdf',
  'receipt_18_1797188208942_182edbddf326.pdf',
  'receipt_18_1797224294594_3beed5aff07e.pdf',
  'receipt_18_1797224296142_ce214767315a.pdf',
  'receipt_18_1797224824063_e945dbf65599.pdf',
  'receipt_18_1797224825122_b239a2666fdb.pdf',
];
const DATA_FILE = path.resolve(__dirname, '../data/sandbox/transactions.json');
const RECEIPT_DIR = path.resolve(__dirname, '../storage/receipts');
const TEST_LOG = path.resolve(__dirname, '../../testsprite_tests/tmp/mcp.log');
const TEST_LOG_EXPECTED = { bytes: 7251, sha256: 'b49d9032b5837e2514f4f29e5fad42ea1988f05b030614bce96647feac8cdcc3' };

function config() {
  return { host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'subscription_leak_detector', multipleStatements: false };
}
function hash(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function qid(identifier) {
  if (!/^[A-Za-z0-9_]+$/.test(identifier)) throw new Error('Invalid SQL identifier in fixed manifest');
  return `\`${identifier}\``;
}
async function tableCount(conn, table) {
  const [rows] = await conn.query(`SELECT COUNT(*) AS n FROM ${qid(table)}`);
  return Number(rows[0].n);
}
async function tableHash(conn, table) {
  const [rows] = await conn.query(`SELECT * FROM ${qid(table)} ORDER BY 1`);
  return { count: rows.length, hash: hash(JSON.stringify(rows)) };
}
function sandboxInfo(file = DATA_FILE) {
  const bytes = fs.readFileSync(file);
  const parsed = JSON.parse(bytes.toString('utf8'));
  return { bytes: bytes.length, sha256: hash(bytes), transactionRecords: Array.isArray(parsed.transactions) ? parsed.transactions.length : 0 };
}
function receiptInfo() {
  return RECEIPT_FILES.map(name => {
    const file = path.join(RECEIPT_DIR, name);
    const bytes = fs.readFileSync(file);
    return { name, bytes: bytes.length, sha256: hash(bytes) };
  });
}
function testLogInfo() {
  const bytes = fs.readFileSync(TEST_LOG);
  return { bytes: bytes.length, sha256: hash(bytes) };
}
async function inventory(conn) {
  const tables = {};
  const [actualTables] = await conn.query("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'");
  const actualNames = actualTables.map(r => r.TABLE_NAME || r.table_name).sort();
  const expectedNames = Object.keys(EXPECTED).sort();
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) throw new Error('Database table list differs from inspected manifest; re-audit before reset.');
  for (const table of actualNames) tables[table] = await tableCount(conn, table);
  return {
    schema: config().database,
    tables,
    totalRows: Object.values(tables).reduce((a, b) => a + b, 0),
    deleteRows: Object.entries(tables).filter(([name]) => !PRESERVE_TABLES.includes(name)).reduce((a, [, n]) => a + n, 0),
    preservedRows: Object.entries(tables).filter(([name]) => PRESERVE_TABLES.includes(name)).reduce((a, [, n]) => a + n, 0),
    sandboxFile: sandboxInfo(),
    receiptFiles: receiptInfo(),
    testRunnerLog: testLogInfo(),
  };
}
async function preservedHashes(conn) {
  const result = {};
  for (const table of PRESERVE_TABLES) result[table] = await tableHash(conn, table);
  return result;
}
function backupDatabase(dest) {
  return new Promise((resolve, reject) => {
    const cfg = config();
    const windowsDump = 'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe';
    const executable = process.env.MYSQLDUMP_PATH || (fs.existsSync(windowsDump) ? windowsDump : 'mysqldump');
    const args = ['--single-transaction', '--routines', '--triggers', '--events', '--hex-blob', '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', `--host=${cfg.host}`, `--port=${cfg.port}`, `--user=${cfg.user}`, cfg.database];
    const out = fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 });
    const child = spawn(executable, args, { env: { ...process.env, MYSQL_PWD: cfg.password || '' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let spawnError = null;
    child.stdout.pipe(out);
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', err => { spawnError = err; });
    child.on('close', code => out.end(() => {
      if (spawnError) return reject(new Error(`mysqldump could not start: ${spawnError.message}`));
      if (code !== 0) return reject(new Error(`mysqldump exited ${code}: ${stderr.slice(0, 1000)}`));
      try {
        const bytes = fs.readFileSync(dest);
        const sql = bytes.toString('utf8');
        if (!bytes.length || !sql.includes('CREATE TABLE') || !sql.includes('INSERT INTO')) throw new Error('Dump lacks expected schema/data statements.');
        resolve({ path: dest, bytes: bytes.length, sha256: hash(bytes), containsSchemaAndDataStatements: true });
      } catch (err) { reject(err); }
    }));
  });
}
function copyVerified(source, destination) {
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  const src = fs.readFileSync(source);
  const dest = fs.readFileSync(destination);
  if (!dest.length || !src.equals(dest)) throw new Error(`Backup copy verification failed for ${path.basename(source)}.`);
  return { name: path.basename(source), bytes: dest.length, sha256: hash(dest) };
}
function assertExpected(inventory) {
  const drift = Object.entries(EXPECTED).filter(([table, count]) => inventory.tables[table] !== count);
  if (drift.length) throw new Error(`Table counts changed since audit (${drift.map(([n]) => n).join(', ')}); re-audit.`);
  if (inventory.sandboxFile.transactionRecords !== 258) throw new Error('Sandbox transaction dataset count changed; re-audit.');
  if (inventory.receiptFiles.length !== 16 || inventory.receiptFiles.some(f => f.bytes !== 683)) throw new Error('Receipt file inventory changed; re-audit.');
  if (inventory.testRunnerLog.bytes !== TEST_LOG_EXPECTED.bytes || inventory.testRunnerLog.sha256 !== TEST_LOG_EXPECTED.sha256) throw new Error('Test runner log changed; re-audit.');
}

async function main() {
  const execute = process.argv.includes('--execute');
  if (execute && !process.argv.includes(CONFIRM)) throw new Error(`Reset requires --execute and ${CONFIRM}`);
  const conn = await mysql.createConnection(config());
  try {
    const before = await inventory(conn);
    console.log(JSON.stringify({ mode: execute ? 'EXECUTION_REQUESTED' : 'READ_ONLY', expected: EXPECTED, inventory: before }, null, 2));
    if (!execute) return;
    assertExpected(before);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupRoot = path.resolve(__dirname, `../backups/application_reset_${stamp}`);
    const receiptBackupDir = path.join(backupRoot, 'receipts');
    const testArtifactBackupDir = path.join(backupRoot, 'test_artifacts');
    fs.mkdirSync(receiptBackupDir, { recursive: true });
    fs.mkdirSync(testArtifactBackupDir, { recursive: true });
    const dbDump = await backupDatabase(path.join(backupRoot, 'subscription_leak_detector.sql'));
    const sandboxBackup = copyVerified(DATA_FILE, path.join(backupRoot, 'transactions.json'));
    const receiptBackups = receiptInfo().map(f => copyVerified(path.join(RECEIPT_DIR, f.name), path.join(receiptBackupDir, f.name)));
    const logBackup = copyVerified(TEST_LOG, path.join(testArtifactBackupDir, 'mcp.log'));
    const sandboxBackupCheck = sandboxInfo(path.join(backupRoot, 'transactions.json'));
    if (sandboxBackupCheck.transactionRecords !== 258) throw new Error('Sandbox file backup parse/count verification failed.');
    if (receiptBackups.length !== 16 || receiptBackups.some(f => !f.bytes || !f.sha256)) throw new Error('Receipt file backup verification failed.');
    console.log(JSON.stringify({ verifiedBackups: { database: dbDump, sandbox: sandboxBackup, receipts: receiptBackups, testRunnerLog: logBackup }, restoreTest: 'Not performed; requires an isolated MySQL instance.' }, null, 2));

    const hashesBefore = await preservedHashes(conn);
    let filesChanged = false;
    await conn.beginTransaction();
    try {
      for (const [table, expected] of Object.entries(EXPECTED)) {
        const current = await tableCount(conn, table);
        if (current !== expected) throw new Error(`Count changed for ${table} after backup; transaction rolled back.`);
        await conn.query(`SELECT * FROM ${qid(table)} FOR UPDATE`);
      }
      const deleted = {};
      for (const table of DELETE_ORDER) {
        const [result] = await conn.query(`DELETE FROM ${qid(table)}`);
        deleted[table] = Number(result.affectedRows);
        if (deleted[table] !== EXPECTED[table]) throw new Error(`Unexpected delete count for ${table}; rolling back.`);
      }
      for (const table of DELETE_ORDER) {
        const remaining = await tableCount(conn, table);
        if (remaining !== 0) throw new Error(`Rows remain in ${table}; rolling back.`);
      }
      const preservedAfter = await preservedHashes(conn);
      if (JSON.stringify(hashesBefore) !== JSON.stringify(preservedAfter)) throw new Error('Preserved reference/migration tables changed; rolling back.');

      // Empty the sandbox fixture in place so the provider continues to load normally.
      filesChanged = true;
      fs.writeFileSync(DATA_FILE, `${JSON.stringify({ version: 1, environment: 'sandbox', totalTransactions: 0, groundTruth: { expectedRecurring: [], expectedNonRecurringMerchants: [] }, transactions: [] }, null, 2)}\n`, { flag: 'w' });
      for (const name of RECEIPT_FILES) fs.unlinkSync(path.join(RECEIPT_DIR, name));
      fs.unlinkSync(TEST_LOG);
      if (sandboxInfo().transactionRecords !== 0 || RECEIPT_FILES.some(name => fs.existsSync(path.join(RECEIPT_DIR, name)))) throw new Error('Data files did not reach expected empty/removed state.');
      if (fs.existsSync(TEST_LOG)) throw new Error('Test runner log remains after cleanup.');

      const [fkRows] = await conn.query("SELECT table_name,column_name,referenced_table_name,referenced_column_name FROM information_schema.key_column_usage WHERE constraint_schema=DATABASE() AND referenced_table_name IS NOT NULL");
      const orphanResults = [];
      for (const fk of fkRows) {
        const child = qid(fk.TABLE_NAME || fk.table_name), childCol = qid(fk.COLUMN_NAME || fk.column_name);
        const parent = qid(fk.REFERENCED_TABLE_NAME || fk.referenced_table_name), parentCol = qid(fk.REFERENCED_COLUMN_NAME || fk.referenced_column_name);
        const [orphan] = await conn.query(`SELECT COUNT(*) n FROM ${child} c LEFT JOIN ${parent} p ON p.${parentCol}=c.${childCol} WHERE c.${childCol} IS NOT NULL AND p.${parentCol} IS NULL`);
        orphanResults.push({ table: fk.TABLE_NAME || fk.table_name, column: fk.COLUMN_NAME || fk.column_name, count: Number(orphan[0].n) });
      }
      if (orphanResults.some(x => x.count > 0)) throw new Error('Foreign-key orphan check failed; rolling back.');
      await conn.commit();
      console.log(JSON.stringify({ committed: true, deleted, preservedTables: preservedAfter, foreignKeyOrphans: orphanResults, backupRoot, sandboxTransactionsRemaining: 0, receiptFilesRemaining: 0 }, null, 2));
    } catch (err) {
      await conn.rollback();
      if (filesChanged) {
        fs.copyFileSync(path.join(backupRoot, 'transactions.json'), DATA_FILE);
        for (const name of RECEIPT_FILES) {
          const target = path.join(RECEIPT_DIR, name);
          if (!fs.existsSync(target)) fs.copyFileSync(path.join(receiptBackupDir, name), target, fs.constants.COPYFILE_EXCL);
        }
        if (!fs.existsSync(TEST_LOG)) fs.copyFileSync(path.join(testArtifactBackupDir, 'mcp.log'), TEST_LOG, fs.constants.COPYFILE_EXCL);
      }
      throw err;
    }
  } finally {
    await conn.end();
  }
}

main().catch(err => { console.error(`Reset stopped safely: ${err.message}`); process.exitCode = 1; });
