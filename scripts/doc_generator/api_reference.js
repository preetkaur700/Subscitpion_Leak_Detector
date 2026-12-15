// scripts/doc_generator/api_reference.js

module.exports = `
---

# CHAPTER 15: COMPLETE RESTFUL API REFERENCE MANUAL

This chapter provides an exhaustive technical reference for all **38 REST API endpoints** implemented across the SubSense AI backend. Every endpoint documented below corresponds strictly to verified production code.

---

### Group 1: Authentication & Account Management (\`/api/auth\`)

#### 1. POST \`/api/auth/register\`
- **Purpose:** Registers a new user account with local email and password.
- **Authentication:** None (Public).
- **Rate Limit:** \`emailLimit\` (20 requests / hour).
- **Request Body:**
  \`\`\`json
  { "name": "John Doe", "email": "john@example.com", "password": "Password@123" }
  \`\`\`
- **Success Response (201 Created):**
  \`\`\`json
  { "success": true, "message": "Registration successful. Check your email to verify your account." }
  \`\`\`
- **Error Responses:** \`400 Bad Request\` (Validation failure), \`409 Conflict\` (Email already registered).
- **File:** \`backend/src/routes/authRoutes.js\`

#### 2. POST \`/api/auth/login\`
- **Purpose:** Authenticates user credentials, applies timing attack defense, creates session.
- **Authentication:** None (Public).
- **Rate Limit:** \`loginLimit\` (15 requests / 15 mins).
- **Request Body:**
  \`\`\`json
  { "email": "john@example.com", "password": "Password@123", "rememberMe": true }
  \`\`\`
- **Success Response (200 OK):**
  \`\`\`json
  {
    "success": true,
    "message": "Login successful",
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "user": { "id": 1, "name": "John Doe", "email": "john@example.com", "isGmailConnected": true }
  }
  \`\`\`
  *Headers:* Sets \`Set-Cookie: subsense_refresh=<sid>.<token>; HttpOnly; SameSite=Lax; Path=/api\`.
- **Error Responses:** \`401 Unauthorized\` (Invalid credentials / User not found / Google-only account), \`403 Forbidden\` (Email unverified), \`429 Too Many Requests\` (Account locked).
- **File:** \`backend/src/routes/authRoutes.js\`

#### 3. POST \`/api/auth/verify-email\`
- **Purpose:** Verifies email address using single-use hashed token.
- **Authentication:** None (Public).
- **Request Body:** \`{ "token": "<random_64_hex_token>" }\`
- **Response (200 OK):** \`{ "success": true, "message": "Email verified successfully." }\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 4. POST \`/api/auth/resend-verification\`
- **Purpose:** Re-dispatches account verification email.
- **Authentication:** None (Public).
- **Request Body:** \`{ "email": "john@example.com" }\`
- **Response (200 OK):** Generic message preventing email enumeration.
- **File:** \`backend/src/routes/authRoutes.js\`

#### 5. POST \`/api/auth/forgot-password\`
- **Purpose:** Generates password reset token (2-hour expiry) and emails reset link.
- **Authentication:** None (Public).
- **Request Body:** \`{ "email": "john@example.com" }\`
- **Response (200 OK):** Generic message preventing email enumeration.
- **File:** \`backend/src/routes/authRoutes.js\`

#### 6. GET \`/api/auth/validate-reset-token\`
- **Purpose:** Checks if reset token is valid before rendering reset password UI.
- **Query Params:** \`?token=<hex_token>\`
- **Response (200 OK):** \`{ "valid": true }\` | \`400 Bad Request\` \`{ "valid": false, "message": "Expired" }\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 7. POST \`/api/auth/reset-password\`
- **Purpose:** Consumes reset token, updates password hash, revokes prior active sessions.
- **Request Body:** \`{ "token": "<token>", "password": "NewSecurePassword@123" }\`
- **Response (200 OK):** \`{ "success": true, "message": "Password reset successfully. Please sign in." }\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 8. POST \`/api/auth/refresh\`
- **Purpose:** Rotates session secret and issues a fresh Access Token using the \`subsense_refresh\` cookie.
- **Authentication:** HttpOnly cookie.
- **Response (200 OK):** \`{ "success": true, "token": "<new_jwt>", "user": { ... } }\`
- **Error (401 Unauthorized):** Token reuse detected / expired session.
- **File:** \`backend/src/routes/authRoutes.js\`

#### 9. GET \`/api/auth/sessions\`
- **Purpose:** Lists active device sessions for the authenticated user.
- **Authentication:** Required (\`authMiddleware\`).
- **Response (200 OK):**
  \`\`\`json
  { "success": true, "sessions": [{ "id": "uuid", "device_name": "Chrome on Windows", "ip_address": "127.0.0.1", "current": true }] }
  \`\`\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 10. DELETE \`/api/auth/sessions/:id\`
- **Purpose:** Revokes a specific device session.
- **Authentication:** Required.
- **Response (200 OK):** \`{ "success": true, "message": "Session revoked." }\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 11. POST \`/api/auth/logout\` & POST \`/api/auth/logout-all\`
- **Purpose:** Revokes current session (or all user sessions) and clears the HttpOnly refresh cookie.
- **File:** \`backend/src/routes/authRoutes.js\`

#### 12. POST \`/api/auth/change-password\`
- **Purpose:** Updates user password after validating current password.
- **Authentication:** Required.
- **Request Body:** \`{ "currentPassword": "...", "newPassword": "..." }\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 13. PATCH \`/api/auth/profile\`
- **Purpose:** Updates user display name.
- **Request Body:** \`{ "name": "Jane Doe" }\`
- **File:** \`backend/src/routes/authRoutes.js\`

#### 14. DELETE \`/api/auth/scanned-data\`
- **Purpose:** Clears all scanned payment transactions while preserving account credentials.
- **File:** \`backend/src/routes/authRoutes.js\`

#### 15. DELETE \`/api/auth/account\`
- **Purpose:** Permanently deletes user account and cascades across all tables.
- **Request Body:** \`{ "confirmation": "DELETE" }\`
- **File:** \`backend/src/routes/authRoutes.js\`

---

### Group 2: Google Identity & OAuth (\`/api/auth/google\`)

#### 16. GET \`/api/auth/google\`
- **Purpose:** Initiates Google OAuth sign-in flow. Generates signed state token and redirects to Google consent.
- **Query Params:** \`intent=login|register\`, \`prompt=select_account\`
- **File:** \`backend/src/routes/googleAuthRoutes.js\`

#### 17. GET \`/api/auth/google/callback\`
- **Purpose:** Handles Google redirect, checks state nonce against anti-CSRF cookie, creates session, and redirects to \`/google-success\`.
- **File:** \`backend/src/routes/googleAuthRoutes.js\`

---

### Group 3: Gmail Integration & Webhooks (\`/api/gmail\`)

#### 18. GET \`/api/gmail/status\`
- **Purpose:** Returns Gmail connection status, active email, last synced timestamp, and connected accounts list.
- **Authentication:** Required.
- **Response (200 OK):**
  \`\`\`json
  {
    "connected": true,
    "email": "user@gmail.com",
    "sync_status": "active",
    "last_synced_at": "2026-10-25T14:30:00.000Z",
    "accounts": [{ "id": 1, "email": "user@gmail.com", "is_active": true }]
  }
  \`\`\`
- **File:** \`backend/src/routes/gmailRoutes.js\`

#### 19. GET \`/api/gmail/accounts\` & POST \`/api/gmail/select-account\`
- **Purpose:** Lists and switches active connected Gmail accounts for multi-inbox isolation.
- **File:** \`backend/src/routes/gmailRoutes.js\`

#### 20. GET \`/api/gmail/connect\` & GET \`/api/gmail/callback\`
- **Purpose:** Requests \`gmail.readonly\` OAuth permission, exchanges code for refresh token, encrypts token with AES-256-CBC, and saves to \`gmail_connections\`.
- **File:** \`backend/src/routes/gmailRoutes.js\`

#### 21. POST \`/api/gmail/disconnect\`
- **Purpose:** Disconnects Gmail account while safely keeping scanned payment records.
- **File:** \`backend/src/routes/gmailRoutes.js\`

#### 22. POST \`/api/gmail/sync\`
- **Purpose:** Triggers on-demand synchronization of emails, classifying receipts into MySQL.
- **Rate Limit:** \`gmailSyncLimiter\` (10 requests / 15 mins).
- **Response (200 OK):**
  \`\`\`json
  { "success": true, "new_payments": 5, "total_scanned": 42, "accounts_synced": 1 }
  \`\`\`
- **File:** \`backend/src/routes/gmailRoutes.js\`

#### 23. POST \`/api/gmail/push\` & POST \`/api/gmail/webhook\`
- **Purpose:** Google Cloud Pub/Sub real-time push notification webhook receiver.
- **Authentication:** Google OIDC ID token or shared verification token.
- **File:** \`backend/src/routes/gmailRoutes.js\`

#### 24. GET \`/api/gmail/pubsub-config\` & GET \`/api/gmail/worker-status\`
- **Purpose:** Diagnostic endpoints exposing active Pub/Sub topic configuration and worker telemetry.
- **File:** \`backend/src/routes/gmailRoutes.js\`

---

### Group 4: Payments & Unified Dashboard (\`/api/payments\`)

#### 25. GET \`/api/payments/dashboard\`
- **Purpose:** Unified dashboard aggregator. Returns summary metrics, spending chart data, payment history, subscription groups, leak score, and active currency conversions.
- **Authentication:** Required.
- **Query Params:** \`account=<email|all>\`, \`base_currency=INR\`
- **File:** \`backend/src/routes/paymentRoutes.js\`

#### 26. GET \`/api/payments\`
- **Purpose:** Returns paginated payment history filtered by category, date range, or search string.
- **File:** \`backend/src/routes/paymentRoutes.js\`

#### 27. POST \`/api/payments\`
- **Purpose:** Manually records a payment transaction.
- **Request Body:** \`{ "service_name": "Gym", "amount": 1500, "currency": "INR", "payment_type": "subscription" }\`
- **File:** \`backend/src/routes/paymentRoutes.js\`

#### 28. PUT \`/api/payments/:id\` & DELETE \`/api/payments/:id\`
- **Purpose:** Updates or deletes an existing payment record.
- **File:** \`backend/src/routes/paymentRoutes.js\`

#### 29. GET \`/api/payments/:id/original-email\`
- **Purpose:** Generates deep-link URL opening the exact source invoice email in Gmail.
- **File:** \`backend/src/routes/paymentRoutes.js\`

---

### Group 5: Subscriptions & Source Adapters (\`/api/subscriptions\`)

#### 30. GET \`/api/subscriptions\` & POST \`/api/subscriptions\`
- **Purpose:** Fetches all consolidated recurring subscriptions or ingests a subscription from supported sources.
- **File:** \`backend/src/routes/subscriptionRoutes.js\`

#### 31. GET \`/api/subscriptions/sources/status\` & POST \`/api/subscriptions/sync/:source\`
- **Purpose:** Dynamic connection status and verification trigger for Google Play, Apple App Store, and Manual sources.
- **File:** \`backend/src/routes/subscriptionRoutes.js\`

#### 32. GET \`/api/subscriptions/matches\`
- **Purpose:** Returns cross-source duplicate candidates detected by Jaccard similarity.
- **File:** \`backend/src/routes/subscriptionRoutes.js\`

---

### Group 6: AI-Powered Receipt Processing (\`/api/receipts\`)

#### 33. POST \`/api/receipts/upload\`
- **Purpose:** Uploads multipart invoice document (PDF, JPG, PNG &lt;= 5MB). Runs magic byte check, SHA-256 deduplication, and multimodal Gemini/pdf-parse OCR extraction.
- **File:** \`backend/src/routes/receiptRoutes.js\`

#### 34. POST \`/api/receipts/:id/save\`
- **Purpose:** Confirms extracted receipt data, writing to \`subscriptions\` and \`payments\`.
- **Request Body:** \`{ "action": "save_subscription", "merchant_name": "Adobe", "amount": 638.00 }\`
- **File:** \`backend/src/routes/receiptRoutes.js\`

#### 35. GET \`/api/receipts/:id/file\`
- **Purpose:** Securely downloads the original uploaded receipt file with path traversal sanitization.
- **File:** \`backend/src/routes/receiptRoutes.js\`

---

### Group 7: AI Advisor, FX Engine & Notifications

#### 36. POST \`/api/ai/ask\`
- **Purpose:** Answers user financial intelligence questions using Gemini 3.5 Flash grounded in structured JSON data, with automatic local fallback.
- **Request Body:** \`{ "question": "Why did my spending increase this month?" }\`
- **File:** \`backend/src/routes/aiRoutes.js\`

#### 37. GET \`/api/fx/rates\` & POST \`/api/fx/currencies\`
- **Purpose:** Fetches live currency exchange rates and manages custom user-defined currencies.
- **File:** \`backend/src/routes/fxRoutes.js\`

#### 38. GET \`/api/notifications\` & POST \`/api/notifications/push-subscription\`
- **Purpose:** Manages in-app notifications and registers VAPID browser push subscriptions.
- **File:** \`backend/src/routes/notificationRoutes.js\`
`;
