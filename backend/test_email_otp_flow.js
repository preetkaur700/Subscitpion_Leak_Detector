require("dotenv").config();
process.env.NODE_ENV = "test";
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { setTestTransport, resetTransport } = require("./src/services/emailService");

const password = "EmailOtpTest123!";
let sentCode = "";
let failDelivery = false;
let server;
let api;
const insertedIds = [];

setTestTransport({
  async sendMail(message) {
    if (failDelivery) throw new Error("mock provider unavailable");
    const match = String(message.text || "").match(/code is (\d{6})\./);
    if (match) sentCode = match[1];
    return { accepted: [message.to], rejected: [], messageId: `otp-test-${Date.now()}` };
  },
});

async function request(path, body, token) {
  return fetch(`${api}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}),
  });
}

async function login(email) {
  return request("/api/auth/login", { email, password, rememberMe: false });
}

async function createUser(email, enabled = false) {
  const passwordHash = await bcrypt.hash(password, 4);
  const [result] = await db.query(
    "INSERT INTO users (name, email, password_hash, email_verified, two_factor_enabled) VALUES (?, ?, ?, 1, ?)",
    ["Email OTP Test", email, passwordHash, enabled ? 1 : 0]
  );
  insertedIds.push(result.insertId);
  return result.insertId;
}

async function run() {
  await initializeDatabase();
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  api = `http://127.0.0.1:${server.address().port}`;
  const suffix = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const enabledEmail = `otp_enabled_${suffix}@example.com`;
  const settingsEmail = `otp_settings_${suffix}@example.com`;
  const enabledId = await createUser(enabledEmail, true);

  try {
    // Enabled accounts receive a code and do not receive an authenticated session yet.
    let response = await login(enabledEmail);
    let payload = await response.json();
    assert.equal(response.status, 202);
    assert.equal(payload.requires_two_factor, true);
    assert.equal(typeof payload.challenge, "string");
    assert.equal(payload.token, undefined);
    assert.equal(JSON.stringify(payload).includes(sentCode), false);
    const firstChallenge = payload.challenge;
    let [[challenge]] = await db.query("SELECT otp_hash, expires_at FROM email_otp_challenges WHERE user_id = ? AND purpose = 'login'", [enabledId]);
    assert.match(challenge.otp_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(challenge.otp_hash, sentCode);
    assert.ok(new Date(challenge.expires_at) > new Date());

    const incorrectCode = sentCode === "111111" ? "222222" : "111111";
    response = await request("/api/auth/2fa/verify-login", { challenge: firstChallenge, code: incorrectCode });
    assert.ok([401, 429].includes(response.status), "incorrect code is rejected");
    response = await request("/api/auth/2fa/verify-login", { challenge: firstChallenge, code: sentCode });
    payload = await response.json();
    assert.equal(response.status, 200);
    assert.ok(payload.token, "valid code completes login and creates a session");
    response = await request("/api/auth/2fa/verify-login", { challenge: firstChallenge, code: sentCode });
    assert.ok([400, 410, 401].includes(response.status), "verified code cannot be reused");

    // An expired OTP challenge is rejected.
    response = await login(enabledEmail);
    payload = await response.json();
    await db.query("UPDATE email_otp_challenges SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE user_id = ? AND purpose = 'login'", [enabledId]);
    response = await request("/api/auth/2fa/verify-login", { challenge: payload.challenge, code: sentCode });
    assert.equal(response.status, 410);

    // Resend is cooled down, replaces the old code, and sends a new code.
    response = await login(enabledEmail);
    payload = await response.json();
    const firstCode = sentCode;
    response = await request("/api/auth/2fa/resend", { challenge: payload.challenge });
    assert.equal(response.status, 429, "resend cooldown is enforced");
    await db.query("UPDATE email_otp_challenges SET resend_after = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE user_id = ? AND purpose = 'login'", [enabledId]);
    response = await request("/api/auth/2fa/resend", { challenge: payload.challenge });
    assert.equal(response.status, 200);
    const replacementCode = sentCode;
    assert.notEqual(replacementCode, firstCode);
    response = await request("/api/auth/2fa/verify-login", { challenge: payload.challenge, code: firstCode });
    assert.equal(response.status, 401, "previous code is invalidated by resend");
    response = await request("/api/auth/2fa/verify-login", { challenge: payload.challenge, code: replacementCode });
    assert.equal(response.status, 200);

    // Enabling requires an emailed confirmation and flips the preference only after verification.
    const settingsId = await createUser(settingsEmail, false);
    response = await login(settingsEmail);
    payload = await response.json();
    assert.equal(response.status, 200);
    const sessionToken = payload.token;
    response = await request("/api/auth/2fa/setup", {}, sessionToken);
    payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.delivery_failed, false);
    let [[settingsUser]] = await db.query("SELECT two_factor_enabled FROM users WHERE id = ?", [settingsId]);
    assert.equal(settingsUser.two_factor_enabled, 0);
    response = await request("/api/auth/2fa/verify-setup", { challenge: payload.challenge, code: sentCode }, sessionToken);
    assert.equal(response.status, 200);
    [[settingsUser]] = await db.query("SELECT two_factor_enabled FROM users WHERE id = ?", [settingsId]);
    assert.equal(settingsUser.two_factor_enabled, 1);

    // Disabling requires password confirmation followed by a fresh email code.
    response = await request("/api/auth/2fa/disable", { current_password: "WrongPassword123!" }, sessionToken);
    assert.equal(response.status, 401);
    response = await request("/api/auth/2fa/disable", { current_password: password }, sessionToken);
    payload = await response.json();
    assert.equal(response.status, 200);
    response = await request("/api/auth/2fa/verify-disable", { challenge: payload.challenge, code: sentCode }, sessionToken);
    assert.equal(response.status, 200);
    [[settingsUser]] = await db.query("SELECT two_factor_enabled FROM users WHERE id = ?", [settingsId]);
    assert.equal(settingsUser.two_factor_enabled, 0);

    // Mail delivery failure does not fall back to a full session.
    failDelivery = true;
    response = await login(enabledEmail);
    payload = await response.json();
    assert.equal(response.status, 202);
    assert.equal(payload.delivery_failed, true);
    assert.equal(payload.token, undefined);
    failDelivery = false;

    // Five wrong codes lock OTP verification for the account's rolling hour.
    await db.query("UPDATE email_otp_challenges SET resend_after = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE user_id = ? AND purpose = 'login'", [enabledId]);
    response = await login(enabledEmail);
    payload = await response.json();
    const bruteChallenge = payload.challenge;
    const wrongCode = sentCode === "000000" ? "999999" : "000000";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      response = await request("/api/auth/2fa/verify-login", { challenge: bruteChallenge, code: wrongCode });
      assert.equal(response.status, attempt === 4 ? 429 : 401, `invalid OTP attempt ${attempt + 1} is limited`);
    }
    response = await login(enabledEmail);
    assert.equal(response.status, 429, "new challenges cannot bypass the account attempt limit");

    console.log("Email OTP end-to-end tests passed.");
  } finally {
    failDelivery = false;
    if (insertedIds.length) await db.query("DELETE FROM users WHERE id IN (?)", [insertedIds]);
    if (server) await new Promise((resolve) => server.close(resolve));
    resetTransport();
    await db.end();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
