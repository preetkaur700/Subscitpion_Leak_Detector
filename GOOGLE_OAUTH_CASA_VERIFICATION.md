# SubSense AI — Google OAuth Verification & CASA Assessment Guide

This document outlines the official process, technical architecture, and external steps required to achieve **Production Google OAuth Verification** and **Cloud Application Security Assessment (CASA) Tier 2** certification for SubSense AI.

---

## 1. Scope Classification & CASA Applicability

SubSense AI intentionally utilizes a **two-tier separated authentication architecture**:

| Scope | Type | Purpose | Verification Tier |
| :--- | :--- | :--- | :--- |
| `openid` | Non-sensitive | OpenID Connect token | Standard |
| `userinfo.email` | Non-sensitive | Sign-in identity & communication | Standard |
| `userinfo.profile` | Non-sensitive | Display name & avatar | Standard |
| `gmail.readonly` | **Restricted** | Reading invoice & payment receipts | **CASA Tier 2 Assessment Required** |

### Why `gmail.readonly` is the Minimum Necessary Scope
Under Google API User Data Policy, applications must request the minimum scope necessary:
* `gmail.metadata` only returns message headers (`Subject`, `From`, `Date`). It does **not** provide the message body, invoice details, transaction line items, currency codes, or payment amounts.
* SubSense AI extracts subscription financial records (e.g. ₹649 for Netflix, $20 for ChatGPT, billing renewal dates, and payment IDs) directly from merchant receipts.
* Because merchant invoices frequently deliver payment totals inside structured HTML or plain text bodies, **`https://www.googleapis.com/auth/gmail.readonly` is strictly the minimum scope** capable of fulfilling the core value proposition.
* SubSense AI does **not** request write, send, delete, or modify scopes (`gmail.modify`, `gmail.compose`, `mail.google.com`).

---

## 2. Google Cloud Console Setup (Step-by-Step)

The project owner must execute these steps in the [Google Cloud Console](https://console.cloud.google.com/):

### Step A: OAuth Consent Screen Configuration
1. Navigate to **APIs & Services > OAuth consent screen**.
2. Select **User Type**: **External**.
3. Fill in **App Information**:
   * **App Name**: `SubSense AI`
   * **User support email**: `support@yourdomain.com` (must be a valid, monitored mailbox)
   * **App logo**: 120x120px PNG with transparent or dark background.
4. **App Domain**:
   * **Application home page**: `https://yourdomain.com`
   * **Application privacy policy link**: `https://yourdomain.com/privacy`
   * **Application terms of service link**: `https://yourdomain.com/terms`
5. **Authorized Domains**:
   * Add your top-level domain: `yourdomain.com`.
   * Note: The domain must be verified in [Google Search Console](https://search.google.com/search-console) under the same Google account.
6. **Developer Contact Information**: `admin@yourdomain.com`.

### Step B: Scopes Configuration
1. Click **Add or Remove Scopes**.
2. Add non-sensitive: `userinfo.email`, `userinfo.profile`, `openid`.
3. Add restricted: `https://www.googleapis.com/auth/gmail.readonly`.
4. In the **Justification for restricted scopes** prompt, submit the following exact text:
   > *"SubSense AI scans user Gmail inboxes strictly for recurring subscription and payment receipts (e.g., Netflix, Spotify, AWS, SaaS licenses) to help users identify unused subscriptions and stealth price increases. The app accesses only receipt and billing transaction emails to extract the merchant name, amount, currency, and renewal date. Data is never used for advertising, never sold, and never used to train machine learning models. Read-only access to message bodies is required because invoice amounts and billing dates are contained in the receipt body."*

### Step C: OAuth Client Credentials
Maintain **strict separation** between development and production credentials:

1. **Development Client**:
   * Name: `SubSense AI - Local Dev`
   * Authorized JavaScript origins: `http://localhost:5173`
   * Authorized redirect URIs:
     * `http://localhost:5000/api/auth/google/callback` (Login callback)
     * `http://localhost:5000/api/gmail/callback` (Gmail connect callback)

2. **Production Client**:
   * Name: `SubSense AI - Production`
   * Authorized JavaScript origins: `https://yourdomain.com`
   * Authorized redirect URIs:
     * `https://api.yourdomain.com/api/auth/google/callback`
     * `https://api.yourdomain.com/api/gmail/callback`

---

## 3. CASA Tier 2 Security Assessment

Because `gmail.readonly` is a restricted scope, Google mandates an annual **Cloud Application Security Assessment (CASA)**.

### CASA Requirements Checklist:
1. **ASVS Level 2 Verification**: Application must pass the OWASP Application Security Verification Standard (ASVS) Level 2 benchmark.
2. **Authorized Security Lab**: Assessment must be conducted by a Google-authorized third-party lab (e.g., Bishop Fox, TAC Security, Leviathan Security Group, NCC Group).
3. **Automated & Manual Testing**:
   * SAST (Static Application Security Testing) scan results with no unresolved Critical or High vulnerabilities.
   * DAST (Dynamic Application Security Testing) of public endpoints.
   * Infrastructure configuration review (SSL/TLS cipher suite >= TLSv1.2, HTTP Strict Transport Security - HSTS).
4. **Letter of Validation (LOV)**:
   * The lab issues a Letter of Validation upon remediation of all findings.
   * Submit the LOV directly to Google's Trust & Safety review team through the Cloud Console.

### SubSense AI Built-In CASA Defenses (Already Implemented in Code):
* **Cryptographic Token Storage**: OAuth refresh tokens are encrypted at rest using AES-256-GCM (`encryption.js`).
* **Multi-Tenant Isolation**: Queries enforce `WHERE user_id = ?` with parameterization, preventing IDOR.
* **Session Lifecycle**: Database session tracking with explicit revocation (`sessions` table) and password-change invalidation.
* **Brute-Force & Timing Mitigation**: Rate limiters on auth routes (`express-rate-limit`) and dummy bcrypt computations on unknown user logins.
* **Input Sanitization**: Defense against NaN, negative, and infinite financial values (`subscriptionDetector.js`).
* **Data Minimization & User Control**: Users can independently purge scanned emails while keeping accounts, or trigger full account destruction with complete cascading deletion (`DELETE /api/auth/scanned-data`).

---

## 4. Video Demonstration Requirements for Google Review

Google requires a YouTube video link demonstrating the app's OAuth integration before approving verification.

### Video Checklist:
1. **Format**: Unlisted YouTube video.
2. **Audio/Captions**: Clear English narration or textual callouts explaining each action.
3. **Address Bar Visibility**: The browser address bar **MUST be clearly visible** throughout the video showing:
   * The application URL (`https://yourdomain.com` or localhost during staging).
   * The OAuth consent screen URL showing the exact `client_id` matching your Google Cloud Console project.
4. **Flow to Demonstrate**:
   * User logs into SubSense AI via Google Sign-In (showing non-sensitive scopes).
   * User clicks **Connect Gmail** from the dashboard or onboarding.
   * Point out the consent screen showing `SubSense AI` requesting permission to view email messages.
   * Complete the authorization.
   * Show the redirected dashboard displaying detected subscriptions.
   * Navigate to **Settings** and show the **"Delete Scanned Data Only"** button, showing user control over data.

---

## 5. Development vs Production OAuth Configuration

In your environment configuration, maintain isolated variables:

```bash
# =============================================================
# DEVELOPMENT ENVIRONMENT (.env.development)
# =============================================================
GOOGLE_CLIENT_ID=556116391456-dev...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-dev...
GOOGLE_CALLBACK_URL=http://localhost:5000/api/auth/google/callback
GOOGLE_GMAIL_CALLBACK_URL=http://localhost:5000/api/gmail/callback
FRONTEND_URL=http://localhost:5173

# =============================================================
# PRODUCTION ENVIRONMENT (.env.production)
# =============================================================
GOOGLE_CLIENT_ID=556116391456-prod...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-prod...
GOOGLE_CALLBACK_URL=https://api.yourdomain.com/api/auth/google/callback
GOOGLE_GMAIL_CALLBACK_URL=https://api.yourdomain.com/api/gmail/callback
FRONTEND_URL=https://yourdomain.com
```

---

## 6. Verification Status Summary

* **Code Architecture**: Ready & compliant (separate scopes, AES-256-GCM token encryption, minimal permissions, data deletion tools).
* **Consent Screen Code**: Ready with privacy policy and terms links.
* **External Action Required**:
  1. Project owner must publish app from Testing to Production in Google Cloud Console.
  2. Complete Google Search Console domain ownership verification.
  3. Record and submit the YouTube demonstration video.
  4. Schedule CASA Tier 2 assessment with an authorized lab.
