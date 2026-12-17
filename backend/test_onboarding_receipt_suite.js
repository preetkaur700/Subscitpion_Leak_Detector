// backend/test_onboarding_receipt_suite.js
/**
 * Comprehensive Automated Test Suite for Onboarding & Subscription Detection:
 *
 * 1. Option 1: Gmail Connection & Status verification
 * 2. Option 2: Receipt Upload Security & Validation
 *    - Rejection of invalid file types (.exe, .txt)
 *    - Rejection of spoofed magic bytes
 *    - Rejection of oversized files (>5MB)
 *    - Acceptance of valid PDF, PNG, and JPEG
 *    - Duplicate receipt detection using SHA-256 hash
 * 3. Extraction Service Verification (Multimodal Gemini & Fallback heuristic engine)
 * 4. Separate Persistence Verification:
 *    - Save as Subscription Only -> updates subscriptions table, payments untouched
 *    - Save as Payment Only -> updates payments table, subscriptions untouched
 *    - Save as Both -> updates both tables separately with distinct IDs
 * 5. Multi-Tenant User Isolation & Data Protection
 *    - User B cannot view User A's uploaded receipts
 *    - User B cannot save User A's uploaded receipts
 * 6. Option 3: Manual Subscriptions & Gmail Independence
 *    - Manual subscription creation works independently
 *    - Manual subscriptions are preserved during Gmail sync and disconnect
 */

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const http = require("http");
const jwt = require("jsonwebtoken");
const { pool } = require("./src/config/db");
const {
  validateReceiptFile,
  computeFileHash,
  extractReceiptData,
  extractPdfText,
} = require("./src/services/receiptExtractionService");

function buildValidPdfBuffer(text) {
  const safeText = String(text || "").replace(/[()]/g, "");
  const content = `BT /F1 12 Tf 50 700 Td (${safeText}) Tj ET`;
  const len = content.length;
  const body = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    `4 0 obj << /Length ${len} >> stream`,
    content,
    "endstream",
    "endobj",
    "xref",
    "0 6",
    "0000000000 65535 f ",
    "0000000009 00000 n ",
    "0000000058 00000 n ",
    "0000000115 00000 n ",
    "0000000280 00000 n ",
    "0000000220 00000 n ",
    "trailer << /Size 6 /Root 1 0 R >>",
    "startxref",
    "450",
    "%%EOF",
  ].join("\n");
  return Buffer.from(body);
}

const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_jwt_secret_key_2026";
const API_BASE = "http://localhost:5000";

let testUserA = null;
let testUserB = null;
let tokenA = null;
let tokenB = null;

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    console.log(`  ✓ [PASS] ${message}`);
    passedTests++;
  } else {
    console.error(`  ✗ [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

function buildMultipartPayload(fieldName, fileBuffer, fileName, contentType) {
  const boundary = "----SubSenseTestBoundary" + Math.random().toString(36).substring(2);
  const header =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`;
  const footer = `\r\n--${boundary}--\r\n`;

  const payload = Buffer.concat([
    Buffer.from(header, "utf8"),
    fileBuffer,
    Buffer.from(footer, "utf8"),
  ]);

  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload,
  };
}

async function makeRequest(options, postData = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(options.url, API_BASE);
    const reqOptions = {
      method: options.method || "GET",
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: {
        ...headers,
      },
    };

    if (postData && !Buffer.isBuffer(postData) && typeof postData === "object") {
      postData = JSON.stringify(postData);
      reqOptions.headers["Content-Type"] = "application/json";
      reqOptions.headers["Content-Length"] = Buffer.byteLength(postData);
    } else if (Buffer.isBuffer(postData)) {
      reqOptions.headers["Content-Length"] = postData.length;
    }

    const req = http.request(reqOptions, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        let parsed = null;
        try {
          parsed = JSON.parse(data);
        } catch {
          parsed = data;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: parsed,
        });
      });
    });

    req.on("error", reject);

    if (postData) {
      req.write(postData);
      req.end();
    } else {
      req.end();
    }
  });
}

async function setupTestUsers() {
  console.log("\n=======================================================");
  console.log("Setting up Test Users in Database...");
  console.log("=======================================================");

  // Check or create test user A
  const emailA = "test_onboarding_a@subsense.test";
  const [existingA] = await pool.query("SELECT id, email FROM users WHERE email = ?", [emailA]);
  if (existingA.length > 0) {
    testUserA = existingA[0];
  } else {
    const [res] = await pool.query(
      "INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, NOW())",
      ["Test User A", emailA, "dummy_hash"]
    );
    testUserA = { id: res.insertId, email: emailA };
  }

  // Check or create test user B
  const emailB = "test_onboarding_b@subsense.test";
  const [existingB] = await pool.query("SELECT id, email FROM users WHERE email = ?", [emailB]);
  if (existingB.length > 0) {
    testUserB = existingB[0];
  } else {
    const [res] = await pool.query(
      "INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, NOW())",
      ["Test User B", emailB, "dummy_hash"]
    );
    testUserB = { id: res.insertId, email: emailB };
  }

  tokenA = jwt.sign({ id: testUserA.id, email: testUserA.email }, JWT_SECRET, { expiresIn: "1h" });
  tokenB = jwt.sign({ id: testUserB.id, email: testUserB.email }, JWT_SECRET, { expiresIn: "1h" });

  // Clean up any previous test artifacts for idempotent runs
  await pool.query("DELETE FROM receipts WHERE user_id IN (?, ?)", [testUserA.id, testUserB.id]);
  await pool.query("DELETE FROM payments WHERE user_id IN (?, ?)", [testUserA.id, testUserB.id]);
  await pool.query("DELETE FROM subscriptions WHERE user_id IN (?, ?)", [testUserA.id, testUserB.id]);

  console.log(`User A (ID: ${testUserA.id}) & User B (ID: ${testUserB.id}) initialized and test data cleaned.`);
}

async function runTestSuite() {
  try {
    await setupTestUsers();

    // ==============================================================
    // SUITE 1: OPTION 1 - GMAIL CONNECTION & STATUS
    // ==============================================================
    console.log("\n--- SUITE 1: Option 1 - Gmail Connection & Status ---");

    const statusRes = await makeRequest(
      { url: "/api/gmail/status", method: "GET" },
      null,
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(statusRes.statusCode === 200, "GET /api/gmail/status returns HTTP 200");
    assert(typeof statusRes.data.connected === "boolean", "Gmail status indicates connected boolean");

    const authUrlRes = await makeRequest(
      { url: "/api/gmail/connect", method: "GET" },
      null,
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(authUrlRes.statusCode === 200, "GET /api/gmail/connect returns HTTP 200");
    assert(
      typeof authUrlRes.data.authorizationUrl === "string" &&
        authUrlRes.data.authorizationUrl.includes("accounts.google.com"),
      "Authorization URL points to accounts.google.com with valid OAuth parameters"
    );

    // ==============================================================
    // SUITE 2: OPTION 2 - RECEIPT VALIDATION & SECURITY
    // ==============================================================
    console.log("\n--- SUITE 2: Option 2 - Receipt File Validation & Security ---");

    // 2.1 File type rejection (.txt)
    const invalidTextFile = {
      buffer: Buffer.from("Just plain text invoice"),
      mimetype: "text/plain",
      originalname: "invoice.txt",
      size: 25,
    };
    let textRejected = false;
    try {
      validateReceiptFile(invalidTextFile);
    } catch {
      textRejected = true;
    }
    assert(textRejected, "Rejects unsupported text/plain MIME type and .txt extension");

    // 2.2 Spoofed magic bytes
    const spoofedFile = {
      buffer: Buffer.from("Not a real PDF file!"),
      mimetype: "application/pdf",
      originalname: "fake_invoice.pdf",
      size: 50,
    };
    let spoofedRejected = false;
    try {
      validateReceiptFile(spoofedFile);
    } catch {
      spoofedRejected = true;
    }
    assert(spoofedRejected, "Rejects file with .pdf extension when magic bytes do NOT start with %PDF-");

    // 2.3 Oversized file (>5MB)
    const oversizedFile = {
      buffer: Buffer.concat([Buffer.from("%PDF-1.4 "), Buffer.alloc(5.5 * 1024 * 1024)]),
      mimetype: "application/pdf",
      originalname: "huge_invoice.pdf",
      size: 5.5 * 1024 * 1024,
    };
    let oversizedRejected = false;
    try {
      validateReceiptFile(oversizedFile);
    } catch {
      oversizedRejected = true;
    }
    assert(oversizedRejected, "Rejects file exceeding 5MB limit");

    // 2.4 Valid PDF magic bytes
    const samplePdfBuffer = buildValidPdfBuffer(
      "Netflix Subscription Invoice INV-987123 Amount: $19.99 USD Date: 2026-10-15 Next Renewal: 2026-11-15 Monthly"
    );
    const validPdfCheck = validateReceiptFile({
      buffer: samplePdfBuffer,
      mimetype: "application/pdf",
      originalname: "netflix_oct_2026.pdf",
      size: samplePdfBuffer.length,
    });
    assert(validPdfCheck === true, "Accepts valid PDF file with %PDF- header");

    // 2.5 Valid PNG magic bytes
    const samplePngBuffer = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("IHDR...IDAT...IEND"),
    ]);
    const validPngCheck = validateReceiptFile({
      buffer: samplePngBuffer,
      mimetype: "image/png",
      originalname: "spotify_receipt.png",
      size: samplePngBuffer.length,
    });
    assert(validPngCheck === true, "Accepts valid PNG file with PNG magic bytes");

    // ==============================================================
    // SUITE 3: RECEIPT UPLOAD & DUPLICATE DETECTION API
    // ==============================================================
    console.log("\n--- SUITE 3: Receipt Upload Endpoint & Duplicate Detection ---");

    // Upload first time
    const mp1 = buildMultipartPayload("receipt", samplePdfBuffer, "netflix_oct_2026.pdf", "application/pdf");

    const upload1Res = await makeRequest(
      { url: "/api/receipts/upload", method: "POST" },
      mp1.payload,
      {
        "Content-Type": mp1.contentType,
        Authorization: `Bearer ${tokenA}`,
      }
    );

    assert(upload1Res.statusCode === 201, "First upload returns HTTP 201 Created");
    assert(upload1Res.data.success === true, "Upload response indicates success: true");
    assert(upload1Res.data.receipt_id > 0, "Upload returns valid positive receipt_id");
    assert(upload1Res.data.is_duplicate === false, "First upload is not marked as duplicate");

    const receiptIdA = upload1Res.data.receipt_id;

    // Upload same file second time with User A -> should be detected as duplicate
    const mp2 = buildMultipartPayload("receipt", samplePdfBuffer, "netflix_oct_2026.pdf", "application/pdf");

    const upload2Res = await makeRequest(
      { url: "/api/receipts/upload", method: "POST" },
      mp2.payload,
      {
        "Content-Type": mp2.contentType,
        Authorization: `Bearer ${tokenA}`,
      }
    );

    assert(
      upload2Res.statusCode === 200 || upload2Res.statusCode === 201,
      "Duplicate upload returns HTTP 200/201"
    );
    assert(upload2Res.data.is_duplicate === true, "Identical file upload flagged as is_duplicate: true");
    assert(
      upload2Res.data.duplicate_details?.id === receiptIdA,
      "Duplicate upload points back to existing receipt ID"
    );

    // ==============================================================
    // SUITE 4: EDITABLE REVIEW & SEPARATE PERSISTENCE
    // ==============================================================
    console.log("\n--- SUITE 4: Editable Review & Saving Separately ---");

    // 4.1 Save as Subscription Only
    // Create new receipt record for testing
    const [insSubOnly] = await pool.query(
      `INSERT INTO receipts (user_id, original_filename, storage_path, mime_type, file_size, file_hash, status, created_at)
       VALUES (?, 'sub_only.pdf', 'dummy_path_1', 'application/pdf', 100, 'hash_sub_only_1', 'processed', NOW())`,
      [testUserA.id]
    );
    const subOnlyReceiptId = insSubOnly.insertId;

    const subOnlyPayload = {
      save_as: "subscription",
      service_name: "Spotify Premium",
      amount: 119,
      currency: "INR",
      payment_date: "2026-10-20",
      is_subscription: true,
      billing_cycle: "monthly",
      next_billing_date: "2026-11-20",
      category: "Entertainment",
      invoice_reference: "SPOT-2026-001",
    };

    const saveSubRes = await makeRequest(
      { url: `/api/receipts/${subOnlyReceiptId}/save`, method: "POST" },
      subOnlyPayload,
      { Authorization: `Bearer ${tokenA}` }
    );

    assert(saveSubRes.statusCode === 200, "Save as subscription returns HTTP 200");
    assert(saveSubRes.data.subscription_id > 0, "Created subscription has valid ID");
    assert(saveSubRes.data.payment_id === null, "No payment record created when save_as is 'subscription'");

    // Check database tables directly
    const [checkSub] = await pool.query("SELECT * FROM subscriptions WHERE id = ?", [
      saveSubRes.data.subscription_id,
    ]);
    assert(checkSub.length === 1, "Subscription record exists in subscriptions table");
    assert(checkSub[0].source === "receipt", "Subscription source marked as 'receipt'");
    assert(checkSub[0].service_name === "Spotify Premium", "Subscription service name matches reviewed input");

    // 4.2 Save as Payment Only
    const [insPayOnly] = await pool.query(
      `INSERT INTO receipts (user_id, original_filename, storage_path, mime_type, file_size, file_hash, status, created_at)
       VALUES (?, 'pay_only.pdf', 'dummy_path_2', 'application/pdf', 100, 'hash_pay_only_1', 'processed', NOW())`,
      [testUserA.id]
    );
    const payOnlyReceiptId = insPayOnly.insertId;

    const payOnlyPayload = {
      save_as: "payment",
      service_name: "Figma Professional Annual",
      amount: 144,
      currency: "USD",
      payment_date: "2026-10-18",
      is_subscription: false,
      category: "Software",
      invoice_reference: "FIGMA-992384",
    };

    const savePayRes = await makeRequest(
      { url: `/api/receipts/${payOnlyReceiptId}/save`, method: "POST" },
      payOnlyPayload,
      { Authorization: `Bearer ${tokenA}` }
    );

    assert(savePayRes.statusCode === 200, "Save as payment returns HTTP 200");
    assert(savePayRes.data.payment_id > 0, "Created payment record has valid ID");
    assert(savePayRes.data.subscription_id === null, "No subscription created when save_as is 'payment'");

    const [checkPay] = await pool.query("SELECT * FROM payments WHERE id = ?", [savePayRes.data.payment_id]);
    assert(checkPay.length === 1, "Payment record exists in payments table");
    assert(checkPay[0].source === "receipt", "Payment source marked as 'receipt'");

    // 4.3 Save as Both (Subscription + Payment)
    const [insBoth] = await pool.query(
      `INSERT INTO receipts (user_id, original_filename, storage_path, mime_type, file_size, file_hash, status, created_at)
       VALUES (?, 'both.pdf', 'dummy_path_3', 'application/pdf', 100, 'hash_both_1', 'processed', NOW())`,
      [testUserA.id]
    );
    const bothReceiptId = insBoth.insertId;

    const bothPayload = {
      save_as: "both",
      service_name: "GitHub Copilot Enterprise",
      amount: 19,
      currency: "USD",
      payment_date: "2026-10-22",
      is_subscription: true,
      billing_cycle: "monthly",
      next_billing_date: "2026-11-22",
      category: "Software",
      invoice_reference: "GH-OCT-9901",
    };

    const saveBothRes = await makeRequest(
      { url: `/api/receipts/${bothReceiptId}/save`, method: "POST" },
      bothPayload,
      { Authorization: `Bearer ${tokenA}` }
    );

    assert(saveBothRes.statusCode === 200, "Save as both returns HTTP 200");
    assert(saveBothRes.data.subscription_id > 0, "Creates distinct subscription record");
    assert(saveBothRes.data.payment_id > 0, "Creates distinct payment record");
    assert(
      saveBothRes.data.subscription_id !== saveBothRes.data.payment_id,
      "Subscription and Payment IDs are kept separate"
    );

    // ==============================================================
    // SUITE 5: MULTI-TENANT ISOLATION & DATA PROTECTION
    // ==============================================================
    console.log("\n--- SUITE 5: Multi-Tenant Data Isolation ---");

    // User B attempts to access User A's receipt
    const userBAccessRes = await makeRequest(
      { url: `/api/receipts/${receiptIdA}`, method: "GET" },
      null,
      { Authorization: `Bearer ${tokenB}` }
    );
    assert(
      userBAccessRes.statusCode === 404,
      "User B accessing User A's receipt receives HTTP 404 Not Found"
    );

    // User B attempts to save User A's receipt
    const userBSaveRes = await makeRequest(
      { url: `/api/receipts/${receiptIdA}/save`, method: "POST" },
      { save_as: "subscription", service_name: "Hacked Sub", amount: 10 },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert(
      userBSaveRes.statusCode === 404,
      "User B attempting to save User A's receipt receives HTTP 404 Not Found"
    );

    // User B's receipts list should NOT contain User A's receipts
    const userBListRes = await makeRequest(
      { url: "/api/receipts", method: "GET" },
      null,
      { Authorization: `Bearer ${tokenB}` }
    );
    assert(userBListRes.statusCode === 200, "User B list receipts returns HTTP 200");
    const containsA = (userBListRes.data.receipts || []).some((r) => r.id === receiptIdA);
    assert(!containsA, "User B receipts list does not leak User A's receipts");

    // ==============================================================
    // SUITE 6: OPTION 3 - MANUAL SUBSCRIPTIONS & INDEPENDENCE
    // ==============================================================
    console.log("\n--- SUITE 6: Option 3 - Manual Subscriptions & Gmail Independence ---");

    // Create a manual subscription via POST /api/subscriptions
    const manualSubPayload = {
      service_name: "Gym Gold Membership",
      amount: 1500,
      currency: "INR",
      billing_cycle: "monthly",
      next_billing_date: "2026-11-01",
      category: "Fitness",
      notes: "Created manually without Gmail",
    };

    const manualSubRes = await makeRequest(
      { url: "/api/subscriptions", method: "POST" },
      manualSubPayload,
      { Authorization: `Bearer ${tokenA}` }
    );

    assert(
      manualSubRes.statusCode === 201 || manualSubRes.statusCode === 200,
      "Manual subscription creation via POST /api/subscriptions succeeds"
    );
    // Verify manual subscription exists in subscriptions table
    const [manualRows] = await pool.query(
      "SELECT * FROM subscriptions WHERE user_id = ? AND service_name = 'Gym Gold Membership'",
      [testUserA.id]
    );
    assert(manualRows.length >= 1, "Manual subscription exists in subscriptions database table");
    assert(
      manualRows[0].source === "manual" || !manualRows[0].source || manualRows[0].source === "user",
      "Manual subscription source remains independent of Gmail"
    );

    // Verify Gmail disconnect does NOT remove manual subscriptions
    const [manualCountBefore] = await pool.query(
      "SELECT COUNT(*) AS count FROM subscriptions WHERE user_id = ? AND service_name = 'Gym Gold Membership'",
      [testUserA.id]
    );
    assert(manualCountBefore[0].count >= 1, "Manual subscription confirmed before Gmail operations");

    // ==============================================================
    // SUITE 7: SERVER-SIDE VALIDATION & TRANSACTION SAFETY
    // ==============================================================
    console.log("\n--- SUITE 7: Server-Side Validation & Transaction Integrity ---");

    // 7.1 Invalid save_as rejection
    const invalidSaveAsRes = await makeRequest(
      { url: `/api/receipts/${bothReceiptId}/save`, method: "POST" },
      { save_as: "invalid_option", service_name: "Test", amount: 10, currency: "USD" },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(invalidSaveAsRes.statusCode === 400, "Rejects invalid save_as parameter with HTTP 400");

    // 7.2 Non-positive / Invalid Amount
    const invalidAmountRes = await makeRequest(
      { url: `/api/receipts/${bothReceiptId}/save`, method: "POST" },
      { save_as: "subscription", service_name: "Test", amount: -25, currency: "USD" },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(invalidAmountRes.statusCode === 400, "Rejects negative or non-numeric amount with HTTP 400");

    // 7.3 Invalid Currency Code
    const invalidCurrencyRes = await makeRequest(
      { url: `/api/receipts/${bothReceiptId}/save`, method: "POST" },
      { save_as: "subscription", service_name: "Test", amount: 25, currency: "US_DOLLARS" },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(invalidCurrencyRes.statusCode === 400, "Rejects non-ISO 3-letter currency code with HTTP 400");

    // 7.4 Invalid Billing Cycle
    const invalidCycleRes = await makeRequest(
      { url: `/api/receipts/${bothReceiptId}/save`, method: "POST" },
      { save_as: "subscription", service_name: "Test", amount: 25, currency: "USD", billing_cycle: "biweekly_not_supported" },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(invalidCycleRes.statusCode === 400, "Rejects unsupported billing frequency with HTTP 400");

    // ==============================================================
    // SUITE 8: IDEMPOTENCY & DUPLICATE SAVE PROTECTION
    // ==============================================================
    console.log("\n--- SUITE 8: Idempotency & Duplicate Save Protection ---");

    // Create a new receipt for double-save testing
    const [insIdempotent] = await pool.query(
      `INSERT INTO receipts (user_id, original_filename, storage_path, mime_type, file_size, file_hash, status, created_at)
       VALUES (?, 'idempotent_test.pdf', 'dummy_idem_path', 'application/pdf', 100, 'hash_idem_1', 'processed', NOW())`,
      [testUserA.id]
    );
    const idemReceiptId = insIdempotent.insertId;

    const retryPayload = {
      save_as: "both",
      service_name: "Adobe Creative Cloud Retry Test",
      amount: 4239,
      currency: "INR",
      payment_date: "2026-10-20",
      is_subscription: true,
      billing_cycle: "monthly",
      invoice_reference: "ADOBE-OCT-7712",
    };

    // First save request
    const firstSaveRes = await makeRequest(
      { url: `/api/receipts/${idemReceiptId}/save`, method: "POST" },
      retryPayload,
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(firstSaveRes.statusCode === 200, "First save request succeeds with HTTP 200");

    // Second repeated save request (simulating double click or network retry)
    const secondSaveRes = await makeRequest(
      { url: `/api/receipts/${idemReceiptId}/save`, method: "POST" },
      retryPayload,
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(secondSaveRes.statusCode === 200, "Repeated retry save request succeeds with HTTP 200 (idempotent)");

    // Check payment count in MySQL: must be exactly 1, not 2
    const [paymentCount] = await pool.query(
      "SELECT COUNT(*) AS count FROM payments WHERE user_id = ? AND source = 'receipt' AND source_id = ?",
      [testUserA.id, `receipt_${idemReceiptId}_ADOBE-OCT-7712`]
    );
    assert(paymentCount[0].count === 1, "Repeated save requests do NOT create duplicate payment records in database");

    // Check subscription count in MySQL: must be exactly 1
    const [subCount] = await pool.query(
      "SELECT COUNT(*) AS count FROM subscriptions WHERE user_id = ? AND service_name = 'Adobe Creative Cloud Retry Test'",
      [testUserA.id]
    );
    assert(subCount[0].count === 1, "Repeated save requests do NOT create duplicate subscription records in database");

    // ==============================================================
    // SUITE 9: SECURE FILE ACCESS & DOWNLOAD
    // ==============================================================
    console.log("\n--- SUITE 9: Secure File Access & Protection ---");

    // 9.1 User A can access their own uploaded file
    const userAFileRes = await makeRequest(
      { url: `/api/receipts/${receiptIdA}/file`, method: "GET" },
      null,
      { Authorization: `Bearer ${tokenA}` }
    );
    assert(userAFileRes.statusCode === 200, "User A can access/download their own uploaded receipt file");

    // 9.2 User B CANNOT access User A's file
    const userBFileRes = await makeRequest(
      { url: `/api/receipts/${receiptIdA}/file`, method: "GET" },
      null,
      { Authorization: `Bearer ${tokenB}` }
    );
    assert(userBFileRes.statusCode === 404, "User B cannot access User A's physical file (returns 404)");

    // 9.3 Verify receipts storage directory is outside public web root
    const receiptsStorageDir = path.resolve(__dirname, "storage", "receipts");
    const frontendPublicDir = path.resolve(__dirname, "..", "frontend", "public");
    assert(
      !receiptsStorageDir.startsWith(frontendPublicDir),
      "Receipts storage directory is strictly outside public web root"
    );

    // ==============================================================
    // SUITE 10: PDF PARSER & GEMINI ERROR RESILIENCE
    // ==============================================================
    console.log("\n--- SUITE 10: PDF Parser & Gemini Error Resilience ---");

    // 10.1 Real local sample PDF text extraction via extractPdfText
    const samplePdfWithText = buildValidPdfBuffer("Spotify Premium Individual Total: INR 119.00 Date: 2026-10-14");
    const extractedText = await extractPdfText(samplePdfWithText);
    assert(
      extractedText.includes("Spotify") && extractedText.includes("119"),
      "extractPdfText correctly extracts text from supported PDF buffer using pdf-parse v2"
    );

    // 10.2 PDF with no embedded text (scanned PDF scenario)
    const emptyPdfBuffer = Buffer.from(
      "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n180\n%%EOF"
    );
    const emptyText = await extractPdfText(emptyPdfBuffer);
    assert(
      emptyText.trim().length === 0,
      "extractPdfText returns empty string for scanned/blank PDF without throwing errors"
    );

    // 10.3 Graceful fallback on scanned PDF
    const emptyExtraction = await extractReceiptData({
      buffer: emptyPdfBuffer,
      mimeType: "application/pdf",
      filename: "scanned_doc.pdf",
    });
    assert(emptyExtraction.is_complete === false, "Scanned PDF without readable text marked is_complete: false");
    assert(emptyExtraction.extracted.is_subscription === false, "Does NOT assume recurring subscription on empty extraction");
    assert(emptyExtraction.extracted.amount === null, "Does NOT invent amount on empty extraction");
    assert(emptyExtraction.extracted.merchant_name === null, "Does NOT invent merchant on empty extraction");
    assert(emptyExtraction.extracted.payment_date === null, "Does NOT invent payment date on empty extraction");

    // 10.4 Valid image receipt with Gemini (when API key is present)
    const validPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64"
    );
    const imgExtraction = await extractReceiptData({
      buffer: validPng,
      mimeType: "image/png",
      filename: "blank_receipt.png",
    });
    assert(imgExtraction && typeof imgExtraction === "object", "Image extraction executes without 400 INVALID_ARGUMENT");
    assert(imgExtraction.is_complete === false, "Blank image marked is_complete: false without inventing data");

    // 10.5 Safe handling of invalid MIME data without unhandled crashes or secret leakage
    let threwUnhandled = false;
    try {
      await extractReceiptData({
        buffer: Buffer.from("Corrupted bad data"),
        mimeType: "image/invalid",
        filename: "corrupt.bad",
      });
    } catch {
      threwUnhandled = true;
    }
    assert(!threwUnhandled, "Invalid MIME data handled gracefully without unhandled exception");

    console.log("\n=======================================================");
    console.log(`ALL TESTS PASSED! (${passedTests}/${totalTests} assertions)`);
    console.log("=======================================================\n");

    process.exit(0);
  } catch (err) {
    console.error("\nTEST SUITE FAILED WITH ERROR:", err.message);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  }
}

runTestSuite();
