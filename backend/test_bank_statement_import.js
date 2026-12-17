const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");
const XLSX = require("xlsx");

const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const {
  validateStatementFile,
  parsePdfStatementText,
  parseBankStatementUpload,
  MAX_STATEMENT_SIZE,
} = require("./src/modules/bankIntegration/bankStatementParser");
const { purgeExpiredStatementPreviews } = require("./src/modules/bankIntegration/bankStatementService");
const { decryptIfEncrypted } = require("./src/utils/encryption");

const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_test_jwt_secret_key_2026";

async function apiJson(baseUrl, urlPath, { method = "GET", token, body, formData } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let reqBody = undefined;
  if (formData) {
    reqBody = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    reqBody = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: reqBody });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

(async () => {
  let server;
  const createdUserIds = [];

  try {
    console.log("=================================================================");
    console.log("   WEBSITE BANK STATEMENT IMPORT (PHASE A) VERIFICATION SUITE    ");
    console.log("=================================================================");

    await initializeDatabase();

    // 1. File Security & MIME / Magic Byte Checks
    console.log("--- 1. Malicious File, MIME Spoofing & Limit Validation ---");
    assert.throws(
      () => validateStatementFile({ originalname: "evil.pdf", mimetype: "application/pdf", size: 100, buffer: Buffer.from("MZ\x90\x00evil") }),
      /Invalid PDF signature|unsafe binary/i
    );
    assert.throws(
      () => validateStatementFile({ originalname: "fake.xlsx", mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 100, buffer: Buffer.from("not-a-zip") }),
      /Invalid XLSX/i
    );
    assert.throws(
      () => validateStatementFile({ originalname: "xss.csv", mimetype: "text/csv", size: 100, buffer: Buffer.from("<html><script>alert(1)</script></html>") }),
      /HTML or script/i
    );
    assert.throws(
      () => validateStatementFile({ originalname: "big.csv", mimetype: "text/csv", size: MAX_STATEMENT_SIZE + 1, buffer: Buffer.from("Date,Narration,Debit\n") }),
      /exceeds the 5 MB/i
    );
    assert.throws(
      () => validateStatementFile({ originalname: "script.js", mimetype: "application/javascript", size: 30, buffer: Buffer.from("console.log(1)") }),
      /Unsupported file extension/i
    );

    // 2. Excel XLSX & XLS (BIFF8) Parsing + Serial Dates + Formula Sanitization
    console.log("--- 2. XLSX & XLS Workbook Parsing & Formula Sanitization ---");
    const sheetRows = [
      ["ICICI Bank Account Statement", "Account No: XXXX8812"],
      ["Transaction Date", "Value Date", "Particulars", "Chq./Ref.No.", "Amount", "Dr/Cr"],
      ["2026-09-10", "2026-09-10", "UPI/P2M/712345678901/SPOTIFY INDIA/spotify@okaxis", "712345678901", "119.00", "DR"],
      ["2026-10-10", "2026-10-10", "=CMD('evil')/UPI/P2M/712345678902/SPOTIFY/spotify@okaxis", "712345678902", "119.00", "DR"],
    ];
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(sheetRows);
    XLSX.utils.book_append_sheet(wb, ws, "Transactions");
    const xlsxBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const xlsBuf = XLSX.write(wb, { type: "buffer", bookType: "biff8" });

    const parsedXlsx = await parseBankStatementUpload({
      file: { originalname: "icici_stmt.xlsx", mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: xlsxBuf.length, buffer: xlsxBuf },
      userId: 900,
      accountId: 1,
    });
    assert.strictEqual(parsedXlsx.fileFormat, "xlsx");
    assert.strictEqual(parsedXlsx.bankName, "ICICI Bank");
    assert.strictEqual(parsedXlsx.accountLast4, "8812");
    assert.strictEqual(parsedXlsx.totalParsed, 2);
    assert.strictEqual(parsedXlsx.previewRows[0].paymentRail, "UPI");
    assert.strictEqual(parsedXlsx.previewRows[0].merchant, "Spotify");
    assert(!String(parsedXlsx.previewRows[1].narrationSummary || "").startsWith("="), "Formula injection stripped");

    const parsedXls = await parseBankStatementUpload({
      file: { originalname: "icici_stmt.xls", mimetype: "application/vnd.ms-excel", size: xlsBuf.length, buffer: xlsBuf },
      userId: 900,
      accountId: 1,
    });
    assert.strictEqual(parsedXls.fileFormat, "xls");
    assert.strictEqual(parsedXls.totalParsed, 2);

    // 3. Digital PDF Line Parsing
    console.log("--- 3. Digital PDF Statement Text Extraction Parsing ---");
    const samplePdfText = [
      "HDFC BANK STATEMENT - A/C NO: XXXXXXXX4421",
      "05/09/2026 05/09/2026 UPI/DR/811122223331/NETFLIX INDIA/netflix@okaxis 649.00 DR 12400.00",
      "06/09/2026 06/09/2026 UPI/CR/811122223332/REFUND/AMAZON 500.00 CR 12900.00",
    ].join("\n");
    const pdfRows = parsePdfStatementText(samplePdfText);
    assert.strictEqual(pdfRows.rows.length, 2);
    assert.strictEqual(pdfRows.rows[0].type, "DEBIT");
    assert.strictEqual(pdfRows.rows[0].amount, 649);
    assert.strictEqual(pdfRows.rows[1].type, "CREDIT");
    assert.strictEqual(pdfRows.rows[1].amount, 500);

    // 4. End-to-End HTTP CSV Upload -> Review Edit & Exclude -> Confirm -> Dedup -> Retention Purge
    console.log("--- 4. End-to-End CSV Upload, Review Screen, Confirm & Security Purge ---");
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const uniq = Date.now();
    const [u1] = await db.query(
      "INSERT INTO users (email, password_hash, name, base_currency) VALUES (?, 'x', 'Stmt Tester A', 'INR')",
      [`stmt_a_${uniq}@example.com`]
    );
    const [u2] = await db.query(
      "INSERT INTO users (email, password_hash, name, base_currency) VALUES (?, 'x', 'Stmt Tester B', 'INR')",
      [`stmt_b_${uniq}@example.com`]
    );
    const userIdA = u1.insertId;
    const userIdB = u2.insertId;
    createdUserIds.push(userIdA, userIdB);

    const tokenA = jwt.sign({ id: userIdA, email: `stmt_a_${uniq}@example.com` }, JWT_SECRET, { expiresIn: "1h" });
    const tokenB = jwt.sign({ id: userIdB, email: `stmt_b_${uniq}@example.com` }, JWT_SECRET, { expiresIn: "1h" });

    // Seed an existing Gmail payment matching the Nov 5 Netflix row (UTR 911122223303) to test cross-source dedup
    const [gConn] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, is_active) VALUES (?, ?, 1)",
      [userIdA, `stmt_a_${uniq}@gmail.com`]
    );
    await db.query(
      `INSERT INTO payments (user_id, gmail_connection_id, gmail_account_email, source, payment_id, service_name, normalized_merchant, amount, currency, billing_cycle, category, payment_date, payment_type, payment_status, transaction_direction)
       VALUES (?, ?, ?, 'gmail', '911122223303', 'Netflix', 'netflix', 649, 'INR', 'monthly', 'SUBSCRIPTION', '2026-11-05', 'subscription', 'completed', 'DEBIT')`,
      [userIdA, gConn.insertId, `stmt_a_${uniq}@gmail.com`]
    );

    const csvContent = [
      "HDFC Bank Statement,Account No: XXXXXXXX9944",
      "Date,Value Dt,Narration,Ref No,Withdrawal Amt.,Deposit Amt.",
      "05/09/2026,05/09/2026,UPI/DR/911122223301/NETFLIX/netflix@okaxis,911122223301,649.00,",
      "05/10/2026,05/10/2026,UPI/DR/911122223302/NETFLIX/netflix@okaxis,911122223302,649.00,",
      "05/11/2026,05/11/2026,UPI/DR/911122223303/NETFLIX/netflix@okaxis,911122223303,649.00,",
      "08/11/2026,08/11/2026,UPI/DR/911122223304/NA,911122223304,320.00,",
      "09/11/2026,09/11/2026,UPI/DR/911122223305/ERRONEOUS NOISE,,9999.00,",
      "10/11/2026,10/11/2026,UPI/CR/911122223306/REFUND/NETFLIX,911122223306,,649.00",
    ].join("\n");

    const form = new FormData();
    form.append("statement", new Blob([csvContent], { type: "text/csv" }), "hdfc_nov_2026.csv");

    const uploadRes = await apiJson(baseUrl, "/api/bank/statements/upload", {
      method: "POST",
      token: tokenA,
      formData: form,
    });
    assert.strictEqual(uploadRes.status, 201, "CSV upload creates pending review import");
    assert.strictEqual(uploadRes.json.status, "pending_review");
    assert.strictEqual(uploadRes.json.bankName, "HDFC Bank");
    assert.strictEqual(uploadRes.json.accountLast4, "9944");
    assert.strictEqual(uploadRes.json.totalParsed, 6);

    const importId = uploadRes.json.importId;
    const previewTxns = uploadRes.json.transactions;
    const ambRow = previewTxns.find((r) => r.merchant === "Unknown Merchant");
    const excludeRow = previewTxns.find((r) => r.amount === 9999);
    assert(ambRow && ambRow.merchantNeedsReview === true, "NA merchant marked for review");
    assert(previewTxns.every((r) => !r.rawTxnForCommit), "Server raw commit payload never leaked to client");
    assert(previewTxns[0].upiReference.startsWith("••••"), "Returned preview UPI reference is masked");

    // Cross-user isolation: User B must receive 404 when trying to read, confirm, or delete User A's import
    const bGet = await apiJson(baseUrl, `/api/bank/statements/${importId}`, { token: tokenB });
    assert.strictEqual(bGet.status, 404);
    const bConfirm = await apiJson(baseUrl, `/api/bank/statements/${importId}/confirm`, {
      method: "POST",
      token: tokenB,
      body: { transactions: [] },
    });
    assert.strictEqual(bConfirm.status, 404);
    const bDel = await apiJson(baseUrl, `/api/bank/statements/${importId}`, { method: "DELETE", token: tokenB });
    assert.strictEqual(bDel.status, 404);

    // User A edits ambiguous row to "Figma" and excludes the erroneous 9999 row before confirming
    const editedPayload = previewTxns.map((r) => {
      if (r.previewId === ambRow.previewId) {
        return { previewId: r.previewId, included: true, merchant: "Figma", paymentRail: "UPI", category: "Subscription" };
      }
      if (r.previewId === excludeRow.previewId) {
        return { previewId: r.previewId, included: false };
      }
      return { previewId: r.previewId, included: true };
    });

    const confirmRes = await apiJson(baseUrl, `/api/bank/statements/${importId}/confirm`, {
      method: "POST",
      token: tokenA,
      body: { bankName: "HDFC Bank", accountLast4: "9944", transactions: editedPayload },
    });
    assert.strictEqual(confirmRes.status, 200);
    assert.strictEqual(confirmRes.json.importedCount, 5, "5 included rows saved, 1 excluded");
    assert.strictEqual(confirmRes.json.excludedCount, 1);
    assert.strictEqual(confirmRes.json.crossSourceMatchedCount, 1, "Detected Gmail+Statement overlap for Nov 5 Netflix");
    assert.strictEqual(confirmRes.json.recurringCandidatesDetected, 1, "Netflix flagged as recurring candidate");
    assert.strictEqual(confirmRes.json.autoCreatedSubscriptions, 0, "Zero active subscriptions auto-created");

    // Verify encrypted preview purged immediately after confirmation
    const [[impRecord]] = await db.query(
      "SELECT status, parsed_preview_encrypted FROM bank_statement_imports WHERE id = ?",
      [importId]
    );
    assert.strictEqual(impRecord.status, "imported");
    assert.strictEqual(impRecord.parsed_preview_encrypted, null, "Temporary encrypted preview purged after confirm");

    // Duplicate confirm must fail cleanly with 409
    const reconfirmRes = await apiJson(baseUrl, `/api/bank/statements/${importId}/confirm`, {
      method: "POST",
      token: tokenA,
      body: { transactions: [] },
    });
    assert.strictEqual(reconfirmRes.status, 409);

    // Verify DB records have masked + hashed + encrypted fields and BANK_STATEMENT provenance
    const [btRows] = await db.query(
      "SELECT source, environment, merchant, upi_reference, upi_reference_hash, upi_reference_encrypted, upi_vpa, recurring_classification FROM bank_transactions WHERE user_id = ?",
      [userIdA]
    );
    assert.strictEqual(btRows.length, 5);
    assert(btRows.every((r) => r.source === "BANK_STATEMENT" && r.environment === "statement"));
    const nflxDb = btRows.filter((r) => r.merchant === "Netflix" && r.recurring_classification === "POTENTIAL_RECURRING");
    assert.strictEqual(nflxDb.length, 3, "3 Netflix monthly debits tagged POTENTIAL_RECURRING");
    assert(nflxDb[0].upi_reference.startsWith("••••") && nflxDb[0].upi_reference_hash);
    if (process.env.ENCRYPTION_KEY) {
      assert.strictEqual(decryptIfEncrypted(nflxDb[0].upi_reference_encrypted), "911122223301");
    }

    // Verify Payment Summary deduplicates Gmail+Statement overlap (3 * 649 + 320 = 2267 across 4 completed debits; refund excluded)
    const sumRes = await apiJson(baseUrl, "/api/payments/summary?base_currency=INR", { token: tokenA });
    assert.strictEqual(sumRes.status, 200);
    assert.strictEqual(sumRes.json.summary.total_payments, 4);
    assert.strictEqual(sumRes.json.summary.total_spending, 2267);

    // Verify zero auto-created active subscriptions
    const subsRes = await apiJson(baseUrl, "/api/subscriptions", { token: tokenA });
    assert.strictEqual(subsRes.json.subscriptions.length, 0);

    // 5. Retention Purge Test (24h TTL expiry wipes parsed_preview_encrypted)
    console.log("--- 5. Temporary Preview Expiry & Retention Purge ---");
    const [expIns] = await db.query(
      `INSERT INTO bank_statement_imports
         (user_id, original_filename, file_hash, mime_type, file_size, file_format, status, parsed_preview_encrypted, expires_at)
       VALUES (?, 'old_stmt.csv', SHA2('old', 256), 'text/csv', 120, 'csv', 'pending_review', 'encrypted_secret_blob', DATE_SUB(NOW(), INTERVAL 1 HOUR))`,
      [userIdA]
    );
    await purgeExpiredStatementPreviews();
    const [[expRow]] = await db.query(
      "SELECT status, parsed_preview_encrypted FROM bank_statement_imports WHERE id = ?",
      [expIns.insertId]
    );
    assert.strictEqual(expRow.status, "expired");
    assert.strictEqual(expRow.parsed_preview_encrypted, null, "Expired statement preview automatically shredded");

    console.log("=================================================================");
    console.log("   ALL WEBSITE BANK STATEMENT IMPORT (PHASE A) TESTS PASSED!     ");
    console.log("=================================================================");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    for (const uid of createdUserIds) {
      await db.query("DELETE FROM bank_statement_imports WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM bank_transactions WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM bank_accounts WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM bank_connections WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM payments WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM subscriptions WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM users WHERE id = ?", [uid]).catch(() => {});
    }
    await db.end();
  }
})();
