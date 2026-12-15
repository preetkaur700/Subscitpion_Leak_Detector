# Superseded: transaction-only cleanup plan

The user has since requested a full database reset. This earlier transaction-only plan and its script are not the current execution plan. Use [DATABASE_RESET_PLAN.md](DATABASE_RESET_PLAN.md) and `backend/scripts/reset_application_data.js` for the current audited scope. The old transaction-only script is disabled.

# Complete transaction dataset audit and cleanup plan

**Phase 1 status:** read-only inspection completed. No database rows or project files were changed; no backup was created. The proposed cleanup is for review only.

**Database:** MySQL 8.0.46, schema `subscription_leak_detector`. Table counts below were read from the connected database. All inspected base tables use InnoDB. The schema and migration files were inspected; no migration/schema changes are proposed.

## Transaction data locations

| Location | Count / size | Data source and classification | Relationships / impact | Proposed disposition |
|---|---:|---|---|---|
| MySQL `bank_transactions` | **278 rows**: 270 `BANK_SANDBOX`/`sandbox`; 8 `Bank`/`sandbox` | Persisted bank transaction records. 270 clearly synthetic; 8 source labels are ambiguous, but this request covers all transaction datasets. No live or statement-source rows found. | FK `account_id -> bank_accounts.id` and `user_id -> users.id`, both cascade from parent to transaction. Deleting these child rows alone preserves accounts/connections/consents and users. Statement import ID is not a declared FK. | Delete all 278 rows. Keep bank parent records. |
| MySQL `payments` | **48 rows**: Gmail 43, manual 1, receipt 3, SMS 1 | Persisted payment/transaction records from real/user-entered source categories; no synthetic source group identified. | FK only to `users.id` (cascade from user to payments). No DB FK from subscriptions, receipts, SMS imports, or notifications to payment rows. `subscriptions.last_payment_id`, `receipts.saved_payment_id`, `sms_imports.payment_id`, and `notifications.related_payment_id` are non-FK references. | Delete all 48 payment rows as requested. Preserve subscriptions/receipts/SMS metadata; payment pointers in subscriptions/receipts are left as stored and may no longer resolve. SMS pointer is cleared with its content. Related payment notifications are removed (30). |
| MySQL `bank_transactions_phase1_upi_backup_20261213` | **278 rows** | Historical bank transaction snapshot; 270 sandbox-marked and 8 other sandbox-environment rows. | Snapshot table has no FK to live bank records; deleting live rows does not clear it. | Delete all 278 snapshot rows; keep table/schema. |
| MySQL `bank_transactions_security_backup_20261213` | **278 rows** | Historical security-hardening snapshot of bank transactions. | No FK to live bank records. Contains transaction fields, including historically copied sensitive fields. | Delete all 278 snapshot rows; keep table/schema. |
| MySQL `payments_phase1_upi_backup_20261213` | **48 rows**: Gmail 43, manual 1, receipt 3, SMS 1 | Historical payment snapshot. | No FK to live payment rows. | Delete all 48 snapshot rows; keep table/schema. |
| MySQL `payments_one_time_backup_20261213` | **4 rows**, all Gmail | Historical subset copied during one-time-payment reclassification. | No FK to live payment rows. | Delete all 4 snapshot rows; keep table/schema. |
| `backend/data/sandbox/transactions.json` | **258 transaction objects**, 100,354 bytes | Explicit fictional sandbox data, read by `sandboxDataset.js` for sandbox provider transactions and ground-truth evaluation. | The sandbox loader reads this path at module load in non-production mode. Removing the file would break sandbox module loading. | Back up, then replace transaction and ground-truth arrays with empty arrays, retaining the JSON shape/path and provider implementation. |
| MySQL `sms_imports` | **1 import row**; JSON lengths currently 17 extracted and 14 original items | Import metadata plus source message/extraction content; the matching normalized SMS payment is included in the 48 payments above. | `payment_id` and `subscription_id` are not FKs. Preserve the row and metadata; preserve its subscription link. | Keep row, clear transaction content (`extracted_data` to `{}`, `original_extracted_data`, `field_corrections`, `raw_text`, `possible_matches_json` to `NULL`) and clear dangling `payment_id`. This is a deliberate payload cleanup, not deletion of import metadata. |
| MySQL `notifications` | **32 rows**; 30 have `related_payment_id` (27 `new_subscription`, 3 `leak_detected`), 2 `sync_failure` | App notifications, not transaction table rows; 30 point to payment IDs. Notification text can refer to payment/transaction context. | `related_payment_id` has no FK. Leaving the rows could retain transaction details and dangling references. | Delete the 30 payment-linked notifications; preserve the 2 unrelated sync-failure notifications. |
| MySQL `bank_statement_imports` | **0 rows** | No imported statement records or pending preview records currently stored. | User FK only. Parsed preview has no separate transaction table FK. | Preserve table and metadata; current count is zero. At execution, abort if its row count differs from zero. |

### Other transaction-adjacent records and files

| Location | Count / size | Classification and proposed handling |
|---|---:|---|
| MySQL `subscriptions` | **26 rows** | Preserve all rows and exact values/IDs. This includes 7 originally sourced from `BANK_SANDBOX`; do not remove or rewrite them. There is no FK from subscriptions to payments/bank transactions. |
| MySQL `subscriptions_phase1_upi_backup_20261213` | **26 rows** | Subscription snapshot. Preserve in full. |
| MySQL `subscriptions_audit_backup_20261213` | **581 rows** | Historical subscription/audit snapshot. Preserve in full. |
| MySQL `receipts` | **6 rows**, 3 `saved_payment_id` links | Receipt source records with file and parsed receipt fields. Preserve all rows and values per instruction. Their payment links may no longer resolve after payment deletion. |
| `backend/storage/receipts/` | **16 PDF files**, 683 bytes each; 10,928 bytes total | Receipt source evidence; their contents have not been classified as synthetic. Preserve all files. The project file listing is included below. |
| MySQL `bank_connections`, `bank_accounts`, `bank_consents` | 2, 4, 2 rows | Includes sandbox connection shells. Preserve all; bank transaction FK direction allows child row deletion without parent deletion. |
| MySQL `gmail_connections` | **4 rows** | Preserve connections and credentials. |
| MySQL `sms_imports` metadata | **1 row** | Preserve import row, status, sender/source information, hashes/fingerprints, timestamps, scan/device/batch fields, and subscription link. Only transaction-bearing content fields described above are cleared. |
| MySQL `historical_scan_jobs` | **1 row** | Job metadata and aggregate counters, not transaction detail rows. Preserve. |
| MySQL `audit_migrations` | **6 rows** | Migration keys and audit summaries/counters, not transaction records. Preserve. |
| MySQL `subscription_usage_events` / `subscription_usage_tracking` | **0 / 2 rows** | Preserve; these are subscription usage records, not transaction records. |
| MySQL `source_connections` | **0 rows** | No rows present. Preserve schema. |

Receipt files found (all preserved):

```text
backend/storage/receipts/receipt_18_1796145013860_5183e9d2eba8.pdf
backend/storage/receipts/receipt_18_1796145016554_ca917f476cb4.pdf
backend/storage/receipts/receipt_18_1797184444028_2383bb6ea195.pdf
backend/storage/receipts/receipt_18_1797184446742_e9e2da5d5870.pdf
backend/storage/receipts/receipt_18_1797186041957_c75b9801a160.pdf
backend/storage/receipts/receipt_18_1797186043583_36013d8cc02e.pdf
backend/storage/receipts/receipt_18_1797186293530_0079317fa15d.pdf
backend/storage/receipts/receipt_18_1797186294913_c02464187811.pdf
backend/storage/receipts/receipt_18_1797186487957_a50fb44b218d.pdf
backend/storage/receipts/receipt_18_1797186489222_d665dc74709e.pdf
backend/storage/receipts/receipt_18_1797188207860_c8fb1e8935b9.pdf
backend/storage/receipts/receipt_18_1797188208942_182edbddf326.pdf
backend/storage/receipts/receipt_18_1797224294594_3beed5aff07e.pdf
backend/storage/receipts/receipt_18_1797224296142_ce214767315a.pdf
backend/storage/receipts/receipt_18_1797224824063_e945dbf65599.pdf
backend/storage/receipts/receipt_18_1797224825122_b239a2666fdb.pdf
```

## Other project files reviewed

- `backend/database/schema.sql`, `backend/src/config/db.js`, and `backend/scripts/reset_dev_database.sql` contain schema/migration or reset logic, not transaction datasets. Preserve unchanged. The reset script is destructive and is not part of this plan.
- Root `subsription-leak-detector.sql` is a 1,444-byte schema-only SQL file; it contains no transaction inserts. Preserve.
- Other JSON files are package manifests/lockfiles, nodemon configuration, VS Code configuration, or test-runner configuration. No other persistent production transaction JSON/CSV/database/cache files were found outside `node_modules` and VCS metadata.
- Tests contain mock/sample transaction values in source code, but those are test fixtures/code, not persisted app datasets. Keep all tests and transaction parsers/APIs/adapters unchanged.
- `backend/src/modules/bankIntegration/sandboxDataset.js` constructs transactions from the JSON file; preserve the implementation. The proposed empty JSON file makes its data loader return an empty transaction list while keeping the module path available.

## Proposed exact database row scope

Delete **934 rows** across six transaction tables:

- `bank_transactions`: 278
- `payments`: 48
- `bank_transactions_phase1_upi_backup_20261213`: 278
- `bank_transactions_security_backup_20261213`: 278
- `payments_phase1_upi_backup_20261213`: 48
- `payments_one_time_backup_20261213`: 4

Also delete 30 payment-linked notification rows and clear the transaction-bearing payload fields in the one SMS import row. Empty (do not remove) the sandbox JSON transaction and ground-truth arrays (258 transaction objects). These are proposed counts from the audit; the script rechecks exact counts at execution and aborts if they differ.

## Preserve without modification

Preserve all users/authentication records (6 users), all 26 subscriptions and their IDs/values/statuses/metadata, 4 Gmail connections and credentials, 6 receipt records, all 16 receipt PDFs, SMS import metadata and subscription association, 2 bank connections, 4 bank accounts, 2 bank consents, bank statement import table/metadata, schema/migrations, subscription tables/snapshots, APIs, parsers, detection logic, OAuth/encryption/AA/FIU configuration, and environment files. User records, subscriptions, Gmail connections, bank parents, receipts, and relevant import metadata are hashed before and after the proposed transaction by the script; SMS metadata is separately hashed excluding the payload fields intentionally cleared.

## Risks and limitations to review

1. Payment history and transaction history will be empty. Any page/API that expects payment records may show empty results; transaction/payment detection functionality remains, and future ingestion can create new records.
2. Thirty payment-linked notifications will be removed. Two unrelated sync-failure notifications remain.
3. Subscription payment pointers (`last_payment_id`) and receipt pointers (`saved_payment_id`) remain unchanged by the strict metadata-preservation rule and may be dangling. The SMS import's `payment_id` is cleared because its extracted transaction payload is cleared. No FK cascades into subscriptions or parents.
4. Receipt rows and PDFs are explicitly preserved. They may contain transaction details; therefore a literal purge of all transaction facts from source evidence cannot be guaranteed while preserving those receipt files and their metadata. This plan deletes receipt-derived normalized payment rows only.
5. `historical_scan_jobs`/migration audit counters remain as operational history; they are aggregate metadata, not transaction rows.
6. Backup verification is planned to confirm successful full `mysqldump` completion, nonzero SQL with schema/data markers, and a byte/hash/JSON parse check for the sandbox file. A restore test into a separate MySQL instance is not available in this workspace and must not be represented as completed.

## Backup and execution procedure

The prepared script is `backend/scripts/cleanup_verified_sandbox_data.js`. It defaults to read-only reporting. Execution requires both `--execute` and `--confirm=DELETE_ALL_TRANSACTION_DATASETS`; this guard does not replace the explicit final approval required in chat. `mysqldump 8.0.46` is installed at `C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe`; the script supports this path and `MYSQLDUMP_PATH` override. `backend/.gitignore` now excludes `/backups/` so a future dump is not accidentally added to source control.

After approval the script will create, before mutation:

- `backend/backups/subscription_leak_detector_pre_transaction_cleanup_<timestamp>.sql` — complete database dump using `mysqldump --single-transaction --routines --triggers --events --hex-blob`.
- `backend/backups/transactions_pre_cleanup_<timestamp>.json` — exact original sandbox JSON, verified byte count, SHA-256 and parseable transaction count.

It then rechecks/locks the expected rows, deletes only the six named tables' rows and 30 payment-linked notifications inside an InnoDB transaction, clears the specified SMS payload fields, and empties sandbox JSON while retaining its expected structure. On SQL/assertion failure it rolls back and restores the original JSON if needed. It asserts user/subscription/connection/receipt invariants and checks remaining foreign-key orphan counts. It uses neither `TRUNCATE` nor `DROP`. The planned dump validation checks successful exit, nonzero size, and SQL schema/data markers; a restore test has not been run and would need a separate MySQL instance.

**Current live totals:** 6 users; 26 subscriptions; 48 payments; 278 bank transactions; 2 bank connections; 4 bank accounts; 2 consents; 0 statement imports; 4 Gmail connections; 6 receipts; 1 SMS import; 32 notifications. No deletion has been run and no backup exists yet.
