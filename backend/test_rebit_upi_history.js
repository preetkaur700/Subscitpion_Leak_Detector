const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");

const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const {
  mapRebitDepositTransaction,
  maskUpiReference,
  maskUpiVpa,
  hashReference,
} = require("./src/modules/bankIntegration/bank.normalizer");
const { decryptIfEncrypted } = require("./src/utils/encryption");
const { detectBankRecurringSummary } = require("./src/modules/bankIntegration/bank.sync.service");

const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_test_jwt_secret_key_2026";

async function apiJson(baseUrl, urlPath, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

(async () => {
  let server;
  const createdUserIds = [];

  try {
    console.log("=================================================================");
    console.log("   REBIT DEPOSIT v2.0.0 UPI HISTORY & DETECTION TEST SUITE       ");
    console.log("=================================================================");

    await initializeDatabase();

    // Task 1, 2, 3: ReBIT DEPOSIT v2.0.0 sample transaction mapping + extraction + missing/ambiguous handling
    console.log("--- 1. ReBIT DEPOSIT v2.0.0 Sample Mapping & Rail Identification ---");
    const sampleRebitPayloads = [
      // 1. Recurring UPI monthly subscription (3 months) with explicit mode: "UPI" & transactionTimestamp
      {
        txnId: "REBIT-TXN-NFLX-09",
        mode: "UPI",
        type: "DEBIT",
        amount: "649.00",
        transactionTimestamp: "2026-09-05T10:12:00+05:30",
        valueDate: "2026-09-05",
        reference: "624900112201",
        narration: "UPI/P2M/624900112201/NETFLIX INDIA/netflix@okaxis/Monthly",
      },
      {
        txnId: "REBIT-TXN-NFLX-10",
        mode: "UPI",
        type: "DEBIT",
        amount: "649.00",
        transactionTimestamp: "2026-10-05T10:14:00+05:30",
        valueDate: "2026-10-05",
        reference: "624900112202",
        narration: "UPI/DR/624900112202/NETFLIX AUTOPAY/netflix@okaxis",
      },
      {
        txnId: "REBIT-TXN-NFLX-11",
        mode: "UPI",
        type: "DEBIT",
        amount: "649.00",
        transactionTimestamp: "2026-11-05T10:15:00+05:30",
        valueDate: "2026-11-05",
        reference: "624900112203",
        narration: "BY TRANSFER-UPI/DR/624900112203/NETFLIX.COM/HDFC/netflix@okaxis",
      },
      // 2. UPI via generic mode="FT" + narration fallback (no VPA supplied)
      {
        txnId: "REBIT-TXN-SPOT-10",
        mode: "FT",
        type: "DEBIT",
        amount: "119.00",
        valueDate: "2026-10-10",
        reference: "624900223301",
        narration: "UPI/P2M/624900223301/SPOTIFY INDIA/Paytm",
      },
      // 3. Mode="UPI" with generic narration lacking word "UPI" and lacking merchant -> Needs Review
      {
        txnId: "REBIT-TXN-AMB-01",
        mode: "UPI",
        type: "DEBIT",
        amount: "450.00",
        transactionTimestamp: "2026-11-08T18:30:00+05:30",
        valueDate: "2026-11-08",
        reference: "624900334401",
        narration: "P2P TRANSFER 9876543210@ybl",
      },
      // 4. Ambiguous missing merchant narration ("NA")
      {
        txnId: "REBIT-TXN-AMB-02",
        mode: "UPI",
        type: "DEBIT",
        amount: "450.00",
        transactionTimestamp: "2026-12-08T18:30:00+05:30",
        valueDate: "2026-12-08",
        reference: "624900334402",
        narration: "UPI/DR/624900334402/NA",
      },
      // 5. UPI Refund / Credit (MUST be excluded from recurring spending)
      {
        txnId: "REBIT-TXN-REF-01",
        mode: "UPI",
        type: "CREDIT",
        amount: "649.00",
        transactionTimestamp: "2026-11-06T09:00:00+05:30",
        valueDate: "2026-11-06",
        reference: "624900445501",
        narration: "UPI/CR/624900445501/REFUND/NETFLIX",
      },
      // 6. UPI Failed Debit (MUST be excluded from recurring spending & completed totals)
      {
        txnId: "REBIT-TXN-FAIL-01",
        mode: "UPI",
        type: "DEBIT",
        amount: "149.00",
        transactionTimestamp: "2026-11-11T11:00:00+05:30",
        valueDate: "2026-11-11",
        reference: "624900556601",
        narration: "UPI/DR/624900556601/YOUTUBE PREMIUM/FAILED INSUFFICIENT FUNDS",
      },
    ];

    const mapped = sampleRebitPayloads.map((row) =>
      mapRebitDepositTransaction(row, { userId: 777, accountId: 88, environment: "live", sourceOverride: "Bank" })
    );

    // Verify Netflix mappings
    assert.strictEqual(mapped[0].paymentRail, "UPI");
    assert.strictEqual(mapped[0].merchant, "Netflix");
    assert.strictEqual(mapped[0].merchantNeedsReview, false);
    assert.strictEqual(mapped[0].direction, "Debit");
    assert.strictEqual(mapped[0].transactionDate, "2026-09-05");
    assert.strictEqual(mapped[0].upiReference, maskUpiReference("624900112201"));
    assert.strictEqual(mapped[0].upiReferenceHash, hashReference("624900112201"));
    assert.strictEqual(mapped[0].upiVpa, maskUpiVpa("netflix@okaxis"));
    if (process.env.ENCRYPTION_KEY) {
      assert.strictEqual(decryptIfEncrypted(mapped[0].upiReferenceEncrypted), "624900112201");
      assert.strictEqual(decryptIfEncrypted(mapped[0].upiVpaEncrypted), "netflix@okaxis");
    }

    assert.strictEqual(mapped[2].merchant, "Netflix", "Handles BY TRANSFER-UPI/... bank prefix cleanly");

    // Verify narration-based fallback when mode="FT" and no VPA
    assert.strictEqual(mapped[3].paymentRail, "UPI", "Fallback narration detects UPI even when mode=FT");
    assert.strictEqual(mapped[3].merchant, "Spotify");
    assert.strictEqual(mapped[3].upiVpa, null, "Does not invent missing VPA");

    // Verify ambiguous / missing merchant handling
    assert.strictEqual(mapped[4].paymentRail, "UPI", "mode=UPI still classifies rail even if narration lacks 'UPI'");
    assert.strictEqual(mapped[4].merchant, "Unknown Merchant", "Does not invent merchant from phone-number VPA");
    assert.strictEqual(mapped[4].merchantNeedsReview, true, "Ambiguous P2P VPA flagged for review");
    assert(mapped[4].extractionConfidence <= 45);

    assert.strictEqual(mapped[5].merchant, "Unknown Merchant", "Missing 'NA' merchant flagged for review instead of 'NA'");
    assert.strictEqual(mapped[5].merchantNeedsReview, true);

    // Verify Credit/Refund and Failed status
    assert.strictEqual(mapped[6].direction, "Credit");
    assert.strictEqual(mapped[6].paymentStatus, "refunded");
    assert.strictEqual(mapped[6].category, "Refund/Reversal");
    assert.strictEqual(mapped[7].direction, "Debit");
    assert.strictEqual(mapped[7].paymentStatus, "failed");

    // End-to-End DB + Recurring + Deduplication + API Response Verification
    console.log("--- 2. DB Persistence, Recurring Detection, Cross-Source Dedup & API ---");
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const uniq = Date.now();
    const [uRes] = await db.query(
      "INSERT INTO users (email, password_hash, name, base_currency) VALUES (?, 'x', 'ReBIT Tester', 'INR')",
      [`rebit_${uniq}@example.com`]
    );
    const userId = uRes.insertId;
    createdUserIds.push(userId);
    const token = jwt.sign({ id: userId, email: `rebit_${uniq}@example.com` }, JWT_SECRET, { expiresIn: "1h" });

    const [connRes] = await db.query(
      "INSERT INTO bank_connections (user_id, provider, mode, external_reference, status) VALUES (?, 'aa_sandbox', 'sandbox', ?, 'Active')",
      [userId, `conn_rebit_${uniq}`]
    );
    const [acctRes] = await db.query(
      "INSERT INTO bank_accounts (connection_id, user_id, external_account_id, masked_account_number, account_type, bank_name, is_selected, status) VALUES (?, ?, ?, 'XXXX8844', 'Savings', 'ICICI Bank', 1, 'Active')",
      [connRes.insertId, userId, `acct_rebit_${uniq}`]
    );
    const acctId = acctRes.insertId;

    // Seed mapped ReBIT txns as sandbox-safe rows in DB
    for (const raw of sampleRebitPayloads) {
      const m = mapRebitDepositTransaction(raw, {
        userId,
        accountId: acctId,
        environment: "sandbox",
        sourceOverride: "BANK_SANDBOX",
      });
      await db.query(
        `INSERT INTO bank_transactions
           (user_id, account_id, external_transaction_id, merchant, amount, currency, transaction_date,
            direction, category, payment_rail, payment_status, upi_reference, upi_reference_hash,
            upi_reference_encrypted, upi_vpa, upi_vpa_encrypted, narration_summary, narration_summary_encrypted,
            merchant_needs_review, extraction_confidence, transaction_hash, source, environment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          m.userId, m.accountId, m.externalTransactionId, m.merchant, m.amount, m.currency, m.transactionDate,
          m.direction, m.category, m.paymentRail, m.paymentStatus, m.upiReference, m.upiReferenceHash,
          m.upiReferenceEncrypted, m.upiVpa, m.upiVpaEncrypted, m.narrationSummary, m.narrationSummaryEncrypted,
          m.merchantNeedsReview ? 1 : 0, m.extractionConfidence, m.transactionHash, m.source, m.environment,
        ]
      );
    }

    const summary = await detectBankRecurringSummary(userId);
    // Only Netflix (3 completed monthly debits) qualifies as POTENTIAL_RECURRING!
    // Unknown Merchant (2 x 450) MUST NOT be grouped as recurring; Failed & Refunded excluded; Spotify (1 debit) excluded!
    assert.strictEqual(summary.recurringCandidates.length, 1, "Only legitimate 3-month Netflix qualifies as recurring");
    assert.strictEqual(summary.recurringCandidates[0].merchant, "Netflix");
    assert.strictEqual(summary.recurringCandidates[0].recurringClassification, "POTENTIAL_RECURRING");
    assert.strictEqual(summary.recurringCandidates[0].detectedFrequency, "monthly");
    assert(summary.rejectedPatterns.some((r) => r.reason === "ambiguous_or_missing_merchant"), "Ambiguous 'Unknown Merchant' rows rejected from recurring grouping");

    // Persist POTENTIAL_RECURRING flag as syncBankConnection does
    await db.query(
      "UPDATE bank_transactions SET recurring_classification = 'POTENTIAL_RECURRING' WHERE id IN (?)",
      [summary.recurringCandidates[0].transactionIds]
    );

    // Also insert an overlapping Gmail payment for Netflix Nov 5 (ref 624900112203) -> must dedup cleanly
    const [gConn] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, is_active) VALUES (?, ?, 1)",
      [userId, `rebit_${uniq}@gmail.com`]
    );
    await db.query(
      `INSERT INTO payments (user_id, gmail_connection_id, gmail_account_email, source, payment_id, service_name, normalized_merchant, amount, currency, billing_cycle, category, payment_date, payment_type, payment_status, transaction_direction)
       VALUES (?, ?, ?, 'gmail', '624900112203', 'Netflix', 'netflix', 649, 'INR', 'monthly', 'SUBSCRIPTION', '2026-11-05', 'subscription', 'completed', 'DEBIT')`,
      [userId, gConn.insertId, `rebit_${uniq}@gmail.com`]
    );

    // Check /api/bank/transactions view payload
    const bankTxRes = await apiJson(baseUrl, "/api/bank/transactions", { token });
    assert.strictEqual(bankTxRes.status, 200);
    assert.strictEqual(bankTxRes.json.transactions.length, 8);
    const nflxRow = bankTxRes.json.transactions.find((t) => t.merchant === "Netflix" && t.payment_status === "completed");
    const ambRow = bankTxRes.json.transactions.find((t) => t.merchant === "Unknown Merchant");
    assert(nflxRow && nflxRow.upi_reference.startsWith("••••") && nflxRow.bank_name === "ICICI Bank");
    assert(nflxRow.confidence >= 85 && nflxRow.recurring_classification === "POTENTIAL_RECURRING");
    assert(ambRow && ambRow.merchant_needs_review === true && ambRow.confidence <= 45);

    // Check /api/payments/summary deduplicates Nov 5 Netflix Gmail + Bank:
    // Completed debits = 3 * 649 (Netflix, 1 overlap deduped) + 119 (Spotify) + 2 * 450 (Unknown) = 2966 across 6 payments
    const sumRes = await apiJson(baseUrl, "/api/payments/summary?base_currency=INR", { token });
    assert.strictEqual(sumRes.status, 200);
    assert.strictEqual(sumRes.json.summary.total_payments, 6, "Gmail + Bank Nov 5 Netflix deduped to 1; failed & refund excluded");
    assert.strictEqual(sumRes.json.summary.total_spending, 2966);

    // Confirm zero auto-created active subscriptions
    const subsRes = await apiJson(baseUrl, "/api/subscriptions", { token });
    assert.strictEqual(subsRes.json.subscriptions.length, 0, "No active subscription auto-created from ReBIT UPI history");

    console.log("=================================================================");
    console.log("   ALL REBIT DEPOSIT v2.0.0 UPI HISTORY TESTS PASSED!            ");
    console.log("=================================================================");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    for (const uid of createdUserIds) {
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
