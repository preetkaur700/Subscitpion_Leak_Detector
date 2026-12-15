/**
 * Comprehensive Test Suite for SubSense AI Gemini LLM Configuration & Fallback
 * Tests:
 * 1. Sanitization & Placeholder Detection
 * 2. Error Message Key Redaction
 * 3. Scenario B: Missing / Empty Key (Fallback verification)
 * 4. Scenario C: Invalid Key / API Error (Graceful recovery without key leakage)
 * 5. Scenario A: Live Gemini API Key (if provided) or Mocked Success Flow
 */

require("dotenv").config();
const {
  askFinancialAdvisor,
  analyzeLocally,
  getSanitizedApiKey,
  sanitizeError,
} = require("./src/services/aiService");

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passedTests++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
  }
}

async function runTestSuite() {
  console.log("==========================================================");
  console.log("       SubSense AI - Gemini Configuration Test Suite       ");
  console.log("==========================================================\n");

  const sampleFinancialData = {
    currency: "INR",
    totalSpending: 2498,
    totalPaymentsCount: 5,
    currentMonthSpend: 1499,
    previousMonthSpend: 999,
    changeAmount: 500,
    changePct: 50.05,
    topContributor: { service_name: "Netflix Premium", amount: 649 },
    leakScore: {
      score: 65,
      risk_level: "Moderate Risk",
      risk_color: "#f59e0b",
      potential_annual_savings: 4200,
      candidates_count: 1,
    },
    subscriptions: [
      {
        id: 1,
        service_name: "Netflix Premium",
        amount: 649,
        currency: "INR",
        billing_cycle: "monthly",
        category: "Entertainment",
        subscription_status: "active",
        price_change: 150,
        previous_amount: 499,
        yearly_increase_impact: 1800,
        needs_review: false,
      },
      {
        id: 2,
        service_name: "Coursera Plus",
        amount: 3999,
        currency: "INR",
        billing_cycle: "quarterly",
        category: "Education",
        subscription_status: "active",
        needs_review: true,
        unused_evidence: {
          is_candidate: true,
          status_label: "Needs review",
          confidence_percentage: 75,
          estimated_annual_cost: 15996,
          last_detected_payment: { formatted_date: "2026-06-15", days_ago: 107 },
          number_of_recurring_payments: 3,
          evidence_found: ["Quarterly renewal detected with long gaps in activity."],
          reason: "Infrequent transaction cadence over quarterly period.",
        },
      },
    ],
    recentPayments: [
      { service_name: "Netflix Premium", amount: 649, payment_type: "recurring" },
    ],
  };

  // ----------------------------------------------------
  // TEST GROUP 1: Sanitization and Key Detection
  // ----------------------------------------------------
  console.log("Test Group 1: Key Sanitization & Placeholder Detection");
  const originalKey = process.env.GEMINI_API_KEY;
  const originalGoogleKey = process.env.GOOGLE_API_KEY;

  try {
    // 1.1 Empty string
    process.env.GEMINI_API_KEY = "";
    delete process.env.GOOGLE_API_KEY;
    assert(getSanitizedApiKey() === null, "Empty key returns null");

    // 1.2 Whitespace only
    process.env.GEMINI_API_KEY = "    ";
    assert(getSanitizedApiKey() === null, "Whitespace key returns null");

    // 1.3 Placeholder from .env.example
    process.env.GEMINI_API_KEY = "your_gemini_api_key_here";
    assert(getSanitizedApiKey() === null, "Placeholder 'your_gemini_api_key_here' returns null");

    // 1.4 Placeholder uppercase
    process.env.GEMINI_API_KEY = "YOUR_GEMINI_API_KEY_HERE";
    assert(getSanitizedApiKey() === null, "Uppercase placeholder returns null");

    // 1.5 Valid key trimmed
    process.env.GEMINI_API_KEY = "  AIzaSyValidExampleKey1234567890abcdef  ";
    assert(getSanitizedApiKey() === "AIzaSyValidExampleKey1234567890abcdef", "Valid key is trimmed and returned");
  } finally {
    process.env.GEMINI_API_KEY = originalKey;
    if (originalGoogleKey) process.env.GOOGLE_API_KEY = originalGoogleKey;
  }

  // ----------------------------------------------------
  // TEST GROUP 2: Security & Key Redaction in Errors
  // ----------------------------------------------------
  console.log("\nTest Group 2: Error Redaction (No Key Leakage)");
  const fakeSecretKey = "AIzaSySecretApiKeyThatMustNeverLeak123";
  const rawErrorMessage = `API request to https://generativelanguage.googleapis.com/v1beta/models?key=${fakeSecretKey} failed: key ${fakeSecretKey} is invalid.`;
  const sanitized = sanitizeError(new Error(rawErrorMessage));

  assert(!sanitized.includes(fakeSecretKey), "Sanitized error does NOT contain raw API key");
  assert(sanitized.includes("[REDACTED"), "Sanitized error contains redaction token");

  // ----------------------------------------------------
  // TEST GROUP 3: Scenario B - Missing / Empty Key
  // ----------------------------------------------------
  console.log("\nTest Group 3: Scenario B - Missing / Empty Key (Local Fallback)");
  process.env.GEMINI_API_KEY = "";
  delete process.env.GOOGLE_API_KEY;

  const resEmpty = await askFinancialAdvisor({
    question: "Why did my spending increase?",
    financialData: sampleFinancialData,
    userName: "Preet",
  });

  assert(resEmpty.provider === "local_heuristic_fallback", "Provider is 'local_heuristic_fallback'");
  assert(typeof resEmpty.answer === "string" && resEmpty.answer.length > 20, "Answer is generated by local analyzer");
  assert(resEmpty.answer.includes("Netflix Premium") || resEmpty.answer.includes("50.1%"), "Answer accurately references actual financial data");
  assert(resEmpty.note.includes("Configure GEMINI_API_KEY"), "Helpful configuration note is provided");

  // Also test other local question types to ensure coverage
  const resLeaks = await askFinancialAdvisor({
    question: "Which subscriptions look unnecessary?",
    financialData: sampleFinancialData,
    userName: "Preet",
  });
  assert(resLeaks.answer.includes("Coursera Plus"), "Local fallback detects flagged unused subscriptions");

  const resScore = await askFinancialAdvisor({
    question: "What is my leak score?",
    financialData: sampleFinancialData,
    userName: "Preet",
  });
  assert(resScore.answer.includes("65/100"), "Local fallback cites correct Leak Score without fabrication");

  // ----------------------------------------------------
  // TEST GROUP 4: Scenario C - Invalid API Key
  // ----------------------------------------------------
  console.log("\nTest Group 4: Scenario C - Invalid API Key (Safe Recovery & Redaction)");
  const invalidKey = "AIzaSyInvalidKeyTest99999999999999999999";
  process.env.GEMINI_API_KEY = invalidKey;

  const resInvalid = await askFinancialAdvisor({
    question: "How much can I save?",
    financialData: sampleFinancialData,
    userName: "Preet",
  });

  assert(resInvalid.provider === "local_heuristic_fallback", "Fallback used when external API key is rejected");
  assert(typeof resInvalid.answer === "string" && resInvalid.answer.length > 20, "Fallback answer generated cleanly");
  assert(!JSON.stringify(resInvalid).includes(invalidKey), "API key is NOT leaked anywhere in response object");
  assert(resInvalid.note.includes("AI service temporarily unavailable"), "Graceful note indicates temporary fallback without crashing");

  // ----------------------------------------------------
  // TEST GROUP 5: Scenario A - Key Configured & Response Flow
  // ----------------------------------------------------
  console.log("\nTest Group 5: Scenario A - Configured Key Verification");
  const { GoogleGenAI } = require("@google/genai");
  const dummyClient = new GoogleGenAI({ apiKey: "test-init-key" });
  const ModelsProto = dummyClient.models.constructor.prototype;
  const originalInternalGenerate = ModelsProto.generateContentInternal;

  try {
    // 5.1 Simulated Successful Gemini Response
    process.env.GEMINI_API_KEY = "AIzaSySimulatedValidConfiguredKeyForTesting99";
    ModelsProto.generateContentInternal = async function (params) {
      return {
        text: "Based on your SubSense financial records, your portfolio has 1 flagged subscription (Coursera Plus) with potential annual savings of ₹4,200. Netflix Premium increased by ₹150/month.",
      };
    };

    const resGeminiSuccess = await askFinancialAdvisor({
      question: "How much can I save?",
      financialData: sampleFinancialData,
      userName: "Preet",
    });

    assert(resGeminiSuccess.provider.startsWith("google_"), `Provider is correctly set to Google Gemini model (${resGeminiSuccess.provider})`);
    assert(resGeminiSuccess.note === null, "Note is null for successful generative AI response");
    assert(resGeminiSuccess.answer.includes("potential annual savings"), "Generative AI answer contains model response");
  } finally {
    // Restore prototype
    ModelsProto.generateContentInternal = originalInternalGenerate;
    process.env.GEMINI_API_KEY = originalKey;
  }

  // 5.2 Real Live Call (only if user has a non-empty key in backend/.env)
  const activeKey = getSanitizedApiKey();
  if (activeKey) {
    console.log("  A live GEMINI_API_KEY was found in environment. Testing real external API call...");
    try {
      const resLive = await askFinancialAdvisor({
        question: "How much can I save?",
        financialData: sampleFinancialData,
        userName: "Preet",
      });
      assert(resLive.provider.startsWith("google_"), `Live call succeeded with provider: ${resLive.provider}`);
      assert(typeof resLive.answer === "string" && resLive.answer.length > 0, "Live Gemini response returned");
    } catch (liveErr) {
      console.warn("  Live external request failed:", liveErr.message);
    }
  } else {
    console.log("  ℹ️ Note: No live GEMINI_API_KEY currently set in backend/.env.");
    console.log("  (When user adds a key to backend/.env, the system will automatically route queries to Gemini without code changes.)");
  }

  console.log("\n==========================================================");
  console.log(`Test Results: ${passedTests}/${totalTests} Passed (${Math.round((passedTests / totalTests) * 100)}%)`);
  console.log("==========================================================\n");

  if (passedTests === totalTests) {
    process.exitCode = 0;
  } else {
    process.exitCode = 1;
  }
}

runTestSuite().catch((err) => {
  console.error("Fatal test error:", err);
  process.exitCode = 1;
});

