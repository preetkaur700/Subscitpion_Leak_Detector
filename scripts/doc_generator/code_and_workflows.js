// scripts/doc_generator/code_and_workflows.js

module.exports = `
---

# STEP 3: DEEP-DIVE CODE ANALYSIS WITH ENGLISH & HINGLISH EXPLANATIONS

This section dissects the actual source code of SubSense AI. For each feature, we break down what it does, why it is needed, the files implementing it, how data flows through the application, a simplified code snippet from our real implementation, technical interview questions, and intuitive **English + Hinglish** explanations.

---

### FEATURE 1: Authentication Middleware & Session Revocation
- **What it does:** Intercepts incoming HTTP requests, verifies the JWT signature, checks if the user's password was changed after the token was issued, and verifies that the session hasn't been revoked in MySQL.
- **Why it is needed:** Stateless JWTs cannot normally be revoked before they expire. If a user's token is stolen or if they change their password on another device, the attacker would still have access until expiration. By combining JWT with a database session lookup (\`sessions.revoked_at\`) and \`password_changed_at\`, SubSense AI achieves **instant revocation capability**.
- **Technology used:** Node.js, Express.js, \`jsonwebtoken\`, MySQL connection pool.
- **Implementation File:** \`backend/src/middleware/middleware.js\`
- **Data Flow:**
  \`Request Header (Authorization: Bearer <token>) -> jwt.verify() -> MySQL users table -> MySQL sessions table -> req.user = decoded -> next()\`
- **Simplified Actual Code Snippet:**
\`\`\`javascript
// backend/src/middleware/middleware.js
async function authMiddleware(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: "Authorization token is required" });

    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Verify user exists and check if password was recently changed
    const [users] = await db.query("SELECT id, password_changed_at FROM users WHERE id = ?", [decoded.id]);
    if (!users.length) return res.status(401).json({ error: "User account no longer exists" });

    const user = users[0];
    if (user.password_changed_at && decoded.iat) {
      const pwdChangedSec = Math.floor(new Date(user.password_changed_at).getTime() / 1000);
      if (decoded.iat < pwdChangedSec) {
        return res.status(401).json({ error: "Password was recently changed. Please log in again." });
      }
    }

    // If token includes session ID (sid), verify session is active
    if (decoded.sid) {
      const [sessions] = await db.query(
        "SELECT id, revoked_at, expires_at FROM sessions WHERE id = ? AND user_id = ?",
        [decoded.sid, decoded.id]
      );
      if (!sessions.length || sessions[0].revoked_at || new Date(sessions[0].expires_at) <= new Date()) {
        return res.status(401).json({ error: "Session revoked or expired. Please sign in again." });
      }
    }

    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}
\`\`\`
- **Hinglish Explanation (Kaise Kaam Karta Hai?):**
  > *"Ye middleware hamare backend ka security guard hai. Jab bhi frontend koi request bhejta hai, guard check karta hai ki Bearer token valid hai ya nahi. Phir database mein ja kar dekhta hai ki kya user ne password badla hai? Agar password badal chuka hai aur token purana hai, toh ye request turant reject kar deta hai. Saath hi sath, ye \`sessions\` table me check karta hai ki session revoke toh nahi hua. Isse hum JWT ki speed aur database ki real-time security dono maintain karte hain."*
- **Common Interview Questions:**
  - *Q: How do you invalidate a stateless JWT token?*
    A: By including a session ID (\`sid\`) or a \`password_changed_at\` timestamp in the JWT payload and checking it against the database in the middleware.

---

### FEATURE 2: Token Rotation & Replay Attack Defense
- **What it does:** Refreshes expired short-lived access tokens using an HttpOnly refresh cookie, rotating the refresh secret on every single call.
- **Why it is needed:** If an attacker intercepts a refresh token, token rotation ensures that as soon as the legitimate user or attacker uses it, the old token becomes invalid. If the old token is used again, the server detects a **replay attack** and kills all active sessions immediately.
- **Technology used:** Node.js, \`crypto\`, MySQL, HttpOnly cookies.
- **Implementation File:** \`backend/src/utils/sessionHelper.js\`
- **Simplified Actual Code Snippet:**
\`\`\`javascript
// backend/src/utils/sessionHelper.js
async function rotateSession(req, res, session, tokenSecret) {
  const currentTokenHash = crypto.createHash("sha256").update(tokenSecret).digest("hex");

  // Replay Attack Detection: If token hash doesn't match active session hash
  if (session.refresh_token_hash !== currentTokenHash) {
    // Revoke all sessions for this user (Breach Containment)
    await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE user_id = ?", [session.user_id]);
    throw new Error("token_reuse_detected");
  }

  // Issue brand-new random token secret
  const nextSecret = crypto.randomBytes(32).toString("hex");
  const nextHash = crypto.createHash("sha256").update(nextSecret).digest("hex");

  // Update session record in MySQL
  await db.query(
    "UPDATE sessions SET refresh_token_hash = ?, last_used_at = UTC_TIMESTAMP() WHERE id = ?",
    [nextHash, session.id]
  );

  // Set new HttpOnly cookie
  res.cookie("subsense_refresh", \`\${session.id}.\${nextSecret}\`, cookieOptions(30 * 24 * 60 * 60 * 1000));

  // Issue new access JWT
  const accessToken = jwt.sign({ id: session.user_id, email: session.email, sid: session.id }, process.env.JWT_SECRET, { expiresIn: "15m" });
  return { accessToken, user: { id: session.user_id, email: session.email, name: session.name } };
}
\`\`\`
- **Hinglish Explanation:**
  > *"Ye feature bank-level security follow karta hai. Jab bhi frontend naya access token maangta hai, purana refresh token discard ho jata hai aur naya secret generate hota hai. Agar koi hacker purana chori kiya hua refresh token use karne ki koshish karega, system samajh jayega ki replay attack hua hai aur user ke saare devices se turant logout kar dega."*

---

### FEATURE 3: Deterministic Payment & Subscription Detection Engine
- **What it does:** Scans email text, rejects non-financial notices, validates confirmed payment evidence, disambiguates merchants, and executes a 3-way classification: \`SUBSCRIPTION\`, \`ONE_TIME\`, or \`NEEDS_REVIEW\`.
- **Why it is needed:** Emails contain trial reminders, bill-due alerts, and cart checkout summaries. Counting a bill-due reminder as a payment causes false double-spending calculations.
- **Technology used:** JavaScript Regular Expressions, Cheerio text extraction.
- **Implementation File:** \`backend/src/services/subscriptionDetector.js\`
- **Simplified Actual Code Snippet:**
\`\`\`javascript
// backend/src/services/subscriptionDetector.js
function detectPayment(email) {
  if (isNonSubscriptionEmail(email)) return null; // Reject OTP / spam

  const validation = isFailedOrPendingOrUnconfirmed(email);
  if (validation.rejected) return null; // Reject failed / unconfirmed notices

  const amount = email.amount;
  if (!amount || amount <= 0) return null;

  const serviceName = detectService(email);
  const text = getEmailText(email);
  const hasRecurring = isSubscriptionEmail(email);
  const hasOneTime = isOneTimePayment(email);
  const isPureSaaS = ["Netflix", "Spotify", "ChatGPT", "Canva"].includes(serviceName);

  // Case 1: Confirmed Subscription
  if (hasRecurring || (isPureSaaS && !hasOneTime)) {
    return {
      category: "SUBSCRIPTION",
      payment_type: "subscription",
      service_name: serviceName,
      amount,
      currency: email.currency || "INR",
      billing_cycle: detectBillingCycle(email) || "monthly",
      next_billing_date: extractNextBillingDate(email, text),
      confidence: 95
    };
  }

  // Case 2: One-Time Purchase (E-commerce / Food / Ride)
  if (hasOneTime) {
    return {
      category: "ONE_TIME",
      payment_type: "one_time_payment",
      service_name: serviceName,
      amount,
      currency: email.currency || "INR",
      confidence: 92
    };
  }

  // Case 3: Ambiguous Payment -> Needs Review
  return {
    category: "NEEDS_REVIEW",
    payment_type: "needs_review",
    service_name: serviceName,
    amount,
    currency: email.currency || "INR",
    confidence: 65,
    needs_review: true
  };
}
\`\`\`
- **Hinglish Explanation:**
  > *"Hamara detection engine andhadhundh keywords match nahi karta. Pehle ye check karta hai ki kya email mein OTP ya login alert toh nahi hai? Phir verify karta hai ki paise sach me kate hain ya bas 'bill due' ka notice hai? Agar payment confirm hai, toh dekhta hai ki kya 'monthly', 'auto-renew' jaisa subscription signal hai ya 'delivery address', 'tracking number' jaisa one-time signal hai. Agar clear nahi hota toh user ko galat data dikhane ke bajaye \`NEEDS_REVIEW\` mark karta hai."*

---

### FEATURE 4: Multimodal Receipt Extraction with Graceful Fallback
- **What it does:** Parses uploaded PDF and image receipts using Google Gemini 3.5 Flash Multimodal Vision with strict JSON Schema output, and falls back to \`pdf-parse\` v2 when offline.
- **Why it is needed:** Users frequently have offline or emailed PDF receipts that they want to track without connecting their primary Gmail account.
- **Technology used:** Google GenAI SDK (\`@google/genai\`), \`pdf-parse\` v2, \`crypto\` (magic bytes).
- **Implementation File:** \`backend/src/services/receiptExtractionService.js\`
- **Simplified Actual Code Snippet:**
\`\`\`javascript
// backend/src/services/receiptExtractionService.js
async function extractWithGemini({ buffer, mimeType }) {
  const apiKey = getSanitizedApiKey();
  if (!apiKey) return null; // Trigger local heuristic fallback

  const ai = new GoogleGenAI({ apiKey });
  const base64Data = buffer.toString("base64");

  const prompt = \`Extract billing details from this receipt and output ONLY raw JSON:
  { "merchant_name": string, "amount": number, "currency": string, "billing_cycle": string, "next_renewal_date": string, "is_subscription": boolean }\`;

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: [{ role: "user", parts: [{ inlineData: { mimeType, data: base64Data } }, { text: prompt }] }],
    config: { responseMimeType: "application/json", temperature: 0.1 }
  });

  return JSON.parse(response.text);
}
\`\`\`
- **Hinglish Explanation:**
  > *"Ye engine receipt upload hote hi magic bytes verify karta hai taaki koi fake file na aaye. Uske baad image/PDF ka base64 data Gemini AI model ko bhejta hai aur JSON Schema force karta hai taaki response hamesha structured mile. Agar internet band ho ya API key na ho, toh ye bina crash hue turant local \`pdf-parse\` engine par switch kar leta hai."*

---

# STEP 4: STEP-BY-STEP COMPLETE APPLICATION WORKFLOWS

This section details the end-to-end communication from **Frontend UI -> Express Server -> MySQL Database** across all 13 core workflows.

\`\`\`
[1. User Registration & Login Workflow]
User (Browser)               Express Backend                    MySQL 8.0
     |                              |                                |
     |-- POST /register ----------->|                                |
     |   { name, email, password }  |-- Check email exists --------->|
     |                              |<-- Return existing count ------|
     |                              |-- bcrypt.hash(pwd, 12)         |
     |                              |-- INSERT INTO users ---------->|
     |                              |-- INSERT verification_token -->|
     |<-- 201 Created --------------|-- Send SMTP email (Nodemailer) |
     |                              |                                |
     |-- POST /login -------------->|                                |
     |   { email, password }        |-- SELECT * FROM users -------->|
     |                              |-- bcrypt.compare()             |
     |                              |-- INSERT INTO sessions ------->|
     |<-- 200 OK + JWT -------------|                                |
     |    (Set-Cookie: refresh)     |                                |
\`\`\`

### 2. Google OAuth Sign-In Workflow
1. User clicks **"Continue with Google"** on React frontend.
2. Frontend opens \`GET /api/auth/google\`.
3. Backend generates signed JWT state with a unique nonce and stores it in an \`HttpOnly\` cookie (\`subsense_oauth_<sid>\`).
4. User consents on Google Identity. Google redirects to \`/api/auth/google/callback?code=...&state=...\`.
5. Backend verifies state signature, compares nonce against cookie with \`crypto.timingSafeEqual\`, exchanges code for Google tokens.
6. Backend checks if account exists with password. If yes, **blocks linking** (preventing takeover). If no, creates/updates user in \`users\`.
7. Backend creates a session in \`sessions\` and redirects to \`/google-success?token=<jwt>\`.

### 3. JWT Access Token & Refresh Token Rotation
1. Frontend stores access token in memory (\`AuthContext\`) and localStorage.
2. On every API call, \`apiClient.js\` checks token expiry. If remaining validity &lt; 30s, it pauses requests.
3. Frontend issues \`POST /api/auth/refresh\` with credentials (\`subsense_refresh\` cookie).
4. Backend verifies session in MySQL \`sessions\`. If valid, it hashes the secret, updates the record, extends expiry, sets a new cookie, and returns a new access token.
5. All paused API calls proceed seamlessly with the fresh token.

### 4. Connecting Gmail Workflow
1. Authenticated user navigates to Settings or Onboarding and clicks **"Connect Gmail"**.
2. Frontend calls \`GET /api/gmail/connect\`.
3. Backend creates an OAuth URL with scope \`gmail.readonly\` and state purpose \`gmail_connect\`.
4. User consents. Google redirects to \`/api/gmail/callback?code=...\`.
5. Backend exchanges code for refresh token, fetches user's email via \`gmail.users.getProfile\`.
6. Backend encrypts token using **AES-256-CBC** and inserts into \`gmail_connections\` with \`is_active = 1\`.
7. Backend updates \`users.gmail_email\` and redirects to \`/gmail-connected\`.

### 5. Fetching Emails from Gmail Workflow
1. Frontend triggers \`POST /api/gmail/sync\`.
2. Backend checks rate limiter (\`gmailSyncLimiter\`: max 10/15m).
3. Backend fetches active connection from \`gmail_connections\`, decrypts token using \`encryption.decrypt()\`.
4. Backend initializes Google Gmail client and executes \`messages.list()\` with targeted receipt queries.
5. Paces requests with an **80ms delay** to avoid Google user rate limits.

### 6. Processing Email Receipts Workflow
1. For each message fetched, backend retrieves the full MIME payload via \`messages.get(format: 'full')\`.
2. Recursively extracts Base64URL parts, sanitizing HTML through Cheerio.
3. Assembles \`fullText\` string comprising Subject, From, Date, Snippet, and clean Body.

### 7. Detecting Successful Payments Workflow
1. Pass text to \`subscriptionDetector.isFailedOrPendingOrUnconfirmed()\`.
2. If payment failed, declined, pending, or is a trial reminder without proof, the record is rejected immediately.
3. If confirmed payment evidence is present, extracts amount and currency.

### 8. Detecting Recurring Subscriptions Workflow
1. Evaluates recurring indicators (*"subscription renewed"*, *"monthly plan"*, *"renews on"*).
2. If recurring keywords exist or merchant is pure SaaS (Netflix, Spotify), categorizes as \`SUBSCRIPTION\`.
3. Extracts or calculates \`next_billing_date\` based on billing cadence.
4. If retail indicators exist (*"shipping address"*, *"food order"*), categorizes as \`ONE_TIME\`.
5. If ambiguous, categorizes as \`NEEDS_REVIEW\`.

### 9. Uploading PDF/Image Receipts Workflow
1. User drags and drops invoice into \`ReceiptUploadModal.jsx\`.
2. Frontend sends \`multipart/form-data\` to \`POST /api/receipts/upload\`.
3. Multer buffers file in memory; backend validates size (&lt;= 5MB) and magic bytes (%PDF, JPEG, PNG).
4. Computes SHA-256 hash. Checks \`receipts(user_id, file_hash)\` to reject duplicate files instantly.

### 10. Extracting Receipt Information Using AI Workflow
1. Encodes file buffer to Base64.
2. Dispatches prompt to **Google Gemini 3.5 Flash** with \`responseMimeType: "application/json"\`.
3. If Gemini is unavailable, parses text with \`pdf-parse\` v2 and executes regex heuristics.
4. Normalizes merchant name and returns structured JSON to UI modal for user verification.

### 11. Saving Subscription & Payment Records in MySQL Workflow
1. User clicks **"Confirm & Save"** in the review modal (\`POST /api/receipts/:id/save\`).
2. Backend wraps database writes:
   - Inserts or updates \`subscriptions\` table with \`UNIQUE KEY (user_id, normalized_merchant)\`.
   - Inserts corresponding transaction into \`payments\` table with \`UNIQUE KEY (user_id, source, source_id)\`.
   - Updates \`receipts.status = 'saved_both'\`.

### 12. Displaying Information on the Dashboard Workflow
1. \`Dashboard.jsx\` invokes \`getDashboard(selectedAccount, baseCurrency)\`.
2. Backend queries \`payments\` filtered strictly by \`WHERE user_id = ? AND gmail_account_email = ?\`.
3. Runs deduplication and groups transactions by normalized merchant.
4. Calculates **Leak Score (0-100)** and detects silent price hikes.
5. Injects live foreign exchange rates from \`fxService.js\`, converting all amounts to the chosen base currency.
6. Returns consolidated JSON payload. Child views render charts, cards, and tables.

### 13. Managing Reminders & Notifications Workflow
1. Backend poller compares \`subscriptions.next_billing_date\` against current date.
2. If renewal is due in &lt;= 3 days, it generates a record in \`notifications\` with a unique \`dedup_key\`.
3. If user has Web Push enabled, \`webPushService.sendPushNotification()\` delivers a browser desktop alert via VAPID.
`;
