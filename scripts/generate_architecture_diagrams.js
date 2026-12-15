// scripts/generate_architecture_diagrams.js
const fs = require('fs');
const path = require('path');

const targetDir = path.join(__dirname, '..', 'documentation', 'SubSense_AI_Architecture_Diagrams');
if (!fs.existsSync(targetDir)) {
  fs.mkdirSync(targetDir, { recursive: true });
}

// 1. Overall System Architecture SVG
const svg1 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 850" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <defs>
    <filter id="shadow" x="-5%" y="-5%" width="110%" height="110%">
      <feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="#000" flood-opacity="0.4"/>
    </filter>
  </defs>

  <rect x="30" y="25" width="1140" height="70" rx="12" fill="#1e293b" stroke="#334155" stroke-width="1.5" filter="url(#shadow)"/>
  <text x="60" y="58" font-size="24" font-weight="bold" fill="#f8fafc">SubSense AI — Complete End-to-End System Architecture</text>
  <text x="60" y="80" font-size="13" fill="#94a3b8">Multi-Tier Micro-Modular Architecture | Client Layer • Reverse Proxy • Application Server • Database • External APIs</text>

  <!-- LAYER 1: CLIENT TIER (FRONTEND) -->
  <rect x="30" y="115" width="260" height="690" rx="12" fill="#1e293b" stroke="#6366f1" stroke-width="2" filter="url(#shadow)"/>
  <rect x="30" y="115" width="260" height="42" rx="12" fill="#4f46e5"/>
  <text x="50" y="142" font-size="16" font-weight="bold" fill="#ffffff">Client Layer (React 18 SPA)</text>

  <g transform="translate(45, 175)">
    <rect width="230" height="55" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="24" font-size="13" font-weight="bold" fill="#38bdf8">Vite 8 + React Router v7</text>
    <text x="15" y="44" font-size="11" fill="#94a3b8">AppRoutes, ProtectedRoute</text>
  </g>
  <g transform="translate(45, 240)">
    <rect width="230" height="65" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Context Providers</text>
    <text x="15" y="40" font-size="11" fill="#f8fafc">• AuthContext (Session state)</text>
    <text x="15" y="56" font-size="11" fill="#f8fafc">• CurrencyContext (Multi-currency)</text>
  </g>
  <g transform="translate(45, 315)">
    <rect width="230" height="80" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Dashboard Views &amp; Outlet</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• DashboardMain, PaymentsHistory</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• SubscriptionsList, Analytics</text>
    <text x="15" y="72" font-size="11" fill="#cbd5e1">• AI Insights &amp; Recommendations</text>
  </g>
  <g transform="translate(45, 405)">
    <rect width="230" height="65" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Visualizations (Recharts)</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• SpendingChart &amp; CategoryPie</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• MonthlyTrend &amp; TopServices</text>
  </g>
  <g transform="translate(45, 480)">
    <rect width="230" height="65" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Interactive Modals</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• ReceiptUploadModal (5MB limit)</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• AddSubscription &amp; AddCurrency</text>
  </g>
  <g transform="translate(45, 555)">
    <rect width="230" height="85" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">API Client &amp; Interceptors</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• apiClient.js (Fetch wrapper)</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• Token refresh deduplication</text>
    <text x="15" y="72" font-size="11" fill="#cbd5e1">• Auto 401 retry &amp; Bearer injection</text>
  </g>
  <g transform="translate(45, 650)">
    <rect width="230" height="65" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Security &amp; Storage</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• Access token in memory/storage</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• HttpOnly cookie for refresh</text>
  </g>

  <!-- LAYER 2: APPLICATION & BACKEND TIER -->
  <rect x="330" y="115" width="480" height="690" rx="12" fill="#1e293b" stroke="#0ea5e9" stroke-width="2" filter="url(#shadow)"/>
  <rect x="330" y="115" width="480" height="42" rx="12" fill="#0284c7"/>
  <text x="350" y="142" font-size="16" font-weight="bold" fill="#ffffff">Backend API Server (Node.js + Express 5)</text>

  <g transform="translate(350, 175)">
    <rect width="440" height="70" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Security Headers &amp; Reverse Proxy Trust</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">app.disable('x-powered-by') | trust proxy 1 | HSTS | X-Content-Type-Options: nosniff</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">CORS Whitelist | express-rate-limit (loginLimit, emailLimit, refreshLimit, syncLimit)</text>
  </g>

  <g transform="translate(350, 255)">
    <rect width="440" height="85" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">Authentication &amp; Session Engine</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• authMiddleware.js: JWT verification + password_changed_at check</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• sessionHelper.js: UUID sessions, SHA-256 token hashing, rotateSession()</text>
    <text x="15" y="72" font-size="11" fill="#cbd5e1">• Replay attack detection &amp; automatic revocation of compromised tokens</text>
  </g>

  <g transform="translate(350, 350)">
    <rect width="440" height="110" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">API Route Handlers (38 Active Endpoints)</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">/api/auth: register, login, refresh, verify-email, reset-password, sessions</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">/api/gmail: status, accounts, select-account, sync, webhook, pubsub-config</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">/api/payments: dashboard, summary, subscriptions, one-time, original-email</text>
    <text x="15" y="90" font-size="11" fill="#cbd5e1">/api/subscriptions: CRUD, sources/status, sync/:source, matches (dedup)</text>
    <text x="15" y="104" font-size="11" fill="#cbd5e1">/api/receipts: upload (multer), :id/save, file download | /api/fx, /api/notifications</text>
  </g>

  <g transform="translate(350, 470)">
    <rect width="440" height="135" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#10b981">Intelligent Processing Services</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• subscriptionDetector.js: Regex &amp; keyword engine (One-Time vs Subscriptions)</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• receiptExtractionService.js: Gemini 3.5 Flash Vision + pdf-parse v2 fallback</text>
    <text x="15" y="72" font-size="11" fill="#cbd5e1">• merchantNormalizer.js: Algorithmic cleaning (Netflix India -&gt; netflix)</text>
    <text x="15" y="88" font-size="11" fill="#cbd5e1">• crossSourceMatcher.js: Multi-attribute confidence matching (0-95%)</text>
    <text x="15" y="104" font-size="11" fill="#cbd5e1">• subscriptionIntelligence.js: Leak Score (0-100), unused subscription evidence</text>
    <text x="15" y="120" font-size="11" fill="#cbd5e1">• fxService.js: Live rates cache, user custom currencies, conversion logic</text>
  </g>

  <g transform="translate(350, 615)">
    <rect width="440" height="80" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#f59e0b">Background Workers &amp; Security Utilities</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• gmailBackgroundSync.js: Multi-inbox polling worker with pacing delay</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• encryption.js: AES-256-CBC token encryption with unique random IV</text>
    <text x="15" y="72" font-size="11" fill="#cbd5e1">• oauthStateManager.js: Anti-CSRF signed state tokens with memory nonce cache</text>
  </g>

  <!-- LAYER 3: DATABASE & STORAGE TIER -->
  <rect x="850" y="115" width="320" height="330" rx="12" fill="#1e293b" stroke="#10b981" stroke-width="2" filter="url(#shadow)"/>
  <rect x="850" y="115" width="320" height="42" rx="12" fill="#059669"/>
  <text x="870" y="142" font-size="16" font-weight="bold" fill="#ffffff">Database &amp; Storage (MySQL 8)</text>

  <g transform="translate(865, 175)">
    <rect width="290" height="255" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="24" font-size="13" font-weight="bold" fill="#38bdf8">MySQL Connection Pool (mysql2/promise)</text>
    <text x="15" y="44" font-size="11" fill="#cbd5e1">• UTC Timezone ('Z') enforcing zero AM/PM shifts</text>
    <text x="15" y="60" font-size="11" fill="#cbd5e1">• Connection limit: 10, connectTimeout: 10s</text>
    <text x="15" y="80" font-size="12" font-weight="bold" fill="#10b981">13 Relational Database Tables:</text>
    <text x="15" y="98" font-size="11" fill="#cbd5e1">1. users (Profile, password_hash, lockout)</text>
    <text x="15" y="114" font-size="11" fill="#cbd5e1">2. sessions (UUID PK, refresh_token_hash)</text>
    <text x="15" y="130" font-size="11" fill="#cbd5e1">3. payments (Financial records &amp; email_id)</text>
    <text x="15" y="146" font-size="11" fill="#cbd5e1">4. subscriptions (Recurring entities &amp; cadence)</text>
    <text x="15" y="162" font-size="11" fill="#cbd5e1">5. gmail_connections (Multi-inbox credentials)</text>
    <text x="15" y="178" font-size="11" fill="#cbd5e1">6. source_connections (Google Play, Apple)</text>
    <text x="15" y="194" font-size="11" fill="#cbd5e1">7. receipts (Uploaded invoice files &amp; SHA-256)</text>
    <text x="15" y="210" font-size="11" fill="#cbd5e1">8. notifications &amp; push_subscriptions</text>
    <text x="15" y="226" font-size="11" fill="#cbd5e1">9. user_currencies &amp; exchange_rates</text>
    <text x="15" y="242" font-size="11" fill="#cbd5e1">10. email_verification &amp; reset_tokens</text>
  </g>

  <!-- LAYER 4: EXTERNAL CLOUD SERVICES -->
  <rect x="850" y="475" width="320" height="330" rx="12" fill="#1e293b" stroke="#f59e0b" stroke-width="2" filter="url(#shadow)"/>
  <rect x="850" y="475" width="320" height="42" rx="12" fill="#d97706"/>
  <text x="870" y="502" font-size="16" font-weight="bold" fill="#ffffff">External Cloud Integrations</text>

  <g transform="translate(865, 535)">
    <rect width="290" height="52" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#38bdf8">Google Identity Services (OAuth 2.0)</text>
    <text x="15" y="38" font-size="10.5" fill="#cbd5e1">OpenID Connect user authentication &amp; email profile</text>
  </g>
  <g transform="translate(865, 595)">
    <rect width="290" height="52" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#38bdf8">Google Gmail API v1 (REST)</text>
    <text x="15" y="38" font-size="10.5" fill="#cbd5e1">gmail.readonly scope for receipt &amp; invoice queries</text>
  </g>
  <g transform="translate(865, 655)">
    <rect width="290" height="52" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#38bdf8">Google Cloud Pub/Sub Webhooks</text>
    <text x="15" y="38" font-size="10.5" fill="#cbd5e1">Real-time push notifications on incoming receipts</text>
  </g>
  <g transform="translate(865, 715)">
    <rect width="290" height="75" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#38bdf8">Google Gemini GenAI &amp; Live FX</text>
    <text x="15" y="38" font-size="10.5" fill="#cbd5e1">• Gemini 3.5 Flash-Lite multimodal reasoning</text>
    <text x="15" y="54" font-size="10.5" fill="#cbd5e1">• open.er-api.com live exchange rates</text>
    <text x="15" y="68" font-size="10.5" fill="#cbd5e1">• Web Push VAPID push notification delivery</text>
  </g>
</svg>`;

// 2. Frontend Backend Communication SVG
const svg2 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 700" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <rect x="25" y="20" width="1050" height="60" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="45" y="56" font-size="20" font-weight="bold" fill="#f8fafc">SubSense AI — Frontend to Backend Communication Protocol</text>

  <!-- Left: React Frontend -->
  <rect x="30" y="100" width="300" height="560" rx="12" fill="#1e293b" stroke="#6366f1" stroke-width="2"/>
  <rect x="30" y="100" width="300" height="40" rx="12" fill="#4f46e5"/>
  <text x="50" y="126" font-size="15" font-weight="bold" fill="#fff">React Frontend (Browser)</text>

  <g transform="translate(45, 160)">
    <rect width="270" height="75" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">1. User Action Triggers Request</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Dashboard load / Tab click</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Sync Gmail / Upload receipt</text>
  </g>
  <g transform="translate(45, 255)">
    <rect width="270" height="85" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">2. apiClient.js Interceptor</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Checks token expiry (30s buffer)</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• If expired, calls refreshAccessToken()</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">• Injects Authorization: Bearer &lt;JWT&gt;</text>
  </g>
  <g transform="translate(45, 360)">
    <rect width="270" height="75" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">3. Transparent 401 Recovery</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• If 401 returned, single refresh call</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Replays pending original request</text>
  </g>
  <g transform="translate(45, 455)">
    <rect width="270" height="85" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">4. UI State Updates</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Optimistic updates &amp; loading spinner</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Outlet context updates child views</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">• Dispatches session expiry event</text>
  </g>

  <!-- Middle: Network & Security Tunnel -->
  <rect x="360" y="100" width="380" height="560" rx="12" fill="#1e293b" stroke="#0ea5e9" stroke-width="2"/>
  <rect x="360" y="100" width="380" height="40" rx="12" fill="#0284c7"/>
  <text x="380" y="126" font-size="15" font-weight="bold" fill="#fff">Network &amp; Security Transit</text>

  <g transform="translate(375, 160)">
    <rect width="350" height="100" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#10b981">Dual-Token Credential Security</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Short-lived JWT (15m/7d): in Auth Header</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Long-lived Refresh Token: in HttpOnly Cookie</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">• SameSite: Lax, Secure in production</text>
    <text x="15" y="90" font-size="11" fill="#cbd5e1">• Cookie inaccessible to JavaScript (XSS Immune)</text>
  </g>
  <g transform="translate(375, 280)">
    <rect width="350" height="95" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#10b981">Perimeter Defense &amp; Rate Limiting</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• CORS: Exact Origin Whitelist matching</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• loginLimit: 15 attempts / 15 mins</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">• refreshLimit: 30 / 15m | syncLimit: 10 / 15m</text>
    <text x="15" y="90" font-size="11" fill="#cbd5e1">• Body size capped at 250kb (5MB for multer)</text>
  </g>
  <g transform="translate(375, 395)">
    <rect width="350" height="110" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="12" font-weight="bold" fill="#10b981">Standard HTTP Security Headers</text>
    <text x="15" y="40" font-size="11" fill="#cbd5e1">• X-Content-Type-Options: nosniff</text>
    <text x="15" y="56" font-size="11" fill="#cbd5e1">• X-Frame-Options: DENY (Anti-Clickjacking)</text>
    <text x="15" y="72" font-size="11" fill="#cbd5e1">• Strict-Transport-Security: max-age=31536000</text>
    <text x="15" y="88" font-size="11" fill="#cbd5e1">• Referrer-Policy: strict-origin-when-cross-origin</text>
    <text x="15" y="102" font-size="11" fill="#cbd5e1">• Permissions-Policy: camera=(), mic=()</text>
  </g>

  <!-- Right: Express Backend Controllers -->
  <rect x="770" y="100" width="300" height="560" rx="12" fill="#1e293b" stroke="#10b981" stroke-width="2"/>
  <rect x="770" y="100" width="300" height="40" rx="12" fill="#059669"/>
  <text x="790" y="126" font-size="15" font-weight="bold" fill="#fff">Express 5 Route Controllers</text>

  <g transform="translate(785, 160)">
    <rect width="270" height="75" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">1. authMiddleware Execution</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Verifies JWT cryptographic signature</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Validates sid session in DB &amp; pwd timestamp</text>
  </g>
  <g transform="translate(785, 255)">
    <rect width="270" height="85" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">2. Account Isolation Filter</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Enforces user_id = req.user.id</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Prevents IDOR &amp; cross-tenant leaks</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">• Filters by selected connected account</text>
  </g>
  <g transform="translate(785, 360)">
    <rect width="270" height="75" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">3. Business Logic Services</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Deduplication &amp; Merchant Normalization</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• Live FX currency conversion</text>
  </g>
  <g transform="translate(785, 455)">
    <rect width="270" height="85" rx="8" fill="#0f172a" stroke="#334155"/>
    <text x="15" y="22" font-size="13" font-weight="bold" fill="#38bdf8">4. Structured JSON Response</text>
    <text x="15" y="42" font-size="11" fill="#cbd5e1">• Standardized schema { success, data }</text>
    <text x="15" y="58" font-size="11" fill="#cbd5e1">• HTTP Status Codes (200, 201, 400, 401, 429)</text>
    <text x="15" y="74" font-size="11" fill="#cbd5e1">• Clear, security-sanitized error codes</text>
  </g>
</svg>`;

// 3. Database ER Diagram SVG
const svg3 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 860" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <rect x="25" y="20" width="1150" height="55" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="45" y="55" font-size="20" font-weight="bold" fill="#f8fafc">SubSense AI — Relational Database Schema &amp; Entity Relationships (MySQL 8.0)</text>

  <!-- TABLE: users (Central Entity) -->
  <g transform="translate(470, 100)">
    <rect width="260" height="300" rx="8" fill="#1e293b" stroke="#6366f1" stroke-width="2"/>
    <rect width="260" height="32" rx="8" fill="#4f46e5"/>
    <text x="12" y="22" font-size="14" font-weight="bold" fill="#fff">users [Central Parent]</text>
    <text x="12" y="52" font-size="11" fill="#f8fafc"><tspan fill="#38bdf8" font-weight="bold">PK </tspan> id: BIGINT UNSIGNED</text>
    <text x="12" y="70" font-size="11" fill="#cbd5e1">name: VARCHAR(120)</text>
    <text x="12" y="88" font-size="11" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">UQ </tspan> email: VARCHAR(255)</text>
    <text x="12" y="106" font-size="11" fill="#cbd5e1">password_hash: VARCHAR(255)</text>
    <text x="12" y="124" font-size="11" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">UQ </tspan> google_id: VARCHAR(255)</text>
    <text x="12" y="142" font-size="11" fill="#cbd5e1">profile_picture: TEXT</text>
    <text x="12" y="160" font-size="11" fill="#cbd5e1">email_verified: TINYINT(1)</text>
    <text x="12" y="178" font-size="11" fill="#cbd5e1">failed_login_attempts: TINYINT</text>
    <text x="12" y="196" font-size="11" fill="#cbd5e1">locked_until: DATETIME</text>
    <text x="12" y="214" font-size="11" fill="#cbd5e1">password_changed_at: DATETIME</text>
    <text x="12" y="232" font-size="11" fill="#cbd5e1">base_currency: VARCHAR(10)</text>
    <text x="12" y="250" font-size="11" fill="#cbd5e1">refresh_token_encrypted: TEXT</text>
    <text x="12" y="268" font-size="11" fill="#cbd5e1">created_at, updated_at: TIMESTAMP</text>
  </g>

  <!-- TABLE: sessions -->
  <g transform="translate(50, 100)">
    <rect width="240" height="200" rx="8" fill="#1e293b" stroke="#0ea5e9" stroke-width="1.5"/>
    <rect width="240" height="30" rx="8" fill="#0284c7"/>
    <text x="10" y="20" font-size="13" font-weight="bold" fill="#fff">sessions</text>
    <text x="10" y="48" font-size="10.5" fill="#f8fafc"><tspan fill="#38bdf8" font-weight="bold">PK </tspan> id: CHAR(36) [UUID]</text>
    <text x="10" y="66" font-size="10.5" fill="#cbd5e1"><tspan fill="#10b981" font-weight="bold">FK </tspan> user_id -&gt; users(id)</text>
    <text x="10" y="84" font-size="10.5" fill="#cbd5e1">refresh_token_hash: CHAR(64)</text>
    <text x="10" y="102" font-size="10.5" fill="#cbd5e1">device_name: VARCHAR(160)</text>
    <text x="10" y="120" font-size="10.5" fill="#cbd5e1">ip_address: VARCHAR(64)</text>
    <text x="10" y="138" font-size="10.5" fill="#cbd5e1">user_agent: VARCHAR(512)</text>
    <text x="10" y="156" font-size="10.5" fill="#cbd5e1">last_used_at, expires_at: DATETIME</text>
    <text x="10" y="174" font-size="10.5" fill="#cbd5e1">revoked_at: DATETIME NULL</text>
  </g>

  <!-- TABLE: payments -->
  <g transform="translate(50, 340)">
    <rect width="270" height="260" rx="8" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <rect width="270" height="30" rx="8" fill="#059669"/>
    <text x="10" y="20" font-size="13" font-weight="bold" fill="#fff">payments</text>
    <text x="10" y="48" font-size="10.5" fill="#f8fafc"><tspan fill="#38bdf8" font-weight="bold">PK </tspan> id: BIGINT UNSIGNED</text>
    <text x="10" y="66" font-size="10.5" fill="#cbd5e1"><tspan fill="#10b981" font-weight="bold">FK </tspan> user_id -&gt; users(id)</text>
    <text x="10" y="84" font-size="10.5" fill="#cbd5e1">payment_type: VARCHAR(30)</text>
    <text x="10" y="102" font-size="10.5" fill="#cbd5e1">service_name, normalized_merchant</text>
    <text x="10" y="120" font-size="10.5" fill="#cbd5e1">amount: DECIMAL(12,2) | currency: (10)</text>
    <text x="10" y="138" font-size="10.5" fill="#cbd5e1">billing_cycle: (50) | next_billing_date</text>
    <text x="10" y="156" font-size="10.5" fill="#cbd5e1">source: ('gmail', 'manual', 'receipt')</text>
    <text x="10" y="174" font-size="10.5" fill="#cbd5e1">email_id, payment_id, source_id</text>
    <text x="10" y="192" font-size="10.5" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">UQ </tspan> (user_id, source, source_id)</text>
    <text x="10" y="210" font-size="10.5" fill="#cbd5e1">category, confidence, metadata (JSON)</text>
    <text x="10" y="228" font-size="10.5" fill="#cbd5e1">payment_date, created_at: TIMESTAMP</text>
  </g>

  <!-- TABLE: subscriptions -->
  <g transform="translate(880, 100)">
    <rect width="270" height="260" rx="8" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <rect width="270" height="30" rx="8" fill="#059669"/>
    <text x="10" y="20" font-size="13" font-weight="bold" fill="#fff">subscriptions</text>
    <text x="10" y="48" font-size="10.5" fill="#f8fafc"><tspan fill="#38bdf8" font-weight="bold">PK </tspan> id: BIGINT UNSIGNED</text>
    <text x="10" y="66" font-size="10.5" fill="#cbd5e1"><tspan fill="#10b981" font-weight="bold">FK </tspan> user_id -&gt; users(id)</text>
    <text x="10" y="84" font-size="10.5" fill="#cbd5e1">service_name: VARCHAR(255)</text>
    <text x="10" y="102" font-size="10.5" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">UQ </tspan> (user_id, normalized_merchant)</text>
    <text x="10" y="120" font-size="10.5" fill="#cbd5e1">amount: DECIMAL(12,2) | currency: (10)</text>
    <text x="10" y="138" font-size="10.5" fill="#cbd5e1">billing_cycle, next_billing_date</text>
    <text x="10" y="156" font-size="10.5" fill="#cbd5e1">status: ('active', 'paused', 'cancelled')</text>
    <text x="10" y="174" font-size="10.5" fill="#cbd5e1">source, source_id, gmail_account_email</text>
    <text x="10" y="192" font-size="10.5" fill="#cbd5e1">last_payment_date, last_payment_id</text>
    <text x="10" y="210" font-size="10.5" fill="#cbd5e1">confidence, metadata (JSON)</text>
    <text x="10" y="228" font-size="10.5" fill="#cbd5e1">created_at, updated_at: TIMESTAMP</text>
  </g>

  <!-- TABLE: receipts -->
  <g transform="translate(880, 390)">
    <rect width="270" height="240" rx="8" fill="#1e293b" stroke="#f59e0b" stroke-width="1.5"/>
    <rect width="270" height="30" rx="8" fill="#d97706"/>
    <text x="10" y="20" font-size="13" font-weight="bold" fill="#fff">receipts</text>
    <text x="10" y="48" font-size="10.5" fill="#f8fafc"><tspan fill="#38bdf8" font-weight="bold">PK </tspan> id: BIGINT UNSIGNED</text>
    <text x="10" y="66" font-size="10.5" fill="#cbd5e1"><tspan fill="#10b981" font-weight="bold">FK </tspan> user_id -&gt; users(id)</text>
    <text x="10" y="84" font-size="10.5" fill="#cbd5e1">original_filename, storage_path</text>
    <text x="10" y="102" font-size="10.5" fill="#cbd5e1">mime_type, file_size: BIGINT</text>
    <text x="10" y="120" font-size="10.5" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">KEY </tspan> (user_id, file_hash: CHAR(64))</text>
    <text x="10" y="138" font-size="10.5" fill="#cbd5e1">extracted_data: JSON</text>
    <text x="10" y="156" font-size="10.5" fill="#cbd5e1">merchant_name, amount, currency</text>
    <text x="10" y="174" font-size="10.5" fill="#cbd5e1">invoice_reference, payment_date</text>
    <text x="10" y="192" font-size="10.5" fill="#cbd5e1">status: ('pending','saved_sub','rejected')</text>
    <text x="10" y="210" font-size="10.5" fill="#cbd5e1">saved_subscription_id, saved_payment_id</text>
  </g>

  <!-- TABLE: gmail_connections & source_connections -->
  <g transform="translate(470, 430)">
    <rect width="260" height="190" rx="8" fill="#1e293b" stroke="#38bdf8" stroke-width="1.5"/>
    <rect width="260" height="30" rx="8" fill="#0284c7"/>
    <text x="10" y="20" font-size="13" font-weight="bold" fill="#fff">gmail_connections</text>
    <text x="10" y="48" font-size="10.5" fill="#f8fafc"><tspan fill="#38bdf8" font-weight="bold">PK </tspan> id: BIGINT UNSIGNED</text>
    <text x="10" y="66" font-size="10.5" fill="#cbd5e1"><tspan fill="#10b981" font-weight="bold">FK </tspan> user_id -&gt; users(id)</text>
    <text x="10" y="84" font-size="10.5" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">UQ </tspan> (user_id, email)</text>
    <text x="10" y="102" font-size="10.5" fill="#cbd5e1">refresh_token_encrypted: TEXT</text>
    <text x="10" y="120" font-size="10.5" fill="#cbd5e1">is_active, sync_status: ('idle','active')</text>
    <text x="10" y="138" font-size="10.5" fill="#cbd5e1">history_id, watch_expiration: TIMESTAMP</text>
    <text x="10" y="156" font-size="10.5" fill="#cbd5e1">last_synced_at, last_error: TEXT</text>
  </g>

  <!-- TABLE: notifications & tokens row at bottom -->
  <g transform="translate(50, 650)">
    <rect width="320" height="170" rx="8" fill="#1e293b" stroke="#a855f7" stroke-width="1.5"/>
    <rect width="320" height="28" rx="8" fill="#9333ea"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">notifications &amp; push_subscriptions</text>
    <text x="10" y="44" font-size="10" fill="#cbd5e1">notifications: id (PK), user_id (FK), type, title, message</text>
    <text x="10" y="60" font-size="10" fill="#cbd5e1">severity: ('info','warning','danger','success')</text>
    <text x="10" y="76" font-size="10" fill="#cbd5e1">dedup_key (UQ user_id, dedup_key), is_read: (1/0)</text>
    <text x="10" y="96" font-size="10" fill="#cbd5e1">push_subscriptions: id (PK), user_id (FK)</text>
    <text x="10" y="112" font-size="10" fill="#cbd5e1">endpoint: TEXT, p256dh, auth: VARCHAR(255)</text>
  </g>

  <g transform="translate(420, 650)">
    <rect width="360" height="170" rx="8" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <rect width="360" height="28" rx="8" fill="#059669"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">user_currencies &amp; exchange_rates</text>
    <text x="10" y="44" font-size="10" fill="#cbd5e1">user_currencies: id (PK), user_id (FK), code (e.g. 'AED')</text>
    <text x="10" y="60" font-size="10" fill="#cbd5e1">name, symbol, decimal_precision, currency_type: ('iso','custom')</text>
    <text x="10" y="76" font-size="10" fill="#cbd5e1">provider_supported: (1/0), manual_rate: DECIMAL(18,8)</text>
    <text x="10" y="96" font-size="10" fill="#cbd5e1">exchange_rates: id (PK), base_currency, target_currency</text>
    <text x="10" y="112" font-size="10" fill="#cbd5e1">rate: DECIMAL(18,8), rate_date: DATE, fetched_at: TIMESTAMP</text>
    <text x="10" y="128" font-size="10" fill="#cbd5e1"><tspan fill="#f59e0b" font-weight="bold">UQ </tspan> (base_currency, target_currency)</text>
  </g>

  <g transform="translate(830, 650)">
    <rect width="320" height="170" rx="8" fill="#1e293b" stroke="#ef4444" stroke-width="1.5"/>
    <rect width="320" height="28" rx="8" fill="#dc2626"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">email_verification &amp; reset_tokens</text>
    <text x="10" y="44" font-size="10" fill="#cbd5e1">email_verification_tokens: id (PK), user_id (FK)</text>
    <text x="10" y="60" font-size="10" fill="#cbd5e1">token_hash: CHAR(64) (UQ), expires_at (24 hrs)</text>
    <text x="10" y="80" font-size="10" fill="#cbd5e1">password_reset_tokens: id (PK), user_id (FK)</text>
    <text x="10" y="96" font-size="10" fill="#cbd5e1">token_hash: CHAR(64) (UQ), expires_at (2 hrs)</text>
    <text x="10" y="114" font-size="10" fill="#cbd5e1">source_connections: id (PK), user_id (FK), source (UQ)</text>
    <text x="10" y="130" font-size="10" fill="#cbd5e1">status: ('connected','not_connected','error')</text>
  </g>

  <!-- Connectors from users to children -->
  <line x1="470" y1="200" x2="290" y2="200" stroke="#0ea5e9" stroke-width="2" stroke-dasharray="4,4"/>
  <line x1="470" y1="360" x2="320" y2="400" stroke="#10b981" stroke-width="2"/>
  <line x1="730" y1="200" x2="880" y2="200" stroke="#10b981" stroke-width="2"/>
  <line x1="730" y1="350" x2="880" y2="450" stroke="#f59e0b" stroke-width="2"/>
  <line x1="600" y1="400" x2="600" y2="430" stroke="#38bdf8" stroke-width="2"/>
</svg>`;

// 4. Authentication Workflow SVG
const svg4 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 750" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <rect x="25" y="20" width="1050" height="55" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="45" y="55" font-size="20" font-weight="bold" fill="#f8fafc">SubSense AI — Enterprise Authentication, Security &amp; Session Management</text>

  <!-- Flow 1: Local Registration & Verification -->
  <g transform="translate(30, 95)">
    <rect width="1040" height="135" rx="10" fill="#1e293b" stroke="#6366f1" stroke-width="1.5"/>
    <text x="20" y="28" font-size="15" font-weight="bold" fill="#818cf8">Flow A: User Registration &amp; Email Verification (OWASP Compliant)</text>
    <rect x="20" y="45" width="220" height="70" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="30" y="68" font-size="11" font-weight="bold" fill="#38bdf8">1. POST /api/auth/register</text>
    <text x="30" y="86" font-size="10" fill="#cbd5e1">Validates name, email, pwd</text>
    <text x="30" y="100" font-size="10" fill="#cbd5e1">bcrypt.hash(password, 12 rounds)</text>

    <text x="250" y="85" font-size="18" fill="#6366f1">➔</text>

    <rect x="280" y="45" width="220" height="70" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="290" y="68" font-size="11" font-weight="bold" fill="#38bdf8">2. Issue Verification Token</text>
    <text x="290" y="86" font-size="10" fill="#cbd5e1">crypto.randomBytes(32)</text>
    <text x="290" y="100" font-size="10" fill="#cbd5e1">Store SHA-256 hash in DB (24h)</text>

    <text x="510" y="85" font-size="18" fill="#6366f1">➔</text>

    <rect x="540" y="45" width="220" height="70" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="550" y="68" font-size="11" font-weight="bold" fill="#38bdf8">3. Deliver SMTP Email</text>
    <text x="550" y="86" font-size="10" fill="#cbd5e1">Nodemailer sends link</text>
    <text x="550" y="100" font-size="10" fill="#cbd5e1">Simulated mode if SMTP absent</text>

    <text x="770" y="85" font-size="18" fill="#6366f1">➔</text>

    <rect x="800" y="45" width="220" height="70" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="810" y="68" font-size="11" font-weight="bold" fill="#10b981">4. Verify &amp; Activate</text>
    <text x="810" y="86" font-size="10" fill="#cbd5e1">User clicks link in browser</text>
    <text x="810" y="100" font-size="10" fill="#cbd5e1">UPDATE email_verified = 1</text>
  </g>

  <!-- Flow 2: Login with Brute-Force & Timing Attack Defenses -->
  <g transform="translate(30, 250)">
    <rect width="1040" height="150" rx="10" fill="#1e293b" stroke="#0ea5e9" stroke-width="1.5"/>
    <text x="20" y="28" font-size="15" font-weight="bold" fill="#38bdf8">Flow B: Secure Sign-In &amp; Defense-in-Depth Protection</text>
    
    <rect x="20" y="45" width="230" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="30" y="68" font-size="11" font-weight="bold" fill="#38bdf8">1. POST /api/auth/login</text>
    <text x="30" y="86" font-size="10" fill="#cbd5e1">• Rate limiter (15 per 15m window)</text>
    <text x="30" y="100" font-size="10" fill="#cbd5e1">• Lockout check (locked_until &gt; NOW)</text>
    <text x="30" y="116" font-size="10" fill="#f59e0b">• Dummy compare on 404 (No timing leak)</text>

    <text x="260" y="90" font-size="18" fill="#0ea5e9">➔</text>

    <rect x="290" y="45" width="230" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="300" y="68" font-size="11" font-weight="bold" fill="#38bdf8">2. Password &amp; Verification Check</text>
    <text x="300" y="86" font-size="10" fill="#cbd5e1">• bcrypt.compare(pwd, hash)</text>
    <text x="300" y="100" font-size="10" fill="#cbd5e1">• Increment failed_login_attempts</text>
    <text x="300" y="116" font-size="10" fill="#ef4444">• 5 failures =&gt; 15 min lock</text>

    <text x="530" y="90" font-size="18" fill="#0ea5e9">➔</text>

    <rect x="560" y="45" width="230" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="570" y="68" font-size="11" font-weight="bold" fill="#38bdf8">3. createSession() in MySQL</text>
    <text x="570" y="86" font-size="10" fill="#cbd5e1">• Generate UUID session ID (sid)</text>
    <text x="570" y="100" font-size="10" fill="#cbd5e1">• Store SHA-256 hash of refresh token</text>
    <text x="570" y="116" font-size="10" fill="#cbd5e1">• Record IP &amp; User Agent</text>

    <text x="800" y="90" font-size="18" fill="#0ea5e9">➔</text>

    <rect x="830" y="45" width="190" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="840" y="68" font-size="11" font-weight="bold" fill="#10b981">4. Dual-Token Handshake</text>
    <text x="840" y="86" font-size="10" fill="#cbd5e1">• Body: JWT token (id, email, sid)</text>
    <text x="840" y="102" font-size="10" fill="#cbd5e1">• Cookie: subsense_refresh</text>
    <text x="840" y="116" font-size="10" fill="#cbd5e1">(HttpOnly, SameSite=Lax)</text>
  </g>

  <!-- Flow 3: Google OAuth 2.0 with Nonce & State Security -->
  <g transform="translate(30, 420)">
    <rect width="1040" height="150" rx="10" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <text x="20" y="28" font-size="15" font-weight="bold" fill="#10b981">Flow C: Google OAuth 2.0 Sign-In &amp; Anti-CSRF Cryptographic State</text>
    
    <rect x="20" y="45" width="230" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="30" y="68" font-size="11" font-weight="bold" fill="#38bdf8">1. GET /api/auth/google</text>
    <text x="30" y="86" font-size="10" fill="#cbd5e1">• createOAuthState(res, { purpose })</text>
    <text x="30" y="100" font-size="10" fill="#cbd5e1">• Sets state JWT with unique nonce</text>
    <text x="30" y="116" font-size="10" fill="#cbd5e1">• HttpOnly cookie: subsense_oauth_sid</text>

    <text x="260" y="90" font-size="18" fill="#10b981">➔</text>

    <rect x="290" y="45" width="230" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="300" y="68" font-size="11" font-weight="bold" fill="#38bdf8">2. Google Consent Screen</text>
    <text x="300" y="86" font-size="10" fill="#cbd5e1">• scopes: openid, email, profile</text>
    <text x="300" y="100" font-size="10" fill="#cbd5e1">• User consents to identity</text>
    <text x="300" y="116" font-size="10" fill="#cbd5e1">• Google redirects to callback with code</text>

    <text x="530" y="90" font-size="18" fill="#10b981">➔</text>

    <rect x="560" y="45" width="230" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="570" y="68" font-size="11" font-weight="bold" fill="#38bdf8">3. validateOAuthState()</text>
    <text x="570" y="86" font-size="10" fill="#cbd5e1">• Timing-safe nonce comparison</text>
    <text x="570" y="100" font-size="10" fill="#cbd5e1">• consumedNonces in-memory replay check</text>
    <text x="570" y="116" font-size="10" fill="#cbd5e1">• Reject HTTP Parameter Pollution (HPP)</text>

    <text x="800" y="90" font-size="18" fill="#10b981">➔</text>

    <rect x="830" y="45" width="190" height="85" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="840" y="68" font-size="11" font-weight="bold" fill="#10b981">4. Safe Account Linking</text>
    <text x="840" y="84" font-size="10" fill="#cbd5e1">• If account has password,</text>
    <text x="840" y="98" font-size="10" fill="#ef4444">  BLOCK takeover attempt</text>
    <text x="840" y="114" font-size="10" fill="#cbd5e1">• Otherwise create/link &amp; redirect</text>
  </g>

  <!-- Flow 4: Session Refresh & Rotation -->
  <g transform="translate(30, 590)">
    <rect width="1040" height="135" rx="10" fill="#1e293b" stroke="#f59e0b" stroke-width="1.5"/>
    <text x="20" y="26" font-size="14" font-weight="bold" fill="#f59e0b">Flow D: Token Refresh &amp; Replay Attack Invalidation</text>
    <text x="20" y="50" font-size="11" fill="#cbd5e1">1. Frontend presents HttpOnly subsense_refresh cookie &lt;session_id&gt;.&lt;token&gt; to /api/auth/refresh.</text>
    <text x="20" y="68" font-size="11" fill="#cbd5e1">2. sessionHelper hashes token and verifies matching hash in MySQL sessions table.</text>
    <text x="20" y="86" font-size="11" fill="#cbd5e1">3. <tspan fill="#ef4444" font-weight="bold">Replay Detection:</tspan> If an old/used token is presented, ALL user sessions are instantly revoked (Breach containment).</text>
    <text x="20" y="104" font-size="11" fill="#cbd5e1">4. Valid request generates fresh refresh token, updates DB hash, issues new JWT access token, and returns in response.</text>
  </g>
</svg>`;

// 5. Gmail Integration & Sync SVG
const svg5 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 720" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <rect x="25" y="20" width="1050" height="55" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="45" y="55" font-size="20" font-weight="bold" fill="#f8fafc">SubSense AI — Gmail API Integration &amp; Real-Time Ingestion Pipeline</text>

  <!-- Step 1: Connect Gmail -->
  <g transform="translate(40, 95)">
    <rect width="220" height="170" rx="8" fill="#1e293b" stroke="#6366f1" stroke-width="1.5"/>
    <rect width="220" height="28" rx="8" fill="#4f46e5"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">1. Connect Gmail Consent</text>
    <text x="10" y="46" font-size="10.5" fill="#cbd5e1">• GET /api/gmail/connect</text>
    <text x="10" y="64" font-size="10.5" fill="#cbd5e1">• Scope: gmail.readonly</text>
    <text x="10" y="82" font-size="10.5" fill="#cbd5e1">• access_type: offline</text>
    <text x="10" y="100" font-size="10.5" fill="#cbd5e1">• prompt: consent</text>
    <text x="10" y="118" font-size="10.5" fill="#cbd5e1">• State JWT signed with nonce</text>
    <text x="10" y="136" font-size="10.5" fill="#cbd5e1">• Anti-CSRF cookie set</text>
    <text x="10" y="154" font-size="10.5" fill="#38bdf8">User grants readonly permission</text>
  </g>

  <text x="275" y="185" font-size="22" fill="#6366f1">➔</text>

  <!-- Step 2: Token Exchange & AES-256 Encryption -->
  <g transform="translate(310, 95)">
    <rect width="220" height="170" rx="8" fill="#1e293b" stroke="#0ea5e9" stroke-width="1.5"/>
    <rect width="220" height="28" rx="8" fill="#0284c7"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">2. OAuth Code Exchange</text>
    <text x="10" y="46" font-size="10.5" fill="#cbd5e1">• Google redirects with ?code=...</text>
    <text x="10" y="64" font-size="10.5" fill="#cbd5e1">• validateOAuthState() checks CSRF</text>
    <text x="10" y="82" font-size="10.5" fill="#cbd5e1">• Exchange code for refresh_token</text>
    <text x="10" y="100" font-size="10.5" fill="#f59e0b">• AES-256-CBC Encryption:</text>
    <text x="10" y="118" font-size="10" fill="#cbd5e1">  iv = crypto.randomBytes(16)</text>
    <text x="10" y="134" font-size="10" fill="#cbd5e1">  cipher.update(token) + final()</text>
    <text x="10" y="152" font-size="10.5" fill="#10b981">• Saved in gmail_connections</text>
  </g>

  <text x="545" y="185" font-size="22" fill="#0ea5e9">➔</text>

  <!-- Step 3: Message Fetching & Query Filter -->
  <g transform="translate(580, 95)">
    <rect width="220" height="170" rx="8" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <rect width="220" height="28" rx="8" fill="#059669"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">3. Target Query &amp; Fetch</text>
    <text x="10" y="46" font-size="10.5" fill="#cbd5e1">• gmail.users.messages.list(q)</text>
    <text x="10" y="64" font-size="10" fill="#cbd5e1">q: subject:(receipt OR invoice OR</text>
    <text x="10" y="78" font-size="10" fill="#cbd5e1">"payment receipt" OR "tax invoice")</text>
    <text x="10" y="94" font-size="10" fill="#cbd5e1">-subject:("SubSense AI" OR "OTP")</text>
    <text x="10" y="112" font-size="10.5" fill="#cbd5e1">• Filter by after:epoch - 7200s</text>
    <text x="10" y="130" font-size="10.5" fill="#cbd5e1">• Existing email_ids Set check</text>
    <text x="10" y="148" font-size="10.5" fill="#38bdf8">• 80ms delay between get() calls</text>
  </g>

  <text x="815" y="185" font-size="22" fill="#10b981">➔</text>

  <!-- Step 4: MIME Parsing & Text Extraction -->
  <g transform="translate(850, 95)">
    <rect width="220" height="170" rx="8" fill="#1e293b" stroke="#f59e0b" stroke-width="1.5"/>
    <rect width="220" height="28" rx="8" fill="#d97706"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">4. MIME Body &amp; Cheerio</text>
    <text x="10" y="46" font-size="10.5" fill="#cbd5e1">• Base64URL decode parts</text>
    <text x="10" y="64" font-size="10.5" fill="#cbd5e1">• extractBodyParts() recursive</text>
    <text x="10" y="82" font-size="10.5" fill="#cbd5e1">• Prefer text/plain over html</text>
    <text x="10" y="100" font-size="10.5" fill="#cbd5e1">• Cheerio HTML to clean text:</text>
    <text x="10" y="116" font-size="10" fill="#cbd5e1">  remove style, script, head, svg</text>
    <text x="10" y="134" font-size="10.5" fill="#cbd5e1">• Extract Subject, From, Date</text>
    <text x="10" y="152" font-size="10.5" fill="#10b981">• Assemble fullText payload</text>
  </g>

  <!-- Bottom: Pub/Sub Webhook Real-Time Synchronization -->
  <g transform="translate(40, 300)">
    <rect width="1030" height="390" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
    <rect width="1030" height="34" rx="10" fill="#334155"/>
    <text x="20" y="23" font-size="14" font-weight="bold" fill="#38bdf8">Real-Time Ingestion Architecture: Google Cloud Pub/Sub Push Webhook</text>

    <g transform="translate(20, 50)">
      <rect width="310" height="150" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">A. Gmail Watch Registration</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• gmail.users.watch() registered</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• Topic: projects/&lt;id&gt;/topics/&lt;name&gt;</text>
      <text x="15" y="84" font-size="11" fill="#cbd5e1">• Expiration stored in gmail_connections</text>
      <text x="15" y="102" font-size="11" fill="#cbd5e1">• Watch auto-renewed by worker (7 days)</text>
      <text x="15" y="120" font-size="11" fill="#cbd5e1">• Listens for INBOX label notifications</text>
    </g>

    <g transform="translate(360, 50)">
      <rect width="310" height="150" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">B. Webhook Endpoint Authentication</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• POST /api/gmail/push &amp; /webhook</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• Authenticates Google-signed OIDC token</text>
      <text x="15" y="84" font-size="11" fill="#cbd5e1">  or timingSafeEqual shared token</text>
      <text x="15" y="102" font-size="11" fill="#cbd5e1">• Deduplicates messageId in 10m cache</text>
      <text x="15" y="120" font-size="11" fill="#cbd5e1">• Extracts emailAddress &amp; historyId</text>
    </g>

    <g transform="translate(700, 50)">
      <rect width="310" height="150" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">C. Incremental History Fetch</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• gmail.users.history.list()</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• startHistoryId = last known ID</text>
      <text x="15" y="84" font-size="11" fill="#cbd5e1">• historyTypes: ['messageAdded']</text>
      <text x="15" y="102" font-size="11" fill="#cbd5e1">• Fetches only new email IDs</text>
      <text x="15" y="120" font-size="11" fill="#cbd5e1">• Eliminates wasteful full mailbox scans</text>
    </g>

    <g transform="translate(20, 220)">
      <rect width="990" height="145" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="20" y="26" font-size="13" font-weight="bold" fill="#f59e0b">D. Multi-Inbox Tenant Isolation &amp; Pacing Guardrails</text>
      <text x="20" y="50" font-size="11" fill="#cbd5e1">• Multi-Inbox Isolation: Users can connect multiple Gmail accounts. Payments are strictly tagged with gmail_account_email and gmail_connection_id.</text>
      <text x="20" y="68" font-size="11" fill="#cbd5e1">• Quota Error Handling: isQuotaError() catches 429 / RESOURCE_EXHAUSTED. Sets retry_after in DB and pauses requests to prevent quota ban.</text>
      <text x="20" y="86" font-size="11" fill="#cbd5e1">• Revocation Detection: isAuthRevokedError() detects invalid_grant. Updates sync_status = 'error', last_error = 'Auth expired'.</text>
      <text x="20" y="104" font-size="11" fill="#cbd5e1">• Webhook Response Semantics: Transient failures (network/DB) return 500 for Pub/Sub retry; unrecoverable auth errors return 200 to halt loop.</text>
      <text x="20" y="122" font-size="11" fill="#cbd5e1">• Deduplication: UNIQUE KEY (user_id, source, source_id) guarantees no duplicate payment is ever inserted.</text>
    </g>
  </g>
</svg>`;

// 6. AI Receipt Extraction Workflow SVG
const svg6 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 700" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <rect x="25" y="20" width="1050" height="55" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="45" y="55" font-size="20" font-weight="bold" fill="#f8fafc">SubSense AI — AI-Based Receipt &amp; Invoice Extraction Engine</text>

  <!-- Stage 1: File Upload & Validation -->
  <g transform="translate(30, 95)">
    <rect width="230" height="260" rx="8" fill="#1e293b" stroke="#6366f1" stroke-width="1.5"/>
    <rect width="230" height="30" rx="8" fill="#4f46e5"/>
    <text x="12" y="20" font-size="12" font-weight="bold" fill="#fff">Stage 1: Upload &amp; Validation</text>
    <text x="12" y="50" font-size="11" font-weight="bold" fill="#38bdf8">POST /api/receipts/upload</text>
    <text x="12" y="70" font-size="10.5" fill="#cbd5e1">• Multer memoryStorage</text>
    <text x="12" y="88" font-size="10.5" fill="#cbd5e1">• File size check: &lt;= 5 MB</text>
    <text x="12" y="106" font-size="10.5" fill="#cbd5e1">• MIME: PDF, JPG, PNG, WebP</text>
    <text x="12" y="126" font-size="11" font-weight="bold" fill="#f59e0b">Magic Bytes Verification:</text>
    <text x="12" y="144" font-size="10" fill="#cbd5e1">• PDF: %PDF (0x25 50 44 46)</text>
    <text x="12" y="160" font-size="10" fill="#cbd5e1">• JPEG: 0xFF D8 FF</text>
    <text x="12" y="176" font-size="10" fill="#cbd5e1">• PNG: 0x89 50 4E 47</text>
    <text x="12" y="194" font-size="10.5" fill="#ef4444">• Blocks spoofed extensions</text>
    <text x="12" y="214" font-size="11" font-weight="bold" fill="#10b981">SHA-256 Deduplication:</text>
    <text x="12" y="232" font-size="10" fill="#cbd5e1">Checks receipts(user_id, hash)</text>
  </g>

  <text x="275" y="230" font-size="24" fill="#6366f1">➔</text>

  <!-- Stage 2: Dual-Engine Extraction (Gemini Multimodal + Heuristic Fallback) -->
  <g transform="translate(310, 95)">
    <rect width="470" height="260" rx="8" fill="#1e293b" stroke="#0ea5e9" stroke-width="1.5"/>
    <rect width="470" height="30" rx="8" fill="#0284c7"/>
    <text x="12" y="20" font-size="12" font-weight="bold" fill="#fff">Stage 2: Dual-Engine Extraction Engine</text>

    <!-- Branch A: Gemini 3.5 Flash Vision -->
    <rect x="15" y="45" width="440" height="95" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="25" y="65" font-size="12" font-weight="bold" fill="#10b981">Primary: Google Gemini 3.5 Flash Multimodal Vision</text>
    <text x="25" y="83" font-size="10.5" fill="#cbd5e1">• Passes base64 file buffer + structured system prompt</text>
    <text x="25" y="99" font-size="10.5" fill="#cbd5e1">• responseMimeType: 'application/json' enforcing schema strictly</text>
    <text x="25" y="115" font-size="10.5" fill="#cbd5e1">• Extracts: merchant, amount, currency, invoice_ref, billing_cycle, renewal_date</text>
    <text x="25" y="131" font-size="10.5" fill="#cbd5e1">• Retries only on transient errors (500/503/429); fails fast on client 400s</text>

    <!-- Branch B: Heuristic Text Fallback -->
    <rect x="15" y="150" width="440" height="95" rx="6" fill="#0f172a" stroke="#334155"/>
    <text x="25" y="170" font-size="12" font-weight="bold" fill="#f59e0b">Fallback: Local pdf-parse v2 + Regex Heuristics</text>
    <text x="25" y="188" font-size="10.5" fill="#cbd5e1">• Used when GEMINI_API_KEY is absent, quota exceeded, or offline</text>
    <text x="25" y="204" font-size="10.5" fill="#cbd5e1">• PDFParse({ data: buffer }).getText() with parser.destroy() resource cleanup</text>
    <text x="25" y="220" font-size="10.5" fill="#cbd5e1">• Regex patterns detect GSTIN, invoice #, currency symbols (₹, $, €, £), amounts</text>
    <text x="25" y="234" font-size="10.5" fill="#cbd5e1">• Match against 20+ known recurring SaaS merchants (Netflix, AWS, Hostinger)</text>
  </g>

  <text x="795" y="230" font-size="24" fill="#0ea5e9">➔</text>

  <!-- Stage 3: Normalization & User Review -->
  <g transform="translate(830, 95)">
    <rect width="230" height="260" rx="8" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <rect width="230" height="30" rx="8" fill="#059669"/>
    <text x="12" y="20" font-size="12" font-weight="bold" fill="#fff">Stage 3: Normalization &amp; Review</text>
    <text x="12" y="50" font-size="11" font-weight="bold" fill="#38bdf8">JSON Response to UI</text>
    <text x="12" y="70" font-size="10.5" fill="#cbd5e1">• merchantNormalizer:</text>
    <text x="12" y="86" font-size="10" fill="#cbd5e1">  "Netflix Entertainment"</text>
    <text x="12" y="100" font-size="10" fill="#cbd5e1">  -&gt; "netflix"</text>
    <text x="12" y="118" font-size="10.5" fill="#cbd5e1">• ISO Currency (INR, USD)</text>
    <text x="12" y="136" font-size="10.5" fill="#cbd5e1">• Normalized YYYY-MM-DD</text>
    <text x="12" y="154" font-size="10.5" fill="#cbd5e1">• Pending record in MySQL</text>
    <text x="12" y="172" font-size="10.5" fill="#cbd5e1">• Stored in backend/storage/</text>
    <text x="12" y="190" font-size="10.5" fill="#10b981">Modal presents extracted</text>
    <text x="12" y="206" font-size="10.5" fill="#10b981">fields for user approval</text>
    <text x="12" y="226" font-size="10.5" fill="#cbd5e1">User can edit or confirm</text>
  </g>

  <!-- Stage 4: Database Persistence & Cross-Source Matching -->
  <g transform="translate(30, 380)">
    <rect width="1030" height="290" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
    <rect width="1030" height="32" rx="10" fill="#334155"/>
    <text x="20" y="22" font-size="14" font-weight="bold" fill="#38bdf8">Stage 4: User Confirmation &amp; MySQL Ingestion (POST /api/receipts/:id/save)</text>

    <g transform="translate(20, 50)">
      <rect width="310" height="215" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">Option A: Save as Subscription</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• INSERT INTO subscriptions</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• source = 'receipt', source_id = receipt_&lt;id&gt;</text>
      <text x="15" y="84" font-size="11" fill="#cbd5e1">• ON DUPLICATE KEY UPDATE</text>
      <text x="15" y="102" font-size="11" fill="#cbd5e1">• Next billing date calculated</text>
      <text x="15" y="120" font-size="11" fill="#cbd5e1">• Also records corresponding payment</text>
      <text x="15" y="138" font-size="11" fill="#cbd5e1">• Updates receipt.status = 'saved_both'</text>
      <text x="15" y="156" font-size="11" fill="#cbd5e1">• Links saved_subscription_id</text>
    </g>

    <g transform="translate(360, 50)">
      <rect width="310" height="215" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">Option B: Save as One-Time Payment</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• INSERT INTO payments</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• payment_type = 'one_time_payment'</text>
      <text x="15" y="84" font-size="11" fill="#cbd5e1">• category = 'ONE_TIME'</text>
      <text x="15" y="102" font-size="11" fill="#cbd5e1">• source = 'receipt'</text>
      <text x="15" y="120" font-size="11" fill="#cbd5e1">• source_id = receipt_&lt;id&gt;</text>
      <text x="15" y="138" font-size="11" fill="#cbd5e1">• Updates receipt.status = 'saved_payment'</text>
      <text x="15" y="156" font-size="11" fill="#cbd5e1">• Appears in Payments History table</text>
    </g>

    <g transform="translate(700, 50)">
      <rect width="310" height="215" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">Option C: Cross-Source Deduplication</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• evaluateCrossSourceMatch() runs</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• Compares receipt against Gmail records</text>
      <text x="15" y="84" font-size="11" fill="#cbd5e1">• Token Jaccard similarity on merchant</text>
      <text x="15" y="102" font-size="11" fill="#cbd5e1">• Exact amount + currency matching</text>
      <text x="15" y="120" font-size="11" fill="#cbd5e1">• Prevents double-counting expenses</text>
      <text x="15" y="138" font-size="11" fill="#cbd5e1">• MatchReviewModal allows user merge</text>
    </g>
  </g>
</svg>`;

// 7. Payment & Subscription Detection Workflow SVG
const svg7 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 720" width="100%" height="100%" style="background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <rect x="25" y="20" width="1050" height="55" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="45" y="55" font-size="20" font-weight="bold" fill="#f8fafc">SubSense AI — Payment Detection &amp; Subscription Classification Engine</text>

  <!-- Filter 1: Spam / Non-Financial Filtering -->
  <g transform="translate(40, 95)">
    <rect width="210" height="220" rx="8" fill="#1e293b" stroke="#6366f1" stroke-width="1.5"/>
    <rect width="210" height="28" rx="8" fill="#4f46e5"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">Step 1: Spam &amp; Auth Filter</text>
    <text x="10" y="46" font-size="10.5" fill="#cbd5e1">• isNonSubscriptionEmail()</text>
    <text x="10" y="66" font-size="10" fill="#cbd5e1">Scans: from, subject, snippet, body</text>
    <text x="10" y="86" font-size="10.5" fill="#ef4444">• Blocks Security / Auth:</text>
    <text x="10" y="102" font-size="10" fill="#cbd5e1">  OTP, verification code,</text>
    <text x="10" y="116" font-size="10" fill="#cbd5e1">  password reset, login alert</text>
    <text x="10" y="136" font-size="10.5" fill="#ef4444">• Blocks Junk (unless invoice):</text>
    <text x="10" y="152" font-size="10" fill="#cbd5e1">  job alert, hiring, webinar,</text>
    <text x="10" y="168" font-size="10" fill="#cbd5e1">  quiz, career opportunity</text>
    <text x="10" y="194" font-size="11" font-weight="bold" fill="#10b981">Clean Financial Text</text>
  </g>

  <text x="265" y="205" font-size="22" fill="#6366f1">➔</text>

  <!-- Filter 2: Evidence & Confirmation Verification -->
  <g transform="translate(295, 95)">
    <rect width="230" height="220" rx="8" fill="#1e293b" stroke="#0ea5e9" stroke-width="1.5"/>
    <rect width="295" height="28" rx="8" fill="#0284c7"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">Step 2: Payment Confirmation</text>
    <text x="10" y="46" font-size="10" fill="#cbd5e1">isFailedOrPendingOrUnconfirmed()</text>
    <text x="10" y="66" font-size="10.5" fill="#ef4444">• REJECTS Failures:</text>
    <text x="10" y="82" font-size="10" fill="#cbd5e1">  payment failed, card declined,</text>
    <text x="10" y="96" font-size="10" fill="#cbd5e1">  unable to charge, charge failed</text>
    <text x="10" y="114" font-size="10.5" fill="#ef4444">• REJECTS Pending / In-Progress:</text>
    <text x="10" y="130" font-size="10" fill="#cbd5e1">  authorization hold, processing</text>
    <text x="10" y="148" font-size="10.5" fill="#ef4444">• REJECTS Unconfirmed Reminders:</text>
    <text x="10" y="164" font-size="10" fill="#cbd5e1">  trial ending, payment due,</text>
    <text x="10" y="178" font-size="10" fill="#cbd5e1">  upcoming renewal (without proof)</text>
    <text x="10" y="200" font-size="10.5" font-weight="bold" fill="#10b981">Requires Success Proof</text>
  </g>

  <text x="540" y="205" font-size="22" fill="#0ea5e9">➔</text>

  <!-- Filter 3: Entity Extraction -->
  <g transform="translate(565, 95)">
    <rect width="220" height="220" rx="8" fill="#1e293b" stroke="#10b981" stroke-width="1.5"/>
    <rect width="220" height="28" rx="8" fill="#059669"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">Step 3: Entity Extraction</text>
    <text x="10" y="46" font-size="10.5" fill="#38bdf8">1. Service / Merchant:</text>
    <text x="10" y="62" font-size="10" fill="#cbd5e1">  Disambiguation (Prime vs Retail,</text>
    <text x="10" y="76" font-size="10" fill="#cbd5e1">  Google One vs Play store)</text>
    <text x="10" y="96" font-size="10.5" fill="#38bdf8">2. Amount &amp; Currency:</text>
    <text x="10" y="112" font-size="10" fill="#cbd5e1">  ₹, INR, Rs., $, USD, €, £</text>
    <text x="10" y="126" font-size="10" fill="#cbd5e1">  Handles ₹4.1K shorthand</text>
    <text x="10" y="146" font-size="10.5" fill="#38bdf8">3. Billing Cycle &amp; Dates:</text>
    <text x="10" y="162" font-size="10" fill="#cbd5e1">  monthly, yearly, quarterly</text>
    <text x="10" y="176" font-size="10" fill="#cbd5e1">  Computes next_billing_date</text>
    <text x="10" y="196" font-size="10.5" fill="#38bdf8">4. Payment Reference ID:</text>
    <text x="10" y="210" font-size="10" fill="#cbd5e1">  pay_..., pi_..., txn_..., UTR</text>
  </g>

  <text x="795" y="205" font-size="22" fill="#10b981">➔</text>

  <!-- Filter 4: Final 3-Way Classification -->
  <g transform="translate(825, 95)">
    <rect width="235" height="220" rx="8" fill="#1e293b" stroke="#f59e0b" stroke-width="1.5"/>
    <rect width="235" height="28" rx="8" fill="#d97706"/>
    <text x="10" y="19" font-size="12" font-weight="bold" fill="#fff">Step 4: Classification</text>
    <text x="10" y="48" font-size="11" font-weight="bold" fill="#10b981">A. SUBSCRIPTION</text>
    <text x="10" y="66" font-size="10" fill="#cbd5e1">• Recurring terms detected</text>
    <text x="10" y="80" font-size="10" fill="#cbd5e1">• Pure SaaS merchant (Netflix)</text>
    <text x="10" y="94" font-size="10" fill="#cbd5e1">• Confidence: 95%</text>

    <text x="10" y="118" font-size="11" font-weight="bold" fill="#38bdf8">B. ONE_TIME</text>
    <text x="10" y="136" font-size="10" fill="#cbd5e1">• Cart, shipping, item summary</text>
    <text x="10" y="150" font-size="10" fill="#cbd5e1">• Food order, ride, single ticket</text>
    <text x="10" y="164" font-size="10" fill="#cbd5e1">• Confidence: 92%</text>

    <text x="10" y="188" font-size="11" font-weight="bold" fill="#f59e0b">C. NEEDS_REVIEW</text>
    <text x="10" y="204" font-size="10" fill="#cbd5e1">• Confirmed but ambiguous</text>
  </g>

  <!-- Bottom: Intelligence Engine & Leak Score Computation -->
  <g transform="translate(40, 335)">
    <rect width="1020" height="355" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
    <rect width="1020" height="32" rx="10" fill="#334155"/>
    <text x="20" y="22" font-size="14" font-weight="bold" fill="#38bdf8">Subscription Intelligence &amp; Leak Score Algorithm (subscriptionIntelligence.js)</text>

    <g transform="translate(20, 50)">
      <rect width="310" height="280" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">1. Leak Score Formula (0-100)</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">Score = UnusedPenalty + PriceHikePenalty + AmbiguityPenalty</text>
      <text x="15" y="74" font-size="11" fill="#cbd5e1">• Unused Subscriptions (+25 pts each):</text>
      <text x="15" y="90" font-size="10" fill="#cbd5e1">  Subscriptions where charges continue</text>
      <text x="15" y="104" font-size="10" fill="#cbd5e1">  on cancelled/paused accounts</text>
      <text x="15" y="124" font-size="11" fill="#cbd5e1">• Price Hikes Detected (+15 pts each):</text>
      <text x="15" y="140" font-size="10" fill="#cbd5e1">  Silent price increase without plan upgrade</text>
      <text x="15" y="160" font-size="11" fill="#cbd5e1">• Ambiguous Transactions (+10 pts each):</text>
      <text x="15" y="176" font-size="10" fill="#cbd5e1">  Transactions marked NEEDS_REVIEW</text>
      <text x="15" y="202" font-size="11" font-weight="bold" fill="#38bdf8">Risk Categorization:</text>
      <text x="15" y="220" font-size="10.5" fill="#10b981">0 - 25: Low Risk (Healthy portfolio)</text>
      <text x="15" y="238" font-size="10.5" fill="#f59e0b">26 - 60: Medium Risk (Action recommended)</text>
      <text x="15" y="256" font-size="10.5" fill="#ef4444">61 - 100: High Risk (Active money leaks!)</text>
    </g>

    <g transform="translate(350, 50)">
      <rect width="310" height="280" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">2. Price Hike Detection Logic</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• Groups payments by normalized_merchant</text>
      <text x="15" y="66" font-size="11" fill="#cbd5e1">• Sorts chronological payment records</text>
      <text x="15" y="86" font-size="11" fill="#cbd5e1">• Detects price variance:</text>
      <text x="15" y="104" font-size="10.5" fill="#cbd5e1">  delta = latest_amount - previous_amount</text>
      <text x="15" y="122" font-size="10.5" fill="#cbd5e1">  price_change &gt; 0 =&gt; Hike flagged!</text>
      <text x="15" y="146" font-size="11" fill="#cbd5e1">• Computes annual budget impact:</text>
      <text x="15" y="164" font-size="10.5" fill="#f59e0b">  yearly_increase_impact = delta * 12</text>
      <text x="15" y="190" font-size="11" fill="#cbd5e1">• Generates SmartAlert notification:</text>
      <text x="15" y="208" font-size="10" fill="#cbd5e1">  "Netflix price increased from ₹499 to ₹649</text>
      <text x="15" y="222" font-size="10" fill="#cbd5e1">   (+₹1,800/yr impact)."</text>
    </g>

    <g transform="translate(680, 50)">
      <rect width="320" height="280" rx="8" fill="#0f172a" stroke="#475569"/>
      <text x="15" y="24" font-size="13" font-weight="bold" fill="#10b981">3. Unused Subscription Evidence</text>
      <text x="15" y="48" font-size="11" fill="#cbd5e1">• Evaluates factual billing records only</text>
      <text x="15" y="66" font-size="11" fill="#ef4444">  (Never hallucinates app open/login stats!)</text>
      <text x="15" y="90" font-size="11" fill="#cbd5e1">• Criteria A: status = 'cancelled' or 'paused'</text>
      <text x="15" y="106" font-size="10" fill="#cbd5e1">  yet recurring payment continues debited.</text>
      <text x="15" y="126" font-size="11" fill="#cbd5e1">• Criteria B: Long tenure (&gt;= 6 months) with</text>
      <text x="15" y="142" font-size="10" fill="#cbd5e1">  no user interaction / confirmation.</text>
      <text x="15" y="166" font-size="11" fill="#cbd5e1">• Provides structured evidence to Gemini:</text>
      <text x="15" y="184" font-size="10" fill="#cbd5e1">  - confidence_percentage: 90%</text>
      <text x="15" y="198" font-size="10" fill="#cbd5e1">  - estimated_annual_cost: ₹14,388/yr</text>
      <text x="15" y="212" font-size="10" fill="#cbd5e1">  - last_detected_payment: 2026-10-15</text>
      <text x="15" y="226" font-size="10" fill="#cbd5e1">  - reason: "Subscription continuing after pause"</text>
    </g>
  </g>
</svg>`;

// Write all 7 SVGs
fs.writeFileSync(path.join(targetDir, '01_overall_system_architecture.svg'), svg1);
fs.writeFileSync(path.join(targetDir, '02_frontend_backend_communication.svg'), svg2);
fs.writeFileSync(path.join(targetDir, '03_database_er_diagram.svg'), svg3);
fs.writeFileSync(path.join(targetDir, '04_authentication_security_workflow.svg'), svg4);
fs.writeFileSync(path.join(targetDir, '05_gmail_integration_sync_workflow.svg'), svg5);
fs.writeFileSync(path.join(targetDir, '06_ai_receipt_extraction_workflow.svg'), svg6);
fs.writeFileSync(path.join(targetDir, '07_payment_subscription_detection_workflow.svg'), svg7);

// Write README.md with descriptions and Mermaid diagrams
const readmeContent = `# SubSense AI — Architecture & Workflow Diagrams

This directory contains standalone, high-resolution SVG diagrams detailing the complete architectural blueprint and engineering workflows of **SubSense AI — Subscription Leak Detector**.

---

## Diagram Catalog

| File Name | Architecture Domain | Description |
| :--- | :--- | :--- |
| **01_overall_system_architecture.svg** | Complete System Topology | End-to-end multi-tier architecture spanning Client Layer, Reverse Proxy, Node.js/Express Backend, MySQL 8 Database, and External Cloud APIs. |
| **02_frontend_backend_communication.svg** | Network & Protocol Protocol | RESTful API transport, JWT Bearer tokens, HttpOnly cookies, apiClient.js transparent 401 retry interceptor, and OWASP security headers. |
| **03_database_er_diagram.svg** | Relational Database Schema | Full ER diagram representing all 13 MySQL tables, Primary Keys, Foreign Keys, Unique constraints, and relational cardinality. |
| **04_authentication_security_workflow.svg** | Authentication & Cryptography | Local user registration, email verification, login brute-force lockout, session issuance, refresh token rotation, replay attack prevention, and Google OAuth 2.0 with cryptographic state nonces. |
| **05_gmail_integration_sync_workflow.svg** | Gmail Ingestion & Webhooks | OAuth 2.0 \`gmail.readonly\` flow, AES-256-CBC token encryption, query filtering, recursive MIME decoding, adaptive pacing delays, and Google Cloud Pub/Sub push webhooks. |
| **06_ai_receipt_extraction_workflow.svg** | AI Invoice OCR & Parsing | Multer file upload, magic bytes validation, SHA-256 duplicate detection, Google Gemini 3.5 Flash multimodal extraction, and \`pdf-parse\` v2 text fallback. |
| **07_payment_subscription_detection_workflow.svg** | Detection & Classification Engine | Non-financial spam filter, payment confirmation validator, service disambiguation, 3-way classification (Subscription vs One-Time vs Needs Review), and Leak Score calculation. |

---

## Mermaid Representations

### 1. Overall System Architecture
\`\`\`mermaid
flowchart TD
    User([Browser Client]) -->|HTTPS / UI Events| ViteApp[React 18 SPA - Vite]
    
    subgraph Frontend [Client Tier]
        ViteApp --> AuthCtx[AuthContext - Session State]
        ViteApp --> FxCtx[CurrencyContext - Multi-Currency]
        ViteApp --> Views[Dashboard, Payments, Subscriptions, Analytics, AI Insights]
        ViteApp --> ApiClient[apiClient.js Fetch Wrapper with Interceptor]
    end
    
    ApiClient -->|REST API Calls / JWT Bearer + HttpOnly Cookie| Server[Node.js + Express 5 API Server]
    
    subgraph Backend [Application Tier]
        Server --> RateLimit[Rate Limiters & Security Headers]
        RateLimit --> AuthMw[authMiddleware: JWT + Session Validation]
        AuthMw --> Routes[38 Route Handlers across 9 Route Modules]
        Routes --> Detector[subscriptionDetector: Regex & Evidence Checking]
        Routes --> AI[aiService: Gemini 3.5 Flash + Local Fallback]
        Routes --> OCR[receiptExtractionService: Gemini Vision + pdf-parse]
        Routes --> Matcher[crossSourceMatcher & merchantNormalizer]
        Routes --> FX[fxService: Live Rates Cache & Conversion]
        Routes --> Worker[gmailBackgroundSync Worker]
    end
    
    subgraph Database [Storage Tier]
        Routes --> MySQL[(MySQL 8.0: 13 Relational Tables)]
        Routes --> LocalFS[(Storage: backend/storage/receipts/)]
    end
    
    subgraph Cloud [External Integrations]
        Routes --> GoogleOAuth[Google Identity Services OAuth 2.0]
        Routes --> GmailAPI[Google Gmail API v1 gmail.readonly]
        Server <-- PubSub[Google Cloud Pub/Sub Push Webhooks]
        AI --> GeminiAPI[Google Gemini 3.5 Flash LLM]
        FX --> OpenER[open.er-api.com Live FX]
    end
\`\`\`
`;

fs.writeFileSync(path.join(targetDir, 'README.md'), readmeContent);
console.log('All 7 architecture SVGs and README.md generated successfully in documentation/SubSense_AI_Architecture_Diagrams/');
