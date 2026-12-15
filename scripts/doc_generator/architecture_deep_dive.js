// scripts/doc_generator/architecture_deep_dive.js

module.exports = `
---

# CHAPTER 7: COMPLETE SYSTEM ARCHITECTURE

SubSense AI is engineered using a **Multi-Tier Micro-Modular Architecture** designed for high throughput, cryptographic privacy, and strict tenant isolation. The diagram below illustrates the comprehensive topology across all system layers:

\`\`\`
+----------------------------------------------------------------------------------------------------+
|                                SUBSENSE AI COMPLETE SYSTEM TOPOLOGY                                |
+----------------------------------------------------------------------------------------------------+
|                                                                                                    |
|  [ CLIENT LAYER ]                                                                                  |
|  React 18 SPA (Vite)  <--->  AuthContext & CurrencyContext  <--->  apiClient.js (401 Interceptor)   |
|         |                                                                                          |
|         v (HTTPS / RESTful Calls - Bearer JWT & HttpOnly Cookie)                                  |
|                                                                                                    |
|  [ PERIMETER & REVERSE PROXY ]                                                                     |
|  Trust Proxy (hop count: 1)  |  Helmet Security Headers  |  CORS Origin Whitelist  |  Rate Limiters|
|         |                                                                                          |
|         v                                                                                          |
|  [ APPLICATION SERVER (Node.js & Express 5) ]                                                      |
|  authMiddleware.js  <-------------------->  sessionHelper.js & oauthStateManager.js                |
|         |                                                                                          |
|         +---> /api/auth & /api/auth/google                                                         |
|         +---> /api/gmail & /api/gmail/webhook (Pub/Sub Push)                                       |
|         +---> /api/payments & /api/subscriptions                                                   |
|         +---> /api/receipts (Multer 5MB + Magic Bytes)                                             |
|         +---> /api/ai (Gemini 3.5 Flash + Local Fallback)                                          |
|         +---> /api/fx & /api/notifications                                                         |
|         |                                                                                          |
|  [ CORE SERVICES & WORKERS ]                                                                       |
|  - subscriptionDetector.js (Regex & confirmation classifier)                                       |
|  - receiptExtractionService.js (Gemini Vision OCR + pdf-parse v2)                                  |
|  - crossSourceMatcher.js (Jaccard token similarity & merchantNormalizer)                          |
|  - gmailBackgroundSync.js (Non-blocking background poller)                                        |
|  - fxService.js (Live FX rates cache & conversion engine)                                         |
|         |                                                                                          |
|         +---------------------------------------+----------------------------------+               |
|         |                                       |                                  |               |
|         v                                       v                                  v               |
|  [ DATABASE TIER ]                     [ LOCAL SECURE STORAGE ]           [ EXTERNAL SERVICES ]    |
|  MySQL 8.0 (InnoDB)                    backend/storage/receipts/          - Google OAuth 2.0       |
|  13 Relational Tables (UTC 'Z')        Hashed UUID file names             - Gmail API v1 (readonly)|
|  Foreign Key Cascades                  Path traversal sanitized           - Cloud Pub/Sub Webhooks |
|  Encrypted Tokens (AES-256-CBC)                                           - Google Gemini Flash API|
|                                                                           - open.er-api.com FX     |
+----------------------------------------------------------------------------------------------------+
\`\`\`

### Data Flow Execution Sequence
1. **User Interaction:** The user interacts with the React 18 single-page application.
2. **Client-Side Interception:** \`apiClient.js\` inspects the in-memory/localStorage access token. If the token is within 30 seconds of expiration, it pauses outgoing requests and triggers an atomic token refresh using the \`subsense_refresh\` HttpOnly cookie.
3. **Perimeter Inspection:** The request reaches Express. Reverse proxy headers are evaluated, security headers (nosniff, DENY, HSTS) are applied, CORS origins are matched, and IP rate limiters check for abuse.
4. **Authentication Middleware:** \`authMiddleware.js\` verifies the JWT cryptographic signature, confirms the user exists in MySQL, checks if the password was changed after token issuance, and verifies the session is active in the \`sessions\` table.
5. **Business Logic Execution:** The route handler delegates processing to specialized domain services (e.g. \`gmailSyncService.js\`, \`subscriptionDetector.js\`, or \`receiptExtractionService.js\`).
6. **Data Persistence:** Queries run against MySQL 8.0 through connection pooling (\`mysql2/promise\`) with parameterized SQL bindings preventing injection.
7. **External Service Invocation:** When external APIs are called (Google Gmail, Google Gemini, Open Exchange Rates), calls are paced with exponential backoff and error handlers that gracefully degrade to local cached data upon failure.

---

# CHAPTER 8: FRONTEND ARCHITECTURE & REACT COMPONENT HIERARCHY

### 1. Application Component Hierarchy Tree
\`\`\`
App.jsx (Root)
│
├── AuthProvider (context/AuthContext.jsx)
└── CurrencyProvider (context/CurrencyContext.jsx)
    └── Routes (react-router-dom v7)
        │
        ├── Public Routes:
        │   ├── / -> HomeLanding.jsx (Hero, Features, SocialIcons, Footer)
        │   ├── /login -> Login.jsx (Credentials form, Google OAuth CTA, Lockout UI)
        │   ├── /register -> Register.jsx (Password validation meter, Verification notice)
        │   ├── /verify-email -> VerifyEmail.jsx (Token validation, resend action)
        │   ├── /forgot-password -> ForgotPassword.jsx (Email dispatch)
        │   ├── /reset-password -> ResetPassword.jsx (Password reset form)
        │   ├── /google-success -> GoogleSuccess.jsx (Token extraction from URL)
        │   ├── /terms -> Terms.jsx & /privacy -> Privacy.jsx (Legal compliance)
        │
        ├── Protected Onboarding Routes:
        │   ├── /connect-gmail -> ConnectGmail.jsx (OAuth permission grant, Skip for now)
        │   └── /gmail-connected -> GmailConnected.jsx (Initial sync trigger & success animation)
        │
        └── Protected Shell Route:
            └── element={<Dashboard />} (pages/Dashboard.jsx)
                ├── Sidebar.jsx (Collapsible navigation, Mobile backdrop, Logout)
                ├── DashboardHeader.jsx (Breadcrumb title, Active account pill)
                │
                └── <Outlet context={{ dashboard, refreshDashboard, selectedAccount... }} />
                    │
                    ├── /dashboard -> DashboardMain.jsx
                    │   ├── SummaryCards.jsx (Total spend, Subscriptions count, One-time count)
                    │   ├── SmartAlerts.jsx (Price hike warnings, renewal reminders)
                    │   ├── CrossSourceMatchBanner.jsx (Duplicate subscription alerts)
                    │   ├── SpendingChart.jsx (Monthly Recharts bar graph)
                    │   ├── PaymentPieChart.jsx (Category breakdown)
                    │   ├── UpcomingRenewals.jsx (Renewal cards with day countdown)
                    │   ├── ActiveSubscriptions.jsx (Quick subscription grid)
                    │   └── RecentActivity.jsx (Chronological transaction feed)
                    │
                    ├── /payments -> PaymentsHistory.jsx
                    │   ├── SearchBar.jsx (Text search by vendor, category, date)
                    │   ├── PaymentTable.jsx (Paginated table, Source badges, Status pills)
                    │   ├── ExportButtons.jsx (Export to PDF & CSV)
                    │   └── ReceiptUploadModal.jsx (Drag-and-drop receipt parser)
                    │
                    ├── /subscriptions -> SubscriptionsList.jsx
                    │   ├── AddSubscriptionModal.jsx (Manual entry form)
                    │   ├── MatchReviewModal.jsx (Merge duplicate subscriptions)
                    │   └── SubscriptionsTable (Cadence, renewal date, action dropdown)
                    │
                    ├── /analytics -> Analytics.jsx
                    │   ├── MonthlyTrend.jsx (6-month comparative trajectory)
                    │   ├── SubscriptionCategoryChart.jsx (Entertainment vs Software vs Utilities)
                    │   └── TopServices.jsx (Ranked highest spending merchants)
                    │
                    ├── /insights -> Insights.jsx
                    │   ├── AIInsights.jsx (Gemini Financial Advisor Q&A chat)
                    │   └── AIRecommendations.jsx (Leak Score 0-100 card, Unused candidates)
                    │
                    ├── /settings -> Settings.jsx
                    │   ├── ConnectedAccountsManager (Multi-inbox switcher, Disconnect)
                    │   ├── CurrencySelector.jsx (Base currency changer, Add Custom Currency)
                    │   ├── SessionManager (List active device sessions, Revoke device)
                    │   ├── ChangePasswordForm (Secure current/new password inputs)
                    │   └── DangerZone (Delete scanned data, Delete account with confirmation)
                    │
                    └── /notifications -> Notifications.jsx
                        ├── NotificationBell.jsx (Unread count badge)
                        └── NotificationsList (Mark read, Mark all as read, Delete)
\`\`\`

### 2. State Management & Hooks
- **AuthContext (\`frontend/src/context/AuthContext.jsx\`):**
  Maintains user identity (\`user\`, \`token\`, \`isGmailConnected\`, \`isAuthenticated\`). Subscribes to custom browser window events:
  - \`subsense-token-refreshed\`: Updates access token in state without full page reload.
  - \`subsense-session-expired\`: Clears authentication state and routes user to \`/login?error=session_expired\`.
- **CurrencyContext (\`frontend/src/context/CurrencyContext.jsx\`):**
  Maintains active \`baseCurrency\` (defaults to INR '₹'). Manages live conversion rates fetched from \`/api/fx/rates\`, custom user currencies, and formatting helpers (\`formatCurrency(amount, currency)\`).
- **Outlet Context Pattern (\`Dashboard.jsx\`):**
  The top-level \`Dashboard.jsx\` executes the unified \`getDashboard(selectedAccount, baseCurrency)\` API call once. It distributes data seamlessly to all child routes via React Router's \`useOutletContext()\`. When any child component modifies data (e.g. adds a subscription, uploads a receipt, or switches connected accounts), it calls \`refreshDashboard()\` to trigger an optimistic refresh.
- **Custom Hook \`useAuth\` (\`frontend/src/hooks/useAuth.js\`):**
  Provides convenient access to the AuthContext values, authentication state, login, and logout methods.

---

# CHAPTER 9: BACKEND ARCHITECTURE, MIDDLEWARE & WORKER SERVICES

### 1. Directory Structure of Backend
\`\`\`
backend/
├── Dockerfile                   # Production container definition
├── nodemon.json                 # Development hot-reloader configuration
├── package.json                 # Dependencies and test suite scripts
├── database/
│   └── schema.sql               # Base database schema definition
├── storage/
│   └── receipts/                # Local encrypted/hashed receipt files
├── scripts/
│   ├── generate_production_audit_pdf.js
│   ├── setup_pubsub_tunnel.js
│   └── test_email_delivery.js
└── src/
    ├── server.js                # Server entrypoint, DB init & environment validation
    ├── app.js                   # Express application setup, security headers & CORS
    ├── config/
    │   ├── db.js                # MySQL2 connection pool & automated schema upgrades
    │   └── googleOAuth.js       # Google OAuth2Client factory
    ├── middleware/
    │   └── middleware.js        # JWT verification & active session validation
    ├── routes/
    │   ├── authRoutes.js        # Register, login, session rotation, reset password
    │   ├── googleAuthRoutes.js  # Google Sign-In callback & safe account linking
    │   ├── gmailRoutes.js       # Gmail connect, sync, status, Pub/Sub webhook
    │   ├── paymentRoutes.js     # Unified dashboard, payments CRUD, original email URL
    │   ├── subscriptionRoutes.js# Subscriptions CRUD, sources/status, cross-source matches
    │   ├── receiptRoutes.js     # Multipart receipt upload, AI OCR extraction & persistence
    │   ├── aiRoutes.js          # Gemini GenAI financial advisor endpoint
    │   ├── fxRoutes.js          # Live exchange rates & custom currencies CRUD
    │   └── notificationRoutes.js# In-app notifications & Web Push VAPID endpoints
    ├── services/
    │   ├── aiService.js         # Gemini 3.5 Flash chat & deterministic local fallback
    │   ├── emailService.js      # Nodemailer SMTP provider with simulated offline mode
    │   ├── fxService.js         # Live exchange rate caching & portfolio conversion
    │   ├── gmailBackgroundSync.js # Multi-inbox polling worker with adaptive pacing
    │   ├── gmailServices.js     # Gmail API v1 interaction, MIME parsing, watch setup
    │   ├── gmailSyncService.js  # User synchronization orchestration & error handlers
    │   ├── notificationService.js # Notification insertion & deduplication
    │   ├── receiptExtractionService.js # Multimodal Gemini Vision + pdf-parse v2 OCR
    │   ├── sourceConnectionService.js  # Source statuses (Google Play, Apple, Gmail)
    │   ├── subscriptionDetector.js    # Rule-based heuristic classification engine
    │   ├── subscriptionService.js     # Subscriptions business logic
    │   ├── webPushService.js          # VAPID browser push sender
    │   └── sourceAdapters/            # Extensible multi-source adapter architecture
    │       ├── BaseSourceAdapter.js
    │       ├── GmailSourceAdapter.js
    │       ├── GooglePlaySourceAdapter.js
    │       ├── AppleSourceAdapter.js
    │       ├── ManualSourceAdapter.js
    │       └── index.js
    └── utils/
        ├── accountFilter.js           # Multi-inbox account isolation WHERE clauses
        ├── authSecurity.js            # Password complexity validator & token hashers
        ├── crossSourceMatcher.js      # Jaccard token similarity matching algorithm
        ├── encryption.js              # AES-256-CBC token encryption/decryption
        ├── gmailErrors.js             # Quota, auth-expired & network error classifiers
        ├── gmailUrlHelper.js          # Deep links to original Gmail messages
        ├── merchantNormalizer.js      # Algorithmic merchant name normalization
        ├── oauthStateManager.js       # Anti-CSRF signed state tokens & nonce cache
        ├── paymentDeduplication.js    # Duplicate payment record merging
        ├── pubsubConfig.js            # Google Cloud Pub/Sub configuration parser
        ├── sessionHelper.js           # Session creation, cookie headers & rotation
        ├── subscriptionGroups.js      # Merchant group aggregator for analytics
        └── subscriptionIntelligence.js# Leak Score formula (0-100) & unused evidence
\`\`\`

### 2. Startup Lifecycle & Defensive Initialization (\`server.js\`)
When \`npm start\` or \`node src/server.js\` runs:
1. \`validateEnvironmentSecurity()\`: Checks that critical secrets are set. In production mode (\`NODE_ENV=production\`), it asserts that \`JWT_SECRET\` has at least 32 characters, \`ENCRYPTION_KEY\` is configured (32 bytes or 64 hex characters), and warns if \`FRONTEND_URL\` points to localhost.
2. \`initializeDatabase()\`: Acquires a connection from the pool, creates all 13 tables idempotently using \`CREATE TABLE IF NOT EXISTS\`, evaluates existing column names using \`SHOW COLUMNS\`, applies non-destructive \`ALTER TABLE\` migrations, and creates necessary unique composite indexes.
3. \`validateEmailConfig()\`: Checks SMTP credentials. If absent in development, it logs a warning and enters **Simulated Email Mode** (allowing registration and password reset to proceed without crashing).
4. \`app.listen(PORT)\`: Binds Express to the network port.
5. \`startBackgroundSync()\`: Launches the autonomous background sync worker in a non-blocking background loop.

---

# CHAPTER 10: DATABASE ARCHITECTURE, RELATIONAL SCHEMA & STORAGE

The database is built on **MySQL 8.0** using the **InnoDB storage engine** and \`utf8mb4_unicode_ci\` character encoding (supporting multi-byte unicode, emojis, and international currency symbols like ₹, €, £, ¥).

### Complete Table Specifications

#### 1. \`users\` (Master Identity Entity)
| Column Name | Data Type | Modifiers | Description |
| :--- | :--- | :--- | :--- |
| **id** | BIGINT UNSIGNED | AUTO_INCREMENT, PRIMARY KEY | Unique user account identifier |
| **name** | VARCHAR(120) | NOT NULL | User's full display name |
| **email** | VARCHAR(255) | NOT NULL, UNIQUE KEY | Account email address (lowercase normalized) |
| **password_hash** | VARCHAR(255) | NULL | bcrypt hash (NULL for Google-only sign-ins) |
| **google_id** | VARCHAR(255) | NULL, UNIQUE KEY | Google Subject Identity ID |
| **profile_picture** | TEXT | NULL | URL to Google avatar or uploaded profile photo |
| **refresh_token_encrypted**| TEXT | NULL | Legacy/cached AES-256 encrypted Gmail refresh token |
| **gmail_email** | VARCHAR(255) | NULL | Primary active Gmail address linked to user |
| **gmail_last_synced_at** | TIMESTAMP | NULL | Timestamp of last successful mailbox scan |
| **gmail_sync_status** | VARCHAR(30) | NOT NULL DEFAULT 'idle' | Status: 'idle', 'active', 'error', 'disconnected' |
| **gmail_last_error** | TEXT | NULL | Human-readable explanation of last sync failure |
| **email_verified** | TINYINT(1) | NOT NULL DEFAULT 0 | 1 = verified, 0 = pending email verification |
| **failed_login_attempts** | TINYINT UNSIGNED| NOT NULL DEFAULT 0 | Counter for brute-force rate limiting (max 5) |
| **locked_until** | DATETIME | NULL | Timestamp until which account login is blocked |
| **password_changed_at** | DATETIME | NULL | Timestamp of last password change (invalidates prior JWTs)|
| **base_currency** | VARCHAR(10) | NOT NULL DEFAULT 'INR' | User's preferred portfolio reporting currency |
| **browser_notifications_enabled**| TINYINT(1)| NOT NULL DEFAULT 1 | Push notification opt-in toggle |
| **created_at** | TIMESTAMP | NOT NULL DEFAULT CURRENT_TIMESTAMP | Account creation timestamp |
| **updated_at** | TIMESTAMP | NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP | Last modification |

#### 2. \`sessions\` (Active Device Session Table)
| Column Name | Data Type | Modifiers | Description |
| :--- | :--- | :--- | :--- |
| **id** | CHAR(36) | PRIMARY KEY | UUID v4 session identifier (sid in JWT) |
| **user_id** | BIGINT UNSIGNED | NOT NULL, FK -&gt; users(id) ON DELETE CASCADE | Session owner |
| **refresh_token_hash**| CHAR(64) | NOT NULL | SHA-256 hash of refresh token secret |
| **device_name** | VARCHAR(160) | NULL | Parsed device name (e.g. 'Chrome on Windows') |
| **ip_address** | VARCHAR(64) | NULL | Client IP address at login/rotation |
| **user_agent** | VARCHAR(512) | NULL | Browser User-Agent string |
| **last_used_at** | DATETIME | NOT NULL | Timestamp of last session activity |
| **expires_at** | DATETIME | NOT NULL | Absolute session expiration (30 days) |
| **revoked_at** | DATETIME | NULL | Timestamp when session was explicitly revoked |

#### 3. \`payments\` (Financial Transactions Table)
| Column Name | Data Type | Modifiers | Description |
| :--- | :--- | :--- | :--- |
| **id** | BIGINT UNSIGNED | AUTO_INCREMENT, PRIMARY KEY | Unique payment transaction record ID |
| **user_id** | BIGINT UNSIGNED | NOT NULL, FK -&gt; users(id) ON DELETE CASCADE | Transaction owner |
| **payment_type** | VARCHAR(30) | NOT NULL DEFAULT 'one_time_payment' | 'subscription', 'one_time_payment', 'needs_review'|
| **service_name** | VARCHAR(255) | NOT NULL DEFAULT 'Unknown'| Raw display merchant name (e.g. 'Netflix India') |
| **normalized_merchant**| VARCHAR(255)| NULL | Canonical normalized brand key (e.g. 'netflix') |
| **amount** | DECIMAL(12,2) | NOT NULL DEFAULT 0.00 | Confirmed payment amount |
| **currency** | VARCHAR(10) | NOT NULL DEFAULT 'INR' | 3-letter currency code (INR, USD, EUR, GBP) |
| **billing_cycle** | VARCHAR(50) | NULL | Cadence: 'monthly', 'yearly', 'quarterly', 'weekly'|
| **next_billing_date** | DATE | NULL | Projected or parsed next renewal date |
| **payment_id** | VARCHAR(255) | NULL | Gateway transaction ID (e.g. pay_..., pi_..., UTR) |
| **email_id** | VARCHAR(255) | NULL | Gmail message ID from which payment was extracted |
| **source** | VARCHAR(30) | NOT NULL DEFAULT 'gmail' | Ingestion source: 'gmail', 'manual', 'receipt' |
| **source_id** | VARCHAR(255) | NULL | Unique identifier within source domain |
| **category** | VARCHAR(80) | NOT NULL DEFAULT 'Other' | Category: 'SUBSCRIPTION', 'ONE_TIME', 'NEEDS_REVIEW'|
| **confidence** | TINYINT UNSIGNED| NOT NULL DEFAULT 80 | Classification confidence score (0 to 100) |
| **gmail_account_email**| VARCHAR(255)| NULL | Connected Gmail address that received the invoice |
| **gmail_connection_id**| BIGINT UNSIGNED| NULL | Foreign key reference to \`gmail_connections.id\` |
| **payment_date** | DATETIME | NULL | Actual timestamp when charge was incurred |
| **created_at** | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | Ingestion timestamp |
| **Indexes** | UNIQUE KEY | \`payments_user_source_id_unique (user_id, source, source_id)\` | Prevents duplicate insertion |
| **Indexes** | UNIQUE KEY | \`payments_user_email_unique (user_id, email_id)\` | Prevents duplicate Gmail emails |

#### 4. \`subscriptions\` (Consolidated Recurring Entities Table)
| Column Name | Data Type | Modifiers | Description |
| :--- | :--- | :--- | :--- |
| **id** | BIGINT UNSIGNED | AUTO_INCREMENT, PRIMARY KEY | Unique subscription entity ID |
| **user_id** | BIGINT UNSIGNED | NOT NULL, FK -&gt; users(id) ON DELETE CASCADE | Subscription owner |
| **service_name** | VARCHAR(255) | NOT NULL | Display name of subscription |
| **normalized_merchant**| VARCHAR(255)| NOT NULL | Unique brand identifier per user |
| **amount** | DECIMAL(12,2) | NOT NULL DEFAULT 0.00 | Recurring renewal charge amount |
| **currency** | VARCHAR(10) | NOT NULL DEFAULT 'INR' | Billing currency |
| **billing_cycle** | VARCHAR(50) | NULL | Cadence: 'monthly', 'yearly', 'quarterly' |
| **next_billing_date** | DATE | NULL | Confirmed or calculated next billing date |
| **status** | VARCHAR(20) | NOT NULL DEFAULT 'active'| Subscription status: 'active', 'paused', 'cancelled'|
| **source** | VARCHAR(30) | NOT NULL DEFAULT 'gmail' | Primary ingestion channel |
| **source_id** | VARCHAR(255) | NULL | Source identifier |
| **last_payment_date** | DATETIME | NULL | Timestamp of most recent detected payment |
| **confidence** | TINYINT UNSIGNED| NOT NULL DEFAULT 90 | Confidence score of recurring classification |
| **Indexes** | UNIQUE KEY | \`subscriptions_user_merchant_unique (user_id, normalized_merchant)\` | One active record per brand |

#### 5. \`gmail_connections\` (Multi-Inbox Isolation Table)
Stores individual connected Gmail accounts per user. Supports multiple active mailboxes while preserving AES-256 encrypted refresh tokens, synchronization state, Google Cloud Pub/Sub watch expiration timestamps, and sync error messages.

#### 6. \`receipts\` (Uploaded Invoices & Documents Table)
Stores metadata for receipts uploaded via \`POST /api/receipts/upload\`. Stores \`original_filename\`, \`storage_path\`, \`mime_type\`, \`file_size\`, SHA-256 \`file_hash\` (indexed with \`user_id\` to instantly reject duplicate uploads), extracted structured JSON data, \`invoice_reference\`, and link foreign keys (\`saved_subscription_id\`, \`saved_payment_id\`).

#### 7. Remaining Relational Tables:
- \`source_connections\`: Dynamic status for Google Play, Apple App Store, and Manual source adapters.
- \`notifications\`: In-app alert entities with \`dedup_key\` to prevent duplicate warnings.
- \`push_subscriptions\`: Web Push VAPID endpoints (\`endpoint\`, \`p256dh\`, \`auth\`).
- \`exchange_rates\`: Live cached currency conversion rates (\`base_currency\`, \`target_currency\`, \`rate\`).
- \`user_currencies\`: Custom user-defined ISO or fiat currencies with manual override rates.
- \`email_verification_tokens\` & \`password_reset_tokens\`: SHA-256 hashed ephemeral security tokens with strict expiration.
`;
