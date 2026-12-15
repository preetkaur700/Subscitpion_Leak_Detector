/**
 * SubSense AI - Database Reset Execution Script
 *
 * Executes backend/scripts/reset_dev_database.sql against the configured MySQL database.
 * Also cleans up any orphaned receipt files stored in backend/storage/receipts.
 * Run with: node backend/scripts/reset_dev_database.js
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

async function runReset() {
  const sqlPath = path.join(__dirname, 'reset_dev_database.sql');
  const sqlContent = fs.readFileSync(sqlPath, 'utf8');

  console.log(`[DB Reset] Connecting to database '${process.env.DB_NAME || 'subscription_leak_detector'}' on ${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || 3306}...`);

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'subscription_leak_detector',
    port: Number(process.env.DB_PORT) || 3306,
    multipleStatements: true,
  });

  try {
    console.log('[DB Reset] Executing SQL script to delete all user records and reset auto-increment counters...');
    const [results] = await connection.query(sqlContent);

    // The final result set is the verification summary query
    const verificationResults = Array.isArray(results) ? results[results.length - 1] : results;
    console.log('\n==============================================');
    console.log('       LIVE DATABASE RESET VERIFICATION       ');
    console.log('==============================================');
    console.table(verificationResults);

    // Clean up physical uploaded receipt files in backend/storage/receipts
    const receiptsDir = path.resolve(__dirname, '../storage/receipts');
    if (fs.existsSync(receiptsDir)) {
      const files = fs.readdirSync(receiptsDir);
      let removedCount = 0;
      for (const file of files) {
        if (file.endsWith('.pdf') || file.endsWith('.png') || file.endsWith('.jpg') || file.endsWith('.jpeg')) {
          fs.unlinkSync(path.join(receiptsDir, file));
          removedCount++;
        }
      }
      console.log(`\n[Storage Reset] Cleaned up ${removedCount} physical uploaded receipt files from storage/receipts.`);
    }

    console.log('\n[DB Reset] SUCCESS: All user accounts, email/password records, and user data completely deleted!');
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  runReset().catch((err) => {
    console.error('[DB Reset Error]', err);
    process.exit(1);
  });
}

module.exports = { runReset };
