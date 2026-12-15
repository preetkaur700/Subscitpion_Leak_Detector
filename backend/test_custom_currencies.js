/**
 * SubSense AI — Custom Currencies & Instant Live Conversion Test Suite
 */

require("dotenv").config();
const assert = require("assert");
const { pool: db, initializeDatabase } = require("./src/config/db");
const fxService = require("./src/services/fxService");
const {
  convertAmount,
  convertDashboardPortfolio,
  normalizeCurrencyCode,
  getExchangeRates,
  SUPPORTED_BASE_CURRENCIES,
  PROVIDER_SUPPORTED_ISO,
  isProviderSupported,
  checkCurrencySupport,
  getUserCustomCurrencies,
  addUserCurrency,
  updateUserCurrency,
  deleteUserCurrency,
} = fxService;

let passedAssertions = 0;
let failedAssertions = 0;

function check(condition, message) {
  if (condition) {
    passedAssertions++;
    console.log(`  ✓ ${message}`);
  } else {
    failedAssertions++;
    console.error(`  ✗ FAIL: ${message}`);
  }
}

async function runCustomCurrenciesTestSuite() {
  console.log("====================================================================");
  console.log(" SubSense AI — Custom Currencies & Live Conversion Test Suite");
  console.log("====================================================================");

  await initializeDatabase();

  // Create two isolated test users for multi-tenant isolation tests
  const testUserEmailA = `fx_user_a_${Date.now()}@example.com`;
  const testUserEmailB = `fx_user_b_${Date.now()}@example.com`;

  const [resA] = await db.query(
    "INSERT INTO users (email, name, password_hash, email_verified, base_currency) VALUES (?, 'User A', 'hash', 1, 'INR')",
    [testUserEmailA]
  );
  const userIdA = resA.insertId;

  const [resB] = await db.query(
    "INSERT INTO users (email, name, password_hash, email_verified, base_currency) VALUES (?, 'User B', 'hash', 1, 'USD')",
    [testUserEmailB]
  );
  const userIdB = resB.insertId;

  try {
    // --------------------------------------------------------------------------
    // SECTION 1: Currency Code Normalization & Provider Support Validation
    // --------------------------------------------------------------------------
    console.log("\n--- Section 1: Currency Code & Provider Support Validation ---");

    check(normalizeCurrencyCode("brl") === "BRL", "Brazilian Real 'brl' normalizes to 'BRL'");
    check(normalizeCurrencyCode("usdt") === "USDT", "Crypto ticker 'usdt' normalizes to 'USDT'");
    check(normalizeCurrencyCode("mytoken") === "MYTOKEN", "Custom unit 'mytoken' normalizes to 'MYTOKEN'");
    check(normalizeCurrencyCode("TOOLONG123456") === null, "Codes longer than 10 characters are rejected");
    check(normalizeCurrencyCode("USD$") === null, "Codes with invalid characters are rejected");

    check(isProviderSupported("USD") === true, "USD is provider supported");
    check(isProviderSupported("BRL") === true, "BRL is provider supported");
    check(isProviderSupported("ZAR") === true, "ZAR is provider supported");
    check(isProviderSupported("USDT") === false, "USDT is not provider supported");
    check(isProviderSupported("CUSTOM") === false, "CUSTOM is not provider supported");

    const checkBRL = checkCurrencySupport("BRL");
    check(checkBRL.valid === true, "BRL check is valid");
    check(checkBRL.provider_supported === true, "BRL is recognized as provider supported");
    check(checkBRL.currency_type === "iso", "BRL is recognized as ISO currency");

    const checkUSDT = checkCurrencySupport("USDT");
    check(checkUSDT.valid === true, "USDT check is valid");
    check(checkUSDT.provider_supported === false, "USDT is recognized as unsupported by live provider");
    check(checkUSDT.currency_type === "custom", "USDT is classified as custom");

    const checkInvalid = checkCurrencySupport("INVALID_NAME_TOO_LONG");
    check(checkInvalid.valid === false, "Long invalid code returns valid: false");

    // --------------------------------------------------------------------------
    // SECTION 2: Custom Currencies Database Operations & Multi-Tenant Isolation
    // --------------------------------------------------------------------------
    console.log("\n--- Section 2: Custom Currencies DB & Multi-Tenant Isolation ---");

    // User A adds a custom currency USDT with manual rate 1.0 (pegged to USD)
    const usdtCurrency = await addUserCurrency(userIdA, {
      code: "USDT",
      name: "Tether USD",
      symbol: "₮",
      decimal_precision: 2,
      currency_type: "custom",
      manual_rate: 1.0,
    });

    check(usdtCurrency.code === "USDT", "User A added currency code USDT");
    check(usdtCurrency.manual_rate === 1.0, "Manual rate 1.0 stored correctly");
    check(usdtCurrency.rate_source === "manual", "Rate source flagged as 'manual'");
    check(usdtCurrency.user_id === userIdA, "Currency belongs to User A");

    // User A adding duplicate USDT should fail with 409
    let duplicateRejected = false;
    try {
      await addUserCurrency(userIdA, {
        code: "USDT",
        name: "Duplicate Tether",
        symbol: "₮",
      });
    } catch (err) {
      duplicateRejected = err.status === 409 || err.message.includes("already added");
    }
    check(duplicateRejected, "Duplicate currency for same user is rejected (409 Conflict)");

    // User B CAN independently add USDT with their own settings (User Isolation)
    const usdtUserB = await addUserCurrency(userIdB, {
      code: "USDT",
      name: "User B Tether",
      symbol: "$",
      manual_rate: 1.02,
    });
    check(usdtUserB.id !== usdtCurrency.id, "User B gets an independent currency record");
    check(usdtUserB.manual_rate === 1.02, "User B's manual rate is independent");

    // User A fetches custom currencies -> only gets their own
    const userACurrencies = await getUserCustomCurrencies(userIdA);
    check(userACurrencies.length === 1, "User A has exactly 1 custom currency");
    check(userACurrencies[0].code === "USDT", "User A's currency is USDT");

    // User A cannot update User B's currency
    let crossUpdateBlocked = false;
    try {
      await updateUserCurrency(userIdA, usdtUserB.id, { name: "Hacked Name" });
    } catch (err) {
      crossUpdateBlocked = err.status === 404 || err.message.includes("not found");
    }
    check(crossUpdateBlocked, "User A cannot update User B's currency (Account Isolation)");

    // User A cannot delete User B's currency
    let crossDeleteBlocked = false;
    try {
      await deleteUserCurrency(userIdA, usdtUserB.id);
    } catch (err) {
      crossDeleteBlocked = err.status === 404 || err.message.includes("not found");
    }
    check(crossDeleteBlocked, "User A cannot delete User B's currency (Account Isolation)");

    // User A adds a supported ISO currency missing from default dropdown (e.g. ZAR - South African Rand)
    const zarCurrency = await addUserCurrency(userIdA, {
      code: "ZAR",
      name: "South African Rand",
      symbol: "R",
      decimal_precision: 2,
    });
    check(zarCurrency.provider_supported === true, "Added ISO currency ZAR is provider_supported: true");
    check(zarCurrency.currency_type === "iso", "ZAR has currency_type: iso");

    // --------------------------------------------------------------------------
    // SECTION 3: Live & Manual Rates Integration
    // --------------------------------------------------------------------------
    console.log("\n--- Section 3: Live & Manual Rates Integration ---");

    const ratesResult = await getExchangeRates("USD", userIdA);
    check(ratesResult.success === true, "getExchangeRates for USD succeeded");
    check(ratesResult.rates["USDT"] !== undefined, "User A's custom currency USDT appears in rates map");
    check(ratesResult.rate_types["USDT"] === "manual", "USDT rate is explicitly typed as 'manual'");
    check(ratesResult.rate_types["EUR"] === "live" || ratesResult.rate_types["EUR"] === "cached", "Standard rate is typed as live/cached");
    check(ratesResult.rate_types["USDT"] !== "live", "Manual rate is NEVER misrepresented as live");

    // --------------------------------------------------------------------------
    // SECTION 4: Accurate Conversion with Custom Currencies
    // --------------------------------------------------------------------------
    console.log("\n--- Section 4: Accurate Conversion with Custom Currencies ---");

    // 50 USDT to USD at 1:1 peg
    const convertUSDTtoUSD = convertAmount(50, "USDT", "USD", ratesResult.rates, {
      rateTypes: ratesResult.rate_types,
    });
    check(convertUSDTtoUSD.is_converted === true, "USDT -> USD conversion succeeded");
    check(convertUSDTtoUSD.converted_amount === 50, "50 USDT converted to 50 USD");
    check(convertUSDTtoUSD.rate_type === "manual", "Conversion correctly tagged as rate_type: manual");
    check(convertUSDTtoUSD.original_amount === 50, "Original amount preserved as 50");
    check(convertUSDTtoUSD.original_currency === "USDT", "Original currency preserved as USDT");

    // Unsupported currency without manual rate
    const unlistedConversion = convertAmount(100, "FOOBAR", "USD", ratesResult.rates);
    check(unlistedConversion.is_converted === false, "Unlisted currency is_converted: false");
    check(unlistedConversion.converted_amount === null, "Unlisted currency converted_amount is null");
    check(unlistedConversion.error === "RATE_UNAVAILABLE", "Error is RATE_UNAVAILABLE");
    check(unlistedConversion.original_amount === 100, "Original amount remains 100");

    // --------------------------------------------------------------------------
    // SECTION 5: Multi-Currency Dashboard Portfolio Integrity
    // --------------------------------------------------------------------------
    console.log("\n--- Section 5: Multi-Currency Portfolio Integrity ---");

    const rawPortfolio = {
      payment_history: [
        { id: 1, service_name: "ChatGPT Plus", amount: 20, currency: "USD", payment_type: "subscription" },
        { id: 2, service_name: "Hotstar India", amount: 299, currency: "INR", payment_type: "subscription" },
        { id: 3, service_name: "Custom Crypto API", amount: 10, currency: "USDT", payment_type: "subscription" },
        { id: 4, service_name: "Fictional Service", amount: 500, currency: "UNSUPPORTED_UNIT", payment_type: "subscription" },
      ],
      subscription_groups: [],
    };

    const inrRatesResult = await getExchangeRates("INR", userIdA);
    const convertedPortfolio = convertDashboardPortfolio(rawPortfolio, "INR", inrRatesResult, userACurrencies);

    // Verify preservation
    check(convertedPortfolio.payment_history[0].original_amount === 20, "Item 1 original amount preserved: 20");
    check(convertedPortfolio.payment_history[0].original_currency === "USD", "Item 1 original currency preserved: USD");
    check(convertedPortfolio.payment_history[0].is_converted === true, "Item 1 converted to INR");

    check(convertedPortfolio.payment_history[1].original_amount === 299, "Item 2 original amount preserved: 299");
    check(convertedPortfolio.payment_history[1].original_currency === "INR", "Item 2 original currency preserved: INR");
    check(convertedPortfolio.payment_history[1].is_converted === false, "Item 2 (INR) marked is_converted: false (same as base)");

    // Item 3 (USDT with manual rate)
    check(convertedPortfolio.payment_history[2].is_converted === true, "Item 3 (USDT) successfully converted");
    check(convertedPortfolio.payment_history[2].rate_type === "manual", "Item 3 rate_type is manual");

    // Item 4 (UNSUPPORTED_UNIT without rate)
    check(convertedPortfolio.payment_history[3].is_converted === false, "Item 4 without rate is NOT converted");
    check(convertedPortfolio.payment_history[3].converted_amount === null, "Item 4 converted_amount is null");

    // Financial integrity: Unconverted amounts must NOT be added raw to total spending!
    const expectedSpendingSum =
      convertedPortfolio.payment_history[0].converted_amount +
      convertedPortfolio.payment_history[1].original_amount +
      convertedPortfolio.payment_history[2].converted_amount;

    check(
      Math.abs(convertedPortfolio.summary.total_spending - expectedSpendingSum) < 0.05,
      `Total spending excludes unconverted amounts correctly (${convertedPortfolio.summary.total_spending} vs ${expectedSpendingSum})`
    );
    check(convertedPortfolio.fx_metadata.unconverted_count === 1, "Unconverted count is exactly 1");
    check(
      convertedPortfolio.fx_metadata.unconverted_currencies.includes("UNSUPPORTED_UNIT"),
      "Unconverted currency list includes 'UNSUPPORTED_UNIT'"
    );

    // --------------------------------------------------------------------------
    // SECTION 6: Safe Currency Deletion & Base Reversion
    // --------------------------------------------------------------------------
    console.log("\n--- Section 6: Safe Deletion & Base Reversion ---");

    // Set User A's base currency to USDT
    await db.query("UPDATE users SET base_currency = 'USDT' WHERE id = ?", [userIdA]);

    // Delete USDT
    const deleteResult = await deleteUserCurrency(userIdA, usdtCurrency.id);
    check(deleteResult.success === true, "Currency USDT successfully deleted");
    check(deleteResult.reverted_base_currency === "INR", "Base currency automatically reverted to INR upon deletion of active base");

    const [updatedUserA] = await db.query("SELECT base_currency FROM users WHERE id = ?", [userIdA]);
    check(updatedUserA[0].base_currency === "INR", "User A's base currency in DB is safely 'INR'");

    console.log(`\n Custom Currencies Test Suite Finished: ${passedAssertions} PASSED, ${failedAssertions} FAILED`);
  } finally {
    // Clean up test data
    await db.query("DELETE FROM user_currencies WHERE user_id IN (?, ?)", [userIdA, userIdB]);
    await db.query("DELETE FROM users WHERE id IN (?, ?)", [userIdA, userIdB]);
  }
}

runCustomCurrenciesTestSuite()
  .then(() => {
    process.exit(failedAssertions === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error("Test execution error:", err);
    process.exit(1);
  });
