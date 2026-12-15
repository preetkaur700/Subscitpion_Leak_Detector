/**
 * SubSense AI — Universal AI & Extensible Subscription Detection Test Suite
 *
 * Tests:
 * 1. All major AI tools & plans (OpenAI ChatGPT Go/Plus/Pro/API, Google Gemini Advanced/AI Pro,
 *    Anthropic Claude Pro/Max/Team, Microsoft Copilot Pro, Perplexity Pro/Max, GitHub Copilot,
 *    Cursor Pro/Business, Midjourney, ElevenLabs, Jasper AI, Grammarly, Notion AI, Canva AI,
 *    Runway AI, Hugging Face, DeepSeek)
 * 2. Extensible future AI providers (*.ai domains, Stripe/Paddle/Google Play/Apple wrappers, runtime registerMerchant)
 * 3. Non-AI disambiguation (Google One, YouTube Premium, Microsoft 365, Amazon retail vs Prime)
 * 4. Localized currencies, taxes, discounts, subtotal vs final total, and payment method extraction
 * 5. Strict false-positive rejection (AI newsletters, OTPs, free trials, failed, unpaid, refunds, one-time credit packs)
 * 6. Upgrades, cancellations, classifyPayment categories, and GmailSourceAdapter metadata propagation
 */

const assert = require("assert");
const {
  detectPayment,
  extractAmountAndCurrency,
} = require("./src/services/subscriptionDetector");
const { parseEmail } = require("./src/services/gmailServices");
const { classifyPayment } = require("./src/services/gmailSyncService");
const GmailSourceAdapter = require("./src/services/sourceAdapters/GmailSourceAdapter");
const { registerMerchant } = require("./src/config/merchantCatalog");

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failed++;
  }
}

console.log("=========================================================================");
console.log("  SUBSENSE AI: UNIVERSAL AI & EXTENSIBLE SUBSCRIPTION TEST SUITE        ");
console.log("=========================================================================\n");

console.log("--- 1. Major AI Tools, Platforms & Specific Plans ---");

const aiProviderCases = [
  {
    label: "OpenAI ChatGPT Go (Exact real-world subscription confirmation email with 'until canceled' terms)",
    email: {
      from: "OpenAI <noreply@tm.openai.com>",
      subject: "ChatGPT - Your new plan",
      date: "Sun, 06 Dec 2026 06:01:51 +0000",
      body: "You've successfully subscribed to ChatGPT Go.\nYour subscription will automatically renew monthly. You can cancel at any time.\nOrder date: 5 December 2026\nAmount: ₹399.00\nPayment method: UPI\nCharged to the payment method provided until canceled.",
      gmailMessageId: "ai_oai_go_exact",
    },
    expectService: "ChatGPT Go",
    expectPlan: "ChatGPT Go",
    expectAmount: 399,
    expectCurrency: "INR",
    expectCycle: "monthly",
    expectPaymentMethod: "UPI",
    expectSubStatus: "active",
  },
  {
    label: "OpenAI ChatGPT Go (INR UPI receipt)",
    email: {
      from: "OpenAI <noreply@tm.openai.com>",
      subject: "Your ChatGPT Go receipt",
      body: "Thank you for your payment.\nPlan: ChatGPT Go\nAmount Paid: ₹399.00\nPaid via UPI\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30\nPayment ID: oai_go_101",
      gmailMessageId: "ai_oai_go",
    },
    expectService: "ChatGPT Go",
    expectPlan: "ChatGPT Go",
    expectAmount: 399,
    expectCurrency: "INR",
    expectCycle: "monthly",
    expectPaymentMethod: "UPI",
  },
  {
    label: "OpenAI ChatGPT Plus",
    email: {
      from: "noreply@tm.openai.com",
      subject: "Your receipt from OpenAI",
      body: "Receipt from OpenAI\nChatGPT Plus Subscription\nAmount Paid: $20.00\nDate paid: Nov 30, 2026\nPaid with Visa •••• 4242\nRenews monthly",
      gmailMessageId: "ai_oai_plus",
    },
    expectService: "ChatGPT Plus",
    expectPlan: "ChatGPT Plus",
    expectAmount: 20,
    expectCurrency: "USD",
    expectCycle: "monthly",
    expectPaymentMethod: "Visa •••• 4242",
  },
  {
    label: "OpenAI ChatGPT Pro",
    email: {
      from: "billing@openai.com",
      subject: "Your ChatGPT Pro payment receipt",
      body: "Payment successful for ChatGPT Pro.\nAmount Paid: $200.00\nBilling Cycle: Monthly\nPayment ID: ch_pro_200",
      gmailMessageId: "ai_oai_pro",
    },
    expectService: "ChatGPT Pro",
    expectPlan: "ChatGPT Pro",
    expectAmount: 200,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Google Gemini Advanced / Google AI Pro",
    email: {
      from: "Google Play <googleplay-noreply@google.com>",
      subject: "Your Google Play Order Receipt",
      body: "Thank you.\nOrder number: GPA.3311-2233-4455\nItem: Google AI Pro (2 TB)\nTotal: ₹1,950.00/month\nPaid with Google Pay\nAuto-renews on 30 December 2026",
      gmailMessageId: "ai_google_ai_pro",
    },
    expectService: "Google AI Pro",
    expectPlan: "Google AI Pro (2 TB)",
    expectAmount: 1950,
    expectCurrency: "INR",
    expectCycle: "monthly",
    expectPaymentMethod: "Google Pay",
  },
  {
    label: "Google Gemini Advanced",
    email: {
      from: "googleone-noreply@google.com",
      subject: "Your Gemini Advanced subscription receipt",
      body: "Payment confirmation for Gemini Advanced.\nAmount Paid: USD 19.99\nBilling Cycle: Monthly\nNext Renewal: 2026-12-30",
      gmailMessageId: "ai_gemini_adv",
    },
    expectService: "Gemini Advanced",
    expectPlan: "Gemini Advanced",
    expectAmount: 19.99,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Anthropic Claude Pro via Stripe",
    email: {
      from: "Anthropic, PBC <invoice+statements@stripe.com>",
      subject: "Your receipt from Anthropic, PBC #2049-1122",
      body: "Receipt from Anthropic, PBC\nClaude Pro Monthly Subscription\nSubtotal: $20.00\nTax: $0.00\nAmount paid: $20.00\nDate paid: Nov 30, 2026\nPayment method: Mastercard ending in 8899",
      gmailMessageId: "ai_claude_pro",
    },
    expectService: "Claude Pro",
    expectPlan: "Claude Pro",
    expectAmount: 20,
    expectCurrency: "USD",
    expectCycle: "monthly",
    expectPaymentMethod: "Mastercard •••• 8899",
  },
  {
    label: "Anthropic Claude Max",
    email: {
      from: "billing@mail.anthropic.com",
      subject: "Payment confirmation for Claude Max",
      body: "Thank you for your payment.\nPlan: Claude Max (5x)\nTotal Paid: $100.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_claude_max",
    },
    expectService: "Claude Max",
    expectPlan: "Claude Max (5x)",
    expectAmount: 100,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Anthropic Claude Team",
    email: {
      from: "invoice+statements@stripe.com",
      subject: "Your invoice from Anthropic, PBC has been paid",
      body: "Invoice paid in full.\nClaude Team (5 seats)\nTotal Paid: $150.00\nBilled monthly",
      gmailMessageId: "ai_claude_team",
    },
    expectService: "Claude Team",
    expectPlan: "Claude Team (5 seats)",
    expectAmount: 150,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Microsoft Copilot Pro",
    email: {
      from: "Microsoft <microsoft-noreply@microsoft.com>",
      subject: "Your Microsoft Copilot Pro order confirmation",
      body: "Payment successful for Copilot Pro.\nAmount Paid: USD 20.00\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30",
      gmailMessageId: "ai_ms_copilot",
    },
    expectService: "Microsoft Copilot Pro",
    expectPlan: "Copilot Pro",
    expectAmount: 20,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Perplexity Pro",
    email: {
      from: "Perplexity <receipts@stripe.com>",
      subject: "Your receipt from Perplexity AI, Inc.",
      body: "Your payment has been received.\nPerplexity Pro (Annual)\nAmount Paid: $200.00\nBilling Cycle: Yearly",
      gmailMessageId: "ai_perplexity_pro",
    },
    expectService: "Perplexity Pro",
    expectPlan: "Perplexity Pro",
    expectAmount: 200,
    expectCurrency: "USD",
    expectCycle: "yearly",
  },
  {
    label: "GitHub Copilot Individual / Business / Enterprise",
    email: {
      from: "GitHub <noreply@github.com>",
      subject: "[GitHub] Payment Receipt for GitHub Copilot",
      body: "Thank you for your payment.\nSubscription: GitHub Copilot Business\nTotal Paid: $19.00\nBilling Cycle: Monthly\nPayment ID: gh_cop_19",
      gmailMessageId: "ai_gh_copilot_biz",
    },
    expectService: "GitHub Copilot",
    expectPlan: "GitHub Copilot Business",
    expectAmount: 19,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Cursor Pro via Stripe / Anysphere",
    email: {
      from: "Cursor <invoice+statements@stripe.com>",
      subject: "Your receipt from Cursor #9918-2211",
      body: "Receipt from Anysphere, Inc.\nCursor Pro\nAmount paid: $20.00\nDate paid: Nov 30, 2026\nPaid via Apple Pay",
      gmailMessageId: "ai_cursor_pro",
    },
    expectService: "Cursor",
    expectPlan: "Cursor Pro",
    expectAmount: 20,
    expectCurrency: "USD",
    expectCycle: "unknown", // No cycle specified in single Stripe receipt -> unknown per universal rule
    expectPaymentMethod: "Apple Pay",
  },
  {
    label: "Midjourney Standard Plan",
    email: {
      from: "billing@midjourney.com",
      subject: "Your receipt from Midjourney, Inc.",
      body: "Payment successful.\nPlan: Midjourney Standard Plan\nAmount Paid: $30.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_midjourney",
    },
    expectService: "Midjourney",
    expectPlan: "Midjourney Standard Plan",
    expectAmount: 30,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "ElevenLabs Creator",
    email: {
      from: "billing@elevenlabs.io",
      subject: "Payment receipt for ElevenLabs",
      body: "Receipt from ElevenLabs\nPlan: ElevenLabs Creator\nTotal Charged: $22.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_elevenlabs",
    },
    expectService: "ElevenLabs",
    expectPlan: "ElevenLabs Creator",
    expectAmount: 22,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Jasper AI",
    email: {
      from: "billing@jasper.ai",
      subject: "Your Jasper AI invoice paid",
      body: "Invoice paid in full.\nPlan: Jasper Pro\nAmount Paid: $49.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_jasper",
    },
    expectService: "Jasper AI",
    expectPlan: "Jasper Pro",
    expectAmount: 49,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Grammarly Pro",
    email: {
      from: "receipts@send.grammarly.com",
      subject: "Your Grammarly subscription receipt",
      body: "Thank you for your payment.\nPlan: Grammarly Pro\nTotal Paid: $144.00\nBilling Cycle: Yearly",
      gmailMessageId: "ai_grammarly",
    },
    expectService: "Grammarly",
    expectPlan: "Grammarly Pro",
    expectAmount: 144,
    expectCurrency: "USD",
    expectCycle: "yearly",
  },
  {
    label: "Notion AI Add-on",
    email: {
      from: "notify@makenotion.com",
      subject: "Your Notion AI payment receipt",
      body: "Payment received for Notion AI Add-on.\nAmount Paid: $10.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_notion_ai",
    },
    expectService: "Notion AI",
    expectPlan: "Notion AI Add-on",
    expectAmount: 10,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Canva AI",
    email: {
      from: "no-reply@canva.com",
      subject: "Your Canva AI subscription receipt",
      body: "Thank you for your payment for Canva AI.\nAmount Paid: ₹499.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_canva_ai",
    },
    expectService: "Canva AI",
    expectPlan: "Canva AI",
    expectAmount: 499,
    expectCurrency: "INR",
    expectCycle: "monthly",
  },
  {
    label: "Runway AI",
    email: {
      from: "billing@runwayml.com",
      subject: "Receipt from Runway",
      body: "Payment successful.\nPlan: Runway Standard\nAmount Paid: $15.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_runway",
    },
    expectService: "Runway",
    expectPlan: "Runway Standard",
    expectAmount: 15,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "Hugging Face PRO",
    email: {
      from: "billing@huggingface.co",
      subject: "Your receipt from Hugging Face",
      body: "Receipt from Hugging Face\nHugging Face PRO subscription\nAmount Paid: $9.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_huggingface",
    },
    expectService: "Hugging Face",
    expectPlan: "Hugging Face PRO",
    expectAmount: 9,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
  {
    label: "DeepSeek Pro",
    email: {
      from: "billing@deepseek.com",
      subject: "Your DeepSeek subscription receipt",
      body: "Payment confirmation.\nPlan: DeepSeek Pro\nAmount Paid: $20.00\nBilling Cycle: Monthly",
      gmailMessageId: "ai_deepseek",
    },
    expectService: "DeepSeek",
    expectPlan: "DeepSeek Pro",
    expectAmount: 20,
    expectCurrency: "USD",
    expectCycle: "monthly",
  },
];

for (const tc of aiProviderCases) {
  check(tc.label, () => {
    const res = detectPayment(tc.email);
    assert(res, "Expected payment result");
    assert.strictEqual(res.payment_status, "completed");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.payment_type, "subscription");
    assert.strictEqual(res.service_name, tc.expectService);
    assert.strictEqual(res.amount, tc.expectAmount);
    assert.strictEqual(res.currency, tc.expectCurrency);
    assert.strictEqual(res.billing_cycle, tc.expectCycle);
    assert.strictEqual(res.merchant_category, "AI Tools");
    assert.strictEqual(res.is_ai_service, true);
    if (tc.expectPlan) {
      assert.strictEqual(res.plan_name, tc.expectPlan);
    }
    if (tc.expectPaymentMethod) {
      assert.strictEqual(res.payment_method, tc.expectPaymentMethod);
    }
    if (tc.expectSubStatus) {
      assert.strictEqual(res.subscription_status, tc.expectSubStatus);
    }
    assert.strictEqual(classifyPayment(res), "AI Tools");
  });
}

console.log("\n--- 2. Unknown / Future AI Tools & Runtime Extensibility ---");

check("Unknown *.ai domain provider (billing@synthflow.ai)", () => {
  const res = detectPayment({
    from: "SynthFlow <billing@synthflow.ai>",
    subject: "Payment confirmation for SynthFlow",
    body: "Thank you for your payment.\nPlan: Growth Plan\nAmount Paid: $29.00\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30",
    gmailMessageId: "dyn_synthflow",
  });
  assert(res && res.payment_status === "completed");
  assert.strictEqual(res.category, "SUBSCRIPTION");
  assert.strictEqual(res.service_name, "SynthFlow");
  assert.strictEqual(res.merchant_category, "AI Tools");
  assert.strictEqual(res.is_ai_service, true);
  assert.strictEqual(res.plan_name, "Growth Plan");
});

check("Unknown future AI provider via Stripe wrapper (NovaMind AI)", () => {
  const res = detectPayment({
    from: "Stripe <invoice+statements@stripe.com>",
    subject: "Your receipt from NovaMind AI #7712",
    body: "Receipt from NovaMind AI\nNovaMind Studio Pro Subscription\nAmount paid: $39.00\nDate paid: Nov 30, 2026\nPaid with Amex •••• 1001",
    gmailMessageId: "dyn_novamind",
  });
  assert(res && res.payment_status === "completed");
  assert.strictEqual(res.category, "SUBSCRIPTION");
  assert.strictEqual(res.service_name, "NovaMind AI");
  assert.strictEqual(res.billing_provider, "Stripe");
  assert.strictEqual(res.payment_method, "Amex •••• 1001");
  assert.strictEqual(res.merchant_category, "AI Tools");
});

check("Runtime registerMerchant() supports newly added custom AI tool", () => {
  registerMerchant({
    id: "agentpulse_custom",
    canonicalName: "AgentPulse",
    category: "AI Tools",
    isAiService: true,
    senderDomains: ["agentpulse.dev"],
    aliases: ["agentpulse"],
    planPatterns: [/\b(AgentPulse\s+(?:Starter|Pro|Scale))\b/i],
  });

  const res = detectPayment({
    from: "billing@agentpulse.dev",
    subject: "Receipt for AgentPulse",
    body: "Payment receipt\nAgentPulse Scale\nAmount Paid: $79.00\nBilling Cycle: Monthly",
    gmailMessageId: "dyn_agentpulse",
  });
  assert(res && res.payment_status === "completed");
  assert.strictEqual(res.service_name, "AgentPulse");
  assert.strictEqual(res.plan_name, "AgentPulse Scale");
  assert.strictEqual(res.merchant_category, "AI Tools");
  assert.strictEqual(res.category, "SUBSCRIPTION");
});

console.log("\n--- 3. Non-AI Multi-Product Disambiguation & Localization ---");

check("Google One stays Google One (Cloud) while YouTube Premium stays Entertainment", () => {
  const g1 = detectPayment({
    from: "googleone-noreply@google.com",
    subject: "Your Google One receipt",
    body: "Thank you for your payment.\nGoogle One 200 GB\nAmount Paid: INR 130.00\nBilling Cycle: Monthly",
    gmailMessageId: "non_ai_g1",
  });
  assert.strictEqual(g1.service_name, "Google One");
  assert.strictEqual(g1.merchant_category, "Cloud");

  const yt = detectPayment({
    from: "payments-noreply@google.com",
    subject: "Your YouTube Premium receipt",
    body: "Payment received.\nYouTube Premium Family\nAmount Paid: INR 299.00\nBilling Cycle: Monthly",
    gmailMessageId: "non_ai_yt",
  });
  assert.strictEqual(yt.service_name, "YouTube Premium");
  assert.strictEqual(yt.merchant_category, "Entertainment");
});

check("European localized decimal (19,99 € and 1.299,50 EUR)", () => {
  const eu1 = detectPayment({
    from: "billing@mistral.ai",
    subject: "Receipt from Mistral AI",
    body: "Payment successful.\nLe Chat Pro\nAmount Paid: 19,99 €\nBilling Cycle: Monthly",
    gmailMessageId: "loc_eu_1",
  });
  assert.strictEqual(eu1.amount, 19.99);
  assert.strictEqual(eu1.currency, "EUR");
  assert.strictEqual(eu1.merchant_category, "AI Tools");

  const eu2 = extractAmountAndCurrency({
    body: "Subtotal: 1.100,00 EUR\nTax (18%): 199,50 EUR\nTotal Paid: 1.299,50 EUR",
  });
  assert.strictEqual(eu2.amount, 1299.5);
  assert.strictEqual(eu2.currency, "EUR");
  assert.strictEqual(eu2.tax_amount, 199.5);
});

check("Subtotal + Discount + Tax prioritizes final Amount Paid", () => {
  const res = detectPayment({
    from: "invoice+statements@stripe.com",
    subject: "Your receipt from Anthropic, PBC",
    body: "Receipt from Anthropic, PBC\nClaude Pro\nSubtotal: $20.00\nDiscount: -$5.00\nTax: $1.80\nAmount Paid: $16.80\nDate paid: Nov 30, 2026\nBilling Cycle: Monthly",
    gmailMessageId: "tax_disc_1",
  });
  assert.strictEqual(res.amount, 16.8);
  assert.strictEqual(res.tax_amount, 1.8);
  assert.strictEqual(res.discount_amount, 5);
  assert.strictEqual(res.category, "SUBSCRIPTION");
});

check("HTML receipt via parseEmail() -> detectPayment()", () => {
  const html = Buffer.from(
    `<html><body><table>
      <tr><td>Merchant</td><td>Anthropic, PBC</td></tr>
      <tr><td>Plan</td><td>Claude Pro</td></tr>
      <tr><td>Amount Paid</td><td>$20.00</td></tr>
      <tr><td>Payment Status</td><td>Paid</td></tr>
      <tr><td>Billing Cycle</td><td>Monthly</td></tr>
      <tr><td>Next Renewal</td><td>30 December 2026</td></tr>
    </table></body></html>`,
    "utf-8"
  )
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const parsed = parseEmail({
    id: "html_claude_1",
    snippet: "Your receipt from Anthropic",
    payload: {
      mimeType: "text/html",
      headers: [
        { name: "From", value: "Anthropic, PBC <invoice+statements@stripe.com>" },
        { name: "Subject", value: "Your receipt from Anthropic, PBC" },
        { name: "Date", value: "Mon, 30 Nov 2026 10:00:00 +0530" },
      ],
      body: { data: html },
    },
  });
  const detected = detectPayment(parsed);
  assert.strictEqual(detected.payment_status, "completed");
  assert.strictEqual(detected.service_name, "Claude Pro");
  assert.strictEqual(detected.plan_name, "Claude Pro");
  assert.strictEqual(detected.amount, 20);
  assert.strictEqual(detected.next_billing_date, "2026-12-30");
  assert.strictEqual(detected.merchant_category, "AI Tools");
});

console.log("\n--- 4. False-Positive Prevention, Trials, Failed, Upgrades & Cancellations ---");

check("Newsletter mentioning AI ('AI tools weekly') does NOT trigger detection", () => {
  const res = detectPayment({
    from: "editorial@techdigest.io",
    subject: "Weekly Digest: Top AI Tools like ChatGPT, Claude, and Cursor",
    body: "In this newsletter, compare ChatGPT Plus ($20/month) and Claude Pro! Unsubscribe anytime.",
    gmailMessageId: "fp_newsletter",
  });
  assert(res === null || res.payment_status !== "completed");
});

check("Auth / Login code email for AI platform returns null", () => {
  const res = detectPayment({
    from: "no-reply@anthropic.com",
    subject: "Your Claude login verification code",
    body: "Use security code 847291 to sign in to Claude. Do not share this OTP.",
    gmailMessageId: "fp_otp",
  });
  assert.strictEqual(res, null);
});

check("Free trial email for Cursor Pro is NOT classified as completed subscription", () => {
  const res = detectPayment({
    from: "billing@cursor.com",
    subject: "Welcome to your Cursor Pro free trial",
    body: "Your 14-day free trial has started. No charge today. Renews at $20.00/month after trial.",
    gmailMessageId: "fp_trial",
  });
  assert(res && res.payment_status === "trial");
  assert.strictEqual(res.category, "TRIAL");
  assert.strictEqual(res.next_billing_date, null);
});

check("Failed payment for ChatGPT Plus is NOT completed", () => {
  const res = detectPayment({
    from: "noreply@tm.openai.com",
    subject: "Payment failed for ChatGPT Plus",
    body: "We could not process your payment of $20.00. Your card was declined.",
    gmailMessageId: "fp_failed",
  });
  assert(res && res.payment_status === "failed");
  assert.strictEqual(res.category, "FAILED");
  assert.strictEqual(res.next_billing_date, null);
});

check("Unpaid upcoming renewal reminder for Perplexity Pro is NOT completed", () => {
  const res = detectPayment({
    from: "billing@perplexity.ai",
    subject: "Upcoming renewal reminder for Perplexity Pro",
    body: "Your Perplexity Pro plan of $20.00 will renew on December 30, 2026.",
    gmailMessageId: "fp_reminder",
  });
  assert(res && res.payment_status === "unpaid");
  assert.strictEqual(res.category, "UNPAID");
});

check("Prepaid OpenAI API credit pack stays PAYMENT (not SUBSCRIPTION)", () => {
  const res = detectPayment({
    from: "noreply@tm.openai.com",
    subject: "Your OpenAI payment receipt",
    body: "Payment successful for OpenAI API prepaid credit pack.\nOne-time payment\nAmount Paid: $25.00\nPayment ID: oai_pack_25",
    gmailMessageId: "ai_one_time_pack",
  });
  assert(res && res.payment_status === "completed");
  assert.strictEqual(res.category, "PAYMENT");
  assert.strictEqual(res.payment_type, "payment");
});

check("Upgrade confirmation with charge updates plan & stays SUBSCRIPTION", () => {
  const res = detectPayment({
    from: "noreply@tm.openai.com",
    subject: "Plan upgraded to ChatGPT Pro",
    body: "You upgraded your plan to ChatGPT Pro.\nAmount Paid: $200.00\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30",
    gmailMessageId: "ai_upgrade_pro",
  });
  assert(res && res.payment_status === "completed");
  assert.strictEqual(res.category, "SUBSCRIPTION");
  assert.strictEqual(res.service_name, "ChatGPT Pro");
  assert.strictEqual(res.plan_name, "ChatGPT Pro");
});

check("Cancellation notice classified as cancelled with subscription_status=cancelled", () => {
  const res = detectPayment({
    from: "billing@cursor.com",
    subject: "Your Cursor Pro subscription has been canceled",
    body: "Confirmation: Your Cursor Pro subscription has been canceled and will not renew.",
    gmailMessageId: "ai_cancel_cursor",
  });
  assert(res && res.payment_status === "cancelled");
  assert.strictEqual(res.category, "CANCELLED");
  assert.strictEqual(res.subscription_status, "cancelled");
});

console.log("\n--- 5. GmailSourceAdapter Metadata Propagation ---");

check("GmailSourceAdapter preserves AI metadata fields", () => {
  const detected = detectPayment({
    from: "Anthropic, PBC <invoice+statements@stripe.com>",
    subject: "Your receipt from Anthropic, PBC",
    body: "Claude Pro\nAmount Paid: $20.00\nPaid with Visa •••• 4242\nBilling Cycle: Monthly",
    gmailMessageId: "adapter_claude",
  });
  const adapter = new GmailSourceAdapter();
  const normalized = adapter.normalize(detected, {
    gmail_account_email: "user@gmail.com",
    gmail_connection_id: 99,
  });
  assert.strictEqual(normalized.service_name, "Claude Pro");
  assert.strictEqual(normalized.metadata.merchant_name, "Anthropic");
  assert.strictEqual(normalized.metadata.product_name, "Claude");
  assert.strictEqual(normalized.metadata.plan_name, "Claude Pro");
  assert.strictEqual(normalized.metadata.merchant_category, "AI Tools");
  assert.strictEqual(normalized.metadata.payment_method, "Visa •••• 4242");
  assert.strictEqual(normalized.metadata.billing_provider, "Stripe");
  assert.strictEqual(normalized.metadata.is_ai_service, true);
});

console.log("\n=========================================================================");
console.log(`  UNIVERSAL AI SUITE RESULTS: ${passed} PASSED / ${failed} FAILED`);
console.log("=========================================================================");

if (failed > 0) process.exit(1);
