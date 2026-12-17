// src/utils/encryption.js
const crypto = require("crypto");

const ALGORITHM = "aes-256-cbc";

function getKey() {
  const key = process.env.ENCRYPTION_KEY;

  if (!key) {
    throw new Error("ENCRYPTION_KEY must be set before encrypting or decrypting Gmail tokens");
  }

  // Handle 64-hex character keys (256-bit hex encoded)
  if (key.length === 64 && /^[0-9a-fA-F]{64}$/.test(key)) {
    return Buffer.from(key, "hex");
  }

  const keyBuffer = Buffer.from(key, "utf-8");

  if (keyBuffer.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be exactly 32 bytes (or 64 hex characters) for AES-256-CBC");
  }

  return keyBuffer;
}

function isEncryptedFormat(text) {
  if (typeof text !== "string") return false;
  return /^[0-9a-fA-F]{32}:[0-9a-fA-F]+$/.test(text.trim());
}

function encrypt(text) {
  if (typeof text !== "string" || !text) {
    throw new Error("Cannot encrypt empty or non-string token");
  }
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  let encrypted = cipher.update(text, "utf-8", "hex");
  encrypted += cipher.final("hex");
  return iv.toString("hex") + ":" + encrypted;
}

function decrypt(encryptedText) {
  if (typeof encryptedText !== "string" || !encryptedText) {
    throw new Error("Invalid initialization vector: encrypted token must be a non-empty string");
  }

  const parts = encryptedText.split(":");
  if (parts.length !== 2) {
    throw new Error("Invalid initialization vector: token format must be <32-hex-iv>:<hex-ciphertext>");
  }

  const [ivHex, encrypted] = parts;

  if (!/^[0-9a-fA-F]{32}$/.test(ivHex)) {
    throw new Error("Invalid initialization vector: IV must be exactly 32 hexadecimal characters (16 bytes)");
  }

  if (!encrypted || !/^[0-9a-fA-F]+$/.test(encrypted)) {
    throw new Error("Invalid ciphertext: payload must be valid hexadecimal");
  }

  const iv = Buffer.from(ivHex, "hex");
  if (iv.length !== 16) {
    throw new Error("Invalid initialization vector: IV must be exactly 16 bytes");
  }

  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    let decrypted = decipher.update(encrypted, "hex", "utf-8");
    decrypted += decipher.final("utf-8");
    return decrypted;
  } catch (err) {
    throw new Error(`Token decryption failed: ${err.message}`);
  }
}

function validateEncryptionKey({ required = process.env.NODE_ENV === "production" } = {}) {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) {
    if (required) {
      throw new Error("ENCRYPTION_KEY is mandatory in production and must be 32 bytes or 64 hex characters.");
    }
    return false;
  }
  getKey();
  return true;
}

function safeEncrypt(text, { required = process.env.NODE_ENV === "production" } = {}) {
  if (typeof text !== "string" || !text) return null;
  if (!process.env.ENCRYPTION_KEY) {
    if (required) {
      throw new Error("ENCRYPTION_KEY is mandatory in production to encrypt sensitive payment fields.");
    }
    return null;
  }
  return encrypt(text);
}

function decryptIfEncrypted(value) {
  if (typeof value !== "string" || !value) return value || null;
  if (!isEncryptedFormat(value)) return value;
  if (!process.env.ENCRYPTION_KEY) return null;
  return decrypt(value);
}

module.exports = {
  encrypt,
  decrypt,
  safeEncrypt,
  decryptIfEncrypted,
  validateEncryptionKey,
  isEncryptedFormat,
  getKey,
  ALGORITHM,
};
