const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");

const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const {
  detectPaymentRail,
  parseUpiNarration,
  normalizeBankPaymentStatus,
  normalizeBankTransaction,
  maskUpiVpa,
  maskUpiReference,
  redactBankNarration,
  hashReference,
} = require("./src/modules/bankIntegration/bank.normalizer");
const {
  safeEncrypt,
  decryptIfEncrypted,
  validateEncryptionKey,
} = require("./src/utils/encryption");
const { mergeDuplicatePayments } = require("./src/utils/paymentDeduplication");
const { evaluateTransactionMatch } = require("./src/utils/crossSourceMatcher");
const { listProviders } = require("./src/modules/bankIntegration/bank.provider");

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
    console.log("   PHASE 1 UPI TRANSACTION DETECTION TEST SUITE                  ");
    console.log("=================================================================");

    await initializeDatabase();

    // Stage 1 & 2: UPI Rail + Narration Parsing + Merchant Extraction
    console.log("--- 1. UPI Rail Detection & Narration Parsing ---");
    assert.strictEqual(detectPaymentRail({ narration: "UPI/DR/432198765432/NETFLIX/netflix@okaxis/Monthly" }), "UPI");
    assert.strictEqual(detectPaymentRail({ narration: "UPIAR/312456789012/Spotify India/Paytm" }), "UPI");
    assert.strictEqual(detectPaymentRail({ narration: "NACH/ICICI HOME LOAN EMI/AutoDebit" }), "NACH");
    assert.strictEqual(detectPaymentRail({ narration: "BBPS/TATA POWER ELECTRICITY UTILITY" }), "BBPS");
    assert.strictEqual(detectPaymentRail({ narration: "NEFT/ACME TECH SALARY CREDIT" }), "NEFT");
    assert.strictEqual(detectPaymentRail({ narration: "IMPS/1234567890/TRANSFER" }), "IMPS");
    assert.strictEqual(detectPaymentRail({ narration: "CARD/AMAZON PRIME ANNUAL" }), "CARD");

    const parsed1 = parseUpiNarration("UPI/DR/432198765432/NETFLIX/netflix@okaxis/Monthly");
    assert.strictEqual(parsed1.isUpi, true);
    assert.strictEqual(parsed1.directionHint, "Debit");
    assert.strictEqual(parsed1.upiReference, "432198765432");
    assert.strictEqual(parsed1.upiVpa, "netflix@okaxis");
    assert.strictEqual(parsed1.extractedMerchant, "Netflix");

    const parsed2 = parseUpiNarration("UPI/P2M/312456789012/Spotify India/Paytm");
    assert.strictEqual(parsed2.upiReference, "312456789012");
    assert.strictEqual(parsed2.extractedMerchant, "Spotify");

    const parsed3 = parseUpiNarration("UPI-ZOMATO@OKICICI-334455667788-Order");
    assert.strictEqual(parsed3.upiReference, "334455667788");
    assert.strictEqual(parsed3.upiVpa, "zomato@okicici");
    assert.strictEqual(parsed3.extractedMerchant, "Zomato");

    const normNoMerchant = normalizeBankTransaction(
      {
        accountId: 1,
        transactionDate: "2026-11-12",
        narration: "UPI/DR/987654321098/YouTube Premium/yt@okhdfcbank/Monthly",
        amount: 149,
        currency: "INR",
        externalTransactionId: "RAW-UPI-01",
      },
      { userId: 999, environment: "sandbox", sourceOverride: "BANK_SANDBOX" }
    );
    assert.strictEqual(normNoMerchant.paymentRail, "UPI");
    assert.strictEqual(normNoMerchant.merchant, "YouTube Premium");
    assert.strictEqual(normNoMerchant.upiReference, maskUpiReference("987654321098"));
    assert.strictEqual(normNoMerchant.upiReferenceHash, hashReference("987654321098"));
    assert.strictEqual(normNoMerchant.upiVpa, maskUpiVpa("yt@okhdfcbank"));
    assert(!String(normNoMerchant.narrationSummary || "").includes("yt@okhdfcbank"), "Redacted narration must mask VPA");
    assert.strictEqual(normNoMerchant.direction, "Debit");
    assert.strictEqual(normNoMerchant.paymentStatus, "completed");

    // Task 1: Encryption & Production ENCRYPTION_KEY enforcement
    console.log("--- 1b. UPI Masking, Encryption & Production Key Guard ---");
    assert.strictEqual(maskUpiVpa("rahul.sharma@okicici"), "ra••••••a@okicici");
    assert.strictEqual(maskUpiVpa("yt@okhdfcbank"), "y••@okhdfcbank");
    assert.strictEqual(maskUpiReference("987654321098"), "••••••••1098");
    assert.strictEqual(maskUpiReference("SBX-DS-NFLX-0001"), "SBX-DS-NFLX-0001");
    assert.strictEqual(
      redactBankNarration("UPI/DR/987654321098/YouTube/rahul@okhdfcbank/9876543210"),
      `UPI/DR/••••••••1098/YouTube/${maskUpiVpa("rahul@okhdfcbank")}/••••••3210`
    );
    const savedNodeEnv = process.env.NODE_ENV;
    const savedEncKey = process.env.ENCRYPTION_KEY;
    try {
      process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      process.env.NODE_ENV = "production";
      assert.strictEqual(validateEncryptionKey({ required: true }), true);
      const cipher = safeEncrypt("987654321098");
      assert(cipher && cipher.includes(":"), "AES-256-CBC ciphertext format expected");
      assert.strictEqual(decryptIfEncrypted(cipher), "987654321098");
      delete process.env.ENCRYPTION_KEY;
      assert.throws(() => validateEncryptionKey({ required: true }), /ENCRYPTION_KEY/);
      assert.throws(() => safeEncrypt("987654321098"), /ENCRYPTION_KEY/);
    } finally {
      process.env.NODE_ENV = savedNodeEnv;
      if (savedEncKey !== undefined) process.env.ENCRYPTION_KEY = savedEncKey;
      else delete process.env.ENCRYPTION_KEY;
    }

    // Stage 3: Status Classification
    console.log("--- 2. Completed, Failed, Pending, Refunded Classification ---");
    assert.strictEqual(normalizeBankPaymentStatus({ narration: "UPI txn completed successfully" }, "Debit", "Other"), "completed");
    assert.strictEqual(normalizeBankPaymentStatus({ narration: "UPI txn FAILED insufficient funds" }, "Debit", "Other"), "failed");
    assert.strictEqual(normalizeBankPaymentStatus({ narration: "UPI payment pending awaiting settlement" }, "Debit", "Other"), "pending");
    assert.strictEqual(normalizeBankPaymentStatus({ narration: "UPI/CR/998877665544/REFUND/SWIGGY", isReversal: true }, "Credit", "Refund/Reversal"), "refunded");

    // Stage 4: Cross-Source Deduplication Unit Tests (Bank + Gmail + Manual + Genuine Separate Same-Day)
    console.log("--- 3. Cross-Source Duplicate Detection (Bank, Gmail, Manual) ---");
    const dedupCross = mergeDuplicatePayments([
      {
        id: 101,
        user_id: 1,
        source: "gmail",
        service_name: "Netflix",
        normalized_merchant: "netflix",
        amount: 649,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_id: "nflx_nov_2026",
        payment_status: "completed",
        transaction_direction: "DEBIT",
        original_email_url: "https://mail.google.com/mail/u/0/#inbox/msg1",
      },
      {
        id: "bank-201",
        user_id: 1,
        source: "BANK_SANDBOX",
        service_name: "Netflix",
        normalized_merchant: "netflix",
        amount: 649,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_id: "SBX-DS-NFLX-20261105-0012",
        upi_reference: "432198765432",
        upi_vpa: "netflix@okaxis",
        payment_rail: "UPI",
        payment_status: "completed",
        transaction_direction: "DEBIT",
        is_bank_transaction: true,
        is_potential_recurring: true,
        recurring_classification: "POTENTIAL_RECURRING",
      },
      // Manual duplicate sharing same merchant/amount/day (1-to-1 cross-source match across Manual & Gmail+Bank bucket)
      {
        id: 102,
        user_id: 1,
        source: "manual",
        service_name: "Netflix",
        normalized_merchant: "netflix",
        amount: 649,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_id: "manual_102",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
      // Second GENUINE Bank transaction on exact same day/amount/merchant must NOT collapse into first!
      {
        id: "bank-202",
        user_id: 1,
        source: "BANK_SANDBOX",
        service_name: "Netflix",
        normalized_merchant: "netflix",
        amount: 649,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_id: "SBX-DS-NFLX-20261105-SECOND",
        upi_reference: "432198765999",
        payment_rail: "UPI",
        payment_status: "completed",
        transaction_direction: "DEBIT",
        is_bank_transaction: true,
      },
    ]);
    assert.strictEqual(dedupCross.length, 2, "Gmail+Bank+Manual same txn merges to 1, while 2nd genuine Bank txn stays separate (total 2)");
    assert(Array.isArray(dedupCross[0].linked_sources) && dedupCross[0].linked_sources.includes("gmail") && dedupCross[0].linked_sources.includes("BANK_SANDBOX") && dedupCross[0].linked_sources.includes("manual"));
    assert.strictEqual(dedupCross[0].payment_rail, "UPI");
    assert.strictEqual(dedupCross[0].upi_reference, "432198765432");
    assert.strictEqual(dedupCross[0].original_email_url, "https://mail.google.com/mail/u/0/#inbox/msg1");

    // Different real UTR IDs across Gmail & Bank on same day must NEVER merge
    const distinctRefs = mergeDuplicatePayments([
      {
        id: 301,
        user_id: 2,
        source: "gmail",
        service_name: "Swiggy",
        amount: 450,
        currency: "INR",
        payment_date: "2026-11-10",
        payment_id: "445566778801",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
      {
        id: "bank-302",
        user_id: 2,
        source: "BANK_SANDBOX",
        service_name: "Swiggy",
        amount: 450,
        currency: "INR",
        payment_date: "2026-11-10",
        payment_id: "445566778802",
        upi_reference: "445566778802",
        payment_rail: "UPI",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
    ]);
    assert.strictEqual(distinctRefs.length, 2, "Distinct external transaction references on same day must remain separate");

    // Masked Bank reference + hashed UTR matches unmasked Gmail/SMS payment_id (1-to-1)
    const maskedHashMatch = mergeDuplicatePayments([
      {
        id: 401,
        user_id: 2,
        source: "gmail",
        service_name: "YouTube Premium",
        normalized_merchant: "youtube",
        amount: 149,
        currency: "INR",
        payment_date: "2026-11-12",
        payment_id: "987654321098",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
      {
        id: "bank-402",
        user_id: 2,
        source: "BANK_SANDBOX",
        service_name: "YouTube Premium",
        normalized_merchant: "youtube",
        amount: 149,
        currency: "INR",
        payment_date: "2026-11-12",
        payment_id: "RAW-UPI-01",
        upi_reference: maskUpiReference("987654321098"),
        _upi_reference_hash: hashReference("987654321098"),
        payment_rail: "UPI",
        payment_status: "completed",
        transaction_direction: "DEBIT",
        is_bank_transaction: true,
      },
    ]);
    assert.strictEqual(maskedHashMatch.length, 1, "SHA-256 reference hash must match masked bank ref with Gmail UTR");

    // Task 2: Consecutive-day identical-amount non-recurring purchases & tightened 1-day fuzzy window
    const consecutiveSameSource = mergeDuplicatePayments([
      {
        id: "bank-501",
        user_id: 3,
        source: "BANK_SANDBOX",
        service_name: "Zomato",
        amount: 350,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_id: "SBX-ZOM-1",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
      {
        id: "bank-502",
        user_id: 3,
        source: "BANK_SANDBOX",
        service_name: "Zomato",
        amount: 350,
        currency: "INR",
        payment_date: "2026-11-06",
        payment_id: "SBX-ZOM-2",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
    ]);
    assert.strictEqual(consecutiveSameSource.length, 2, "Consecutive-day same-source identical purchases must stay separate");

    const consecutiveCrossDistinctRefs = mergeDuplicatePayments([
      {
        id: 503,
        user_id: 3,
        source: "gmail",
        service_name: "Zomato",
        amount: 350,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_id: "551100001101",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
      {
        id: "bank-504",
        user_id: 3,
        source: "BANK_SANDBOX",
        service_name: "Zomato",
        amount: 350,
        currency: "INR",
        payment_date: "2026-11-06",
        payment_id: "551100001102",
        upi_reference: "••••••••1102",
        _upi_reference_hash: hashReference("551100001102"),
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
    ]);
    assert.strictEqual(consecutiveCrossDistinctRefs.length, 2, "Consecutive-day identical purchases with distinct refs must remain separate");

    const twoDayGapNonRecurring = mergeDuplicatePayments([
      {
        id: 505,
        user_id: 3,
        source: "gmail",
        service_name: "Zomato",
        amount: 350,
        currency: "INR",
        payment_date: "2026-11-05",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
      {
        id: "bank-506",
        user_id: 3,
        source: "BANK_SANDBOX",
        service_name: "Zomato",
        amount: 350,
        currency: "INR",
        payment_date: "2026-11-07",
        payment_status: "completed",
        transaction_direction: "DEBIT",
      },
    ]);
    assert.strictEqual(twoDayGapNonRecurring.length, 2, "2-day gap non-recurring purchase must NOT fuzzy merge (window tightened to 1 day)");

    const csmTwoDay = evaluateTransactionMatch(
      { user_id: 3, source: "gmail", service_name: "Zomato", amount: 350, currency: "INR", payment_date: "2026-11-05" },
      { id: 506, user_id: 3, source: "BANK_SANDBOX", service_name: "Zomato", amount: 350, currency: "INR", payment_date: "2026-11-07" }
    );
    assert.strictEqual(csmTwoDay.is_match, false, "crossSourceMatcher default 1-day window must not match 2-day gap non-recurring txns");

    const csmHashMatch = evaluateTransactionMatch(
      { user_id: 3, source: "gmail", service_name: "YouTube Premium", amount: 149, currency: "INR", payment_date: "2026-11-12", upi_reference: "987654321098" },
      { user_id: 3, source: "BANK_SANDBOX", service_name: "YouTube Premium", amount: 149, currency: "INR", payment_date: "2026-11-12", upi_reference: "••••••••1098", upi_reference_hash: hashReference("987654321098") }
    );
    assert.strictEqual(csmHashMatch.is_match, true, "crossSourceMatcher matches unmasked Gmail ref with SHA-256 hashed masked bank ref");

    // Stage 5: Production AA fail-closed verification
    console.log("--- 4. Production AA Partner Fail-Closed & 258 Dataset Verification ---");
    const liveProvider = listProviders().find((p) => p.mode === "live");
    assert(liveProvider, "Live AA provider entry exists in catalog");
    if (!process.env.AA_PARTNER_CLIENT_ID) {
      assert.strictEqual(liveProvider.available, false, "Production AA integration must stay disabled without credentials");
    }

    const ds = JSON.parse(fs.readFileSync(path.resolve(__dirname, "data/sandbox/transactions.json"), "utf8"));
    assert.strictEqual(ds.transactions.length, 258, "Sandbox dataset has 258 transactions");

    // Stage 6: HTTP API Integration (Pending/Failed/Refunded spending exclusion + POTENTIAL_RECURRING without active sub)
    console.log("--- 5. DB & HTTP API Verification: Status Spending Exclusion & POTENTIAL_RECURRING ---");
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const uniq = Date.now();
    const [uRes] = await db.query(
      "INSERT INTO users (email, password_hash, name, base_currency) VALUES (?, 'x', 'UPI Phase1 Tester', 'INR')",
      [`upi_phase1_${uniq}@example.com`]
    );
    const userId = uRes.insertId;
    createdUserIds.push(userId);
    const token = jwt.sign({ id: userId, email: `upi_phase1_${uniq}@example.com` }, JWT_SECRET, { expiresIn: "1h" });

    // Create sandbox bank connection + account + insert completed UPI recurring + failed/pending/refunded rows
    const [connRes] = await db.query(
      "INSERT INTO bank_connections (user_id, provider, mode, external_reference, status) VALUES (?, 'aa_sandbox', 'sandbox', ?, 'Active')",
      [userId, `conn_upi_${uniq}`]
    );
    const [acctRes] = await db.query(
      "INSERT INTO bank_accounts (connection_id, user_id, external_account_id, masked_account_number, account_type, bank_name, is_selected, status) VALUES (?, ?, ?, 'XXXX9901', 'Savings', 'HDFC Bank', 1, 'Active')",
      [connRes.insertId, userId, `acct_upi_${uniq}`]
    );
    const acctId = acctRes.insertId;

    const rowsToInsert = [
      ["UPI-REC-1", "Spotify", 119, "2026-09-10", "Debit", "Subscription", "UPI", "completed", "411111111101", "POTENTIAL_RECURRING"],
      ["UPI-REC-2", "Spotify", 119, "2026-10-10", "Debit", "Subscription", "UPI", "completed", "411111111102", "POTENTIAL_RECURRING"],
      ["UPI-REC-3", "Spotify", 119, "2026-11-10", "Debit", "Subscription", "UPI", "completed", "411111111103", "POTENTIAL_RECURRING"],
      ["UPI-FAIL-1", "Netflix", 649, "2026-11-11", "Debit", "Subscription", "UPI", "failed", "411111111104", null],
      ["UPI-PEND-1", "Zomato", 350, "2026-11-12", "Debit", "Other", "UPI", "pending", "411111111105", null],
      ["UPI-REF-1", "Amazon Shopping", 500, "2026-11-13", "Credit", "Refund/Reversal", "UPI", "refunded", "411111111106", null],
    ];
    for (const [extId, merch, amt, dt, dir, cat, rail, st, ref, recCls] of rowsToInsert) {
      const maskedRef = maskUpiReference(ref);
      const refHash = hashReference(ref);
      const refEnc = safeEncrypt(ref);
      const maskedVpa = maskUpiVpa("testuser@okaxis");
      const vpaEnc = safeEncrypt("testuser@okaxis");
      await db.query(
        `INSERT INTO bank_transactions
           (user_id, account_id, external_transaction_id, merchant, amount, currency, transaction_date,
            direction, category, payment_rail, payment_status, upi_reference, upi_reference_hash, upi_reference_encrypted,
            upi_vpa, upi_vpa_encrypted, recurring_classification, transaction_hash, source, environment)
         VALUES (?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, SHA2(?, 256), 'BANK_SANDBOX', 'sandbox')`,
        [userId, acctId, extId, merch, amt, dt, dir, cat, rail, st, maskedRef, refHash, refEnc, maskedVpa, vpaEnc, recCls, `${userId}:${extId}`]
      );
    }

    const dashRes = await apiJson(baseUrl, "/api/payments/dashboard?base_currency=INR", { token });
    assert.strictEqual(dashRes.status, 200);
    // Only 3 completed debit txns = 3 * 119 = 357! Failed (649), Pending (350), Refunded (500) MUST NOT be in total_spending!
    assert.strictEqual(dashRes.json.summary.total_spending, 357, "Spending must exclude failed, pending, and refunded UPI transactions");
    assert.strictEqual(dashRes.json.non_completed_payments.length, 2, "Failed and pending UPI txns appear separately in non_completed_payments");
    assert.strictEqual(dashRes.json.refunds_and_credits.length, 1, "Refunded UPI txn appears separately in refunds_and_credits");

    const potHistory = dashRes.json.payment_history.filter((p) => p.recurring_classification === "POTENTIAL_RECURRING");
    assert.strictEqual(potHistory.length, 3, "Completed recurring UPI txns exposed with POTENTIAL_RECURRING classification");
    assert(
      potHistory.every(
        (p) =>
          p.upi_reference &&
          p.upi_reference.startsWith("••••") &&
          p.payment_rail === "UPI" &&
          p.upi_vpa === maskUpiVpa("testuser@okaxis") &&
          p.upi_reference_encrypted === undefined &&
          p.upi_vpa_encrypted === undefined &&
          p.upi_reference_hash === undefined &&
          p._upi_reference_hash === undefined
      ),
      "API responses must expose masked UPI refs/VPAs and strip internal hash/encrypted columns"
    );

    const subsRes = await apiJson(baseUrl, "/api/subscriptions", { token });
    assert.strictEqual(subsRes.json.subscriptions.length, 0, "POTENTIAL_RECURRING UPI txns must NOT automatically create confirmed active subscriptions");

    // Task 3: GET /api/payments/summary consistency + deduplication across Gmail + Bank
    console.log("--- 6. Payment Summary Consistency & Deduplication ---");
    // Connect a Gmail account so getAccountPaymentFilter includes linked Gmail payments
    const [gConnRes] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, is_active) VALUES (?, ?, 1)",
      [userId, `upi_phase1_${uniq}@gmail.com`]
    );
    const gConnId = gConnRes.insertId;
    // Insert 1 overlapping Gmail payment matching UPI-REC-1 (Spotify, 119, 2026-09-10, 411111111101)
    // Plus 1 Gmail-only payment (200) and 1 failed Gmail payment (999)
    await db.query(
      `INSERT INTO payments (user_id, gmail_connection_id, gmail_account_email, source, payment_id, service_name, normalized_merchant, amount, currency, billing_cycle, category, payment_date, payment_type, payment_status, transaction_direction)
       VALUES
       (?, ?, ?, 'gmail', '411111111101', 'Spotify', 'spotify', 119, 'INR', 'monthly', 'SUBSCRIPTION', '2026-09-10', 'subscription', 'completed', 'DEBIT'),
       (?, ?, ?, 'gmail', 'gmail_only_1', 'Canva', 'canva', 200, 'INR', 'monthly', 'SUBSCRIPTION', '2026-11-01', 'subscription', 'completed', 'DEBIT'),
       (?, ?, ?, 'gmail', 'gmail_fail_1', 'Adobe', 'adobe', 999, 'INR', 'monthly', 'SUBSCRIPTION', '2026-11-02', 'subscription', 'failed', 'DEBIT')`,
      [
        userId, gConnId, `upi_phase1_${uniq}@gmail.com`,
        userId, gConnId, `upi_phase1_${uniq}@gmail.com`,
        userId, gConnId, `upi_phase1_${uniq}@gmail.com`,
      ]
    );
    const summaryRes = await apiJson(baseUrl, "/api/payments/summary?base_currency=INR", { token });
    assert.strictEqual(summaryRes.status, 200);
    // 3 Spotify (119 each, overlapping one deduped) + 1 Canva (200) = 557, 4 payments
    assert.strictEqual(summaryRes.json.summary.total_payments, 4, "Summary must deduplicate Gmail+Bank overlap and exclude failed/pending/refunded");
    assert.strictEqual(summaryRes.json.summary.total_spending, 557, "Summary total_spending = 357 bank + 200 unique Gmail");
    assert.strictEqual(summaryRes.json.summary.potential_recurring_count, 3);

    // Task 4: Explicit Confirm & Track Subscription from POTENTIAL_RECURRING + Duplicate Prevention + Isolation
    console.log("--- 7. Confirm & Track Subscription + Duplicate Prevention ---");
    const listRes = await apiJson(baseUrl, "/api/payments?base_currency=INR", { token });
    assert.strictEqual(listRes.status, 200);
    const spotifyBankRow = listRes.json.payments.find(
      (p) => p.service_name === "Spotify" && p.recurring_classification === "POTENTIAL_RECURRING" && (p.metadata?.bank_transaction_id || p.is_bank_transaction)
    );
    assert(spotifyBankRow, "Spotify POTENTIAL_RECURRING bank transaction row exposed");
    const spotifyBankTxnId = spotifyBankRow.metadata?.bank_transaction_id || String(spotifyBankRow.id).replace(/^bank-/, "");

    // Failed bank row must NOT be allowed to confirm
    const [[failedRow]] = await db.query(
      "SELECT id FROM bank_transactions WHERE user_id = ? AND external_transaction_id = 'UPI-FAIL-1'",
      [userId]
    );
    const failConfirmRes = await apiJson(baseUrl, "/api/subscriptions/confirm-potential-recurring", {
      method: "POST",
      token,
      body: { bank_transaction_id: failedRow.id, service_name: "Netflix", amount: 649, currency: "INR" },
    });
    assert.strictEqual(failConfirmRes.status, 400, "Failed bank txn cannot be confirmed as active subscription");

    // Other user isolation check
    const [u2Res] = await db.query(
      "INSERT INTO users (email, password_hash, name, base_currency) VALUES (?, 'x', 'Other User', 'INR')",
      [`upi_phase1_other_${uniq}@example.com`]
    );
    createdUserIds.push(u2Res.insertId);
    const otherToken = jwt.sign({ id: u2Res.insertId, email: `upi_phase1_other_${uniq}@example.com` }, JWT_SECRET, { expiresIn: "1h" });
    const crossUserRes = await apiJson(baseUrl, "/api/subscriptions/confirm-potential-recurring", {
      method: "POST",
      token: otherToken,
      body: { bank_transaction_id: spotifyBankTxnId, service_name: "Spotify", amount: 119, currency: "INR" },
    });
    assert.strictEqual(crossUserRes.status, 404, "User cannot confirm another user's bank transaction");

    // Legitimate explicit user confirmation
    const confirmRes = await apiJson(baseUrl, "/api/subscriptions/confirm-potential-recurring", {
      method: "POST",
      token,
      body: {
        bank_transaction_id: spotifyBankTxnId,
        service_name: "Spotify Duo",
        amount: 119,
        currency: "INR",
        billing_cycle: "monthly",
        category: "Entertainment",
      },
    });
    assert.strictEqual(confirmRes.status, 201, "Explicit user confirm creates active subscription");
    assert.strictEqual(confirmRes.json.already_tracked, false);
    assert.strictEqual(confirmRes.json.subscription.status, "active");
    assert.strictEqual(confirmRes.json.subscription.service_name, "Spotify Duo");

    // Duplicate confirmation on same bank_transaction / same service must be prevented
    const dupConfirmRes = await apiJson(baseUrl, "/api/subscriptions/confirm-potential-recurring", {
      method: "POST",
      token,
      body: {
        bank_transaction_id: spotifyBankTxnId,
        service_name: "Spotify Duo",
        amount: 119,
        currency: "INR",
        billing_cycle: "monthly",
      },
    });
    assert.strictEqual(dupConfirmRes.status, 200);
    assert.strictEqual(dupConfirmRes.json.already_tracked, true);
    assert.strictEqual(dupConfirmRes.json.duplicate_prevented, true);

    const subsAfter = await apiJson(baseUrl, "/api/subscriptions", { token });
    assert.strictEqual(subsAfter.json.subscriptions.length, 1, "Exactly 1 confirmed subscription after duplicate prevention");
    const [[preservedBankRow]] = await db.query(
      "SELECT id, source, payment_rail, payment_status FROM bank_transactions WHERE id = ?",
      [spotifyBankTxnId]
    );
    assert(preservedBankRow && preservedBankRow.source === "BANK_SANDBOX" && preservedBankRow.payment_rail === "UPI", "Original bank transaction preserved");

    console.log("=================================================================");
    console.log("   ALL PHASE 1 UPI TRANSACTION DETECTION TESTS PASSED!           ");
    console.log("=================================================================");
  } finally {
    if (server) server.close();
    for (const uid of createdUserIds) {
      await db.query("DELETE FROM bank_transactions WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM bank_accounts WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM bank_connections WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM payments WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM subscriptions WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [uid]).catch(() => {});
      await db.query("DELETE FROM users WHERE id = ?", [uid]).catch(() => {});
    }
    await db.end();
  }
})();
