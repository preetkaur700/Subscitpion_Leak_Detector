#!/usr/bin/env node
/*
 * Transaction dataset cleanup. Default behavior is read-only.
 * Execution requires --execute and --confirm=DELETE_ALL_TRANSACTION_DATASETS.
 * The confirmation flag is an additional safeguard; run only after user approval.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
require('../node_modules/dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const mysql = require('../node_modules/mysql2/promise');

const CONFIRM = '--confirm=DELETE_ALL_TRANSACTION_DATASETS';
const DATA_FILE = path.resolve(__dirname, '../data/sandbox/transactions.json');
const COUNTS = {
  bank_transactions: 278,
  payments: 48,
  bank_transactions_phase1_upi_backup_20261213: 278,
  bank_transactions_security_backup_20261213: 278,
  payments_phase1_upi_backup_20261213: 48,
  payments_one_time_backup_20261213: 4,
  sms_imports: 1,
  bank_statement_imports: 0,
  sandbox_json_transactions: 258,
  notifications_with_payment_link: 30,
};
const SPECIAL_COUNTS = new Set(['sandbox_json_transactions', 'notifications_with_payment_link']);
const TABLES = Object.keys(COUNTS).filter(name => !SPECIAL_COUNTS.has(name));
const DELETE_TABLES = TABLES.filter(name => !['sms_imports', 'bank_statement_imports'].includes(name));

function config() {
  return {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'subscription_leak_detector',
    multipleStatements: false,
  };
}

function sha(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function rowCount(conn, table) {
  if (!/^[a-z0-9_]+$/i.test(table)) throw new Error('Unexpected table name');
  const [rows] = await conn.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
  return Number(rows[0].n);
}

async function invariantHash(conn, table) {
  const [rows] = await conn.query(`SELECT * FROM \`${table}\` ORDER BY id`);
  return { count: rows.length, hash: sha(JSON.stringify(rows)) };
}

async function smsMetadataHash(conn) {
  const [rows] = await conn.query(`SELECT id,user_id,content_hash,sender_info,status,subscription_id,
    created_at,updated_at,fingerprint,parsing_method,batch_id,device_id,ingest_mode,scan_job_id
    FROM sms_imports ORDER BY id`);
  return { count: rows.length, hash: sha(JSON.stringify(rows)) };
}

function readSandboxFile() {
  const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  return { bytes: fs.statSync(DATA_FILE).size, transactions: Array.isArray(parsed.transactions) ? parsed.transactions.length : 0 };
}

async function snapshot(conn) {
  const counts = {};
  for (const table of TABLES) counts[table] = await rowCount(conn, table);
  const [sourceRows] = await conn.query('SELECT source, environment, COUNT(*) AS n FROM bank_transactions GROUP BY source, environment');
  const [paymentRows] = await conn.query('SELECT source, COUNT(*) AS n FROM payments GROUP BY source');
    const [totals] = await conn.query(`SELECT
    (SELECT COUNT(*) FROM users) users,
    (SELECT COUNT(*) FROM subscriptions) subscriptions,
    (SELECT COUNT(*) FROM bank_connections) bank_connections,
    (SELECT COUNT(*) FROM bank_accounts) bank_accounts,
    (SELECT COUNT(*) FROM bank_consents) bank_consents,
    (SELECT COUNT(*) FROM bank_statement_imports) bank_statement_imports,
    (SELECT COUNT(*) FROM gmail_connections) gmail_connections,
    (SELECT COUNT(*) FROM receipts) receipts,
    (SELECT COUNT(*) FROM sms_imports) sms_imports,
    (SELECT COUNT(*) FROM notifications) notifications,
    (SELECT COUNT(*) FROM notifications WHERE related_payment_id IS NOT NULL) notifications_with_payment_link`);
  const preserved = {};
  for (const table of ['users', 'subscriptions', 'gmail_connections', 'bank_connections', 'bank_accounts', 'bank_consents', 'bank_statement_imports', 'receipts', 'sms_imports']) {
    preserved[table] = await invariantHash(conn, table);
  }
  preserved.sms_import_metadata = await smsMetadataHash(conn);
  return {
    counts,
    sandboxFile: fs.existsSync(DATA_FILE) ? readSandboxFile() : { bytes: 0, transactions: 0 },
    bankSources: sourceRows.map(r => ({ source: r.source, environment: r.environment, count: Number(r.n) })),
    paymentSources: paymentRows.map(r => ({ source: r.source, count: Number(r.n) })),
    totals: Object.fromEntries(Object.entries(totals[0]).map(([k, v]) => [k, Number(v)])),
    preserved,
  };
}

function createVerifiedDump() {
  return new Promise((resolve, reject) => {
    const cfg = config();
    const backupDir = path.resolve(__dirname, '../backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `subscription_leak_detector_pre_transaction_cleanup_${stamp}.sql`;
    const file = path.join(backupDir, filename);
    const args = [
      '--single-transaction', '--routines', '--triggers', '--events', '--hex-blob',
      '--set-gtid-purged=OFF', '--default-character-set=utf8mb4',
      `--host=${cfg.host}`, `--port=${cfg.port}`, `--user=${cfg.user}`, cfg.database,
    ];
    const out = fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
    const windowsDump = 'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe';
    const dumpCommand = process.env.MYSQLDUMP_PATH || (fs.existsSync(windowsDump) ? windowsDump : 'mysqldump');
    const child = spawn(dumpCommand, args, { env: { ...process.env, MYSQL_PWD: cfg.password || '' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let spawnError = null;
    child.stdout.pipe(out);
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', err => { spawnError = err; });
    child.on('close', code => out.end(() => {
      if (spawnError) return reject(new Error(`mysqldump unavailable: ${spawnError.message}`));
      if (code !== 0) return reject(new Error(`mysqldump failed (${code}): ${stderr.slice(0, 1000)}`));
      try {
        const stat = fs.statSync(file);
        const sql = fs.readFileSync(file, 'utf8');
        if (!stat.size || !sql.includes('CREATE TABLE') || !sql.includes('INSERT INTO')) {
          return reject(new Error('Dump is empty or lacks expected schema/data SQL markers; no database deletion attempted.'));
        }
        resolve({ file, bytes: stat.size, sha256: sha(fs.readFileSync(file)) });
      } catch (err) { reject(err); }
    }));
  });
}

async function main() {
  throw new Error('Superseded by reset_application_data.js. This focused cleanup is intentionally disabled.');
  const execute = process.argv.includes('--execute');
  if (execute && !process.argv.includes(CONFIRM)) throw new Error(`Execution requires --execute and ${CONFIRM}`);
  const conn = await mysql.createConnection(config());
  try {
    const before = await snapshot(conn);
    console.log(JSON.stringify({ mode: execute ? 'EXECUTION_REQUESTED' : 'READ_ONLY', current: before, expectedDeletionCounts: COUNTS }, null, 2));
    if (!execute) return;

    const mismatches = Object.entries(COUNTS).filter(([table, expected]) => {
      const current = table === 'sandbox_json_transactions' ? before.sandboxFile.transactions : table === 'notifications_with_payment_link' ? before.totals.notifications_with_payment_link : before.counts[table];
      return current !== expected;
    });
    if (mismatches.length) throw new Error(`Counts differ from reviewed plan (${mismatches.map(([t]) => t).join(', ')}); no backups or deletion attempted. Re-audit.`);
    if (!fs.existsSync(DATA_FILE)) throw new Error('Sandbox JSON file is missing; re-audit first.');

    // Backups happen before any database or project-file mutation.
    const dump = await createVerifiedDump();
    const fileBackup = path.resolve(__dirname, `../backups/transactions_pre_cleanup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.copyFileSync(DATA_FILE, fileBackup, fs.constants.COPYFILE_EXCL);
    const backupBytes = fs.statSync(fileBackup).size;
    const originalHash = sha(fs.readFileSync(DATA_FILE));
    if (!backupBytes || backupBytes !== before.sandboxFile.bytes || sha(fs.readFileSync(fileBackup)) !== originalHash) {
      throw new Error('Sandbox dataset file backup verification failed; no database deletion attempted.');
    }
    const fileParsed = JSON.parse(fs.readFileSync(fileBackup, 'utf8'));
    if (!Array.isArray(fileParsed.transactions) || fileParsed.transactions.length !== COUNTS.sandbox_json_transactions) {
      throw new Error('Sandbox dataset backup could not be parsed or has a different row count.');
    }
    console.log(JSON.stringify({ verifiedBackups: [{ path: dump.file, bytes: dump.bytes, sha256: dump.sha256 }, { path: fileBackup, bytes: backupBytes, sha256: originalHash }] }, null, 2));

    let fileRemoved = false;
    await conn.beginTransaction();
    try {
      const lockedCounts = {};
      for (const table of TABLES) {
        const [rows] = await conn.query(`SELECT id FROM \`${table}\` FOR UPDATE`);
        lockedCounts[table] = rows.length;
      }
      const [notificationLocks] = await conn.query('SELECT id FROM notifications WHERE related_payment_id IS NOT NULL FOR UPDATE');
      lockedCounts.notifications_with_payment_link = notificationLocks.length;
      for (const [table, expected] of Object.entries(COUNTS)) {
        const actual = table === 'sandbox_json_transactions' ? before.sandboxFile.transactions : table === 'notifications_with_payment_link' ? lockedCounts[table] : lockedCounts[table];
        if (actual !== expected) throw new Error(`Locked row count changed for ${table}; rolling back.`);
      }

      const deleted = {};
      for (const table of DELETE_TABLES) {
        const [result] = await conn.query(`DELETE FROM \`${table}\``);
        deleted[table] = Number(result.affectedRows);
        if (deleted[table] !== COUNTS[table]) throw new Error(`Unexpected deleted count for ${table}; rolling back.`);
      }

      // Remove transaction payloads but retain SMS import/connection metadata and rows.
      const [smsResult] = await conn.query(`UPDATE sms_imports
        SET extracted_data=JSON_OBJECT(), original_extracted_data=NULL, field_corrections=NULL,
            raw_text=NULL, possible_matches_json=NULL, payment_id=NULL`);
      deleted.sms_import_payloads_cleared = Number(smsResult.affectedRows);
      const [notificationResult] = await conn.query('DELETE FROM notifications WHERE related_payment_id IS NOT NULL');
      deleted.notifications_with_payment_link = Number(notificationResult.affectedRows);
      if (deleted.notifications_with_payment_link !== COUNTS.notifications_with_payment_link) throw new Error('Unexpected related notification count; rolling back.');
      // Bank statement import metadata remains. Any retained parsed preview is transaction data.
      const [stmtResult] = await conn.query('UPDATE bank_statement_imports SET parsed_preview_encrypted=NULL WHERE parsed_preview_encrypted IS NOT NULL');
      deleted.bank_statement_previews_cleared = Number(stmtResult.affectedRows);

      // Keep the required fixture path for the sandbox provider, but empty its transaction dataset.
      fs.writeFileSync(DATA_FILE, `${JSON.stringify({ version: 1, environment: 'sandbox', totalTransactions: 0, groundTruth: { expectedRecurring: [], expectedNonRecurringMerchants: [] }, transactions: [] }, null, 2)}\n`, { flag: 'w' });
      fileRemoved = true;
      if (readSandboxFile().transactions !== 0) throw new Error('Sandbox dataset file is not empty after cleanup.');

      const after = await snapshot(conn);
      for (const table of ['users', 'subscriptions', 'gmail_connections', 'bank_connections', 'bank_accounts', 'bank_consents', 'bank_statement_imports', 'receipts']) {
        if (JSON.stringify(after.preserved[table]) !== JSON.stringify(before.preserved[table])) throw new Error(`Preserved table changed: ${table}`);
      }
      if (JSON.stringify(after.preserved.sms_import_metadata) !== JSON.stringify(before.preserved.sms_import_metadata)) throw new Error('SMS import metadata changed.');
      if (after.counts.bank_transactions !== 0 || after.counts.payments !== 0 || after.counts.bank_transactions_phase1_upi_backup_20261213 !== 0 || after.counts.bank_transactions_security_backup_20261213 !== 0 || after.counts.payments_phase1_upi_backup_20261213 !== 0 || after.counts.payments_one_time_backup_20261213 !== 0) {
        throw new Error('A transaction table is not empty after cleanup.');
      }
      const [orphans] = await conn.query(`SELECT
        (SELECT COUNT(*) FROM bank_transactions bt LEFT JOIN bank_accounts ba ON ba.id=bt.account_id WHERE ba.id IS NULL) bank_transaction_orphans,
        (SELECT COUNT(*) FROM payments p LEFT JOIN users u ON u.id=p.user_id WHERE u.id IS NULL) payment_user_orphans`);
      if (Number(orphans[0].bank_transaction_orphans) || Number(orphans[0].payment_user_orphans)) throw new Error('Foreign key/orphan verification failed.');
      await conn.commit();
      console.log(JSON.stringify({ committed: true, deleted, preservedCounts: after.totals, transactionTableCountsAfter: after.counts, sandboxDatasetFile: { path: DATA_FILE, remainingTransactions: after.sandboxFile.transactions }, backups: [dump, { file: fileBackup, bytes: backupBytes, sha256: originalHash }], foreignKeyChecks: orphans[0] }, null, 2));
    } catch (err) {
      await conn.rollback();
      if (fileRemoved && fs.existsSync(fileBackup)) fs.copyFileSync(fileBackup, DATA_FILE, fs.constants.COPYFILE_EXCL);
      throw err;
    }
  } finally {
    await conn.end();
  }
}

main().catch(err => { console.error(`Cleanup stopped safely: ${err.message}`); process.exitCode = 1; });

