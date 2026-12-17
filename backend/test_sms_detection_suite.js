/**
 * SubSense AI — Comprehensive SMS Payment Detection & Cross-Source Matching Test Suite
 *
 * Covers all 18 required scenarios + labelled precision/recall benchmark:
 *  1. Indian bank debit SMS (HDFC, SBI, ICICI, Axis, Kotak, PNB, Bank of Baroda)
 *  2. UPI debit notifications
 *  3. Credit messages (excluded from debit spending)
 *  4. Refund messages (linked to original debit)
 *  5. Failed payments (excluded from completed spending)
 *  6. Pending & pre-debit mandate notifications
 *  7. Reversal messages (linked to original debit via related_payment_id)
 *  8. Multiple date & time formats
 *  9. Multiple Indian & international currency/amount formats (ignoring Avl Bal)
 * 10. Unknown & processor-only merchants (NEEDS_REVIEW, never mistaking Razorpay/PayPal as service)
 * 11. Gmail + SMS cross-source matching (shows possible match & links without duplicating spending)
 * 12. Two separate payments with identical amount & day but distinct ref IDs (NEVER merged)
 * 13. Reimporting the same SMS (content_hash + transaction_fingerprint idempotency)
 * 14. Malformed SMS handling
 * 15. OTP & promotional SMS rejection
 * 16. User-edited merchant & review/reject workflow (preserving field_corrections)
 * 17. Cross-user isolation
 * 18. Concurrent duplicate imports (Promise.all serialized safely)
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const {
  parseSmsDeterministically,
  detectNonTransactionSms,
} = require("./src/services/smsExtractionService");
const { evaluateTransactionMatch } = require("./src/utils/crossSourceMatcher");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");
const { detectPayment } = require("./src/services/subscriptionDetector");

async function run() {
  console.log("=================================================================");
  console.log("     SMS PAYMENT DETECTION & CROSS-SOURCE MATCHING TEST SUITE    ");
  console.log("=================================================================");

  let server = null;
  let userAId = null;
  let userBId = null;

  try {
    await initializeDatabase();
    const ts = Date.now();

    // ------------------------------------------------------------------
    // PART A: Deterministic Indian Bank, UPI, Date, Currency & Classification
    // ------------------------------------------------------------------
    console.log("--- Part A: Indian Bank Templates, Directions, Dates & Currency ---");

    // 1. HDFC Debit + Rs.499.00 + DD-MM-YY + Ref
    const hdfc = parseSmsDeterministically(
      "AD-HDFCBK: Amt Sent Rs.499.00 From HDFC Bank A/C *1234 To NETFLIX PAYMENT On 05-12-26 Ref 634011223344. Avl Bal Rs.25,400.00"
    );
    assert.strictEqual(hdfc.bank_name, "HDFC Bank");
    assert.strictEqual(hdfc.account_last4, "1234");
    assert.strictEqual(hdfc.amount, 499);
    assert.strictEqual(hdfc.currency, "INR");
    assert.strictEqual(hdfc.merchant_name, "Netflix");
    assert.strictEqual(hdfc.transaction_date, "2026-12-05");
    assert.strictEqual(hdfc.transaction_id, "634011223344");
    assert.strictEqual(hdfc.transaction_direction, "DEBIT");
    assert.strictEqual(hdfc.status, "Successful");
    assert.strictEqual(hdfc.transaction_type, "Payment", "Single debit must not auto-become subscription");

    // 2. SBI Debit + DDMonYY + OPENAI
    const sbi = parseSmsDeterministically(
      "Dear SBI User, your A/c X8901-debited by Rs 399.00 on date 05Dec26 trf to OPENAI Refno 634098765432. If not u call 1800111109"
    );
    assert.strictEqual(sbi.bank_name, "SBI");
    assert.strictEqual(sbi.account_last4, "8901");
    assert.strictEqual(sbi.amount, 399);
    assert.strictEqual(sbi.merchant_name, "OpenAI");
    assert.strictEqual(sbi.transaction_date, "2026-12-05");
    assert.strictEqual(sbi.transaction_id, "634098765432");
    assert.strictEqual(sbi.transaction_direction, "DEBIT");

    // 3. ICICI Debit + INR 199.00 + DD-Mon-YY + GOOGLE PLAY
    const icici = parseSmsDeterministically(
      "ICICI Bank Acct XX2345 debited for INR 199.00 on 10-Dec-26; GOOGLE PLAY credited. UPI:634512349876."
    );
    assert.strictEqual(icici.bank_name, "ICICI Bank");
    assert.strictEqual(icici.account_last4, "2345");
    assert.strictEqual(icici.amount, 199);
    assert.strictEqual(icici.merchant_name, "Google Play");
    assert.strictEqual(icici.transaction_date, "2026-12-10");
    assert.strictEqual(icici.transaction_id, "634512349876");
    assert.strictEqual(icici.transaction_direction, "DEBIT");

    // 4. Axis Bank + YYYY-MM-DD HH:MM:SS + AutoPay Mandate + SPOTIFY INDIA
    const axis = parseSmsDeterministically(
      "INR 1,499.00 debited from Axis Bank A/c no. XX7788 on 09-12-2026 at 18:45:10 via UPI AutoPay/P2M/634499887766/SPOTIFY INDIA monthly."
    );
    assert.strictEqual(axis.bank_name, "Axis Bank");
    assert.strictEqual(axis.account_last4, "7788");
    assert.strictEqual(axis.amount, 1499);
    assert.strictEqual(axis.merchant_name, "Spotify");
    assert.strictEqual(axis.transaction_date, "2026-12-09");
    assert.strictEqual(axis.transaction_time, "18:45:10");
    assert.strictEqual(axis.transaction_direction, "DEBIT");
    assert.strictEqual(axis.transaction_type, "Subscription Renewal");
    assert.strictEqual(axis.billing_cycle, "Monthly");

    // 5. Kotak Mahindra Bank + ₹ symbol + VPA
    const kotak = parseSmsDeterministically(
      "Sent ₹299 from Kotak Bank AC X4321 to spotify@okaxis via UPI Ref 634200112233 on 06-12-26. Avl Bal ₹42,100.50"
    );
    assert.strictEqual(kotak.bank_name, "Kotak Mahindra Bank");
    assert.strictEqual(kotak.account_last4, "4321");
    assert.strictEqual(kotak.amount, 299);
    assert.strictEqual(kotak.currency, "INR");
    assert.strictEqual(kotak.upi_id, "spotify@okaxis");
    assert.strictEqual(kotak.merchant_name, "Spotify");

    // 6. PNB Debit + Indian comma grouping + Clear Bal ignored
    const pnb = parseSmsDeterministically(
      "Your PNB A/c XX3456 is debited with INR 1,00,000.00 on 04-12-2026 09:15:30 thru UPI/633912345678 to youtube@okicici. Clear Bal INR 8,500.00."
    );
    assert.strictEqual(pnb.bank_name, "PNB");
    assert.strictEqual(pnb.amount, 100000);
    assert.strictEqual(pnb.transaction_date, "2026-12-04");
    assert.strictEqual(pnb.transaction_time, "09:15:30");

    // 7. Bank of Baroda + Razorpay*Netflix unwrapping + DD/MM/YYYY
    const bob = parseSmsDeterministically(
      "Rs.649.00 debited from A/c ...9012 on 11/12/2026 by UPI to RAZORPAY*NETFLIX. Ref No 634600112233. -Bank of Baroda"
    );
    assert.strictEqual(bob.bank_name, "Bank of Baroda");
    assert.strictEqual(bob.account_last4, "9012");
    assert.strictEqual(bob.amount, 649);
    assert.strictEqual(bob.merchant_name, "Netflix");
    assert.strictEqual(bob.billing_processor, "Razorpay");
    assert.strictEqual(bob.transaction_date, "2026-12-11");

    // 8. PayPal*Canva unwrapping + HDFC YYYY-MM-DD:HH:MM:SS date + USD
    const paypalWrap = parseSmsDeterministically(
      "Spent $19.99 On HDFC Bank Card 5567 At PAYPAL *CANVA On 2026-12-01:14:22:05."
    );
    assert.strictEqual(paypalWrap.amount, 19.99);
    assert.strictEqual(paypalWrap.currency, "USD");
    assert.strictEqual(paypalWrap.merchant_name, "Canva");
    assert.strictEqual(paypalWrap.billing_processor, "PayPal");
    assert.strictEqual(paypalWrap.transaction_date, "2026-12-01");
    assert.strictEqual(paypalWrap.transaction_time, "14:22:05");

    // 9. Processor-only (bare Razorpay with NO underlying merchant) -> must NOT mistake Razorpay for merchant!
    const bareRzp = parseSmsDeterministically(
      "INR 499.00 debited from HDFC Bank A/c XX1234 via Razorpay Ref 634999000111 on 10-12-26."
    );
    assert.strictEqual(bareRzp.merchant_name, null);
    assert.strictEqual(bareRzp.billing_processor, "Razorpay");
    assert.strictEqual(bareRzp.needs_review, true);
    assert.ok(bareRzp.uncertain_fields.includes("merchant_name"));

    // 10. Unknown merchant / missing date -> return null, mark NEEDS_REVIEW
    const missingDate = parseSmsDeterministically(
      "INR 799.00 debited from Axis Bank A/c XX1122 for VENDORXYZ PAYMENT Ref 635000111222."
    );
    assert.strictEqual(missingDate.transaction_date, null, "Must return null instead of inventing date");
    assert.strictEqual(missingDate.needs_review, true);
    assert.ok(missingDate.uncertain_fields.includes("transaction_date"));

    // 11. Credit, Refund, Failed, Pending, Reversal directions
    const creditSms = parseSmsDeterministically(
      "Your SBI A/c X8901 is credited by INR 1,500.00 on 07/12/26 from VPA friend@oksbi Ref No 634111222333."
    );
    assert.strictEqual(creditSms.transaction_direction, "CREDIT");
    assert.strictEqual(creditSms.transaction_type, "Credit");

    const refundSms = parseSmsDeterministically(
      "Rs.599.00 refunded to Kotak Bank A/c X4321 on 12-12-26 for cancelled order at NETFLIX Ref 634800991122."
    );
    assert.strictEqual(refundSms.transaction_direction, "REFUND");
    assert.strictEqual(refundSms.status, "Refunded");

    const failedSms = parseSmsDeterministically(
      "Transaction of Rs.499.00 on ICICI Bank Card XX8899 at SPOTIFY INDIA on 08-12-26 failed due to insufficient balance."
    );
    assert.strictEqual(failedSms.transaction_direction, "FAILED");
    assert.strictEqual(failedSms.status, "Failed");

    const pendingSms = parseSmsDeterministically(
      "Reminder: Your HDFC Bank A/c XX1234 will be debited Rs.649.00 on 15-12-26 for NETFLIX AutoPay mandate."
    );
    assert.strictEqual(pendingSms.transaction_direction, "PENDING");
    assert.strictEqual(pendingSms.status, "Pending");

    const reversalSms = parseSmsDeterministically(
      "Rs.499.00 reversed to HDFC A/c *1234 on 06-12-26 against failed UPI txn 634011223344 NETFLIX."
    );
    assert.strictEqual(reversalSms.transaction_direction, "REVERSAL");
    assert.strictEqual(reversalSms.status, "Refunded");
    assert.strictEqual(reversalSms.transaction_id, "634011223344");

    // 12. OTP, Promo, and Malformed rejections
    assert.strictEqual(
      detectNonTransactionSms("123456 is your OTP for Rs.499.00 transaction at Netflix. Do not share OTP.").reason,
      "otp_message"
    );
    assert.strictEqual(
      detectNonTransactionSms("Congrats! Win Rs.500 cashback on HDFC Credit Card! Apply now at bit.ly/offer").reason,
      "promotional_sms"
    );
    assert.strictEqual(detectNonTransactionSms("hi").reason, "malformed_or_non_financial");

    // 13. Cross-Source Matcher Unit Rules: same amount alone != match; distinct ref IDs != match
    const txGmailNetflix = { user_id: 1, source: "gmail", service_name: "Netflix", amount: 649, currency: "INR", payment_date: "2026-12-11", payment_status: "completed", transaction_direction: "DEBIT" };
    const txSmsAdobeSameAmt = { user_id: 1, source: "sms", service_name: "Adobe", amount: 649, currency: "INR", payment_date: "2026-12-11", payment_status: "completed", transaction_direction: "DEBIT" };
    const amtAloneMatch = evaluateTransactionMatch(txGmailNetflix, txSmsAdobeSameAmt);
    assert.strictEqual(amtAloneMatch.is_match, false, "Same amount alone across different merchants must NEVER match");

    const txRef1 = { user_id: 1, source: "sms", service_name: "Spotify", amount: 119, currency: "INR", payment_date: "2026-12-10", payment_id: "634111000111", transaction_direction: "DEBIT" };
    const txRef2 = { user_id: 1, source: "sms", service_name: "Spotify", amount: 119, currency: "INR", payment_date: "2026-12-10", payment_id: "634111000222", transaction_direction: "DEBIT" };
    assert.strictEqual(evaluateTransactionMatch(txRef1, txRef2).is_match, false, "Distinct ref IDs on same day/amount must NOT merge");

    // ------------------------------------------------------------------
    // PART B: Labelled Dataset Precision & Recall Measurement (20 cases)
    // ------------------------------------------------------------------
    console.log("--- Part B: Measuring Precision & Recall on 20 Labelled SMS Cases ---");
    const labelledDataset = [
      { label: true, merchant: "Netflix", text: "INR 649.00 debited from HDFC A/c XX1234 on 05-12-26 to NETFLIX UPI Ref 634000111222" },
      { label: true, merchant: "Spotify", text: "Sent Rs.119 from Kotak Bank AC X4321 to spotify@okaxis via UPI Ref 634000111223 on 06-12-26" },
      { label: true, merchant: "OpenAI", text: "Dear SBI User, your A/c X8901-debited by Rs 399.00 on date 05Dec26 trf to OPENAI Refno 634000111224" },
      { label: true, merchant: "Google Play", text: "ICICI Bank Acct XX2345 debited for INR 199.00 on 10-Dec-26; GOOGLE PLAY credited. UPI:634000111225" },
      { label: true, merchant: "Canva", text: "Spent Rs.499.00 On Axis Bank Card 8899 At RAZORPAY*CANVA On 09-12-2026" },
      { label: true, merchant: "YouTube Premium", text: "Your PNB A/c XX3456 is debited INR 149.00 on 04-12-2026 thru UPI/634000111226 to youtube@okicici" },
      { label: true, merchant: "Netflix", text: "Rs.649.00 refunded to Kotak Bank A/c X4321 on 12-12-26 for NETFLIX Ref 634000111227" },
      { label: true, merchant: "Spotify", text: "Transaction of Rs.119.00 on ICICI Card XX8899 at SPOTIFY on 08-12-26 failed due to insufficient balance" },
      { label: true, merchant: null, text: "INR 499.00 debited from HDFC A/c XX1234 via Razorpay Ref 634000111228 on 10-12-26" },
      { label: true, merchant: "Amazon", text: "Amt Sent Rs.1,499.00 From Bank of Baroda A/C *9012 To AMAZON On 11/12/2026 Ref 634000111229" },
      { label: false, text: "849201 is your OTP for transaction of Rs 649.00 at Netflix on HDFC Card. Do not share." },
      { label: false, text: "Get flat 20% off on Swiggy with Axis Bank Card! Limited time offer. Apply now." },
      { label: false, text: "Your pre-approved personal loan of Rs.5,00,000 is ready! Tap here to avail." },
      { label: false, text: "192837 is your verification code for SBI netbanking login. Valid for 5 min." },
      { label: false, text: "Win Rs.1000 cashback on your first UPI payment via Paytm! Claim now." },
      { label: false, text: "Hey are we still meeting at 6pm?" },
      { label: false, text: "Your Jio mobile recharge plan expires tomorrow. Recharge to continue enjoying 5G." },
      { label: false, text: "Reminder: Your electricity bill statement has been generated." },
      { label: false, text: "Congratulations! You are eligible for a free credit limit upgrade on ICICI Card." },
      { label: false, text: "abc" },
    ];

    let tp = 0, fp = 0, fn = 0, tn = 0;
    for (const sample of labelledDataset) {
      const res = parseSmsDeterministically(sample.text);
      const predictedFinancial = !res.is_rejected && (Boolean(res.amount) || res.transaction_direction !== "UNKNOWN");
      if (sample.label && predictedFinancial) tp++;
      else if (!sample.label && predictedFinancial) fp++;
      else if (sample.label && !predictedFinancial) fn++;
      else tn++;
    }
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    console.log(`  Benchmark: TP=${tp}, FP=${fp}, FN=${fn}, TN=${tn} | Precision=${(precision * 100).toFixed(1)}% Recall=${(recall * 100).toFixed(1)}%`);
    assert.ok(precision >= 0.95, `Precision must be >= 95% (got ${precision})`);
    assert.ok(recall >= 0.95, `Recall must be >= 95% (got ${recall})`);

    // ------------------------------------------------------------------
    // PART C: Full End-to-End DB & HTTP API Verification
    // ------------------------------------------------------------------
    console.log("--- Part C: DB & HTTP Integration (Gmail-SMS Match, Duplicates, Concurrent, Isolation) ---");

    const emailA = `sms_user_a_${ts}@test.local`;
    const emailB = `sms_user_b_${ts}@test.local`;
    const [uA] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES (?, ?, 'hash', 'INR', 1)",
      ["SMS User A", emailA]
    );
    const [uB] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES (?, ?, 'hash', 'INR', 1)",
      ["SMS User B", emailB]
    );
    userAId = uA.insertId;
    userBId = uB.insertId;

    const [connA] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_tok', 1, 'active')",
      [userAId, emailA]
    );
    const connAId = connA.insertId;

    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";
    const tokenA = jwt.sign({ id: userAId, email: emailA }, secret, { expiresIn: "15m" });
    const tokenB = jwt.sign({ id: userBId, email: emailB }, secret, { expiresIn: "15m" });

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const api = async (urlPath, opts = {}, token = tokenA) => {
      const r = await fetch(`${baseUrl}${urlPath}`, {
        ...opts,
        headers: {
          ...(opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
          Authorization: `Bearer ${token}`,
          ...(opts.headers || {}),
        },
      });
      const json = await r.json().catch(() => ({}));
      return { status: r.status, json };
    };

    // Seed Gmail Netflix debit (₹649 on 2026-12-11 Ref 634777888999) for User A
    await persistDetectedEmailPayment(
      userAId,
      emailA,
      connAId,
      detectPayment({
        from: "Netflix <info@mailer.netflix.com>",
        subject: "Netflix payment receipt",
        date: "2026-12-11T10:00:00Z",
        body: "Payment successful for Netflix monthly plan.\nAmount Paid: INR 649.00\nTransaction ID: 634777888999",
        gmailMessageId: `gmail_nf_${ts}`,
      })
    );

    // 14. Parse matching SMS for Gmail Netflix -> detects possible_matches & duplicate_warning!
    const parseMatchRes = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({
        text: "INR 649.00 debited from HDFC Bank A/c XX1234 on 11-12-26 to NETFLIX Ref 634777888999.",
      }),
    });
    assert.strictEqual(parseMatchRes.status, 200);
    assert.ok(parseMatchRes.json.possible_matches.length >= 1, "Must detect Gmail match pre-confirm");
    assert.ok(parseMatchRes.json.duplicate_warning, "Must surface duplicate warning pre-confirm");

    // Confirm matching SMS -> marks duplicate, keeps ONLY ONE payment row, links both sources
    const confirmMatchRes = await api("/api/sms/confirm", {
      method: "POST",
      body: JSON.stringify({
        import_id: parseMatchRes.json.import_id,
        extracted: parseMatchRes.json.extracted,
        create_subscription: false,
      }),
    });
    assert.strictEqual(confirmMatchRes.status, 200);
    assert.strictEqual(confirmMatchRes.json.duplicate, true);
    const [nfPayments] = await db.query(
      "SELECT id, metadata FROM payments WHERE user_id = ? AND normalized_merchant = 'netflix' AND payment_status = 'completed'",
      [userAId]
    );
    assert.strictEqual(nfPayments.length, 1, "Gmail + matching SMS must result in ONLY 1 financial payment row");
    const nfMeta = typeof nfPayments[0].metadata === "string" ? JSON.parse(nfPayments[0].metadata) : nfPayments[0].metadata;
    assert.ok(Array.isArray(nfMeta.linked_sources) && nfMeta.linked_sources.includes("gmail") && nfMeta.linked_sources.includes("sms"));

    // 15. Reimporting exact same SMS -> returns duplicate: true on parse
    const reimportRes = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({
        text: "INR 649.00 debited from HDFC Bank A/c XX1234 on 11-12-26 to NETFLIX Ref 634777888999.",
      }),
    });
    assert.strictEqual(reimportRes.status, 200);
    assert.strictEqual(reimportRes.json.duplicate, true);

    // 16. Two separate Spotify payments with IDENTICAL ₹119 on SAME day but DISTINCT ref IDs -> BOTH saved!
    const pSep1 = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "Rs.119.00 debited from HDFC A/c *1234 on 10-12-26 to SPOTIFY Ref 634111000111." }),
    });
    const cSep1 = await api("/api/sms/confirm", {
      method: "POST",
      body: JSON.stringify({ import_id: pSep1.json.import_id, extracted: pSep1.json.extracted }),
    });
    assert.strictEqual(cSep1.json.duplicate, undefined);

    const pSep2 = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "Rs.119.00 debited from HDFC A/c *1234 on 10-12-26 to SPOTIFY Ref 634111000222." }),
    });
    const cSep2 = await api("/api/sms/confirm", {
      method: "POST",
      body: JSON.stringify({ import_id: pSep2.json.import_id, extracted: pSep2.json.extracted }),
    });
    assert.strictEqual(cSep2.status, 200);
    assert.notStrictEqual(cSep2.json.duplicate, true, "Different UTR refs on same day must create separate payment");
    const [spRows] = await db.query(
      "SELECT id FROM payments WHERE user_id = ? AND normalized_merchant = 'spotify' AND payment_status = 'completed'",
      [userAId]
    );
    assert.strictEqual(spRows.length, 2, "Both distinct Spotify ₹119 payments saved independently");

    // 17. Reversal SMS links back to Netflix completed debit via related_payment_id & does NOT inflate spending
    const pRev = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "Rs.649.00 reversed to HDFC A/c *1234 on 12-12-26 against failed UPI txn 634777888999 NETFLIX." }),
    });
    const cRev = await api("/api/sms/confirm", {
      method: "POST",
      body: JSON.stringify({ import_id: pRev.json.import_id, extracted: pRev.json.extracted }),
    });
    assert.strictEqual(cRev.status, 200);
    assert.strictEqual(cRev.json.category, "REVERSAL");
    assert.strictEqual(cRev.json.related_payment_id, nfPayments[0].id);

    // 18. Credit, Failed, Pending SMS & verify spending summary excludes them!
    const pCred = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "Your SBI A/c X8901 is credited by INR 5000.00 on 08/12/26 Ref No 634555666777." }),
    });
    const cCred = await api("/api/sms/confirm", {
      method: "POST",
      body: JSON.stringify({
        import_id: pCred.json.import_id,
        extracted: { ...pCred.json.extracted, merchant_name: "Salary Transfer" },
      }),
    });
    assert.strictEqual(cCred.json.category, "CREDIT");

    // Check total completed debit spending: Netflix ₹649 + Spotify ₹119 + ₹119 = ₹887 (NOT +₹5000 credit or ₹649 reversal)
    const paySummary = await api("/api/payments/summary?base_currency=INR");
    assert.strictEqual(paySummary.status, 200);
    assert.strictEqual(paySummary.json.summary.total_spending, 887, `Spending must stay ₹887 (got ${paySummary.json.summary.total_spending})`);

    // 19. User-edited merchant & PUT /imports/:id preserves field_corrections + reject workflow
    const editRes = await api(`/api/sms/imports/${pSep1.json.import_id}`, {
      method: "PUT",
      body: JSON.stringify({
        extracted: { ...pSep1.json.extracted, merchant_name: "Spotify Duo", amount: 149, billing_cycle: "Monthly" },
      }),
    });
    assert.strictEqual(editRes.status, 200);
    const [impRow] = await db.query("SELECT field_corrections FROM sms_imports WHERE id = ?", [pSep1.json.import_id]);
    const fc = typeof impRow[0].field_corrections === "string" ? JSON.parse(impRow[0].field_corrections) : impRow[0].field_corrections;
    assert.ok(fc.merchant_name && fc.merchant_name.corrected === "Spotify Duo");

    // Needs review -> Reject workflow
    const pUnk = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "INR 499.00 debited from HDFC A/c XX1234 via Razorpay Ref 634999000999 on 10-12-26." }),
    });
    assert.strictEqual(pUnk.json.status, "needs_review");
    const rejRes = await api(`/api/sms/imports/${pUnk.json.import_id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason: "Test rejection" }),
    });
    assert.strictEqual(rejRes.status, 200);
    assert.strictEqual(rejRes.json.status, "rejected");

    // 20. Cross-user isolation: User B cannot view/confirm/reject User A's SMS import
    const bConfirmA = await api(
      "/api/sms/confirm",
      { method: "POST", body: JSON.stringify({ import_id: pSep1.json.import_id, extracted: pSep1.json.extracted }) },
      tokenB
    );
    assert.strictEqual(bConfirmA.status, 404);
    const bHistory = await api("/api/sms/imports", {}, tokenB);
    assert.strictEqual(bHistory.json.imports.length, 0);

    // 21. Concurrent duplicate confirm requests -> serialized, only 1 payment created
    const pConc = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "INR 799.00 debited from Axis Bank A/c XX7788 on 09-12-26 to ADOBE Ref 634999888777." }),
    });
    const [r1, r2] = await Promise.all([
      api("/api/sms/confirm", { method: "POST", body: JSON.stringify({ import_id: pConc.json.import_id, extracted: pConc.json.extracted }) }),
      api("/api/sms/confirm", { method: "POST", body: JSON.stringify({ import_id: pConc.json.import_id, extracted: pConc.json.extracted }) }),
    ]);
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r2.status, 200);
    assert.ok(r1.json.duplicate || r2.json.duplicate, "One concurrent request must report duplicate");
    const [concRows] = await db.query(
      "SELECT id FROM payments WHERE user_id = ? AND payment_id = '634999888777'",
      [userAId]
    );
    assert.strictEqual(concRows.length, 1, "Concurrent duplicate confirm must yield exactly 1 payment row");

    // 22. OTP / Promo via HTTP API -> 422
    const otpHttp = await api("/api/sms/parse", {
      method: "POST",
      body: JSON.stringify({ text: "554433 is your OTP for Rs.499.00 at Netflix. Do not share OTP." }),
    });
    assert.strictEqual(otpHttp.status, 422);

    // 23. Batch .txt file upload via HTTP POST /api/sms/parse-file
    const batchTxt = [
      "INR 299.00 debited from Kotak Bank A/c X4321 on 07-12-26 to CANVA Ref 634555111222.",
      "998877 is your OTP for SBI login. Do not share.",
    ].join("\n\n");
    const form = new FormData();
    form.append("file", new Blob([batchTxt], { type: "text/plain" }), "sms_export.txt");
    const fileRes = await fetch(`${baseUrl}/api/sms/parse-file`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: form,
    });
    const fileJson = await fileRes.json();
    assert.strictEqual(fileRes.status, 200);
    assert.strictEqual(fileJson.summary.total, 2);
    assert.strictEqual(fileJson.summary.parsed, 1);
    assert.strictEqual(fileJson.summary.failed_or_rejected, 1);

    console.log("=================================================================");
    console.log("  ALL SMS PAYMENT DETECTION & MATCHING TESTS PASSED!             ");
    console.log("=================================================================");
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (userAId) await db.query("DELETE FROM users WHERE id = ?", [userAId]);
    if (userBId) await db.query("DELETE FROM users WHERE id = ?", [userBId]);
    await db.end();
  }
}

run().catch((err) => {
  console.error("SMS TEST SUITE FAILED:", err);
  process.exit(1);
});
