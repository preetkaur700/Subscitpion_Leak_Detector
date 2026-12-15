const express = require("express");
const rateLimit = require("express-rate-limit");
const authMiddleware = require("../../middleware/middleware");
const controller = require("./bank.controller");
const statementRoutes = require("./bankStatementRoutes");

const router = express.Router();

const bankSyncLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.BANK_SYNC_RATE_LIMIT || 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many bank synchronization requests. Please try again shortly." },
});

router.get("/providers", authMiddleware, controller.getProviders);
router.get("/connections", authMiddleware, controller.getConnections);
router.post("/connect", authMiddleware, controller.connectBank);
router.get("/callback", controller.handleCallback);
router.post("/callback", controller.handleCallback);
router.get("/accounts", authMiddleware, controller.getAccounts);
router.patch("/accounts/:id/selection", authMiddleware, controller.toggleAccountSelection);
router.get("/consents", authMiddleware, controller.getConsents);
router.get("/transactions", authMiddleware, controller.getTransactions);
router.post("/sync", authMiddleware, bankSyncLimiter, controller.syncBank);
router.post("/webhook", controller.handleWebhook);
router.use("/statements", statementRoutes);
router.delete("/connections/:id", authMiddleware, controller.disconnectBank);

module.exports = router;
