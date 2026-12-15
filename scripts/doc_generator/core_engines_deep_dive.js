// scripts/doc_generator/core_engines_deep_dive.js

module.exports = `
---

# CHAPTER 11: ENTERPRISE AUTHENTICATION & AUTHORIZATION ENGINE

SubSense AI enforces a state-of-the-art authentication and session architecture designed according to OWASP Application Security Verification Standard (ASVS) Level 2.

### 1. Dual-Token Architecture (Access JWT + HttpOnly Refresh Cookie)
- **Short-Lived Access Token (JWT):**
  - Generated using \`jsonwebtoken\` and signed with \`JWT_SECRET\` (enforced &gt;= 32 characters in production).
  - Contains claims: \`{ id: user.id, email: user.email, sid: session.id, iat, exp }\`.
  - Sent in the \`Authorization: Bearer <token>\` header for API calls.
  - Short lifetime (15 minutes in strict environments, 7 days default) prevents prolonged unauthorized access if intercepted in transit.
- **Long-Lived Refresh Token in HttpOnly Cookie:**
  - Token value: \`<session_id>.<random_64_hex_secret>\`.
  - Stored inside an **HttpOnly, SameSite=Lax, Secure** cookie named \`subsense_refresh\`.
  - Because it is marked \`HttpOnly\`, malicious JavaScript (XSS attacks) cannot read or exfiltrate the refresh token.

### 2. Session Management & Replay Attack Defense (\`sessionHelper.js\`)
When a user signs in, \`createSession()\` performs the following:
1. Generates a cryptographically random UUID v4 (\`sid\`).
2. Generates a random 32-byte secret token.
3. Computes the SHA-256 hash of the secret token.
4. Inserts the record into the \`sessions\` table with client IP, User-Agent, \`last_used_at\`, and \`expires_at\`.
5. Attaches the \`subsense_refresh\` cookie to the HTTP response.

**Token Rotation & Replay Attack Invalidation:**
During \`POST /api/auth/refresh\`:
1. The server reads \`subsense_refresh\`, splits it into \`session_id\` and \`token\`.
2. Hashes \`token\` with SHA-256 and compares it against the stored \`refresh_token_hash\`.
3. **If the hash does NOT match:** An attacker may have replayed an old, already-used refresh token! The system immediately triggers **Breach Containment**: it marks the session as revoked (\`revoked_at = NOW()\`) and returns \`401 Unauthorized\`.
4. **If valid:** It rotates the secret, updates the hash in MySQL, extends session validity, and returns a new Access Token.

### 3. Password Security & Timing Attack Mitigation
- **Hashing Algorithm:** Uses \`bcryptjs\` with a cost factor of **12 salt rounds** (computationally expensive enough to thwart GPU-based offline dictionary attacks while completing in &lt;200ms on server CPUs).
- **Timing Attack Neutralization:**
  In traditional applications, if an email is not found, the server immediately returns \`401 User Not Found\`, completing in ~2ms. If the email exists, \`bcrypt.compare()\` takes ~150ms. Attackers measure this time differential to enumerate valid registered emails.
  SubSense AI neutralizes this: if the user does NOT exist (or is a Google-only account without a password), it executes \`await bcrypt.compare(password, DUMMY_HASH)\` against a pre-computed dummy hash. Every request takes an identical amount of time regardless of whether the email exists.
- **Brute-Force Lockout:**
  The server tracks \`failed_login_attempts\`. After 5 consecutive invalid passwords, the account is locked for 15 minutes (\`locked_until = NOW() + 15m\`).

### 4. Google OAuth 2.0 State Security & Anti-Takeover Controls
- **State Token (\`oauthStateManager.js\`):**
  When Google login or Gmail connect begins, the server creates a signed JWT state token containing an attempt ID (\`sid\`), a 16-byte random \`nonce\`, and a correlation ID (\`cid\`).
  The \`nonce\` is placed in a matching \`subsense_oauth_<sid>\` HttpOnly cookie. Upon Google callback, \`crypto.timingSafeEqual\` asserts that the cookie nonce matches the JWT nonce.
- **In-Memory Nonce Cache:**
  To prevent state replay attacks within the 10-minute validity window, consumed nonces are recorded in an in-memory Map and rejected if submitted twice.
- **Account Takeover Prevention (Requirement 9):**
  If a user attempts "Continue with Google" using an email that already exists with a local password, SubSense AI **strictly blocks automatic linking** and redirects to \`/login?error=account_exists_with_password\`. This prevents malicious actors who compromise third-party OAuth providers from taking over pre-existing password accounts.

---

# CHAPTER 12: GMAIL INTEGRATION & REAL-TIME INGESTION PIPELINE

SubSense AI interfaces with Google's email infrastructure using a least-privilege, read-only security posture.

### 1. Permissioned Scope & Zero-Knowledge Encryption
- **Scope:** Requests solely \`https://www.googleapis.com/auth/gmail.readonly\`. The application has zero permission to send emails, delete messages, or modify drafts.
- **Token Encryption (\`encryption.js\`):**
  Google refresh tokens are never stored as plaintext in MySQL. They are encrypted using **AES-256-CBC**:
  \`\`\`
  Token Plaintext  -->  AES-256-CBC(Key: 32-byte secret, IV: 16-byte random)  -->  "<iv_hex>:<ciphertext_hex>"
  \`\`\`
  Every encryption generates a cryptographically distinct IV, ensuring identical tokens produce completely different ciphertexts in the database.

### 2. Intelligent Targeted Message Fetching
Rather than scanning millions of emails, \`fetchSubscriptionEmails()\` constructs an optimized query targeting receipts:
\`\`\`text
(
  subject:(receipt OR invoice OR "payment receipt" OR "tax invoice" OR "billing statement"
          OR "subscription renewed" OR "payment successful" OR "paid successfully"
          OR "successful transaction" OR "transaction successful" OR "order confirmation")
  OR "payment receipt" OR "tax invoice" OR "paid successfully" OR "payment successful"
  OR "subscription renewed" OR "recurring payment"
)
-subject:("SubSense AI") -subject:("password") -subject:("Verify your")
after:<epoch_timestamp_with_2hr_buffer>
\`\`\`
- **2-Hour Clock Drift Buffer:** The query subtracts 7,200 seconds (2 hours) from the last sync timestamp to guard against email delivery delays or clock skews across distributed mail servers.
- **Adaptive Pacing Delay (80ms):** To avoid triggering Google's aggressive per-user rate limit bans, the fetch loop pauses for 80 milliseconds between individual message \`get()\` calls.
- **Known ID Filtering:** Before fetching heavy email payloads, message IDs are checked against existing \`email_id\` sets in memory, saving up to 90% of API bandwidth.

### 3. MIME Body Decoding & Cheerio HTML Cleansing
Emails in Gmail arrive as nested MIME multipart structures (text/plain, text/html, attachments):
1. \`extractBodyParts()\`: Recursively walks MIME boundaries, base64url-decoding both text and HTML branches.
2. \`extractBody()\`: Prefers clean plain-text bodies; if only HTML exists, it passes the HTML string to **Cheerio**.
3. **HTML Sanitization:** Cheerio strips all \`<style>\`, \`<script>\`, \`<head>\`, \`<img>\`, and \`<svg>\` tags, collapses extra whitespace, and outputs a pure, clean text representation ready for financial tokenization.

### 4. Real-Time Ingestion via Google Cloud Pub/Sub Push Webhooks
SubSense AI supports automated real-time ingestion:
1. **Watch Registration:** \`setupGmailWatch()\` invokes \`gmail.users.watch()\` pointing to a validated Google Cloud Pub/Sub topic (\`projects/<id>/topics/<topic>\`).
2. **Push Delivery:** When an email arrives, Google delivers an HTTP POST to \`/api/gmail/push\` containing a base64-encoded message envelope.
3. **Webhook Verification:** The endpoint authenticates requests via Google-signed OIDC ID tokens or timing-safe shared verification tokens.
4. **Incremental History Sync:** Rather than rescanning, \`syncGmailHistory()\` calls \`gmail.users.history.list(startHistoryId)\` to pull only the single new message added, parsing it in &lt;1.5 seconds.

---

# CHAPTER 13: AI-POWERED RECEIPT & INVOICE EXTRACTION ENGINE

When users receive offline receipts or invoices outside of Gmail, SubSense AI provides a dual-engine multimodal OCR ingestion pipeline (\`receiptExtractionService.js\`).

### 1. File Upload Security & Magic Bytes Verification
1. **Multer Memory Storage:** The uploaded file is buffered in RAM (not written directly to disk) and limited to **5 MB**.
2. **Magic Bytes Validation:** Prevents file extension spoofing (e.g. an executable renamed to \`.pdf\`). Inspects leading byte signatures:
   - PDF: \`0x25 0x50 0x44 0x46\` (\`%PDF\`)
   - JPEG: \`0xFF 0xD8 0xFF\`
   - PNG: \`0x89 0x50 0x4E 0x47\`
   - WebP: \`RIFF....WEBP\`
3. **SHA-256 Deduplication:** Computes the SHA-256 checksum of the buffer and executes an indexed lookup against \`receipts(user_id, file_hash)\`. Duplicate uploads are rejected immediately without wasting AI tokens.

### 2. Multimodal AI Extraction (Google Gemini 3.5 Flash)
The file buffer is encoded to base64 and passed directly to **Gemini 3.5 Flash** using \`@google/genai\`:
- **Structured JSON Schema Output:** Uses \`responseMimeType: "application/json"\` enforcing a strict JSON extraction schema:
  \`\`\`json
  {
    "merchant_name": "String",
    "amount": 499.00,
    "currency": "INR",
    "payment_date": "YYYY-MM-DD",
    "billing_cycle": "monthly | yearly | quarterly | weekly | null",
    "next_renewal_date": "YYYY-MM-DD",
    "invoice_reference": "String",
    "is_subscription": true,
    "category": "Entertainment | Software | Cloud | Utilities | Other",
    "confidence": 95
  }
  \`\`\`
- **Zero Hallucination Rules:** The system instruction commands the model to output positive float numbers, standardized ISO 3-letter currency codes, and strict \`null\` for missing renewal dates.

### 3. Deterministic Local Fallback (pdf-parse v2 + Regex Heuristics)
If the Gemini API key is missing, network is offline, or external quotas are exhausted:
1. \`extractPdfText()\`: Uses the installed \`pdf-parse\` v2 module to extract raw text buffers, ensuring \`parser.destroy()\` is invoked in the \`finally\` block to prevent memory leaks.
2. \`extractFromTextHeuristics()\`: Runs optimized regular expressions across the extracted text:
   - Matches invoice labels, GSTIN numbers, and UTR reference codes.
   - Identifies currency symbols (₹, INR, Rs., \$, USD, €, £) and extracts total payment amounts.
   - Detects recurring indicators (*"per month"*, *"auto-renew"*, *"billed annually"*) and maps them to standard billing cycles.
   - Compares the text against an internal catalog of 20+ prominent subscription services (Netflix, Spotify, AWS, Hostinger, Adobe).

---

# CHAPTER 14: PAYMENT DETECTION, CLASSIFICATION & SUBSCRIPTION INTELLIGENCE

SubSense AI does not rely on simple keyword guessing. It implements an evidence-backed classification algorithm in \`subscriptionDetector.js\`.

### 1. The 4-Stage Classification Pipeline

\`\`\`
Raw Email / Receipt Text
         |
         v
[ Stage 1: Non-Financial & Auth Filter ]
Blocks: OTPs, Password resets, Login alerts, Job alerts, Webinars
         |
         v
[ Stage 2: Payment Confirmation Validator ]
REJECTS: Payment Failed, Card Declined, Payment Pending, Authorization Hold,
         Unconfirmed Trial-Ending Reminders, Overdue Notices.
REQUIRES: Concrete evidence of completed debit ("Paid Successfully", "Receipt For", "Invoice Paid")
         |
         v
[ Stage 3: Entity Extraction & Disambiguation ]
- Service Disambiguation: Amazon Prime (sub) vs Amazon Retail (one-time); Google One (sub) vs Play Store book
- Amount Extraction: Handles shorthand (₹4.1K -> 4100), cleans currency symbols
- Date Normalization: Computes exact next billing date using calendar increments
         |
         v
[ Stage 4: 3-Way Classification ]
         +-----------------------+-----------------------+
         |                       |                       |
         v                       v                       v
   SUBSCRIPTION              ONE_TIME               NEEDS_REVIEW
   Recurring keywords or     Retail order, food,    Confirmed payment but
   pure SaaS merchant        ticket, ride receipt   ambiguous transaction type
   (Confidence: 95%)         (Confidence: 92%)      (Confidence: 65%)
\`\`\`

### 2. Disambiguation Engine
Large platforms sell both subscriptions and one-time goods. The detector implements intelligent contextual disambiguation:
- **Amazon:** If text contains *"prime video"*, *"prime membership"*, or *"audible"*, it classifies as \`Amazon Prime\` (Subscription). If it contains cart items or shipping tracking, it classifies as \`Amazon\` (One-Time).
- **Apple:** If text contains *"apple music"*, *"icloud+"*, or *"apple tv+"*, it classifies as \`Apple Subscription\`. If it mentions an individual app or in-app game consumable, it classifies as \`Apple\` (One-Time).
- **Google:** Disambiguates \`YouTube Premium\` and \`Google One\` from one-time movie rentals or Play Store apps.

### 3. Financial Intelligence: Leak Score & Price Hike Detection
- **Leak Score Formula (0 to 100):**
  The Portfolio Leak Score measures risk of wasted money:
  $$\text{Leak Score} = \min(100, (\text{Unused Candidates} \times 25) + (\text{Price Hikes} \times 15) + (\text{Needs Review} \times 10))$$
  - **0 - 25:** Low Risk (Clean, actively managed subscriptions)
  - **26 - 60:** Medium Risk (Unused candidates or price spikes detected)
  - **61 - 100:** High Risk (Critical financial leaks requiring immediate cancellation)
- **Price Hike Detection:**
  Chronologically compares historical transactions for the same merchant. If the latest billing amount exceeds previous cycles for the identical service (without a change in billing cycle), it flags an active price hike, computes the annualized budget impact ($$\Delta \times 12$$), and dispatches a Smart Alert.
- **Unused Subscription Evidence:**
  Grounds recommendations strictly in observable billing telemetry:
  - Continual debits on services marked as cancelled or paused.
  - Long tenure (&gt;= 6 months) with static charges and no renewed usage verification.
`;
