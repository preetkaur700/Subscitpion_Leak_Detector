/**
 * SubSense AI — Configurable Universal Merchant & AI Platform Registry
 *
 * Central, extensible catalog mapping sender domains, email addresses,
 * brand aliases, AI tools, product variants, and subscription plans to
 * normalized merchant identities and domain categories.
 *
 * Designed so new AI tools and SaaS providers can be added via config entries
 * or runtime registration (`registerMerchant`) AND unknown future providers
 * are dynamically recognized from receipts, payment-processor wrappers,
 * and structured billing emails without hardcoding a fixed vendor list.
 */

const MERCHANT_CATEGORIES = {
  AI_TOOLS: "AI Tools",
  DEVELOPER_TOOLS: "Developer Tools",
  PRODUCTIVITY: "Productivity",
  DESIGN: "Design",
  CLOUD: "Cloud",
  ENTERTAINMENT: "Entertainment",
  TELECOM: "Telecom",
  EDUCATION: "Education",
  FITNESS: "Fitness",
  NEWS: "News",
  GAMING: "Gaming",
  FINANCE: "Finance",
  SHOPPING: "Shopping",
  SOFTWARE: "Software",
  OTHER: "Other",
};

/**
 * Payment processors, billing platforms, and app stores that frequently send
 * emails on behalf of third-party AI tools and SaaS merchants.
 * Their domain alone should not override an explicit underlying merchant/product.
 */
const PAYMENT_PROCESSOR_DOMAINS = new Set([
  "stripe.com",
  "paddle.com",
  "lemonsqueezy.com",
  "gumroad.com",
  "chargebee.com",
  "recurly.com",
  "braintreegateway.com",
  "paypal.com",
  "paypal.co.uk",
  "razorpay.com",
  "cashfree.com",
  "payu.in",
  "billdesk.com",
  "juspay.in",
  "fastspring.com",
  "2checkout.com",
  "verifone.com",
  "wise.com",
  "adyen.com",
  "square.com",
  "squareup.com",
]);

const PROCESSOR_DISPLAY_NAMES = {
  "stripe.com": "Stripe",
  "paddle.com": "Paddle",
  "lemonsqueezy.com": "Lemon Squeezy",
  "gumroad.com": "Gumroad",
  "chargebee.com": "Chargebee",
  "recurly.com": "Recurly",
  "paypal.com": "PayPal",
  "paypal.co.uk": "PayPal",
  "razorpay.com": "Razorpay",
  "cashfree.com": "Cashfree",
  "fastspring.com": "FastSpring",
  "apple.com": "Apple",
  "itunes.com": "Apple",
  "google.com": "Google Play",
};

/**
 * Declarative Merchant & AI Service Catalog.
 * Ordered so more specific sub-products (e.g., GitHub Copilot, Google AI Pro,
 * Microsoft Copilot, Amazon Prime) are evaluated before broad parent brands.
 */
const MERCHANT_CATALOG = [
  // -------------------------------------------------------------------------
  // 1. MAJOR AI PLATFORMS & GENERATIVE AI SERVICES
  // -------------------------------------------------------------------------
  {
    id: "openai",
    merchantName: "OpenAI",
    canonicalName: "OpenAI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["openai.com", "tm.openai.com", "email.openai.com", "chatgpt.com"],
    aliases: ["openai", "open ai", "openai, llc", "openai opco"],
    products: [
      {
        name: "ChatGPT",
        serviceNameRules: [
          { pattern: /\bchatgpt\s+plus\b/i, serviceName: "ChatGPT Plus", planName: "ChatGPT Plus" },
          { pattern: /\bchatgpt\s+go\b/i, serviceName: "ChatGPT Go", planName: "ChatGPT Go" },
          { pattern: /\bchatgpt\s+pro\b/i, serviceName: "ChatGPT Pro", planName: "ChatGPT Pro" },
          { pattern: /\bchatgpt\s+team\b/i, serviceName: "ChatGPT Team", planName: "ChatGPT Team" },
          { pattern: /\bchatgpt\s+enterprise\b/i, serviceName: "ChatGPT Enterprise", planName: "ChatGPT Enterprise" },
          { pattern: /\bchatgpt\s+edu\b/i, serviceName: "ChatGPT Edu", planName: "ChatGPT Edu" },
          { pattern: /\bchatgpt\b/i, serviceName: "ChatGPT", planName: null },
        ],
      },
      {
        name: "OpenAI API",
        serviceNameRules: [
          { pattern: /\bopenai\s+api\b|\bapi\s+usage\b|\bapi\s+credits\b|\bauto[- ]recharge\b/i, serviceName: "OpenAI API", planName: "API Billing" },
        ],
      },
    ],
    planPatterns: [
      /\b(ChatGPT\s+(?:Go|Plus|Pro|Team|Enterprise|Edu))\b/i,
      /\b(OpenAI\s+API(?:\s+Pay[- ]as[- ]you[- ]go)?)\b/i,
    ],
  },
  {
    id: "anthropic",
    merchantName: "Anthropic",
    canonicalName: "Anthropic",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["anthropic.com", "mail.anthropic.com", "claude.ai"],
    aliases: ["anthropic", "anthropic, pbc", "anthropic pbc", "claude.ai", "claude ai"],
    products: [
      {
        name: "Claude",
        serviceNameRules: [
          { pattern: /\bclaude\s+max\b/i, serviceName: "Claude Max", planName: "Claude Max" },
          { pattern: /\bclaude\s+pro\b/i, serviceName: "Claude Pro", planName: "Claude Pro" },
          { pattern: /\bclaude\s+team\b/i, serviceName: "Claude Team", planName: "Claude Team" },
          { pattern: /\bclaude\s+enterprise\b/i, serviceName: "Claude Enterprise", planName: "Claude Enterprise" },
          { pattern: /\bclaude\b/i, serviceName: "Claude", planName: null },
        ],
      },
      {
        name: "Anthropic API",
        serviceNameRules: [
          { pattern: /\banthropic\s+api\b|\bclaude\s+api\b|\bapi\s+console\b|\bworkbench\s+credits\b/i, serviceName: "Anthropic API", planName: "API Credits" },
        ],
      },
    ],
    planPatterns: [
      /\b(Claude\s+(?:Pro|Max|Team|Enterprise)(?:\s*\([^)]+\)|\s+(?:5x|20x))?)/i,
      /\b(Anthropic\s+API)\b/i,
    ],
  },
  {
    id: "google_ai",
    merchantName: "Google",
    canonicalName: "Google AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: [], // Broad google.com requires explicit AI product context to avoid catching Google Cloud / Play / YouTube
    requiredTextPattern: /\b(gemini\s+advanced|google\s+ai\s+(?:pro|ultra|premium|plus|plan)|google\s+one\s+ai\s+premium|gemini\s+business|gemini\s+enterprise|gemini\s+code\s+assist|google\s+ai\s+studio)\b/i,
    aliases: ["gemini advanced", "google ai pro", "google ai ultra", "google ai premium", "google one ai premium"],
    products: [
      {
        name: "Google AI",
        serviceNameRules: [
          { pattern: /\bgoogle\s+ai\s+ultra\b/i, serviceName: "Google AI Ultra", planName: "Google AI Ultra" },
          { pattern: /\bgoogle\s+ai\s+pro\b/i, serviceName: "Google AI Pro", planName: "Google AI Pro" },
          { pattern: /\bgoogle\s+one\s+ai\s+premium\b|\bgoogle\s+ai\s+premium\b/i, serviceName: "Google AI Premium", planName: "AI Premium" },
          { pattern: /\bgemini\s+advanced\b/i, serviceName: "Gemini Advanced", planName: "Gemini Advanced" },
          { pattern: /\bgemini\s+(?:business|enterprise)\b/i, serviceName: "Google Gemini", planName: "Gemini Enterprise" },
          { pattern: /\bgemini\s+code\s+assist\b/i, serviceName: "Gemini Code Assist", planName: "Code Assist" },
        ],
      },
    ],
    planPatterns: [
      /\b(Google\s+AI\s+(?:Pro|Ultra|Premium)(?:\s*\([^)]+\))?)/i,
      /\b(Google\s+One\s+AI\s+Premium(?:\s*\([^)]+\))?)/i,
      /\b(Gemini\s+(?:Advanced|Business|Enterprise|Code\s+Assist))\b/i,
    ],
  },
  {
    id: "microsoft_copilot",
    merchantName: "Microsoft",
    canonicalName: "Microsoft Copilot",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: [], // Broad microsoft.com checked carefully with product pattern
    requiredTextPattern: /\b(copilot\s+pro|microsoft\s+copilot(?:\s+pro|\s+studio)?|copilot\s+for\s+microsoft\s+365|microsoft\s+365\s+copilot)\b/i,
    aliases: ["microsoft copilot", "copilot pro", "microsoft 365 copilot", "copilot studio"],
    products: [
      {
        name: "Microsoft Copilot",
        serviceNameRules: [
          { pattern: /\bcopilot\s+pro\b/i, serviceName: "Microsoft Copilot Pro", planName: "Copilot Pro" },
          { pattern: /\bmicrosoft\s+365\s+copilot\b|\bcopilot\s+for\s+microsoft\s+365\b/i, serviceName: "Microsoft 365 Copilot", planName: "Microsoft 365 Copilot" },
          { pattern: /\bcopilot\s+studio\b/i, serviceName: "Microsoft Copilot Studio", planName: "Copilot Studio" },
          { pattern: /\bmicrosoft\s+copilot\b/i, serviceName: "Microsoft Copilot", planName: "Copilot" },
        ],
      },
    ],
    planPatterns: [
      /\b(Copilot\s+Pro|Microsoft\s+365\s+Copilot|Copilot\s+Studio)\b/i,
    ],
  },
  {
    id: "github_copilot",
    merchantName: "GitHub",
    canonicalName: "GitHub Copilot",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: [], // github.com matched dynamically via requiredTextPattern so GitHub Actions/Team stay Developer Tools
    requiredTextPattern: /\b(github\s+copilot|copilot\s+(?:individual|pro|pro\+|business|enterprise|free|student))\b/i,
    aliases: ["github copilot"],
    products: [
      {
        name: "GitHub Copilot",
        serviceNameRules: [
          { pattern: /\bgithub\s+copilot\b/i, serviceName: "GitHub Copilot", planName: null },
          { pattern: /\bcopilot\s+(?:individual|pro|pro\+|business|enterprise)\b/i, serviceName: "GitHub Copilot", planName: null },
        ],
      },
    ],
    planPatterns: [
      /\b((?:GitHub\s+)?Copilot\s+(?:Individual|Pro\+|Pro|Business|Enterprise))\b/i,
    ],
  },
  {
    id: "perplexity",
    merchantName: "Perplexity",
    canonicalName: "Perplexity",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["perplexity.ai", "mail.perplexity.ai"],
    aliases: ["perplexity", "perplexity ai", "perplexity ai, inc", "perplexity pro", "perplexity max"],
    products: [
      {
        name: "Perplexity",
        serviceNameRules: [
          { pattern: /\bperplexity\s+max\b/i, serviceName: "Perplexity Max", planName: "Perplexity Max" },
          { pattern: /\bperplexity\s+pro\b/i, serviceName: "Perplexity Pro", planName: "Perplexity Pro" },
          { pattern: /\bperplexity\s+enterprise\b/i, serviceName: "Perplexity Enterprise", planName: "Enterprise Pro" },
          { pattern: /\bperplexity\b/i, serviceName: "Perplexity", planName: null },
        ],
      },
    ],
    planPatterns: [
      /\b(Perplexity\s+(?:Pro|Max|Enterprise\s+Pro|Enterprise))\b/i,
    ],
  },
  {
    id: "cursor",
    merchantName: "Cursor",
    canonicalName: "Cursor",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["cursor.com", "cursor.sh", "anysphere.co", "anysphere.inc"],
    aliases: ["cursor ai", "cursor.sh", "cursor.com", "anysphere", "anysphere inc", "anysphere, inc", "cursor pro", "cursor business", "cursor ultra"],
    strictKeywordRegex: /\b(?:cursor\s+(?:ai|pro\+?|ultra|business|team|teams|enterprise|subscription|plan|membership|ide)|anysphere)\b/i,
    products: [
      {
        name: "Cursor",
        serviceNameRules: [
          { pattern: /\bcursor\s+ai\b/i, serviceName: "Cursor AI", planName: null },
          { pattern: /\bcursor\s+pro\+\b/i, serviceName: "Cursor", planName: "Cursor Pro+" },
          { pattern: /\bcursor\s+ultra\b/i, serviceName: "Cursor", planName: "Cursor Ultra" },
          { pattern: /\bcursor\s+pro\b/i, serviceName: "Cursor", planName: "Cursor Pro" },
          { pattern: /\bcursor\s+(?:business|teams?)\b/i, serviceName: "Cursor", planName: "Cursor Business" },
          { pattern: /\bcursor\b|\banysphere\b/i, serviceName: "Cursor", planName: null },
        ],
      },
    ],
    planPatterns: [
      /\b(Cursor\s+(?:Pro\+|Pro|Ultra|Business|Teams?|Enterprise))\b/i,
    ],
  },
  {
    id: "midjourney",
    merchantName: "Midjourney",
    canonicalName: "Midjourney",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["midjourney.com"],
    aliases: ["midjourney", "midjourney, inc", "midjourney inc"],
    planPatterns: [
      /\b(Midjourney\s+(?:Basic|Standard|Pro|Mega)(?:\s+Plan)?)\b/i,
      /\b((?:Basic|Standard|Pro|Mega)\s+Plan)\b/i,
    ],
  },
  {
    id: "elevenlabs",
    merchantName: "ElevenLabs",
    canonicalName: "ElevenLabs",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["elevenlabs.io"],
    aliases: ["elevenlabs", "eleven labs", "elevenlabs inc", "eleven labs inc"],
    planPatterns: [
      /\b(ElevenLabs\s+(?:Starter|Creator|Pro|Scale|Business|Enterprise))\b/i,
      /\b((?:Starter|Creator|Scale)\s+(?:Plan|Tier))\b/i,
    ],
  },
  {
    id: "jasper",
    merchantName: "Jasper AI",
    canonicalName: "Jasper AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["jasper.ai"],
    aliases: ["jasper ai", "jasper.ai", "jasper, inc"],
    strictKeywordRegex: /\b(?:jasper\s+ai|jasper\.ai|jasper\s+(?:pro|creator|business|teams|subscription|plan))\b/i,
    planPatterns: [
      /\b(Jasper\s+(?:Creator|Pro|Business|Teams))\b/i,
    ],
  },
  {
    id: "grammarly",
    merchantName: "Grammarly",
    canonicalName: "Grammarly",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["grammarly.com", "send.grammarly.com"],
    aliases: ["grammarly", "grammarly, inc", "grammarly premium", "grammarly pro"],
    planPatterns: [
      /\b(Grammarly\s+(?:Pro|Premium|Business|Enterprise))\b/i,
    ],
  },
  {
    id: "notion_ai",
    merchantName: "Notion",
    canonicalName: "Notion AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: [], // Specific to Notion AI so regular Notion Workspace keeps its own identity unless Notion AI is billed
    requiredTextPattern: /\bnotion\s+ai\b/i,
    aliases: ["notion ai", "notion ai add-on"],
    planPatterns: [
      /\b(Notion\s+AI(?:\s+Add-on)?)\b/i,
    ],
  },
  {
    id: "canva_ai",
    merchantName: "Canva",
    canonicalName: "Canva AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: [],
    requiredTextPattern: /\b(canva\s+ai|magic\s+studio\s+ai)\b/i,
    aliases: ["canva ai", "magic studio"],
    planPatterns: [
      /\b(Canva\s+AI|Magic\s+Studio)\b/i,
    ],
  },
  {
    id: "runway",
    merchantName: "Runway",
    canonicalName: "Runway",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["runwayml.com", "runway.ml"],
    aliases: ["runwayml", "runway ai", "runway ml", "runway unlimited"],
    strictKeywordRegex: /\b(?:runway\s+(?:ai|ml|standard|pro|unlimited|enterprise|plan|subscription|credits)|runwayml)\b/i,
    planPatterns: [
      /\b(Runway\s+(?:Standard|Pro|Unlimited|Enterprise))\b/i,
    ],
  },
  {
    id: "huggingface",
    merchantName: "Hugging Face",
    canonicalName: "Hugging Face",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["huggingface.co"],
    aliases: ["hugging face", "huggingface", "hugging face, inc", "huggingface.co"],
    planPatterns: [
      /\b(Hugging\s*Face\s+(?:PRO|Pro|Team|Enterprise(?:\s+Hub)?))\b/i,
      /\b(Inference\s+Endpoints)\b/i,
    ],
  },
  {
    id: "deepseek",
    merchantName: "DeepSeek",
    canonicalName: "DeepSeek",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["deepseek.com", "deepseek.ai"],
    aliases: ["deepseek", "deepseek ai", "deepseek api", "hangzhou deepseek"],
    planPatterns: [
      /\b(DeepSeek\s+(?:Pro|API|Plus|Team))\b/i,
    ],
  },

  // -------------------------------------------------------------------------
  // 2. BROADER MODERN AI ECOSYSTEM (CONFIG-DRIVEN EXTENSIBILITY)
  // -------------------------------------------------------------------------
  {
    id: "xai",
    merchantName: "xAI",
    canonicalName: "xAI Grok",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["x.ai"],
    aliases: ["xai", "x.ai", "supergrok", "grok heavy", "grok premium", "xai api"],
    strictKeywordRegex: /\b(?:x\.ai|supergrok|grok\s+(?:heavy|premium|pro|subscription|api)|xai\s+(?:api|llc))\b/i,
    planPatterns: [/\b(SuperGrok|Grok\s+(?:Heavy|Pro|Premium))\b/i],
  },
  {
    id: "poe",
    merchantName: "Poe",
    canonicalName: "Poe",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["poe.com"],
    aliases: ["poe.com", "poe subscription"],
    strictKeywordRegex: /\b(?:poe\.com|poe\s+(?:subscription|pro|ai))\b/i,
  },
  {
    id: "suno",
    merchantName: "Suno",
    canonicalName: "Suno",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["suno.com", "suno.ai"],
    aliases: ["suno", "suno ai", "suno, inc"],
    strictKeywordRegex: /\b(?:suno\s+(?:ai|pro|premier|plan|subscription)|suno\.ai|suno\.com)\b/i,
    planPatterns: [/\b(Suno\s+(?:Pro|Premier))\b/i],
  },
  {
    id: "udio",
    merchantName: "Udio",
    canonicalName: "Udio",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["udio.com"],
    aliases: ["udio", "udio ai"],
    strictKeywordRegex: /\b(?:udio\s+(?:ai|standard|pro|plan|subscription)|udio\.com)\b/i,
  },
  {
    id: "synthesia",
    merchantName: "Synthesia",
    canonicalName: "Synthesia",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["synthesia.io"],
    aliases: ["synthesia", "synthesia ltd"],
  },
  {
    id: "heygen",
    merchantName: "HeyGen",
    canonicalName: "HeyGen",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["heygen.com"],
    aliases: ["heygen", "heygen labs"],
  },
  {
    id: "descript",
    merchantName: "Descript",
    canonicalName: "Descript",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["descript.com"],
    aliases: ["descript", "descript, inc"],
  },
  {
    id: "otter",
    merchantName: "Otter.ai",
    canonicalName: "Otter.ai",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["otter.ai"],
    aliases: ["otter.ai", "otter ai"],
  },
  {
    id: "fireflies",
    merchantName: "Fireflies.ai",
    canonicalName: "Fireflies.ai",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["fireflies.ai"],
    aliases: ["fireflies.ai", "fireflies ai"],
  },
  {
    id: "lovable",
    merchantName: "Lovable",
    canonicalName: "Lovable",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["lovable.dev"],
    aliases: ["lovable.dev", "lovable ai", "lovable pro", "lovable labs"],
    strictKeywordRegex: /\b(?:lovable\.dev|lovable\s+(?:ai|pro|starter|teams|scale|labs))\b/i,
  },
  {
    id: "windsurf",
    merchantName: "Windsurf",
    canonicalName: "Windsurf",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["windsurf.com", "codeium.com"],
    aliases: ["windsurf", "codeium", "exaunction"],
    strictKeywordRegex: /\b(?:windsurf(?:\s+pro|\s+teams|\s+ai)?|codeium(?:\s+pro|\s+teams)?)\b/i,
  },
  {
    id: "replit",
    merchantName: "Replit",
    canonicalName: "Replit",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["replit.com"],
    aliases: ["replit", "replit core", "replit teams"],
    planPatterns: [/\b(Replit\s+(?:Core|Teams|Enterprise))\b/i],
  },
  {
    id: "v0",
    merchantName: "Vercel",
    canonicalName: "v0 by Vercel",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: [],
    requiredTextPattern: /\bv0\s+(?:premium|team|ultra|by\s+vercel|credits)\b/i,
    aliases: ["v0 premium", "v0 by vercel"],
  },
  {
    id: "mistral",
    merchantName: "Mistral AI",
    canonicalName: "Mistral AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["mistral.ai"],
    aliases: ["mistral ai", "mistral.ai", "le chat pro"],
  },
  {
    id: "openrouter",
    merchantName: "OpenRouter",
    canonicalName: "OpenRouter",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["openrouter.ai"],
    aliases: ["openrouter", "openrouter, inc"],
  },
  {
    id: "replicate",
    merchantName: "Replicate",
    canonicalName: "Replicate",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["replicate.com"],
    aliases: ["replicate, inc", "replicate.com"],
    strictKeywordRegex: /\b(?:replicate\.com|replicate,?\s+inc|replicate\s+(?:billing|invoice|credits|api))\b/i,
  },
  {
    id: "together",
    merchantName: "Together AI",
    canonicalName: "Together AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["together.ai", "together.xyz"],
    aliases: ["together ai", "together.ai", "together computer"],
  },
  {
    id: "groq",
    merchantName: "Groq",
    canonicalName: "Groq",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["groq.com"],
    aliases: ["groq", "groq, inc", "groqcloud"],
  },
  {
    id: "cohere",
    merchantName: "Cohere",
    canonicalName: "Cohere",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["cohere.com", "cohere.ai"],
    aliases: ["cohere", "cohere inc", "cohere.com"],
  },
  {
    id: "leonardo",
    merchantName: "Leonardo.Ai",
    canonicalName: "Leonardo.Ai",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["leonardo.ai"],
    aliases: ["leonardo.ai", "leonardo ai"],
  },
  {
    id: "kling",
    merchantName: "Kling AI",
    canonicalName: "Kling AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["klingai.com"],
    aliases: ["kling ai", "klingai"],
  },
  {
    id: "luma",
    merchantName: "Luma AI",
    canonicalName: "Luma AI",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["lumalabs.ai"],
    aliases: ["luma ai", "dream machine", "luma labs"],
  },
  {
    id: "pika",
    merchantName: "Pika",
    canonicalName: "Pika",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["pika.art"],
    aliases: ["pika.art", "pika labs", "pika pro"],
    strictKeywordRegex: /\b(?:pika\.art|pika\s+(?:labs|pro|standard|unlimited|fancy))\b/i,
  },
  {
    id: "copy_ai",
    merchantName: "Copy.ai",
    canonicalName: "Copy.ai",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["copy.ai"],
    aliases: ["copy.ai", "copy ai"],
  },
  {
    id: "writesonic",
    merchantName: "Writesonic",
    canonicalName: "Writesonic",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["writesonic.com"],
    aliases: ["writesonic", "chatsonic"],
  },
  {
    id: "character_ai",
    merchantName: "Character.ai",
    canonicalName: "Character.ai",
    category: MERCHANT_CATEGORIES.AI_TOOLS,
    isAiService: true,
    senderDomains: ["character.ai"],
    aliases: ["character.ai", "c.ai+"],
  },

  // -------------------------------------------------------------------------
  // 3. NON-AI SUBSCRIPTION PLATFORMS & CORE MERCHANTS
  // -------------------------------------------------------------------------
  {
    id: "youtube_premium",
    merchantName: "Google",
    canonicalName: "YouTube Premium",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\b(youtube\s+premium|youtube\s+music|youtube\s+tv)\b/i,
    aliases: ["youtube premium", "youtube music", "youtube"],
  },
  {
    id: "google_one",
    merchantName: "Google",
    canonicalName: "Google One",
    category: MERCHANT_CATEGORIES.CLOUD,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\bgoogle\s+one\b/i,
    aliases: ["google one"],
  },
  {
    id: "google_workspace",
    merchantName: "Google",
    canonicalName: "Google Workspace",
    category: MERCHANT_CATEGORIES.PRODUCTIVITY,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\bgoogle\s+workspace\b/i,
    aliases: ["google workspace"],
  },
  {
    id: "google_cloud",
    merchantName: "Google",
    canonicalName: "Google Cloud",
    category: MERCHANT_CATEGORIES.CLOUD,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\bgoogle\s+cloud\b/i,
    aliases: ["google cloud"],
  },
  {
    id: "google_play",
    merchantName: "Google Play",
    canonicalName: "Google Play",
    category: MERCHANT_CATEGORIES.SOFTWARE,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\bgoogle\s*(?:\*|\s+)\s*play\b/i,
    aliases: ["google play", "google*play", "googleplay"],
  },
  {
    id: "google_general",
    merchantName: "Google",
    canonicalName: "Google",
    category: MERCHANT_CATEGORIES.CLOUD,
    isAiService: false,
    senderDomains: ["google.com"],
    aliases: ["google"],
  },
  {
    id: "microsoft_365",
    merchantName: "Microsoft",
    canonicalName: "Microsoft 365",
    category: MERCHANT_CATEGORIES.PRODUCTIVITY,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\bmicrosoft\s+365\b|\boffice\s+365\b/i,
    aliases: ["microsoft 365", "office 365"],
  },
  {
    id: "microsoft_general",
    merchantName: "Microsoft",
    canonicalName: "Microsoft",
    category: MERCHANT_CATEGORIES.SOFTWARE,
    isAiService: false,
    senderDomains: ["microsoft.com", "microsoftonline.com"],
    aliases: ["microsoft"],
  },
  {
    id: "github_general",
    merchantName: "GitHub",
    canonicalName: "GitHub",
    category: MERCHANT_CATEGORIES.DEVELOPER_TOOLS,
    isAiService: false,
    senderDomains: ["github.com"],
    aliases: ["github"],
  },
  {
    id: "notion_general",
    merchantName: "Notion",
    canonicalName: "Notion",
    category: MERCHANT_CATEGORIES.PRODUCTIVITY,
    isAiService: false,
    senderDomains: ["notion.so", "makenotion.com", "notionlabs.com"],
    aliases: ["notion", "notion labs"],
  },
  {
    id: "canva_general",
    merchantName: "Canva",
    canonicalName: "Canva",
    category: MERCHANT_CATEGORIES.DESIGN,
    isAiService: false,
    senderDomains: ["canva.com", "engage.canva.com"],
    aliases: ["canva"],
  },
  {
    id: "vercel",
    merchantName: "Vercel",
    canonicalName: "Vercel",
    category: MERCHANT_CATEGORIES.DEVELOPER_TOOLS,
    isAiService: false,
    senderDomains: ["vercel.com"],
    aliases: ["vercel", "vercel pro"],
    serviceNameRules: [
      { pattern: /\bvercel\s+pro\b/i, serviceName: "Vercel Pro", planName: "Pro" },
    ],
  },
  {
    id: "linear",
    merchantName: "Linear",
    canonicalName: "Linear",
    category: MERCHANT_CATEGORIES.PRODUCTIVITY,
    isAiService: false,
    senderDomains: ["linear.app"],
    aliases: ["linear"],
  },
  {
    id: "figma",
    merchantName: "Figma",
    canonicalName: "Figma",
    category: MERCHANT_CATEGORIES.DESIGN,
    isAiService: false,
    senderDomains: ["figma.com"],
    aliases: ["figma"],
  },
  {
    id: "adobe",
    merchantName: "Adobe",
    canonicalName: "Adobe",
    category: MERCHANT_CATEGORIES.DESIGN,
    isAiService: false,
    senderDomains: ["adobe.com"],
    aliases: ["adobe", "adobe creative cloud", "creative cloud"],
  },
  {
    id: "netflix",
    merchantName: "Netflix",
    canonicalName: "Netflix",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: ["netflix.com", "mailer.netflix.com"],
    aliases: ["netflix", "netflix india", "netflix payment", "netflix.com"],
  },
  {
    id: "spotify",
    merchantName: "Spotify",
    canonicalName: "Spotify",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: ["spotify.com"],
    aliases: ["spotify", "spotify india", "spotify ab", "spotify.com"],
  },
  {
    id: "sonyliv",
    merchantName: "SonyLIV",
    canonicalName: "SonyLIV",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: ["sonyliv.com"],
    aliases: ["sonyliv", "sony liv"],
  },
  {
    id: "zee5",
    merchantName: "ZEE5",
    canonicalName: "ZEE5",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: ["zee5.com"],
    aliases: ["zee5"],
  },
  {
    id: "disney_plus",
    merchantName: "Disney+",
    canonicalName: "Disney+",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: ["disneyplus.com", "hotstar.com"],
    aliases: ["disney+", "disney plus", "hotstar", "jiohotstar"],
  },
  {
    id: "amazon_prime",
    merchantName: "Amazon",
    canonicalName: "Amazon Prime",
    category: MERCHANT_CATEGORIES.ENTERTAINMENT,
    isAiService: false,
    senderDomains: [],
    requiredTextPattern: /\b(amazon\s+prime|prime\s+video|prime\s+membership)\b/i,
    aliases: ["amazon prime", "prime video", "prime membership"],
  },
  {
    id: "amazon",
    merchantName: "Amazon",
    canonicalName: "Amazon",
    category: MERCHANT_CATEGORIES.SHOPPING,
    isAiService: false,
    senderDomains: ["amazon.com", "amazon.in", "amazon.co.uk"],
    aliases: ["amazon", "amazon.in", "amazon.com"],
  },
  {
    id: "apple",
    merchantName: "Apple",
    canonicalName: "Apple",
    category: MERCHANT_CATEGORIES.SOFTWARE,
    isAiService: false,
    senderDomains: ["apple.com", "itunes.com"],
    aliases: ["apple", "icloud+", "icloud", "apple one", "apple music", "apple tv"],
  },
  {
    id: "dropbox",
    merchantName: "Dropbox",
    canonicalName: "Dropbox",
    category: MERCHANT_CATEGORIES.CLOUD,
    isAiService: false,
    senderDomains: ["dropbox.com"],
    aliases: ["dropbox"],
  },
  {
    id: "aws",
    merchantName: "AWS",
    canonicalName: "AWS",
    category: MERCHANT_CATEGORIES.CLOUD,
    isAiService: false,
    senderDomains: ["amazonaws.com", "aws.amazon.com"],
    aliases: ["amazon web services", "aws"],
  },
  {
    id: "jio",
    merchantName: "Jio",
    canonicalName: "Jio",
    category: MERCHANT_CATEGORIES.TELECOM,
    isAiService: false,
    senderDomains: ["jio.com"],
    aliases: ["jio", "reliance jio", "jiofiber"],
  },
  {
    id: "airtel",
    merchantName: "Airtel",
    canonicalName: "Airtel",
    category: MERCHANT_CATEGORIES.TELECOM,
    isAiService: false,
    senderDomains: ["airtel.in", "airtel.com"],
    aliases: ["airtel", "bharti airtel"],
  },
  {
    id: "supabase",
    merchantName: "Supabase",
    canonicalName: "Supabase",
    category: MERCHANT_CATEGORIES.DEVELOPER_TOOLS,
    isAiService: false,
    senderDomains: ["supabase.com", "supabase.io"],
    aliases: ["supabase"],
  },
  {
    id: "cloudflare",
    merchantName: "Cloudflare",
    canonicalName: "Cloudflare",
    category: MERCHANT_CATEGORIES.CLOUD,
    isAiService: false,
    senderDomains: ["cloudflare.com"],
    aliases: ["cloudflare"],
  },
  {
    id: "slack",
    merchantName: "Slack",
    canonicalName: "Slack",
    category: MERCHANT_CATEGORIES.PRODUCTIVITY,
    isAiService: false,
    senderDomains: ["slack.com"],
    aliases: ["slack"],
  },
  {
    id: "zoom",
    merchantName: "Zoom",
    canonicalName: "Zoom",
    category: MERCHANT_CATEGORIES.PRODUCTIVITY,
    isAiService: false,
    senderDomains: ["zoom.us", "zoom.com"],
    aliases: ["zoom", "zoom video"],
  },
  {
    id: "1password",
    merchantName: "1Password",
    canonicalName: "1Password",
    category: MERCHANT_CATEGORIES.SOFTWARE,
    isAiService: false,
    senderDomains: ["1password.com"],
    aliases: ["1password"],
  },
];

// Runtime extension registry (prepended or scanned dynamically alongside MERCHANT_CATALOG)
const customMerchants = [];

/**
 * Allows registering additional merchant / AI platform configs dynamically at runtime
 * without altering core detection logic.
 *
 * @param {object} entry
 */
function registerMerchant(entry) {
  if (!entry || !entry.canonicalName) {
    throw new Error("Merchant catalog entry requires a canonicalName.");
  }
  const normalizedEntry = {
    id: entry.id || entry.canonicalName.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    merchantName: entry.merchantName || entry.canonicalName,
    canonicalName: entry.canonicalName,
    category: entry.category || MERCHANT_CATEGORIES.OTHER,
    isAiService: Boolean(entry.isAiService),
    senderDomains: Array.isArray(entry.senderDomains) ? entry.senderDomains.map((d) => d.toLowerCase()) : [],
    aliases: Array.isArray(entry.aliases) ? entry.aliases.map((a) => a.toLowerCase()) : [entry.canonicalName.toLowerCase()],
    requiredTextPattern: entry.requiredTextPattern || null,
    strictKeywordRegex: entry.strictKeywordRegex || null,
    products: Array.isArray(entry.products) ? entry.products : [],
    serviceNameRules: Array.isArray(entry.serviceNameRules) ? entry.serviceNameRules : [],
    planPatterns: Array.isArray(entry.planPatterns) ? entry.planPatterns : [],
  };
  customMerchants.unshift(normalizedEntry);
  return normalizedEntry;
}

function getAllCatalogEntries() {
  return [...customMerchants, ...MERCHANT_CATALOG];
}

function extractSenderDomain(from = "") {
  const emailMatch = String(from || "").match(/<([^>]+)>/) || String(from || "").match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  const addr = emailMatch ? emailMatch[1] : String(from || "");
  const atIdx = addr.lastIndexOf("@");
  if (atIdx === -1) return "";
  return addr.slice(atIdx + 1).toLowerCase().trim();
}

function getRootDomain(domain = "") {
  const parts = String(domain || "").toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const twoPartTlds = new Set(["co.uk", "co.in", "com.au", "co.jp", "org.uk"]);
  const tailTwo = parts.slice(-2).join(".");
  if (twoPartTlds.has(tailTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return tailTwo;
}

function isPaymentProcessorDomain(domain = "") {
  const clean = String(domain || "").toLowerCase().trim();
  if (!clean) return false;
  if (PAYMENT_PROCESSOR_DOMAINS.has(clean)) return true;
  const root = getRootDomain(clean);
  return PAYMENT_PROCESSOR_DOMAINS.has(root);
}

function getBillingProcessorName(from = "", text = "") {
  const domain = extractSenderDomain(from);
  const root = getRootDomain(domain);
  if (PROCESSOR_DISPLAY_NAMES[domain]) return PROCESSOR_DISPLAY_NAMES[domain];
  if (PROCESSOR_DISPLAY_NAMES[root]) return PROCESSOR_DISPLAY_NAMES[root];
  if (/\bpowered\s+by\s+stripe\b|\bstripe\s+receipt\b/i.test(text)) return "Stripe";
  if (/\bpaddle\.com\b|\bpaddle\b/i.test(text) && /\bpaddle\b/i.test(from)) return "Paddle";
  if (/\blemon\s*squeezy\b/i.test(from)) return "Lemon Squeezy";
  if (/\brazorpay\b/i.test(from)) return "Razorpay";
  return null;
}

/**
 * Unwraps merchant/company names from payment-processor receipts (Stripe, Paddle,
 * Lemon Squeezy, Razorpay, Google Play, Apple App Store) when available.
 */
function extractProcessorWrappedMerchant({ from = "", subject = "", body = "" }) {
  const subj = String(subject || "").trim();
  const bodyStr = String(body || "").trim();
  const domain = extractSenderDomain(from);
  const root = getRootDomain(domain);

  const processorSubjectPatterns = [
    /(?:your\s+)?(?:receipt|invoice|payment(?:\s+receipt)?)\s+(?:from|for)\s+([A-Z0-9][A-Za-z0-9&.,'+\-\s]{1,50}?)(?:\s*(?:via\s+(?:Stripe|Paddle|Lemon\s*Squeezy|Razorpay)|#\d+|\[|$))/i,
    /^([A-Z0-9][A-Za-z0-9&.,'+\-\s]{1,40}?)\s+(?:sent\s+you\s+a\s+receipt|invoice\s+#?\d+|subscription\s+receipt)/i,
    /(?:your\s+paddle\s+order\s+(?:from|for)|thank\s+you\s+for\s+subscribing\s+to)\s+([A-Z0-9][A-Za-z0-9&.,'+\-\s]{1,50}?)(?:[!.,]|$)/i,
  ];

  for (const pat of processorSubjectPatterns) {
    const m = subj.match(pat);
    if (m && m[1]) {
      const candidate = cleanExtractedEntityName(m[1]);
      if (candidate && !isGenericProcessorWord(candidate)) {
        return candidate;
      }
    }
  }

  // Google Play / Apple App Store embedded app or subscription title
  if (root === "google.com" && /\bgoogle\s+play\b/i.test(`${subj}\n${bodyStr}`)) {
    const gpMatch =
      bodyStr.match(/(?:^|\n)\s*(?:item|product|app|subscription)\s*[:\-]\s*([^\n\r]{2,65})/im) ||
      bodyStr.match(/Order\s+number[^\n]*\n+\s*([A-Z0-9][A-Za-z0-9&.,'+\-\s()]{2,60}?)\s*(?:\(|₹|\$|€|£|\n)/i);
    if (gpMatch && gpMatch[1]) {
      const candidate = cleanExtractedEntityName(gpMatch[1]);
      if (candidate && !/^google\s+play$/i.test(candidate)) return candidate;
    }
  }

  if ((root === "apple.com" || root === "itunes.com") && /\b(?:app\s+store|apple\s+id|your\s+receipt\s+from\s+apple)\b/i.test(`${subj}\n${bodyStr}`)) {
    const appMatch = bodyStr.match(/(?:^|\n)\s*(?:app|subscription|item|product)\s*[:\-]\s*([^\n\r]{2,65})/im);
    if (appMatch && appMatch[1]) {
      const candidate = cleanExtractedEntityName(appMatch[1]);
      if (candidate && !/^apple$/i.test(candidate)) return candidate;
    }
  }

  // Body lines commonly emitted by Stripe / Paddle / Razorpay
  const bodyWrapPatterns = [
    /(?:receipt|invoice)\s+from\s+([A-Z0-9][A-Za-z0-9&.,'+\-\s]{1,50}?)(?:\s*(?:PBC|Inc\.?|LLC|Ltd\.?)?(?:\n|$|\s+Paid|\s+#|\s+-))/im,
    /(?:billed\s+by|merchant\s+name|paid\s+to|payment\s+to)\s*[:\-]\s*([A-Z0-9][A-Za-z0-9&.,'+\-\s]{1,50})/im,
  ];
  if (isPaymentProcessorDomain(domain) || /\b(?:stripe|paddle|lemon\s*squeezy|razorpay)\b/i.test(from)) {
    for (const pat of bodyWrapPatterns) {
      const m = bodyStr.match(pat);
      if (m && m[1]) {
        const candidate = cleanExtractedEntityName(m[1]);
        if (candidate && !isGenericProcessorWord(candidate)) {
          return candidate;
        }
      }
    }
  }

  return null;
}

function isGenericProcessorWord(name = "") {
  const lower = String(name || "").toLowerCase().trim();
  return [
    "stripe",
    "paddle",
    "lemon squeezy",
    "lemonsqueezy",
    "gumroad",
    "razorpay",
    "paypal",
    "chargebee",
    "recurly",
    "cashfree",
    "fastspring",
    "google play",
    "apple",
    "your",
    "receipt",
    "invoice",
    "payment",
    "subscription",
  ].includes(lower);
}

function cleanExtractedEntityName(raw = "") {
  return String(raw || "")
    .replace(/\b(?:private\s+limited|pvt\.?\s*ltd\.?|pbc|inc\.?|llc|ltd\.?|co\.?)\b\.?/gi, "")
    .replace(/\s+(?:via|through|using)\s+(?:stripe|paddle|razorpay|paypal|apple|google\s+play).*$/i, "")
    .replace(/[\s,.\-:|]+$/g, "")
    .replace(/^[\s,.\-:|]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

function escapeRegExp(str = "") {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function entryMatchesText(entry, lowerText, rawText) {
  if (entry.requiredTextPattern) {
    return entry.requiredTextPattern.test(rawText);
  }
  if (entry.strictKeywordRegex) {
    return entry.strictKeywordRegex.test(rawText);
  }
  for (const alias of entry.aliases || []) {
    if (!alias) continue;
    const regex = new RegExp(`\\b${escapeRegExp(alias)}\\b`, "i");
    if (regex.test(lowerText)) return true;
  }
  return false;
}

function resolveDisplayServiceName(entry, rawText, explicitMerchantLabel = null) {
  // Preserve explicit product variants returned by tests (e.g. "Cursor AI", "Vercel Pro")
  if (explicitMerchantLabel) {
    const normExplicit = explicitMerchantLabel.toLowerCase().trim();
    for (const prod of entry.products || []) {
      for (const rule of prod.serviceNameRules || []) {
        if (rule.pattern.test(explicitMerchantLabel)) {
          return { serviceName: rule.serviceName, productName: prod.name, planName: rule.planName || null };
        }
      }
    }
    for (const rule of entry.serviceNameRules || []) {
      if (rule.pattern.test(explicitMerchantLabel)) {
        return { serviceName: rule.serviceName, productName: entry.canonicalName, planName: rule.planName || null };
      }
    }
    if (normExplicit === entry.canonicalName.toLowerCase() || normExplicit === entry.merchantName.toLowerCase()) {
      return { serviceName: entry.canonicalName, productName: entry.canonicalName, planName: null };
    }
  }

  for (const prod of entry.products || []) {
    for (const rule of prod.serviceNameRules || []) {
      if (rule.pattern.test(rawText)) {
        return {
          serviceName: rule.serviceName,
          productName: prod.name,
          planName: rule.planName || null,
        };
      }
    }
  }

  for (const rule of entry.serviceNameRules || []) {
    if (rule.pattern.test(rawText)) {
      return {
        serviceName: rule.serviceName,
        productName: entry.canonicalName,
        planName: rule.planName || null,
      };
    }
  }

  return {
    serviceName: entry.canonicalName,
    productName: entry.canonicalName,
    planName: null,
  };
}

/**
 * Resolves an email against the extensible Merchant & AI Catalog, plus dynamic
 * processor-wrapped & domain-level inference for unknown/future providers.
 *
 * @param {object} email - { from, subject, body, text }
 * @param {string|null} explicitMerchantLabel - Optional explicit "Merchant: X" extracted value
 * @returns {object|null}
 */
function resolveCatalogMerchant(email = {}, explicitMerchantLabel = null) {
  const from = String(email.from || "");
  const subject = String(email.subject || "");
  const body = String(email.body || "");
  const rawText = String(email.text || `${from}\n${subject}\n${body}`);
  const lowerText = rawText.toLowerCase();

  const senderDomain = extractSenderDomain(from);
  const rootDomain = getRootDomain(senderDomain);
  const entries = getAllCatalogEntries();
  const billingProcessor = getBillingProcessorName(from, rawText);
  const wrappedMerchant = extractProcessorWrappedMerchant({ from, subject, body });

  // Priority 0: Explicit product/AI sub-brands with requiredTextPattern (e.g. Google AI Pro,
  // Gemini Advanced, Microsoft Copilot Pro, GitHub Copilot, Amazon Prime, Google One, YouTube Premium)
  // Checked first on explicitMerchantLabel + subject + body so Google/Microsoft/GitHub/Amazon
  // sub-products are never swallowed by the broad parent domain.
  const searchSpace = explicitMerchantLabel ? `${explicitMerchantLabel}\n${subject}\n${body}` : rawText;
  for (const entry of entries) {
    if (entry.requiredTextPattern && entry.requiredTextPattern.test(searchSpace)) {
      const resolved = resolveDisplayServiceName(entry, searchSpace, explicitMerchantLabel);
      return {
        entry,
        matchedBy: "product_pattern",
        serviceName: resolved.serviceName,
        merchantName: entry.merchantName,
        productName: resolved.productName,
        planName: resolved.planName,
        merchantCategory: entry.category,
        isAiService: entry.isAiService,
        billingProcessor,
        wrappedMerchant,
      };
    }
  }

  // Priority 1: Explicit Merchant label or unwrapped payment processor merchant matching a catalog entry
  const directCandidate = explicitMerchantLabel || wrappedMerchant;
  if (directCandidate) {
    const candidateLower = directCandidate.toLowerCase();
    for (const entry of entries) {
      if (entry.requiredTextPattern) continue;
      if (
        entryMatchesText(entry, candidateLower, directCandidate) ||
        directCandidateMatchesCatalog(candidateLower, entry)
      ) {
        const resolved = resolveDisplayServiceName(entry, searchSpace, explicitMerchantLabel);
        return {
          entry,
          matchedBy: explicitMerchantLabel ? "explicit_label" : "processor_wrapper",
          serviceName: resolved.serviceName,
          merchantName: entry.merchantName,
          productName: resolved.productName,
          planName: resolved.planName,
          merchantCategory: entry.category,
          isAiService: entry.isAiService,
          billingProcessor,
          wrappedMerchant,
        };
      }
    }
  }

  // Priority 2: Exact sender domain match (excluding payment processor domains like stripe.com/razorpay.com)
  if (senderDomain && !isPaymentProcessorDomain(senderDomain)) {
    for (const entry of entries) {
      if (!entry.senderDomains || !entry.senderDomains.length) continue;
      const domainMatch = entry.senderDomains.some(
        (d) => senderDomain === d || senderDomain.endsWith(`.${d}`) || rootDomain === d
      );
      if (domainMatch) {
        const resolved = resolveDisplayServiceName(entry, rawText, explicitMerchantLabel);
        return {
          entry,
          matchedBy: "sender_domain",
          serviceName: resolved.serviceName,
          merchantName: entry.merchantName,
          productName: resolved.productName,
          planName: resolved.planName,
          merchantCategory: entry.category,
          isAiService: entry.isAiService,
          billingProcessor,
          wrappedMerchant,
        };
      }
    }
  }

  // Priority 3: Strong text/alias match across catalog (only if no explicit unknown merchant label overrode it)
  if (!explicitMerchantLabel) {
    for (const entry of entries) {
      if (entry.requiredTextPattern) continue;
      if (entryMatchesText(entry, lowerText, rawText)) {
        const resolved = resolveDisplayServiceName(entry, rawText, null);
        return {
          entry,
          matchedBy: "alias",
          serviceName: resolved.serviceName,
          merchantName: entry.merchantName,
          productName: resolved.productName,
          planName: resolved.planName,
          merchantCategory: entry.category,
          isAiService: entry.isAiService,
          billingProcessor,
          wrappedMerchant,
        };
      }
    }
  }

  // Priority 4: Unknown/Future Provider (dynamic AI & SaaS inference without hardcoding)
  const fallbackName = directCandidate || null;
  const dynamicAiSignal = isDynamicAiService({
    senderDomain,
    rootDomain,
    merchantName: fallbackName,
    subject,
    body,
  });

  if (fallbackName || dynamicAiSignal) {
    return {
      entry: null,
      matchedBy: fallbackName ? "dynamic_wrapper_or_label" : "dynamic_ai_domain",
      serviceName: fallbackName,
      merchantName: fallbackName,
      productName: fallbackName,
      planName: null,
      merchantCategory: dynamicAiSignal ? MERCHANT_CATEGORIES.AI_TOOLS : null,
      isAiService: dynamicAiSignal,
      billingProcessor,
      wrappedMerchant,
    };
  }

  return null;
}

/**
 * Conservative dynamic detection of future/unknown AI tools.
 * NEVER triggers simply because generic prose mentions the word "AI".
 * Requires an explicit AI domain (*.ai), or an explicit AI product/merchant name
 * ending/containing "AI" / LLM / Copilot / Agent / Studio in a structured product/sender position.
 */
function isDynamicAiService({ senderDomain = "", rootDomain = "", merchantName = "", subject = "", body = "" }) {
  const domain = String(senderDomain || "").toLowerCase();
  const root = String(rootDomain || "").toLowerCase();

  if (root.endsWith(".ai") || domain.endsWith(".ai")) {
    return true;
  }

  const cleanMerchant = String(merchantName || "").trim();
  if (
    cleanMerchant &&
    /(?:\b[A-Za-z0-9]+AI\b|\bAI\b|\.ai\b|\bLLM\b|\bGPT\b|\bCopilot\b|\bNeural\b|\bSynth(?:esis)?\b)/i.test(cleanMerchant)
  ) {
    return true;
  }

  // Check structured Plan / Product / Item labels for an AI tool name (not free-form body prose)
  const structuredText = `${subject}\n${body}`;
  const productLines = structuredText.match(
    /(?:^|\n)\s*(?:product|service|plan|tier|subscription|item|package|membership|ai\s+tool)\s*[:\-]\s*([^\n\r]{2,70})/gim
  );
  if (productLines) {
    for (const line of productLines) {
      if (/\b(?:ai|llm|gpt|copilot|agent|chatbot|voice\s+ai|video\s+ai|image\s+ai)\b/i.test(line)) {
        return true;
      }
    }
  }

  return false;
}

function directCandidateMatchesCatalog(candidateLower, entry) {
  if (!candidateLower || !entry) return false;
  if (entry.canonicalName && entry.canonicalName.toLowerCase() === candidateLower) return true;
  if (entry.merchantName && entry.merchantName.toLowerCase() === candidateLower) return true;
  for (const prod of entry.products || []) {
    if (prod.name && prod.name.toLowerCase() === candidateLower) return true;
    for (const rule of prod.serviceNameRules || []) {
      if (rule.serviceName && rule.serviceName.toLowerCase() === candidateLower) return true;
      if (rule.pattern && rule.pattern.test(candidateLower)) return true;
    }
  }
  return false;
}

/**
 * Extracts structured plan/tier name across labeled fields and inline SaaS/AI patterns.
 */
function extractPlanFromEmail({ subject = "", body = "", catalogMatch = null }) {
  const text = `${subject}\n${body}`;

  // 1. Explicit labeled plan/tier/package/membership lines
  const labeledMatch = text.match(
    /(?:^|\n)\s*(?:plan(?:\s+name)?|subscription\s+plan|tier|package|membership(?:\s+tier)?|edition)\s*[:\-]\s*([^\n\r|•]{2,65})/im
  );
  if (labeledMatch && labeledMatch[1]) {
    const candidate = labeledMatch[1]
      .replace(/\s*\((?:monthly|yearly|annual|quarterly|weekly)\)\s*$/i, "")
      .replace(/\b(is active|is expiring|will renew|renewed|renews|confirmed|paid|monthly|yearly|annual)\b.*$/i, "")
      .replace(/[\s,.\-:|]+$/g, "")
      .trim();
    if (candidate && candidate.length >= 2 && !/^\d+(?:[.,]\d+)?$/.test(candidate)) {
      return candidate;
    }
  }

  // 2. Catalog-specific plan patterns (e.g., ChatGPT Go/Plus/Pro, Claude Max/Pro/Team, Copilot Business)
  // Check itemized body first so detailed variants ("Notion AI Add-on", "Claude Max (5x)") win over generic subjects
  if (catalogMatch?.entry?.planPatterns) {
    for (const pat of catalogMatch.entry.planPatterns) {
      const mBody = String(body || "").match(pat);
      if (mBody && mBody[1]) {
        return mBody[1].trim();
      }
      const mSubj = String(subject || "").match(pat);
      if (mSubj && mSubj[1]) {
        return mSubj[1].trim();
      }
    }
  }

  if (catalogMatch?.planName) {
    return catalogMatch.planName;
  }

  // 3. Generic inline AI/SaaS tier phrases (e.g. "upgraded to Pro Plan", "Standard Plan (Monthly)")
  const inlineTierMatch = text.match(
    /\b((?:Pro\+|Pro|Plus|Max|Go|Ultra|Team|Teams|Business|Enterprise|Individual|Starter|Creator|Standard|Premium|Unlimited|Scale|Mega|Basic|Core)\s+(?:Plan|Tier|Subscription|Membership|Edition|Seat))\b/i
  ) ||
    text.match(
      /(?:upgraded\s+to|subscribed\s+to|switched\s+to|your\s+plan\s+is)\s+(?:the\s+)?([A-Z0-9][A-Za-z0-9+.\-\s]{2,40}?)(?:\s+plan|\s+tier|\s*\(|[.,!\n]|$)/i
    );

  if (inlineTierMatch && inlineTierMatch[1]) {
    const cand = inlineTierMatch[1].trim();
    if (cand.length >= 2 && cand.length <= 50 && !/^(the|a|an|your|our)$/i.test(cand)) {
      return cand;
    }
  }

  return null;
}

/**
 * Extracts payment method details when explicitly stated in the email.
 */
function extractPaymentMethod(text = "") {
  if (!text || typeof text !== "string") return null;

  // Card brand + last 4 digits (e.g., "Visa •••• 4242", "Mastercard ending in 1234", "Card **4242")
  const cardMatch = text.match(
    /\b(Visa|Mastercard|MasterCard|American Express|Amex|Discover|RuPay|Diners Club|Card)\b[^\n\r]{0,25}?(?:ending\s+in|last\s+4(?:\s+digits)?|[•*xX]{2,6}|#)?\s*(\d{4})\b/i
  );
  if (cardMatch) {
    const brand = cardMatch[1].replace(/mastercard/i, "Mastercard").replace(/amex/i, "Amex");
    return `${brand} •••• ${cardMatch[2]}`;
  }

  // Labeled Payment Method line (works both at line start and inline in HTML-table rows)
  const labeledPm = text.match(
    /\b(?:payment\s+method|paid\s+(?:with|via)|billing\s+method|charged\s+to)\s*[:\-]?\s*([^\n\r]{2,50})/i
  );
  if (labeledPm && labeledPm[1]) {
    const cleaned = labeledPm[1].replace(/[\s.,;]+$/, "").trim();
    if (/^(?:apple\s+pay|google\s+pay|gpay|upi|paypal|link|sepa|ach|netbanking|debit\s+card|credit\s+card|amazon\s+pay|phonepe|paytm)/i.test(cleaned)) {
      const tokenMatch = cleaned.match(
        /^(Apple\s+Pay|Google\s+Pay|GPay|UPI|PayPal|Link|SEPA(?:\s+Direct\s+Debit)?|ACH|NetBanking|Amazon\s+Pay|PhonePe|Paytm|Debit\s+Card|Credit\s+Card)/i
      );
      if (tokenMatch) return tokenMatch[1];
    }
  }

  // Inline digital wallet / payment rail mentions with explicit payment context
  const walletMatch = text.match(
    /\b(?:paid|charged|billed|auto[- ]?paid|payment)\s+(?:via|with|using|through|by)\s+(Apple\s+Pay|Google\s+Pay|GPay|UPI|PayPal|Amazon\s+Pay|Link|SEPA(?:\s+Direct\s+Debit)?|NetBanking)\b/i
  );
  if (walletMatch && walletMatch[1]) {
    return walletMatch[1];
  }

  return null;
}

/**
 * Classifies a detected service into a clean domain category (e.g., "AI Tools",
 * "Entertainment", "Cloud", "Developer Tools", etc.).
 */
function classifyMerchantCategory(serviceName = "", context = {}) {
  if (context.merchant_category) return context.merchant_category;
  if (context.merchantCategory) return context.merchantCategory;
  if (context.is_ai_service || context.isAiService) return MERCHANT_CATEGORIES.AI_TOOLS;

  const text = `${serviceName} ${context.product_name || ""} ${context.plan_name || ""} ${context.from || ""} ${context.subject || ""}`.trim();
  const catalogMatch = resolveCatalogMerchant(
    { from: context.from || "", subject: context.subject || serviceName, body: context.body || "" },
    serviceName
  );
  if (catalogMatch?.merchantCategory) {
    return catalogMatch.merchantCategory;
  }

  const lower = text.toLowerCase();
  if (/(jio|airtel|vodafone|vi\b|bsnl|verizon|t-mobile|at&t)/i.test(lower)) return MERCHANT_CATEGORIES.TELECOM;
  if (/(netflix|spotify|disney|hotstar|prime video|youtube|hulu|apple tv|crunchyroll|audible)/i.test(lower)) return MERCHANT_CATEGORIES.ENTERTAINMENT;
  if (/(aws|azure|google cloud|google one|icloud|dropbox|digitalocean|cloudflare|backblaze)/i.test(lower)) return MERCHANT_CATEGORIES.CLOUD;
  if (/(coursera|udemy|edx|duolingo|skillshare|brilliant|masterclass)/i.test(lower)) return MERCHANT_CATEGORIES.EDUCATION;
  if (/(cult\.fit|peloton|strava|fitbit|whoop|myfitnesspal)/i.test(lower)) return MERCHANT_CATEGORIES.FITNESS;
  if (/(nytimes|wsj|bloomberg|medium|substack|economist|the athletic)/i.test(lower)) return MERCHANT_CATEGORIES.NEWS;
  if (/(notion|slack|zoom|linear|asana|trello|monday\.com|evernote|todoist)/i.test(lower)) return MERCHANT_CATEGORIES.PRODUCTIVITY;
  if (/(figma|canva|adobe|sketch|framer|procreate)/i.test(lower)) return MERCHANT_CATEGORIES.DESIGN;
  if (/(github|gitlab|vercel|netlify|supabase|postman|jetbrains|datadog|sentry|heroku)/i.test(lower)) return MERCHANT_CATEGORIES.DEVELOPER_TOOLS;
  if (/(playstation|xbox|nintendo|steam|twitch|ea play)/i.test(lower)) return MERCHANT_CATEGORIES.GAMING;
  if (/(1password|bitwarden|nordvpn|expressvpn|proton|microsoft 365)/i.test(lower)) return MERCHANT_CATEGORIES.SOFTWARE;
  if (/(amazon|flipkart|myntra|zomato|swiggy|uber|nike)/i.test(lower)) return MERCHANT_CATEGORIES.SHOPPING;

  return MERCHANT_CATEGORIES.OTHER;
}

module.exports = {
  MERCHANT_CATEGORIES,
  MERCHANT_CATALOG,
  PAYMENT_PROCESSOR_DOMAINS,
  registerMerchant,
  getAllCatalogEntries,
  extractSenderDomain,
  getRootDomain,
  isPaymentProcessorDomain,
  getBillingProcessorName,
  extractProcessorWrappedMerchant,
  resolveCatalogMerchant,
  isDynamicAiService,
  extractPlanFromEmail,
  extractPaymentMethod,
  classifyMerchantCategory,
};
