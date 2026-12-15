const assert = require("assert");
const {
  isValidGmailMessageId,
  isValidGmailThreadId,
  isValidAccountEmail,
  buildGmailUrl,
  buildGmailMessageUrl,
  buildGmailInboxUrl,
} = require("./src/utils/gmailUrlHelper");

console.log("================================================================================");
console.log("=== SUBSENSE AI: GMAIL VIEW & URL GENERATION TEST SUITE ========================");
console.log("================================================================================\n");

let passed = 0;
let total = 0;

function it(desc, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${desc}`);
  } catch (err) {
    console.error(`  [FAIL] ${desc}:`, err.message);
  }
}

// 1. Valid Gmail message ID generates a valid message link
console.log("--- 1. Valid Gmail Message ID URL Generation ---");

it("1.1 Valid hex message ID with account email generates non-404 authuser URL", () => {
  const url = buildGmailMessageUrl("19c75bef64e4749f", "user@example.com");
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=user%40example.com#all/19c75bef64e4749f"
  );
  assert.ok(!url.includes("/u/user%40"), "Must NOT use broken path-encoded /u/{email}/ format");
});

it("1.2 Valid hex message ID without account email generates default account URL", () => {
  const url = buildGmailMessageUrl("19c75bef64e4749f", null);
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/#all/19c75bef64e4749f");
});

it("1.3 Valid base64url/alphanumeric Gmail API ID format is properly encoded", () => {
  const url = buildGmailMessageUrl("msg_CABc_xyz-1234567890", "test@gmail.com");
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=test%40gmail.com#all/msg_CABc_xyz-1234567890"
  );
});

// 2. Missing message ID falls back to the inbox
console.log("\n--- 2. Missing Message ID Falls Back to Inbox ---");

it("2.1 null message ID falls back to inbox with account email", () => {
  const url = buildGmailUrl({ messageId: null, accountEmail: "user@example.com" });
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/?authuser=user%40example.com");
});

it("2.2 undefined message ID falls back to inbox without account email", () => {
  const url = buildGmailUrl({ messageId: undefined, accountEmail: null });
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/");
});

it("2.3 empty string or whitespace message ID falls back to inbox", () => {
  const url1 = buildGmailUrl({ messageId: "   ", accountEmail: "user@example.com" });
  assert.strictEqual(url1, "https://mail.google.com/mail/u/0/?authuser=user%40example.com");
  const url2 = buildGmailMessageUrl("", "user@example.com");
  assert.strictEqual(url2, "https://mail.google.com/mail/u/0/?authuser=user%40example.com");
});

// 3. Thread ID is not incorrectly treated as a message ID
console.log("\n--- 3. Thread ID vs Message ID Handling ---");

it("3.1 Thread ID with thread format generates #thread-f: anchor", () => {
  const url = buildGmailUrl({
    threadId: "18f1a2b3c4d5e6f7",
    accountEmail: "user@example.com",
    urlType: "thread",
  });
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=user%40example.com#thread-f:18f1a2b3c4d5e6f7"
  );
});

it("3.2 If messageId is null but threadId is present, thread URL is correctly built", () => {
  const url = buildGmailUrl({
    messageId: null,
    threadId: "18f1a2b3c4d5e6f7",
    accountEmail: "user@example.com",
  });
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=user%40example.com#thread-f:18f1a2b3c4d5e6f7"
  );
});

// 4. Multiple connected Gmail accounts do not automatically open the wrong account
console.log("\n--- 4. Multi-Account Context Isolation ---");

it("4.1 Account 1 (work@company.com) generates distinct authuser target", () => {
  const url = buildGmailUrl({
    messageId: "19c75bef64e4749f",
    accountEmail: "work@company.com",
  });
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=work%40company.com#all/19c75bef64e4749f"
  );
});

it("4.2 Account 2 (personal@gmail.com) generates distinct authuser target", () => {
  const url = buildGmailUrl({
    messageId: "19c75bef64e4749f",
    accountEmail: "personal@gmail.com",
  });
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=personal%40gmail.com#all/19c75bef64e4749f"
  );
  assert.notStrictEqual(
    buildGmailUrl({ messageId: "19c75bef64e4749f", accountEmail: "work@company.com" }),
    url
  );
});

// 5. Missing or malformed IDs never generate broken URLs
console.log("\n--- 5. Malformed ID Rejection & Safe Fallback ---");

it("5.1 Database integer ID (e.g., '1', '283') is rejected as Gmail ID and falls back to inbox", () => {
  assert.strictEqual(isValidGmailMessageId("1"), false);
  assert.strictEqual(isValidGmailMessageId("283"), false);
  const url = buildGmailUrl({ messageId: "283", accountEmail: "test@gmail.com" });
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/?authuser=test%40gmail.com");
});

it("5.2 SQL injection string in message ID is rejected and falls back safely", () => {
  assert.strictEqual(isValidGmailMessageId("1'; DROP TABLE payments; --"), false);
  const url = buildGmailUrl({
    messageId: "1'; DROP TABLE payments; --",
    accountEmail: "test@gmail.com",
  });
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/?authuser=test%40gmail.com");
});

it("5.3 XSS payload in message ID is rejected and falls back safely", () => {
  assert.strictEqual(isValidGmailMessageId("<script>alert('xss')</script>"), false);
  const url = buildGmailUrl({
    messageId: "<script>alert('xss')</script>",
    accountEmail: "test@gmail.com",
  });
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/?authuser=test%40gmail.com");
});

it("5.4 Non-string message ID (object, array, number) is rejected safely", () => {
  assert.strictEqual(isValidGmailMessageId(12345), false);
  assert.strictEqual(isValidGmailMessageId({ id: "abc" }), false);
  assert.strictEqual(isValidGmailMessageId(null), false);
  const url = buildGmailUrl({ messageId: 12345, accountEmail: "test@gmail.com" });
  assert.strictEqual(url, "https://mail.google.com/mail/u/0/?authuser=test%40gmail.com");
});

// 6. OAuth token independence for navigation
console.log("\n--- 6. Navigation Independence from OAuth Tokens ---");

it("6.1 URL generation does not require or expose any OAuth access/refresh tokens", () => {
  const url = buildGmailUrl({
    messageId: "19c75bef64e4749f",
    accountEmail: "user@example.com",
    connectionId: 5,
  });
  assert.ok(!url.includes("token"), "URL must not contain token");
  assert.ok(!url.includes("secret"), "URL must not contain secret");
  assert.ok(!url.includes("bearer"), "URL must not contain bearer");
  assert.strictEqual(
    url,
    "https://mail.google.com/mail/u/0/?authuser=user%40example.com#all/19c75bef64e4749f"
  );
});

// 7. Validation helpers
console.log("\n--- 7. Helper Validation Correctness ---");

it("7.1 isValidAccountEmail validates real emails and rejects malformed strings", () => {
  assert.strictEqual(isValidAccountEmail("user@gmail.com"), true);
  assert.strictEqual(isValidAccountEmail("user.name+tag@sub.domain.co.uk"), true);
  assert.strictEqual(isValidAccountEmail("notanemail"), false);
  assert.strictEqual(isValidAccountEmail("user@"), false);
  assert.strictEqual(isValidAccountEmail(null), false);
});

it("7.2 buildGmailInboxUrl creates inbox URL with or without accountEmail", () => {
  assert.strictEqual(
    buildGmailInboxUrl("user@example.com"),
    "https://mail.google.com/mail/u/0/?authuser=user%40example.com"
  );
  assert.strictEqual(buildGmailInboxUrl(), "https://mail.google.com/mail/u/0/");
});

console.log("\n================================================================================");
console.log(`TOTAL HELPER TESTS: ${total}`);
console.log(`PASSED: ${passed}`);
console.log(`FAILED: ${total - passed}`);
console.log("================================================================================\n");

if (passed !== total) {
  process.exit(1);
}
