// backend/src/services/receiptExtractionService.js
/**
 * SubSense AI — Receipt & Invoice Extraction Engine
 *
 * Provides safe file validation, multimodal extraction via Google Gemini 2.5 Flash,
 * and intelligent PDF text extraction fallback for invoices and receipts.
 */

const crypto = require("crypto");
const { PDFParse } = require("pdf-parse");
const { GoogleGenAI } = require("@google/genai");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { formatCalendarDate } = require("../utils/dateUtils");

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

const ALLOWED_MIME_TYPES = {
  "application/pdf": "pdf",
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Validates file buffer, MIME type, size, and magic bytes.
 */
function validateReceiptFile(file) {
  if (!file || !file.buffer) {
    throw new Error("No file uploaded or file buffer is empty.");
  }

  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`File size (${(file.size / (1024 * 1024)).toFixed(1)}MB) exceeds the 5MB limit.`);
  }

  const rawMime = (file.mimetype || "").toLowerCase().trim();
  if (!ALLOWED_MIME_TYPES[rawMime]) {
    throw new Error(`Unsupported file type (${rawMime || "unknown"}). Only PDF, JPG, JPEG, and PNG are supported.`);
  }

  // Magic bytes security verification (prevents file extension spoofing)
  const buf = file.buffer;
  if (buf.length < 4) {
    throw new Error("Invalid or corrupted file content.");
  }

  const isPdf = buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff; // JPEG SOI
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47; // PNG header
  const isWebp =
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50; // RIFF....WEBP

  if (rawMime === "application/pdf" && !isPdf) {
    throw new Error("File claims to be a PDF but file signature does not match PDF specification.");
  }

  if ((rawMime === "image/jpeg" || rawMime === "image/jpg") && !isJpeg) {
    throw new Error("File claims to be a JPEG image but header is invalid.");
  }

  if (rawMime === "image/png" && !isPng) {
    throw new Error("File claims to be a PNG image but header is invalid.");
  }

  return true;
}

/**
 * Computes SHA-256 hash of a file buffer to detect duplicate uploads.
 */
function computeFileHash(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * Normalizes dates from various formats to standard YYYY-MM-DD.
 */
function normalizeDate(rawDate) {
  return formatCalendarDate(rawDate);
}

/**
 * Rule-based heuristic extraction from plain text extracted from a PDF.
 */
function extractFromTextHeuristics(text) {
  if (!text || typeof text !== "string") return null;

  const result = {
    merchant_name: null,
    amount: null,
    currency: "INR",
    payment_date: null,
    billing_cycle: null,
    next_renewal_date: null,
    invoice_reference: null,
    is_subscription: false,
    category: "Other",
    confidence: 50,
  };

  // 1. Currency & Amount
  // Matches ₹499.00, Rs. 1,499.00, INR 500, $15.99, USD 20
  const amountPatterns = [
    /(?:total|amount|paid|subtotal|charge|grand\s*total|net\s*amount)\s*[:=]?\s*(?:₹|Rs\.?|INR|\$|USD|€|EUR|£|GBP)?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{2})?)/i,
    /(?:₹|Rs\.?|INR)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{2})?)/i,
    /(?:\$|USD)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{2})?)/i,
    /(?:€|EUR)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{2})?)/i,
    /(?:£|GBP)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{2})?)/i,
  ];

  for (const pat of amountPatterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      const cleanVal = parseFloat(match[1].replace(/,/g, ""));
      if (!isNaN(cleanVal) && cleanVal > 0) {
        result.amount = cleanVal;
        break;
      }
    }
  }

  if (/₹|Rs\.?|INR|\bINR\b/i.test(text)) result.currency = "INR";
  else if (/\$|\bUSD\b/i.test(text)) result.currency = "USD";
  else if (/€|\bEUR\b/i.test(text)) result.currency = "EUR";
  else if (/£|\bGBP\b/i.test(text)) result.currency = "GBP";

  // 2. Invoice / Transaction Reference
  const refPatterns = [
    /(?:invoice|receipt|order|reference|ref|txn|transaction|bill)[^\S\r\n]*(?:number|no|num|#|id)[^\S\r\n]*[:#-][^\S\r\n]*([A-Za-z0-9\-_]{4,35})/i,
    /(?:invoice|receipt|order|reference|ref|txn|transaction|bill)[^\S\r\n]*[:#-][^\S\r\n]*([A-Za-z0-9\-_]{4,35})/i,
    /(?:GSTIN|TAX\s*INV|Ref\s*No)[^\S\r\n]*[:#-][^\S\r\n]*([A-Za-z0-9\-_]{4,35})/i,
  ];
  for (const pat of refPatterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      const candidate = match[1].trim();
      const forbiddenWords = ["merchant", "total", "amount", "date", "paid", "customer", "invoice", "receipt", "plan", "details"];
      if (!forbiddenWords.includes(candidate.toLowerCase()) && !/^\d+$/.test(candidate) && candidate.length >= 4) {
        result.invoice_reference = candidate;
        break;
      } else if (!forbiddenWords.includes(candidate.toLowerCase()) && /^[A-Z0-9\-_]{4,35}$/i.test(candidate)) {
        result.invoice_reference = candidate;
        break;
      }
    }
  }

  // 3. Payment Date
  const datePatterns = [
    /(?:date|invoice\s*date|billing\s*date|paid\s*on)[^\S\r\n]*[:=]?[^\S\r\n]*(\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i,
    /(?:date|invoice\s*date|billing\s*date|paid\s*on)[^\S\r\n]*[:=]?[^\S\r\n]*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2})/i,
    /(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,]+\d{4})/i,
  ];
  for (const pat of datePatterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      const parsed = normalizeDate(match[1]);
      if (parsed) {
        result.payment_date = parsed;
        break;
      }
    }
  }

  // 3.1 Next Renewal Date
  const renewalPatterns = [
    /(?:next\s*(?:renewal|billing|payment)\s*date|renews\s*on|valid\s*till|expires\s*on)[^\S\r\n]*[:=]?[^\S\r\n]*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2})/i,
    /(?:next\s*(?:renewal|billing|payment)\s*date|renews\s*on|valid\s*till|expires\s*on)[^\S\r\n]*[:=]?[^\S\r\n]*(\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i,
  ];
  for (const pat of renewalPatterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      const parsed = normalizeDate(match[1]);
      if (parsed) {
        result.next_renewal_date = parsed;
        break;
      }
    }
  }

  // 4. Billing Cycle & Recurring Indicators
  if (/\b(monthly|per month|\/month|\/mo|every month)\b/i.test(text)) {
    result.billing_cycle = "monthly";
    result.is_subscription = true;
  } else if (/\b(yearly|annual|annually|per year|\/year|\/yr|12 months)\b/i.test(text)) {
    result.billing_cycle = "yearly";
    result.is_subscription = true;
  } else if (/\b(quarterly|every 3 months|per quarter)\b/i.test(text)) {
    result.billing_cycle = "quarterly";
    result.is_subscription = true;
  } else if (/\b(weekly|per week|\/wk)\b/i.test(text)) {
    result.billing_cycle = "weekly";
    result.is_subscription = true;
  }

  if (/\b(subscription|membership|recurring|auto-renew|renewal)\b/i.test(text)) {
    result.is_subscription = true;
    if (!result.billing_cycle) result.billing_cycle = "monthly";
  }

  // 5. Merchant detection
  const KNOWN_MERCHANTS = [
    { name: "Netflix", category: "Entertainment" },
    { name: "Spotify", category: "Entertainment" },
    { name: "Amazon Prime", category: "Entertainment" },
    { name: "Disney+ Hotstar", category: "Entertainment" },
    { name: "YouTube Premium", category: "Entertainment" },
    { name: "Apple", category: "Software" },
    { name: "Google One", category: "Cloud" },
    { name: "Google Workspace", category: "Productivity" },
    { name: "Adobe", category: "Software" },
    { name: "Microsoft 365", category: "Productivity" },
    { name: "GitHub", category: "Software" },
    { name: "Notion", category: "Productivity" },
    { name: "ChatGPT OpenAI", category: "Software" },
    { name: "AWS Amazon Web Services", category: "Cloud" },
    { name: "DigitalOcean", category: "Cloud" },
    { name: "Hostinger", category: "Cloud" },
    { name: "Jio Fiber", category: "Utilities" },
    { name: "Airtel Broadband", category: "Utilities" },
    { name: "Zomato Gold", category: "Food & Grocery" },
    { name: "Swiggy One", category: "Food & Grocery" },
  ];

  for (const m of KNOWN_MERCHANTS) {
    const reg = new RegExp(`\\b${m.name.replace(/[+]/g, "\\+")}\\b`, "i");
    if (reg.test(text)) {
      result.merchant_name = m.name;
      result.category = m.category;
      break;
    }
  }

  if (!result.merchant_name) {
    // Attempt fallback from first 3 non-empty lines
    const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 2 && !/invoice|receipt|tax|bill|gst/i.test(l));
    if (lines.length > 0) {
      result.merchant_name = lines[0].slice(0, 50);
    }
  }

  return result;
}

/**
 * Safely extracts raw text from a PDF buffer using the installed pdf-parse v2 module.
 * Cleans up parser resources in all execution paths.
 */
async function extractPdfText(buffer) {
  if (!buffer || buffer.length === 0) return "";
  let parser = null;
  try {
    parser = new PDFParse({ data: buffer });
    const result = await parser.getText();
    const rawText = result && typeof result.text === "string" ? result.text : "";
    // Strip default page markers e.g. "-- 1 of 1 --"
    return rawText.replace(/--\s*\d+\s+of\s+\d+\s*--/gi, "").trim();
  } catch (err) {
    console.warn(`[receiptExtractionService] PDF text extraction error: ${err.message}`);
    return "";
  } finally {
    if (parser && typeof parser.destroy === "function") {
      try {
        await parser.destroy();
      } catch {
        // Ignore parser cleanup errors
      }
    }
  }
}

/**
 * Checks whether an error is transient (temporary rate limit, high demand, server downtime)
 * versus a permanent client error (e.g. 400 INVALID_ARGUMENT, 401, 403, 404).
 */
function isTransientError(err) {
  if (!err) return false;
  const status = err.status || (err.error && err.error.code);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String(err.message || "").toLowerCase();
  if (
    msg.includes("high demand") ||
    msg.includes("unavailable") ||
    msg.includes("rate limit") ||
    msg.includes("timeout") ||
    msg.includes("econnreset")
  ) {
    return true;
  }
  return false;
}

/**
 * Formats error details safely without leaking API keys, document contents, or sensitive tokens.
 */
function safeErrorMessage(err) {
  if (!err) return "Unknown error";
  let msg = String(err.message || err);
  msg = msg.replace(/AIza[0-9A-Za-z_-]{35}/g, "[REDACTED_API_KEY]");
  msg = msg.replace(/key=[^&\s]+/gi, "key=[REDACTED]");
  const status = err.status || (err.error && err.error.code) || "N/A";
  return `[Status: ${status}] ${msg.slice(0, 250)}`;
}

/**
 * Extracts receipt information using Google Gemini multimodal vision.
 * Uses gemini-3.5-flash-lite by default and retries only on transient errors.
 */
async function extractWithGemini({ buffer, mimeType }) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  const placeholders = ["your_gemini_api_key_here", "your_api_key_here", "placeholder", "undefined", "null"];
  if (!apiKey || placeholders.includes(apiKey.toLowerCase())) {
    return null;
  }

  // Normalize MIME type (e.g. image/jpg -> image/jpeg)
  const normalizedMime = mimeType === "image/jpg" ? "image/jpeg" : mimeType;
  if (!ALLOWED_MIME_TYPES[normalizedMime]) {
    console.warn(`[receiptExtractionService] Gemini skipped: unsupported MIME type '${mimeType}'.`);
    return null;
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const primaryModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    const candidateModels = [primaryModel, "gemini-3.5-flash"].filter(
      (m, idx, arr) => m && arr.indexOf(m) === idx
    );

    const base64Data = buffer.toString("base64");

    const prompt = `Analyze this subscription receipt or invoice document. Extract the billing information and return ONLY a valid, raw JSON object matching this schema:
{
  "merchant_name": "Merchant or service provider name (e.g. Netflix, AWS, Spotify, Jio, Adobe)",
  "amount": 499.00,
  "currency": "INR",
  "payment_date": "YYYY-MM-DD or null if not found",
  "billing_cycle": "monthly | yearly | quarterly | weekly | null",
  "next_renewal_date": "YYYY-MM-DD or null if not explicitly found",
  "invoice_reference": "Invoice #, receipt ID, order #, or transaction ID",
  "is_subscription": true,
  "category": "Entertainment | Software | Productivity | Utilities | Cloud | Fitness | Education | Food & Grocery | Other",
  "confidence": 95,
  "notes": "Short description of items purchased"
}

Important extraction rules:
1. "amount" MUST be a positive number (no currency symbols or commas).
2. "currency" MUST be a 3-letter ISO code like INR, USD, EUR, GBP.
3. If this is a recurring subscription or membership invoice, set "is_subscription" to true and populate "billing_cycle". If it is a standard single purchase, set "is_subscription" to false.
4. Output raw JSON only.`;

    let response = null;
    let lastError = null;

    for (const model of candidateModels) {
      try {
        response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    mimeType: normalizedMime,
                    data: base64Data,
                  },
                },
                {
                  text: prompt,
                },
              ],
            },
          ],
          config: {
            responseMimeType: "application/json",
            temperature: 0.1,
          },
        });
        if (response && response.text) break;
      } catch (modelErr) {
        lastError = modelErr;
        const safeErr = safeErrorMessage(modelErr);
        console.warn(`[receiptExtractionService] Gemini model ${model} attempt failed: ${safeErr}`);

        // Avoid trying multiple models when error is permanent client-side or malformed argument
        if (!isTransientError(modelErr)) {
          break;
        }
      }
    }

    if (!response || !response.text) {
      return null;
    }

    let rawText = response.text || "";
    // Clean potential markdown fences
    rawText = rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/, "").trim();

    let parsed = JSON.parse(rawText);
    if (Array.isArray(parsed)) {
      parsed = parsed[0] || {};
    }

    if (parsed && typeof parsed === "object") {
      const rawAmount =
        parsed.amount !== undefined
          ? parsed.amount
          : parsed.total_amount !== undefined
          ? parsed.total_amount
          : parsed.total;
      const numAmount =
        typeof rawAmount === "number" && rawAmount > 0
          ? rawAmount
          : parseFloat(rawAmount) > 0
          ? parseFloat(rawAmount)
          : null;

      const rawDate = parsed.payment_date || parsed.date || parsed.invoice_date;
      const rawRef =
        parsed.invoice_reference || parsed.invoice_number || parsed.receipt_id || parsed.order_id;

      return {
        merchant_name: parsed.merchant_name ? String(parsed.merchant_name).trim() : null,
        amount: numAmount,
        currency: parsed.currency ? String(parsed.currency).trim().toUpperCase() : "INR",
        payment_date: normalizeDate(rawDate),
        billing_cycle: parsed.billing_cycle ? String(parsed.billing_cycle).toLowerCase().trim() : null,
        next_renewal_date: normalizeDate(parsed.next_renewal_date),
        invoice_reference: rawRef ? String(rawRef).trim() : null,
        is_subscription: Boolean(parsed.is_subscription),
        category: parsed.category ? String(parsed.category).trim() : "Other",
        confidence: typeof parsed.confidence === "number" ? Math.min(100, Math.max(10, parsed.confidence)) : 90,
        notes: parsed.notes ? String(parsed.notes).trim() : null,
      };
    }
  } catch (err) {
    const safeErr = safeErrorMessage(err);
    console.warn(`[receiptExtractionService] Gemini extraction failed (${safeErr}). Falling back to text heuristics.`);
  }

  return null;
}

/**
 * Main public extractor function:
 * Validates file, attempts Gemini extraction, falls back to PDF text parser or manual entry template.
 */
async function extractReceiptData({ buffer, mimeType, filename }) {
  // 1. Try Gemini Multimodal first (works for PDF, PNG, JPG, JPEG)
  const geminiResult = await extractWithGemini({ buffer, mimeType });
  if (geminiResult && geminiResult.merchant_name && geminiResult.amount) {
    return {
      extracted: geminiResult,
      method: "gemini_multimodal",
      confidence: geminiResult.confidence || 90,
      is_complete: true,
    };
  }

  // 2. If PDF, try PDF text parsing fallback with pdf-parse v2
  if (mimeType === "application/pdf") {
    try {
      const text = await extractPdfText(buffer);
      if (text && text.trim().length > 0) {
        const heuristicResult = extractFromTextHeuristics(text);
        if (heuristicResult && heuristicResult.merchant_name && heuristicResult.amount) {
          return {
            extracted: heuristicResult,
            method: "pdf_text_parser",
            confidence: heuristicResult.confidence || 60,
            is_complete: true,
          };
        } else if (heuristicResult && (heuristicResult.merchant_name || heuristicResult.amount)) {
          return {
            extracted: heuristicResult,
            method: "pdf_text_parser_partial",
            confidence: 35,
            is_complete: false,
          };
        }
      }
    } catch (pdfErr) {
      console.warn(`[receiptExtractionService] PDF text parser fallback failed: ${pdfErr.message}`);
    }
  }

  // 3. Honest Manual Fallback template (never invent missing dates, amounts, or merchant names)
  return {
    extracted: {
      merchant_name: null,
      amount: null,
      currency: "INR",
      payment_date: null,
      billing_cycle: null,
      next_renewal_date: null,
      invoice_reference: null,
      is_subscription: false,
      category: "Other",
      confidence: 10,
      notes: "Automatic extraction was unsuccessful. Please review and enter details manually.",
    },
    method: "manual_fallback",
    confidence: 10,
    is_complete: false,
  };
}

module.exports = {
  validateReceiptFile,
  computeFileHash,
  extractReceiptData,
  extractFromTextHeuristics,
  extractPdfText,
  normalizeDate,
  MAX_FILE_SIZE,
  ALLOWED_MIME_TYPES,
};
