const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseBankStatementUpload } = require("../src/modules/bankIntegration/bankStatementParser");

test("synthetic UPI statement parses without a database connection", async () => {
  const csv = [
    "Transaction Date,Description,Amount,Type,Mode,UTR",
    "15/05/2025,UPI STREAMBOX SUBSCRIPTION,129.00,DEBIT,UPI,PHASE2BANK0001",
  ].join("\n");
  const result = await parseBankStatementUpload({
    userId: 701,
    accountId: 1,
    file: {
      originalname: "synthetic-statement.csv",
      mimetype: "text/csv",
      size: Buffer.byteLength(csv),
      buffer: Buffer.from(csv, "utf8"),
    },
  });

  assert.equal(result.totalParsed, 1);
  assert.equal(result.previewRows[0].amount, 129);
  assert.equal(result.previewRows[0].paymentRail, "UPI");
  assert.equal(result.previewRows[0].direction, "Debit");
});

test("bank API exposes statement and user-scoped transaction analysis only", () => {
  const routes = fs.readFileSync(
    path.join(__dirname, "../src/modules/bankIntegration/bank.routes.js"),
    "utf8"
  );

  assert.match(routes, /router\.use\("\/statements", statementRoutes\)/);
  assert.match(routes, /router\.get\("\/transactions", authMiddleware/);
  for (const removedPath of ["/providers", "/connect", "/callback", "/accounts", "/consents", "/sync", "/connections", "/webhook"]) {
    assert.doesNotMatch(routes, new RegExp(`router\\.(?:get|post|patch|delete)\\([\"']${removedPath.replaceAll("/", "\\/")}`));
  }
});
