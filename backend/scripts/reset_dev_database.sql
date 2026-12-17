-- =============================================================================
-- SubSense AI - Complete Development Database Reset Script
-- Target Database: subscription_leak_detector
--
-- PURPOSE:
-- Deletes ALL data belonging to ALL registered users (both verified & unverified)
-- across all user-related tables, while preserving database tables, schemas,
-- indexes, and non-user system reference data (such as exchange_rates).
--
-- SAFETY & COMPATIBILITY:
-- 1. Disables and restores MySQL Workbench Safe Update Mode (SQL_SAFE_UPDATES).
-- 2. Disables and restores Foreign Key Checks (FOREIGN_KEY_CHECKS).
-- 3. Resets AUTO_INCREMENT counters to 1 for all cleared entity tables.
-- =============================================================================

USE `subscription_leak_detector`;

-- 1. Disable safe updates and foreign key checks for clean cascading reset
SET @OLD_SQL_SAFE_UPDATES = @@SQL_SAFE_UPDATES;
SET @OLD_FOREIGN_KEY_CHECKS = @@FOREIGN_KEY_CHECKS;

SET SQL_SAFE_UPDATES = 0;
SET FOREIGN_KEY_CHECKS = 0;

-- 2. Clear user child tables (Dependent records with Foreign Keys to users)
DELETE FROM `receipts`;
ALTER TABLE `receipts` AUTO_INCREMENT = 1;

DELETE FROM `payments`;
ALTER TABLE `payments` AUTO_INCREMENT = 1;

DELETE FROM `subscriptions`;
ALTER TABLE `subscriptions` AUTO_INCREMENT = 1;

DELETE FROM `source_connections`;
ALTER TABLE `source_connections` AUTO_INCREMENT = 1;

DELETE FROM `user_currencies`;
ALTER TABLE `user_currencies` AUTO_INCREMENT = 1;

DELETE FROM `push_subscriptions`;
ALTER TABLE `push_subscriptions` AUTO_INCREMENT = 1;

DELETE FROM `notifications`;
ALTER TABLE `notifications` AUTO_INCREMENT = 1;

DELETE FROM `gmail_connections`;
ALTER TABLE `gmail_connections` AUTO_INCREMENT = 1;

DELETE FROM `sessions`;

DELETE FROM `password_reset_sessions`;
ALTER TABLE `password_reset_sessions` AUTO_INCREMENT = 1;

DELETE FROM `password_reset_tokens`;
ALTER TABLE `password_reset_tokens` AUTO_INCREMENT = 1;

DELETE FROM `registration_sessions`;
ALTER TABLE `registration_sessions` AUTO_INCREMENT = 1;

DELETE FROM `email_verification_tokens`;
ALTER TABLE `email_verification_tokens` AUTO_INCREMENT = 1;

-- 3. Clear user-specific audit & delivery suppression tables (No FK to users, but contains user email data)
DELETE FROM `email_delivery_events`;
ALTER TABLE `email_delivery_events` AUTO_INCREMENT = 1;

DELETE FROM `email_suppressions`;
ALTER TABLE `email_suppressions` AUTO_INCREMENT = 1;

-- 4. Clear the primary users table (All registered users)
DELETE FROM `users`;
ALTER TABLE `users` AUTO_INCREMENT = 1;

-- NOTE: `exchange_rates` is preserved as it contains non-user system forex reference rates.

-- 5. Restore foreign key checks and safe update mode
SET FOREIGN_KEY_CHECKS = @OLD_FOREIGN_KEY_CHECKS;
SET SQL_SAFE_UPDATES = @OLD_SQL_SAFE_UPDATES;

-- 6. Verification Summary Query (Run to confirm all user tables are at 0 rows)
SELECT 'users' AS table_name, COUNT(*) AS remaining_rows FROM `users`
UNION ALL SELECT 'payments', COUNT(*) FROM `payments`
UNION ALL SELECT 'subscriptions', COUNT(*) FROM `subscriptions`
UNION ALL SELECT 'receipts', COUNT(*) FROM `receipts`
UNION ALL SELECT 'gmail_connections', COUNT(*) FROM `gmail_connections`
UNION ALL SELECT 'sessions', COUNT(*) FROM `sessions`
UNION ALL SELECT 'notifications', COUNT(*) FROM `notifications`
UNION ALL SELECT 'push_subscriptions', COUNT(*) FROM `push_subscriptions`
UNION ALL SELECT 'user_currencies', COUNT(*) FROM `user_currencies`
UNION ALL SELECT 'source_connections', COUNT(*) FROM `source_connections`
UNION ALL SELECT 'registration_sessions', COUNT(*) FROM `registration_sessions`
UNION ALL SELECT 'email_verification_tokens', COUNT(*) FROM `email_verification_tokens`
UNION ALL SELECT 'password_reset_sessions', COUNT(*) FROM `password_reset_sessions`
UNION ALL SELECT 'password_reset_tokens', COUNT(*) FROM `password_reset_tokens`
UNION ALL SELECT 'email_suppressions', COUNT(*) FROM `email_suppressions`
UNION ALL SELECT 'email_delivery_events', COUNT(*) FROM `email_delivery_events`
UNION ALL SELECT 'exchange_rates (PRESERVED)', COUNT(*) FROM `exchange_rates`;
