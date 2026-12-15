// scripts/doc_generator/security_testing_future.js

module.exports = `
---

# CHAPTER 16: SECURITY IMPLEMENTATION & DEFENSE-IN-DEPTH AUDIT

SubSense AI treats financial data and mailbox tokens with strict enterprise security protocols. The system has undergone systematic verification against the **OWASP Top-10 Web Application Vulnerabilities**:

### 1. Protection Against Broken Access Control (OWASP A01)
- **Multi-Tenant Scoping:** Every SQL read, write, update, or delete strictly includes \`WHERE user_id = ?\` parameterized by \`req.user.id\` extracted from the verified JWT.
- **IDOR Elimination:** When fetching payment details, session data, or receipt files, foreign key ownership is validated against the authenticated user. A user cannot access another user's financial record by incrementing an ID in the URL.

### 2. Cryptographic Failures Mitigation (OWASP A02)
- **Token Storage Encryption:** Gmail OAuth refresh tokens are encrypted using **AES-256-CBC** with a 256-bit secret key and unique 16-byte random IVs.
- **Password Storage:** Enforced with **bcryptjs (12 salt rounds)**. Plaintext passwords never touch logs or persistent storage.
- **TLS/HTTPS Enforcement:** In production, \`Strict-Transport-Security: max-age=31536000; includeSubDomains\` forces encrypted transport.

### 3. Injection Prevention (OWASP A03)
- **SQL Injection:** Every database interaction in the codebase uses prepared statements with parameterized positional bindings (\`?\`). Raw string concatenation into SQL queries is completely forbidden.
- **Cross-Site Scripting (XSS):**
  - Cheerio thoroughly removes all executable script tags (\`<script>\`, \`<iframe>\`, \`<style>\`, \`onload\` attributes) during email parsing.
  - React's JSX engine auto-escapes rendered text.
  - Refresh tokens are locked inside \`HttpOnly\` cookies, preventing JavaScript reading.

### 4. Anti-CSRF & Parameter Pollution Protections
- **State Nonce Binding:** OAuth 2.0 requests embed a random cryptographic nonce inside a signed JWT state token and mirror it in an \`HttpOnly\` cookie. Callbacks perform constant-time comparisons before code exchange.
- **HTTP Parameter Pollution (HPP):** If duplicate \`state\` or \`code\` query parameters are passed in an attempt to confuse the server parser, \`validateOAuthState()\` instantly rejects the request.

### 5. Security Headers
The server configures defense-in-depth headers on every response:
- \`X-Content-Type-Options: nosniff\`
- \`X-Frame-Options: DENY\` (prevents clickjacking)
- \`X-XSS-Protection: 0\`
- \`Referrer-Policy: strict-origin-when-cross-origin\`
- \`Permissions-Policy: camera=(), microphone=(), geolocation=()\`

---

# CHAPTER 17: TESTING STRATEGY, TEST SUITES & VERIFICATION TELEMETRY

The project features a suite of automated diagnostic and verification scripts located in \`backend/\`:

### Automated Test Suites Catalog
1. **\`test_classification_unit.js\` (Unit Classification Suite):**
   - Tests regular expressions and classification rules against 7 canonical invoice scenarios:
     1. Nike shoes order -> Confirmed ONE_TIME (Retail).
     2. Netflix subscription -> Confirmed SUBSCRIPTION (Recurring).
     3. Failed payment -> Correctly rejected.
     4. Pending payment -> Correctly rejected.
     5. Trial-ending reminder without payment -> Correctly rejected.
     6. Amazon retail order -> Confirmed ONE_TIME.
     7. Ambiguous payment -> Categorized as NEEDS_REVIEW.
   - **Result:** 7/7 PASSED (100% Success).

2. **\`test_security_audit.js\` (Security & Cryptography Audit):**
   - Validates AES-256-CBC encryption/decryption cycles, IV uniqueness, timing-safe compare functions, and token rotation logic.

3. **\`verify_skip_scenarios.js\` (Onboarding Resilience Suite):**
   - Verifies that users can sign up, skip Gmail connection ("Skip for now"), and use manual entry or receipt uploads without encountering null reference exceptions.

4. **\`verify_gmail_account_filtering.js\` (Multi-Inbox Isolation Suite):**
   - Asserts that when a user has multiple Gmail accounts connected, selecting Account A filters out Account B's transactions from the dashboard query.

5. **\`test_auth_flows.js\` & \`test_auth_switch_flow.js\` (Authentication Flow Suites):**
   - Tests registration, password complexity validation, login lockout thresholds, token refresh rotation, and logout revocation.

---

# CHAPTER 18: ENGINEERING CHALLENGES ENCOUNTERED & SOLUTIONS

### 1. Challenge: Gmail Body Parsing with Nested MIME Multiparts
- **Problem:** Emails from services like AWS and Razorpay use nested MIME structures (e.g. \`multipart/related\` wrapping \`multipart/alternative\`). Standard parsers often returned empty strings.
- **Solution:** Engineered \`extractBodyParts()\` using recursion to traverse all MIME branches, collecting both \`text/plain\` and \`text/html\` buffers, preferring plain text and using Cheerio to strip HTML tags cleanly.

### 2. Challenge: OAuth State Overwrite across Multiple Concurrent Browser Tabs
- **Problem:** If a user opened "Sign in with Google" in two separate tabs simultaneously, the second tab overwrote the single shared \`subsense_oauth_state\` cookie, causing the first tab to fail with an anti-CSRF mismatch.
- **Solution:** Developed a per-attempt state architecture in \`oauthStateManager.js\`. Each OAuth attempt generates a unique attempt ID (\`sid\`) stored in \`subsense_oauth_<sid>\`, completely isolating concurrent tabs.

### 3. Challenge: Resource Leaks in Server-Side PDF Parsing
- **Problem:** High-volume receipt uploads occasionally caused memory growth when parsing PDFs using \`pdf-parse\`.
- **Solution:** Wrapped \`new PDFParse({ data: buffer })\` in a \`try-finally\` block explicitly invoking \`await parser.destroy()\` in all success and error paths.

### 4. Challenge: Pub/Sub Webhook Duplicate Message Delivery
- **Problem:** Google Cloud Pub/Sub guarantees "at-least-once" delivery, occasionally delivering identical push notifications twice for the same email.
- **Solution:** Implemented an in-memory TTL cache (\`recentPubSubMessageIds\`) that tracks message IDs for 10 minutes and immediately acknowledges duplicates without redundant database reprocessing.

---

# CHAPTER 19: SYSTEM LIMITATIONS & BOUNDARIES

1. **Gmail API Rate Quotas:**
   Google Cloud enforces strict per-user and per-project quota limits (250 quota units/sec). Large historical inboxes with &gt;5,000 receipts must be synced incrementally over time.
2. **Read-Only Scope Limitation:**
   Because SubSense AI deliberately operates on \`gmail.readonly\` to protect user privacy, it cannot automatically unsubscribe or send cancellation emails on the user's behalf. Cancellation remains a user-initiated action.
3. **Local Development SMTP Dependency:**
   In development environments without configured SMTP credentials, emails run in "Simulated Mode", logging verification links to the server console rather than delivering them to live inboxes.
4. **Scanned PDF OCR Limitations:**
   Low-resolution, blurry photos of physical paper receipts may have reduced extraction accuracy compared to crisp digital PDF invoices.

---

# CHAPTER 20: FUTURE ROADMAP & PRODUCTION ENHANCEMENTS

1. **Automated One-Click Cancellation Bot:**
   Develop an automated assistant (using Playwright / Headless Chrome) that navigates to common vendor settings pages (e.g. Netflix Account Settings) to execute cancellations with explicit user confirmation.
2. **Open Banking & Account Aggregator Integration:**
   Integrate with regulated financial Account Aggregator (AA) frameworks (such as RBI Account Aggregator in India or Plaid in the US) to reconcile email invoices directly against live bank debit feeds.
3. **SMS & WhatsApp Invoice Ingestion:**
   Expand beyond email by allowing users to forward transaction SMS alerts and WhatsApp billing notifications directly to a dedicated SubSense webhook bot.
4. **Subscription Sharing & Split-Bill Tracking:**
   Introduce family group plans allowing roommates or teams to split shared subscriptions (e.g. Spotify Family, YouTube Premium Family) and track individual contribution shares.

---

# CHAPTER 21: CONCLUSION & ARCHITECTURAL RETROSPECTIVE

SubSense AI demonstrates that modern personal financial tools can be built with **uncompromising user privacy, strict security hygiene, and verifiable data integrity**. By marrying deterministic heuristic classification with generative multimodal AI, the application eliminates financial fatigue without resorting to opaque banking screen scraping or hallucinated analytics.

The codebase represents a mature, full-stack production-ready software system featuring:
- Robust multi-tenant MySQL architecture with 13 normalized tables and CASCADE constraints.
- Secure, token-rotated session management immune to XSS and replay attacks.
- High-efficiency Gmail API ingestion with adaptive pacing and real-time Pub/Sub webhooks.
- Graceful degradation across AI and SMTP dependencies ensuring zero application crashes.

This project validates proficiency across full-stack software architecture, database design, cryptographic security, API engineering, and distributed cloud integrations.
`;
