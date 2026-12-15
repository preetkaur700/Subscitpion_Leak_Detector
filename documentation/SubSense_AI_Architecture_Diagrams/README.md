# SubSense AI — Architecture & Workflow Diagrams

This directory contains standalone, high-resolution SVG diagrams detailing the complete architectural blueprint and engineering workflows of **SubSense AI — Subscription Leak Detector**.

---

## Diagram Catalog

| File Name | Architecture Domain | Description |
| :--- | :--- | :--- |
| **01_overall_system_architecture.svg** | Complete System Topology | End-to-end multi-tier architecture spanning Client Layer, Reverse Proxy, Node.js/Express Backend, MySQL 8 Database, and External Cloud APIs. |
| **02_frontend_backend_communication.svg** | Network & Protocol Protocol | RESTful API transport, JWT Bearer tokens, HttpOnly cookies, apiClient.js transparent 401 retry interceptor, and OWASP security headers. |
| **03_database_er_diagram.svg** | Relational Database Schema | Full ER diagram representing all 13 MySQL tables, Primary Keys, Foreign Keys, Unique constraints, and relational cardinality. |
| **04_authentication_security_workflow.svg** | Authentication & Cryptography | Local user registration, email verification, login brute-force lockout, session issuance, refresh token rotation, replay attack prevention, and Google OAuth 2.0 with cryptographic state nonces. |
| **05_gmail_integration_sync_workflow.svg** | Gmail Ingestion & Webhooks | OAuth 2.0 `gmail.readonly` flow, AES-256-CBC token encryption, query filtering, recursive MIME decoding, adaptive pacing delays, and Google Cloud Pub/Sub push webhooks. |
| **06_ai_receipt_extraction_workflow.svg** | AI Invoice OCR & Parsing | Multer file upload, magic bytes validation, SHA-256 duplicate detection, Google Gemini 3.5 Flash multimodal extraction, and `pdf-parse` v2 text fallback. |
| **07_payment_subscription_detection_workflow.svg** | Detection & Classification Engine | Non-financial spam filter, payment confirmation validator, service disambiguation, 3-way classification (Subscription vs One-Time vs Needs Review), and Leak Score calculation. |

---

## Mermaid Representations

### 1. Overall System Architecture
```mermaid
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
```
