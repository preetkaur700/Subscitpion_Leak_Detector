CREATE DATABASE IF NOT EXISTS subscription_leak_detector;

USE subscription_leak_detector;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NULL,
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NULL,
  google_id VARCHAR(255) NULL,
  refresh_token_encrypted TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY users_email_unique (email),
  UNIQUE KEY users_google_id_unique (google_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
    id INT AUTO_INCREMENT PRIMARY KEY,

    user_id INT NOT NULL,

    payment_type ENUM(
        'subscription',
        'one_time_payment'
    ) NOT NULL DEFAULT 'one_time_payment',

    service_name VARCHAR(255) DEFAULT 'Unknown',

    amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,

    currency VARCHAR(10) DEFAULT 'INR',

    billing_cycle VARCHAR(50),

    next_billing_date DATE,

    payment_id VARCHAR(255),

    email_id VARCHAR(255),

    email_subject TEXT,

    payment_date DATETIME,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE
    , UNIQUE KEY payments_user_email_unique (user_id, email_id)
);


SHOW TABLES;

SELECT id, name, email FROM users;
