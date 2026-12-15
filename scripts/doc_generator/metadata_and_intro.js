// scripts/doc_generator/metadata_and_intro.js

module.exports = `# SUBSENSE AI — SUBSCRIPTION LEAK DETECTOR
## Comprehensive Software Engineering Placement Documentation & Technical Architecture Manual
**Document Version:** 3.0 (Production & Placement Master Edition)  
**Author / Candidate:** Full-Stack Software Engineer & System Architect  
**Project Repository:** SubSense AI — Subscription Leak Detector  
**Core Stack:** React 18 (Vite SPA) • Node.js • Express.js • MySQL 8.0 • Google Gemini 3.5 Flash • Google Gmail API v1 • Docker  

---

## EXECUTIVE SUMMARY

**SubSense AI (Subscription Leak Detector)** is a high-performance, production-grade personal financial intelligence and automated subscription monitoring platform. In modern digital economies, users face acute **"Subscription Fatigue"** and **"Silent Financial Leakage"**—experiencing unnoticed recurring charges, missed cancellation deadlines for free trials, unnotified pricing hikes, and duplicated software-as-a-service (SaaS) or streaming subscriptions.

SubSense AI solves this systemic problem by establishing a secure, read-only ingestion pipeline directly with **Google Gmail API v1**, parsing payment invoices and billing statements through an intelligent rule-based heuristic classifier, and augmenting this analysis using **Google Gemini 3.5 Flash Multimodal Vision** for uploaded receipts and invoices. The platform enforces strict **OWASP Top-10 defense-in-depth principles**, zero-knowledge encrypted token persistence (AES-256-CBC), multi-account tenant isolation, anti-CSRF state management, and real-time exchange rate conversions across international currencies.

---

## TABLE OF CONTENTS

- [CHAPTER 1: Project Introduction](#chapter-1-project-introduction)
- [CHAPTER 2: Problem Statement](#chapter-2-problem-statement)
- [CHAPTER 3: Proposed Solution](#chapter-3-proposed-solution)
- [CHAPTER 4: Project Objectives](#chapter-4-project-objectives)
- [CHAPTER 5: Main Features & Capabilities](#chapter-5-main-features--capabilities)
- [CHAPTER 6: Technology Stack & Architectural Rationale](#chapter-6-technology-stack--architectural-rationale)
- [CHAPTER 7: Complete System Architecture](#chapter-7-complete-system-architecture)
- [CHAPTER 8: Frontend Architecture & React Component Hierarchy](#chapter-8-frontend-architecture--react-component-hierarchy)
- [CHAPTER 9: Backend Architecture, Middleware & Worker Services](#chapter-9-backend-architecture-middleware--worker-services)
- [CHAPTER 10: Database Architecture, Relational Schema & Storage](#chapter-10-database-architecture-relational-schema--storage)
- [CHAPTER 11: Enterprise Authentication & Authorization Engine](#chapter-11-enterprise-authentication--authorization-engine)
- [CHAPTER 12: Gmail Integration & Real-Time Ingestion Pipeline](#chapter-12-gmail-integration--real-time-ingestion-pipeline)
- [CHAPTER 13: AI-Powered Receipt & Invoice Extraction Engine](#chapter-13-ai-powered-receipt--invoice-extraction-engine)
- [CHAPTER 14: Payment Detection, Classification & Subscription Intelligence](#chapter-14-payment-detection-classification--subscription-intelligence)
- [CHAPTER 15: Complete RESTful API Reference Manual](#chapter-15-complete-restful-api-reference-manual)
- [CHAPTER 16: Security Implementation & Defense-in-Depth Audit](#chapter-16-security-implementation--defense-in-depth-audit)
- [CHAPTER 17: Testing Strategy, Test Suites & Verification Telemetry](#chapter-17-testing-strategy-test-suites--verification-telemetry)
- [CHAPTER 18: Engineering Challenges Encountered & Solutions](#chapter-18-engineering-challenges-encountered--solutions)
- [CHAPTER 19: System Limitations & Boundaries](#chapter-19-system-limitations--boundaries)
- [CHAPTER 20: Future Roadmap & Production Enhancements](#chapter-20-future-roadmap--production-enhancements)
- [CHAPTER 21: Conclusion & Architectural Retrospective](#chapter-21-conclusion--architectural-retrospective)
- [STEP 3: DEEP-DIVE CODE ANALYSIS WITH ENGLISH & HINGLISH EXPLANATIONS](#step-3-deep-dive-code-analysis-with-english--hinglish-explanations)
- [STEP 4: STEP-BY-STEP COMPLETE APPLICATION WORKFLOWS](#step-4-step-by-step-complete-application-workflows)
- [STEP 6: DATABASE ER DIAGRAM & SCHEMA SPECIFICATION](#step-6-database-er-diagram--schema-specification)
- [STEP 7: 105+ PLACEMENT INTERVIEW QUESTIONS & TECHNICAL ANSWERS](#step-7-105-placement-interview-questions--technical-answers)

---

# CHAPTER 1: PROJECT INTRODUCTION

Digital subscriptions have become the dominant monetization model for software, entertainment, cloud infrastructure, and consumer goods. While subscriptions provide seamless continuous access, they inherently divorce the moment of financial commitment from the daily utilization of the product. Over time, consumers and business operators accumulate dozens of overlapping micro-transactions—such as streaming bundles (Netflix, Disney+ Hotstar, Prime Video), productivity suites (Microsoft 365, Google Workspace, Notion), developer tooling (GitHub, OpenAI ChatGPT, AWS, DigitalOcean), and local recurring utilities.

**SubSense AI** was architected from first principles as an autonomous, privacy-conscious financial surveillance platform that aggregates, cleanses, classifies, and optimizes digital subscription portfolios. Unlike conventional personal financial management (PFM) tools that require manual expense spreadsheets or intrusive full-access banking screen scraping, SubSense AI interacts non-intrusively with the actual documentary evidence of purchases: **digital email receipts and uploaded invoices**.

By pairing targeted Gmail metadata filtering with natural language heuristic tokenizers and Google Gemini's multimodal reasoning, SubSense AI gives users instant financial clarity, warns them before recurring charges occur, detects silent price hikes, and computes an actionable **Portfolio Leak Score**.

---

# CHAPTER 2: PROBLEM STATEMENT

The modern consumer financial landscape suffers from four acute structural inefficiencies:

1. **Zombie Subscriptions & Silent Leaks:**
   - Over 42% of consumers continue paying for subscriptions they have completely forgotten about or no longer utilize. Because recurring billing is automatic (auto-debit via credit card or UPI e-mandates), charges go unnoticed for months.
2. **Cryptic Vendor Descriptors & Statement Obfuscation:**
   - Bank account and credit card statements frequently display cryptic gateway identifiers rather than recognizable brand names—for example, \`DRI*STEAMGAMES\`, \`AMZN-DIGITAL-PAY-IN\`, or \`PAYTM*BILLDESK\`. Users cannot easily decipher what product was purchased or whether it was a one-time order or a monthly plan.
3. **Multi-Source Fragmentation:**
   - Subscriptions are purchased across fragmented touchpoints: some through Google Play Store, some via Apple In-App Purchases, some directly on vendor web applications via credit card, and others via manual invoices. Consumers lack a unified consolidated pane of glass.
4. **Currency Mismatch & Hidden Foreign Exchange Costs:**
   - Modern developer and SaaS tools frequently bill in USD (\$), EUR (€), or GBP (£). Users budgeting in Indian Rupees (₹) experience volatility in their monthly debit amounts due to fluctuating live exchange rates and banking conversion markups.
5. **No Timely Proactive Warning Before Renewal:**
   - Merchants intentionally minimize renewal warning notifications to reduce churn. Users realize their annual plan renewed only after hundreds of dollars have already been irrevocably charged to their card.

---

# CHAPTER 3: PROPOSED SOLUTION

SubSense AI introduces a multi-tier, AI-augmented, privacy-first software solution engineered specifically to eliminate financial leakage:

\`\`\`
+----------------------------------------------------------------------------------------------------+
|                                    SUBSENSE AI UNIFIED SOLUTION                                    |
+----------------------------------------------------------------------------------------------------+
|  1. INGESTION ENGINE        2. RECOGNITION PIPELINE      3. INTELLIGENCE TIER     4. USER INTERACTION|
|  - Gmail API (readonly)     - Non-Financial Filter       - Leak Score (0-100)     - React 18 Dashboard|
|  - Cloud Pub/Sub Webhooks   - Confirmation Validator     - Price Hike Detection   - Live FX Conversion|
|  - Multer Receipt Upload    - Merchant Normalization     - Gemini 3.5 Flash Chat  - Web Push Alerts   |
|  - Multi-Source Adapters    - 3-Way Classification       - Unused Evidence Engine - PDF/CSV Exports   |
+----------------------------------------------------------------------------------------------------+
\`\`\`

1. **Permissioned Read-Only Ingestion:**
   - Rather than asking for banking passwords, SubSense AI requests restricted, read-only OAuth access (\`gmail.readonly\`) or accepts PDF/image receipt uploads. Emails are inspected exclusively for billing metadata and are never deleted, sent, or altered.
2. **Strict Payment Confirmation Validation:**
   - The engine differentiates between informational notices (trial ending, bill due, payment pending, payment failed) and **confirmed successful monetary debits**. Failed or unconfirmed notices are rigorously rejected from spending calculations.
3. **Algorithmic Merchant Normalization & Deduplication:**
   - The platform maps messy descriptors (e.g. \`NETFLIX ENTERTAINMENT SVCS MUMBAI IN\`, \`Netflix India\`, \`netflix.com\`) down to a single canonical brand (\`netflix\`). Cross-source Jaccard token matching prevents double-counting if a receipt is found both in Gmail and in manual uploads.
4. **Autonomous AI Financial Advisory:**
   - An integrated Gemini LLM advisor grounds its analysis strictly in factual database records, answering complex user questions (e.g. *"Why did my spending increase this month?"*, *"Which subscription increased in price?"*) without fabricating unverified app open or usage statistics.
5. **Multi-Currency Live FX Engine:**
   - Integrates live exchange rate caching (\`open.er-api.com\`) with support for custom user currencies, displaying all international subscriptions converted uniformly into the user's chosen base currency.

---

# CHAPTER 4: PROJECT OBJECTIVES

The engineering goals of SubSense AI are benchmarked against production enterprise standards:

1. **Security & Cryptographic Hygiene:**
   - Store all OAuth refresh tokens using AES-256-CBC with dynamically generated initialization vectors (IV). Store user passwords with bcrypt (12 salt rounds). Eliminate timing attacks with constant-time dummy comparisons.
2. **Deterministic Classification:**
   - Accurately categorize transactions into **SUBSCRIPTION** (recurring cadence), **ONE_TIME** (e-commerce, food orders, rides), and **NEEDS_REVIEW** (ambiguous successful transactions) with &gt;90% confidence.
3. **Zero-Hallucination AI Grounding:**
   - Constrain the Google Gemini GenAI integration to strictly verified database records. Ensure the system provides clean, rule-based fallback responses when external API quotas are exhausted or keys are missing.
4. **Multi-Tenant Data Isolation:**
   - Guarantee 100% database isolation across accounts. Every query must filter strictly by \`user_id\` and \`gmail_account_email\` to prevent Insecure Direct Object References (IDOR).
5. **High Availability & Fault Tolerance:**
   - Support both asynchronous batch scanning and real-time webhook-driven push synchronization. Gracefully handle Gmail API rate limits (\`429 RESOURCE_EXHAUSTED\`) and token revocations (\`invalid_grant\`).

---

# CHAPTER 5: MAIN FEATURES & CAPABILITIES

| Feature Module | Implementation Status | Functional Description | Key Technical Files |
| :--- | :--- | :--- | :--- |
| **Google Sign-In &amp; Local Auth** | **Fully Implemented** | Dual authentication mode. Google Identity OAuth 2.0 and local bcrypt registration with email verification tokens. | \`authRoutes.js\`, \`googleAuthRoutes.js\` |
| **Session Management &amp; Rotation** | **Fully Implemented** | UUID-based sessions, HttpOnly refresh cookies, SHA-256 token hashing, token reuse replay attack prevention. | \`sessionHelper.js\`, \`middleware.js\` |
| **Gmail Read-Only Ingestion** | **Fully Implemented** | Query-targeted batch message fetching with 80ms adaptive delay, Base64URL decoding, and Cheerio HTML stripping. | \`gmailServices.js\`, \`gmailSyncService.js\` |
| **Pub/Sub Real-Time Webhooks** | **Fully Implemented** | Google Cloud Pub/Sub webhook endpoint with Google OIDC ID token validation and 10-minute duplicate message cache. | \`gmailRoutes.js\`, \`pubsubConfig.js\` |
| **Multi-Inbox Isolation** | **Fully Implemented** | Users can connect and toggle between multiple secondary Gmail accounts. Isolation enforced via \`gmail_connections\`. | \`accountFilter.js\`, \`gmailRoutes.js\` |
| **Rule-Based Subscription Classifier** | **Fully Implemented** | 3-way classification (Subscription, One-Time, Needs Review), reject failed/pending/reminders, compute renewal date. | \`subscriptionDetector.js\` |
| **Multimodal AI Receipt Extraction** | **Fully Implemented** | Gemini 3.5 Flash Vision OCR parsing PDFs and images with JSON Schema. Local fallback via \`pdf-parse\` v2 and heuristics. | \`receiptExtractionService.js\`, \`receiptRoutes.js\` |
| **Cross-Source Matcher &amp; Dedup** | **Fully Implemented** | Jaccard token similarity matching across sources (Gmail, receipts, manual, Google Play, Apple) to prevent duplicates. | \`crossSourceMatcher.js\`, \`merchantNormalizer.js\` |
| **Leak Score &amp; Price Hike Detection** | **Fully Implemented** | Algorithmic scoring (0-100) based on unused candidates, price hikes, and ambiguous transactions. | \`subscriptionIntelligence.js\` |
| **Live Multi-Currency FX Engine** | **Fully Implemented** | Cached live exchange rates (\`open.er-api.com\`) with user base currency conversion and custom currency CRUD. | \`fxService.js\`, \`fxRoutes.js\` |
| **AI Financial Advisor Chat** | **Fully Implemented** | Interactive chat powered by \`@google/genai\` (Gemini 3.5 Flash) with deterministic local fallback analyzer. | \`aiService.js\`, \`aiRoutes.js\` |
| **Web Push &amp; In-App Notifications** | **Fully Implemented** | VAPID Web Push notifications (\`web-push\`) and in-app Smart Alerts for renewals and price increases. | \`webPushService.js\`, \`notificationRoutes.js\` |
| **Export Engine (PDF &amp; CSV)** | **Fully Implemented** | Client-side export of complete subscription and payment portfolios via \`jspdf\`, \`jspdf-autotable\`, and CSV formatters. | \`exportPDF.js\`, \`exportCSV.js\` |
| **Automated Background Poller** | **Fully Implemented** | Non-blocking background worker periodically polling connected active mailboxes with quota backoff. | \`gmailBackgroundSync.js\` |

---

# CHAPTER 6: TECHNOLOGY STACK & ARCHITECTURAL RATIONALE

### 1. Frontend: React 18 with Vite
- **Why React 18?**
  React's component-based virtual DOM architecture allows SubSense AI to break down complex dashboard views into modular, reusable components (charts, modals, table rows). React 18's concurrent features ensure fast UI responsiveness even when rendering hundreds of historical payment transactions.
- **Why Vite instead of Create React App (CRA)?**
  Vite leverages native ES modules (ESM) in the browser and esbuild under the hood, delivering near-instant Hot Module Replacement (HMR) and sub-second production builds compared to legacy Webpack bundling.
- **Supporting Frontend Libraries:**
  - \`recharts\`: Declarative SVG charting library for rendering monthly trends, spending bar charts, and category pie charts.
  - \`react-router-dom\` (v7): Advanced client-side routing supporting nested layouts (Dashboard shell wrapping child routes).
  - \`react-icons\`: Tree-shaken icon set providing high-contrast visual cues for security, payment status, and sources.
  - \`jspdf\` & \`jspdf-autotable\`: Client-side vector PDF generation enabling instant offline export of financial audits.

### 2. Backend: Node.js with Express.js (v5)
- **Why Node.js?**
  Node.js's single-threaded, asynchronous event loop model is ideally suited for I/O-intensive workloads. During a Gmail synchronization, the server initiates hundreds of concurrent HTTP requests to Google's API endpoints and database queries. Node.js processes these non-blockingly without thread context-switching overhead.
- **Why Express.js?**
  Express is the battle-tested standard for Node.js REST APIs. Express 5 provides robust middleware chaining, route modularity, and native Promise handling for asynchronous route controllers.
- **Supporting Backend Libraries:**
  - \`mysql2/promise\`: High-performance MySQL client utilizing connection pooling and prepared SQL statements.
  - \`@google/genai\`: Official Google GenAI SDK for low-latency communication with Gemini 3.5 Flash and Gemini 3.8 models.
  - \`googleapis\`: Official Google SDK for executing OAuth 2.0 handshakes and Gmail REST API v1 queries.
  - \`cheerio\`: Blazing-fast implementation of core jQuery for parsing and sanitizing complex email HTML DOM structures on the server.
  - \`pdf-parse\` (v2): Server-side PDF binary parsing engine used as an offline OCR fallback when external AI is unavailable.
  - \`bcryptjs\`: Cryptographic password hashing implementing adaptive cost factors (12 salt rounds).
  - \`jsonwebtoken\` (JWT): Stateless, cryptographically signed token generator for client-side API authentication.
  - \`express-rate-limit\`: Memory-based IP rate-limiting middleware protecting critical authentication and sync routes from brute force.
  - \`web-push\`: VAPID protocol implementation for triggering encrypted browser push notifications.

### 3. Database: MySQL 8.0 (InnoDB)
- **Why MySQL over MongoDB (NoSQL)?**
  Financial data demands **ACID (Atomicity, Consistency, Isolation, Durability)** transactional guarantees. SubSense AI maintains strict relational integrity: payments belong to users, subscriptions have unique merchant constraints per tenant, and deleting a user account must atomically cascade across 12 child tables. NoSQL databases lack strict foreign key constraints and schema enforcement, increasing the risk of orphaned financial records.
- **Why InnoDB Engine?**
  InnoDB provides row-level locking, foreign key constraints (\`ON DELETE CASCADE\`), crash recovery logs, and optimal performance on indexed queries.
- **Timezone Standardization:**
  All timestamps in MySQL are strictly configured and stored in **UTC ('Z')**. Timezone conversions occur strictly on the frontend client based on the user's local operating system locale, preventing 12-hour AM/PM rollover discrepancies.
`;
