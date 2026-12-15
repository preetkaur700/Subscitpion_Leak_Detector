const crypto = require("crypto");

const PASSWORD_RULES = [
  ["at least 8 characters", (password) => password.length >= 8],
  ["at most 128 characters", (password) => password.length <= 128],
  ["one uppercase letter", (password) => /[A-Z]/.test(password)],
  ["one lowercase letter", (password) => /[a-z]/.test(password)],
  ["one number", (password) => /\d/.test(password)],
  ["one special character", (password) => /[^A-Za-z0-9]/.test(password)],
];

function passwordValidation(password) {
  if (typeof password !== "string") {
    return { valid: false, message: "Password must be a valid string." };
  }
  const unmet = PASSWORD_RULES.filter(([, test]) => !test(password)).map(([label]) => label);
  return { valid: unmet.length === 0, message: unmet.length ? `Password must contain ${unmet.join(", ")}.` : "" };
}
function randomToken() { return crypto.randomBytes(32).toString("hex"); }
function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function expiration(minutes) { return new Date(Date.now() + Number(minutes) * 60 * 1000); }
function cookieOptions(maxAge) { return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/auth", maxAge }; }

module.exports = { PASSWORD_RULES, passwordValidation, randomToken, hashToken, expiration, cookieOptions };
