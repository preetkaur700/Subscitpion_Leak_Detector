const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const dbPath = require.resolve("../src/config/db");
const priorDbModule = require.cache[dbPath];
const previousJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = "isolated-upi-route-test-secret-not-production";
let dbQueryCount = 0;

// Mock the DB module before loading auth middleware. This test never opens a database connection.
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    pool: {
      query: async (_sql, params = []) => {
        dbQueryCount += 1;
        return [[{ id: params[0], password_changed_at: null }]];
      },
    },
  },
};
process.env.JWT_SECRET = testJwtSecret;

const router = require("../src/modules/upi/upi.routes");
const app = express();
app.use(express.json());
app.use("/api/upi", router);

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/upi`;
});

test.after(async () => {
  if (server?.listening) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  delete require.cache[require.resolve("../src/modules/upi/upi.routes")];
  delete require.cache[require.resolve("../src/middleware/middleware")];
  if (priorDbModule) require.cache[dbPath] = priorDbModule;
  else delete require.cache[dbPath];
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
});

function authorization(userId) {
  return `Bearer ${jwt.sign({ id: userId }, testJwtSecret, { expiresIn: "5m" })}`;
}

test("UPI routes reject missing authentication before any database lookup", async () => {
  dbQueryCount = 0;
  const response = await fetch(`${baseUrl}/providers`);
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /token/i);
  assert.equal(dbQueryCount, 0);
});

test("provider discovery and unknown provider validation are authenticated", async () => {
  const headers = { Authorization: authorization(11) };
  const catalogResponse = await fetch(`${baseUrl}/providers`, { headers });
  assert.equal(catalogResponse.status, 200);
  const providers = (await catalogResponse.json()).providers;
  assert.deepEqual(providers.map((provider) => provider.id), ["google_pay", "phonepe", "paytm"]);

  const invalidResponse = await fetch(`${baseUrl}/connections/not-a-provider`, { headers });
  assert.equal(invalidResponse.status, 404);
  assert.equal((await invalidResponse.json()).code, "UNKNOWN_UPI_PROVIDER");
});

test("all UPI operations stay pending and return only the authenticated user's scope", async () => {
  const operations = [
    ["GET", "/connections/paytm", 200],
    ["POST", "/connections/paytm", 202],
    ["POST", "/connections/paytm/historical-sync", 202],
    ["POST", "/connections/paytm/sync", 202],
    ["DELETE", "/connections/paytm", 202],
  ];

  for (const userId of [11, 22]) {
    for (const [method, route, expectedStatus] of operations) {
      const response = await fetch(`${baseUrl}${route}`, { method, headers: { Authorization: authorization(userId) } });
      assert.equal(response.status, expectedStatus);
      const data = await response.json();
      assert.equal(data.status, "PENDING_PARTNER_ACCESS");
      assert.equal(data.connected, false);
      assert.equal(data.userId, String(userId));
      assert.deepEqual(data.transactions, []);
    }
  }
});
