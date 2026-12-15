# SubSense AI complete database reset plan

**Status: reset completed after explicit user approval.** The audit and plan are retained below; execution results are recorded at the end.

## Live database inventory

Database: `subscription_leak_detector`, MySQL 8.0.46. The live server reports `read_only=0`; the queries in this audit were SELECT/metadata queries. All 41 base tables inspected are InnoDB.

| Table | Rows now | Plan | Notes |
|---|---:|---|---|
| `audit_migrations` | 6 | Preserve | Migration/audit markers prevent startup from recreating historical snapshots. |
| `bank_accounts` | 4 | Delete rows | Bank account records. |
| `bank_connections` | 2 | Delete rows | Includes sandbox provider connection records. |
| `bank_consents` | 2 | Delete rows | Bank consent records. |
| `bank_statement_imports` | 0 | Delete rows | Empty currently; table retained. |
| `bank_transactions` | 278 | Delete rows | All live bank transaction records, including sandbox and ambiguous-source rows. |
| `bank_transactions_phase1_upi_backup_20261213` | 278 | Delete rows | Historical transaction snapshot; table retained. |
| `bank_transactions_security_backup_20261213` | 278 | Delete rows | Historical transaction snapshot; table retained. |
| `email_delivery_events` | 0 | Delete rows | Empty currently. |
| `email_otp_challenges` | 0 | Delete rows | Empty currently. |
| `email_suppressions` | 0 | Delete rows | Empty currently. |
| `email_verification_tokens` | 0 | Delete rows | Empty currently. |
| `exchange_rates` | 996 | Preserve | Shared FX reference rates required for normal app behavior; not per-user/test data. |
| `gmail_connections` | 4 | Delete rows | Includes stored OAuth tokens; credentials/config files remain untouched. |
| `historical_scan_jobs` | 1 | Delete rows | Per-user scan history. |
| `mobile_devices` | 0 | Delete rows | Empty currently. |
| `notifications` | 32 | Delete rows | All app notifications. |
| `password_reset_sessions` | 0 | Delete rows | Empty currently. |
| `password_reset_tokens` | 0 | Delete rows | Empty currently. |
| `payments` | 48 | Delete rows | Gmail, manual, receipt, and SMS-derived payment rows. |
| `payments_one_time_backup_20261213` | 4 | Delete rows | Historical payment snapshot. |
| `payments_phase1_upi_backup_20261213` | 48 | Delete rows | Historical payment snapshot. |
| `push_subscriptions` | 0 | Delete rows | Empty currently. |
| `receipts` | 6 | Delete rows | Receipt records and extracted payload metadata. |
| `registration_sessions` | 0 | Delete rows | Empty currently. |
| `schema_migrations` | 1 | Preserve | Migration ledger required to keep schema state and avoid replaying migrations. |
| `sessions` | 24 | Delete rows | Login sessions. |
| `sms_imports` | 1 | Delete rows | SMS import metadata and extracted payloads. |
| `sms_scan_jobs` | 0 | Delete rows | Empty currently. |
| `source_connections` | 0 | Delete rows | Empty currently. |
| `subscription_usage_events` | 0 | Delete rows | Empty currently. |
| `subscription_usage_tracking` | 2 | Delete rows | Usage tracking settings/state. |
| `subscriptions` | 26 | Delete rows | All current subscriptions. |
| `subscriptions_audit_backup_20261213` | 581 | Delete rows | Historical subscription snapshot. |
| `subscriptions_phase1_upi_backup_20261213` | 26 | Delete rows | Historical subscription snapshot. |
| `two_factor_backup_codes` | 10 | Delete rows | Authentication records. |
| `two_factor_login_challenges` | 0 | Delete rows | Empty currently. |
| `two_factor_security_events` | 23 | Delete rows | User security history. |
| `user_currencies` | 0 | Delete rows | Empty currently. |
| `user_source_preferences` | 6 | Delete rows | Per-user integration preferences. |
| `users` | 6 | Delete rows | All user accounts and embedded credentials. |

**Totals:** 2,693 rows across 41 tables. Proposed deletion: **1,690 rows across 38 tables**. Proposed preserved system/migration rows: **1,003 rows** (`exchange_rates` 996, `audit_migrations` 6, `schema_migrations` 1). Zero-count tables remain in place and are included in the reset's empty-table verification.

## Foreign keys, triggers, events, and reset order

The audit found **37 declared FK relationships**, all `ON DELETE CASCADE`, primarily from per-user tables to `users`, bank accounts to bank connections, bank transactions to bank accounts, and usage events to usage tracking. The reset deletes each child table before its parent, then deletes users last. It does not disable FK checks. All tables are InnoDB, so row deletes and verification can run in one transaction.

No MySQL triggers, scheduled database events, or stored routines exist in this schema. No repository cron schedule or cron dependency was found. The server does start Gmail background sync timers after startup; after this reset there will be no users or Gmail connections to sync. The OAuth state manager also has an in-process cleanup timer but it does not seed records.

## Startup/backfill behavior reviewed

- `initializeDatabase()` can backfill subscriptions from completed recurring payments and copies a user's Gmail token into `gmail_connections`. With `payments` and `users` empty, both create no rows.
- Migration code can create historical snapshot tables if corresponding `audit_migrations` keys are missing. The plan preserves all 6 audit migration markers, so those snapshot creation blocks remain skipped. The existing snapshot tables are emptied but not dropped.
- No automatic demo-user or test-data seeder was found in server startup/package scripts. Normal registration, integrations, and webhook workflows can create new data after reset.
- `exchange_rates` is retained as shared reference data. Registration/API/user-dependent data tables are cleared.
- External Gmail provider mailboxes and bank providers are not modified. Only local database connection/token rows are reset; `.env` OAuth/client credentials and encryption keys are preserved.

## Files to back up and then clear

| Path | Current size / records | Proposed action |
|---|---:|---|
| `backend/data/sandbox/transactions.json` | 100,354 bytes; 258 transaction objects | Back up, then replace with the same sandbox JSON structure and empty transaction/ground-truth arrays. This preserves the loader path/provider code without retaining dataset records. |
| `backend/storage/receipts/` | 16 PDFs, 683 bytes each (10,928 bytes total) | Back up every individually listed PDF below, then remove those files. Keep the directory. |
| `testsprite_tests/tmp/mcp.log` | 7,251 bytes; 30 lines | Test-runner temporary log. Content was not printed; inspection found 9 lines with transaction/payment/subscription/receipt terms and 1 line with a token/secret/password/authorization term. Back up, then remove this exact log file. |
| `testsprite_tests/tmp/config.json` | 136 bytes | Test-runner configuration, not user/application records. Preserve. Its contents were read after the workspace access restriction required an elevated read-only command. |

The 16 exact receipt file paths are listed in the reset script manifest `backend/scripts/reset_application_data.js`. The audited names are `receipt_18_1796145013860_5183e9d2eba8.pdf`, `receipt_18_1796145016554_ca917f476cb4.pdf`, `receipt_18_1797184444028_2383bb6ea195.pdf`, `receipt_18_1797184446742_e9e2da5d5870.pdf`, `receipt_18_1797186041957_c75b9801a160.pdf`, `receipt_18_1797186043583_36013d8cc02e.pdf`, `receipt_18_1797186293530_0079317fa15d.pdf`, `receipt_18_1797186294913_c02464187811.pdf`, `receipt_18_1797186487957_a50fb44b218d.pdf`, `receipt_18_1797186489222_d665dc74709e.pdf`, `receipt_18_1797188207860_c8fb1e8935b9.pdf`, `receipt_18_1797188208942_182edbddf326.pdf`, `receipt_18_1797224294594_3beed5aff07e.pdf`, `receipt_18_1797224296142_ce214767315a.pdf`, `receipt_18_1797224824063_e945dbf65599.pdf`, and `receipt_18_1797224825122_b239a2666fdb.pdf`.

Other project JSON/SQL files are package manifests/locks, configuration, schema, or reset scripts, not persisted user datasets. `backend/database/schema.sql`, `backend/src/config/db.js`, `backend/scripts/reset_dev_database.sql`, the root `subsription-leak-detector.sql`, all tests/fixtures, parsers, integrations, APIs, source code, `.env`, OAuth/encryption configuration and secrets are preserved. `backend/scripts/reset_dev_database.sql` is destructive but is not invoked by startup; it will not be run.

## Proposed reset script and backup plan

Prepared script: `backend/scripts/reset_application_data.js`. Default mode runs a read-only report. Actual execution requires `--execute` and `--confirm=RESET_ALL_APPLICATION_DATA`, and must not be run until the user separately gives final approval. The manifest rejects any changed database table list, table row count, sandbox file count, or receipt file list/size so the reset must be re-audited if the live state changes.

After final approval, stop the backend/worker and block concurrent writes during execution. The script will first create:

- `backend/backups/application_reset_<timestamp>/subscription_leak_detector.sql` — full mysqldump with schema, rows, routines, triggers and events.
- `backend/backups/application_reset_<timestamp>/transactions.json` — original sandbox data file.
- `backend/backups/application_reset_<timestamp>/receipts/<exact original filenames>` — copies of all 16 PDFs.
- `backend/backups/application_reset_<timestamp>/test_artifacts/mcp.log` — copy of the temporary test-runner log.

The script verifies the dump process exit, nonzero size, SQL schema/data statements, and SHA-256; the project files (including the test-runner log) are checked byte-for-byte against their source and the JSON is parsed and record-count checked before deletion. A restore test would require a separate isolated MySQL instance; there is no such instance identified in this workspace, so the plan does **not** claim restore testing. If a restore test is a prerequisite, it must be completed in a separately provisioned disposable instance before final approval.

After backups, the script rechecks exact counts, opens a DB transaction, deletes rows from the 38 explicit tables in child-first order, empties the sandbox fixture, removes only the 16 enumerated PDFs, checks all cleared table counts are zero, verifies preserved-table hashes, and checks all declared FK relationships for orphans. On failure before commit, SQL changes roll back and copied files are restored. It uses no `DROP DATABASE`, `DROP TABLE`, or `TRUNCATE`.

## Post-reset checks to run only after approval

The reset script verifies table counts, migration/reference rows, file state, and FK integrity. After approval and reset, additionally run backend startup, frontend production build, registration/login, Gmail connection, bank statement upload, receipt upload, transaction fetch/save, and subscription detection/creation workflows. Tests that create a user or sample transaction must be cleaned up afterward so the database remains fresh. Gmail OAuth reauthorization and external-provider functionality depend on valid configured credentials and network/provider access.

At the point this plan was prepared, no backup, deletion, backend startup test, frontend build, or workflow test had been run; the subsequently approved execution is documented below.

## Execution and verification results

The user approved the reset with “all data reset”. The backend listener on port 5000 was stopped before reset to prevent concurrent writes. The guarded reset script revalidated every audited table count and file inventory, wrote the backups below, deleted the planned rows in a transaction, and committed successfully.

### Records and files removed

- Deleted **1,690 database rows from 38 tables**, including users, all 26 live subscriptions, all payment/bank transaction rows and snapshots, all 607 subscription snapshot rows, authentication/session data, receipt/SMS data, usage tracking, connection records, and notifications.
- All 38 reset tables now contain zero rows. The database still has 41 tables.
- Removed all **16 receipt PDFs** (10,928 bytes total) and `testsprite_tests/tmp/mcp.log` (7,251 bytes) after verified backups.
- Replaced `backend/data/sandbox/transactions.json` with its empty structure; it now contains zero transaction objects. The data file remains so sandbox provider code can load normally without fixture records.
- Temporary test users and their test-generated subscriptions, payments, statement transactions/import, receipt, sessions, and related rows/files were removed after smoke tests.

### Preserved state

- `exchange_rates`: 996 rows.
- `audit_migrations`: 6 rows.
- `schema_migrations`: 1 row.
- All 41 tables, schema, and indexes remain. The reset script issued only row `DELETE`s; no schema drop/truncate/foreign-key disabling was used.
- `.env`, OAuth/encryption credentials, application source, backend routes, frontend components, transaction/parser logic, integration code, package files, the empty receipts directory, and `testsprite_tests/tmp/config.json` remain.

### Backups

Backup directory: `backend/backups/application_reset_2026-12-14T07-29-18-893Z/`

- `subscription_leak_detector.sql` — **1,005,525 bytes**, SHA-256 `0f8b54a8e6d76b581a44fcf290a15a621793bf0467986fb64ab9acde246ff7a2`; contains 41 `CREATE TABLE` and 26 `INSERT INTO` statements. `mysqldump` exited successfully. The dump was not restored into a separate MySQL instance, so restore testing remains unverified.
- `transactions.json` — **100,354 bytes**, parsed successfully, 258 transaction objects.
- `receipts/` — 16 non-empty PDF copies, each 683 bytes; all were copied and checksum-verified before deletion.
- `test_artifacts/mcp.log` — **7,251 bytes**, copied byte-for-byte and checksum-verified.

### Application checks

- Backend started successfully after reset; `GET /health` returned `status=ok` and `database=connected`. Startup/background Gmail worker found zero eligible connections and did not recreate records.
- Frontend production build passed. Vite emitted a non-blocking large-chunk warning (largest JS asset approximately 1.5 MB).
- Temporary registration returned 201 and login returned 200. For this local smoke test only, the test user's `email_verified` flag was set directly after registration; no verification email was sent. The account was then deleted.
- Gmail status endpoint returned 200/disconnected, and `/api/gmail/connect` successfully generated a Google authorization URL. No real Google consent/callback was completed because that requires a user interaction with Google.
- Manual payment creation and subscription creation returned 201; subscription listing succeeded.
- Bank statement upload parsed one row, confirmation saved it, and the authenticated bank transaction endpoint returned it. A separate four-row monthly statement produced a monthly recurring candidate; confirmation created a subscription and it appeared in the subscription list. All corresponding test records were removed.
- Receipt upload returned 201. The configured Gemini extraction request failed to connect during the smoke test, so extraction used the application's fallback path; the generated receipt record/file was removed with the temporary account.
- A fresh database verification after the tests found all 38 reset tables empty, preserved row counts unchanged, 34 FK constraints present, and zero FK orphans. Receipt storage is empty and the sandbox JSON has zero transactions.

The backend test process was stopped after verification. A full Google OAuth round trip and a database restore test remain unverified; all local reset, startup, build, and API smoke checks above completed.
