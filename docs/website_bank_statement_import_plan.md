# SubSense AI — Website Bank Statement Import (Phase A) Audit & Implementation Plan

**Scope:** Website-only Bank Statement Import (PDF, CSV, XLS, XLSX) with pre-import human review, UPI & recurring detection, strict file validation/retention, and zero changes to Android SMS, Gmail OAuth, or live AA/FIU production credentials.

---

## 1. Existing Infrastructure Audit

- **Upload Middleware & Routes (`backend/src/routes/receiptRoutes.js`):**
  - Uses `multer` (`v2.5.0`) with `multer.memoryStorage()`, `limits: { fileSize: 5MB, files: 1 }`, JWT `authMiddleware`, and SHA-256 deduplication (`computeFileHash`).
  - Persists files on disk under `backend/storage/receipts/` — for sensitive bank statements, temporary disk persistence is avoided in Phase A; buffers are parsed strictly in memory and pending review state is stored AES-256 encrypted with a strict 24-hour TTL (`expires_at`) and purged immediately on confirm/cancel/expiry.
- **File Validation & PDF Extraction (`backend/src/services/receiptExtractionService.js`):**
  - Enforces MIME + magic byte verification (`validateReceiptFile` checking `%PDF` signatures) and runs `pdf-parse` (`v2.4.5` `PDFParse` with `getText()`, `PasswordException`, `InvalidPDFException`, and explicit `parser.destroy()` cleanup).
  - **Gap:** `backend/package.json` has no CSV/Excel parser installed (`npm ls xlsx exceljs csv-parse` returned empty); must add `xlsx` (for `.xls`/`.xlsx`) plus an RFC-4180 CSV parser with strict formula-injection sanitization and row/page caps.
- **Canonical Bank Normalization & Recurring Pipeline:**
  - `bank.normalizer.js` already supports `detectPaymentRail()`, `parseUpiNarration()`, `normalizeBankPaymentStatus()`, `extractBankReference()`, `hashReference()`, `maskUpiReference()`, `maskUpiVpa()`, `redactBankNarration()`, `normalizeDirection()`, `normalizeBankTransaction()`, `mapRebitDepositTransaction()`, `merchantNeedsReview`, and `extractionConfidence`.
  - `bank.sync.service.js` (`detectBankRecurringSummary`) already computes `POTENTIAL_RECURRING` across `>= 2` completed debits while excluding `failed`, `pending`, `refunded`, `Credit`, and `merchant_needs_review` / `"Unknown Merchant"` rows.
  - **Architectural Compatibility Catch:** `bank_transactions` has a `NOT NULL` foreign key `account_id -> bank_accounts(id)` (`connection_id -> bank_connections(id)`), and `fetchBankTransactionPayments()`, `detectBankRecurringSummary()`, and `/api/payments/rail-breakdown` filter by `(bt.environment = 'live' OR (bt.environment = 'sandbox' AND bt.source = 'BANK_SANDBOX'))`. Adding `(bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT')` alongside a dedicated per-user `bank_connections` (`provider = 'bank_statement'`, `mode = 'statement'`) / `bank_accounts` record keeps statement imports working cleanly in both development and production without faking AA connectivity or modifying sandbox guards.
- **Frontend Upload UI (`ReceiptUploadModal.jsx`, `DashboardMain.jsx`, `BankAccountDetailsModal.jsx`):**
  - `ReceiptUploadModal.jsx` handles single-receipt upload/review; `DashboardMain.jsx` renders the Bank Account card and opens `BankConsentModal` / `BankAccountDetailsModal`. Both need clean entry points to a dedicated `BankStatementImportModal.jsx` supporting multi-row statement review before saving.

## 2. Reusable Files & Functions

- `backend/src/modules/bankIntegration/bank.normalizer.js`: `mapRebitDepositTransaction`, `normalizeBankTransaction`, `detectPaymentRail`, `parseUpiNarration`, `normalizeBankPaymentStatus`, `hashReference`, `maskUpiReference`, `maskUpiVpa`, `redactBankNarration`
- `backend/src/modules/bankIntegration/bank.sync.service.js`: `detectBankRecurringSummary`
- `backend/src/utils/paymentDeduplication.js`: `mergeDuplicatePayments`
- `backend/src/utils/crossSourceMatcher.js`: `evaluateTransactionMatch`, `findCrossSourceCandidates`
- `backend/src/services/receiptExtractionService.js`: `computeFileHash`, `PDFParse` lifecycle pattern
- `backend/src/utils/encryption.js`: `safeEncrypt`, `decryptIfEncrypted`, `validateEncryptionKey`
- `backend/src/utils/dateUtils.js`: `formatCalendarDate`
- `backend/src/middleware/middleware.js`: `authMiddleware`
- `frontend/src/services/apiClient.js`: `authFetch`

## 3. Missing Frontend Components

- `frontend/src/components/dashboard/BankStatementImportModal.jsx`: Multi-step website modal (`Upload` -> `Review & Edit Parsed Transactions` -> `Import Summary`) supporting `.pdf`, `.csv`, `.xls`, `.xlsx`, rail badges (`UPI`, `NACH`, `NEFT`, etc.), ambiguous `Needs Review` warnings, inline merchant/rail/category/direction/include-exclude editing, parsing warnings banner, and explicit confirmation button.
- `frontend/src/services/bankStatementApi.js`: API client functions calling `/api/bank/statements/upload`, `/api/bank/statements/:id`, `/api/bank/statements/:id/confirm`, `/api/bank/statements/:id/cancel`, and `/api/bank/statements`.
- Entry buttons in `frontend/src/pages/DashboardMain.jsx` ("Upload Statement" on Bank Account card) and `frontend/src/components/dashboard/BankAccountDetailsModal.jsx`.

## 4. Missing Backend APIs

Mounted under existing `/api/bank` (`bank.routes.js` -> `bankStatementRoutes.js` / dedicated router `/api/bank/statements`):

- `POST /api/bank/statements/upload`: Validates MIME + magic bytes/content + size (`<= 5MB`) + PDF page limit (`<= 40` pages) + row limit (`<= 2500`), parses PDF/CSV/XLS/XLSX in memory into canonical normalized preview rows (`POTENTIAL_RECURRING` is NOT auto-activated), encrypts preview JSON into `bank_statement_imports` with 24h TTL (`expires_at`), returns parsed rows + parsing warnings + duplicate file warning + temporary retention notice.
- `GET /api/bank/statements`: Lists user's import history (metadata + counts only, no raw statement content).
- `GET /api/bank/statements/:id`: Returns decrypted preview for `pending_review` import belonging to `req.user.id` (rejecting expired or foreign imports).
- `POST /api/bank/statements/:id/confirm`: Accepts user-reviewed/edited/excluded rows, enforces server-side normalization (`normalizeBankTransaction`), preserves encrypted/hashed references, saves confirmed rows to `bank_transactions` (`source: 'BANK_STATEMENT'`, `environment: 'statement'`) under the user's statement `bank_accounts` row, marks `bank_statement_imports` as `'imported'`, immediately purges `parsed_preview_encrypted`, runs `detectBankRecurringSummary(req.user.id)` to tag `POTENTIAL_RECURRING` (without auto-creating confirmed active subscriptions), and returns summary counts (including cross-source Gmail/SMS/Manual/Receipt overlap hints).
- `DELETE /api/bank/statements/:id`: Cancels a pending import, marks `'cancelled'`, and purges `parsed_preview_encrypted`.
- Background/on-demand expired preview cleanup helper purging `parsed_preview_encrypted` where `expires_at <= NOW()`.

## 5. Database Changes Required (Additive Only)

1. New table **`bank_statement_imports`**:
   - `id`, `user_id`, `original_filename`, `file_hash CHAR(64)`, `mime_type`, `file_size`, `file_format VARCHAR(16)`, `bank_name VARCHAR(120)`, `account_last4 VARCHAR(8)`, `status VARCHAR(24)` (`pending_review` | `imported` | `cancelled` | `expired`), `total_parsed INT`, `imported_count INT`, `duplicate_count INT`, `excluded_count INT`, `warnings_json JSON`, `parsed_preview_encrypted LONGTEXT`, `expires_at DATETIME`, `imported_at DATETIME`, `created_at`, `updated_at`.
2. Additive column & index on **`bank_transactions`**:
   - `statement_import_id BIGINT UNSIGNED NULL DEFAULT NULL` + index `(user_id, statement_import_id)`.
3. Update `bank_connections.mode` usage cleanly to support `'statement'` alongside `'sandbox'` / `'live'`, and allow `(bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT')` in read queries (`fetchBankTransactionPayments`, `detectBankRecurringSummary`, `/api/payments/rail-breakdown`), while excluding `provider = 'bank_statement'` from live/sandbox AA connection status on DashboardMain.

## 6. Supported Statement Formats & Limitations

- **CSV (`.csv`)**: Standard comma/semicolon/tab delimited exports from HDFC, ICICI, SBI, Axis, Kotak, etc., including prelude metadata headers before the actual column row (auto-detects header row by matching Date + Narration/Particulars + Debit/Withdrawal/Amount/Credit columns).
- **Excel (`.xls`, `.xlsx`)**: Reads the primary statement sheet (or best matching worksheet containing transaction headers), handles Excel serial/string dates, separate Debit/Withdrawal vs Credit/Deposit columns OR single Amount + Cr/Dr column.
- **PDF (`.pdf`)**: Text-based digital PDF bank statements (`pdf-parse` v2) up to 40 pages / 5 MB using line-grouped tabular date-row extraction; password-protected PDFs and scanned image-only PDFs return clear user-facing errors/warnings rather than silent data loss.
- **Limitations**: Bank statement layouts vary widely across institutions; rows missing dates/amounts generate explicit warnings, ambiguous/missing merchants are flagged `Needs Review` (confidence `35%`) instead of guessed, and multi-line PDF descriptions without clear tabular columns may require user verification in the Review screen before import.

## 7. Implementation Plan

1. Install `xlsx` safely in `backend/` (`npm install xlsx`).
2. Add additive DB schema (`bank_statement_imports` + `bank_transactions.statement_import_id`) in `backend/src/config/db.js`.
3. Create `backend/src/modules/bankIntegration/bankStatementParser.js` (strict MIME + magic bytes validation, size/page/row limits, CSV/XLS/XLSX/PDF extraction, multi-bank column/row detection, formula-injection sanitization, account last-4 & bank name inference, zero raw-content logging).
4. Create `backend/src/modules/bankIntegration/bankStatementService.js` + `bankStatementRoutes.js` and mount at `/api/bank/statements` cleanly; update `paymentRoutes.js` & `bank.sync.service.js` env filters for `'BANK_STATEMENT'` cleanly without touching AA/sandbox guards.
5. Add `frontend/src/services/bankStatementApi.js`, `BankStatementImportModal.jsx`, CSS styling, and modal trigger on `DashboardMain.jsx` & `BankAccountDetailsModal.jsx`.
6. Create automated suite `backend/test_bank_statement_import.js` covering CSV, XLSX, XLS, PDF, spoofed/malicious file rejection, page/size limits, review edits & exclusions, confirmation -> `POTENTIAL_RECURRING` without auto-subscription, cross-source dedup (Bank/Gmail/SMS/Manual/Receipt), cross-user isolation, and expired retention purge; run full test suite + `frontend` `npm run build`.

## 8. Test Cases

1. Spoofed MIME/extension (`.exe` renamed to `.pdf` / `.xlsx`), empty file, oversize (`> 5MB`), encrypted PDF, and formula-injection CSV cells (`=CMD(...)`).
2. CSV multi-format parsing (separate Withdrawal/Deposit vs Amount+Dr/Cr columns, bank metadata header rows, INR commas, DD/MM/YYYY dates).
3. Real XLS & XLSX workbook generation + parsing (including Excel date serials & UPI narrations).
4. Digital PDF statement parsing (multi-line UPI rows + page limit enforcement).
5. Ambiguous UPI merchant (`UPI/DR/998877665544/NA`, `P2P TRANSFER 9876543210@ybl`) flagged `Needs Review` and excluded from recurring grouping.
6. Interactive confirm workflow: user edits ambiguous merchant, excludes an erroneous row, confirms -> persisted as `BANK_STATEMENT` with masked ref/VPA, SHA-256 ref hash & AES-256 encrypted fields, `parsed_preview_encrypted` purged immediately, `POTENTIAL_RECURRING` flagged across 2+ monthly UPI rows without auto-creating confirmed `subscriptions`.
7. Cross-source duplicate check across Gmail + SMS + Manual + Receipt + Statement Import.
8. Strict tenant isolation (`User B` cannot view/confirm/delete `User A` import) + 24h expired import cleanup purge.
