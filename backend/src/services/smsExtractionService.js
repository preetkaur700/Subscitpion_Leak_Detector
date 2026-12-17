const crypto = require("crypto");
const { GoogleGenAI } = require("@google/genai");
const {
  resolveCatalogMerchant,
  getBillingProcessorName,
} = require("../config/merchantCatalog");
const { parseCalendarDate, formatCalendarDate } = require("../utils/dateUtils");

const ENUMS = {
  status: ["Successful", "Failed", "Pending", "Refunded", "Unknown"],
  transaction_type: [
    "Subscription",
    "Subscription Renewal",
    "Payment",
    "Refund",
    "Credit",
    "Reversal",
    "Other",
    "Unknown",
  ],
  transaction_direction: ["DEBIT", "CREDIT", "REFUND", "FAILED", "PENDING", "REVERSAL", "UNKNOWN"],
  billing_cycle: ["Daily", "Weekly", "Monthly", "Quarterly", "Half-Yearly", "Yearly", "Unknown"],
};

const BANK_PATTERNS = [
  { name: "HDFC Bank", pattern: /\b(?:hdfc\s*bank|hdfcbk|hdfccc|hdfc\s+a\/?c|hdfc\s+card)\b/i },
  { name: "SBI", pattern: /\b(?:state\s+bank\s+of\s+india|sbi\s*user|sbi\s*a\/?c|sbi\s*card|sbiupi|sbipsg|sbiinb|\bsbi\b)\b/i },
  { name: "ICICI Bank", pattern: /\b(?:icici\s*bank|icicib|icici\s+acct?|icici\s+a\/?c|icici\s+card|imobile)\b/i },
  { name: "Axis Bank", pattern: /\b(?:axis\s*bank|axisbk|axis\s+a\/?c|axis\s+card)\b/i },
  { name: "Kotak Mahindra Bank", pattern: /\b(?:kotak\s+mahindra\s+bank|kotak\s*bank|kotakb|kotak\s+ac|kotak\s+a\/?c|kotak\s+card)\b/i },
  { name: "PNB", pattern: /\b(?:punjab\s+national\s+bank|pnb\s*bank|pnbsms|pnb\s+a\/?c|\bpnb\b)\b/i },
  { name: "Bank of Baroda", pattern: /\b(?:bank\s+of\s+baroda|bobsms|bob\s*a\/?c|\bbob\b)\b/i },
  { name: "Yes Bank", pattern: /\b(?:yes\s*bank|yesbnk)\b/i },
  { name: "IndusInd Bank", pattern: /\b(?:indusind\s*bank|indusind)\b/i },
  { name: "IDFC First Bank", pattern: /\b(?:idfc\s*first\s*bank|idfc\s*bank|\bidfc\b)\b/i },
  { name: "Canara Bank", pattern: /\b(?:canara\s*bank|canbnk)\b/i },
  { name: "Union Bank", pattern: /\b(?:union\s*bank|uboi)\b/i },
  { name: "Federal Bank", pattern: /\b(?:federal\s*bank|fedbnk)\b/i },
  { name: "Paytm Payments Bank", pattern: /\bpaytm\s+payments?\s+bank\b/i },
];

const VPA_BANK_FALLBACK = [
  { name: "HDFC Bank", pattern: /@okhdfcbank\b|@hdfcbank\b/i },
  { name: "ICICI Bank", pattern: /@icici\b|@okicici\b/i },
  { name: "Axis Bank", pattern: /@okaxis\b|@axisbank\b/i },
  { name: "Kotak Mahindra Bank", pattern: /@kotak\b/i },
  { name: "SBI", pattern: /@oksbi\b|@sbi\b/i },
  { name: "Yes Bank", pattern: /@ybl\b/i },
];

const PAYMENT_PROCESSORS = [
  { name: "Razorpay", pattern: /\b(?:razorpay|rzp\*?|razorpayx)\b/i },
  { name: "PayPal", pattern: /\bpaypal\b/i },
  { name: "PayU", pattern: /\bpayu(?:money|biz)?\b/i },
  { name: "BillDesk", pattern: /\bbilldesk\b/i },
  { name: "Cashfree", pattern: /\bcashfree\b/i },
  { name: "Stripe", pattern: /\bstripe\b/i },
  { name: "Juspay", pattern: /\bjuspay\b/i },
];

const PROCESSOR_TOKEN_SET = new Set([
  "razorpay",
  "rzp",
  "paypal",
  "payu",
  "payumoney",
  "payubiz",
  "billdesk",
  "cashfree",
  "stripe",
  "juspay",
  "ccavenue",
  "upi",
  "imps",
  "neft",
  "rtgs",
  "autopay",
]);

const GENERIC_SMS_NOISE = new Set([
  "upi",
  "imps",
  "neft",
  "rtgs",
  "pos",
  "ecom",
  "atm",
  "ach",
  "nach",
  "ecs",
  "dr",
  "cr",
  "p2m",
  "p2a",
  "p2p",
  "txn",
  "ref",
  "refno",
  "utr",
  "rrn",
  "info",
  "vpa",
  "merchant",
  "payment",
  "transfer",
  "trf",
  "account",
  "bank",
  "india",
  "unknown",
  "na",
]);

function hashContent(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

function validateFile(file) {
  const allowed = new Set(["image/png", "image/jpeg", "image/jpg"]);
  if (!file?.buffer || file.size > 5 * 1024 * 1024 || !allowed.has((file.mimetype || "").toLowerCase())) {
    throw new Error("Please upload a valid PNG, JPG or JPEG image under 5 MB.");
  }
  const b = file.buffer;
  const valid = file.mimetype === "image/png"
    ? b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (!valid) throw new Error("Image content does not match its file type.");
}

function validateSmsTextFile(file) {
  if (!file?.buffer || file.size === 0 || file.size > 2 * 1024 * 1024) {
    throw new Error("Please upload a valid TXT or CSV SMS file under 2 MB.");
  }
  const ext = String(file.originalname || "").toLowerCase().split(".").pop();
  const mime = String(file.mimetype || "").toLowerCase();
  const allowedExt = new Set(["txt", "csv"]);
  const allowedMime = new Set(["text/plain", "text/csv", "application/csv", "application/vnd.ms-excel", ""]);
  if (!allowedExt.has(ext) || !allowedMime.has(mime)) {
    throw new Error("Only .txt and .csv SMS export files are supported.");
  }
  // Reject obvious binary files containing null bytes
  if (file.buffer.includes(0x00)) {
    throw new Error("Uploaded file does not appear to be plain SMS text.");
  }
}

/**
 * Redacts long card/account numbers (keeping only last 4 digits) and OTP codes
 * so user-submitted review SMS text avoids retaining full sensitive numbers.
 */
function redactSensitiveSmsText(raw = "") {
  return String(raw || "")
    .replace(/\b(\d{4,12})(\d{4})\b/g, (full, prefix, last4) => {
      // Keep 12-digit UTR/UPI ref numbers intact if preceded by Ref/UTR/RRN/UPI/Txn label?
      // Actually mask 16-digit PANs specifically (13-19 digits) and preserve UTR if needed,
      // or mask long digit runs preceded by Acct/Card/A/c
      return full.length >= 13 && full.length <= 19 ? `${"X".repeat(prefix.length)}${last4}` : full;
    })
    .replace(/(\b(?:a\/c|ac|acct|card|account)\s*(?:no\.?|number)?\s*[:\-]?\s*)\d{6,14}(\d{4})\b/gi, "$1XXXX$2")
    .trim()
    .slice(0, 4000);
}

function normalizeSmsText(raw = "") {
  return String(raw || "")
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/**
 * Detects OTP, promotional spam, loan/credit-card offers, and non-financial SMS.
 */
function detectNonTransactionSms(raw = "") {
  const text = normalizeSmsText(raw);
  if (!text || text.length < 8) {
    return { rejected: true, reason: "malformed_or_non_financial", message: "SMS text is too short to contain a financial transaction." };
  }

  const hasOtpCue = /\b(?:otp|one[- ]?time\s+pass(?:word|code)|verification\s+code|auth(?:entication)?\s+code|cvv|mpin|pin\s+is|do\s+not\s+share(?:\s+this)?(?:\s+otp|\s+code)?|valid\s+for\s+\d+\s+min)\b/i.test(text);
  const hasActualExecutedTxn = /\b(?:has\s+been\s+(?:debited|credited|refunded|reversed)|is\s+(?:debited|credited|refunded)|debited\s+(?:from|by|with|for)|credited\s+(?:to|with|by)|amt\s+sent|spent\s+(?:on|at)|refunded\s+to|reversed\s+to|payment\s+(?:successful|failed|declined|received))\b/i.test(text);

  if (hasOtpCue && !hasActualExecutedTxn) {
    return { rejected: true, reason: "otp_message", message: "OTP and verification code messages are not payment transactions." };
  }

  const hasPromoCue = /\b(?:pre[- ]?approved\s+loan|apply\s+now|cashback\s+up\s*to|win\s+(?:up\s*to|rs|inr|₹)|flat\s+\d+%\s+off|get\s+flat|limited\s+time\s+offer|exclusive\s+offer|congratulations|eligible\s+for|unlock\s+your|upgrade\s+your\s+credit\s+limit|claim\s+now|tap\s+here\s+to\s+avail)\b/i.test(text);
  if (hasPromoCue && !hasActualExecutedTxn) {
    return { rejected: true, reason: "promotional_sms", message: "Promotional and marketing offers are not payment transactions." };
  }

  return { rejected: false, reason: null, message: null };
}

function extractSenderInfo(text = "", explicitSender = null) {
  if (explicitSender && String(explicitSender).trim()) {
    return String(explicitSender).trim().slice(0, 120);
  }
  // Standard Indian DLT sender format e.g. "AD-HDFCBK:", "[VK-SBIINB]", "JX-AXISBK-S"
  const dltMatch = text.match(/^(?:\[)?([A-Z]{2}-[A-Z0-9]{4,10}(?:-[A-Z])?)(?:\])?\s*[:\-|\n]/);
  if (dltMatch) return dltMatch[1];

  const labeledSender = text.match(/(?:^|\n)\s*(?:from|sender)\s*[:\-]\s*([A-Za-z0-9._@-]{3,80})/i);
  if (labeledSender) return labeledSender[1].trim();

  // Trailing bank signature e.g. "-Bank of Baroda" or "-HDFC Bank"
  const tailSig = text.match(/(?:^|\s)-(HDFC\s+Bank|SBI|ICICI\s+Bank|Axis\s+Bank|Kotak\s+Bank|Bank\s+of\s+Baroda|PNB)\s*$/i);
  if (tailSig) return tailSig[1].trim();

  return null;
}

function extractBankName(text = "", senderInfo = null) {
  const combined = `${senderInfo || ""} ${text}`;
  for (const bank of BANK_PATTERNS) {
    if (bank.pattern.test(combined)) return bank.name;
  }
  // Only fall back to VPA PSP handle if no explicit debiting bank appeared AND it's not strictly recipient VPA
  const strippedToRecipient = combined.replace(/\bto\s+(?:vpa\s+)?[A-Za-z0-9._-]+@[A-Za-z0-9.-]+/gi, "");
  for (const bank of VPA_BANK_FALLBACK) {
    if (bank.pattern.test(strippedToRecipient)) return bank.name;
  }
  return null;
}

function extractAccountLast4(text = "") {
  const patterns = [
    /\b(?:a\/?c|acct?|account|card)\s*(?:no\.?|number|ending\s+(?:in|with)|ending)?\s*[:\-]?\s*(?:[xX*•.]+\s*)?(\d{4})\b/i,
    /\b(?:from|to|in|on)\s+(?:a\/?c|ac|acct|card)\s*(?:[xX*•.]+\s*)(\d{4})\b/i,
    /\b(?:ending\s+(?:in|with)|last\s+4)\s*[:\-]?\s*(\d{4})\b/i,
    /\b[xX*•]{2,8}(\d{4})\b/,
  ];
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m && m[1]) {
      const digits = m[1];
      if (!/^(?:19\d\d|20[0-4]\d)$/.test(digits)) {
        return digits;
      }
    }
  }
  return null;
}

function mapSmsCurrency(token = "") {
  const t = String(token || "").trim().toUpperCase();
  if (!t) return null;
  if (t === "₹" || t.startsWith("RS") || t === "INR") return "INR";
  if (t === "$" || t === "US$" || t === "USD") return "USD";
  if (t === "€" || t === "EUR") return "EUR";
  if (t === "£" || t === "GBP") return "GBP";
  if (t === "AUD" || t === "A$") return "AUD";
  if (t === "CAD" || t === "CA$") return "CAD";
  if (t === "SGD" || t === "S$") return "SGD";
  if (t === "AED") return "AED";
  return /^[A-Z]{3}$/.test(t) ? t : null;
}

function parseLocalizedNumber(rawNum = "") {
  let cleaned = String(rawNum || "").replace(/[^\d.,]/g, "");
  if (!cleaned) return null;
  // Indian grouping (e.g. 1,00,000.50 or 1,499.00) & comma-decimal (19,99)
  if (cleaned.includes(",") && cleaned.includes(".")) {
    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    cleaned = lastComma > lastDot ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned.replace(/,/g, "");
  } else if (cleaned.includes(",")) {
    const afterComma = cleaned.slice(cleaned.lastIndexOf(",") + 1);
    const commas = (cleaned.match(/,/g) || []).length;
    cleaned = commas === 1 && /^\d{1,2}$/.test(afterComma) ? cleaned.replace(",", ".") : cleaned.replace(/,/g, "");
  }
  const val = Number(cleaned);
  return Number.isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : null;
}

function extractSmsAmountAndCurrency(text = "") {
  // Remove balance / credit-limit suffixes so Avl Bal Rs. 25,000 is never picked as transaction amount
  const stripped = String(text || "")
    .replace(/\b(?:avl\.?\s*bal(?:ance)?|avail\.?\s*bal(?:ance)?|available\s+bal(?:ance)?|clear\s+bal(?:ance)?|ledger\s+bal(?:ance)?|updated\s+bal(?:ance)?|closing\s+bal(?:ance)?|curr(?:ent)?\s*bal(?:ance)?|bal(?:ance)?|avail(?:able)?\s+lmt|available\s+limit|credit\s+limit)\s*(?:is|[:=\-])?\s*(?:INR|Rs\.?|₹|USD|EUR|GBP|\$|€|£)?\s*[\d,]+(?:\.\d{1,2})?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const CURR = "(?:₹|Rs\\.?|INR|USD|EUR|GBP|AUD|CAD|SGD|AED|\\$|€|£)";
  const NUM = "(\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)";

  const prefixRegex = new RegExp(`(${CURR})\\s*${NUM}`, "i");
  const suffixRegex = new RegExp(`${NUM}\\s*(INR|USD|EUR|GBP|AUD|CAD|SGD|AED|₹|Rs\\.?)\\b`, "i");

  const mPrefix = stripped.match(prefixRegex);
  if (mPrefix) {
    const amount = parseLocalizedNumber(mPrefix[2]);
    const currency = mapSmsCurrency(mPrefix[1]);
    if (amount && currency) return { amount, currency };
  }

  const mSuffix = stripped.match(suffixRegex);
  if (mSuffix) {
    const amount = parseLocalizedNumber(mSuffix[1]);
    const currency = mapSmsCurrency(mSuffix[2]);
    if (amount && currency) return { amount, currency };
  }

  return { amount: null, currency: null };
}

function extractSmsDateTime(text = "") {
  const MONTH_MAP = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
    aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };

  let transaction_date = null;
  let transaction_time = null;

  // 1. YYYY-MM-DD / YYYY/MM/DD (with optional :HH:MM:SS as in HDFC card SMS)
  const ymd = text.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[:T\s](\d{1,2}:\d{2}(?::\d{2})?))?/);
  if (ymd) {
    const iso = formatCalendarDate(`${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`);
    if (iso) {
      transaction_date = iso;
      if (ymd[4]) transaction_time = normalizeTimeToken(ymd[4]);
    }
  }

  // 2. DDMonYY / DD-Mon-YY / DD Mon YYYY / DD-Mon-YYYY (e.g. 05Dec26, 10-Dec-26, 05 Dec 2026)
  if (!transaction_date) {
    const dMonY = text.match(/\b(\d{1,2})[\s\-,]?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s\-,]*(\d{2,4})\b/i);
    if (dMonY) {
      const day = Number(dMonY[1]);
      const month = MONTH_MAP[dMonY[2].toLowerCase()];
      const yearNum = dMonY[3].length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3]);
      if (month && day >= 1 && day <= 31) {
        const candidate = `${yearNum}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const parsed = parseCalendarDate(candidate);
        if (parsed) transaction_date = parsed.iso;
      }
    }
  }

  // 3. Mon DD, YYYY / Mon DD YY (e.g. Dec 05, 2026)
  if (!transaction_date) {
    const monDY = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{2,4})\b/i);
    if (monDY) {
      const month = MONTH_MAP[monDY[1].toLowerCase()];
      const day = Number(monDY[2]);
      const yearNum = monDY[3].length === 2 ? 2000 + Number(monDY[3]) : Number(monDY[3]);
      if (month) {
        const parsed = parseCalendarDate(`${yearNum}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
        if (parsed) transaction_date = parsed.iso;
      }
    }
  }

  // 4. Numeric DD/MM/YYYY, DD-MM-YY, DD.MM.YY (Indian bank SMS overwhelmingly uses DD/MM/YY or DD-MM-YY)
  if (!transaction_date) {
    const numDate = text.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
    if (numDate) {
      const first = Number(numDate[1]);
      const second = Number(numDate[2]);
      const yearNum = numDate[3].length === 2 ? 2000 + Number(numDate[3]) : Number(numDate[3]);
      let day = first;
      let month = second;
      if (second > 12 && first <= 12) {
        month = first;
        day = second;
      }
      const parsed = parseCalendarDate(`${yearNum}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
      if (parsed) transaction_date = parsed.iso;
    }
  }

  // Extract standalone time if not already captured
  if (!transaction_time) {
    const timeMatch = text.match(/\b(?:at\s+|on\s+[\d\/\-]+\s+)?(\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?)(?:\s*IST)?\b/i);
    if (timeMatch && timeMatch[1]) {
      transaction_time = normalizeTimeToken(timeMatch[1]);
    }
  }

  return { transaction_date, transaction_time };
}

function normalizeTimeToken(raw = "") {
  const m = String(raw || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3] || 0);
  const ampm = m[4] ? m[4].toUpperCase() : null;
  if (ampm === "PM" && hh < 12) hh += 12;
  if (ampm === "AM" && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function extractReferenceAndUpi(text = "") {
  let transaction_id = null;
  let upi_id = null;

  const upiMatch = text.match(/\b([a-zA-Z0-9._-]{2,64}@(?:ok(?:axis|hdfcbank|icici|sbi)|ybl|ibl|axl|paytm|icici|sbi|hdfcbank|upi|axisbank|kotak|fbl|indus|airtel|jio|waaxis|wahdfcbank|waicici|wasbi|ptyes|ptaxis|pthdfc|ptsbi|apl|rapl|yapl))\b/i)
    || text.match(/\bVPA\s+([a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32})\b/i);
  if (upiMatch && upiMatch[1]) {
    upi_id = upiMatch[1].toLowerCase();
  }

  const refPatterns = [
    /\b(?:UPI\s*Ref(?:\s*No\.?)?|UPI\s*[:\-]|UTR(?:\s*No\.?)?|RRN|Txn\s*(?:ID|Ref(?:\s*No\.?)?|No\.?)|Transaction\s*(?:ID|Ref(?:erence)?|No\.?)|Ref(?:\s*No\.?|\s*ID)?|Order\s*(?:ID|No\.?))\s*[:=\-#.]?\s*(?=[A-Za-z0-9]*\d)([A-Za-z0-9]{6,40})\b/i,
    /\b(?:UPI\s+)?(?:txn|transaction)\s+(?=[A-Za-z0-9]*\d)([A-Za-z0-9]{6,40})\b/i,
    /\b(?:UPI|IMPS|NEFT)\/(?:DR|CR|P2M|P2A|P2P)?\/?(\d{8,20})\b/i,
  ];

  for (const pat of refPatterns) {
    const m = text.match(pat);
    if (m && m[1]) {
      const candidate = m[1].trim();
      if (!/^(?:is|for|on|to|from|via|at|the|not|you|and)$/i.test(candidate)) {
        transaction_id = candidate;
        break;
      }
    }
  }

  return { transaction_id, upi_id };
}

function classifySmsTransaction(text = "") {
  const lower = text.toLowerCase();

  const hasReversal = /\b(?:reversed|reversal|auto[- ]?reversed|chargeback|reversed\s+back|rev\/upi)\b/i.test(lower);
  const hasRefund = /\b(?:refund(?:ed)?|refund\s+of|cashback\s+credited|money\s+refunded)\b/i.test(lower);
  const hasFailed = /\b(?:failed|declined|unsuccessful|could\s+not\s+be\s+processed|txn\s+fail|payment\s+fail|insufficient\s+(?:balance|funds)|timed\s+out|rejected)\b/i.test(lower);
  const hasPreDebitPending = /\b(?:will\s+be\s+(?:debited|charged)|scheduled\s+to\s+be\s+debited|upcoming\s+(?:auto[- ]?debit|debit|mandate)|due\s+for\s+(?:debit|payment)|is\s+pending|pending\s+confirmation|under\s+process(?:ing)?|awaiting\s+confirmation|initiated\b(?!.*\b(?:credited|debited|successfully)\b))\b/i.test(lower);
  const hasCredit = /\b(?:has\s+been\s+credited|is\s+credited|credited\s+(?:to|with|by)|deposited\s+(?:to|in)|amount\s+received|received\s+(?:rs|inr|₹)|money\s+received)\b/i.test(lower);
  const hasDebit = /\b(?:has\s+been\s+debited|is\s+debited|debited\s+(?:from|by|with|for)|amt\s+sent|spent\s+(?:on|at|rs|inr)|paid\s+(?:to|via|for|rs|inr)|payment\s+of|charged\s+(?:to|on|at)|withdrawn|sent\s+(?:rs|inr|₹)|transaction\s+of)\b/i.test(lower);

  const hasMandateOrRecurring = /\b(?:auto[- ]?pay|autopay|e[- ]?mandate|mandate|standing\s+instruction|\bsi\b|recurring\s+(?:payment|debit|charge)|subscription\s+renew(?:al|ed)|renew(?:al|ed)\s+subscription)\b/i.test(lower);

  let transaction_direction = "UNKNOWN";
  let status = "Unknown";
  let transaction_type = "Unknown";
  const evidence = [];

  if (hasReversal) {
    transaction_direction = "REVERSAL";
    status = "Refunded";
    transaction_type = "Reversal";
    evidence.push("Detected reversal/chargeback wording in SMS.");
  } else if (hasRefund) {
    transaction_direction = "REFUND";
    status = "Refunded";
    transaction_type = "Refund";
    evidence.push("Detected refund phrasing in SMS.");
  } else if (hasFailed) {
    transaction_direction = "FAILED";
    status = "Failed";
    transaction_type = hasMandateOrRecurring ? "Subscription" : "Payment";
    evidence.push("Detected failed/declined transaction wording in SMS.");
  } else if (hasPreDebitPending) {
    transaction_direction = "PENDING";
    status = "Pending";
    transaction_type = hasMandateOrRecurring ? "Subscription" : "Payment";
    evidence.push("Detected pending or scheduled pre-debit wording (not yet debited).");
  } else if (hasCredit && !hasDebit) {
    transaction_direction = "CREDIT";
    status = "Successful";
    transaction_type = "Credit";
    evidence.push("Detected incoming credit/deposit phrasing.");
  } else if (hasCredit && hasDebit) {
    // e.g. "ICICI Bank Acct XX2345 debited for INR 199.00 on 10-Dec-26; GOOGLE PLAY credited."
    // The account was debited and merchant was credited -> this is a DEBIT!
    if (/\b(?:acct?|a\/?c|account|card)\b[^\n.;]{0,30}\bdebited\b/i.test(lower) || /\bdebited\b[^\n.;]{0,40};\s*[^;]{2,40}\bcredited\b/i.test(lower)) {
      transaction_direction = "DEBIT";
      status = "Successful";
      transaction_type = hasMandateOrRecurring ? "Subscription Renewal" : "Payment";
      evidence.push("Account debited to credit merchant (outgoing debit).");
    } else {
      transaction_direction = "UNKNOWN";
      status = "Unknown";
      evidence.push("Conflicting debit/credit cues require manual review.");
    }
  } else if (hasDebit) {
    transaction_direction = "DEBIT";
    status = "Successful";
    transaction_type = hasMandateOrRecurring ? "Subscription Renewal" : "Payment";
    evidence.push(
      hasMandateOrRecurring
        ? "Debit paired with explicit AutoPay/e-mandate/subscription renewal keywords."
        : "Standard bank/UPI debit detected (no recurring or mandate evidence found)."
    );
  } else {
    evidence.push("Transaction direction (debit/credit/refund) could not be confirmed deterministically.");
  }

  // Extract explicit billing cycle ONLY when mentioned in SMS text
  let billing_cycle = "Unknown";
  if (/\b(yearly|annual(?:ly)?|per\s+year|12\s+months?)\b/i.test(lower)) billing_cycle = "Yearly";
  else if (/\b(half[- ]?yearly|semi[- ]?annual|6\s+months?)\b/i.test(lower)) billing_cycle = "Half-Yearly";
  else if (/\b(quarterly|3\s+months?)\b/i.test(lower)) billing_cycle = "Quarterly";
  else if (/\b(monthly|per\s+month|every\s+month)\b/i.test(lower)) billing_cycle = "Monthly";
  else if (/\b(weekly|per\s+week)\b/i.test(lower)) billing_cycle = "Weekly";
  else if (/\b(daily|per\s+day)\b/i.test(lower)) billing_cycle = "Daily";

  return {
    transaction_direction,
    status,
    transaction_type,
    billing_cycle,
    has_mandate_signal: hasMandateOrRecurring,
    evidence,
  };
}

function cleanMerchantSnippet(raw = "") {
  let cleaned = String(raw || "")
    .replace(/[\r\n]+.*$/s, "")
    .replace(/\b(?:on|via|through|ref(?:\s*no)?|utr|rrn|txn|avl\s*bal|not\s+you|clear\s+bal|if\s+not)\b.*$/i, "")
    .replace(/\b(?:private\s+limited|pvt\.?\s*ltd\.?|llp|ltd\.?|inc\.?|llc)\b/gi, "")
    .replace(/^[*.\-:\s/]+|[*.\-:\s/]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || cleaned.length < 2) return null;
  const words = cleaned.split(/\s+/).filter((w) => !GENERIC_SMS_NOISE.has(w.toLowerCase()));
  cleaned = words.join(" ").trim();
  if (!cleaned || cleaned.length < 2) return null;
  if (/^\d+$/.test(cleaned)) return null;
  return cleaned.slice(0, 80);
}

function unwrapProcessorDescriptor(descriptor = "", fullText = "") {
  // Pattern: "RAZORPAY*NETFLIX", "RZP*OPENAI", "PAYPAL *CANVA", "PAYU*SPOTIFY", "GOOGLE*PLAY"
  const starMatch = descriptor.match(/^(razorpay|rzp|paypal|payu|billdesk|cashfree|stripe|juspay)\s*[*\/\-]\s*(.+)$/i)
    || fullText.match(/\b(razorpay|rzp|paypal|payu|billdesk|cashfree|stripe|juspay)\s*[*\/\-]\s*([A-Za-z0-9][A-Za-z0-9 &.+_-]{1,40})/i);
  if (starMatch && starMatch[2]) {
    const rawProc = starMatch[1].toLowerCase();
    const procNameMap = {
      rzp: "Razorpay",
      razorpay: "Razorpay",
      paypal: "PayPal",
      payu: "PayU",
      billdesk: "BillDesk",
      cashfree: "Cashfree",
      stripe: "Stripe",
      juspay: "Juspay",
    };
    const processor = procNameMap[rawProc] || rawProc;
    const underlying = cleanMerchantSnippet(starMatch[2]);
    return { processor, underlying };
  }
  return { processor: null, underlying: null };
}

function extractRawMerchantCandidate(text = "") {
  // Priority A: Explicit processor*merchant inside full text ("RAZORPAY*NETFLIX", "PAYPAL *CHATGPT")
  const procStar = unwrapProcessorDescriptor("", text);
  if (procStar.underlying) {
    return { candidate: procStar.underlying, billing_processor: procStar.processor };
  }

  let detectedProcessor = null;
  for (const p of PAYMENT_PROCESSORS) {
    if (p.pattern.test(text)) {
      detectedProcessor = p.name;
      break;
    }
  }

  // Priority B: UPI slash/hyphen paths: UPI/DR/123456789/NETFLIX INDIA/HDFC or UPI/63449988/CHATGPT
  const upiPathMatches = [
    text.match(/\bUPI\/(?:DR|CR|P2M|P2A|P2P)\/\d{6,20}\/([A-Za-z0-9* &._-]{2,55}?)(?:\/|\s|$)/i),
    text.match(/\bUPI\/\d{6,20}\/([A-Za-z0-9* &._@-]{2,55}?)(?:\/|\s+(?:on|ref|avl|$))/i),
    text.match(/\bInfo\s*[:\-]\s*(?:REV\/)?UPI\/\d{6,20}\/([A-Za-z0-9* &._-]{2,55}?)(?:\/|\.|;|\n|$)/i),
    text.match(/\bUPI[-/]([A-Za-z][A-Za-z0-9* &._-]{2,45}?)[-/][a-zA-Z0-9._-]+@[a-zA-Z0-9]+/i),
  ];
  for (const m of upiPathMatches) {
    if (m && m[1]) {
      const unwrapped = unwrapProcessorDescriptor(m[1], text);
      if (unwrapped.underlying) {
        return { candidate: unwrapped.underlying, billing_processor: unwrapped.processor || detectedProcessor };
      }
      const cleaned = cleanMerchantSnippet(m[1].includes("@") ? m[1].split("@")[0] : m[1]);
      if (cleaned && !PROCESSOR_TOKEN_SET.has(cleaned.toLowerCase())) {
        return { candidate: cleaned, billing_processor: detectedProcessor };
      }
    }
  }

  // Priority C: ICICI-style "; GOOGLE PLAY credited."
  const creditedMerchant = text.match(/;\s*([A-Za-z0-9* &._-]{2,55}?)\s+credited\b/i);
  if (creditedMerchant && creditedMerchant[1]) {
    const cleaned = cleanMerchantSnippet(creditedMerchant[1]);
    if (cleaned && !PROCESSOR_TOKEN_SET.has(cleaned.toLowerCase())) {
      return { candidate: cleaned, billing_processor: detectedProcessor };
    }
  }

  // Priority D: "trf to X", "paid to X", "Amt Sent ... To X", "at X", "towards X", "from VPA x@..."
  const phrasePatterns = [
    /\b(?:trf\s+to|transfer\s+to|paid\s+to|sent\s+to)\s+(?:vpa\s+)?([A-Za-z0-9* &._@-]{2,60}?)(?=\s+(?:on|via|ref|utr|if|for|failed|not\s+you)\b|\s*[.;\n]|$)/i,
    /\bto\s+(?:vpa\s+)?([A-Za-z0-9* &._@-]{2,60}?)(?=\s+(?:on|via|ref|utr|from|is|not\s+you)\b|\s*[.;\n]|$)/i,
    /\bat\s+([A-Za-z0-9* &._-]{2,55}?)(?=\s+(?:on|via|ref|is|failed|declined|pending|not\s+you|\(\s*ref)\b|\s*[.;\n]|$)/i,
    /\bfor\s+(?:auto[- ]?pay\s+mandate\s+(?:of|to|for)\s+)?([A-Za-z0-9* &._-]{2,55}?)(?=\s+(?:autopay|mandate|subscription|on|ref|\()\b|\s*[.;\n]|$)/i,
    /\btowards\s+([A-Za-z0-9* &._-]{2,55}?)(?=\s+(?:on|via|ref|subscription|payment)\b|\s*[.;\n]|$)/i,
  ];
  for (const pat of phrasePatterns) {
    const m = text.match(pat);
    if (m && m[1]) {
      let rawPart = m[1].trim();
      if (/^[a-z0-9._-]+@[a-z0-9.-]+$/i.test(rawPart)) {
        rawPart = rawPart.split("@")[0].replace(/[._-]+/g, " ");
      }
      const unwrapped = unwrapProcessorDescriptor(rawPart, text);
      if (unwrapped.underlying) {
        return { candidate: unwrapped.underlying, billing_processor: unwrapped.processor || detectedProcessor };
      }
      const cleaned = cleanMerchantSnippet(rawPart);
      if (cleaned && !PROCESSOR_TOKEN_SET.has(cleaned.toLowerCase()) && !/\b(?:a\/?c|account|card|bank|kotak|hdfc|icici|sbi|axis|pnb|upi)\b/i.test(cleaned)) {
        return { candidate: cleaned, billing_processor: detectedProcessor };
      }
    }
  }

  // Priority E: VPA handle fallback (e.g. netflix@icici -> netflix)
  const { upi_id } = extractReferenceAndUpi(text);
  if (upi_id) {
    const vpaLocal = upi_id.split("@")[0].replace(/[._-]+/g, " ").trim();
    const cleanedVpa = cleanMerchantSnippet(vpaLocal);
    if (cleanedVpa && !PROCESSOR_TOKEN_SET.has(cleanedVpa.toLowerCase()) && cleanedVpa.length >= 3 && !/^\d+$/.test(cleanedVpa)) {
      return { candidate: cleanedVpa, billing_processor: detectedProcessor };
    }
  }

  return { candidate: null, billing_processor: detectedProcessor };
}

function resolveSmsMerchant(text = "", explicitSender = null) {
  const { candidate, billing_processor } = extractRawMerchantCandidate(text);
  const catalogMatch = resolveCatalogMerchant(
    { from: explicitSender || "", subject: candidate || "", body: text, text },
    candidate
  );

  // If catalog matched strictly because a payment processor word appeared without merchant evidence, discard processor name
  if (catalogMatch?.serviceName && PROCESSOR_TOKEN_SET.has(catalogMatch.serviceName.toLowerCase())) {
    return {
      merchant_name: null,
      billing_processor: billing_processor || catalogMatch.serviceName,
      merchant_category: null,
      uncertain: true,
    };
  }

  if (catalogMatch?.serviceName) {
    return {
      merchant_name: catalogMatch.serviceName,
      billing_processor: billing_processor || catalogMatch.billingProcessor || null,
      merchant_category: catalogMatch.merchantCategory || null,
      uncertain: false,
    };
  }

  if (candidate && !PROCESSOR_TOKEN_SET.has(candidate.toLowerCase())) {
    // Format unknown merchant descriptor neatly in Title Case
    const formatted = candidate
      .split(/\s+/)
      .map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
      .join(" ");
    return {
      merchant_name: formatted,
      billing_processor,
      merchant_category: "Other",
      uncertain: formatted.length < 3,
    };
  }

  return {
    merchant_name: null,
    billing_processor,
    merchant_category: null,
    uncertain: true,
  };
}

/**
 * Deterministic-first SMS parser covering Indian bank, UPI, card & gateway alerts.
 */
function parseSmsDeterministically(rawText = "", options = {}) {
  const text = normalizeSmsText(rawText);
  const nonTxn = detectNonTransactionSms(text);
  if (nonTxn.rejected) {
    return {
      is_rejected: true,
      rejection_reason: nonTxn.reason,
      rejection_message: nonTxn.message,
      merchant_name: null,
      amount: null,
      currency: null,
      transaction_date: null,
      transaction_time: null,
      transaction_id: null,
      status: "Unknown",
      transaction_type: "Unknown",
      transaction_direction: "UNKNOWN",
      billing_cycle: "Unknown",
      bank_name: null,
      account_last4: null,
      upi_id: null,
      billing_processor: null,
      payment_method: null,
      sender_info: extractSenderInfo(text, options.sender_info),
      confidence: 0,
      parsing_method: "deterministic",
      needs_review: true,
      uncertain_fields: ["merchant_name", "amount", "transaction_date", "transaction_direction"],
      evidence: [nonTxn.message],
      original_sms: redactSensitiveSmsText(text),
    };
  }

  const sender_info = extractSenderInfo(text, options.sender_info);
  const bank_name = extractBankName(text, sender_info);
  const account_last4 = extractAccountLast4(text);
  const { amount, currency } = extractSmsAmountAndCurrency(text);
  const { transaction_date, transaction_time } = extractSmsDateTime(text);
  const { transaction_id, upi_id } = extractReferenceAndUpi(text);
  const cls = classifySmsTransaction(text);
  const merchantRes = resolveSmsMerchant(text, sender_info);

  let payment_method = null;
  if (/\bupi\b/i.test(text) || upi_id) {
    payment_method = bank_name ? `UPI (${bank_name})` : "UPI";
  } else if (/\bcredit\s+card\b/i.test(text)) {
    payment_method = account_last4 ? `Credit Card •••• ${account_last4}` : "Credit Card";
  } else if (/\bdebit\s+card\b/i.test(text)) {
    payment_method = account_last4 ? `Debit Card •••• ${account_last4}` : "Debit Card";
  } else if (/\bcard\b/i.test(text) && account_last4) {
    payment_method = `Card •••• ${account_last4}`;
  } else if (/\b(imps|neft|rtgs)\b/i.test(text)) {
    payment_method = text.match(/\b(IMPS|NEFT|RTGS)\b/i)[1].toUpperCase();
  } else if (account_last4) {
    payment_method = bank_name ? `${bank_name} •••• ${account_last4}` : `A/c •••• ${account_last4}`;
  } else if (merchantRes.billing_processor) {
    payment_method = merchantRes.billing_processor;
  }

  const uncertain_fields = [];
  if (!merchantRes.merchant_name || merchantRes.uncertain) uncertain_fields.push("merchant_name");
  if (!amount) uncertain_fields.push("amount");
  if (!transaction_date) uncertain_fields.push("transaction_date");
  if (cls.transaction_direction === "UNKNOWN" || cls.status === "Unknown") {
    uncertain_fields.push("transaction_direction");
  }

  let confidence = 0;
  if (amount) confidence += 25;
  if (currency) confidence += 10;
  if (merchantRes.merchant_name && !merchantRes.uncertain) confidence += 25;
  if (cls.transaction_direction !== "UNKNOWN") confidence += 15;
  if (transaction_date) confidence += 10;
  if (transaction_id || bank_name || account_last4) confidence += 15;
  confidence = Math.max(0, Math.min(98, confidence));

  const evidence = [...cls.evidence];
  if (bank_name) evidence.push(`Bank detected: ${bank_name}${account_last4 ? ` (•••${account_last4})` : ""}.`);
  if (merchantRes.billing_processor && !merchantRes.merchant_name) {
    evidence.push(`Payment processor "${merchantRes.billing_processor}" detected without explicit merchant name.`);
    uncertain_fields.push("merchant_name");
  } else if (merchantRes.billing_processor && merchantRes.merchant_name) {
    evidence.push(`Unwrapped merchant "${merchantRes.merchant_name}" from processor "${merchantRes.billing_processor}".`);
  }
  if (!transaction_date) {
    evidence.push("No transaction date found in SMS — verify date manually.");
  }

  const dedupedUncertain = [...new Set(uncertain_fields)];
  const needs_review = dedupedUncertain.length > 0 || confidence < 70 || cls.status === "Unknown";

  return {
    is_rejected: false,
    rejection_reason: null,
    merchant_name: merchantRes.merchant_name,
    amount,
    currency: currency || (amount ? "INR" : null),
    transaction_date,
    transaction_time,
    transaction_id,
    status: needs_review && cls.status === "Successful" && (!merchantRes.merchant_name || !amount) ? "Unknown" : cls.status,
    transaction_type: cls.transaction_type,
    transaction_direction: cls.transaction_direction,
    billing_cycle: cls.billing_cycle,
    subscription_start_date: null,
    next_renewal_date: null,
    payment_method,
    bank_name,
    account_last4,
    upi_id,
    billing_processor: merchantRes.billing_processor,
    category: merchantRes.merchant_category || null,
    sender_info,
    confidence,
    parsing_method: "deterministic",
    needs_review,
    uncertain_fields: dedupedUncertain,
    has_mandate_signal: cls.has_mandate_signal,
    evidence: evidence.slice(0, 6),
    original_sms: redactSensitiveSmsText(text),
  };
}

function normalizeExtraction(raw, fallbackDet = null) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid extraction response");
  const textVal = (v, max = 255) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const num = Number(raw.amount);
  const amount = raw.amount == null || raw.amount === "" || !Number.isFinite(num) || num <= 0 ? null : Math.round(num * 100) / 100;
  const date = (v) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const parsed = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v ? v : null;
  };
  const enumVal = (key) => (ENUMS[key].includes(raw[key]) ? raw[key] : ENUMS[key][ENUMS[key].length - 1]);

  const merchant = textVal(raw.merchant_name) || fallbackDet?.merchant_name || null;
  const finalAmount = amount || fallbackDet?.amount || null;
  const finalDate = date(raw.transaction_date) || fallbackDet?.transaction_date || null;
  const direction = ENUMS.transaction_direction.includes(raw.transaction_direction)
    ? raw.transaction_direction
    : (fallbackDet?.transaction_direction || "UNKNOWN");

  const uncertain = [];
  if (!merchant) uncertain.push("merchant_name");
  if (!finalAmount) uncertain.push("amount");
  if (!finalDate) uncertain.push("transaction_date");
  if (direction === "UNKNOWN") uncertain.push("transaction_direction");

  return {
    is_rejected: Boolean(raw.is_rejected),
    rejection_reason: raw.rejection_reason || null,
    merchant_name: merchant,
    amount: finalAmount,
    currency: (/^[A-Za-z]{3}$/.test(raw.currency || "") ? raw.currency.toUpperCase() : null) || fallbackDet?.currency || null,
    transaction_date: finalDate,
    transaction_time: textVal(raw.transaction_time, 16) || fallbackDet?.transaction_time || null,
    transaction_id: textVal(raw.transaction_id, 120) || fallbackDet?.transaction_id || null,
    status: enumVal("status"),
    transaction_type: enumVal("transaction_type"),
    transaction_direction: direction,
    billing_cycle: enumVal("billing_cycle"),
    subscription_start_date: date(raw.subscription_start_date),
    next_renewal_date: date(raw.next_renewal_date),
    payment_method: textVal(raw.payment_method, 100) || fallbackDet?.payment_method || null,
    bank_name: textVal(raw.bank_name, 120) || fallbackDet?.bank_name || null,
    account_last4: textVal(raw.account_last4, 8) || fallbackDet?.account_last4 || null,
    upi_id: textVal(raw.upi_id, 120) || fallbackDet?.upi_id || null,
    billing_processor: textVal(raw.billing_processor, 80) || fallbackDet?.billing_processor || null,
    category: textVal(raw.category, 80) || fallbackDet?.category || null,
    sender_info: textVal(raw.sender_info, 255) || fallbackDet?.sender_info || null,
    confidence: Number.isFinite(Number(raw.confidence)) ? Math.max(0, Math.min(100, Math.round(Number(raw.confidence)))) : (fallbackDet?.confidence || 0),
    parsing_method: fallbackDet ? "hybrid_ai" : "ai_vision",
    needs_review: uncertain.length > 0 || enumVal("status") === "Unknown",
    uncertain_fields: uncertain,
    has_mandate_signal: Boolean(fallbackDet?.has_mandate_signal),
    evidence: Array.isArray(raw.evidence)
      ? raw.evidence.filter((x) => typeof x === "string").slice(0, 6).map((x) => x.slice(0, 180))
      : (fallbackDet?.evidence || []),
    original_sms: fallbackDet?.original_sms || null,
  };
}

async function extractSms({ text, file, sender_info = null }) {
  // 1. Text SMS -> deterministic parser first!
  if (!file && text) {
    const det = parseSmsDeterministically(text, { sender_info });
    if (det.is_rejected) {
      const err = new Error(det.rejection_message || "We couldn't identify payment information in this message.");
      err.code = det.rejection_reason;
      throw err;
    }

    // If deterministic parser extracted reliable amount & direction (and either merchant or clear bank metadata),
    // return deterministically without requiring external AI API calls.
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    const needsAiEnrichment = Boolean(apiKey) && (!det.amount || (!det.merchant_name && !det.billing_processor) || det.transaction_direction === "UNKNOWN");
    if (!needsAiEnrichment) {
      return det;
    }

    try {
      const ai = new GoogleGenAI({ apiKey });
      const prompt = `Extract transaction details from this user-submitted SMS. Return JSON only with keys: merchant_name (string|null), amount (positive number|null), currency (ISO 4217 3-letter|null), transaction_date (YYYY-MM-DD|null), transaction_id (string|null), status (Successful|Failed|Pending|Refunded|Unknown), transaction_type (Subscription|Subscription Renewal|Payment|Refund|Credit|Reversal|Other|Unknown), transaction_direction (DEBIT|CREDIT|REFUND|FAILED|PENDING|REVERSAL|UNKNOWN), billing_cycle (Daily|Weekly|Monthly|Quarterly|Half-Yearly|Yearly|Unknown), bank_name (string|null), account_last4 (string|null), upi_id (string|null), payment_method (string|null), sender_info (string|null), confidence (0-100), evidence (string array). Do not infer or invent missing fields. Unknown and missing values must remain null/Unknown. SMS text: ${text}`;
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { responseMimeType: "application/json", temperature: 0.1 },
      });
      const parsed = JSON.parse(String(response.text || "").replace(/^```json\s*/i, "").replace(/\s*```$/, "").trim());
      return normalizeExtraction(parsed, det);
    } catch {
      return det;
    }
  }

  // 2. Screenshot upload -> Vision OCR via Gemini
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) throw new Error("SMS screenshot analysis requires GEMINI_API_KEY, or paste SMS text directly.");
  const prompt = `Extract transaction details from this user-submitted SMS screenshot. Return JSON only with keys: merchant_name (string|null), amount (positive number|null), currency (ISO 4217 3-letter|null), transaction_date (YYYY-MM-DD|null), transaction_id (string|null), status (Successful|Failed|Pending|Refunded|Unknown), transaction_type (Subscription|Subscription Renewal|Payment|Refund|Credit|Reversal|Other|Unknown), transaction_direction (DEBIT|CREDIT|REFUND|FAILED|PENDING|REVERSAL|UNKNOWN), billing_cycle (Daily|Weekly|Monthly|Quarterly|Half-Yearly|Yearly|Unknown), bank_name (string|null), account_last4 (string|null), upi_id (string|null), subscription_start_date (YYYY-MM-DD|null), next_renewal_date (YYYY-MM-DD|null only if explicit), payment_method (string|null), sender_info (string|null), confidence (0-100), evidence (string array). Do not infer missing information. Never classify OTP/promotional messages as payments. Unknown and missing values must remain unknown/null.`;
  const parts = [];
  if (file) {
    parts.push({
      inlineData: {
        mimeType: file.mimetype === "image/jpg" ? "image/jpeg" : file.mimetype,
        data: file.buffer.toString("base64"),
      },
    });
  }
  parts.push({ text: prompt });
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    contents: [{ role: "user", parts }],
    config: { responseMimeType: "application/json", temperature: 0.1 },
  });
  let result;
  try {
    result = JSON.parse(String(response.text || "").replace(/^```json\s*/i, "").replace(/\s*```$/, "").trim());
  } catch {
    throw new Error("We couldn't identify payment information in this screenshot.");
  }
  return normalizeExtraction(result, null);
}

/**
 * Splits multi-SMS text blocks or CSV rows into individual candidate SMS strings.
 */
function splitSmsBatchText(rawContent = "") {
  const normalized = String(rawContent || "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  // Blank-line separated SMS messages OR explicit "=== / ---" separators
  if (/\n\s*\n|\n-{3,}\n/.test(normalized)) {
    return normalized
      .split(/\n\s*\n+|\n-{3,}\n/)
      .map((chunk) => chunk.trim())
      .filter(Boolean);
  }

  // Line-by-line (e.g., CSV or one-SMS-per-line exports), skipping optional CSV header line
  const lines = normalized.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1 && /^(?:sender|from|date|body|message|sms)[,;|\t]/i.test(lines[0])) {
    return lines.slice(1);
  }
  return lines;
}

module.exports = {
  ENUMS,
  extractSms,
  parseSmsDeterministically,
  detectNonTransactionSms,
  splitSmsBatchText,
  redactSensitiveSmsText,
  validateFile,
  validateSmsTextFile,
  hashContent,
};
