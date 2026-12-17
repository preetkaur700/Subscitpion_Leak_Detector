/**
 * SubSense AI — Dynamic Multi-Source Subscription Architecture Test Suite (Phase 1)
 *
 * Verifies:
 * 1. Dynamic Merchant Normalization (No hardcoded brand maps, algorithmic normalization)
 * 2. Source Adapter contracts (Gmail, Manual, Google Play, Apple App Store)
 * 3. Future App Store integrations refuse to invent fake data/tokens
 * 4. Deduplication on (user_id, source, source_id)
 * 5. Cross-Source Matching Engine (evidence-backed confidence scoring)
 * 6. Multi-Tenant User Isolation & Authorization
 * 7. Source provenance preservation (history & primary source)
 * 8. REST API Endpoints (/api/subscriptions CRUD & matches)
 * 9. Empty account zero-fake-data guarantee
 */

require("dotenv").config();
const { pool: db } = require("./src/config/db");
const jwt = require("jsonwebtoken");
const http = require("http");
const app = require("./src/app");
const { normalizeMerchantName } = require("./src/utils/merchantNormalizer");
const {
  getSourceAdapter,
  getSupportedSources,
  GooglePlaySourceAdapter,
  AppleSourceAdapter,
} = require("./src/services/sourceAdapters");
const {
  evaluateCrossSourceMatch,
  findCrossSourceCandidates,
} = require("./src/utils/crossSourceMatcher");
const {
  ingestSubscription,
  getUserSubscriptions,
} = require("./src/services/subscriptionService");
const { groupSubscriptions } = require("./src/utils/subscriptionGroups");

const JWT_SECRET = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";
let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  ✗ [FAIL] ${message}`);
    failed++;
  }
}

async function runTests() {
  console.log("====================================================================");
  console.log("  SubSense AI — Multi-Source Dynamic Subscription Architecture (Phase 1)");
  console.log("====================================================================\n");

  let server;
  let serverPort;

  // Start internal test server instance
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      serverPort = server.address().port;
      resolve();
    });
  });

  const apiFetch = async (path, options = {}) => {
    const url = `http://localhost:${serverPort}${path}`;
    const res = await fetch(url, options);
    const body = await res.json().catch(() => null);
    return { status: res.status, ok: res.ok, body };
  };

  try {
    // -------------------------------------------------------------
    // SUITE 1: DYNAMIC MERCHANT NORMALIZATION
    // -------------------------------------------------------------
    console.log("--- Suite 1: Dynamic Merchant Normalization ---");

    const norm1 = normalizeMerchantName("NETFLIX ENTERTAINMENT SERVICES INDIA LLP");
    assert(norm1 === "netflix entertainment services", `Strips corporate entity suffixes: "${norm1}"`);

    const norm2 = normalizeMerchantName("Spotify India Pvt. Ltd. - AutoPay Debit");
    assert(norm2 === "spotify", `Strips billing noise words (Pvt Ltd, AutoPay, India): "${norm2}"`);

    const norm3 = normalizeMerchantName("mailer.openai.com");
    assert(norm3 === "openai", `Strips domain names to brand token: "${norm3}"`);

    const norm4 = normalizeMerchantName("Amazon Web Services (AWS) Inc. - Invoice #9910");
    assert(norm4 === "amazon web services aws 9910", `Cleans punctuation and legal suffix: "${norm4}"`);

    const norm5 = normalizeMerchantName("Cult.fit Gym & Fitness Direct Debit");
    assert(norm5 === "cult fit gym fitness", `Dynamically normalizes fitness merchant: "${norm5}"`);

    const normEmpty = normalizeMerchantName("");
    assert(normEmpty === "unknown", `Empty merchant safely returns "unknown": "${normEmpty}"`);

    // -------------------------------------------------------------
    // SUITE 2: SOURCE ADAPTER ARCHITECTURE & PROVENANCE
    // -------------------------------------------------------------
    console.log("\n--- Suite 2: Source Adapter Architecture ---");

    const supported = getSupportedSources();
    assert(
      supported.some((s) => s.name === "gmail" && s.available === true),
      "Gmail adapter is registered and available"
    );
    assert(
      supported.some((s) => s.name === "manual" && s.available === true),
      "Manual adapter is registered and available"
    );
    assert(
      supported.some((s) => s.name === "google_play" && s.available === false),
      "Google Play adapter is registered as architectural stub (available: false when unconfigured)"
    );
    assert(
      supported.some((s) => s.name === "apple_app_store" && s.available === false),
      "Apple App Store adapter is registered as architectural stub (available: false when unconfigured)"
    );

    const playAdapter = new GooglePlaySourceAdapter();
    const playSubs = await playAdapter.fetchSubscriptions("any-user");
    assert(Array.isArray(playSubs) && playSubs.length === 0, "Google Play adapter refuses to invent fake data (returns empty array)");

    const appleAdapter = new AppleSourceAdapter();
    const appleSubs = await appleAdapter.fetchSubscriptions("any-user");
    assert(Array.isArray(appleSubs) && appleSubs.length === 0, "Apple adapter refuses to invent fake data (returns empty array)");

    // -------------------------------------------------------------
    // SUITE 3: MULTI-TENANT TEST FIXTURES IN MYSQL
    // -------------------------------------------------------------
    console.log("\n--- Setting up isolated test users in MySQL ---");
    const [userAInsert] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES ('MultiSource User A', 'multisource_a@test.com', 'dummyhash', 'INR')"
    );
    const userAId = userAInsert.insertId;

    const [userBInsert] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES ('MultiSource User B', 'multisource_b@test.com', 'dummyhash', 'USD')"
    );
    const userBId = userBInsert.insertId;

    const tokenA = jwt.sign({ id: userAId, email: "multisource_a@test.com" }, JWT_SECRET, { expiresIn: "1h" });
    const tokenB = jwt.sign({ id: userBId, email: "multisource_b@test.com" }, JWT_SECRET, { expiresIn: "1h" });

    // -------------------------------------------------------------
    // SUITE 4: MULTI-SOURCE INGESTION & DEDUPLICATION
    // -------------------------------------------------------------
    console.log("\n--- Suite 4: Multi-Source Ingestion & Deduplication ---");

    // Ingest Manual Subscription for User A
    const manualResult1 = await ingestSubscription(
      "manual",
      {
        service_name: "Spotify Premium",
        amount: 119.0,
        currency: "INR",
        billing_cycle: "monthly",
        source_id: "manual_spotify_01",
      },
      userAId
    );
    assert(manualResult1.is_new === true, "New manual subscription inserted successfully");
    assert(manualResult1.normalized.source === "manual", "Preserves source = 'manual'");
    assert(manualResult1.normalized.normalized_merchant === "spotify premium", "Dynamically normalizes merchant on ingestion");

    // Re-ingest with identical (user_id, source, source_id)
    const duplicateManual = await ingestSubscription(
      "manual",
      {
        service_name: "Spotify Premium Updated",
        amount: 119.0,
        currency: "INR",
        billing_cycle: "monthly",
        source_id: "manual_spotify_01",
      },
      userAId
    );
    assert(duplicateManual.is_duplicate === true, "Duplicate (user_id, source, source_id) triggers update, NOT multiple rows");

    // Ingest Gmail Subscription for User A with same service
    const gmailResult1 = await ingestSubscription(
      "gmail",
      {
        service_name: "Spotify India Pvt Ltd",
        amount: 119.0,
        currency: "INR",
        billing_cycle: "monthly",
        source_email_id: "gmail_msg_spotify_999",
      },
      userAId
    );
    assert(gmailResult1.is_new === true, "Gmail subscription with distinct source_id inserted successfully");
    assert(gmailResult1.normalized.source === "gmail", "Preserves source = 'gmail'");

    // Verify User A has 2 records, both preserved with original sources
    const userASubs = await getUserSubscriptions(userAId);
    assert(userASubs.length === 2, `User A has exactly 2 records in database (got ${userASubs.length})`);
    const sourcesFound = userASubs.map((s) => s.source);
    assert(sourcesFound.includes("manual") && sourcesFound.includes("gmail"), "Both original sources ('manual' and 'gmail') preserved independently");

    // -------------------------------------------------------------
    // SUITE 5: CROSS-SOURCE MATCHING ENGINE
    // -------------------------------------------------------------
    console.log("\n--- Suite 5: Cross-Source Matching Engine ---");

    const manualSub = userASubs.find((s) => s.source === "manual");
    const gmailSub = userASubs.find((s) => s.source === "gmail");

    const matchEval = evaluateCrossSourceMatch(manualSub, gmailSub);
    assert(matchEval.is_match === true, `Cross-source matcher identifies potential match (confidence: ${matchEval.confidence}%)`);
    assert(matchEval.confidence >= 70, `Confidence is >= 70% based on normalized merchant and amount match (got ${matchEval.confidence}%)`);
    assert(matchEval.reasons.length > 0, `Detailed factual evidence reasons returned: "${matchEval.reasons[0]}"`);

    // Verify Cross-Tenant Matching Prevention: User A vs User B
    const crossTenantSub = { ...gmailSub, user_id: userBId };
    const crossTenantEval = evaluateCrossSourceMatch(manualSub, crossTenantSub);
    assert(crossTenantEval.is_match === false && crossTenantEval.confidence === 0, "Cross-source matcher strictly forbids matching across different user IDs");

    // Verify completely different merchant rejection
    const gymSub = {
      user_id: userAId,
      service_name: "Gold's Gym Membership",
      normalized_merchant: "golds gym",
      amount: 119.0,
      currency: "INR",
      source: "manual",
    };
    const diffMerchantEval = evaluateCrossSourceMatch(gmailSub, gymSub);
    assert(diffMerchantEval.is_match === false && diffMerchantEval.confidence === 0, "Different merchants with identical amount are rejected (confidence: 0%)");

    // -------------------------------------------------------------
    // SUITE 6: REST API ENDPOINTS (/api/subscriptions)
    // -------------------------------------------------------------
    console.log("\n--- Suite 6: /api/subscriptions REST API ---");

    // GET /api/subscriptions
    const getRes = await apiFetch("/api/subscriptions", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(getRes.status === 200, "GET /api/subscriptions returns 200 OK");
    assert(getRes.body.subscriptions?.length === 2, "Returns user's normalized subscriptions");

    // GET /api/subscriptions/matches
    const matchesRes = await apiFetch("/api/subscriptions/matches", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(matchesRes.status === 200, "GET /api/subscriptions/matches returns 200 OK");
    assert(matchesRes.body.matches?.length >= 1, "Returns candidate cross-source duplicate matches");

    // POST /api/subscriptions (Create manual)
    const postRes = await apiFetch("/api/subscriptions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        service_name: "GitHub Copilot",
        amount: 820.0,
        currency: "INR",
        billing_cycle: "monthly",
      }),
    });
    assert(postRes.status === 201, "POST /api/subscriptions returns 201 Created");
    const createdId = postRes.body.id;

    // PUT /api/subscriptions/:id (Update)
    const putRes = await apiFetch(`/api/subscriptions/${createdId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        amount: 850.0,
      }),
    });
    assert(putRes.status === 200, "PUT /api/subscriptions/:id updates subscription with 200 OK");

    // Cross-user PUT attack: User B tries to modify User A's subscription
    const crossPutRes = await apiFetch(`/api/subscriptions/${createdId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenB}`,
      },
      body: JSON.stringify({
        amount: 1.0,
      }),
    });
    assert(crossPutRes.status === 404, "User B cannot update User A's subscription (returns 404)");

    // DELETE /api/subscriptions/:id
    const delRes = await apiFetch(`/api/subscriptions/${createdId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(delRes.status === 200, "DELETE /api/subscriptions/:id deletes subscription with 200 OK");

    // -------------------------------------------------------------
    // SUITE 7: EMPTY ACCOUNT ZERO-FAKE-DATA GUARANTEE
    // -------------------------------------------------------------
    console.log("\n--- Suite 7: Empty Account Zero-Fake-Data Guarantee ---");

    const userBSubsRes = await apiFetch("/api/subscriptions", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert(userBSubsRes.status === 200, "User B subscriptions request succeeds");
    assert(userBSubsRes.body.subscriptions?.length === 0, "User B has strictly 0 subscriptions (NO hardcoded/demo data inserted)");

    const userBDashboard = await apiFetch("/api/payments/dashboard", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert(userBDashboard.body.summary?.total_payments === 0, "User B dashboard summary total_payments is 0");
    assert(userBDashboard.body.summary?.total_spending === 0, "User B dashboard summary total_spending is 0");

    // -------------------------------------------------------------
    // CLEANUP
    // -------------------------------------------------------------
    console.log("\n--- Cleaning up test fixtures ---");
    await db.query("DELETE FROM payments WHERE user_id IN (?, ?)", [userAId, userBId]);
    await db.query("DELETE FROM users WHERE id IN (?, ?)", [userAId, userBId]);
    console.log("  [DONE] Test fixtures cleaned up.");

  } finally {
    server.close();
  }

  console.log("\n====================================================================");
  console.log(`PHASE 1 MULTI-SOURCE TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("====================================================================");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error("Test execution fatal error:", err);
  process.exit(1);
});
