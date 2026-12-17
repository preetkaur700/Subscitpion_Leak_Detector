/**
 * SubSense AI — Phase 3 Production Source Integrations Test Suite
 *
 * Verifies:
 * 1. Google Play Developer API source adapter (validation, normalization, stable source_id, error handling, zero fake data)
 * 2. Apple App Store Server API source adapter (validation, ES256 JWT, JWS decoding, normalization, error handling, zero fake data)
 * 3. Multi-source connection status architecture & 4-state state machine
 * 4. MySQL ingestion, idempotency, and deduplication on (user_id, source, source_id)
 * 5. Cross-source matching between Gmail, Google Play, and Apple subscriptions
 * 6. REST API endpoints (/api/subscriptions/sources/status, /api/subscriptions/sync/:source, /api/subscriptions/sources/:source)
 * 7. Multi-tenant isolation & zero-fake-data guarantees
 */

require("dotenv").config();
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const app = require("./src/app");
const { pool: db } = require("./src/config/db");
const {
  GooglePlaySourceAdapter,
  AppleSourceAdapter,
  getSourceAdapter,
  getSupportedSources,
} = require("./src/services/sourceAdapters");
const {
  ingestSubscription,
  getUserSubscriptions,
  getCrossSourceMatches,
} = require("./src/services/subscriptionService");
const {
  getSourceStatuses,
  syncGooglePlay,
  syncApple,
  disconnectSource,
} = require("./src/services/sourceConnectionService");

const JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-phase3";

let passed = 0;
let failed = 0;

function assert(condition, testName) {
  if (condition) {
    console.log(`  ✓ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`  ✗ [FAIL] ${testName}`);
    failed++;
  }
}

async function runTests() {
  console.log("====================================================================");
  console.log("  SubSense AI — Phase 3 Production Source Integrations Test Suite");
  console.log("====================================================================\n");

  let server;
  let serverPort;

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

  const prevKey = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;
  const prevPkg = process.env.GOOGLE_PLAY_PACKAGE_NAME;
  const prevAppleKey = process.env.APPLE_KEY_ID;
  const prevAppleIssuer = process.env.APPLE_ISSUER_ID;
  const prevApplePrivKey = process.env.APPLE_PRIVATE_KEY;
  const prevAppleBundle = process.env.APPLE_BUNDLE_ID;

  try {
    // -------------------------------------------------------------
    // SUITE 1: GOOGLE PLAY SOURCE ADAPTER (Developer API v3)
    // -------------------------------------------------------------
    console.log("--- Suite 1: Google Play Source Adapter ---");

    const playAdapter = new GooglePlaySourceAdapter();
    assert(playAdapter.getSourceName() === "google_play", 'Adapter canonical name is "google_play"');

    // Adapter isAvailable without env vars
    delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;
    delete process.env.GOOGLE_PLAY_PACKAGE_NAME;

    assert(playAdapter.isAvailable() === false, "isAvailable() returns false when credentials are unconfigured");

    // Zero fake data guarantee
    const playSubsUnconf = await playAdapter.fetchSubscriptions(101);
    assert(
      Array.isArray(playSubsUnconf) && playSubsUnconf.length === 0,
      "Refuses to invent fake subscriptions when unconfigured (returns empty array)"
    );

    // Verification fails safely when unconfigured
    let unconfErrorCaught = false;
    try {
      await playAdapter.verifySubscription("dummy_token");
    } catch (e) {
      unconfErrorCaught = true;
      assert(
        e.message.includes("not configured"),
        `Rejects verification when unconfigured: "${e.message}"`
      );
    }
    assert(unconfErrorCaught, "verifySubscription threw configuration error as expected");

    // Rejection of empty/invalid tokens
    process.env.GOOGLE_PLAY_PACKAGE_NAME = "com.subsense.app";
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY = JSON.stringify({
      client_email: "subsense-test@subsense-test.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC6...\n-----END PRIVATE KEY-----",
    });

    assert(playAdapter.isAvailable() === true, "isAvailable() returns true when credentials & package name are present");

    let emptyTokenCaught = false;
    try {
      await playAdapter.verifySubscription("");
    } catch (e) {
      emptyTokenCaught = true;
      assert(e.message.includes("valid Google Play purchase token is required"), "Rejects empty purchase token");
    }
    assert(emptyTokenCaught, "Empty purchase token rejected");

    // SubscriptionsV2 Schema Normalization
    const mockRealV2Purchase = {
      kind: "androidpublisher#subscriptionPurchaseV2",
      startTime: "2026-09-01T10:00:00.000Z",
      subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
      latestOrderId: "GPA.3344-5566-7788-99001",
      lineItems: [
        {
          productId: "com.netflix.premium_monthly",
          expiryTime: "2026-10-01T10:00:00.000Z",
          offerDetails: {
            pricingPhases: [
              {
                priceMicros: "649000000",
                currencyCode: "INR",
                billingPeriod: "P1M",
                recurrenceMode: 1,
              },
            ],
          },
        },
      ],
    };

    const normV2 = playAdapter.normalize(mockRealV2Purchase, {
      purchaseToken: "token_real_google_play_xyz_12345",
      packageName: "com.subsense.app",
    });

    assert(normV2 !== null, "Normalized valid Google Play SubscriptionsV2 purchase");
    assert(normV2.amount === 649, `Extracted exact price from micros: 649 (got ${normV2.amount})`);
    assert(normV2.currency === "INR", `Extracted currency: INR (got ${normV2.currency})`);
    assert(normV2.billing_cycle === "monthly", `Derived monthly billing cycle from P1M: "${normV2.billing_cycle}"`);
    assert(normV2.next_billing_date === "2026-10-01", `Derived renewal date: 2026-10-01 (got ${normV2.next_billing_date})`);
    assert(normV2.subscription_status === "active", `Mapped SUBSCRIPTION_STATE_ACTIVE to "active"`);
    assert(normV2.source === "google_play", `Preserves source = 'google_play'`);
    assert(normV2.source_id === "token_real_google_play_xyz_12345", "Preserves immutable purchase token as source_id");
    assert(normV2.normalized_merchant === "netflix", `Algorithmic merchant normalization produced "netflix" (got ${normV2.normalized_merchant})`);
    assert(normV2.metadata?.order_id === "GPA.3344-5566-7788-99001", "Preserves Google order ID in metadata");

    // Subscriptions v1 Legacy Schema Normalization
    const mockRealV1Purchase = {
      kind: "androidpublisher#subscriptionPurchase",
      startTimeMillis: "1725184800000",
      expiryTimeMillis: "1727776800000",
      autoRenewing: true,
      priceCurrencyCode: "USD",
      priceAmountMicros: "19990000",
      orderId: "GPA.9999-0000-1111-22222",
      paymentState: 1,
      productId: "disneyplus_annual",
    };

    const normV1 = playAdapter.normalize(mockRealV1Purchase, {
      purchaseToken: "token_v1_disney_sub_999",
      subscriptionId: "disneyplus_annual",
    });

    assert(normV1.amount === 19.99, `V1 price converted correctly: 19.99 (got ${normV1.amount})`);
    assert(normV1.currency === "USD", `V1 currency converted: USD`);
    assert(normV1.subscription_status === "active", `V1 autoRenewing converted to "active"`);
    assert(normV1.source_id === "token_v1_disney_sub_999", "V1 source_id preserved");

    // Canceled subscription status mapping
    const canceledPurchase = {
      ...mockRealV2Purchase,
      subscriptionState: "SUBSCRIPTION_STATE_CANCELED",
    };
    const normCanceled = playAdapter.normalize(canceledPurchase, { purchaseToken: "token_canceled_123" });
    assert(normCanceled.subscription_status === "cancelled", 'Mapped SUBSCRIPTION_STATE_CANCELED to "cancelled"');

    // -------------------------------------------------------------
    // SUITE 2: APPLE APP STORE SOURCE ADAPTER (StoreKit Server API)
    // -------------------------------------------------------------
    console.log("\n--- Suite 2: Apple App Store Source Adapter ---");

    const appleAdapter = new AppleSourceAdapter();
    assert(appleAdapter.getSourceName() === "apple_app_store", 'Adapter canonical name is "apple_app_store"');

    delete process.env.APPLE_KEY_ID;
    delete process.env.APPLE_ISSUER_ID;
    delete process.env.APPLE_PRIVATE_KEY;
    delete process.env.APPLE_BUNDLE_ID;

    assert(appleAdapter.isAvailable() === false, "isAvailable() returns false when Apple credentials are unconfigured");

    const appleSubsUnconf = await appleAdapter.fetchSubscriptions(101);
    assert(
      Array.isArray(appleSubsUnconf) && appleSubsUnconf.length === 0,
      "Refuses to invent fake Apple subscriptions when unconfigured (returns empty array)"
    );

    let appleUnconfCaught = false;
    try {
      await appleAdapter.verifySubscription("1000000000000001");
    } catch (e) {
      appleUnconfCaught = true;
      assert(e.message.includes("not configured"), `Rejects Apple verification when unconfigured: "${e.message}"`);
    }
    assert(appleUnconfCaught, "verifySubscription threw Apple configuration error");

    // Configure test keys for ES256 JWT validation
    // Generate valid EC P-256 keypair for ES256 signing test
    const { privateKey: ecPrivateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    process.env.APPLE_KEY_ID = "TESTKEY123";
    process.env.APPLE_ISSUER_ID = "00000000-1111-2222-3333-444455556666";
    process.env.APPLE_BUNDLE_ID = "com.subsense.app";
    process.env.APPLE_PRIVATE_KEY = ecPrivateKey;

    assert(appleAdapter.isAvailable() === true, "isAvailable() returns true when StoreKit credentials exist");

    // Test ES256 JWT creation
    const generatedJwt = appleAdapter.generateAuthToken();
    assert(typeof generatedJwt === "string" && generatedJwt.length > 50, "Generated signed ES256 JWT");
    const decodedHeader = jwt.decode(generatedJwt, { complete: true })?.header;
    const decodedPayload = jwt.decode(generatedJwt);
    assert(decodedHeader?.alg === "ES256", "JWT header specifies alg = ES256");
    assert(decodedHeader?.kid === "TESTKEY123", "JWT header kid matches APPLE_KEY_ID");
    assert(decodedPayload?.iss === "00000000-1111-2222-3333-444455556666", "JWT payload iss matches APPLE_ISSUER_ID");
    assert(decodedPayload?.bid === "com.subsense.app", "JWT payload bid matches APPLE_BUNDLE_ID");

    // StoreKit JWS Decoding & Normalization
    const fakeTransactionPayload = {
      transactionId: "2000000000000002",
      originalTransactionId: "1000000000000001",
      webOrderLineItemId: "3000000000000003",
      bundleId: "com.subsense.app",
      productId: "com.spotify.music.premium_monthly",
      subscriptionGroupIdentifier: "20876543",
      purchaseDate: 1725184800000,
      expiresDate: 1727776800000,
      price: 119000, // milliunits: 119.00
      currency: "INR",
      type: "Auto-Renewable Subscription",
      inAppOwnershipType: "PURCHASED",
      status: 1, // 1 = Active
    };

    const headerBase64 = Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url");
    const payloadBase64 = Buffer.from(JSON.stringify(fakeTransactionPayload)).toString("base64url");
    const fakeSignedTransactionInfo = `${headerBase64}.${payloadBase64}.fakesignature`;

    const decodedJws = appleAdapter.decodeJWS(fakeSignedTransactionInfo);
    assert(
      decodedJws?.originalTransactionId === "1000000000000001",
      "Successfully decoded JWS transaction payload"
    );

    const mockAppleServerResponse = {
      environment: "Production",
      bundleId: "com.subsense.app",
      data: [
        {
          subscriptionGroupIdentifier: "20876543",
          lastTransactions: [
            {
              originalTransactionId: "1000000000000001",
              status: 1,
              signedTransactionInfo: fakeSignedTransactionInfo,
            },
          ],
        },
      ],
    };

    const normApple = appleAdapter.normalize(mockAppleServerResponse);
    assert(normApple !== null, "Normalized valid Apple App Store Server API response");
    assert(normApple.amount === 119, `Extracted scaled price: 119 (got ${normApple.amount})`);
    assert(normApple.currency === "INR", `Extracted currency: INR`);
    assert(normApple.billing_cycle === "monthly", `Derived monthly billing cycle`);
    assert(normApple.subscription_status === "active", `Mapped status code 1 to "active"`);
    assert(normApple.source === "apple_app_store", `Source is "apple_app_store"`);
    assert(normApple.source_id === "1000000000000001", "Stable source_id is originalTransactionId");
    assert(normApple.normalized_merchant === "spotify", `Normalized merchant is "spotify" (got ${normApple.normalized_merchant})`);
    assert(normApple.metadata?.original_transaction_id === "1000000000000001", "Preserves original_transaction_id in metadata");

    // Apple Expired (Status 2) mapping
    const expiredAppleResponse = {
      ...mockAppleServerResponse,
      data: [
        {
          subscriptionGroupIdentifier: "20876543",
          lastTransactions: [
            {
              originalTransactionId: "1000000000000001",
              status: 2,
              signedTransactionInfo: fakeSignedTransactionInfo,
            },
          ],
        },
      ],
    };
    const normExpiredApple = appleAdapter.normalize(expiredAppleResponse);
    assert(normExpiredApple.subscription_status === "cancelled", 'Mapped Apple status 2 (expired) to "cancelled"');

    // -------------------------------------------------------------
    // SUITE 3: DATABASE FIXTURES & TENANT ISOLATION
    // -------------------------------------------------------------
    console.log("\n--- Setting up isolated test users in MySQL ---");

    const [userAInsert] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES ('Phase3 User A', 'phase3_user_a@test.com', 'dummyhash', 'INR')"
    );
    const userAId = userAInsert.insertId;

    const [userBInsert] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES ('Phase3 User B', 'phase3_user_b@test.com', 'dummyhash', 'USD')"
    );
    const userBId = userBInsert.insertId;

    const tokenA = jwt.sign({ id: userAId, email: "phase3_user_a@test.com" }, JWT_SECRET, { expiresIn: "1h" });
    const tokenB = jwt.sign({ id: userBId, email: "phase3_user_b@test.com" }, JWT_SECRET, { expiresIn: "1h" });

    // -------------------------------------------------------------
    // SUITE 4: MULTI-SOURCE INGESTION & DEDUPLICATION IN MYSQL
    // -------------------------------------------------------------
    console.log("\n--- Suite 4: Database Storage, Ingestion & Deduplication ---");

    // 1. Ingest Google Play subscription for User A
    const playIngest1 = await ingestSubscription("google_play", mockRealV2Purchase, userAId, {
      purchaseToken: "token_real_google_play_xyz_12345",
      packageName: "com.subsense.app",
    });
    assert(playIngest1.is_new === true, "New Google Play subscription stored successfully in MySQL");
    assert(playIngest1.normalized.source === "google_play", "Preserves source = 'google_play'");
    assert(playIngest1.normalized.source_id === "token_real_google_play_xyz_12345", "Preserves source_id");

    // 2. Duplicate Google Play sync attempt with same purchase token
    const playIngest2 = await ingestSubscription("google_play", mockRealV2Purchase, userAId, {
      purchaseToken: "token_real_google_play_xyz_12345",
      packageName: "com.subsense.app",
    });
    assert(playIngest2.is_duplicate === true, "Duplicate (user_id, source, source_id) triggers UPDATE, not duplicate row");

    // 3. Ingest Apple App Store subscription for User A
    const appleIngest1 = await ingestSubscription("apple_app_store", mockAppleServerResponse, userAId, {
      originalTransactionId: "1000000000000001",
    });
    assert(appleIngest1.is_new === true, "New Apple App Store subscription stored successfully in MySQL");
    assert(appleIngest1.normalized.source === "apple_app_store", "Preserves source = 'apple_app_store'");
    assert(appleIngest1.normalized.source_id === "1000000000000001", "Preserves source_id");

    // 4. Duplicate Apple sync attempt with same originalTransactionId
    const appleIngest2 = await ingestSubscription("apple_app_store", mockAppleServerResponse, userAId, {
      originalTransactionId: "1000000000000001",
    });
    assert(appleIngest2.is_duplicate === true, "Duplicate Apple transaction triggers UPDATE, not duplicate row");

    // 5. Ingest Gmail subscription with Netflix (for cross-source matching against Google Play Netflix)
    const gmailNetflix = {
      service_name: "Netflix Entertainment Services India",
      amount: 649.0,
      currency: "INR",
      billing_cycle: "monthly",
      email_id: "msg_netflix_phase3_receipt_001",
    };
    const gmailIngest = await ingestSubscription("gmail", gmailNetflix, userAId);
    assert(gmailIngest.is_new === true, "Gmail Netflix subscription ingested for cross-source testing");

    // Verify User A total record count
    const userASubs = await getUserSubscriptions(userAId);
    assert(userASubs.length === 3, `User A has exactly 3 records (Google Play, Apple, Gmail) (got ${userASubs.length})`);

    const sourcesPresent = new Set(userASubs.map((s) => s.source));
    assert(
      sourcesPresent.has("google_play") && sourcesPresent.has("apple_app_store") && sourcesPresent.has("gmail"),
      "All three distinct sources preserved in unified payments table"
    );

    // -------------------------------------------------------------
    // SUITE 5: CROSS-SOURCE MATCHING ENGINE WITH GOOGLE PLAY & APPLE
    // -------------------------------------------------------------
    console.log("\n--- Suite 5: Cross-Source Matching Engine ---");

    const matchesA = await getCrossSourceMatches(userAId);
    assert(matchesA.length > 0, `Identified cross-source duplicate match candidates (found ${matchesA.length})`);

    const netflixMatch = matchesA.find(
      (m) =>
        (m.subscription_a?.source === "google_play" && m.subscription_b?.source === "gmail") ||
        (m.subscription_a?.source === "gmail" && m.subscription_b?.source === "google_play")
    );
    assert(Boolean(netflixMatch), "Cross-source matcher detected duplicate between Gmail and Google Play Netflix");
    assert(netflixMatch?.confidence >= 70, `Match confidence is high: ${netflixMatch?.confidence}%`);
    assert(
      netflixMatch?.reasons?.some((r) => r.includes("netflix")),
      `Factual matching evidence references normalized merchant: "${netflixMatch?.reasons?.[0]}"`
    );

    // -------------------------------------------------------------
    // SUITE 6: SOURCE CONNECTION STATE SERVICE & 4-STATE MODEL
    // -------------------------------------------------------------
    console.log("\n--- Suite 6: Source Connection State Service ---");

    const statusesA = await getSourceStatuses(userAId);
    assert(Array.isArray(statusesA) && statusesA.length === 4, "Returns statuses for all 4 sources");

    const playStatusA = statusesA.find((s) => s.source === "google_play");
    assert(playStatusA?.status === "connected", `Google Play reports "connected" for User A with active subs (got ${playStatusA?.status})`);
    assert(playStatusA?.active_subscriptions_count === 1, "Google Play reports 1 active subscription");

    const appleStatusA = statusesA.find((s) => s.source === "apple_app_store");
    assert(appleStatusA?.status === "connected", `Apple App Store reports "connected" for User A with active subs (got ${appleStatusA?.status})`);
    assert(appleStatusA?.active_subscriptions_count === 1, "Apple reports 1 active subscription");

    // Disconnect Google Play for User A
    const disconnRes = await disconnectSource(userAId, "google_play");
    assert(disconnRes.success === true, "Disconnected Google Play successfully");

    const statusesAfterDisconnect = await getSourceStatuses(userAId);
    const playStatusAfter = statusesAfterDisconnect.find((s) => s.source === "google_play");
    assert(playStatusAfter?.status === "not_connected", `Google Play status transitioned to "not_connected" (got ${playStatusAfter?.status})`);

    // Verify User B (empty account)
    const statusesB = await getSourceStatuses(userBId);
    const playStatusB = statusesB.find((s) => s.source === "google_play");
    assert(playStatusB?.status === "not_connected", `User B (unconnected) reports "not_connected" (got ${playStatusB?.status})`);

    // Test not_configured state when credentials are unset
    delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;
    delete process.env.GOOGLE_PLAY_PACKAGE_NAME;
    const statusesUnconf = await getSourceStatuses(userBId);
    const playStatusUnconf = statusesUnconf.find((s) => s.source === "google_play");
    assert(
      playStatusUnconf?.status === "not_configured",
      `When credentials absent, status is strictly "not_configured" (got ${playStatusUnconf?.status})`
    );

    // Restore test credentials for remaining tests
    process.env.GOOGLE_PLAY_PACKAGE_NAME = "com.subsense.app";
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY = JSON.stringify({
      client_email: "test@subsense.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----",
    });

    // -------------------------------------------------------------
    // SUITE 7: REST API ENDPOINTS & TENANT ISOLATION
    // -------------------------------------------------------------
    console.log("\n--- Suite 7: REST API Endpoints & Tenant Isolation ---");

    // GET /api/subscriptions/sources/status for User A
    const resStatusA = await apiFetch("/api/subscriptions/sources/status", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(resStatusA.status === 200, "GET /api/subscriptions/sources/status returns 200 OK");
    assert(Array.isArray(resStatusA.body?.sources), "Response body contains sources array");

    // GET /api/subscriptions for User A
    const resSubsA = await apiFetch("/api/subscriptions", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(resSubsA.status === 200, "GET /api/subscriptions returns 200 OK");
    assert(resSubsA.body?.subscriptions?.length === 3, "Returns User A's 3 subscriptions");

    // Filter by source: google_play
    const resPlayOnly = await apiFetch("/api/subscriptions?source=google_play", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(resPlayOnly.body?.subscriptions?.length === 1, "Source filter ?source=google_play returns exactly 1 subscription");
    assert(resPlayOnly.body?.subscriptions?.[0]?.source === "google_play", "Filtered subscription is from google_play");

    // Filter by source: apple_app_store
    const resAppleOnly = await apiFetch("/api/subscriptions?source=apple_app_store", {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(resAppleOnly.body?.subscriptions?.length === 1, "Source filter ?source=apple_app_store returns exactly 1 subscription");
    assert(resAppleOnly.body?.subscriptions?.[0]?.source === "apple_app_store", "Filtered subscription is from apple_app_store");

    // DELETE /api/subscriptions/sources/google-play
    const resDeleteSource = await apiFetch("/api/subscriptions/sources/google-play", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert(resDeleteSource.status === 200, "DELETE /api/subscriptions/sources/google-play returns 200 OK");

    // Strict Tenant Isolation: User B cannot access User A's subscriptions
    const resSubsB = await apiFetch("/api/subscriptions", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert(resSubsB.status === 200, "User B request returns 200 OK");
    assert(resSubsB.body?.subscriptions?.length === 0, "User B has strictly 0 subscriptions (Zero Cross-Tenant Leakage)");

    const resMatchesB = await apiFetch("/api/subscriptions/matches", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert(resMatchesB.body?.matches?.length === 0, "User B has strictly 0 matches (Zero Cross-Tenant Leakage)");

    // User B cannot delete User A's subscription
    const userASubId = userASubs[0].id;
    const resHackedDelete = await apiFetch(`/api/subscriptions/${userASubId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert(resHackedDelete.status === 404, "User B cannot delete User A's subscription (returns 404)");

    // -------------------------------------------------------------
    // SUITE 8: ZERO FAKE DATA GUARANTEE
    // -------------------------------------------------------------
    console.log("\n--- Suite 8: Zero Fake Data Enforcement ---");

    // Query MySQL directly for User B
    const [dbSubsB] = await db.query("SELECT * FROM payments WHERE user_id = ?", [userBId]);
    assert(dbSubsB.length === 0, "Database confirms strictly 0 records for fresh User B account");

    const [dbConnB] = await db.query("SELECT * FROM source_connections WHERE user_id = ? AND status = 'connected'", [userBId]);
    assert(dbConnB.length === 0, "Database confirms 0 fake connected sources for User B");

    // Clean up test fixtures
    console.log("\n--- Cleaning up test fixtures ---");
    await db.query("DELETE FROM payments WHERE user_id IN (?, ?)", [userAId, userBId]);
    await db.query("DELETE FROM source_connections WHERE user_id IN (?, ?)", [userAId, userBId]);
    await db.query("DELETE FROM users WHERE id IN (?, ?)", [userAId, userBId]);
    console.log("  [DONE] Test fixtures cleaned up.");
  } finally {
    // Restore environment variables
    if (prevKey) process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY = prevKey;
    else delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;

    if (prevPkg) process.env.GOOGLE_PLAY_PACKAGE_NAME = prevPkg;
    else delete process.env.GOOGLE_PLAY_PACKAGE_NAME;

    if (prevAppleKey) process.env.APPLE_KEY_ID = prevAppleKey;
    else delete process.env.APPLE_KEY_ID;

    if (prevAppleIssuer) process.env.APPLE_ISSUER_ID = prevAppleIssuer;
    else delete process.env.APPLE_ISSUER_ID;

    if (prevApplePrivKey) process.env.APPLE_PRIVATE_KEY = prevApplePrivKey;
    else delete process.env.APPLE_PRIVATE_KEY;

    if (prevAppleBundle) process.env.APPLE_BUNDLE_ID = prevAppleBundle;
    else delete process.env.APPLE_BUNDLE_ID;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  console.log("\n====================================================================");
  console.log(`PHASE 3 INTEGRATION TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("====================================================================\n");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error("FATAL ERROR in Phase 3 test runner:", err);
  process.exit(1);
});
